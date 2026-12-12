"""The allowlisted tools: their schemas, argument validation, and results."""

import json
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING

import pytest

from objhist_assistant import tools
from objhist_assistant.agent import ToolCall
from objhist_assistant.answer_check import check_answer
from objhist_assistant.history_reader import HistoryReader, open_history_readonly
from objhist_assistant.tools import TOOL_DEFINITIONS, run_tool

if TYPE_CHECKING:
    # Test modules cannot import conftest at run time (importlib mode); type checkers can.
    from conftest import Scenario

NO_FILTERS = {"class_name": None, "session_id": None, "start": None, "end": None}


def test_tools_are_the_read_only_queries() -> None:
    assert [tool["name"] for tool in TOOL_DEFINITIONS] == [
        "list_sessions",
        "counts_at",
        "class_events",
        "latest_snapshot",
        "photo_detections",
        "class_moves",
    ]


@pytest.mark.parametrize("definition", TOOL_DEFINITIONS, ids=lambda d: str(d["name"]))
def test_every_schema_is_strict_and_closed(definition: dict[str, object]) -> None:
    schema = definition["input_schema"]
    assert isinstance(schema, dict)
    assert definition["strict"] is True
    assert schema["additionalProperties"] is False
    assert schema["required"] == list(schema["properties"])
    assert isinstance(definition["description"], str) and definition["description"]


def test_unknown_tool_is_refused(reader: HistoryReader) -> None:
    result = run_tool(reader, "run_sql", {"query": "DELETE FROM events"})

    assert result.is_error
    assert "unknown tool 'run_sql'" in str(result.content["error"])


@pytest.mark.parametrize(
    ("name", "arguments"),
    [
        ("counts_at", {}),  # a required (nullable) argument left out
        ("counts_at", {"at": None, "extra": 1}),
        ("counts_at", {"at": 5}),
        ("counts_at", {"at": "2026-10-18T10:00:00"}),  # no UTC offset
        ("counts_at", {"at": "yesterday"}),
        ("class_events", {**NO_FILTERS, "class_name": ""}),
        ("class_moves", {**NO_FILTERS, "class_name": ""}),
        ("class_moves", {"class_name": None}),
        ("class_events", {**NO_FILTERS, "class_name": 3}),
        (
            "class_events",
            {
                **NO_FILTERS,
                "start": "2026-10-18T11:00:00-04:00",
                "end": "2026-10-18T10:00:00-04:00",
            },
        ),
        ("list_sessions", {"session_id": "x"}),
        ("latest_snapshot", None),
    ],
)
def test_invalid_arguments_give_an_error_result(
    reader: HistoryReader, name: str, arguments: object
) -> None:
    result = run_tool(reader, name, arguments)

    assert result.is_error
    assert result.content["error"] == "invalid arguments"
    json.dumps(result.content)  # the model must be able to read the error


def test_arguments_that_are_not_json_are_refused(reader: HistoryReader) -> None:
    result = run_tool(reader, "counts_at", {"at": object()})

    assert result.is_error
    assert "not JSON" in str(result.content["error"])


def test_list_sessions(scenario: "Scenario", reader: HistoryReader) -> None:
    result = run_tool(reader, "list_sessions", {})

    assert not result.is_error
    sessions = result.content["sessions"]
    assert isinstance(sessions, list)
    assert sessions[0] == {
        "session_id": scenario.morning,
        "photo_count": 7,
        "first_photo_at": "2026-10-18T09:30:00-04:00",
        "first_photo_at_text": "9:30 am on October 18",
        "last_photo_at": "2026-10-18T11:00:00-04:00",
        "last_photo_at_text": "11:00 am on October 18",
    }
    assert result.content["sessions_without_data"] == []


def test_counts_at_a_time_inside_a_change(reader: HistoryReader) -> None:
    result = run_tool(reader, "counts_at", {"at": "2026-10-18T10:05:00-04:00"})

    assert not result.is_error
    content = result.content
    assert content["status"] == "within_session"
    assert content["as_of_photo"] == {
        "session_id": "2026-10-18-0930",
        "photo_at": "2026-10-18T10:00:00-04:00",
        "photo_at_text": "10:00 am on October 18",
    }
    assert content["counts"] == {"cup": 2, "fork": 1}
    assert content["changes_in_progress"] == [
        {
            "session_id": "2026-10-18-0930",
            "class_name": "cup",
            "change": "removed",
            "count_before": 2,
            "count_after": 1,
            "happened_after": "2026-10-18T10:00:00-04:00",
            "happened_after_text": "10:00 am on October 18",
            "happened_by": "2026-10-18T10:15:00-04:00",
            "happened_by_text": "10:15 am on October 18",
        }
    ]


def test_counts_at_accepts_a_time_in_utc(reader: HistoryReader) -> None:
    result = run_tool(reader, "counts_at", {"at": "2026-10-18T14:20:00Z"})  # 10:20 local

    assert result.content["counts"] == {"cup": 1, "fork": 1}


def test_counts_at_null_is_the_latest_photo(reader: HistoryReader) -> None:
    result = run_tool(reader, "counts_at", {"at": None})

    assert result.content["requested_at"] is None
    assert result.content["counts"] == {"plate": 1}


def test_class_events_for_one_class_matches_case_insensitively(reader: HistoryReader) -> None:
    result = run_tool(reader, "class_events", {**NO_FILTERS, "class_name": "Knife"})

    events = result.content["events"]
    assert isinstance(events, list)
    assert [(e["change"], e["happened_after"], e["happened_by"]) for e in events] == [
        ("added", "2026-10-18T10:30:00-04:00", "2026-10-18T10:45:00-04:00")
    ]
    assert "empty_reason" not in result.content


def test_change_times_keep_fractions_of_a_second_so_they_name_the_photo(
    scenario: "Scenario",
) -> None:
    # Video stills and phone photos are captured at fractions of a second. Cut to the second,
    # 18:45:05.5 became 18:45:05, and looking that up gave the photo before the change.
    session = "2026-10-19-1830"
    start = datetime(2026, 10, 19, 18, 30, 5, 500_000, tzinfo=timezone(timedelta(hours=-4)))
    scenario.add_session(session, start, ["", "glass", "glass", "glass"])
    connection = open_history_readonly(scenario.path)
    try:
        reader = scenario.reader(connection)
        filters = {**NO_FILTERS, "class_name": "glass", "session_id": session}
        events = run_tool(reader, "class_events", filters).content["events"]
        assert isinstance(events, list)
        added = events[-1]
        assert (added["change"], added["happened_after"], added["happened_by"]) == (
            "added",
            "2026-10-19T18:30:05.500000-04:00",
            "2026-10-19T18:45:05.500000-04:00",
        )

        found = run_tool(reader, "counts_at", {"at": added["happened_by"]}).content
        assert found["as_of_photo"] == {
            "session_id": session,
            "photo_at": added["happened_by"],
            "photo_at_text": "6:45:05 pm on October 19",
        }
        assert found["counts"] == {"glass": 1}
    finally:
        connection.close()


def test_every_time_comes_with_a_readable_copy_in_the_photos_time_zone(
    reader: HistoryReader,
) -> None:
    # The model once turned 2026-12-09T16:03:31-05:00 into "3:03 pm"; a copy it can quote
    # leaves no hour to convert.
    sessions = run_tool(reader, "list_sessions", {}).content["sessions"]
    assert isinstance(sessions, list)
    assert sessions[0]["first_photo_at_text"] == "9:30 am on October 18"
    assert sessions[0]["last_photo_at_text"] == "11:00 am on October 18"

    counts = run_tool(reader, "counts_at", {"at": "2026-10-18T10:05:00-04:00"}).content
    assert counts["as_of_photo"]["photo_at_text"] == "10:00 am on October 18"
    assert counts["next_photo_at_text"] == "10:15 am on October 18"
    change = counts["changes_in_progress"][0]
    assert (change["happened_after_text"], change["happened_by_text"]) == (
        "10:00 am on October 18",
        "10:15 am on October 18",
    )


def test_readable_times_keep_seconds_and_drop_fractions(scenario: "Scenario") -> None:
    session = "2026-12-09-1603"
    start = datetime(2026, 12, 9, 16, 3, 31, 5_000, tzinfo=timezone(timedelta(hours=-5)))
    scenario.add_session(session, start, ["glass", "glass"])
    connection = open_history_readonly(scenario.path)
    try:
        filters = {**NO_FILTERS, "class_name": "glass", "session_id": session}
        events = run_tool(scenario.reader(connection), "class_events", filters).content["events"]
        assert isinstance(events, list)
        assert events[0]["happened_after_text"] is None
        assert events[0]["happened_by_text"] == "4:03:31 pm on December 9"
    finally:
        connection.close()


def test_class_events_for_an_unknown_class_says_so(reader: HistoryReader) -> None:
    result = run_tool(reader, "class_events", {**NO_FILTERS, "class_name": "milk"})

    assert not result.is_error
    assert result.content["events"] == []
    assert result.content["empty_reason"] == "no class named 'milk' was ever counted"
    assert result.content["known_classes"] == ["cup", "fork", "knife", "plate"]


def test_class_events_with_no_matches_says_so(reader: HistoryReader) -> None:
    filters = {**NO_FILTERS, "class_name": "plate", "session_id": "2026-10-18-0930"}

    result = run_tool(reader, "class_events", filters)

    assert result.content["empty_reason"] == "no count changes match these filters"


def test_latest_snapshot(reader: HistoryReader) -> None:
    result = run_tool(reader, "latest_snapshot", {})

    assert not result.is_error
    assert result.content["photo_at"] == "2026-10-18T13:45:00-04:00"
    assert result.content["detected_in_this_photo"] == {"plate": 1}
    assert result.content["confirmed_counts"] == {"plate": 1}


def test_photo_detections_place_objects_in_one_photo(reader: HistoryReader) -> None:
    # Morning p5 (10:45): cup, fork, knife side by side in the top left, 20 px apart.
    result = run_tool(reader, "photo_detections", {"at": "2026-10-18T10:50:00-04:00"})

    assert not result.is_error
    content = result.content
    assert content["status"] == "within_session"
    assert content["photo"] == {
        "session_id": "2026-10-18-0930",
        "photo_at": "2026-10-18T10:45:00-04:00",
        "photo_at_text": "10:45 am on October 18",
    }
    assert content["left_to_right"] == ["cup 1", "fork 1", "knife 1"]
    objects = content["objects"]
    assert isinstance(objects, list)
    cup, fork, _knife = objects
    assert cup["box"] == {"left": 0.01, "top": 0.01, "right": 0.05, "bottom": 0.05}
    assert cup["region"] == "top left"
    assert cup["nearest"] == [{"label": "fork 1", "gap": 0.02, "position": "left of fork 1"}]
    assert [o["label"] for o in cup["relative_to_others"]] == ["fork 1", "knife 1"]
    assert "overlaps" not in cup
    assert [n["label"] for n in fork["nearest"]] == ["cup 1", "knife 1"]
    assert "another session" in str(content["note"])


def test_photo_detections_before_the_first_photo_say_so(reader: HistoryReader) -> None:
    result = run_tool(reader, "photo_detections", {"at": "2026-10-18T09:00:00-04:00"})

    assert result.content["photo"] is None
    assert result.content["objects"] == []
    assert "before the first photo" in str(result.content["empty_reason"])


@pytest.mark.parametrize(
    "arguments", [{}, {"at": "2026-10-18T10:00:00"}, {"at": None, "session_id": "x"}]
)
def test_photo_detections_refuse_invalid_arguments(
    reader: HistoryReader, arguments: dict[str, object]
) -> None:
    assert run_tool(reader, "photo_detections", arguments).is_error


@pytest.mark.parametrize(
    ("name", "arguments"),
    [
        ("list_sessions", {}),
        ("counts_at", {"at": None}),
        ("class_events", NO_FILTERS),
        ("latest_snapshot", {}),
        ("photo_detections", {"at": None}),
        ("class_moves", NO_FILTERS),
    ],
)
def test_every_result_is_json(reader: HistoryReader, name: str, arguments: object) -> None:
    result = run_tool(reader, name, arguments)

    assert not result.is_error
    json.dumps(result.content)


# Moves ----------------------------------------------------------------------------------------

SWAP = "2026-10-19-0900"
"""The session `Scenario.add_swap_session` adds: the cup and the fork trade ends of the row
between 9:15 and 9:30 am."""


def _moves(
    scenario: "Scenario", arguments: dict[str, object], min_confidence: float | None = None
) -> dict[str, object]:
    """Add the swap session, its moves recorded at `min_confidence`, and look its moves up."""
    scenario.add_swap_session(min_confidence)
    connection = open_history_readonly(scenario.path)
    try:
        result = run_tool(scenario.reader(connection), "class_moves", arguments)
    finally:
        connection.close()
    assert not result.is_error, result.content
    return result.content


def _moves_again(scenario: "Scenario", arguments: dict[str, object]) -> dict[str, object]:
    """Look moves up again without adding the swap session a second time."""
    connection = open_history_readonly(scenario.path)
    try:
        result = run_tool(scenario.reader(connection), "class_moves", arguments)
    finally:
        connection.close()
    assert not result.is_error, result.content
    return result.content


def test_class_moves_lists_each_move_with_its_interval_and_regions(scenario: "Scenario") -> None:
    content = _moves(scenario, NO_FILTERS)

    assert content["moves"] == [
        {
            "session_id": SWAP,
            "class_name": name,
            "from_region": "top left",
            "to_region": "top left",
            "distance_long_sides": 0.18,
            "happened_after": "2026-10-19T09:15:00-04:00",
            "happened_after_text": "9:15 am on October 19",
            "happened_by": "2026-10-19T09:30:00-04:00",
            "happened_by_text": "9:30 am on October 19",
        }
        for name in ("cup", "fork")
    ]
    assert content["moves_per_class"] == {"cup": 1, "fork": 1}
    assert content["all_moves_between"] == {
        "happened_after": "2026-10-19T09:15:00-04:00",
        "happened_after_text": "9:15 am on October 19",
        "happened_by": "2026-10-19T09:30:00-04:00",
        "happened_by_text": "9:30 am on October 19",
    }
    assert content["truncated"] is False
    assert content["sessions_recorded"] == [{"session_id": SWAP, "min_move_distance": 0.08}]
    # The other two sessions were counted without moves: unknown, not "nothing moved".
    assert content["sessions_not_recorded"] == ["2026-10-18-0930", "2026-10-18-1330"]
    assert "not that nothing moved" in str(content["note"])
    # Only the distance was measured after lining the photos up; each region is its own photo's.
    assert "each in its own photo" in str(content["note"])


def test_class_moves_filter_by_class_and_time(scenario: "Scenario") -> None:
    # The move's interval ends at 9:30, so a range starting then still overlaps it.
    arguments = {**NO_FILTERS, "class_name": "Cup", "start": "2026-10-19T09:30:00-04:00"}

    content = _moves(scenario, arguments)

    moves = content["moves"]
    assert isinstance(moves, list)
    assert [move["class_name"] for move in moves] == ["cup"]
    assert content["moves_per_class"] == {"cup": 1}


@pytest.mark.parametrize(
    ("arguments", "reason"),
    [
        ({"class_name": "spatula"}, "no class named 'spatula' was ever counted"),
        (
            {"session_id": "2026-10-18-0930"},
            "moves were not recorded for these sessions, so whether anything moved is unknown",
        ),
        (
            {"start": "2026-10-19T09:31:00-04:00"},
            (
                "no recorded move matches these filters; photos that could not be lined up "
                "are not compared, so this does not show that nothing moved"
            ),
        ),
        ({"session_id": "2026-01-01-0000"}, "no session 2026-01-01-0000 in the history"),
    ],
)
def test_class_moves_say_why_none_are_listed(
    scenario: "Scenario", arguments: dict[str, object], reason: str
) -> None:
    content = _moves(scenario, {**NO_FILTERS, **arguments})

    assert content["moves"] == []
    assert content["all_moves_between"] is None
    assert content["empty_reason"] == reason


def test_class_moves_of_an_uncounted_session_are_unknown(scenario: "Scenario") -> None:
    """A session in the history that the selected data never counted is not "no such
    session": whether anything moved there is unknown."""
    uncounted = "2026-10-20-0900"
    start = datetime(2026, 10, 20, 9, 0, tzinfo=timezone(timedelta(hours=-4)))
    scenario.add_session(uncounted, start, ["cup", "cup"], count=False)

    only = _moves(scenario, {**NO_FILTERS, "session_id": uncounted})
    everything = _moves_again(scenario, NO_FILTERS)

    assert only["sessions_not_recorded"] == [uncounted]
    assert only["empty_reason"] == (
        "moves were not recorded for these sessions, so whether anything moved is unknown"
    )
    assert uncounted in everything["sessions_not_recorded"]


def test_class_moves_from_other_detections_are_not_recorded(scenario: "Scenario") -> None:
    content = _moves(scenario, {**NO_FILTERS, "session_id": SWAP}, min_confidence=0.5)

    assert content["sessions_not_recorded"] == [SWAP]
    assert "not recorded" in str(content["empty_reason"])


def test_class_moves_are_truncated_but_still_counted(
    scenario: "Scenario", monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tools, "MAX_EVENTS_RETURNED", 1)

    content = _moves(scenario, NO_FILTERS)

    assert content["truncated"] is True
    assert isinstance(content["moves"], list) and len(content["moves"]) == 1
    assert content["moves_per_class"] == {"cup": 1, "fork": 1}
    assert content["all_moves_between"] is not None


def test_an_answer_about_a_move_is_checked_against_its_interval(scenario: "Scenario") -> None:
    content = _moves(scenario, {**NO_FILTERS, "class_name": "cup"})
    call = ToolCall("class_moves", {**NO_FILTERS, "class_name": "cup"}, False, content)

    check = check_answer("A cup moved between 9:15 and 9:30 am on October 19.", [call])

    assert check.status == "verified"
