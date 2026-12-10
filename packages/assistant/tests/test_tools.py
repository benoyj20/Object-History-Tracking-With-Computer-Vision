"""The allowlisted tools: their schemas, argument validation, and results."""

import json
from typing import TYPE_CHECKING

import pytest

from objhist_assistant.history_reader import HistoryReader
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
        "last_photo_at": "2026-10-18T11:00:00-04:00",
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
            "happened_by": "2026-10-18T10:15:00-04:00",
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
    }
    assert content["left_to_right"] == ["cup 1", "fork 1", "knife 1"]
    objects = content["objects"]
    assert isinstance(objects, list)
    cup, fork, _knife = objects
    assert cup["box"] == {"left": 0.01, "top": 0.01, "right": 0.05, "bottom": 0.05}
    assert cup["region"] == "top left"
    assert cup["nearest"] == [{"label": "fork 1", "gap": 0.02}]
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
    ],
)
def test_every_result_is_json(reader: HistoryReader, name: str, arguments: object) -> None:
    result = run_tool(reader, name, arguments)

    assert not result.is_error
    json.dumps(result.content)
