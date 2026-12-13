"""Where a class's boxes went between two photos: the geometry behind moved events.

The counting tracker (`class_counter`) decides *when* two photos are compared; this module
decides *what moved* between them. Like counting, it never tells objects of one class apart:
"a cup moved" means some box of class cup is no longer where one was and a box of that class
is now somewhere new. It cannot see two identical cups trading places, and it cannot tell a
cup taken away from one spot while another cup is put down elsewhere from one cup moving.

A box's position is the middle of its bottom edge, where the object meets the counter, in
units of the photo's long side. Positions in different photos are compared directly: moves
assume a fixed camera, such as a phone on a stand, so the same spot on the counter is the same
pixel in every photo (ADR 0012). If the camera moves between photos, every object appears to
move with it, and those false moves are recorded as moves.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
from scipy.optimize import linear_sum_assignment

from objhist_tracking.camera_alignment import Point
from objhist_tracking.tracker import TrackerDetection, TrackerFrame, TrackerInputError

MIN_MOVE_DISTANCE = 0.08
"""How far, in long-side units, the point where a box stands must shift to be a move. Objects
left in place on a stand video line up within about 0.004 (Benoy, 2026-12-12). On the
handheld first-kitchen sessions, where the camera itself shifted a median 0.020 and at most
0.062 between photos, rearranged objects moved 0.1 to 0.6. Provisional: chosen by reasoning on
these measurements, not on labelled moves, of which there are none yet."""

CAMERA_ASSUMPTION = "fixed"
"""Recorded with every run: positions are compared without lining the photos up."""


@dataclass(frozen=True)
class MoveSettings:
    min_move_distance: float = MIN_MOVE_DISTANCE

    def __post_init__(self) -> None:
        if not math.isfinite(self.min_move_distance) or self.min_move_distance <= 0:
            raise TrackerInputError(f"min_move_distance {self.min_move_distance} must be above 0")

    def as_record(self) -> dict[str, str | float | int]:
        return {
            "min_move_distance": self.min_move_distance,
            "move_position": "box bottom centre",
            "camera": CAMERA_ASSUMPTION,
        }


@dataclass(frozen=True)
class PlacedBox:
    """One detection's standing point in its photo."""

    detection_id: int
    frame_id: str
    position: Point


@dataclass(frozen=True)
class BoxShift:
    before: PlacedBox
    after: PlacedBox
    distance: float
    """Between the two standing points, in long-side units."""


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


def moved_boxes(
    before: Sequence[PlacedBox], after: Sequence[PlacedBox], settings: MoveSettings
) -> tuple[BoxShift, ...]:
    """Pair one class's earlier boxes with its later ones, one to one, keeping the total
    distance smallest, and return the pairs that moved at least `min_move_distance`. With
    different numbers of boxes, the extra ones stay unpaired: they are the items counting
    records as added or removed."""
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
