"""Moves recorded by the counting tracker (`class-count-v2`), on synthetic scenes.

Each photo is 1000 x 1000 px, so a point at (x, y) px sits at (x / 1000, y / 1000) in long-side
units and the move threshold (0.08) is 80 px. Camera moves are given directly, as the photos
would give them (`class_moves.camera_moves`, tested in `test_keypoint_alignment`).
"""

import math
from datetime import UTC, datetime, timedelta
from itertools import count

import pytest

from objhist_core import BoundingBox
from objhist_tracking.class_counter import (
    CLASS_COUNT_MOVES_TRACKER_VERSION,
    CLASS_COUNT_TRACKER_VERSION,
    CountEvent,
    CountResult,
    CountSettings,
    MoveEvent,
    count_classes,
)
from objhist_tracking.class_moves import MIN_MOVE_DISTANCE, MoveSettings
from objhist_tracking.keypoint_alignment import IDENTITY, Homography
from objhist_tracking.tracker import TrackerDetection, TrackerFrame, TrackerInputError

MOVES = CountSettings(min_confidence=0.25, moves=MoveSettings())
START = datetime(2026, 10, 18, 13, 30, tzinfo=UTC)
HALF_BOX_PX = 20

Item = tuple[str, float, float]


def scene(
    *photos: list[Item], shifts: dict[int, tuple[float, float]] | None = None
) -> list[TrackerFrame]:
    """Photos f0, f1, ... with boxes centred at the given (class, x px, y px). A photo listed in
    `shifts` is taken with the camera moved: every box is offset by that many pixels (see
    `still_or_shifted` for the matching camera moves)."""
    ids = count(1)
    frames = []
    for index, items in enumerate(photos):
        dx, dy = (shifts or {}).get(index, (0.0, 0.0))
        frames.append(
            TrackerFrame(
                frame_id=f"f{index}",
                captured_at=START + timedelta(seconds=15 * index),
                image_width_px=1000,
                image_height_px=1000,
                detections=tuple(
                    TrackerDetection(
                        detection_id=next(ids),
                        class_name=name,
                        confidence=0.9,
                        box=BoundingBox(
                            x_min=x + dx - HALF_BOX_PX,
                            y_min=y + dy - HALF_BOX_PX,
                            x_max=x + dx + HALF_BOX_PX,
                            y_max=y + dy + HALF_BOX_PX,
                        ),
                    )
                    for name, x, y in items
                ),
            )
        )
    return frames


def shift(dx_px: float, dy_px: float) -> Homography:
    return Homography(((1.0, 0.0, dx_px / 1000), (0.0, 1.0, dy_px / 1000), (0.0, 0.0, 1.0)))


def still(frames: list[TrackerFrame]) -> list[Homography | None]:
    return [IDENTITY] * (len(frames) - 1)


def count_still(frames: list[TrackerFrame]) -> CountResult:
    return count_classes(frames, MOVES, still(frames))


def moves(result: CountResult) -> list[tuple[str, str, str]]:
    return [(m.class_name, m.frame_before_id, m.frame_after_id) for m in result.moves]


def later_events(result: CountResult) -> list[CountEvent]:
    return [event for event in result.events if event.frame_before_id is not None]


def test_moves_need_move_settings() -> None:
    frames = scene([("fork", 500, 500)], [("fork", 500, 800)])

    counted = count_classes(frames, CountSettings(min_confidence=0.25))

    assert counted.moves == ()
    assert CountSettings(min_confidence=0.25).tracker_version == CLASS_COUNT_TRACKER_VERSION
    assert MOVES.tracker_version == CLASS_COUNT_MOVES_TRACKER_VERSION


def test_settings_are_recorded() -> None:
    record = MOVES.as_record()

    assert record["tracker_version"] == "class-count-v2"
    assert record["min_move_distance"] == MIN_MOVE_DISTANCE
    assert record["move_position"] == "box bottom centre"
    assert record["keypoint_detector"] == "sift"
    assert record["keypoint_ransac_seed"] == 0


def test_move_distance_must_be_positive() -> None:
    with pytest.raises(TrackerInputError, match="min_move_distance"):
        MoveSettings(min_move_distance=0)


def test_moves_need_one_camera_move_per_photo_pair() -> None:
    frames = scene([("fork", 500, 500)], [("fork", 500, 500)], [("fork", 500, 500)])

    with pytest.raises(TrackerInputError, match="3 photos need 2 camera moves, got 1"):
        count_classes(frames, MOVES, [IDENTITY])


def test_objects_in_place_do_not_move() -> None:
    result = count_still(scene([("fork", 500, 500)], [("fork", 500, 500)]))

    assert result.moves == ()
    assert result.unaligned_gaps == ()


def test_a_move_with_an_unchanged_count_is_recorded_at_once() -> None:
    result = count_still(scene([("fork", 500, 500)], [("fork", 500, 700)]))

    (move,) = result.moves
    assert (move.class_name, move.frame_before_id, move.frame_after_id) == ("fork", "f0", "f1")
    assert (move.detection_before_id, move.detection_after_id) == (1, 2)
    assert move.distance == pytest.approx(0.2)
    assert later_events(result) == []


def test_moving_back_is_a_second_move() -> None:
    result = count_still(scene([("fork", 500, 500)], [("fork", 500, 700)], [("fork", 500, 500)]))

    assert moves(result) == [("fork", "f0", "f1"), ("fork", "f1", "f2")]


def test_shifts_below_the_threshold_are_not_moves() -> None:
    nudge_px = MIN_MOVE_DISTANCE * 1000 * 0.9

    result = count_still(scene([("fork", 500, 500)], [("fork", 500 + nudge_px, 500)]))

    assert result.moves == ()


def test_camera_movement_is_not_a_move() -> None:
    frames = scene([("fork", 500, 500)], [("fork", 500, 500)], shifts={1: (150, -100)})

    result = count_classes(frames, MOVES, [shift(150, -100)])

    assert result.moves == ()
    assert result.unaligned_gaps == ()


def test_a_move_is_measured_after_lining_up_the_camera() -> None:
    frames = scene([("fork", 500, 500)], [("fork", 500, 700)], shifts={1: (150, -100)})

    (move,) = count_classes(frames, MOVES, [shift(150, -100)]).moves

    assert move.distance == pytest.approx(0.2)


def test_camera_moves_add_up_across_photos() -> None:
    frames = scene(
        [("fork", 500, 500)],
        [("fork", 500, 500)],
        [("fork", 500, 500)],
        shifts={1: (100, 0), 2: (100, 200)},
    )

    result = count_classes(frames, MOVES, [shift(100, 0), shift(0, 200)])

    assert result.moves == ()


def test_where_an_object_stands_decides_a_move() -> None:
    # A glass whose top is hidden in f1 gives a shorter box standing on the same spot: its
    # centre shifts by 100 px, but it has not moved.
    def glass(index: int, y_min: float) -> TrackerFrame:
        box = BoundingBox(x_min=480, y_min=y_min, x_max=520, y_max=600)
        return TrackerFrame(
            f"f{index}",
            START + timedelta(seconds=15 * index),
            1000,
            1000,
            (TrackerDetection(index, "glass", 0.9, box),),
        )

    result = count_still([glass(0, 300), glass(1, 500)])

    assert result.moves == ()


def test_identical_items_trading_places_are_not_seen() -> None:
    result = count_still(
        scene([("cup", 400, 500), ("cup", 600, 500)], [("cup", 600, 500), ("cup", 400, 500)])
    )

    assert result.moves == ()


def test_one_of_two_identical_items_moving() -> None:
    result = count_still(
        scene([("cup", 400, 500), ("cup", 600, 500)], [("cup", 400, 500), ("cup", 600, 800)])
    )

    (move,) = result.moves
    assert move.class_name == "cup"
    assert move.distance == pytest.approx(0.3)


def test_a_missed_photo_widens_the_interval() -> None:
    # f1 misses the fork; it is back in f2 at a new spot. The count never changed.
    result = count_still(scene([("fork", 500, 500)], [], [("fork", 500, 700)]))

    assert moves(result) == [("fork", "f0", "f2")]
    assert later_events(result) == []


def test_a_count_change_waits_for_confirmation() -> None:
    # One cup at 400, then two cups, neither where the first one was: one move plus one added.
    result = count_still(
        scene(
            [("cup", 400, 500)],
            [("cup", 600, 500), ("cup", 600, 800)],
            [("cup", 600, 500), ("cup", 600, 800)],
        )
    )

    assert later_events(result) == [CountEvent("cup", "added", 1, 2, "f0", "f1")]
    (move,) = result.moves
    assert (move.frame_before_id, move.frame_after_id) == ("f0", "f1")
    assert move.distance == pytest.approx(0.2)


def test_an_added_item_beside_one_in_place_is_not_a_move() -> None:
    result = count_still(
        scene(
            [("cup", 400, 500)],
            [("cup", 400, 500), ("cup", 700, 500)],
            [("cup", 400, 500), ("cup", 700, 500)],
        )
    )

    assert [e.event_type for e in later_events(result)] == ["added"]
    assert result.moves == ()


def test_an_unconfirmed_count_change_gives_no_move() -> None:
    result = count_still(scene([("cup", 400, 500)], [("cup", 400, 500), ("cup", 700, 500)]))

    assert result.moves == ()
    assert later_events(result) == []


def test_a_removal_keeps_the_nearest_item_in_place() -> None:
    result = count_still(
        scene(
            [("cup", 400, 500), ("cup", 700, 500)],
            [("cup", 400, 500)],
            [("cup", 400, 500)],
        )
    )

    assert [e.event_type for e in later_events(result)] == ["removed"]
    assert result.moves == ()


def test_a_miss_and_a_false_box_in_one_photo_look_like_a_move() -> None:
    # Documented limit: with an unchanged count, moves are not confirmed.
    result = count_still(scene([("fork", 500, 500)], [("fork", 300, 400)], [("fork", 500, 500)]))

    assert len(result.moves) == 2


def test_photos_that_cannot_be_lined_up_leave_moves_unknown() -> None:
    # Neither f0-f1 nor f1-f2 lines up, so the fork's new spot in f2 is not compared with f0.
    frames = scene([("fork", 500, 500)], [("fork", 500, 500)], [("fork", 500, 800)])

    result = count_classes(frames, MOVES, [None, None])

    assert result.moves == ()
    assert result.unaligned_gaps == (("f0", "f1"), ("f1", "f2"))


def test_positions_restart_after_a_gap() -> None:
    frames = scene(
        [("fork", 500, 500)], [("fork", 200, 200)], [("fork", 200, 200)], [("fork", 200, 600)]
    )

    result = count_classes(frames, MOVES, [None, IDENTITY, IDENTITY])

    assert moves(result) == [("fork", "f2", "f3")]
    assert result.unaligned_gaps == (("f0", "f1"),)


def test_counting_is_the_same_with_and_without_moves() -> None:
    frames = scene(
        [("cup", 400, 500)],
        [],
        [("cup", 400, 500), ("cup", 700, 500)],
        [("cup", 400, 500), ("cup", 700, 500)],
        [("cup", 700, 500)],
        [("cup", 700, 500)],
    )

    with_moves = count_still(frames)
    without = count_classes(frames, CountSettings(min_confidence=0.25))

    assert with_moves.events == without.events
    assert with_moves.final_counts == without.final_counts


def test_move_distance_is_in_long_side_units() -> None:
    frames = [
        TrackerFrame(
            f"f{i}",
            START + timedelta(seconds=15 * i),
            2000,
            1000,
            (
                TrackerDetection(
                    10 * i,
                    "fork",
                    0.9,
                    BoundingBox(x_min=x - 20, y_min=480, x_max=x + 20, y_max=520),
                ),
            ),
        )
        for i, x in enumerate([1000, 1400])
    ]

    (move,) = count_classes(frames, MOVES, [IDENTITY]).moves

    assert move == MoveEvent("fork", "f0", "f1", 0, 10, pytest.approx(0.2))
    assert math.isclose(move.distance, 400 / 2000)
