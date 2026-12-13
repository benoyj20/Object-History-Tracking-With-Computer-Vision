"""Moves: where a class's boxes went within one session (ADR 0012, `class_move_events`).

`GET /sessions/{session_id}/moves` lists the moves the history recorded for a session. Like the
count events, a move belongs to a class, not to an identified object: some box of the class
left one spot and a box of the class is at another. Each end names its photo and its box (an
index into that photo's `/snapshot` objects), so the page can show both.

`GET /move-trails?photo_id=...` gives the old spot of every move that arrived in one photo,
so the page can draw where the object came from. Moves assume a fixed camera (ADR 0012), so
the old box is drawn at the same place in this photo as in its own: the same pixel is the same
spot on the counter. If the camera moved, the drawn spot is off by as much. Photos of different
sizes have no common pixels, so their old spot is not drawn (`from_box` is None).

Runs recorded before 2026-12-12 lined the photos up from the counter's texture before measuring
a move (their settings hold `keypoint_*` values); `camera` says which kind a session's run is.

These models are a contract with the web app's zod schema (apps/web/lib/moves.ts).
"""

from dataclasses import dataclass
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict

from objhist_assistant.history_reader import (
    ClassMove,
    HistoryReader,
    HistoryReaderError,
    MovedBox,
    Photo,
    SessionMoves,
)
from objhist_assistant.spatial import PlacedObject, place_objects, placement_order
from objhist_core import BoundingBox

from .errors import PROBLEM_RESPONSES, ServiceError
from .routes import History, SessionId
from .schemas import FractionBox, PhotoRef, photo_ref

DISTANCE_DECIMALS = 3
TRAIL_METHOD = "fixed camera: the old box at its own place in the photo"

router = APIRouter(responses=PROBLEM_RESPONSES)


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class MoveEnd(_Model):
    photo: PhotoRef
    photo_index: int
    """Zero-based position in its session, as `/snapshot`'s `photo_index`."""
    box: int
    """The box: its index in `/snapshot`'s `objects` for this photo."""
    label: str
    """That box's label in this photo ("cup 1"); not an identity across photos."""
    position: FractionBox
    """The box in its own photo, as fractions of that photo's width and height."""


class MoveOut(_Model):
    class_name: str
    before: MoveEnd
    """The last photo with a box at the old spot; the move happened after it."""
    after: MoveEnd
    """The first photo with a box at the new spot; the move happened by then."""
    distance_long_sides: float
    """How far the point the object stands on (its box's bottom centre) shifted, in units of
    the photo's long side: compared directly for a `fixed` run, after lining the photos up for
    a `lined_up` one."""


class SessionMovesOut(_Model):
    session_id: str
    status: Literal["recorded", "not_recorded"]
    """`not_recorded`: no moves run in the history matches this session's counting run, so
    nothing is known about moves. It does not mean nothing moved."""
    tracker_run_id: int | None
    min_move_distance: float | None
    """The shortest shift recorded as a move, in long-side units; shorter ones are not moves."""
    camera: Literal["fixed", "lined_up"] | None
    """How the run compared positions: `fixed` assumes the camera did not move (ADR 0012);
    `lined_up` (runs before 2026-12-12) lined each pair of photos up first and never compared
    photos it could not line up. None when not recorded."""
    moves: list[MoveOut]
    """Oldest first."""


class MoveTrail(_Model):
    move: MoveOut
    from_box: FractionBox | None
    """The old spot's box in this photo, as fractions of its width and height: where it stood
    in its own photo, the camera assumed fixed. None when the two photos differ in size."""


class MoveTrailsOut(_Model):
    photo: PhotoRef
    method: str
    trails: list[MoveTrail]
    """One per move whose new spot was first seen in this photo."""


@router.get("/sessions/{session_id}/moves", tags=["history"])
def session_moves(session_id: SessionId, history: History) -> SessionMovesOut:
    """Every move recorded for one session, oldest first, or `not_recorded`."""
    found = _moves(history.reader, session_id)
    min_distance = found.settings.get("min_move_distance")
    boxes = _PhotoBoxes(history.reader)
    return SessionMovesOut(
        session_id=session_id,
        status=found.status,
        tracker_run_id=found.tracker_run_id,
        min_move_distance=float(min_distance) if isinstance(min_distance, float | int) else None,
        camera=_camera(found) if found.status == "recorded" else None,
        moves=[_move_out(move, boxes) for move in found.moves],
    )


def _camera(found: SessionMoves) -> Literal["fixed", "lined_up"]:
    """A run records `camera: fixed` since 2026-12-12; earlier ones recorded their keypoint
    alignment settings instead. A run with neither is not one this service knows."""
    if found.settings.get("camera") == "fixed":
        return "fixed"
    if "keypoint_detector" in found.settings:
        return "lined_up"
    raise _inconsistent(
        HistoryReaderError(f"moves run {found.tracker_run_id} records no camera assumption")
    )


PhotoId = Annotated[str, Query(min_length=1, max_length=300, description="A frame ID.")]


@router.get("/move-trails", tags=["history"])
def move_trails(history: History, photo_id: PhotoId) -> MoveTrailsOut:
    """Where each object that moved into this photo came from, drawn in this photo."""
    reader = history.reader
    photo = reader.photo(photo_id)
    if photo is None:
        raise ServiceError("not-found", 404, "Photo not found", "No such photo here.")
    arrived = [m for m in _moves(reader, photo.session_id).moves if m.after.photo == photo]
    boxes = _PhotoBoxes(reader)
    here = boxes.of(photo)
    trails = []
    for move in arrived:
        earlier = boxes.of(move.before.photo)
        from_box = (
            _fraction(earlier.px[move.before.box_index], here.size_px)
            if earlier.size_px == here.size_px
            else None
        )
        trails.append(MoveTrail(move=_move_out(move, boxes), from_box=from_box))
    return MoveTrailsOut(photo=photo_ref(photo), method=TRAIL_METHOD, trails=trails)


def _moves(reader: HistoryReader, session_id: str) -> SessionMoves:
    try:
        return reader.class_moves(session_id)
    except KeyError as error:
        raise ServiceError(
            "not-found", 404, "Session not found", f"No counted session {session_id} here."
        ) from error
    except HistoryReaderError as error:
        raise _inconsistent(error) from error


def _inconsistent(error: Exception) -> ServiceError:
    return ServiceError("history-inconsistent", 500, "The history is inconsistent", f"{error}.")


@dataclass(frozen=True)
class _Boxes:
    """One photo's counted boxes: in the detector's order (as the reader numbers them), and
    as `/snapshot` lists them."""

    size_px: tuple[int, int]
    px: tuple[BoundingBox, ...]
    snapshot_index: tuple[int, ...]
    """For each box in detector order, its index in `placed`."""
    placed: tuple[PlacedObject, ...]


class _PhotoBoxes:
    """Each photo's boxes, read at most once per request."""

    def __init__(self, reader: HistoryReader) -> None:
        self._reader = reader
        self._read: dict[str, _Boxes] = {}

    def of(self, photo: Photo) -> _Boxes:
        found = self._read.get(photo.frame_id)
        if found is None:
            detections = self._reader.photo_detections_of(photo.frame_id)
            if detections is None:
                raise _inconsistent(HistoryReaderError(f"photo {photo.frame_id} is unknown"))
            boxes = list(detections.boxes)
            size = (detections.image_width_px, detections.image_height_px)
            found = _Boxes(
                size,
                tuple(
                    BoundingBox(
                        x_min=b.x_min_px, y_min=b.y_min_px, x_max=b.x_max_px, y_max=b.y_max_px
                    )
                    for b in boxes
                ),
                tuple(placement_order(boxes, *size)),
                place_objects(boxes, *size),
            )
            self._read[photo.frame_id] = found
        return found


def _move_out(move: ClassMove, boxes: _PhotoBoxes) -> MoveOut:
    def end(moved: MovedBox) -> MoveEnd:
        found = boxes.of(moved.photo)
        if moved.box_index >= len(found.px):
            raise _inconsistent(
                HistoryReaderError(f"photo {moved.photo.frame_id} has no box {moved.box_index}")
            )
        index = found.snapshot_index[moved.box_index]
        box = found.placed[index]
        return MoveEnd(
            photo=photo_ref(moved.photo),
            photo_index=moved.photo_index,
            box=index,
            label=box.label,
            position=FractionBox(left=box.left, top=box.top, right=box.right, bottom=box.bottom),
        )

    return MoveOut(
        class_name=move.class_name,
        before=end(move.before),
        after=end(move.after),
        distance_long_sides=round(move.distance_long_sides, DISTANCE_DECIMALS),
    )


def _fraction(box: BoundingBox, size_px: tuple[int, int]) -> FractionBox:
    width, height = size_px
    return FractionBox(
        left=round(box.x_min / width, DISTANCE_DECIMALS),
        top=round(box.y_min / height, DISTANCE_DECIMALS),
        right=round(box.x_max / width, DISTANCE_DECIMALS),
        bottom=round(box.y_max / height, DISTANCE_DECIMALS),
    )
