"""The allowlisted, read-only tools the assistant's language model may call.

Each tool has a strict JSON schema (sent to the model) and a matching pydantic model that
validates the arguments again before anything runs, because model output is untrusted.
`run_tool` is the only way a tool call reaches the history: an unknown tool name or invalid
arguments give an error result the model can correct, never an exception or a query.

Results are JSON-serializable dicts. Times are ISO 8601 with the photo's UTC offset. Empty
results say so explicitly, so "nothing happened" is never confused with "no data".
"""

import json
import re
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Annotated, Literal, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError, model_validator

from objhist_assistant.durations import RankedSpan, class_spans, duration_text, rank
from objhist_assistant.history_reader import (
    CountChange,
    HistoryReader,
    Move,
    Photo,
)
from objhist_assistant.spatial import place_objects

MAX_EVENTS_RETURNED = 100
"""Upper bound on events in one result, so a broad question cannot flood the model's context."""

ALL_CHANGES = 1_000_000
"""A page size no history reaches, for summaries that must see every change of a session."""

MAX_NEIGHBOUR_PHOTOS = 1_000
"""Photos one class_neighbours lookup reads, one query each; the whole history holds about
500, and the result is a short summary however many are read."""

NEIGHBOURS_NOTE = (
    "For each other class, nearest_in_photos counts the photos in which one of its boxes was "
    "the nearest box (smallest gap between box edges; equal gaps all count) to a box of the "
    "class asked about, and photos_together counts the photos showing both. Nearest is among "
    "the boxes in that photo only: it does not show the objects were close, since a box holds "
    "empty margin and the photo does not show distances on the counter. positions say where "
    "the class asked about lay against that neighbour, in photo_detections' words with box "
    "numbers left out, and in how many photos. Photos in which the detector missed the class "
    "are not counted."
)

COUNTING_NOTE = (
    "Counts are per class: the history does not tell apart items of one class (which cup), "
    "or one item swapped for another of the same class. Moves within the counter are not "
    "count changes; class_moves lists them."
)
"""For data whose tracker records no moves (`class-count-v1`)."""

COUNTING_NOTE_WITH_MOVES = (
    "Counts are per class: the history does not tell apart items of one class (which cup), "
    "and does not see one item swapped for another of the same class. Moves within the counter "
    "are in class_moves."
)
"""For data whose tracker records moves (`class-count-v2`)."""

MOVES_NOTE = (
    "A move means a box of this class left one spot and a box of the class stands at another "
    "in a later photo. Each move's camera says how its two photos were compared. fixed: "
    "positions compared directly, assuming the camera stayed fixed (as on a phone stand); if "
    "the camera moved between two photos, every object seems to move, so when most classes "
    "moved between the same two photos, say the camera may have moved rather than reporting "
    "each as certain. lined_up: the photos were first lined up on their shared background, so "
    "a small camera shift is not a move. It cannot say which item of the class moved; two "
    "identical items trading places is not seen; and one item taken away while another of its "
    "class is put down elsewhere looks like a move. from_region and to_region are thirds of "
    "each photo as the camera saw it, not directions in the kitchen; distance is a fraction of "
    "the photo's long side. moved_counts counts every matching move, including any not listed. "
    "sessions_without_moves lists sessions in the range whose moves were not recorded: "
    "whether anything moved in them is unknown, so never say nothing moved there. The move "
    "rule has not yet been checked against labelled moves."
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


class DurationsInput(_ToolInput):
    class_name: Annotated[str, Field(min_length=1, max_length=64)] | None
    session_id: Annotated[str, Field(min_length=1, max_length=128)] | None
    kind: Literal["gone", "on_counter"] | None
    start: AwareDatetime | None
    end: AwareDatetime | None

    @model_validator(mode="after")
    def _start_before_end(self) -> Self:
        if self.start is not None and self.end is not None and self.start > self.end:
            raise ValueError("start must not be after end")
        return self


class SummaryInput(_ToolInput):
    session_id: Annotated[str, Field(min_length=1, max_length=128)] | None


class NeighboursInput(_ToolInput):
    class_name: Annotated[str, Field(min_length=1, max_length=64)]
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
    """The photo's exact capture time. Not cut to the second: photos are captured at fractions
    of a second (video stills every half second, phone EXIF milliseconds), and a time cut short
    falls before its photo, so a lookup "at or before" it names the photo before instead."""
    return None if photo is None else photo.captured_at.isoformat()


def _readable(photo: Photo | None) -> str | None:
    """The photo's time as the model should write it, in the photo's own time zone:
    "4:03:31 pm on December 9", with seconds only when they are not zero and without the
    fraction. Given beside every ISO time so the model copies it instead of converting it
    (it once wrote 2026-12-09T16:03:31-05:00 as "3:03 pm")."""
    if photo is None:
        return None
    moment = photo.captured_at
    seconds = f":{moment.second:02d}" if moment.second else ""
    hour = moment.hour % 12 or 12
    return (
        f"{hour}:{moment.minute:02d}{seconds} {'am' if moment.hour < 12 else 'pm'}"
        f" on {moment:%B} {moment.day}"
    )


def _times(key: str, photo: Photo | None) -> dict[str, str | None]:
    """`key` with the photo's exact ISO time, and `{key}_text` with its readable copy."""
    return {key: _time(photo), f"{key}_text": _readable(photo)}


def _change(change: CountChange) -> dict[str, object]:
    return {
        "session_id": change.session_id,
        "class_name": change.class_name,
        "change": change.change,
        "count_before": change.count_before,
        "count_after": change.count_after,
        **_times("happened_after", change.happened_after),
        **_times("happened_by", change.happened_by),
    }


def _counting_note(reader: HistoryReader) -> str:
    return COUNTING_NOTE_WITH_MOVES if reader.records_moves else COUNTING_NOTE


def _move(move: Move) -> dict[str, object]:
    return {
        "session_id": move.session_id,
        "class_name": move.class_name,
        "from_region": move.from_region,
        "to_region": move.to_region,
        "distance": round(move.distance, 2),
        "camera": move.camera,
        **_times("happened_after", move.happened_after),
        **_times("happened_by", move.happened_by),
    }


def _list_sessions(reader: HistoryReader, arguments: str) -> dict[str, object]:
    NoInput.model_validate_json(arguments)
    return {
        "sessions": [
            {
                "session_id": s.session_id,
                "photo_count": s.photo_count,
                **_times("first_photo_at", s.first_photo),
                **_times("last_photo_at", s.last_photo),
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
        else {"session_id": result.as_of.session_id, **_times("photo_at", result.as_of)},
        "counts": result.counts,
        "changes_in_progress": [_change(c) for c in result.changes_in_progress],
        **_times("next_photo_at", result.next_photo),
        "note": _counting_note(reader),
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
        "note": _counting_note(reader),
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
    latest = reader.photo_detections(None)
    if latest.photo is None:
        return {"photo_at": None, "empty_reason": "the selected data has no photos"}
    detected = Counter(box.class_name for box in latest.boxes)
    confirmed = reader.counts_at(None)
    return {
        "session_id": latest.photo.session_id,
        **_times("photo_at", latest.photo),
        "detected_in_this_photo": dict(sorted(detected.items())),
        "confirmed_counts": confirmed.counts,
        "changes_in_progress": [_change(c) for c in confirmed.changes_in_progress],
        "note": (
            "detected_in_this_photo is one photo's raw detections, which can miss or double "
            "objects; confirmed_counts apply the rule that a change must hold in 2 photos in a "
            "row. Nothing after this photo was observed. " + _counting_note(reader)
        ),
    }


def _class_moves(reader: HistoryReader, arguments: str) -> dict[str, object]:
    tool_input = ClassEventsInput.model_validate_json(arguments)
    class_name = None if tool_input.class_name is None else tool_input.class_name.lower()
    known = reader.class_names()
    page = reader.moves(
        class_name, tool_input.session_id, tool_input.start, tool_input.end, MAX_EVENTS_RETURNED
    )
    if not page.recorded:
        return {
            "moves_recorded": False,
            "moves": [],
            "empty_reason": (
                "moves were not recorded for the sessions asked about, so the history cannot "
                "say whether anything moved there"
            ),
        }
    result: dict[str, object] = {
        "moves_recorded": True,
        "moves": [_move(move) for move in page.moves],
        "truncated": page.truncated,
        "moved_counts": page.moved_counts,
        "known_classes": list(known),
        "note": MOVES_NOTE,
    }
    if page.sessions_not_recorded:
        result["sessions_without_moves"] = list(page.sessions_not_recorded)
    if not page.moves:
        result["empty_reason"] = (
            f"no class named {class_name!r} was ever counted"
            if class_name is not None and class_name not in known
            else "no moves match these filters"
        )
    return result


POSITION_NOTE = (
    "Positions describe this one photo as the camera saw it: left, right, top, and bottom are "
    "image directions, not directions in the kitchen, and higher in the image usually means "
    "farther from the camera, not on top of something. Box edges and centres are fractions of "
    "the image width (x) and height (y); gap is the edge-to-edge distance between two boxes as "
    "a fraction of the image width. Labels such as 'cup 1' number one class's boxes in this "
    "photo from left to right; they do not identify the same item in another photo. Never "
    "compare these positions with a photo from another session: the camera may have moved. "
    "These are one photo's raw detections, which can miss or double objects, so they can "
    "differ from the confirmed counts."
)


def _photo_detections(reader: HistoryReader, arguments: str) -> dict[str, object]:
    tool_input = CountsAtInput.model_validate_json(arguments)
    found = reader.photo_detections(tool_input.at)
    result: dict[str, object] = {
        "requested_at": None if tool_input.at is None else tool_input.at.isoformat(),
        "status": found.status,
        "photo": None
        if found.photo is None
        else {"session_id": found.photo.session_id, **_times("photo_at", found.photo)},
        **_times("next_photo_at", found.next_photo),
    }
    if found.photo is None:
        result["objects"] = []
        result["empty_reason"] = "the time is before the first photo, so nothing was observed"
        return result
    placed = place_objects(list(found.boxes), found.image_width_px, found.image_height_px)
    result["objects"] = [
        {
            "label": o.label,
            "class_name": o.class_name,
            "confidence": o.confidence,
            "box": {"left": o.left, "top": o.top, "right": o.right, "bottom": o.bottom},
            "centre": {"x": o.centre_x, "y": o.centre_y},
            "region": f"{o.vertical} {o.horizontal}",
            "nearest": [
                {"label": n.label, "gap": n.gap, "position": n.position} for n in o.nearest
            ],
            "relative_to_others": [{"label": n.label, "position": n.position} for n in o.others],
        }
        for o in placed
    ]
    result["left_to_right"] = [o.label for o in placed]
    if not placed:
        result["empty_reason"] = "the detector found no objects in this photo"
    result["note"] = POSITION_NOTE
    return result


DURATIONS_NOTE = (
    "Each span is a stretch a thing was gone (from being taken away to being put back) or on "
    "the counter (from being put down, or from the first photo, to being taken away). The "
    "photos only bound it: shortest_text is the least it can have lasted and longest_text the "
    "most; longest is null when it was already there at the first photo or had not ended by "
    "the last photo, so only 'at least' is known. could_be_longest and could_be_shortest mark, "
    "among the spans of the same kind matching the filters, every span the photos do not rule "
    "out; name all of them. paired_in_order means the session had more than one of that thing, "
    "which cannot be told apart, so the span is of 'a cup', not a particular cup."
)

SUMMARY_NOTE = (
    "first_photo.counts are the things already there at the first photo; last_photo.counts are "
    "the confirmed counts as of the last photo. added_counts and removed_counts count the "
    "things put down and taken away during the session. moves_recorded false means whether "
    "anything moved is unknown."
)


def _class_durations(reader: HistoryReader, arguments: str) -> dict[str, object]:
    tool_input = DurationsInput.model_validate_json(arguments)
    class_name = None if tool_input.class_name is None else tool_input.class_name.lower()
    sessions = [
        s
        for s in reader.sessions()
        if tool_input.session_id is None or s.session_id == tool_input.session_id
    ]
    # Every change of the sessions, not one page: a span needs the change that ends it.
    changes = reader.class_events(class_name, tool_input.session_id, limit=ALL_CHANGES).events
    matching = [
        span
        for span in class_spans(changes, sessions)
        if (tool_input.kind is None or span.kind == tool_input.kind)
        and (
            tool_input.end is None
            or (span.started.happened_after or span.started.happened_by).captured_at
            <= tool_input.end
        )
        and (
            tool_input.start is None
            or (span.last_photo if span.ended is None else span.ended.happened_by).captured_at
            >= tool_input.start
        )
    ]
    ranked = rank(matching)
    result: dict[str, object] = {
        "spans": [_span(r) for r in ranked[:MAX_EVENTS_RETURNED]],
        "truncated": len(ranked) > MAX_EVENTS_RETURNED,
        "note": DURATIONS_NOTE,
    }
    if not ranked:
        result["empty_reason"] = (
            f"no class named {class_name!r} was ever counted"
            if class_name is not None and class_name not in reader.class_names()
            else "no spans match these filters"
        )
    return result


def _span(ranked: RankedSpan) -> dict[str, object]:
    span = ranked.span
    result: dict[str, object] = {
        "session_id": span.session_id,
        "class_name": span.class_name,
        "kind": span.kind,
        "started": _change(span.started),
        "ended": None if span.ended is None else _change(span.ended),
        "shortest_seconds": round(span.shortest.total_seconds(), 3),
        "shortest_text": duration_text(span.shortest, round_up=False),
        "longest_seconds": None if span.longest is None else round(span.longest.total_seconds(), 3),
        "longest_text": None
        if span.longest is None
        else duration_text(span.longest, round_up=True),
        "could_be_longest": ranked.could_be_longest,
        "could_be_shortest": ranked.could_be_shortest,
        "paired_in_order": span.paired_in_order,
    }
    if span.ended is None:
        result.update(_times("still_at_last_photo_at", span.last_photo))
    return result


def _session_summary(reader: HistoryReader, arguments: str) -> dict[str, object]:
    tool_input = SummaryInput.model_validate_json(arguments)
    sessions = reader.sessions()
    if tool_input.session_id is None:
        chosen = max(sessions, key=lambda s: s.last_photo.captured_at, default=None)
    else:
        chosen = next((s for s in sessions if s.session_id == tool_input.session_id), None)
    if chosen is None:
        return {
            "session_id": tool_input.session_id,
            "empty_reason": "there is no such session"
            if tool_input.session_id is not None
            else "the history has no sessions",
        }
    changes = reader.class_events(session_id=chosen.session_id, limit=ALL_CHANGES).events
    first_counts = {
        c.class_name: c.count_after for c in changes if c.change == "present_at_first_photo"
    }
    added: Counter[str] = Counter()
    removed: Counter[str] = Counter()
    for c in changes:
        if c.change == "added":
            added[c.class_name] += c.count_after - c.count_before
        elif c.change == "removed":
            removed[c.class_name] += c.count_before - c.count_after
    last = reader.counts_at(chosen.last_photo.captured_at)
    moves = reader.moves(session_id=chosen.session_id, limit=0)
    changed = {name: added[name] + removed[name] for name in set(added) | set(removed)}
    most = max(changed.values(), default=0)
    return {
        "session_id": chosen.session_id,
        "photo_count": chosen.photo_count,
        "first_photo": {
            "session_id": chosen.session_id,
            **_times("photo_at", chosen.first_photo),
            "counts": dict(sorted(first_counts.items())),
        },
        "last_photo": {
            "session_id": chosen.session_id,
            **_times("photo_at", chosen.last_photo),
            "counts": last.counts,
        },
        "changes": sum(1 for c in changes if c.change != "present_at_first_photo"),
        "added_counts": dict(sorted(added.items())),
        "removed_counts": dict(sorted(removed.items())),
        "most_changed": sorted(name for name, n in changed.items() if n == most and most > 0),
        "moves_recorded": moves.recorded,
        "moves": sum(moves.moved_counts.values()) if moves.recorded else None,
        "moved_counts": moves.moved_counts if moves.recorded else None,
        "classes_seen": sorted({c.class_name for c in changes}),
        "note": SUMMARY_NOTE,
    }


@dataclass
class _Neighbour:
    """One class found nearest to the asked-about class, over the photos read."""

    class_name: str
    photos: list[Photo] = field(default_factory=list)
    positions: Counter[str] = field(default_factory=Counter)


def _class_neighbours(reader: HistoryReader, arguments: str) -> dict[str, object]:
    tool_input = NeighboursInput.model_validate_json(arguments)
    class_name = tool_input.class_name.lower()
    photos = reader.photos_in(tool_input.session_id, tool_input.start, tool_input.end)
    truncated = len(photos) > MAX_NEIGHBOUR_PHOTOS
    photos = photos[:MAX_NEIGHBOUR_PHOTOS]
    found: dict[str, _Neighbour] = {}
    together: Counter[str] = Counter()
    with_class = 0
    for photo in photos:
        detections = reader.photo_detections_of(photo.frame_id)
        if detections is None or not detections.boxes:
            continue
        placed = place_objects(
            list(detections.boxes), detections.image_width_px, detections.image_height_px
        )
        subjects = [o for o in placed if o.class_name == class_name]
        if not subjects:
            continue
        with_class += 1
        classes = {o.label: o.class_name for o in placed}
        others = [o.class_name for o in placed if o.class_name != class_name]
        together.update(set(others) | ({class_name} if len(subjects) > 1 else set()))
        positions: dict[str, set[str]] = {}
        for subject in subjects:
            for neighbour in subject.nearest:
                other = classes[neighbour.label]
                words = re.sub(rf"\b{re.escape(neighbour.label)}\b", other, neighbour.position)
                positions.setdefault(other, set()).add(words)
        for other, words_seen in positions.items():
            entry = found.setdefault(other, _Neighbour(other))
            entry.photos.append(photo)
            entry.positions.update(words_seen)
    ranked = sorted(found.values(), key=lambda n: (-len(n.photos), n.class_name))
    result: dict[str, object] = {
        "class_name": class_name,
        "session_id": tool_input.session_id,
        "photos_checked": len(photos),
        "photos_with_class": with_class,
        "truncated": truncated,
        "nearest_neighbours": [
            {
                "class_name": n.class_name,
                "nearest_in_photos": len(n.photos),
                "photos_together": together[n.class_name],
                "first_photo": {
                    "session_id": n.photos[0].session_id,
                    **_times("photo_at", n.photos[0]),
                },
                "last_photo": {
                    "session_id": n.photos[-1].session_id,
                    **_times("photo_at", n.photos[-1]),
                },
                "positions": [
                    {"position": words, "photos": count}
                    for words, count in sorted(n.positions.items(), key=lambda p: (-p[1], p[0]))
                ],
            }
            for n in ranked
        ],
        "note": NEIGHBOURS_NOTE,
    }
    if photos:
        result.update(_times("first_photo_at", photos[0]))
        result.update(_times("last_photo_at", photos[-1]))
    if not photos:
        result["empty_reason"] = "no photos were taken in that session or range"
    elif class_name not in reader.class_names():
        result["empty_reason"] = f"no class named {class_name!r} was ever counted"
    elif with_class == 0:
        result["empty_reason"] = f"the detector found no {class_name} in these photos"
    elif not ranked:
        result["empty_reason"] = f"no other box was in a photo with the {class_name}"
    return result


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
    "class_moves": _ToolSpec(
        {
            "name": "class_moves",
            "description": (
                "When items of a class moved to another spot on the counter. Each move gives "
                "the class, where it was and where it went (regions of each photo), how far, "
                "and the interval it happened in: after the photo at happened_after and by the "
                "photo at happened_by. It cannot say which item of the class moved. "
                "moves_recorded=false means no moves were recorded for the sessions asked "
                "about, so whether anything moved is unknown. camera says how each move's "
                "photos were compared. Filters "
                "are optional (null = any); start/end keep moves whose interval overlaps that "
                f"range. At most {MAX_EVENTS_RETURNED} moves; truncated=true means more matched. "
                "Use it rather than comparing photos yourself."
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
        _class_moves,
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
    "photo_detections": _ToolSpec(
        {
            "name": "photo_detections",
            "description": (
                "Where the detector found objects in one photo: the last photo at or before a "
                "time, or the latest photo for at=null. For each object it gives its box and "
                "centre as fractions of the image, its region of the image (e.g. 'bottom "
                "left'), its nearest other objects with the gap between them, where it lies "
                "against every other object in words worked out from the box edges "
                "('left of plate 1', 'at the top-left corner of plate 1', 'inside the outline "
                "of plate 1 in the photo'); left_to_right lists all objects in image order. Use "
                "it for questions about where things are or what is next to what. It describes a "
                "single photo; never compare its positions with a photo from another session."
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
        _photo_detections,
    ),
    "class_neighbours": _ToolSpec(
        {
            "name": "class_neighbours",
            "description": (
                "Across every photo of a session or time range, which other classes' boxes "
                "were nearest to the boxes of one class: for each, in how many photos it was "
                "the nearest, in how many both were seen, the first and last of those photos, "
                "and where the class lay against it ('right of plate') in how many photos. Use "
                "it for what something was near, close to, beside or next to over time, rather "
                "than reading one photo. session_id, start and end are optional (null = the "
                "whole history); start/end keep photos taken in that range. Nearest is among "
                "the boxes of a photo, not a distance on the counter."
            ),
            "input_schema": _object_schema(
                {
                    "class_name": {"type": "string", "description": "the class, e.g. 'knife'"},
                    "session_id": _nullable({"type": "string"}, "session to read; null for all"),
                    "start": _nullable(_DATE_TIME, "ISO 8601 time with a UTC offset, or null"),
                    "end": _nullable(_DATE_TIME, "ISO 8601 time with a UTC offset, or null"),
                }
            ),
            "strict": True,
        },
        _class_neighbours,
    ),
    "class_durations": _ToolSpec(
        {
            "name": "class_durations",
            "description": (
                "How long things were gone from the counter (taken away, then put back) and how "
                "long they stayed on it, each as the shortest and longest it can have lasted "
                "between the photos (shortest_text, longest_text), with the changes that began "
                "and ended it, and could_be_longest / could_be_shortest marking every span the "
                "photos do not rule out as the longest or shortest of its kind. Use it for how "
                "long, the longest, the shortest, or whether anything was gone for more than "
                "some time, rather than working durations out yourself. All filters are "
                "optional (null = any); kind is 'gone' or 'on_counter'; start/end keep spans "
                f"overlapping that range. At most {MAX_EVENTS_RETURNED} spans; truncated=true "
                "means more matched (the marks still count them all)."
            ),
            "input_schema": _object_schema(
                {
                    "class_name": _nullable(
                        {"type": "string"}, "class to filter by, e.g. 'cup'; null for all"
                    ),
                    "session_id": _nullable(
                        {"type": "string"}, "session to filter by; null for all"
                    ),
                    "kind": _nullable(
                        {"type": "string", "enum": ["gone", "on_counter"]},
                        "'gone' or 'on_counter'; null for both",
                    ),
                    "start": _nullable(_DATE_TIME, "ISO 8601 time with a UTC offset, or null"),
                    "end": _nullable(_DATE_TIME, "ISO 8601 time with a UTC offset, or null"),
                }
            ),
            "strict": True,
        },
        _class_durations,
    ),
    "session_summary": _ToolSpec(
        {
            "name": "session_summary",
            "description": (
                "One session at a glance: its first and last photo with the counts at each, "
                "how many changes there were, how many of each thing were put down and taken "
                "away, which things changed most, and how many moves were recorded. Use it for "
                "what happened in a session, or as a first look before more detailed lookups. "
                "session_id null means the latest session."
            ),
            "input_schema": _object_schema(
                {
                    "session_id": _nullable(
                        {"type": "string"}, "the session; null for the latest one"
                    )
                }
            ),
            "strict": True,
        },
        _session_summary,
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
