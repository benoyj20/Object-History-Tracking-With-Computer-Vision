"""Synthetic photo sequences through the counting tracker.

Only class and confidence matter to counting, so every box is the same; `photos("cup cup",
"cup fork")` is two photos, f0 with two cups and f1 with a cup and a fork.
"""

from datetime import UTC, datetime, timedelta
from itertools import count

import pytest

from objhist_core import BoundingBox
from objhist_tracking.class_counter import (
    CHANGE_CONFIRMATION_FRAMES,
    CountEvent,
    CountSettings,
    count_classes,
)
from objhist_tracking.tracker import TrackerDetection, TrackerFrame, TrackerInputError

SETTINGS = CountSettings(min_confidence=0.25)
START = datetime(2026, 10, 18, 13, 30, tzinfo=UTC)
BOX = BoundingBox(x_min=10, y_min=10, x_max=50, y_max=50)


def photos(*contents: str, confidence: float = 0.9) -> list[TrackerFrame]:
    """One photo per string of space-separated class names, 15 minutes apart, named f0, f1, ...
    A name ending in '?' is a weak detection (confidence 0.3)."""
    ids = count(1)
    return [
        TrackerFrame(
            frame_id=f"f{index}",
            captured_at=START + timedelta(minutes=15 * index),
            image_width_px=1000,
            image_height_px=1000,
            detections=tuple(
                TrackerDetection(
                    detection_id=next(ids),
                    class_name=name.rstrip("?"),
                    confidence=0.3 if name.endswith("?") else confidence,
                    box=BOX,
                )
                for name in names.split()
            ),
        )
        for index, names in enumerate(contents)
    ]


def later_events(*contents: str, settings: CountSettings = SETTINGS) -> list[CountEvent]:
    """Events after the starting counts, which every session has."""
    result = count_classes(photos(*contents), settings)
    return [event for event in result.events if event.frame_before_id is not None]


def test_starting_counts_have_no_earlier_photo() -> None:
    result = count_classes(photos("cup cup fork", "cup cup fork"), SETTINGS)

    assert result.events == (
        CountEvent("cup", "added", 0, 2, None, "f0"),
        CountEvent("fork", "added", 0, 1, None, "f0"),
    )
    assert result.final_counts == {"cup": 2, "fork": 1}


def test_unchanged_counts_give_no_later_events() -> None:
    assert later_events("cup cup knife", "knife cup cup", "cup knife cup") == []


def test_one_missed_detection_is_not_a_removal() -> None:
    assert later_events("cup cup", "cup", "cup cup", "cup cup") == []


def test_one_doubled_detection_is_not_an_addition() -> None:
    assert later_events("fork", "fork fork", "fork", "fork") == []


def test_one_empty_photo_changes_nothing() -> None:
    assert later_events("cup fork", "", "cup fork") == []


def test_confirmed_removal_spans_last_photo_with_the_old_count() -> None:
    events = later_events("cup cup", "cup cup", "cup", "cup")

    assert events == [CountEvent("cup", "removed", 2, 1, "f1", "f2")]


def test_confirmed_addition_spans_last_photo_with_the_old_count() -> None:
    events = later_events("cup", "cup cup", "cup cup")

    assert events == [CountEvent("cup", "added", 1, 2, "f0", "f1")]


def test_last_item_of_a_class_removed() -> None:
    result = count_classes(photos("cup plate", "cup", "cup"), SETTINGS)

    assert result.events[-1] == CountEvent("plate", "removed", 1, 0, "f0", "f1")
    assert result.final_counts == {"cup": 1}


def test_class_first_seen_later_is_added_after_the_previous_photo() -> None:
    events = later_events("cup", "cup", "cup glass", "cup glass")

    assert events == [CountEvent("glass", "added", 0, 1, "f1", "f2")]


def test_objects_appearing_after_an_empty_first_photo_are_added() -> None:
    result = count_classes(photos("", "cup", "cup"), SETTINGS)

    assert result.events == (CountEvent("cup", "added", 0, 1, "f0", "f1"),)


def test_count_that_wanders_before_settling_gives_one_event_over_the_span() -> None:
    events = later_events("cup cup", "cup cup cup", "cup cup cup cup", "cup cup cup cup")

    assert events == [CountEvent("cup", "added", 2, 4, "f0", "f2")]


def test_flicker_back_to_the_old_count_restarts_the_interval() -> None:
    events = later_events("cup cup", "cup cup cup", "cup cup", "cup cup cup", "cup cup cup")

    assert events == [CountEvent("cup", "added", 2, 3, "f2", "f3")]


def test_change_unconfirmed_at_session_end_gives_no_event() -> None:
    result = count_classes(photos("cup cup", "cup cup", "cup"), SETTINGS)

    assert [e for e in result.events if e.frame_before_id is not None] == []
    assert result.final_counts == {"cup": 2}


def test_classes_change_independently() -> None:
    events = later_events("cup cup fork", "cup fork fork", "cup fork fork")

    assert events == [
        CountEvent("cup", "removed", 2, 1, "f0", "f1"),
        CountEvent("fork", "added", 1, 2, "f0", "f1"),
    ]


def test_swap_within_a_class_is_invisible_by_design() -> None:
    # A cup taken away and a different cup put down in the same interval: the count is
    # unchanged, so counting records nothing. The module docstring states this limitation.
    assert later_events("cup cup", "cup cup", "cup cup") == []


def test_weak_detections_are_not_counted() -> None:
    result = count_classes(photos("cup cup?", "cup cup?"), SETTINGS)

    assert result.final_counts == {"cup": 2}
    stricter = count_classes(photos("cup cup?", "cup cup?"), CountSettings(min_confidence=0.5))
    assert stricter.final_counts == {"cup": 1}


def test_confirmation_of_one_photo_records_every_change() -> None:
    events = later_events("cup cup", "cup", "cup cup", settings=CountSettings(0.25, 1))

    assert events == [
        CountEvent("cup", "removed", 2, 1, "f0", "f1"),
        CountEvent("cup", "added", 1, 2, "f1", "f2"),
    ]


def test_longer_confirmation_needs_more_photos() -> None:
    three = CountSettings(0.25, 3)

    assert later_events("cup cup", "cup", "cup", settings=three) == []
    assert later_events("cup cup", "cup", "cup", "cup", settings=three) == [
        CountEvent("cup", "removed", 2, 1, "f0", "f1")
    ]


def test_default_confirmation_matches_the_removal_rule() -> None:
    assert CountSettings(0.25).change_confirmation_frames == CHANGE_CONFIRMATION_FRAMES == 2


def test_empty_session_has_no_events() -> None:
    result = count_classes([], SETTINGS)

    assert (result.events, result.final_counts) == ((), {})


def test_settings_record_names_the_version_and_rule() -> None:
    assert SETTINGS.as_record() == {
        "tracker_version": "class-count-v1",
        "min_confidence": 0.25,
        "change_confirmation_frames": 2,
    }


@pytest.mark.parametrize(
    ("min_confidence", "confirmation_frames"), [(-0.1, 2), (1.5, 2), (float("nan"), 2), (0.25, 0)]
)
def test_invalid_settings_are_refused(min_confidence: float, confirmation_frames: int) -> None:
    with pytest.raises(TrackerInputError):
        CountSettings(min_confidence, confirmation_frames)


def test_photos_out_of_capture_order_are_refused() -> None:
    first, second = photos("cup", "cup")

    with pytest.raises(TrackerInputError, match="not captured after"):
        count_classes([second, first], SETTINGS)
