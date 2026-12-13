"""The service's endpoints. Every endpoint is a plain `def`: sqlite3, Pillow and the Claude SDK
block, so FastAPI runs them in its worker threads."""

import sys
from collections import Counter
from dataclasses import replace
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Request
from fastapi.responses import FileResponse, Response
from pydantic import AwareDatetime

from objhist_assistant.agent import Answer
from objhist_assistant.answer_check import check_answer
from objhist_assistant.history_reader import CountChange, HistoryReader, Photo
from objhist_assistant.spatial import place_objects

from .errors import PROBLEM_RESPONSES, ServiceError
from .history import AssistantReady, LoadedHistory
from .photos import (
    PHOTO_FILE_PATTERN,
    PHOTO_SIZES,
    SESSION_ID_PATTERN,
    PhotoUnavailableError,
    photo_path,
    thumbnail,
)
from .schemas import (
    AnswerCheckOut,
    AskIn,
    AskOut,
    AssistantHealth,
    CountsOut,
    EventsOut,
    Evidence,
    Health,
    HistoryHealth,
    ImageInfo,
    PhotoDetectedCounts,
    SessionDetectedCounts,
    SessionList,
    SessionNameIn,
    SessionOut,
    SessionPhotos,
    SnapshotOut,
    change_out,
    counts_out,
    optional_photo_ref,
    photo_ref,
    session_out,
    snapshot_object,
)
from .session_names import SessionNamesError
from .state import ServiceState

MAX_EVENTS_PER_REQUEST = 500
"""Enough for every change in the longest provided session many times over."""
ALL_EVENTS = 1_000_000
# The photo URL stays the same when its file is replaced, so browsers keep a copy but check it
# each time; the ETag makes an unchanged photo a quick 304.
PHOTO_CACHE_HEADERS = {
    "Cache-Control": "private, no-cache",
    "X-Content-Type-Options": "nosniff",
}

router = APIRouter(responses=PROBLEM_RESPONSES)


def _state(request: Request) -> ServiceState:
    return request.app.state.service


State = Annotated[ServiceState, Depends(_state)]


def _history(state: State) -> LoadedHistory:
    if not isinstance(state.history, LoadedHistory):
        raise ServiceError("history-unavailable", 503, "History unavailable", state.history.detail)
    return state.history


History = Annotated[LoadedHistory, Depends(_history)]


@router.get("/health", tags=["health"])
def health(state: State) -> Health:
    """Always 200 while the service runs, so the page can tell "unconfigured" from
    "unreachable"."""
    state.refresh_assistant()
    history = state.history
    if isinstance(history, LoadedHistory):
        sessions = history.reader.sessions()
        history_health = HistoryHealth(
            available=True,
            loaded_at=history.loaded_at,
            session_count=len(sessions),
            photo_count=sum(s.photo_count for s in sessions),
            data=history.data_version,
            sessions_without_run=list(history.reader.resolved.sessions_without_run),
        )
    else:
        history_health = HistoryHealth(
            available=False, reason=history.reason, detail=history.detail
        )
    assistant = state.assistant
    if isinstance(assistant, AssistantReady):
        assistant_health = AssistantHealth(configured=True, model=assistant.model)
    else:
        assistant_health = AssistantHealth(configured=False, detail=assistant.detail)
    healthy = history_health.available and assistant_health.configured
    return Health(
        status="ok" if healthy else "degraded",
        history=history_health,
        assistant=assistant_health,
    )


def _change_counts(reader: HistoryReader) -> Counter[str]:
    """Added and removed events per session, after each session's first photo."""
    return Counter(
        c.session_id
        for c in reader.class_events(limit=ALL_EVENTS).events
        if c.change != "present_at_first_photo"
    )


def _session_names(state: ServiceState) -> dict[str, str]:
    try:
        return state.session_names.read()
    except SessionNamesError as error:
        raise ServiceError(
            "session-names-unavailable", 503, "Session names unavailable", str(error)
        ) from error


@router.get("/sessions", tags=["history"])
def sessions(history: History, state: State) -> SessionList:
    """Every counted session, oldest first, with the name people gave it (if any). A names
    file that cannot be read is a `session-names-unavailable` problem, not a list without
    names."""
    reader = history.reader
    changes = _change_counts(reader)
    names = _session_names(state)
    return SessionList(
        sessions=[
            session_out(
                summary,
                changes[summary.session_id],
                reader.move_count(summary.session_id),
                names.get(summary.session_id),
            )
            for summary in reader.sessions()
        ],
        sessions_without_run=list(reader.resolved.sessions_without_run),
    )


SessionId = Annotated[str, Path(pattern=SESSION_ID_PATTERN.pattern, max_length=128)]


@router.put("/sessions/{session_id}/name", tags=["history"])
def rename_session(
    session_id: SessionId, body: SessionNameIn, history: History, state: State
) -> SessionOut:
    """Give a session a display name, or clear it with an empty name. The name is trimmed and
    has 1 to 60 characters without control characters. Only the service's names file
    changes; the history, the session ID and its photo times stay as they are."""
    reader = history.reader
    summary = next((s for s in reader.sessions() if s.session_id == session_id), None)
    if summary is None:
        raise ServiceError(
            "not-found", 404, "Session not found", f"No session {session_id} in this history."
        )
    name = body.name or None
    try:
        state.session_names.set(session_id, name)
    except SessionNamesError as error:
        raise ServiceError(
            "session-names-unavailable", 503, "Session name not saved", str(error)
        ) from error
    return session_out(
        summary, _change_counts(reader)[session_id], reader.move_count(session_id), name
    )


@router.get("/sessions/{session_id}/photos", tags=["history"])
def session_photos(session_id: SessionId, history: History) -> SessionPhotos:
    photos = history.reader.photos(session_id)
    if not photos:
        raise ServiceError(
            "not-found", 404, "Session not found", f"No session {session_id} in this history."
        )
    return SessionPhotos(session_id=session_id, photos=[photo_ref(p) for p in photos])


@router.get("/sessions/{session_id}/detected-counts", tags=["history"])
def session_detected_counts(session_id: SessionId, history: History) -> SessionDetectedCounts:
    """What the detector counted per class in each photo of a session, before the counting
    tracker's 2-photo rule. Compare it with the confirmed counts to see where the detector
    missed or doubled an object."""
    found = history.reader.detected_counts(session_id)
    if not found:
        raise ServiceError(
            "not-found", 404, "Session not found", f"No session {session_id} in this history."
        )
    return SessionDetectedCounts(
        session_id=session_id,
        photos=[PhotoDetectedCounts(photo=photo_ref(d.photo), counts=d.counts) for d in found],
    )


OptionalTime = Annotated[
    AwareDatetime | None,
    Query(description="ISO 8601 with a UTC offset; omitted means the latest photo."),
]


@router.get("/counts", tags=["history"])
def counts(history: History, at: OptionalTime = None) -> CountsOut:
    return counts_out(history.reader.counts_at(at), at)


@router.get("/events", tags=["history"])
def events(
    history: History,
    class_name: Annotated[str | None, Query(max_length=64)] = None,
    session_id: Annotated[str | None, Query(pattern=SESSION_ID_PATTERN.pattern)] = None,
    start: OptionalTime = None,
    end: OptionalTime = None,
    limit: Annotated[int, Query(ge=1, le=MAX_EVENTS_PER_REQUEST)] = MAX_EVENTS_PER_REQUEST,
) -> EventsOut:
    if start is not None and end is not None and start > end:
        raise ServiceError("invalid-request", 422, "Invalid range", "start is after end.")
    page = history.reader.class_events(class_name, session_id, start, end, limit)
    return EventsOut(
        events=[change_out(c) for c in page.events],
        truncated=page.truncated,
        known_classes=list(history.reader.class_names()),
    )


PhotoId = Annotated[str | None, Query(max_length=300, description="A frame ID from the history.")]


@router.get("/snapshot", tags=["history"])
def snapshot(
    history: History, state: State, photo_id: PhotoId = None, at: OptionalTime = None
) -> SnapshotOut:
    """One photo's detector boxes plus the confirmed counts at that photo. Pick the photo by
    `photo_id`, or the last photo at or before `at`, or the latest photo. `previous_photo` and
    `next_photo` are the neighbours within the photo's session. With `at`, `confirmed` is the
    counts at that time (its status says whether the time is after the session ended);
    otherwise it is the counts at the photo, found by its place in the session rather than by
    time, so photos that share a capture time stay distinct."""
    reader = history.reader
    if photo_id is not None and at is not None:
        raise ServiceError("invalid-request", 422, "Invalid request", "Give photo_id or at.")
    if photo_id is not None:
        found = reader.photo_detections_of(photo_id)
        if found is None:
            raise ServiceError("not-found", 404, "Photo not found", "No such photo here.")
    else:
        found = reader.photo_detections(at)
    photo = found.photo
    if photo is None:
        return SnapshotOut(
            status=found.status,
            photo=None,
            previous_photo=None,
            next_photo=optional_photo_ref(found.next_photo),
            photo_index=None,
            session_photo_count=None,
            image=None,
            objects=[],
            confirmed=counts_out(reader.counts_at(at), at),
        )
    session = reader.photos(photo.session_id)
    index = session.index(photo)
    path = photo_path(reader, state.settings.photo_root(photo.session_id), photo.frame_id)
    placed = (
        place_objects(list(found.boxes), found.image_width_px, found.image_height_px)
        if found.image_width_px > 0 and found.image_height_px > 0
        else ()
    )
    return SnapshotOut(
        status=found.status,
        photo=photo_ref(photo),
        previous_photo=photo_ref(session[index - 1]) if index > 0 else None,
        next_photo=photo_ref(session[index + 1]) if index + 1 < len(session) else None,
        photo_index=index,
        session_photo_count=len(session),
        image=ImageInfo(
            width_px=found.image_width_px,
            height_px=found.image_height_px,
            available=path is not None and path.is_file(),
        ),
        objects=[snapshot_object(p) for p in placed],
        confirmed=(
            counts_out(reader.counts_at(at), at)
            if at is not None
            else confirmed_at_photo(reader, session, index, found.next_photo)
        ),
    )


def confirmed_at_photo(
    reader: HistoryReader, session: tuple[Photo, ...], index: int, next_photo: Photo | None
) -> CountsOut:
    """Confirmed counts at `session[index]`, comparing photo positions instead of times. A
    change is confirmed from its `happened_by` photo on, and in progress from its
    `happened_after` photo until then."""
    position = {photo.frame_id: i for i, photo in enumerate(session)}
    changes = reader.class_events(session_id=session[index].session_id, limit=sys.maxsize).events
    counts: dict[str, int] = {}
    in_progress: list[CountChange] = []
    for change in changes:
        by = position[change.happened_by.frame_id]
        if by <= index:
            counts[change.class_name] = change.count_after
        elif (
            change.happened_after is not None and position[change.happened_after.frame_id] <= index
        ):
            in_progress.append(change)
    photo = session[index]
    return CountsOut(
        requested_at=photo.captured_at,
        status="within_session",
        as_of=photo_ref(photo),
        counts={name: count for name, count in sorted(counts.items()) if count > 0},
        changes_in_progress=[change_out(c) for c in in_progress],
        next_photo=optional_photo_ref(next_photo),
    )


@router.get(
    "/photos/{session_id}/{filename}",
    tags=["photos"],
    response_class=FileResponse,
    responses={200: {"content": {"image/webp": {}}, "description": "Downscaled, no metadata."}},
)
def photo(
    session_id: SessionId,
    filename: Annotated[str, Path(pattern=PHOTO_FILE_PATTERN.pattern, max_length=128)],
    history: History,
    state: State,
    request: Request,
    size: Annotated[
        str,
        Query(description="Longest edge, 640 or 1280, or `full` for the photo's own size."),
    ] = "1280",
) -> Response:
    if size not in PHOTO_SIZES:
        raise ServiceError(
            "invalid-request", 422, "Invalid size", "size must be 640, 1280 or full."
        )
    frame_id = f"{session_id}/{filename}"
    path = photo_path(history.reader, state.settings.photo_root(session_id), frame_id)
    if path is None:
        raise ServiceError("not-found", 404, "Photo not found", "No such photo here.")
    try:
        cached = thumbnail(path, state.settings.resolved_thumbnail_dir, frame_id, size)
    except PhotoUnavailableError as error:
        raise ServiceError("photo-unavailable", 404, "Photo unavailable", str(error)) from error
    # The cache file is named by a hash of the photo, its size and its modification time, so
    # it is a strong validator: it changes exactly when the thumbnail would.
    etag = f'"{cached.stem}"'
    headers = {**PHOTO_CACHE_HEADERS, "ETag": etag}
    if etag in (tag.strip() for tag in request.headers.get("if-none-match", "").split(",")):
        return Response(status_code=304, headers=headers)
    return FileResponse(
        cached,
        media_type="image/webp",
        headers=headers,
        content_disposition_type="inline",
    )


@router.post("/ask", tags=["assistant"])
def ask(body: AskIn, history: History, state: State) -> AskOut:
    """Ask the assistant. Questions run one at a time; a refusal is a normal answer with
    `outcome="declined"`, not an error."""
    state.refresh_assistant()
    if state.conversations is None or not isinstance(state.assistant, AssistantReady):
        detail = getattr(state.assistant, "detail", "The assistant is not configured.")
        raise ServiceError("assistant-unconfigured", 503, "Assistant not configured", detail)
    conversation_id, turn, answer = state.conversations.ask(
        body.question, body.conversation_id, body.session_id
    )
    if body.session_id is not None:
        # Describe the answer by the data it could see: that session alone.
        history = replace(history, reader=session_reader(history.reader, body.session_id))
    return ask_out(answer, conversation_id, turn, state.conversations.max_turns, history)


def session_reader(reader: HistoryReader, session_id: str) -> HistoryReader:
    """The reader of one session, or the problem the page shows for an unknown one."""
    try:
        return reader.for_session(session_id)
    except KeyError as error:
        raise ServiceError(
            "not-found", 404, "Session not found", f"No counted session {session_id} here."
        ) from error


def ask_out(
    answer: Answer, conversation_id: str, turn: int, max_turns: int, history: LoadedHistory
) -> AskOut:
    reader: HistoryReader = history.reader
    sessions = reader.sessions()
    latest = max((s.last_photo for s in sessions), key=lambda p: p.captured_at, default=None)
    record = answer.record
    return AskOut(
        conversation_id=conversation_id,
        turn=turn,
        max_turns=max_turns,
        outcome=answer.outcome,
        text=answer.text,
        asked_at=datetime.fromisoformat(str(record["asked_at"])),
        model=answer.models[-1] if answer.models else str(record["requested_model"]),
        models=list(answer.models),
        fell_back=answer.fell_back,
        prompt_version=str(record["prompt_version"]),
        data=history.data_version,
        history_through=optional_photo_ref(latest),
        evidence=[
            Evidence(
                tool=call.name,
                arguments=call.arguments,
                result=call.result,
                is_error=call.is_error,
            )
            for call in answer.tool_calls
        ],
        check=AnswerCheckOut.model_validate(
            check_answer(answer.text, answer.tool_calls, reader.class_names()),
            from_attributes=True,
        ),
    )
