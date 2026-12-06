"""The allowlisted, read-only tools the assistant's language model may call.

Each tool has a strict JSON schema (sent to the model) and a matching pydantic model that
validates the arguments again before anything runs, because model output is untrusted.
`run_tool` is the only way a tool call reaches the history: an unknown tool name or invalid
arguments give an error result the model can correct, never an exception or a query.

Results are JSON-serializable dicts. Times are ISO 8601 with the photo's UTC offset. Empty
results say so explicitly, so "nothing happened" is never confused with "no data".
"""

import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError, model_validator

from objhist_assistant.history_reader import CountChange, HistoryReader, Photo

MAX_EVENTS_RETURNED = 100
"""Upper bound on events in one result, so a broad question cannot flood the model's context."""

COUNTING_NOTE = (
    "Counts are per class: the history does not tell apart items of one class (which cup), "
    "and does not record moves or one item swapped for another of the same class."
)


class _ToolInput(BaseModel):
    # Strict: no silent coercion of model output (e.g. 5 to "5"). Timestamps still parse from
    # ISO strings because inputs are validated as JSON.
    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)


class NoInput(_ToolInput):
    pass


class CountsAtInput(_ToolInput):
    at: AwareDatetime | None
    """None means as of the latest photo."""


class ClassEventsInput(_ToolInput):
    class_name: Annotated[str, Field(min_length=1, max_length=64)] | None
    session_id: Annotated[str, Field(min_length=1, max_length=128)] | None
    start: AwareDatetime | None
    end: AwareDatetime | None

    @model_validator(mode="after")
    def _start_before_end(self) -> Self:
        if self.start is not None and self.end is not None and self.start > self.end:
            raise ValueError("start must not be after end")
        return self


@dataclass(frozen=True)
class ToolResult:
    content: dict[str, object]
    is_error: bool = False


ToolHandler = Callable[[HistoryReader, str], dict[str, object]]
"""Validates the call's JSON arguments with its own input model, then answers from the reader;
raises pydantic's ValidationError for invalid arguments."""


def _object_schema(properties: dict[str, object]) -> dict[str, object]:
    """Strict tool schemas need every object closed; optional arguments are required but
    nullable, so the model always states them explicitly."""
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


def _nullable(schema: dict[str, object], description: str) -> dict[str, object]:
    return {"anyOf": [schema, {"type": "null"}], "description": description}


_DATE_TIME = {"type": "string", "format": "date-time"}


def _time(photo: Photo | None) -> str | None:
    return None if photo is None else photo.captured_at.isoformat(timespec="seconds")


def _change(change: CountChange) -> dict[str, object]:
    return {
        "session_id": change.session_id,
        "class_name": change.class_name,
        "change": change.change,
        "count_before": change.count_before,
        "count_after": change.count_after,
        "happened_after": _time(change.happened_after),
        "happened_by": _time(change.happened_by),
    }


def _list_sessions(reader: HistoryReader, arguments: str) -> dict[str, object]:
    NoInput.model_validate_json(arguments)
    return {
        "sessions": [
            {
                "session_id": s.session_id,
                "photo_count": s.photo_count,
                "first_photo_at": _time(s.first_photo),
                "last_photo_at": _time(s.last_photo),
            }
            for s in reader.sessions()
        ],
        "sessions_without_data": list(reader.resolved.sessions_without_run),
        "note": (
            "Photos were taken only during these sessions; nothing is known between or after them."
        ),
    }


def _counts_at(reader: HistoryReader, arguments: str) -> dict[str, object]:
    tool_input = CountsAtInput.model_validate_json(arguments)
    result = reader.counts_at(tool_input.at)
    return {
        "requested_at": None if tool_input.at is None else tool_input.at.isoformat(),
        "status": result.status,
        "as_of_photo": None
        if result.as_of is None
        else {"session_id": result.as_of.session_id, "photo_at": _time(result.as_of)},
        "counts": result.counts,
        "changes_in_progress": [_change(c) for c in result.changes_in_progress],
        "next_photo_at": _time(result.next_photo),
        "note": COUNTING_NOTE,
    }


def _class_events(reader: HistoryReader, arguments: str) -> dict[str, object]:
    tool_input = ClassEventsInput.model_validate_json(arguments)
    class_name = None if tool_input.class_name is None else tool_input.class_name.lower()
    known = reader.class_names()
    page = reader.class_events(
        class_name, tool_input.session_id, tool_input.start, tool_input.end, MAX_EVENTS_RETURNED
    )
    result: dict[str, object] = {
        "events": [_change(change) for change in page.events],
        "truncated": page.truncated,
        "known_classes": list(known),
        "note": COUNTING_NOTE,
    }
    if not page.events:
        result["empty_reason"] = (
            f"no class named {class_name!r} was ever counted"
            if class_name is not None and class_name not in known
            else "no count changes match these filters"
        )
    return result


def _latest_snapshot(reader: HistoryReader, arguments: str) -> dict[str, object]:
    NoInput.model_validate_json(arguments)
    latest = reader.latest_photo_detections()
    if latest is None:
        return {"photo_at": None, "empty_reason": "the selected data has no photos"}
    photo, detected = latest
    confirmed = reader.counts_at(None)
    return {
        "session_id": photo.session_id,
        "photo_at": _time(photo),
        "detected_in_this_photo": detected,
        "confirmed_counts": confirmed.counts,
        "changes_in_progress": [_change(c) for c in confirmed.changes_in_progress],
        "note": (
            "detected_in_this_photo is one photo's raw detections, which can miss or double "
            "objects; confirmed_counts apply the rule that a change must hold in 2 photos in a "
            "row. Nothing after this photo was observed. " + COUNTING_NOTE
        ),
    }


@dataclass(frozen=True)
class _ToolSpec:
    definition: dict[str, object]
    handler: ToolHandler


_TOOLS: dict[str, _ToolSpec] = {
    "list_sessions": _ToolSpec(
        {
            "name": "list_sessions",
            "description": (
                "List the photo sessions in the history: each session's ID, number of photos, "
                "and the times of its first and last photo. Use it to learn what period the "
                "history covers before answering questions about times."
            ),
            "input_schema": _object_schema({}),
            "strict": True,
        },
        _list_sessions,
    ),
    "counts_at": _ToolSpec(
        {
            "name": "counts_at",
            "description": (
                "How many items of each class were on the counter at a time, as of the last "
                "photo at or before it. status says whether the time is inside a session, "
                "after a session's last photo (nothing observed since), or before any photo "
                "(unknown). changes_in_progress lists changes whose interval contains the time, "
                "when the count at that moment is uncertain. Pass at=null for the latest photo."
            ),
            "input_schema": _object_schema(
                {
                    "at": _nullable(
                        _DATE_TIME,
                        "ISO 8601 time with a UTC offset, e.g. 2026-10-12T16:30:00-04:00; "
                        "null for the latest photo",
                    )
                }
            ),
            "strict": True,
        },
        _counts_at,
    ),
    "class_events": _ToolSpec(
        {
            "name": "class_events",
            "description": (
                "When items of a class were added to or removed from the counter. Each event "
                "gives the counts before and after and the interval it happened in: after the "
                "photo at happened_after and by the photo at happened_by. present_at_first_photo "
                "means the items were already there when the session began (happened_after is "
                "null: placement time unknown). Filters are optional (null = any); start/end "
                f"keep events whose interval overlaps that range. At most {MAX_EVENTS_RETURNED} "
                "events; truncated=true means more matched."
            ),
            "input_schema": _object_schema(
                {
                    "class_name": _nullable(
                        {"type": "string"}, "class to filter by, e.g. 'cup'; null for all"
                    ),
                    "session_id": _nullable(
                        {"type": "string"}, "session to filter by; null for all"
                    ),
                    "start": _nullable(_DATE_TIME, "ISO 8601 time with a UTC offset, or null"),
                    "end": _nullable(_DATE_TIME, "ISO 8601 time with a UTC offset, or null"),
                }
            ),
            "strict": True,
        },
        _class_events,
    ),
    "latest_snapshot": _ToolSpec(
        {
            "name": "latest_snapshot",
            "description": (
                "The most recent photo in the history: when it was taken, what the detector "
                "found in it, and the confirmed counts as of that photo. Use it for questions "
                "about the counter now; nothing after this photo was observed."
            ),
            "input_schema": _object_schema({}),
            "strict": True,
        },
        _latest_snapshot,
    ),
}

TOOL_DEFINITIONS: tuple[dict[str, object], ...] = tuple(spec.definition for spec in _TOOLS.values())
"""What the model is told it may call, in a fixed order so prompt caching stays valid."""


def run_tool(reader: HistoryReader, name: str, tool_input: object) -> ToolResult:
    """Validate and run one tool call from the model. `tool_input` is the call's parsed JSON
    arguments; it is re-serialized and validated as JSON so that times arrive as ISO strings."""
    spec = _TOOLS.get(name)
    if spec is None:
        return ToolResult(
            {"error": f"unknown tool {name!r}; available tools: {', '.join(_TOOLS)}"},
            is_error=True,
        )
    try:
        arguments = json.dumps(tool_input)
    except (TypeError, ValueError) as error:
        return ToolResult({"error": f"arguments are not JSON: {error}"}, is_error=True)
    try:
        return ToolResult(spec.handler(reader, arguments))
    except ValidationError as error:
        return ToolResult(
            {
                "error": "invalid arguments",
                "details": error.errors(include_url=False, include_context=False),
            },
            is_error=True,
        )
