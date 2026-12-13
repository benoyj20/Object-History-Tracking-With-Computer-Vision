"""How long things were gone or on the counter, from made-up changes one session long.

Photos are 10 seconds apart from 9:00:00 (photo n at 9:00:n0), in a -05:00 time zone.
"""

from datetime import datetime, timedelta, timezone
from typing import Literal

import pytest

from objhist_assistant.durations import class_spans, duration_text, rank
from objhist_assistant.history_reader import CountChange, Photo, SessionSummary

ZONE = timezone(timedelta(hours=-5))
SESSION = "s"
LAST = 30


def photo(n: int) -> Photo:
    return Photo(
        f"{SESSION}/{n}.jpg",
        SESSION,
        datetime(2026, 12, 1, 9, 0, tzinfo=ZONE) + n * timedelta(seconds=10),
    )


def change(
    kind: Literal["added", "removed", "present_at_first_photo"],
    before: int,
    after: int,
    at: int,
    class_name: str = "cup",
) -> CountChange:
    """A change between photo `at - 1` and photo `at`; at=0 for items already in the first."""
    if kind == "present_at_first_photo":
        return CountChange(SESSION, class_name, "present_at_first_photo", 0, after, None, photo(0))
    return CountChange(SESSION, class_name, kind, before, after, photo(at - 1), photo(at))


SESSIONS = [SessionSummary(SESSION, LAST + 1, photo(0), photo(LAST))]


def seconds(value: timedelta | None) -> float | None:
    return None if value is None else value.total_seconds()


def test_a_thing_taken_away_and_put_back_was_gone_between_the_photos() -> None:
    # Taken away between photos 2 and 3, back between photos 7 and 8.
    spans = class_spans(
        [
            change("present_at_first_photo", 0, 1, 0),
            change("removed", 1, 0, 3),
            change("added", 0, 1, 8),
        ],
        SESSIONS,
    )
    gone = [s for s in spans if s.kind == "gone"]

    assert len(gone) == 1
    # Surely gone from photo 3 to photo 7; possibly from photo 2 to photo 8.
    assert (seconds(gone[0].shortest), seconds(gone[0].longest)) == (40.0, 60.0)
    assert (gone[0].started.change, gone[0].ended and gone[0].ended.change) == ("removed", "added")
    assert not gone[0].paired_in_order


def test_unknown_starts_and_ends_have_no_longest() -> None:
    # There at the first photo, taken away by photo 3, never back.
    spans = class_spans(
        [change("present_at_first_photo", 0, 1, 0), change("removed", 1, 0, 3)], SESSIONS
    )
    on_counter, gone = sorted(spans, key=lambda s: s.kind != "on_counter")

    assert on_counter.kind == "on_counter"
    # At least from the first photo to photo 2; when it was put down is unknown.
    assert (seconds(on_counter.shortest), on_counter.longest) == (20.0, None)
    # Gone from photo 3 to at least the last photo, and nothing is known after it.
    assert (gone.kind, gone.ended, seconds(gone.shortest), gone.longest) == (
        "gone",
        None,
        270.0,
        None,
    )
    assert gone.last_photo == photo(LAST)


def test_several_of_a_thing_are_paired_in_order() -> None:
    # Two cups; one leaves at photo 3, another at photo 5; one comes back at photo 10.
    spans = class_spans(
        [
            change("present_at_first_photo", 0, 2, 0),
            change("removed", 2, 1, 3),
            change("removed", 1, 0, 5),
            change("added", 0, 1, 10),
        ],
        SESSIONS,
    )
    gone = [s for s in spans if s.kind == "gone"]

    # The first to leave is paired with the first back; the second is still gone.
    assert [(s.started.happened_by, s.ended and s.ended.happened_by) for s in gone] == [
        (photo(3), photo(10)),
        (photo(5), None),
    ]
    assert all(s.paired_in_order for s in spans)


def test_a_change_of_two_items_makes_two_spans() -> None:
    spans = class_spans(
        [
            change("present_at_first_photo", 0, 2, 0),
            change("removed", 2, 0, 4),
            change("added", 0, 2, 6),
        ],
        SESSIONS,
    )

    assert [s.kind for s in spans].count("gone") == 2


def test_every_span_that_could_be_the_longest_or_shortest_is_marked() -> None:
    # Spoon gone 40-60 s, knife 10-30 s, fork 50-70 s: the spoon or the fork could be longest
    # (the spoon's 60 s is past the fork's 50 s); the knife alone is surely shortest.
    changes = [
        change("present_at_first_photo", 0, 1, 0, "spoon"),
        change("present_at_first_photo", 0, 1, 0, "knife"),
        change("present_at_first_photo", 0, 1, 0, "fork"),
        change("removed", 1, 0, 3, "spoon"),
        change("added", 0, 1, 8, "spoon"),
        change("removed", 1, 0, 10, "knife"),
        change("added", 0, 1, 12, "knife"),
        change("removed", 1, 0, 15, "fork"),
        change("added", 0, 1, 21, "fork"),
    ]
    ranked = {
        r.span.class_name: (r.could_be_longest, r.could_be_shortest)
        for r in rank([s for s in class_spans(changes, SESSIONS) if s.kind == "gone"])
    }

    assert ranked == {"spoon": (True, False), "knife": (False, True), "fork": (True, False)}


def test_an_unended_span_could_always_be_the_longest() -> None:
    changes = [
        change("present_at_first_photo", 0, 1, 0, "spoon"),
        change("present_at_first_photo", 0, 1, 0, "knife"),
        change("removed", 1, 0, 3, "spoon"),
        change("added", 0, 1, 8, "spoon"),
        change("removed", 1, 0, 29, "knife"),
    ]
    ranked = {
        r.span.class_name: r.could_be_longest
        for r in rank([s for s in class_spans(changes, SESSIONS) if s.kind == "gone"])
    }

    # The knife has been gone at least 10 s; nothing says it did not stay gone longer.
    assert ranked == {"spoon": True, "knife": True}


def test_changes_of_other_sessions_are_left_out() -> None:
    other = CountChange("t", "cup", "removed", 1, 0, photo(2), photo(3))

    assert class_spans([other], SESSIONS) == ()


@pytest.mark.parametrize(
    ("value", "round_up", "text"),
    [
        (0.5, False, "0.5 seconds"),
        (1.0, False, "1 second"),
        (7.003, False, "7 seconds"),
        (13.001, True, "13.1 seconds"),
        (13.001, False, "13 seconds"),
        (59.99, True, "60 seconds"),
        (130.4, False, "2 minutes 10 seconds"),
        (130.4, True, "2 minutes 11 seconds"),
        (120.0, False, "2 minutes"),
        (3700.0, False, "1 hour 1 minute"),
        (3700.0, True, "1 hour 2 minutes"),
        (0.0, False, "0 seconds"),
    ],
)
def test_durations_in_words_round_outward(value: float, round_up: bool, text: str) -> None:
    assert duration_text(timedelta(seconds=value), round_up=round_up) == text
