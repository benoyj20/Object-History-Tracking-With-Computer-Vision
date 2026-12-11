"""Where a class's boxes went between two photos: the geometry behind moved events.

The counting tracker (`class_counter`) decides *when* two photos are compared; this module
decides *what moved* between them. Like counting, it never tells objects of one class apart:
"a cup moved" means some box of class cup is no longer where one was and a box of that class
is now somewhere new. It cannot see two identical cups trading places, and it cannot tell a
cup taken away from one spot while another cup is put down elsewhere from one cup moving.

A box's position is the middle of its bottom edge, where the object meets the counter, in
units of the photo's long side. Photos are lined up from the counter's own texture
(`keypoint_alignment`): the homography between consecutive photos maps the countertop plane,
so it carries the point where an object stands correctly, while a box's centre (halfway up a
tall glass) is off that plane. Earlier positions are carried into the later photo's
coordinates. When two photos cannot be lined up, nothing is said about moves across that gap:
it is unknown, not "nothing moved".
"""

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

import numpy as np
from PIL import Image
from scipy.optimize import linear_sum_assignment

from objhist_tracking.camera_alignment import Point
from objhist_tracking.keypoint_alignment import (
    Homography,
    KeypointSettings,
    estimate_homography,
    photo_keypoints,
)
from objhist_tracking.tracker import TrackerDetection, TrackerFrame, TrackerInputError

MIN_MOVE_DISTANCE = 0.08
"""How far, in long-side units after lining the photos up, the point where a box stands must
shift to be a move. On the first-kitchen sessions (2026-12-11), boxes of objects left in place
landed a median 0.005 from their earlier spot after keypoint alignment, and objects that were
rearranged moved 0.1 to 0.6. Provisional: chosen by reasoning on these measurements, not on
labelled moves, of which there are none yet."""

PhotoLoader = Callable[[str], Image.Image]
"""Returns the upright photo (EXIF orientation applied, as detection boxes are) of a frame ID."""


@dataclass(frozen=True)
class MoveSettings:
    min_move_distance: float = MIN_MOVE_DISTANCE
    keypoints: KeypointSettings = field(default_factory=KeypointSettings)

    def __post_init__(self) -> None:
        if not math.isfinite(self.min_move_distance) or self.min_move_distance <= 0:
            raise TrackerInputError(f"min_move_distance {self.min_move_distance} must be above 0")

    def as_record(self) -> dict[str, str | float | int]:
        return {
            "min_move_distance": self.min_move_distance,
            "move_position": "box bottom centre",
            **self.keypoints.as_record(),
        }


@dataclass(frozen=True)
class PlacedBox:
    """One detection's standing point, carried into the coordinates of the latest photo seen."""

    detection_id: int
    frame_id: str
    position: Point

    def carried(self, transform: Homography) -> "PlacedBox":
        return PlacedBox(self.detection_id, self.frame_id, transform.apply(self.position))


@dataclass(frozen=True)
class BoxShift:
    before: PlacedBox
    after: PlacedBox
    distance: float
    """Between the two standing points after lining the photos up, in long-side units."""


def placed_boxes(frame: TrackerFrame, min_confidence: float) -> dict[str, tuple[PlacedBox, ...]]:
    """Each class's counted boxes in this photo, as long-side-unit standing points."""
    long_side_px = max(frame.image_width_px, frame.image_height_px)
    by_class: dict[str, list[PlacedBox]] = {}
    for detection in frame.detections:
        if detection.confidence >= min_confidence:
            by_class.setdefault(detection.class_name, []).append(
                PlacedBox(
                    detection.detection_id, frame.frame_id, _standing_point(detection, long_side_px)
                )
            )
    return {name: tuple(boxes) for name, boxes in by_class.items()}


def camera_moves(
    frames: Sequence[TrackerFrame], load_photo: PhotoLoader, settings: KeypointSettings
) -> tuple[Homography | None, ...]:
    """The camera move between each consecutive pair of photos (one fewer than the photos),
    None where they cannot be lined up. Keypoints inside any detection box, whatever its
    confidence, are ignored: objects may have moved, and the counter is the reference."""
    moves: list[Homography | None] = []
    previous = None
    for frame in frames:
        photo = load_photo(frame.frame_id)
        if (photo.width, photo.height) != (frame.image_width_px, frame.image_height_px):
            raise TrackerInputError(
                f"photo {frame.frame_id} is {photo.width}x{photo.height} px, but its detections "
                f"were made on {frame.image_width_px}x{frame.image_height_px} px"
            )
        current = photo_keypoints(photo, [d.box for d in frame.detections], settings)
        if previous is not None:
            alignment = estimate_homography(previous, current, settings)
            moves.append(None if alignment is None else alignment.transform)
        previous = current
    return tuple(moves)


def moved_boxes(
    before: Sequence[PlacedBox], after: Sequence[PlacedBox], settings: MoveSettings
) -> tuple[BoxShift, ...]:
    """Pair one class's earlier boxes (already carried into the later photo's coordinates)
    with its later ones, one to one, keeping the total distance smallest, and return the pairs
    that moved at least `min_move_distance`. With different numbers of boxes, the extra ones
    stay unpaired: they are the items counting records as added or removed."""
    if not before or not after:
        return ()
    distances = np.array(
        [[math.dist(b.position, a.position) for a in after] for b in before], dtype=np.float64
    )
    rows, columns = linear_sum_assignment(distances)
    shifts = [
        BoxShift(before[row], after[column], float(distances[row, column]))
        for row, column in zip(rows, columns, strict=True)
        if distances[row, column] >= settings.min_move_distance
    ]
    return tuple(sorted(shifts, key=lambda s: (s.after.position, s.before.position)))


def _standing_point(detection: TrackerDetection, long_side_px: int) -> Point:
    box = detection.box
    return ((box.x_min + box.x_max) / 2 / long_side_px, box.y_max / long_side_px)
