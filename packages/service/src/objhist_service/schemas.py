"""Response models of the history service.

These are a shared contract with the web app's zod schemas (apps/web/lib/schemas.ts): change
both together, and regenerate the recorded fixtures with
`uv run python -m objhist_service.export_fixtures`.

Times are ISO 8601 with the photo's own UTC offset, as the history stores them.
"""

from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, JsonValue, field_validator

from objhist_assistant.agent import MAX_QUESTION_CHARACTERS, Outcome
from objhist_assistant.answer_check import CheckStatus, ClaimKind, ClaimStatus
from objhist_assistant.history_reader import CountChange, CountsAt, Photo, SessionSummary
from objhist_assistant.spatial import PlacedObject

from .photos import SESSION_ID_PATTERN
from .session_names import MAX_SESSION_NAME_CHARACTERS, clean_session_name

HistoryReason = Literal[
    "missing_file", "schema_mismatch", "preset_invalid", "no_runs", "inconsistent"
]
CountsStatus = Literal["within_session", "after_session_end", "before_first_photo"]
ChangeKind = Literal["added", "removed", "present_at_first_photo"]

CONVERSATION_ID_PATTERN = r"^[0-9a-f]{32}$"
MAX_SESSION_NAME_INPUT_CHARACTERS = 4 * MAX_SESSION_NAME_CHARACTERS
"""Room for surrounding spaces; the trimmed name has its own, smaller limit."""


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class PhotoRef(_Model):
    photo_id: str
    """The frame ID, `<session_id>/<file>`."""
    session_id: str
    captured_at: AwareDatetime


class DataVersion(_Model):
    preset: str
    description: str
    detector_version: str
    tracker_version: str
    tracker_run_ids: list[int]


class HistoryHealth(_Model):
    available: bool
    reason: HistoryReason | None = None
    detail: str | None = None
    loaded_at: AwareDatetime | None = None
    """When the service read the history; runs added later appear after a restart."""
    session_count: int = 0
    photo_count: int = 0
    data: DataVersion | None = None
    sessions_without_run: list[str] = Field(default_factory=list)


class AssistantHealth(_Model):
    configured: bool
    """Credentials were found. A wrong key still fails on the first question."""
    model: str | None = None
    detail: str | None = None


class Health(_Model):
    status: Literal["ok", "degraded"]
    history: HistoryHealth
    assistant: AssistantHealth


class SessionOut(_Model):
    session_id: str
    photo_count: int
    first_photo: PhotoRef
    last_photo: PhotoRef
    change_count: int
    """Added and removed events after the first photo."""
    move_count: int | None = None
    """Moves recorded for the session (`GET /sessions/{id}/moves`), or None when they were not
    recorded: then nothing is known about moves, which is not the same as none."""
    name: str | None = None
    """A display name people gave the session ("Breakfast clean-up"), or None. It labels the
    session only; the ID and the photo times stay its identity (session_names.py)."""


class SessionNameIn(_Model):
    name: str = Field(max_length=MAX_SESSION_NAME_INPUT_CHARACTERS)
    """The new name; it is trimmed, and an empty name clears it."""

    @field_validator("name")
    @classmethod
    def _clean(cls, value: str) -> str:
        # Raises ValueError, which FastAPI turns into a 422 invalid-request problem.
        return clean_session_name(value) or ""


class SessionList(_Model):
    sessions: list[SessionOut]
    sessions_without_run: list[str]


class SessionPhotos(_Model):
    session_id: str
    photos: list[PhotoRef]


class PhotoDetectedCounts(_Model):
    photo: PhotoRef
    counts: dict[str, int]
    """Boxes per class the detector found in this photo, before the 2-photo confirmation rule;
    classes with none are left out."""


class SessionDetectedCounts(_Model):
    session_id: str
    photos: list[PhotoDetectedCounts]
    """Every photo of the session, in time order."""


class CountChangeOut(_Model):
    session_id: str
    class_name: str
    change: ChangeKind
    count_before: int
    count_after: int
    happened_after: PhotoRef | None
    """The last photo with the old count; None when present from the session's first photo."""
    happened_by: PhotoRef
    """The first photo of the run that confirmed the new count."""


class CountsOut(_Model):
    requested_at: AwareDatetime | None
    status: CountsStatus
    as_of: PhotoRef | None
    counts: dict[str, int]
    changes_in_progress: list[CountChangeOut]
    next_photo: PhotoRef | None


class EventsOut(_Model):
    events: list[CountChangeOut]
    truncated: bool
    known_classes: list[str]


class FractionBox(_Model):
    """Box edges as fractions (0-1) of the upright photo's width and height."""

    left: float
    top: float
    right: float
    bottom: float


class NearestBox(_Model):
    """One of the boxes nearest this one in the same photo (objhist_assistant.spatial)."""

    label: str
    horizontal: Literal["left", "right"] | None
    """"left" when this object's whole box lies left of that box's whole box, "right" the
    other way round; None when they share some width. Image directions."""
    vertical: Literal["above", "below"] | None
    """The same rule up and down the image. Both None means the two boxes overlap."""


class SnapshotObject(_Model):
    label: str
    """Numbers the boxes of this photo only ("cup 1"); not an identity across photos."""
    class_name: str
    confidence: float
    box: FractionBox
    region: str
    """Where the centre falls, in image directions ("middle left")."""
    nearest: list[NearestBox]
    """The box nearest this one, edge to edge, or every equally near one; empty when it is
    the photo's only box."""


class ImageInfo(_Model):
    width_px: int
    height_px: int
    available: bool
    """The photo file is on this machine; a history from another machine may not have it."""


class SnapshotOut(_Model):
    status: CountsStatus
    photo: PhotoRef | None
    previous_photo: PhotoRef | None
    next_photo: PhotoRef | None
    photo_index: int | None
    """Zero-based position in its session."""
    session_photo_count: int | None
    image: ImageInfo | None
    objects: list[SnapshotObject]
    """What the detector found in this one photo; it can miss or double objects."""
    confirmed: CountsOut
    """Confirmed per-class counts at this photo (the counting tracker's 2-photo rule)."""


class Evidence(_Model):
    tool: str
    arguments: JsonValue
    result: JsonValue | None
    is_error: bool


class CheckedClaim(_Model):
    kind: ClaimKind
    text: str
    """The words of the answer the claim was read from; model output, so render it as text."""
    status: ClaimStatus
    evidence_index: int | None
    """Index in `evidence` of the lookup that returned the matching value."""
    field: str | None
    """Where in that lookup the value was, e.g. `result.events[1]`."""


class AnswerCheckOut(_Model):
    """Every time and count the answer states, looked up in what `evidence` returned
    (objhist_assistant.answer_check). It annotates the answer and never changes it."""

    status: CheckStatus
    claims: list[CheckedClaim]


class AskIn(_Model):
    question: str = Field(min_length=1, max_length=MAX_QUESTION_CHARACTERS)
    conversation_id: str | None = Field(default=None, pattern=CONVERSATION_ID_PATTERN)
    session_id: str | None = Field(default=None, max_length=128, pattern=SESSION_ID_PATTERN.pattern)
    """The session the page shows. When set, the conversation answers from that session
    alone, and later questions in it must name the same session."""


class AskOut(_Model):
    conversation_id: str
    turn: int
    """How many questions this conversation has asked, this one included."""
    max_turns: int
    outcome: Outcome
    text: str
    """Plain text; render it as text, never as HTML."""
    asked_at: AwareDatetime
    model: str
    models: list[str]
    fell_back: bool
    prompt_version: str
    data: DataVersion
    history_through: PhotoRef | None
    """The latest photo in the history the answer was drawn from."""
    evidence: list[Evidence]
    """The history lookups the assistant made, with exactly what each returned."""
    check: AnswerCheckOut
    """Whether each time and count in `text` was found in `evidence`."""


# Conversions from the reader's dataclasses ------------------------------------------------


def photo_ref(photo: Photo) -> PhotoRef:
    return PhotoRef(
        photo_id=photo.frame_id, session_id=photo.session_id, captured_at=photo.captured_at
    )


def optional_photo_ref(photo: Photo | None) -> PhotoRef | None:
    return None if photo is None else photo_ref(photo)


def change_out(change: CountChange) -> CountChangeOut:
    return CountChangeOut(
        session_id=change.session_id,
        class_name=change.class_name,
        change=change.change,
        count_before=change.count_before,
        count_after=change.count_after,
        happened_after=optional_photo_ref(change.happened_after),
        happened_by=photo_ref(change.happened_by),
    )


def counts_out(counts: CountsAt, requested_at: AwareDatetime | None) -> CountsOut:
    return CountsOut(
        requested_at=requested_at,
        status=counts.status,
        as_of=optional_photo_ref(counts.as_of),
        counts=dict(counts.counts),
        changes_in_progress=[change_out(c) for c in counts.changes_in_progress],
        next_photo=optional_photo_ref(counts.next_photo),
    )


def session_out(
    summary: SessionSummary, change_count: int, move_count: int | None, name: str | None
) -> SessionOut:
    return SessionOut(
        session_id=summary.session_id,
        photo_count=summary.photo_count,
        first_photo=photo_ref(summary.first_photo),
        last_photo=photo_ref(summary.last_photo),
        change_count=change_count,
        move_count=move_count,
        name=name,
    )


def snapshot_object(placed: PlacedObject) -> SnapshotObject:
    return SnapshotObject(
        label=placed.label,
        class_name=placed.class_name,
        confidence=placed.confidence,
        box=FractionBox(left=placed.left, top=placed.top, right=placed.right, bottom=placed.bottom),
        region=f"{placed.vertical} {placed.horizontal}",
        nearest=[
            NearestBox(label=n.label, horizontal=n.horizontal, vertical=n.vertical)
            for n in placed.nearest
        ],
    )


VideoStageOut = Literal["uploading", "finding_frames", "detecting", "saving", "done", "failed"]
VideoFailureReasonOut = Literal["start_time_missing"]


class VideoJobOut(_Model):
    """An uploaded video on its way to becoming a session (videos.py)."""

    job_id: str
    filename: str
    """The name the browser sent, for display only."""
    stage: VideoStageOut
    created_at: AwareDatetime
    finished_at: AwareDatetime | None = None
    uploaded_bytes: int
    seconds_read: int | None = None
    """How far into the video the frame search has read, in whole seconds."""
    video_seconds: int | None = None
    session_id: str | None = None
    """Known once the frames are written; the session is in the history only at `done`."""
    frame_count: int | None = None
    started_at: AwareDatetime | None = None
    """When recording started, the time every frame's capture time counts from."""
    start_time_source: Literal["apple-creationdate", "mvhd", "given"] | None = None
    error: str | None = None
    failed_stage: VideoStageOut | None = None
    """The step that was running when the job failed."""
    failure_reason: VideoFailureReasonOut | None = None
    """A failure the page can act on: `start_time_missing` means the video does not say when
    it was recorded, so it must be sent again with `started_at`. Other failures have None."""
    name: str | None = None
    """The session name sent with the upload, given to the session when the job is done."""
    name_error: str | None = None
    """Why that name could not be saved; the session itself was still added."""
