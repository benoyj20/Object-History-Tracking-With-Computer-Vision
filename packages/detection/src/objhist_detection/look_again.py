"""Look again where an item should be when the detector's count of its class drops.

    uv run --no-sync python -m objhist_detection.look_again \\
        data/interim/detections/<detector version> [more folders or files] \\
        --weights runs/detect/<run>/weights/best.pt [--sequences-dir data/raw/sequences] \\
        [--out-dir data/interim/detections-look-again] [--device 0] [--force]

The detector sometimes misses an item, often cutlery, in two or more photos in a row, and the
counting tracker (`class-count-v1`) then records a removal followed by an addition that never
happened. In the real sessions the previous photo's box of the missed item, carried onto the
photo with `objhist_tracking.camera_alignment`, still lands inside the frame. So for each photo
and class whose count is below its reference photo's, the class's latest earlier photo whose
count was not below the one before it (for the first photo of a drop, the previous photo; while
the drop lasts, the last photo before it, so a miss of several photos is looked for in each):

1. The camera movement from the reference photo is estimated from both photos' box centres
   (`estimate_alignment`). Without a trusted alignment (too few objects line up) nothing is
   looked at again, because the item's expected position is unknown.
2. The reference's boxes of that class are carried onto this photo; those that do not land
   on one of this photo's boxes of the class are where an item may have been missed. A carried
   box mostly outside the photo is skipped: the camera, not the detector, left that item out.
3. A crop around each carried box, with generous context, goes through the same detector at the
   lower confidence floor `LOOK_AGAIN_MIN_CONFIDENCE`. A box found there is kept only if it has
   the same class, its centre lies inside the carried box, and it does not duplicate a box the
   photo already has. At most as many boxes are kept per class as the count dropped by, most
   confident first, so the count never rises above the reference's.

Boxes recovered in a photo count there, so it becomes the reference for the next one. Every
recovered box comes from the detector's own output on the crop
and keeps its real, lower, confidence; nothing is invented when the detector finds nothing.

Output: a new `SessionDetections` file per session, `--out-dir/<version>/<session>.json`, with
detector version `<original version>-lookagain-v1`, and beside it
`--out-dir/<version>/recovered/<session>.json` listing every recovered box (photo, class,
carried box, found box, confidence) with counts of the looks that found nothing, for review. The
input file is never modified. The look-again settings are recorded in the detector's
`settings`, prefixed `look_again_`; any change to them needs a new `LOOK_AGAIN_VERSION`.

Confidence threshold. `class-count-v1` counts detections at or above the detector record's
`confidence_threshold` (`resolve_min_confidence` in `objhist_tracking.track_session` defaults to
it and refuses anything lower). Recovered boxes are below the original threshold, so the new
record's `confidence_threshold` is `LOOK_AGAIN_MIN_CONFIDENCE` (or the original threshold if
that is already lower) and the counter counts them by default. This is still true to the field's
meaning, "nothing weaker was stored", because the only boxes below the original threshold in the
file are recovered ones: ordinary detections between the floor and the original threshold were
never produced (the original file was made at the original threshold) and none are added. So
the new file differs from the original only by the recovered boxes, the detector version, the
threshold, the settings record, and `created_at`. The original threshold is kept in
`settings["confidence_threshold"]` and `settings["look_again_base_confidence_threshold"]`;
counting with `--min-confidence <original threshold>` reproduces the original counts.

Risk: a real removal is hidden if the detector finds a same-class box, even a weak one, where
the item used to be (a similar item put back nearby, a shadow, a reflection). The recovered list
is there to review those, and the provisional constants below were chosen without a held-out
evaluation. A real removal keeps its reference photo for the rest of the session, so the item's
old place is searched in every later photo; `photos_since_source` in the review list says how
many photos back the item was last seen, the first thing to check for a hidden removal.
"""

import argparse
import functools
import json
import math
import os
import sys
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from PIL import Image

from objhist_core import BoundingBox, Detection, DetectorRun, FrameDetections, SessionDetections
from objhist_core.contracts import InferenceSetting
from objhist_detection.annotation import PixelBox, file_sha256, load_upright_rgb
from objhist_detection.detect import write_session
from objhist_detection.tiled_inference import Predictor, ScoredBox
from objhist_tracking.camera_alignment import (
    Alignment,
    AlignmentSettings,
    Point,
    SimilarityTransform,
    estimate_alignment,
)

LOOK_AGAIN_VERSION = "lookagain-v1"
"""Appended to the original detector version. Change it whenever the rule or a constant
below changes, so different look-again outputs never share a version."""

LOOK_AGAIN_MIN_CONFIDENCE = 0.1
"""Confidence floor for the second look. A missed item is usually still scored by the detector,
only below the 0.25 used for whole photos (partly hidden, blurred, or at an unusual angle).
The class, position, duplicate, and count checks, not this floor, keep false boxes out, so it
can be low. Provisional: set before the real run, not tuned on held-out sessions."""

LOOK_AGAIN_CONTEXT_SCALE = 3.0
"""Crop side as a multiple of the carried box's longer side. The detector was trained on whole
counter photos and close-ups; with this context a knife still lies on a visible counter beside
its neighbours instead of filling the crop, and an alignment error of a box size or so still
leaves the item inside the crop."""

LOOK_AGAIN_MIN_CROP_FRACTION = 0.32
"""Smallest crop side as a fraction of the photo's long side, so a small carried box still gets
context. Equal to the tile size of tiled inference (`TilingConfig.tile_fraction`), on which the
detector found every object of the 2026-10-12 test photos."""

LOOK_AGAIN_INFERENCE_PX = 1280
"""Model input size for the crop; the size the detector was trained and run at. A crop of
about 1300 px from a 4032 px photo then reaches the model near its real size, about three times
larger than in the whole-photo pass."""

LOOK_AGAIN_MIN_INSIDE_FRACTION = 0.5
"""Least fraction of a carried box's area that must lie inside the photo. Below it the item is
probably out of frame, so a missing box there is the camera's doing, and a crop at the edge
shows too little of the item to judge."""

LOOK_AGAIN_DUPLICATE_IOU = 0.5
"""A found box overlapping an existing box of any class by more than this IoU is the same
object and is not added. Any class, because a box the detector already named differently (a
spoon read as a fork) explains the object; counting it again under the missing class would
double it. Below the tiled merge's cross-class 0.6, so doubtful overlaps are left out. A spoon
on a plate overlaps far less (IoU about 0.03) and is still added."""

LOOK_AGAIN_SAME_CLASS_CONTAINMENT = 0.7
"""A found box sharing this fraction of the smaller box's area with an existing box of its
class is a partial or enlarged view of that object, as in the tiled merge
(`TilingConfig.same_class_containment`)."""

RECOVERED_DIRNAME = "recovered"
"""Subfolder for the review lists, so `import_detections <version folder>` (which reads only
the folder's own `*.json`) never mistakes them for detection files."""


class LookAgainError(RuntimeError):
    """A session cannot be looked at again as asked."""


@dataclass(frozen=True)
class LookAgainSettings:
    min_confidence: float = LOOK_AGAIN_MIN_CONFIDENCE
    context_scale: float = LOOK_AGAIN_CONTEXT_SCALE
    min_crop_fraction: float = LOOK_AGAIN_MIN_CROP_FRACTION
    inference_px: int = LOOK_AGAIN_INFERENCE_PX
    min_inside_fraction: float = LOOK_AGAIN_MIN_INSIDE_FRACTION
    duplicate_iou: float = LOOK_AGAIN_DUPLICATE_IOU
    same_class_containment: float = LOOK_AGAIN_SAME_CLASS_CONTAINMENT
    alignment: AlignmentSettings = field(default_factory=AlignmentSettings)
    """Also decides when a carried box lands on a current box: within the alignment's inlier
    distance, the distance at which an object counts as lined up."""

    def __post_init__(self) -> None:
        if not 0 <= self.min_confidence <= 1:
            raise ValueError(f"min_confidence {self.min_confidence} is not in [0, 1]")
        if self.context_scale < 1 or not 0 < self.min_crop_fraction <= 1:
            raise ValueError(
                f"invalid crop: context_scale={self.context_scale}, "
                f"min_crop_fraction={self.min_crop_fraction}"
            )
        if self.inference_px <= 0:
            raise ValueError(f"inference size {self.inference_px} px is not positive")
        for name in ("min_inside_fraction", "duplicate_iou", "same_class_containment"):
            if not 0 < getattr(self, name) <= 1:
                raise ValueError(f"{name} {getattr(self, name)} is not in (0, 1]")

    def as_record(self) -> dict[str, InferenceSetting]:
        """Flat `look_again_` settings, merged into the detector's settings record."""
        return {
            "look_again_version": LOOK_AGAIN_VERSION,
            "look_again_min_confidence": self.min_confidence,
            "look_again_context_scale": self.context_scale,
            "look_again_min_crop_fraction": self.min_crop_fraction,
            "look_again_inference_px": self.inference_px,
            "look_again_min_inside_fraction": self.min_inside_fraction,
            "look_again_duplicate_iou": self.duplicate_iou,
            "look_again_same_class_containment": self.same_class_containment,
            "look_again_alignment_inlier_distance": self.alignment.inlier_distance,
            "look_again_alignment_min_inliers": self.alignment.min_inliers,
            "look_again_alignment_max_zoom": self.alignment.max_zoom,
            "look_again_compared_with": "last photo not below the count before it",
        }


@dataclass(frozen=True)
class CarriedBox:
    """A previous photo's box moved onto the current photo; may extend past the photo."""

    x_min: float
    y_min: float
    x_max: float
    y_max: float

    @property
    def area(self) -> float:
        return (self.x_max - self.x_min) * (self.y_max - self.y_min)

    def clipped(self, width_px: int, height_px: int) -> PixelBox | None:
        """The part inside the photo, or None if nothing is."""
        x_min, y_min = max(self.x_min, 0.0), max(self.y_min, 0.0)
        x_max, y_max = min(self.x_max, width_px), min(self.y_max, height_px)
        if x_max <= x_min or y_max <= y_min:
            return None
        return PixelBox(x_min, y_min, x_max, y_max)


@dataclass(frozen=True)
class RecoveredBox:
    frame_id: str
    class_name: str
    confidence: float
    carried_from_frame_id: str
    photos_since_source: int
    """1 when carried from the previous photo; more when the item was missed in between."""
    carried_from_recovered: bool
    """The source box was itself recovered: the item has been missed in several photos."""
    carried_box: PixelBox
    """The carried box, clipped to the photo."""
    found_box: PixelBox
    crop_box: PixelBox
    alignment_inliers: int

    def as_record(self) -> dict[str, object]:
        return {
            "frame_id": self.frame_id,
            "class_name": self.class_name,
            "confidence": self.confidence,
            "carried_from_frame_id": self.carried_from_frame_id,
            "photos_since_source": self.photos_since_source,
            "carried_from_recovered": self.carried_from_recovered,
            "carried_box": _box_record(self.carried_box),
            "found_box": _box_record(self.found_box),
            "crop_box": _box_record(self.crop_box),
            "alignment_inliers": self.alignment_inliers,
        }


@dataclass(frozen=True)
class LookAgainResult:
    session: SessionDetections
    recovered: tuple[RecoveredBox, ...]
    looks: dict[str, int]
    """How many drops, carries, and found boxes went which way, for review."""


ImageLoader = Callable[[FrameDetections], Image.Image]
"""Loads a frame's photo upright, in the pixels its detections use."""


def look_again_version(base_version: str) -> str:
    return f"{base_version}-{LOOK_AGAIN_VERSION}"


def check_not_looked_again(detector: DetectorRun) -> None:
    """Looking again at look-again output would compound recoveries under a misleading name."""
    if detector.version.endswith(f"-{LOOK_AGAIN_VERSION}"):
        raise LookAgainError(f"{detector.version} has already been looked at again")


def look_again_detector(
    base: DetectorRun, settings: LookAgainSettings, framework_version: str
) -> DetectorRun:
    """The original detector record with the new version, threshold, and settings."""
    check_not_looked_again(base)
    record: dict[str, InferenceSetting] = dict(base.settings)
    record.update(settings.as_record())
    record["look_again_base_detector_version"] = base.version
    record["look_again_base_confidence_threshold"] = base.confidence_threshold
    record["look_again_framework_version"] = framework_version
    return base.model_copy(
        update={
            "version": look_again_version(base.version),
            # Lowest confidence in the file; see the module docstring for why.
            "confidence_threshold": min(base.confidence_threshold, settings.min_confidence),
            "settings": record,
        }
    )


@dataclass(frozen=True)
class _Photo:
    """A processed photo and the boxes the counter counts in it, each marked if recovered."""

    index: int
    frame: FrameDetections
    counted: tuple[tuple[Detection, bool], ...]

    def count(self, class_name: str) -> int:
        return sum(d.class_name == class_name for d, _ in self.counted)


def look_again_session(
    session: SessionDetections,
    load_image: ImageLoader,
    predict: Predictor,
    settings: LookAgainSettings,
    framework_version: str,
    created_at: datetime,
) -> LookAgainResult:
    """`session` with boxes recovered where a class's count dropped; see the module docstring."""
    detector = look_again_detector(session.detector, settings, framework_version)
    base_threshold = session.detector.confidence_threshold
    looks: Counter[str] = Counter()
    recovered: list[RecoveredBox] = []
    frames: list[FrameDetections] = []
    # Per class, the latest photo whose count was not below the one before it: the photo a
    # missed item was last seen in, so a miss of several photos is looked for in each.
    references: dict[str, _Photo] = {}
    for index, frame in enumerate(session.frames):
        counted = [(d, False) for d in frame.detections if d.confidence >= base_threshold]
        found = _look_again_photo(
            _Photo(index, frame, tuple(counted)), references, load_image, predict, settings, looks
        )
        recovered.extend(found)
        new_detections = tuple(_recovered_detection(box) for box in found)
        photo = _Photo(index, frame, (*counted, *((d, True) for d in new_detections)))
        for class_name in {d.class_name for d, _ in photo.counted} | set(references):
            reference = references.get(class_name)
            if reference is None or photo.count(class_name) >= reference.count(class_name):
                references[class_name] = photo
        frames.append(
            frame.model_copy(
                update={
                    "detector_version": detector.version,
                    "detections": frame.detections + new_detections,
                }
            )
        )
    looks["recovered"] = len(recovered)
    # `model_copy` skips validation, so build the result through the contract's checks.
    result = SessionDetections.model_validate(
        {
            "session_id": session.session_id,
            "created_at": created_at,
            "capture_time_source": session.capture_time_source,
            "detector": detector.model_dump(),
            "frames": [frame.model_dump() for frame in frames],
        }
    )
    return LookAgainResult(result, tuple(recovered), dict(sorted(looks.items())))


def _look_again_photo(
    photo: _Photo,
    references: dict[str, _Photo],
    load_image: ImageLoader,
    predict: Predictor,
    settings: LookAgainSettings,
    looks: Counter[str],
) -> list[RecoveredBox]:
    """Boxes recovered in `photo` for every class whose count is below its reference's."""
    # Classes grouped by reference photo: one camera alignment per pair of photos.
    drops: dict[int, tuple[_Photo, dict[str, int]]] = {}
    for class_name, reference in sorted(references.items()):
        drop = reference.count(class_name) - photo.count(class_name)
        if drop > 0:
            drops.setdefault(reference.index, (reference, {}))[1][class_name] = drop
    accepted: list[RecoveredBox] = []
    # Loaded on first use; most photos need no second look.
    image = functools.cache(lambda: load_image(photo.frame))
    for _, (reference, class_drops) in sorted(drops.items()):
        looks["class_drops"] += len(class_drops)
        alignment = estimate_alignment(
            [(d.class_name, _centre(d.box, reference.frame)) for d, _ in reference.counted],
            [(d.class_name, _centre(d.box, photo.frame)) for d, _ in photo.counted],
            settings.alignment,
        )
        if alignment is None:
            looks["class_drops_without_alignment"] += len(class_drops)
            continue
        for class_name, drop in class_drops.items():
            candidates = _candidates(
                photo, reference, class_name, alignment, image, predict, settings, looks
            )
            kept_for_class = 0
            for candidate in sorted(candidates, key=lambda c: (-c.confidence, c.found_box.x_min)):
                if kept_for_class == drop:
                    looks["boxes_over_drop"] += 1
                    continue
                # Two carried boxes may find the same object; keep it once.
                if any(
                    _duplicates(
                        candidate.found_box, class_name, a.found_box, a.class_name, settings
                    )
                    for a in accepted
                ):
                    looks["boxes_rejected_duplicate"] += 1
                    continue
                accepted.append(candidate)
                kept_for_class += 1
    return accepted


def _candidates(
    photo: _Photo,
    reference: _Photo,
    class_name: str,
    alignment: Alignment,
    image: Callable[[], Image.Image],
    predict: Predictor,
    settings: LookAgainSettings,
    looks: Counter[str],
) -> list[RecoveredBox]:
    """The best box found around each of the reference's boxes of the class that the camera
    movement does not carry onto one of this photo's."""
    frame = photo.frame
    sources = [(d, r) for d, r in reference.counted if d.class_name == class_name]
    carried = [
        (was_recovered, _carry(d.box, alignment.transform, reference.frame, frame))
        for d, was_recovered in sources
    ]
    unmatched = _unmatched(
        [_centre(box, frame) for _, box in carried],
        [_centre(d.box, frame) for d, _ in photo.counted if d.class_name == class_name],
        settings.alignment.inlier_distance,
    )
    candidates: list[RecoveredBox] = []
    for index in unmatched:
        was_recovered, carried_box = carried[index]
        clipped = carried_box.clipped(frame.image_width_px, frame.image_height_px)
        if clipped is None or clipped.area < settings.min_inside_fraction * carried_box.area:
            looks["carries_outside_photo"] += 1
            continue
        crop_box = _crop_window(clipped, frame, settings)
        looks["crops_searched"] += 1
        best = _best_in_crop(
            image(), crop_box, class_name, clipped, frame.detections, predict, settings, looks
        )
        if best is None:
            looks["crops_without_match"] += 1
            continue
        candidates.append(
            RecoveredBox(
                frame_id=frame.frame_id,
                class_name=class_name,
                confidence=best.confidence,
                carried_from_frame_id=reference.frame.frame_id,
                photos_since_source=photo.index - reference.index,
                carried_from_recovered=was_recovered,
                carried_box=clipped,
                found_box=best.box,
                crop_box=crop_box,
                alignment_inliers=alignment.inlier_count,
            )
        )
    return candidates


def _best_in_crop(
    image: Image.Image,
    crop_box: PixelBox,
    class_name: str,
    carried: PixelBox,
    existing: Sequence[Detection],
    predict: Predictor,
    settings: LookAgainSettings,
    looks: Counter[str],
) -> ScoredBox | None:
    """The most confident acceptable box the detector finds in the crop, in photo pixels."""
    x_offset, y_offset = int(crop_box.x_min), int(crop_box.y_min)
    crop = image.crop((x_offset, y_offset, int(crop_box.x_max), int(crop_box.y_max)))
    best: ScoredBox | None = None
    for scored in predict(crop, settings.inference_px, settings.min_confidence):
        if scored.class_name != class_name:
            looks["boxes_rejected_other_class"] += 1
            continue
        if scored.confidence < settings.min_confidence:
            looks["boxes_rejected_low_confidence"] += 1
            continue
        box = PixelBox(
            scored.box.x_min + x_offset,
            scored.box.y_min + y_offset,
            min(scored.box.x_max + x_offset, crop_box.x_max),
            min(scored.box.y_max + y_offset, crop_box.y_max),
        )
        centre_x, centre_y = (box.x_min + box.x_max) / 2, (box.y_min + box.y_max) / 2
        if not (
            carried.x_min <= centre_x <= carried.x_max
            and carried.y_min <= centre_y <= carried.y_max
        ):
            looks["boxes_rejected_centre_outside_carried"] += 1
            continue
        if any(
            _duplicates(box, class_name, _pixel_box(d.box), d.class_name, settings)
            for d in existing
        ):
            looks["boxes_rejected_duplicate"] += 1
            continue
        if best is None or scored.confidence > best.confidence:
            best = ScoredBox(class_name, scored.confidence, box)
    return best


def _duplicates(
    box: PixelBox, class_name: str, other: PixelBox, other_class: str, settings: LookAgainSettings
) -> bool:
    intersection = box.intersection_area(other)
    if intersection / (box.area + other.area - intersection) > settings.duplicate_iou:
        return True
    return (
        class_name == other_class
        and intersection / min(box.area, other.area) > settings.same_class_containment
    )


def _carry(
    box: BoundingBox,
    transform: SimilarityTransform,
    source_frame: FrameDetections,
    target_frame: FrameDetections,
) -> CarriedBox:
    """Move a box's corners with the camera movement; the result's bounds are the new box."""
    source_long_px = _long_side_px(source_frame)
    target_long_px = _long_side_px(target_frame)
    corners = [
        transform.apply((x / source_long_px, y / source_long_px))
        for x in (box.x_min, box.x_max)
        for y in (box.y_min, box.y_max)
    ]
    xs = [x * target_long_px for x, _ in corners]
    ys = [y * target_long_px for _, y in corners]
    return CarriedBox(min(xs), min(ys), max(xs), max(ys))


def _unmatched(carried: Sequence[Point], targets: Sequence[Point], distance: float) -> list[int]:
    """Indices of carried centres not paired one-to-one, closest first, with a target centre
    within `distance`."""
    close = sorted(
        (math.dist(point, target), c, t)
        for c, point in enumerate(carried)
        for t, target in enumerate(targets)
        if math.dist(point, target) <= distance
    )
    used_carried: set[int] = set()
    used_targets: set[int] = set()
    for _, c, t in close:
        if c not in used_carried and t not in used_targets:
            used_carried.add(c)
            used_targets.add(t)
    return [c for c in range(len(carried)) if c not in used_carried]


def _crop_window(
    carried: PixelBox, frame: FrameDetections, settings: LookAgainSettings
) -> PixelBox:
    """A square crop centred on the carried box, shifted to stay inside the photo."""
    longer_side_px = max(carried.x_max - carried.x_min, carried.y_max - carried.y_min)
    side_px = max(
        settings.context_scale * longer_side_px, settings.min_crop_fraction * _long_side_px(frame)
    )
    x_min, x_max = _span((carried.x_min + carried.x_max) / 2, side_px, frame.image_width_px)
    y_min, y_max = _span((carried.y_min + carried.y_max) / 2, side_px, frame.image_height_px)
    return PixelBox(x_min, y_min, x_max, y_max)


def _span(centre: float, side_px: float, length_px: int) -> tuple[int, int]:
    """Whole-pixel interval of `side_px` around `centre`, moved inside 0..length_px."""
    side = min(math.ceil(side_px), length_px)
    start = min(max(round(centre - side / 2), 0), length_px - side)
    return start, start + side


def _recovered_detection(box: RecoveredBox) -> Detection:
    found = box.found_box
    return Detection(
        class_name=box.class_name,
        confidence=box.confidence,
        box=BoundingBox(x_min=found.x_min, y_min=found.y_min, x_max=found.x_max, y_max=found.y_max),
    )


def _long_side_px(frame: FrameDetections) -> int:
    return max(frame.image_width_px, frame.image_height_px)


def _centre(box: BoundingBox | CarriedBox, frame: FrameDetections) -> Point:
    """Box centre in units of the photo's long side, as `camera_alignment` expects."""
    long_side_px = _long_side_px(frame)
    return ((box.x_min + box.x_max) / 2 / long_side_px, (box.y_min + box.y_max) / 2 / long_side_px)


def _pixel_box(box: BoundingBox) -> PixelBox:
    return PixelBox(box.x_min, box.y_min, box.x_max, box.y_max)


def _box_record(box: PixelBox) -> dict[str, float]:
    return {"x_min": box.x_min, "y_min": box.y_min, "x_max": box.x_max, "y_max": box.y_max}


def photo_loader(sequences_dir: Path) -> ImageLoader:
    """Load `<sequences_dir>/<frame_id>` upright and check it matches the frame's size."""
    root = sequences_dir.resolve()

    def load(frame: FrameDetections) -> Image.Image:
        path = (root / frame.frame_id).resolve()
        if not path.is_relative_to(root):
            raise LookAgainError(f"frame {frame.frame_id} is outside {sequences_dir}")
        try:
            image, _ = load_upright_rgb(path)
        except OSError as error:
            # An unreadable photo cannot be looked at again; stop instead of skipping it.
            raise LookAgainError(f"cannot read {path}: {error}") from error
        if image.size != (frame.image_width_px, frame.image_height_px):
            raise LookAgainError(
                f"{path} is {image.width}x{image.height}, but its detections are for "
                f"{frame.image_width_px}x{frame.image_height_px}"
            )
        return image

    return load


def output_paths(out_dir: Path, session: SessionDetections) -> tuple[Path, Path]:
    """The new detection file and its review list."""
    version_dir = out_dir / look_again_version(session.detector.version)
    name = f"{session.session_id}.json"
    return version_dir / name, version_dir / RECOVERED_DIRNAME / name


def recovered_report(result: LookAgainResult, base_version: str) -> dict[str, object]:
    return {
        "session_id": result.session.session_id,
        "base_detector_version": base_version,
        "detector_version": result.session.detector.version,
        "created_at": result.session.created_at.isoformat(),
        "settings": result.session.detector.settings,
        "looks": result.looks,
        "recovered": [box.as_record() for box in result.recovered],
    }


def write_outputs(out_dir: Path, base: SessionDetections, result: LookAgainResult) -> Path:
    """Write the new detection file and its review list; return the detection file's path."""
    detections_path, report_path = output_paths(out_dir, base)
    write_session(detections_path, result.session)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    partial = report_path.with_name(f"{report_path.name}.partial")
    report = recovered_report(result, base.detector.version)
    partial.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    partial.replace(report_path)
    return detections_path


def read_sessions(sources: Sequence[Path]) -> list[tuple[Path, SessionDetections]]:
    """Every detection file named, folders expanded to their own `*.json` files."""
    paths: list[Path] = []
    for source in sources:
        if source.is_dir():
            found = sorted(source.glob("*.json"))
            if not found:
                raise LookAgainError(f"no detection files in {source}")
            paths.extend(found)
        elif source.is_file():
            paths.append(source)
        else:
            raise LookAgainError(f"{source} does not exist")
    sessions = []
    for path in paths:
        try:
            sessions.append(
                (path, SessionDetections.model_validate_json(path.read_text(encoding="utf-8")))
            )
        except ValueError as error:
            # Pydantic's ValidationError is a ValueError.
            raise LookAgainError(f"{path} is not a valid detection file: {error}") from error
    return sessions


def build_parser() -> argparse.ArgumentParser:
    data_dir = Path(os.environ.get("OBJHIST_DATA_DIR", "data"))
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "detections", nargs="+", type=Path, help="SessionDetections files or folders of them"
    )
    parser.add_argument(
        "--weights", type=Path, required=True, help="the weights that made the detections"
    )
    parser.add_argument("--sequences-dir", type=Path, default=data_dir / "raw" / "sequences")
    parser.add_argument(
        "--out-dir", type=Path, default=data_dir / "interim" / "detections-look-again"
    )
    parser.add_argument("--device", default="0", help="CUDA device index or 'cpu'")
    parser.add_argument("--force", action="store_true", help="replace existing output files")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if not args.weights.is_file():
            raise FileNotFoundError(f"{args.weights} not found")
        sessions = read_sessions(args.detections)
        weights_sha256 = file_sha256(args.weights)
        for path, session in sessions:
            if session.detector.weights_sha256 != weights_sha256:
                raise LookAgainError(
                    f"{path} was made with weights {session.detector.weights_sha256[:12]}, "
                    f"not {args.weights} ({weights_sha256[:12]}); look again with the "
                    "weights that made the detections"
                )
            check_not_looked_again(session.detector)
        existing = [
            str(output)
            for _, session in sessions
            for output in output_paths(args.out_dir, session)
            if output.exists()
        ]
        if existing and not args.force:
            raise FileExistsError(
                f"outputs already written: {', '.join(existing)}; pass --force to replace them"
            )
    except (LookAgainError, OSError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    # Every dependency is locked by uv; stop Ultralytics from pip-installing missing ones.
    os.environ.setdefault("YOLO_AUTOINSTALL", "False")
    # Imported here so `--help` and input errors do not load PyTorch.
    import ultralytics
    from ultralytics import YOLO

    from objhist_detection.ultralytics_predictor import ultralytics_predictor

    model = YOLO(str(args.weights))
    class_names = tuple(model.names[index] for index in sorted(model.names))
    predict = ultralytics_predictor(model, args.device)
    load_image = photo_loader(args.sequences_dir)
    framework_version = f"ultralytics {ultralytics.__version__}"
    for path, session in sessions:
        if class_names != session.detector.class_names:
            print(
                f"error: {args.weights} classes {class_names} differ from {path}", file=sys.stderr
            )
            return 1
        try:
            result = look_again_session(
                session,
                load_image,
                predict,
                LookAgainSettings(),
                framework_version,
                datetime.now(UTC),
            )
        except LookAgainError as error:
            print(f"error: {error}", file=sys.stderr)
            return 1
        out_path = write_outputs(args.out_dir, session, result)
        by_class = Counter(box.class_name for box in result.recovered)
        recovered = ", ".join(f"{n} {name}" for name, n in sorted(by_class.items())) or "none"
        print(f"{session.session_id}: recovered {recovered} -> {out_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
