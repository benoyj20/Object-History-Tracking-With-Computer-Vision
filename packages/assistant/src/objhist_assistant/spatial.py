"""Where detected objects are in one photo, relative to the image and to each other.

Everything here describes a single photo as the camera saw it. Left, right, top, and bottom
are image directions, not directions in the kitchen, and higher in the image usually means
farther from the camera. Relations are only ever computed between objects of the same photo:
photos of different sessions may be taken from different camera positions, so their positions
are not comparable.

Labels such as "cup 1" and "cup 2" number one class's boxes in this photo from left to right.
They are not identities: "cup 1" in another photo may be a different cup.
"""

import math
from collections import Counter
from dataclasses import dataclass
from typing import Literal

REGION_FRACTION = 1 / 3
"""The image is split into thirds across and down to name an object's region."""

GAP_TIE_TOLERANCE = 1e-9
"""Gaps closer than this are equal, so every equally near neighbour is reported."""

HorizontalRegion = Literal["left", "centre", "right"]
VerticalRegion = Literal["top", "middle", "bottom"]
HorizontalSide = Literal["left", "right"]
VerticalSide = Literal["above", "below"]


@dataclass(frozen=True)
class Box:
    """A detection in pixels, as stored in the history."""

    class_name: str
    confidence: float
    x_min_px: float
    y_min_px: float
    x_max_px: float
    y_max_px: float


@dataclass(frozen=True)
class Neighbour:
    label: str
    gap: float
    """Edge-to-edge distance between the two boxes as a fraction of the image width; 0 when
    they touch or overlap."""
    horizontal: HorizontalSide | None
    """"left" when this object's whole box lies left of the neighbour's whole box (its right
    edge at or before the neighbour's left edge), "right" the other way round; None when the
    two boxes share some width. An object lies inside its box, so a side given here holds for
    the objects themselves, whatever empty margin either box has."""
    vertical: VerticalSide | None
    """"above" or "below" in the image, on the same whole-box rule; None when the boxes share
    some height. Both None means the boxes overlap: the objects may or may not touch."""


@dataclass(frozen=True)
class PlacedObject:
    label: str
    class_name: str
    confidence: float
    left: float
    top: float
    right: float
    bottom: float
    """Box edges as fractions of the image width (left, right) and height (top, bottom),
    clipped to the image."""
    centre_x: float
    centre_y: float
    horizontal: HorizontalRegion
    vertical: VerticalRegion
    nearest: tuple[Neighbour, ...]
    """The closest other object, or all of them when several are equally close."""
    overlaps: tuple[str, ...]
    """Labels of objects whose boxes overlap this one."""


def placement_order(boxes: list[Box], image_width_px: int, image_height_px: int) -> list[int]:
    """Where each box (in the given order) ends up in `place_objects`' list."""
    if image_width_px <= 0 or image_height_px <= 0:
        raise ValueError("image size must be positive")
    clipped = [_clip(box, image_width_px, image_height_px) for box in boxes]
    position = [0] * len(clipped)
    for placed_index, box_index in enumerate(_left_to_right(clipped)):
        position[box_index] = placed_index
    return position


def _left_to_right(boxes: list[Box]) -> list[int]:
    """Box indexes by centre, left to right, then top to bottom, then given order."""
    return sorted(range(len(boxes)), key=lambda i: (_centre_x(boxes[i]), _centre_y(boxes[i]), i))


def place_objects(
    boxes: list[Box], image_width_px: int, image_height_px: int
) -> tuple[PlacedObject, ...]:
    """Describe each box of one photo, ordered left to right (by centre, then top to bottom)."""
    if image_width_px <= 0 or image_height_px <= 0:
        raise ValueError("image size must be positive")
    clipped = [_clip(box, image_width_px, image_height_px) for box in boxes]
    ordered = [clipped[i] for i in _left_to_right(clipped)]
    labels = _labels(ordered)

    placed = []
    for index, box in enumerate(ordered):
        others = [j for j in range(len(ordered)) if j != index]
        gaps = {j: _gap_px(box, ordered[j]) / image_width_px for j in others}
        smallest = min(gaps.values(), default=None)
        nearest = tuple(
            Neighbour(
                labels[j],
                _round(gap),
                _side(
                    box.x_max_px,
                    box.x_min_px,
                    ordered[j].x_min_px,
                    ordered[j].x_max_px,
                    "left",
                    "right",
                ),
                _side(
                    box.y_max_px,
                    box.y_min_px,
                    ordered[j].y_min_px,
                    ordered[j].y_max_px,
                    "above",
                    "below",
                ),
            )
            for j, gap in gaps.items()
            if smallest is not None and gap - smallest <= GAP_TIE_TOLERANCE
        )
        centre_x = _centre_x(box) / image_width_px
        centre_y = _centre_y(box) / image_height_px
        placed.append(
            PlacedObject(
                label=labels[index],
                class_name=box.class_name,
                confidence=_round(box.confidence),
                left=_round(box.x_min_px / image_width_px),
                top=_round(box.y_min_px / image_height_px),
                right=_round(box.x_max_px / image_width_px),
                bottom=_round(box.y_max_px / image_height_px),
                centre_x=_round(centre_x),
                centre_y=_round(centre_y),
                horizontal=_third(centre_x, ("left", "centre", "right")),
                vertical=_third(centre_y, ("top", "middle", "bottom")),
                nearest=nearest,
                overlaps=tuple(labels[j] for j in others if _overlap(box, ordered[j])),
            )
        )
    return tuple(placed)


def _labels(ordered: list[Box]) -> list[str]:
    seen: Counter[str] = Counter()
    labels = []
    for box in ordered:
        seen[box.class_name] += 1
        labels.append(f"{box.class_name} {seen[box.class_name]}")
    return labels


def _clip(box: Box, width_px: int, height_px: int) -> Box:
    # Detectors can place a box edge slightly outside the image; positions are reported
    # within it.
    return Box(
        box.class_name,
        box.confidence,
        min(max(box.x_min_px, 0.0), width_px),
        min(max(box.y_min_px, 0.0), height_px),
        min(max(box.x_max_px, 0.0), width_px),
        min(max(box.y_max_px, 0.0), height_px),
    )


def _centre_x(box: Box) -> float:
    return (box.x_min_px + box.x_max_px) / 2


def _centre_y(box: Box) -> float:
    return (box.y_min_px + box.y_max_px) / 2


def _gap_px(a: Box, b: Box) -> float:
    dx = max(b.x_min_px - a.x_max_px, a.x_min_px - b.x_max_px, 0.0)
    dy = max(b.y_min_px - a.y_max_px, a.y_min_px - b.y_max_px, 0.0)
    return math.hypot(dx, dy)


def _side[Side: str](
    own_max: float, own_min: float, other_min: float, other_max: float, before: Side, after: Side
) -> Side | None:
    """`before` when the own box ends at or before the other begins along one axis, `after`
    when it begins at or after the other ends, None when they share some extent."""
    if own_max <= other_min:
        return before
    if own_min >= other_max:
        return after
    return None


def _overlap(a: Box, b: Box) -> bool:
    return min(a.x_max_px, b.x_max_px) > max(a.x_min_px, b.x_min_px) and min(
        a.y_max_px, b.y_max_px
    ) > max(a.y_min_px, b.y_min_px)


def _third[Region: str](fraction: float, names: tuple[Region, Region, Region]) -> Region:
    if fraction < REGION_FRACTION:
        return names[0]
    if fraction < 2 * REGION_FRACTION:
        return names[1]
    return names[2]


def _round(value: float) -> float:
    return round(value, 3)
