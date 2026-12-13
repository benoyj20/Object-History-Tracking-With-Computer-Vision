"""The answer check: times and counts in an answer against the turn's tool results.

The results are written in the tools' own shapes (tools.py), with made-up times in a -05:00
time zone; one test runs the real tools over the synthetic scenario history.
"""

from contextlib import closing
from typing import TYPE_CHECKING

import pytest

from objhist_assistant.agent import ToolCall
from objhist_assistant.answer_check import AnswerCheck, Claim, check_answer
from objhist_assistant.history_reader import HistoryReader, open_history_readonly
from objhist_assistant.tools import run_tool

if TYPE_CHECKING:
    # Test modules cannot import conftest at run time (importlib mode); type checkers can.
    from conftest import Scenario


def at(clock: str, day: int = 1) -> str:
    return f"2026-12-{day:02d}T{clock}-05:00"


def counts_at(
    asked: str | None,
    photo: str | None,
    counts: dict[str, int],
    next_photo: str | None = None,
) -> ToolCall:
    return ToolCall(
        "counts_at",
        {"at": asked},
        False,
        {
            "requested_at": asked,
            "status": "within_session",
            "as_of_photo": None if photo is None else {"session_id": "s", "photo_at": photo},
            "counts": counts,
            "changes_in_progress": [],
            "next_photo_at": next_photo,
            "note": "Counts are per class.",
        },
    )


def change(
    class_name: str,
    kind: str,
    before: int,
    after: int,
    happened_after: str | None,
    happened_by: str,
) -> dict[str, object]:
    return {
        "session_id": "s",
        "class_name": class_name,
        "change": kind,
        "count_before": before,
        "count_after": after,
        "happened_after": happened_after,
        "happened_by": happened_by,
    }


def class_events(*events: dict[str, object], start: str | None = None) -> ToolCall:
    return ToolCall(
        "class_events",
        {"class_name": None, "session_id": None, "start": start, "end": None},
        False,
        {
            "events": list(events),
            "truncated": False,
            "known_classes": ["cup", "fork", "glass", "knife", "plate", "wine_glass"],
            "note": "Counts are per class.",
        },
    )


def latest_snapshot(photo: str, confirmed: dict[str, int], detected: dict[str, int]) -> ToolCall:
    return ToolCall(
        "latest_snapshot",
        {},
        False,
        {
            "session_id": "s",
            "photo_at": photo,
            "detected_in_this_photo": detected,
            "confirmed_counts": confirmed,
            "changes_in_progress": [],
            "note": "Nothing after this photo was observed.",
        },
    )


CUP_REMOVED = change("cup", "removed", 2, 1, at("09:12:00"), at("09:18:00"))
CUPS_AT_START = change("cup", "present_at_first_photo", 0, 2, None, at("09:00:00"))
MORNING = [
    counts_at(at("09:20:00"), at("09:18:00"), {"cup": 1, "fork": 1}, at("09:24:00")),
    class_events(CUPS_AT_START, CUP_REMOVED),
]


def claims(check: AnswerCheck) -> list[tuple[str, str, str]]:
    return [(c.kind, c.text, c.status) for c in check.claims]


def only(check: AnswerCheck) -> Claim:
    (claim,) = check.claims
    return claim


# The overall status --------------------------------------------------------------------


def test_a_grounded_answer_is_verified() -> None:
    check = check_answer(
        "At 9:20 am there was 1 cup on the counter. The second cup was taken away "
        "between 9:12 and 9:18 am.",
        MORNING,
    )

    assert check.status == "verified"
    assert claims(check) == [
        ("time", "9:20 am", "supported"),
        ("count", "1 cup", "supported"),
        ("interval", "between 9:12 and 9:18 am", "supported"),
    ]
    interval = check.claims[2]
    assert (interval.evidence_index, interval.field) == (1, "result.events[1]")


def test_one_unmatched_time_makes_the_answer_unverified() -> None:
    check = check_answer("A cup was taken away at 9:15 am.", MORNING)

    assert check.status == "unverified"
    claim = only(check)
    assert (claim.kind, claim.text, claim.status) == ("time", "9:15 am", "unsupported")
    assert claim.evidence_index is None and claim.field is None
    assert claim.start == len("A cup was taken away at ")


def test_an_answer_without_times_or_counts_has_no_claims() -> None:
    assert check_answer("The history does not show that.", MORNING).status == "no_claims"
    assert check_answer("", []).status == "no_claims"


def test_claims_are_in_text_order_with_exact_spans() -> None:
    text = "2 cups were there before 9:00 am; one was taken between 9:12 and 9:18 am."
    check = check_answer(text, MORNING)

    assert [c.start for c in check.claims] == sorted(c.start for c in check.claims)
    for claim in check.claims:
        assert text[claim.start : claim.start + len(claim.text)] == claim.text


# Intervals -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "between 9:12 and 9:18 am",
        "between 9:12 am and 9:18 am",
        "between 9:12 and 9:18 AM",
        "between 9:12 and 9:18 a.m.",
        "between 9:12 am and 9:18 am",
        "between 9:12 and 9:18 am",
        "from 9:12 to 9:18 am",
        "9:12–9:18 am",
        "9:12 - 9:18 am",
        "between 9:12 and 9:18 am, Dec 1",
        "between 9:12 and 9:18 am on December 1",
        "between 9:12 and 9:18 am on Tuesday, December 1st, 2026",
        "on December 1 between 9:12 and 9:18 am",
    ],
)
def test_interval_wordings_match_a_change(text: str) -> None:
    claim = only(check_answer(f"The cup went {text}; nothing else changed.", MORNING))

    assert (claim.kind, claim.status) == ("interval", "supported")
    assert claim.text == text.removeprefix("on ")


@pytest.mark.parametrize(
    "text",
    [
        "between 9:06 and 9:18 am",  # wrong start
        "between 9:12 and 9:24 am",  # both ends returned, but not as one interval
        "between 9:18 and 9:12 am",  # reversed
        "between 9:12 and 9:18 pm",  # wrong half of the day
        "between 9:12 and 9:18 am on December 2",  # wrong day
        "between 9:12 and 9:18 am on December 1, 2025",  # wrong year
    ],
)
def test_intervals_that_are_not_returned_are_unsupported(text: str) -> None:
    claim = only(check_answer(f"The cup went {text}.", MORNING))

    assert (claim.kind, claim.status) == ("interval", "unsupported")


def test_interval_seconds_follow_the_page_format() -> None:
    lookups = [class_events(change("cup", "added", 0, 1, at("09:12:30"), at("09:18:00")))]

    assert only(check_answer("between 9:12:30 and 9:18 am", lookups)).status == "supported"
    # Without seconds, the start rounds or truncates to the minute.
    assert only(check_answer("between 9:12 and 9:18 am", lookups)).status == "supported"
    assert only(check_answer("between 9:13 and 9:18 am", lookups)).status == "supported"
    assert only(check_answer("between 9:12:45 and 9:18 am", lookups)).status == "unsupported"


def test_an_interval_start_without_am_pm_may_be_before_noon() -> None:
    lookups = [class_events(change("cup", "added", 0, 1, at("11:50:00"), at("12:10:00")))]

    assert only(check_answer("between 11:50 and 12:10 pm", lookups)).status == "supported"
    assert only(check_answer("between 11:50 am and 12:10 pm", lookups)).status == "supported"
    assert only(check_answer("between 11:50 pm and 12:10 pm", lookups)).status == "unsupported"


def test_an_hour_only_start_takes_the_end_suffix() -> None:
    lookups = [class_events(change("cup", "added", 0, 1, at("09:00:00"), at("10:00:00")))]

    assert only(check_answer("between 9 and 10 am", lookups)).status == "supported"


def test_the_photos_a_class_was_nearest_in_are_an_interval() -> None:
    neighbours = ToolCall(
        "class_neighbours",
        {"class_name": "knife", "session_id": "s", "start": None, "end": None},
        False,
        {
            "class_name": "knife",
            "nearest_neighbours": [
                {
                    "class_name": "glass",
                    "nearest_in_photos": 10,
                    "first_photo": {"session_id": "s", "photo_at": at("09:00:00")},
                    "last_photo": {"session_id": "s", "photo_at": at("09:30:00")},
                }
            ],
        },
    )

    claim = only(check_answer("between 9:00 and 9:30 am", [neighbours]))
    assert (claim.status, claim.field) == ("supported", "result.nearest_neighbours[0]")
    assert only(check_answer("at 9:30 am", [neighbours])).status == "supported"


def test_things_put_down_or_taken_away_in_a_session_are_counts() -> None:
    summary = ToolCall(
        "session_summary",
        {"session_id": "s"},
        False,
        {
            "session_id": "s",
            "first_photo": {"session_id": "s", "photo_at": at("09:00:00"), "counts": {"cup": 2}},
            "last_photo": {"session_id": "s", "photo_at": at("09:54:00"), "counts": {"cup": 1}},
            "added_counts": {"knife": 1},
            "removed_counts": {"cup": 3},
        },
    )

    found = check_answer("3 cups were taken away and 1 knife was put down.", [summary])
    assert [(c.text, c.status) for c in found.claims] == [
        ("3 cups", "supported"),
        ("1 knife", "supported"),
    ]
    # The session's first and last photo bound it.
    assert only(check_answer("between 9:00 and 9:54 am", [summary])).status == "supported"


def test_an_interval_shared_by_two_changes_cites_the_one_the_sentence_names() -> None:
    def added(class_name: str) -> dict[str, object]:
        return {
            "session_id": "s",
            "class_name": class_name,
            "change": "added",
            "count_before": 0,
            "count_after": 1,
            "happened_after": at("09:12:00"),
            "happened_by": at("09:18:00"),
        }

    events = ToolCall(
        "class_events",
        {"class_name": None, "session_id": "s", "start": None, "end": None},
        False,
        {"events": [added("cup"), added("fork")], "truncated": False},
    )

    fork = check_answer("A knife stayed. The fork was put down between 9:12 and 9:18 am.", [events])
    cup = check_answer("Between 9:12 and 9:18 am a cup was put down.", [events])
    neither = check_answer("Something was put down between 9:12 and 9:18 am.", [events])
    assert only(fork).field == "result.events[1]"
    assert only(cup).field == "result.events[0]"
    assert only(neither).field == "result.events[0]"


def test_session_spans_and_photo_pairs_are_intervals() -> None:
    sessions = ToolCall(
        "list_sessions",
        {},
        False,
        {
            "sessions": [
                {
                    "session_id": "s",
                    "photo_count": 10,
                    "first_photo_at": at("09:00:00"),
                    "last_photo_at": at("09:54:00"),
                }
            ],
            "sessions_without_data": [],
        },
    )

    assert only(check_answer("from 9:00 to 9:54 am", [sessions])).status == "supported"
    # counts_at's photo and the next photo bound the time asked about.
    claim = only(check_answer("between 9:18 and 9:24 am", MORNING[:1]))
    assert (claim.status, claim.field) == ("supported", "result")


def test_a_requested_range_is_an_interval() -> None:
    lookups = [
        ToolCall(
            "class_events",
            {
                "class_name": "cup",
                "session_id": None,
                "start": at("09:00:00"),
                "end": at("10:00:00"),
            },
            False,
            {"events": [], "truncated": False, "known_classes": ["cup"]},
        )
    ]

    claim = only(check_answer("Nothing changed between 9 and 10 am.", lookups))
    assert (claim.status, claim.field) == ("supported", "arguments")


# Single times --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "field"),
    [
        ("as of the last photo, at 6:55 pm", "result.photo_at"),
        ("at 6:55pm", "result.photo_at"),
        ("at 6:55 PM on December 1", "result.photo_at"),
        ("at 6:55 p.m., Dec 1", "result.photo_at"),
        ("on Dec 1 at 6:55 pm", "result.photo_at"),
        ("at 18:55", "result.photo_at"),
        ("at 6:55", "result.photo_at"),  # no am/pm: either reading
    ],
)
def test_photo_times_are_supported(text: str, field: str) -> None:
    lookups = [latest_snapshot(at("18:55:00"), {"cup": 2}, {"cup": 2})]

    claim = only(check_answer(text, lookups))
    assert (claim.kind, claim.status, claim.field) == ("time", "supported", field)


@pytest.mark.parametrize(
    "text",
    ["at 6:50 pm", "at 6:55 am", "at 7 pm", "at 6:55 pm on December 2", "at 6:55:30 pm"],
)
def test_other_times_are_unsupported(text: str) -> None:
    lookups = [latest_snapshot(at("18:55:00"), {"cup": 2}, {"cup": 2})]

    claim = only(check_answer(text, lookups))
    assert (claim.kind, claim.status) == ("time", "unsupported")


def test_the_time_asked_about_is_supported_but_named_as_such() -> None:
    claim = only(check_answer("At 9:20 am, the counts were as before.", MORNING[:1]))

    assert (claim.status, claim.field) == ("supported", "result.requested_at")


def test_a_photo_time_is_preferred_over_the_time_asked_about() -> None:
    lookups = [counts_at(at("09:18:00"), at("09:18:00"), {"cup": 1})]

    assert only(check_answer("at 9:18 am", lookups)).field == "result.as_of_photo.photo_at"


def test_interval_endpoints_alone_are_times() -> None:
    check = check_answer("It went after 9:12 am and before 9:18 am.", MORNING)

    assert claims(check) == [("time", "9:12 am", "supported"), ("time", "9:18 am", "supported")]
    assert check.claims[0].field == "result.events[1].happened_after"


def test_noon_and_midnight() -> None:
    lookups = [latest_snapshot(at("12:00:00"), {}, {})]

    assert only(check_answer("as of noon", lookups)).status == "supported"
    assert only(check_answer("as of midnight", lookups)).status == "unsupported"


def test_times_compare_in_the_photo_offset_not_utc() -> None:
    # 18:55 at -05:00 is 23:55 UTC; the answer gives the photo's own clock.
    lookups = [latest_snapshot(at("18:55:00"), {}, {})]

    assert only(check_answer("at 6:55 pm", lookups)).status == "supported"
    assert only(check_answer("at 11:55 pm", lookups)).status == "unsupported"


def test_the_whole_word_am_is_needed() -> None:
    # "9 amazing" is not "9 am"; a bare hour is not read as a time at all.
    assert check_answer("9 amazing cups", MORNING).status == "no_claims"
    assert check_answer("Ask again at 9.", MORNING).status == "no_claims"


def test_a_sentence_ending_period_is_not_part_of_the_claim() -> None:
    assert only(check_answer("It was at 9:18 am.", MORNING)).text == "9:18 am"
    assert only(check_answer("It was at 9:18 a.m.", MORNING)).text == "9:18 a.m."


def test_punctuation_after_am_pm_ends_the_time() -> None:
    claim = only(check_answer("As of 9:18 am: nothing else.", MORNING))
    assert (claim.text, claim.status) == ("9:18 am", "supported")
    assert only(check_answer("As of 9:18 pm: nothing else.", MORNING)).status == "unsupported"


# Counts --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "field"),
    [
        ("1 cup", "result.counts.cup"),
        ("one cup", "result.counts.cup"),
        ("One fork", "result.counts.fork"),
        ("2 cups", "result.events[0].count_after"),  # present from the first photo
        ("0 knives", "result.counts"),  # a class left out of the counts has none
    ],
)
def test_counts_match_returned_numbers_for_their_class(text: str, field: str) -> None:
    claim = only(check_answer(f"There was {text}.", MORNING))

    assert (claim.kind, claim.text, claim.status, claim.field) == (
        "count",
        text,
        "supported",
        field,
    )


@pytest.mark.parametrize("text", ["3 cups", "two forks", "4 plates", "2 glasses"])
def test_counts_that_were_not_returned_are_unsupported(text: str) -> None:
    claim = only(check_answer(f"There were {text}.", MORNING))

    assert (claim.kind, claim.status) == ("count", "unsupported")


def test_the_size_of_a_change_is_a_count() -> None:
    lookups = [class_events(change("plate", "added", 1, 3, at("09:12:00"), at("09:18:00")))]

    claim = only(check_answer("2 plates were added.", lookups))
    assert (claim.status, claim.field) == ("supported", "result.events[0]")


def test_boxes_in_one_photo_are_counts() -> None:
    lookups = [
        ToolCall(
            "photo_detections",
            {"at": None},
            False,
            {
                "requested_at": None,
                "status": "within_session",
                "photo": {"session_id": "s", "photo_at": at("09:18:00")},
                "next_photo_at": None,
                "objects": [
                    {"label": "knife 1", "class_name": "knife"},
                    {"label": "knife 2", "class_name": "knife"},
                    {"label": "cup 1", "class_name": "cup"},
                ],
            },
        )
    ]

    check = check_answer("The photo shows 2 knives and 1 cup.", lookups)
    assert claims(check) == [
        ("count", "2 knives", "supported"),
        ("count", "1 cup", "supported"),
    ]


def test_detected_and_confirmed_counts_are_both_counts() -> None:
    lookups = [latest_snapshot(at("18:55:00"), {"cup": 2}, {"cup": 3})]

    assert check_answer("2 cups, though the photo shows 3 cups.", lookups).status == "verified"


def test_plural_forms_follow_the_page() -> None:
    lookups = [
        counts_at(None, at("09:18:00"), {"glass": 2, "knife": 3, "wine_glass": 2}),
    ]

    check = check_answer("2 glasses, 3 knives and 2 wine glasses.", lookups)
    assert claims(check) == [
        ("count", "2 glasses", "supported"),
        ("count", "3 knives", "supported"),
        ("count", "2 wine glasses", "supported"),
    ]


def test_counts_of_known_classes_not_looked_up_are_unsupported() -> None:
    check = check_answer("There are 2 spoons.", MORNING[:1], known_classes=("spoon",))

    assert claims(check) == [("count", "2 spoons", "unsupported")]


@pytest.mark.parametrize(
    "text",
    [
        "a cup and a glass",  # "a" is not read as a count
        "no cups",
        "both cups",
        "the second cup",
        "cup 2 is left of the plate",  # a box label, not a count
        "2 spoons",  # not a class this turn or the history knows
        "6 minutes later",
        "2 cupboards",
        "1.5 cups",
        "3 photos",
    ],
)
def test_phrasing_it_cannot_read_reliably_is_ignored(text: str) -> None:
    assert check_answer(text, MORNING).status == "no_claims"


def test_counts_inside_a_time_are_not_counts() -> None:
    lookups = [counts_at(None, at("09:12:00"), {"cup": 12})]

    check = check_answer("At 9:12 cups were counted.", lookups)
    assert claims(check) == [("time", "9:12", "supported")]


# Evidence ------------------------------------------------------------------------------


def test_rejected_lookups_support_nothing() -> None:
    rejected = ToolCall(
        "counts_at",
        {"at": at("09:20:00")},
        True,
        {"error": "invalid arguments", "details": [{"input": at("09:20:00")}]},
    )

    assert only(check_answer("at 9:20 am", [rejected])).status == "unsupported"


def test_lookups_without_results_support_nothing() -> None:
    assert only(check_answer("at 9:20 am", [ToolCall("counts_at", {}, False)])).status == (
        "unsupported"
    )


def test_the_matching_lookup_is_named_by_its_position() -> None:
    lookups = [latest_snapshot(at("18:55:00"), {}, {}), *MORNING]

    claim = only(check_answer("between 9:12 and 9:18 am", lookups))
    assert claim.evidence_index == 2


def test_the_check_reads_real_tool_results(reader: HistoryReader) -> None:
    """The scenario: one cup taken away between 10:00 and 10:15 (-04:00) on October 18."""
    lookups = []
    for name, arguments in [
        ("counts_at", {"at": "2026-10-18T10:20:00-04:00"}),
        ("class_events", {"class_name": "cup", "session_id": None, "start": None, "end": None}),
    ]:
        result = run_tool(reader, name, arguments)
        lookups.append(ToolCall(name, arguments, result.is_error, result.content))

    good = check_answer(
        "At 10:20 am on October 18 there was 1 cup; the other was taken away between 10:00 "
        "and 10:15 am.",
        lookups,
        reader.class_names(),
    )
    bad = check_answer("There were 2 cups at 10:20 am; one left at 10:05 am.", lookups)

    assert good.status == "verified", good.claims
    assert claims(bad) == [
        ("count", "2 cups", "supported"),  # the count before the removal
        ("time", "10:20 am", "supported"),
        ("time", "10:05 am", "unsupported"),
    ]


def test_the_check_reads_moves(scenario: "Scenario") -> None:
    """The moving session: a fork moved between 4:00 and 4:15 pm (-04:00) on October 18, and
    back between 4:30 and 4:45 pm."""
    scenario.add_moving_session()
    arguments = {"class_name": None, "session_id": None, "start": None, "end": None}
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = scenario.reader(connection, scenario.preset(tracker_version="class-count-v2"))
        result = run_tool(reader, "class_moves", arguments)
    lookups = [ToolCall("class_moves", arguments, result.is_error, result.content)]

    good = check_answer(
        "2 forks moved: between 4:00 and 4:15 pm, and back between 4:30 and 4:45 pm.",
        lookups,
    )
    bad = check_answer("3 forks moved between 4:15 and 4:30 pm.", lookups)

    assert good.status == "verified", good.claims
    assert claims(bad) == [
        ("count", "3 forks", "unsupported"),
        ("interval", "between 4:15 and 4:30 pm", "unsupported"),
    ]
