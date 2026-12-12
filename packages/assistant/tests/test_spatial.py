"""Positions and relations of the objects in one photo."""

import re
import typing

import pytest

from objhist_assistant.spatial import (
    Box,
    HorizontalPlace,
    PlacedObject,
    VerticalPlace,
    place_objects,
    position_words,
)

WIDTH_PX = 1000
HEIGHT_PX = 500


def box(name: str, x_min: float, y_min: float, x_max: float, y_max: float) -> Box:
    return Box(name, 0.9, x_min, y_min, x_max, y_max)


def test_no_boxes_place_nothing() -> None:
    assert place_objects([], WIDTH_PX, HEIGHT_PX) == ()


def test_single_object_has_no_neighbours() -> None:
    (only,) = place_objects([box("cup", 100, 100, 200, 200)], WIDTH_PX, HEIGHT_PX)

    assert (only.label, only.nearest, only.overlaps) == ("cup 1", (), ())


def test_positions_are_fractions_of_the_image() -> None:
    (cup,) = place_objects([box("cup", 100, 100, 300, 200)], WIDTH_PX, HEIGHT_PX)

    assert (cup.left, cup.top, cup.right, cup.bottom) == (0.1, 0.2, 0.3, 0.4)
    assert (cup.centre_x, cup.centre_y) == (0.2, 0.3)


def test_objects_are_ordered_and_numbered_left_to_right() -> None:
    placed = place_objects(
        [
            box("cup", 800, 0, 900, 100),
            box("plate", 400, 0, 500, 100),
            box("cup", 0, 0, 100, 100),
        ],
        WIDTH_PX,
        HEIGHT_PX,
    )

    assert [o.label for o in placed] == ["cup 1", "plate 1", "cup 2"]


def test_equal_centres_are_ordered_top_to_bottom() -> None:
    placed = place_objects(
        [box("knife", 0, 300, 100, 400), box("fork", 0, 0, 100, 100)], WIDTH_PX, HEIGHT_PX
    )

    assert [o.label for o in placed] == ["fork 1", "knife 1"]


@pytest.mark.parametrize(
    ("x_min", "y_min", "region"),
    [
        (0, 0, ("top", "left")),
        (450, 200, ("middle", "centre")),
        (900, 450, ("bottom", "right")),
    ],
)
def test_regions_split_the_image_into_thirds(
    x_min: float, y_min: float, region: tuple[str, str]
) -> None:
    (placed,) = place_objects(
        [box("cup", x_min, y_min, x_min + 100, y_min + 50)],
        WIDTH_PX,
        HEIGHT_PX,
    )

    assert (placed.vertical, placed.horizontal) == region


def test_centre_on_a_third_line_belongs_to_the_next_region() -> None:
    (placed,) = place_objects([box("cup", 250, 0, 350, 50)], 900, HEIGHT_PX)  # centre 300 px

    assert placed.horizontal == "centre"


def test_nearest_uses_the_gap_between_box_edges() -> None:
    # The plate's centre is farther from the cup than the knife's, but its edge is closer.
    placed = place_objects(
        [
            box("cup", 0, 0, 100, 100),
            box("plate", 120, 0, 520, 100),
            box("knife", 150, 0, 170, 100),
        ],
        WIDTH_PX,
        HEIGHT_PX,
    )

    cup = next(o for o in placed if o.class_name == "cup")
    assert [(n.label, n.gap) for n in cup.nearest] == [("plate 1", 0.02)]


def test_equally_near_neighbours_are_all_reported() -> None:
    placed = place_objects(
        [box("cup", 0, 0, 100, 100), box("fork", 120, 0, 160, 100), box("knife", 180, 0, 220, 100)],
        WIDTH_PX,
        HEIGHT_PX,
    )

    fork = next(o for o in placed if o.class_name == "fork")
    assert [n.label for n in fork.nearest] == ["cup 1", "knife 1"]


def test_overlapping_boxes_have_no_gap() -> None:
    placed = place_objects(
        [
            box("plate", 0, 0, 300, 300),
            box("cup", 100, 100, 200, 200),
            box("fork", 400, 0, 450, 50),
        ],
        WIDTH_PX,
        HEIGHT_PX,
    )

    plate, cup, fork = (
        next(o for o in placed if o.class_name == n) for n in ("plate", "cup", "fork")
    )
    assert plate.overlaps == ("cup 1",) and cup.overlaps == ("plate 1",)
    assert [(n.label, n.gap) for n in cup.nearest] == [("plate 1", 0.0)]
    assert fork.overlaps == ()


def test_touching_boxes_do_not_overlap() -> None:
    placed = place_objects(
        [box("cup", 0, 0, 100, 100), box("plate", 100, 0, 200, 100)], WIDTH_PX, HEIGHT_PX
    )

    assert all(o.overlaps == () for o in placed)
    assert placed[0].nearest[0].gap == 0.0


def test_diagonal_gap() -> None:
    placed = place_objects(
        [box("cup", 0, 0, 100, 100), box("plate", 130, 140, 200, 200)], WIDTH_PX, HEIGHT_PX
    )

    assert placed[0].nearest[0].gap == 0.05  # hypot(30, 40) px of a 1000 px wide image


def where(placed: tuple[PlacedObject, ...], class_name: str, other: str) -> str:
    found = next(o for o in placed if o.class_name == class_name)
    return next(n.position for n in found.others if n.label == other)


def two(a: Box, b: Box) -> tuple[PlacedObject, ...]:
    return place_objects([a, b], WIDTH_PX, HEIGHT_PX)


def test_a_box_wholly_to_one_side_is_left_or_right_of_the_other() -> None:
    # The knife's box starts where the plate's ends and they share some height.
    placed = two(box("plate", 100, 100, 400, 300), box("knife", 400, 150, 430, 350))

    assert where(placed, "knife", "plate 1") == "right of plate 1"
    assert where(placed, "plate", "knife 1") == "left of knife 1"


def test_up_and_down_say_in_the_photo() -> None:
    placed = two(box("cup", 100, 0, 200, 90), box("plate", 50, 100, 400, 300))

    assert where(placed, "cup", "plate 1") == "above plate 1 in the photo"
    assert where(placed, "plate", "cup 1") == "below cup 1 in the photo"


def test_a_diagonal_box_gets_both_sides() -> None:
    placed = two(box("cup", 0, 0, 100, 100), box("plate", 130, 140, 200, 200))

    assert where(placed, "cup", "plate 1") == "above and left of plate 1 in the photo"


def test_a_box_sticking_out_past_one_edge_is_at_that_edge() -> None:
    placed = two(box("spoon", 50, 150, 150, 250), box("plate", 100, 100, 400, 300))

    assert where(placed, "spoon", "plate 1") == "at the left edge of plate 1"


def test_a_box_sticking_out_past_two_edges_is_at_that_corner() -> None:
    placed = two(box("spoon", 50, 50, 150, 150), box("plate", 100, 100, 400, 300))

    assert where(placed, "spoon", "plate 1") == "at the top-left corner of plate 1 in the photo"
    assert where(placed, "plate", "spoon 1") == "at the bottom-right corner of spoon 1 in the photo"


def test_a_box_inside_another_is_inside_its_outline() -> None:
    placed = two(box("fork", 150, 150, 200, 250), box("plate", 100, 100, 400, 300))

    assert where(placed, "fork", "plate 1") == "inside the outline of plate 1 in the photo"
    assert (
        where(placed, "plate", "fork 1")
        == "around fork 1 in the photo, which lies inside its outline"
    )


def test_a_box_sticking_out_on_both_sides_lies_across() -> None:
    placed = two(box("knife", 50, 180, 450, 220), box("plate", 100, 100, 400, 300))

    assert where(placed, "knife", "plate 1") == "across plate 1 in the photo"


def test_others_lists_every_other_object_nearest_first() -> None:
    placed = place_objects(
        [box("cup", 0, 0, 100, 100), box("fork", 300, 0, 340, 100), box("knife", 120, 0, 140, 100)],
        WIDTH_PX,
        HEIGHT_PX,
    )

    cup = next(o for o in placed if o.class_name == "cup")
    assert [(n.label, n.position) for n in cup.others] == [
        ("knife 1", "left of knife 1"),
        ("fork 1", "left of fork 1"),
    ]


@pytest.mark.parametrize("horizontal", typing.get_args(HorizontalPlace))
@pytest.mark.parametrize("vertical", typing.get_args(VerticalPlace))
def test_no_position_calls_objects_close_or_their_boxes_overlapping(
    horizontal: HorizontalPlace, vertical: VerticalPlace
) -> None:
    words = position_words(horizontal, vertical, "plate 1")

    assert "plate 1" in words
    assert not re.search(r"\b(just|near|next to|close|beside|overlap\w*|on top)\b", words)


def test_boxes_are_clipped_to_the_image() -> None:
    (cup,) = place_objects([box("cup", -20, 450, 100, 520)], WIDTH_PX, HEIGHT_PX)

    assert (cup.left, cup.bottom) == (0.0, 1.0)


def test_image_size_must_be_positive() -> None:
    with pytest.raises(ValueError, match="image size"):
        place_objects([], 0, HEIGHT_PX)
