"""Moves: where a class's boxes went within one session (ADR 0012, `class_move_events`).

`GET /sessions/{session_id}/moves` lists the moves the history recorded for a session. Like the
count events, a move belongs to a class, not to an identified object: some box of the class
left one spot and a box of the class is at another. Each end names its photo and its box (an
index into that photo's `/snapshot` objects), so the page can show both.

`GET /move-trails?photo_id=...` carries the old spot of every move that arrived in one photo
into that photo, so the page can draw where the object came from. The camera may have moved
between the two photos, so the photos are lined up the way the moves were found
(`objhist_tracking.keypoint_alignment`: a homography fitted to the counter's own texture
outside the boxes): straight from the photo before to this one, or else through each photo
in between. When they cannot be lined up the old spot is not drawn: `from_box` is None and
`lined_up` says why. Nothing is guessed. Keypoints are taken outside the boxes at the counting
run's confidence threshold, where the moves run ignored every box; RANSAC absorbs the
difference, and an unaligned pair is refused all the same.

These models are a contract with the web app's zod schema (apps/web/lib/moves.ts).
"""

import functools
import math
from dataclasses import dataclass
from pathlib import Path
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
from objhist_tracking.appearance import load_upright_photo
from objhist_tracking.keypoint_alignment import (
    Homography,
    KeypointSettings,
    PhotoKeypoints,
    estimate_homography,
    photo_keypoints,
)

from .errors import PROBLEM_RESPONSES, ServiceError
from .photos import photo_path
from .routes import History, SessionId, State
from .schemas import FractionBox, PhotoRef, photo_ref

DISTANCE_DECIMALS = 3
KEYPOINT_CACHE_PHOTOS = 24
"""Photos whose keypoints are kept between requests (about 2 MB each): enough for stepping
back and forth through a session without finding them again."""
MAX_CHAIN_PHOTO_STEPS = KEYPOINT_CACHE_PHOTOS - 1
"""The longest chain of photo pairs lined up one by one when the two ends do not line up
directly. Longer gaps (an object missed for many photos) are refused rather than recomputed
on every visit: their keypoints would not fit in the cache."""
TRAIL_METHOD = "keypoint homography (objhist_tracking.keypoint_alignment), chained if needed"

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
    """How far the point the object stands on (its box's bottom centre) shifted, after lining
    the photos up, in units of the photo's long side."""


class SessionMovesOut(_Model):
    session_id: str
    status: Literal["recorded", "not_recorded"]
    """`not_recorded`: no moves run in the history matches this session's counting run, so
    nothing is known about moves. It does not mean nothing moved."""
    tracker_run_id: int | None
    min_move_distance: float | None
    """The shortest shift recorded as a move, in long-side units; shorter ones are not moves."""
    moves: list[MoveOut]
    """Oldest first."""


class MoveTrail(_Model):
    move: MoveOut
    lined_up: Literal["lined_up", "not_lined_up", "photo_unavailable"]
    """`not_lined_up`: the camera's movement between the two photos could not be found.
    `photo_unavailable`: a photo file needed to line them up is not on this machine."""
    from_box: FractionBox | None
    """The old spot's box carried into this photo, as fractions of its width and height. Not
    clipped: a value outside 0-1 means the old spot lies outside this photo's view."""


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
        moves=[_move_out(move, boxes) for move in found.moves],
    )


PhotoId = Annotated[str, Query(min_length=1, max_length=300, description="A frame ID.")]


@router.get("/move-trails", tags=["history"])
def move_trails(history: History, state: State, photo_id: PhotoId) -> MoveTrailsOut:
    """Where each object that moved into this photo came from, drawn in this photo."""
    reader = history.reader
    photo = reader.photo(photo_id)
    if photo is None:
        raise ServiceError("not-found", 404, "Photo not found", "No such photo here.")
    arrived = [m for m in _moves(reader, photo.session_id).moves if m.after.photo == photo]
    boxes = _PhotoBoxes(reader)
    root = state.settings.photo_root(photo.session_id)
    trails = []
    for move in arrived:
        lined_up, transform = _camera_move(reader, root, boxes, move.before.photo, photo)
        from_box = None
        if transform is not None:
            from_box = _carried(
                boxes.of(move.before.photo).px[move.before.box_index],
                boxes.of(move.before.photo).size_px,
                transform,
                boxes.of(photo).size_px,
            )
            if from_box is None:
                lined_up = "not_lined_up"
        trails.append(MoveTrail(move=_move_out(move, boxes), lined_up=lined_up, from_box=from_box))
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


# Lining photos up -------------------------------------------------------------------------

TrailStatus = Literal["lined_up", "not_lined_up", "photo_unavailable"]


class _PhotoUnavailable(Exception):
    pass


def _camera_move(
    reader: HistoryReader, root: Path, boxes: _PhotoBoxes, before: Photo, after: Photo
) -> tuple[TrailStatus, Homography | None]:
    """The homography carrying `before`'s counter onto `after`'s: directly, or else through
    every photo between them. None when any step cannot be lined up."""
    session = reader.photos(after.session_id)
    first, last = session.index(before), session.index(after)
    try:
        direct = _pair(_source(reader, root, boxes, before), _source(reader, root, boxes, after))
        if direct is not None:
            return "lined_up", direct
        if last - first < 2 or last - first > MAX_CHAIN_PHOTO_STEPS:
            return "not_lined_up", None
        total: Homography | None = None
        for earlier, later in zip(session[first:last], session[first + 1 : last + 1], strict=True):
            step = _pair(_source(reader, root, boxes, earlier), _source(reader, root, boxes, later))
            if step is None:
                return "not_lined_up", None
            total = step if total is None else step.after(total)
        return "lined_up", total
    except _PhotoUnavailable:
        return "photo_unavailable", None


@dataclass(frozen=True)
class _Source:
    """What a photo's keypoints depend on; changes when the file or its boxes change."""

    path: str
    modified_ns: int
    size_px: tuple[int, int]
    boxes: tuple[tuple[float, float, float, float], ...]


def _source(reader: HistoryReader, root: Path, boxes: _PhotoBoxes, photo: Photo) -> _Source:
    path = photo_path(reader, root, photo.frame_id)
    if path is None:
        raise _PhotoUnavailable(photo.frame_id)
    try:
        modified_ns = path.stat().st_mtime_ns
    except OSError as error:
        raise _PhotoUnavailable(photo.frame_id) from error
    found = boxes.of(photo)
    return _Source(
        str(path),
        modified_ns,
        found.size_px,
        tuple((b.x_min, b.y_min, b.x_max, b.y_max) for b in found.px),
    )


TRAIL_KEYPOINTS = KeypointSettings()
"""The defaults the moves run records (`keypoint_*` in its settings)."""


@functools.lru_cache(maxsize=KEYPOINT_CACHE_PHOTOS)
def _keypoints(source: _Source) -> PhotoKeypoints:
    try:
        photo = load_upright_photo(Path(source.path))
    except OSError as error:
        raise _PhotoUnavailable(source.path) from error
    if photo.size != source.size_px:
        raise _inconsistent(
            HistoryReaderError(
                f"a photo is {photo.width}x{photo.height} px, but its boxes were found on "
                f"{source.size_px[0]}x{source.size_px[1]} px"
            )
        )
    boxes = [BoundingBox(x_min=a, y_min=b, x_max=c, y_max=d) for a, b, c, d in source.boxes]
    return photo_keypoints(photo, boxes, TRAIL_KEYPOINTS)


@functools.lru_cache(maxsize=1024)
def _pair(earlier: _Source, later: _Source) -> Homography | None:
    alignment = estimate_homography(_keypoints(earlier), _keypoints(later), TRAIL_KEYPOINTS)
    return None if alignment is None else alignment.transform


def _carried(
    box: BoundingBox,
    before_size_px: tuple[int, int],
    transform: Homography,
    after_size_px: tuple[int, int],
) -> FractionBox | None:
    """The box's corners carried into the later photo, as the box around them in fractions of
    that photo; None when the transform sends a corner off to infinity."""
    before_long = max(before_size_px)
    after_long = max(after_size_px)
    corners = [
        transform.apply((x / before_long, y / before_long))
        for x in (box.x_min, box.x_max)
        for y in (box.y_min, box.y_max)
    ]
    if not all(math.isfinite(v) for corner in corners for v in corner):
        return None
    xs = [x * after_long / after_size_px[0] for x, _ in corners]
    ys = [y * after_long / after_size_px[1] for _, y in corners]
    return FractionBox(
        left=round(min(xs), DISTANCE_DECIMALS),
        top=round(min(ys), DISTANCE_DECIMALS),
        right=round(max(xs), DISTANCE_DECIMALS),
        bottom=round(max(ys), DISTANCE_DECIMALS),
    )
