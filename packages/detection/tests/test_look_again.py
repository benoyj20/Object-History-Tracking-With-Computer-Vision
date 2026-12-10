"""Look-again tests on synthetic photos: coloured rectangles and a stub detector that finds them.

The stub detector returns, for each known colour in the image it is given, the bounding box of
that colour's pixels, so boxes come out in the crop's own pixels as a real detector's would.
"""

import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from objhist_core import BoundingBox, Detection, DetectorRun, FrameDetections, SessionDetections
from objhist_detection import look_again
from objhist_detection.annotation import PixelBox
from objhist_detection.look_again import (
    LOOK_AGAIN_MIN_CONFIDENCE,
    LookAgainResult,
    LookAgainSettings,
    look_again_session,
    output_paths,
    photo_loader,
    read_sessions,
    write_outputs,
)
from objhist_detection.tiled_inference import ScoredBox

SESSION_ID = "2026-01-01-synthetic"
BASE_VERSION = "yolo26s-synthetic-0123456789ab-single1280-merged"
PHOTO_WIDTH_PX, PHOTO_HEIGHT_PX = 400, 300
FIRST_CAPTURE = datetime(2026, 1, 1, 12, 0, tzinfo=UTC)
CREATED_AT = datetime(2026, 1, 2, tzinfo=UTC)
DETECTED_CONFIDENCE = 0.9
WEAK_CONFIDENCE = 0.15
"""What the stub gives a missed item: below the 0.25 threshold, above the look-again floor."""

Colour = tuple[int, int, int]
RED, GREEN, BLUE, ORANGE = (220, 0, 0), (0, 200, 0), (0, 0, 220), (250, 150, 0)


@dataclass(frozen=True)
class Item:
    class_name: str
    colour: Colour
    box: tuple[int, int, int, int]
    """x_min, y_min, x_max, y_max in the first photo; exclusive maxima, as `Image.paste`."""


CUP = Item("cup", RED, (20, 20, 80, 80))
PLATE = Item("plate", GREEN, (150, 30, 260, 120))
KNIFE = Item("knife", BLUE, (300, 50, 320, 200))
FORK = Item("fork", ORANGE, (100, 160, 120, 280))
"""Cup, plate, and knife stay detected, so three objects line up for the camera alignment."""


@dataclass(frozen=True)
class Photo:
    drawn: tuple[Item, ...]
    detected: tuple[Item, ...]
    shift_px: tuple[int, int] = (0, 0)
    """Camera movement: every item appears moved by this much."""


def shifted(box: tuple[int, int, int, int], shift_px: tuple[int, int]) -> tuple[int, ...]:
    dx, dy = shift_px
    return (box[0] + dx, box[1] + dy, box[2] + dx, box[3] + dy)


def make_session(tmp_path: Path, photos: Sequence[Photo]) -> tuple[SessionDetections, Path]:
    """Write the photos as PNG (exact colours) and return their detections and the folder."""
    sequences_dir = tmp_path / "sequences"
    (sequences_dir / SESSION_ID).mkdir(parents=True)
    frames = []
    for index, photo in enumerate(photos):
        image = Image.new("RGB", (PHOTO_WIDTH_PX, PHOTO_HEIGHT_PX), "white")
        for item in photo.drawn:
            image.paste(item.colour, shifted(item.box, photo.shift_px))
        filename = f"photo{index}.png"
        image.save(sequences_dir / SESSION_ID / filename)
        detections = []
        for item in photo.detected:
            x_min, y_min, x_max, y_max = shifted(item.box, photo.shift_px)
            detections.append(
                Detection(
                    class_name=item.class_name,
                    confidence=DETECTED_CONFIDENCE,
                    box=BoundingBox(
                        x_min=x_min, y_min=y_min, x_max=min(x_max, PHOTO_WIDTH_PX), y_max=y_max
                    ),
                )
            )
        frames.append(
            FrameDetections(
                frame_id=f"{SESSION_ID}/{filename}",
                captured_at=FIRST_CAPTURE + timedelta(minutes=index),
                image_width_px=PHOTO_WIDTH_PX,
                image_height_px=PHOTO_HEIGHT_PX,
                detector_version=BASE_VERSION,
                detections=tuple(detections),
            )
        )
    session = SessionDetections(
        session_id=SESSION_ID,
        created_at=FIRST_CAPTURE,
        capture_time_source="manifest",
        detector=DetectorRun(
            version=BASE_VERSION,
            weights_sha256="0" * 64,
            class_names=("cup", "fork", "glass", "knife", "plate", "spoon"),
            confidence_threshold=0.25,
            settings={"mode": "single", "confidence_threshold": 0.25},
            framework_version="ultralytics test",
        ),
        frames=tuple(frames),
    )
    return session, sequences_dir


@dataclass
class ColourDetector:
    """Stub detector: each known colour in the image is one box of its class."""

    found_as: dict[Colour, tuple[str, float]]
    calls: list[tuple[tuple[int, int], int, float]] = field(default_factory=list)

    def __call__(
        self, image: Image.Image, inference_px: int, confidence_threshold: float
    ) -> list[ScoredBox]:
        self.calls.append((image.size, inference_px, confidence_threshold))
        pixels = np.asarray(image)
        boxes = []
        for colour, (class_name, confidence) in self.found_as.items():
            ys, xs = np.nonzero(np.all(pixels == colour, axis=-1))
            if len(xs) and confidence >= confidence_threshold:
                box = PixelBox(float(xs.min()), float(ys.min()), xs.max() + 1.0, ys.max() + 1.0)
                boxes.append(ScoredBox(class_name, confidence, box))
        return boxes


def run(
    tmp_path: Path, photos: Sequence[Photo], detector: ColourDetector
) -> tuple[SessionDetections, LookAgainResult]:
    session, sequences_dir = make_session(tmp_path, photos)
    result = look_again_session(
        session,
        photo_loader(sequences_dir),
        detector,
        LookAgainSettings(),
        "ultralytics test",
        CREATED_AT,
    )
    return session, result


def class_boxes(frame: FrameDetections, class_name: str) -> list[Detection]:
    return [d for d in frame.detections if d.class_name == class_name]


ALL = (CUP, PLATE, KNIFE, FORK)
WITHOUT_FORK = (CUP, PLATE, KNIFE)
WEAK_FORK = ColourDetector({ORANGE: ("fork", WEAK_CONFIDENCE)})


def test_item_missed_in_two_photos_in_view_is_recovered_in_both(tmp_path: Path) -> None:
    detector = ColourDetector({ORANGE: ("fork", WEAK_CONFIDENCE)})
    photos = [
        Photo(ALL, ALL),
        Photo(ALL, WITHOUT_FORK, shift_px=(10, 5)),
        Photo(ALL, WITHOUT_FORK, shift_px=(14, 8)),
    ]
    original, result = run(tmp_path, photos, detector)

    for index, photo in enumerate(photos[1:], start=1):
        frame = result.session.frames[index]
        # The original detections are kept as they were, the recovered box after them.
        assert frame.detections[:-1] == original.frames[index].detections
        (fork,) = class_boxes(frame, "fork")
        assert fork.confidence == WEAK_CONFIDENCE
        expected = shifted(FORK.box, photo.shift_px)
        assert (fork.box.x_min, fork.box.y_min, fork.box.x_max, fork.box.y_max) == expected
    assert result.session.frames[0].detections == original.frames[0].detections
    assert [box.carried_from_recovered for box in result.recovered] == [False, True]
    assert [box.carried_from_frame_id for box in result.recovered] == [
        f"{SESSION_ID}/photo0.png",
        f"{SESSION_ID}/photo1.png",
    ]
    assert result.looks["recovered"] == 2
    # The crop was searched at the lower floor, not the detector's own threshold.
    assert {call[2] for call in detector.calls} == {LOOK_AGAIN_MIN_CONFIDENCE}


def test_item_not_found_in_the_first_missed_photo_is_looked_for_in_the_next(
    tmp_path: Path,
) -> None:
    # Hidden in photo 1 (a hand over it, say), visible but missed again in photo 2.
    photos = [
        Photo(ALL, ALL),
        Photo(WITHOUT_FORK, WITHOUT_FORK, shift_px=(10, 5)),
        Photo(ALL, WITHOUT_FORK, shift_px=(14, 8)),
    ]
    _, result = run(tmp_path, photos, ColourDetector({ORANGE: ("fork", WEAK_CONFIDENCE)}))

    (recovered,) = result.recovered
    assert recovered.frame_id == f"{SESSION_ID}/photo2.png"
    assert recovered.carried_from_frame_id == f"{SESSION_ID}/photo0.png"
    assert recovered.photos_since_source == 2
    assert [len(class_boxes(frame, "fork")) for frame in result.session.frames] == [1, 0, 1]


def test_carried_box_mostly_outside_the_photo_is_not_looked_at(tmp_path: Path) -> None:
    edge_fork = Item("fork", ORANGE, (372, 160, 398, 280))
    detector = ColourDetector({ORANGE: ("fork", WEAK_CONFIDENCE)})
    photos = [
        Photo((CUP, PLATE, KNIFE, edge_fork), (CUP, PLATE, KNIFE, edge_fork)),
        # The camera moved: everything appears 40 px to the right, the fork beyond the edge.
        Photo(WITHOUT_FORK, WITHOUT_FORK, shift_px=(40, 0)),
    ]
    _, result = run(tmp_path, photos, detector)

    assert detector.calls == []
    assert result.recovered == ()
    assert result.looks["carries_outside_photo"] == 1


def test_no_look_again_without_a_trusted_alignment(tmp_path: Path) -> None:
    detector = ColourDetector({ORANGE: ("fork", WEAK_CONFIDENCE), BLUE: ("knife", 0.2)})
    # Only the cup and the plate are detected: two points always fit, so they prove nothing.
    photos = [Photo(ALL, ALL), Photo(ALL, (CUP, PLATE), shift_px=(10, 5))]
    _, result = run(tmp_path, photos, detector)

    assert detector.calls == []
    assert result.recovered == ()
    assert result.looks["class_drops_without_alignment"] == 2


def test_real_removal_adds_nothing(tmp_path: Path) -> None:
    detector = ColourDetector({ORANGE: ("fork", WEAK_CONFIDENCE)})
    photos = [Photo(ALL, ALL), Photo(WITHOUT_FORK, WITHOUT_FORK, shift_px=(10, 5))]
    original, result = run(tmp_path, photos, detector)

    assert len(detector.calls) == 1
    assert result.recovered == ()
    assert result.looks["crops_without_match"] == 1
    for before, after in zip(original.frames, result.session.frames, strict=True):
        assert after.detections == before.detections


def test_box_of_another_class_is_ignored(tmp_path: Path) -> None:
    detector = ColourDetector({ORANGE: ("spoon", 0.6)})
    photos = [Photo(ALL, ALL), Photo(ALL, WITHOUT_FORK, shift_px=(10, 5))]
    _, result = run(tmp_path, photos, detector)

    assert result.recovered == ()
    assert result.looks["boxes_rejected_other_class"] == 1
    assert class_boxes(result.session.frames[1], "spoon") == []


def test_box_already_in_the_photo_is_not_counted_twice(tmp_path: Path) -> None:
    # Two forks side by side; the second is really taken away. Its carried box contains the
    # first fork's centre, and the detector finds the first fork in that crop.
    second_fork = Item("fork", ORANGE, (104, 165, 124, 285))
    detector = ColourDetector({ORANGE: ("fork", 0.8)})
    photos = [
        Photo(ALL, (*ALL, second_fork)),
        Photo(ALL, ALL, shift_px=(10, 5)),
        Photo(ALL, ALL, shift_px=(12, 6)),
    ]
    _, result = run(tmp_path, photos, detector)

    assert result.recovered == ()
    # Photos 1 and 2 are both compared with photo 0, the last one that showed two forks.
    assert result.looks["boxes_rejected_duplicate"] == 2
    assert [len(class_boxes(frame, "fork")) for frame in result.session.frames] == [2, 1, 1]


def test_outputs_are_new_files_with_traceable_version_and_settings(tmp_path: Path) -> None:
    photos = [Photo(ALL, ALL), Photo(ALL, WITHOUT_FORK, shift_px=(10, 5))]
    session, sequences_dir = make_session(tmp_path, photos)
    source = tmp_path / "detections" / BASE_VERSION / f"{SESSION_ID}.json"
    source.parent.mkdir(parents=True)
    source.write_text(session.model_dump_json(indent=2) + "\n", encoding="utf-8")
    original_bytes = source.read_bytes()

    ((_, read_back),) = read_sessions([source.parent])
    result = look_again_session(
        read_back,
        photo_loader(sequences_dir),
        WEAK_FORK,
        LookAgainSettings(),
        "ultralytics test",
        CREATED_AT,
    )
    out_dir = tmp_path / "look-again"
    written = write_outputs(out_dir, read_back, result)

    assert source.read_bytes() == original_bytes
    detections_path, report_path = output_paths(out_dir, read_back)
    assert written == detections_path
    assert detections_path == out_dir / f"{BASE_VERSION}-lookagain-v1" / f"{SESSION_ID}.json"
    new = SessionDetections.model_validate_json(detections_path.read_text(encoding="utf-8"))
    assert new.detector.version == f"{BASE_VERSION}-lookagain-v1"
    assert {frame.detector_version for frame in new.frames} == {new.detector.version}
    # The counter counts at the record's threshold, so it must reach the recovered boxes.
    assert new.detector.confidence_threshold == LOOK_AGAIN_MIN_CONFIDENCE
    assert new.detector.weights_sha256 == session.detector.weights_sha256
    settings = new.detector.settings
    assert settings["confidence_threshold"] == 0.25
    assert settings["look_again_base_detector_version"] == BASE_VERSION
    assert settings["look_again_base_confidence_threshold"] == 0.25
    assert settings["look_again_min_confidence"] == LOOK_AGAIN_MIN_CONFIDENCE
    assert settings["look_again_version"] == "lookagain-v1"
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["base_detector_version"] == BASE_VERSION
    (recovered,) = report["recovered"]
    assert recovered["frame_id"] == f"{SESSION_ID}/photo1.png"
    assert recovered["class_name"] == "fork"
    assert recovered["confidence"] == WEAK_CONFIDENCE
    assert set(recovered) >= {"carried_box", "found_box", "crop_box"}
    # The review list is not in the folder `import_detections` reads.
    assert sorted(path.name for path in detections_path.parent.glob("*.json")) == [
        f"{SESSION_ID}.json"
    ]


def test_look_again_output_cannot_be_looked_at_again(tmp_path: Path) -> None:
    photos = [Photo(ALL, ALL), Photo(ALL, WITHOUT_FORK, shift_px=(10, 5))]
    _, result = run(tmp_path, photos, WEAK_FORK)
    with pytest.raises(look_again.LookAgainError, match="already been looked at again"):
        look_again.look_again_detector(
            result.session.detector, LookAgainSettings(), "ultralytics test"
        )


def test_cli_refuses_weights_that_did_not_make_the_detections(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    photos = [Photo(ALL, ALL)]
    session, sequences_dir = make_session(tmp_path, photos)
    source = tmp_path / f"{SESSION_ID}.json"
    source.write_text(session.model_dump_json(), encoding="utf-8")
    weights = tmp_path / "other.pt"
    weights.write_bytes(b"not the weights that made the detections")

    exit_code = look_again.main(
        [str(source), "--weights", str(weights), "--sequences-dir", str(sequences_dir)]
    )

    assert exit_code == 1
    assert "was made with weights" in capsys.readouterr().err
