"""The allowlisted tools: their schemas, argument validation, and results."""

import json
from contextlib import closing
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING

import pytest

from objhist_assistant.history_reader import HistoryReader, open_history_readonly
from objhist_assistant.tools import (
    COUNTING_NOTE,
    COUNTING_NOTE_WITH_MOVES,
    TOOL_DEFINITIONS,
    TOOL_UNION_PARAMETER_LIMIT,
    run_tool,
)

if TYPE_CHECKING:
    # Test modules cannot import conftest at run time (importlib mode); type checkers can.
    from conftest import Scenario

NO_FILTERS = {"class_name": None, "session_id": None, "start": None, "end": None}


def test_tools_are_the_read_only_queries() -> None:
    assert [tool["name"] for tool in TOOL_DEFINITIONS] == [
        "list_sessions",
        "counts_at",
        "class_events",
        "class_moves",
        "latest_snapshot",
        "photo_detections",
        "class_neighbours",
        "class_durations",
        "session_summary",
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
        ("class_neighbours", {"class_name": "cup", "session_id": None}),
        ("class_durations", {"class_name": None, "session_id": None, "kind": None}),
        ("session_summary", {"session_id": None}),
    ],
)
def test_every_result_is_json(reader: HistoryReader, name: str, arguments: object) -> None:
    result = run_tool(reader, name, arguments)

    assert not result.is_error
    json.dumps(result.content)


def test_moves_on_counts_only_data_are_not_recorded(reader: HistoryReader) -> None:
    result = run_tool(reader, "class_moves", NO_FILTERS)

    assert not result.is_error
    assert result.content["moves_recorded"] is False
    assert result.content["moves"] == []
    assert "whether anything moved there" in str(result.content["empty_reason"])
    assert run_tool(reader, "class_events", NO_FILTERS).content["note"] == COUNTING_NOTE


def test_moves_are_listed_with_intervals(scenario: "Scenario") -> None:
    scenario.add_moving_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = scenario.reader(connection, scenario.preset(tracker_version="class-count-v2"))
        content = run_tool(reader, "class_moves", NO_FILTERS).content
        events_note = run_tool(reader, "class_events", NO_FILTERS).content["note"]

    assert content["moves_recorded"] is True
    assert content["moves"] == [
        {
            "session_id": scenario.moving,
            "class_name": "fork",
            "from_region": "top left",
            "to_region": "top left",
            "distance": 0.18,
            "camera": "fixed",
            "happened_after": scenario.moving_photo(0).isoformat(),
            "happened_after_text": "4:00 pm on October 18",
            "happened_by": scenario.moving_photo(1).isoformat(),
            "happened_by_text": "4:15 pm on October 18",
        },
        {
            "session_id": scenario.moving,
            "class_name": "fork",
            "from_region": "top left",
            "to_region": "top left",
            "distance": 0.18,
            "camera": "fixed",
            "happened_after": scenario.moving_photo(2).isoformat(),
            "happened_after_text": "4:30 pm on October 18",
            "happened_by": scenario.moving_photo(3).isoformat(),
            "happened_by_text": "4:45 pm on October 18",
        },
    ]
    assert content["moved_counts"] == {"fork": 2}
    assert content["truncated"] is False
    assert "unknown_intervals" not in content
    assert "assuming the camera stayed fixed" in str(content["note"])
    assert "sessions_without_moves" not in content
    assert events_note == COUNTING_NOTE_WITH_MOVES


def test_moves_on_counts_data_come_from_the_sessions_moves_run(scenario: "Scenario") -> None:
    swap = scenario.add_swap_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = scenario.reader(connection)
        content = run_tool(reader, "class_moves", NO_FILTERS).content
        morning = run_tool(reader, "class_moves", {**NO_FILTERS, "session_id": scenario.morning})

    assert content["moves_recorded"] is True
    assert content["moved_counts"] == {"cup": 1, "fork": 1}
    assert {m["session_id"] for m in content["moves"]} == {swap}
    assert sorted(content["sessions_without_moves"]) == sorted(
        [scenario.morning, scenario.afternoon]
    )
    assert morning.content["moves_recorded"] is False
    assert morning.content["moves"] == []


def test_no_moves_in_a_range_says_so(scenario: "Scenario") -> None:
    scenario.add_moving_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = scenario.reader(connection, scenario.preset(tracker_version="class-count-v2"))
        content = run_tool(
            reader,
            "class_moves",
            {**NO_FILTERS, "end": scenario.morning_photo(0).isoformat()},
        ).content

    assert content["moves"] == []
    assert content["empty_reason"] == "no moves match these filters"


def test_moves_of_an_unknown_class_say_so(scenario: "Scenario") -> None:
    scenario.add_moving_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = scenario.reader(connection, scenario.preset(tracker_version="class-count-v2"))
        content = run_tool(reader, "class_moves", {**NO_FILTERS, "class_name": "Teapot"}).content

    assert content["empty_reason"] == "no class named 'teapot' was ever counted"


def test_move_arguments_are_validated(reader: HistoryReader) -> None:
    result = run_tool(
        reader,
        "class_moves",
        {**NO_FILTERS, "start": "2026-10-18T12:00:00-04:00", "end": "2026-10-18T11:00:00-04:00"},
    )

    assert result.is_error


# Nearest boxes over many photos ---------------------------------------------------------------


def neighbours(reader: HistoryReader, class_name: str, **filters: object) -> dict[str, object]:
    result = run_tool(
        reader, "class_neighbours", {"session_id": None, **filters, "class_name": class_name}
    )
    assert not result.is_error
    return result.content


def test_neighbours_count_the_photos_each_class_was_nearest(
    reader: HistoryReader, scenario: "Scenario"
) -> None:
    # Boxes 40 px wide, 20 px apart: the knife (third slot, from p5) is nearest the fork.
    content = neighbours(reader, "knife", session_id=scenario.morning)

    assert (content["photos_checked"], content["photos_with_class"]) == (7, 2)
    assert content["nearest_neighbours"] == [
        {
            "class_name": "fork",
            "nearest_in_photos": 2,
            "photos_together": 2,
            "first_photo": {
                "session_id": scenario.morning,
                "photo_at": scenario.morning_photo(5).isoformat(),
                "photo_at_text": "10:45 am on October 18",
            },
            "last_photo": {
                "session_id": scenario.morning,
                "photo_at": scenario.morning_photo(6).isoformat(),
                "photo_at_text": "11:00 am on October 18",
            },
            "positions": [{"position": "right of fork", "photos": 2}],
        }
    ]
    assert content["first_photo_at_text"] == "9:30 am on October 18"
    assert content["last_photo_at_text"] == "11:00 am on October 18"
    assert "does not show the objects were close" in str(content["note"])
    assert "empty_reason" not in content


def test_neighbours_rank_classes_and_count_ties_and_the_same_class(
    reader: HistoryReader, scenario: "Scenario"
) -> None:
    # "cup cup fork" (p0-p2): the second cup is as near the first cup as the fork.
    ranked = neighbours(reader, "cup", session_id=scenario.morning)["nearest_neighbours"]

    assert [(n["class_name"], n["nearest_in_photos"], n["photos_together"]) for n in ranked] == [
        ("fork", 7, 7),
        ("cup", 3, 3),
    ]
    # Box numbers are left out: "cup 1" and "cup 2" are only this photo's numbering.
    assert ranked[1]["positions"] == [
        {"position": "left of cup", "photos": 3},
        {"position": "right of cup", "photos": 3},
    ]


def test_neighbours_read_only_the_photos_of_the_session(
    reader: HistoryReader, scenario: "Scenario"
) -> None:
    content = neighbours(reader, "knife", session_id=scenario.morning)

    # The seven morning photos; the knife is in the last two.
    assert (content["photos_checked"], content["photos_with_class"]) == (7, 2)


@pytest.mark.parametrize(
    ("class_name", "filters", "reason"),
    [
        ("teapot", {}, "no class named 'teapot' was ever counted"),
        ("plate", {"session_id": "2026-10-18-0930"}, "the detector found no plate in these photos"),
        ("plate", {"session_id": "2026-10-18-1330"}, "no other box was in a photo with the plate"),
        ("cup", {"session_id": "no-such-session"}, "no photos were taken in that session"),
    ],
)
def test_neighbours_say_why_none_were_found(
    reader: HistoryReader, class_name: str, filters: dict[str, object], reason: str
) -> None:
    content = neighbours(reader, class_name, **filters)

    assert content["nearest_neighbours"] == []
    assert content["empty_reason"] == reason


def test_neighbour_arguments_are_validated(reader: HistoryReader) -> None:
    # A time window is not an argument (see TOOL_UNION_PARAMETER_LIMIT), so it is refused.
    windowed = {"class_name": "cup", "session_id": None, "start": "2026-10-18T12:00:00-04:00"}
    assert run_tool(reader, "class_neighbours", windowed).is_error
    assert run_tool(reader, "class_neighbours", {"session_id": None}).is_error


# How long things were gone or on the counter --------------------------------------------------


def durations(reader: HistoryReader, **filters: object) -> dict[str, object]:
    arguments = {"class_name": None, "session_id": None, "kind": None, **filters}
    result = run_tool(reader, "class_durations", arguments)
    assert not result.is_error
    return result.content


def test_a_thing_still_gone_at_the_last_photo_was_gone_at_least_until_it(
    reader: HistoryReader, scenario: "Scenario"
) -> None:
    content = durations(reader, session_id=scenario.morning, kind="gone")

    (span,) = content["spans"]
    assert (span["class_name"], span["kind"], span["ended"]) == ("cup", "gone", None)
    assert span["started"]["happened_by_text"] == "10:15 am on October 18"
    # Surely gone from 10:15 to the last photo at 11:00; nothing is known after it.
    assert (span["shortest_text"], span["longest_text"]) == ("45 minutes", None)
    assert span["still_at_last_photo_at_text"] == "11:00 am on October 18"
    # Two cups that cannot be told apart.
    assert span["paired_in_order"] is True
    assert (span["could_be_longest"], span["could_be_shortest"]) == (True, True)
    assert "name all of them" in str(content["note"])


def test_how_long_things_stayed_on_the_counter(reader: HistoryReader, scenario: "Scenario") -> None:
    spans = durations(reader, session_id=scenario.morning, kind="on_counter")["spans"]

    assert [(s["class_name"], s["shortest_text"], s["longest_text"]) for s in spans] == [
        # Already there at 9:30: the first cup until it left (by 10:15, seen until 10:00).
        ("cup", "30 minutes", None),
        ("cup", "1 hour 30 minutes", None),
        ("fork", "1 hour 30 minutes", None),
        # Put down by 10:45, still there at the last photo.
        ("knife", "15 minutes", None),
    ]


def test_durations_filter_by_class_and_say_when_nothing_matches(
    reader: HistoryReader, scenario: "Scenario"
) -> None:
    assert durations(reader, class_name="Knife", kind="gone")["spans"] == []
    assert durations(reader, class_name="Knife", kind="gone")["empty_reason"] == (
        "no spans match these filters"
    )
    assert durations(reader, class_name="teapot")["empty_reason"] == (
        "no class named 'teapot' was ever counted"
    )
    afternoon = durations(reader, session_id=scenario.afternoon)["spans"]
    assert afternoon
    assert {s["session_id"] for s in afternoon} == {scenario.afternoon}


def test_duration_arguments_are_validated(reader: HistoryReader) -> None:
    no_filters = {"class_name": None, "session_id": None, "kind": None}
    assert run_tool(reader, "class_durations", {**no_filters, "kind": "missing"}).is_error
    assert run_tool(reader, "class_durations", {"class_name": None}).is_error
    windowed = {**no_filters, "start": "2026-10-18T13:00:00-04:00"}
    assert run_tool(reader, "class_durations", windowed).is_error


# A session at a glance --------------------------------------------------------------------------


def test_a_session_summary_has_its_ends_changes_and_moves(
    reader: HistoryReader, scenario: "Scenario"
) -> None:
    content = run_tool(reader, "session_summary", {"session_id": scenario.morning}).content

    assert content["photo_count"] == 7
    assert content["first_photo"]["photo_at_text"] == "9:30 am on October 18"
    assert content["first_photo"]["counts"] == {"cup": 2, "fork": 1}
    assert content["last_photo"]["photo_at_text"] == "11:00 am on October 18"
    assert content["last_photo"]["counts"] == {"cup": 1, "fork": 1, "knife": 1}
    assert (content["changes"], content["added_counts"], content["removed_counts"]) == (
        2,
        {"knife": 1},
        {"cup": 1},
    )
    assert content["most_changed"] == ["cup", "knife"]
    # This data records no moves for the session: unknown, not none.
    assert (content["moves_recorded"], content["moves"]) == (False, None)
    assert content["classes_seen"] == ["cup", "fork", "knife"]


def test_a_session_summary_defaults_to_the_latest_and_refuses_unknown_sessions(
    reader: HistoryReader, scenario: "Scenario"
) -> None:
    latest = run_tool(reader, "session_summary", {"session_id": None}).content
    unknown = run_tool(reader, "session_summary", {"session_id": "nope"}).content

    assert latest["session_id"] == scenario.afternoon
    assert unknown == {"session_id": "nope", "empty_reason": "there is no such session"}


def test_tool_schemas_stay_within_the_apis_union_parameter_limit() -> None:
    # Over the limit, the Claude API refuses every request, so no question can be answered.
    unions = [
        f"{tool['name']}.{name}"
        for tool in TOOL_DEFINITIONS
        for name, schema in tool["input_schema"]["properties"].items()
        if "anyOf" in schema or isinstance(schema.get("type"), list)
    ]
    assert len(unions) <= TOOL_UNION_PARAMETER_LIMIT, unions
