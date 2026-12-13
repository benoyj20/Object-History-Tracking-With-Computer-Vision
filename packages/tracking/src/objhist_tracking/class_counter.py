"""History by counting each class, without telling objects of one class apart.

Appearance matching cannot reliably recognize the same piece of cutlery from photo to photo
(on the first-kitchen sessions DINOv2 rated a knife below the 0.5 similarity threshold against
itself in 55% of consecutive photos), so a wrong identity would turn into false added and
removed events. This tracker never assigns identities. It counts each class's detections in
every processed photo and records an event only when a class's count changes and the new count
is confirmed:

- The first photo sets the starting count. Each class present there gets an `added` event with
  no earlier photo (`frame_before_id` None), because its placement time is unknown.
- A different count is confirmed once the same new count holds in `change_confirmation_frames`
  processed photos in a row. A count that differs in fewer photos (a missed or doubled
  detection, a hand in the way) changes nothing, and a change still unconfirmed at the
  session's end gets no event.
- A confirmed change gives one event, `added` if the count rose and `removed` if it fell,
  with both counts. Its interval runs from the last photo that still showed the old count to
  the first photo of the confirming run. Counts that wander before settling (2, 3, 4, 4) give
  one event over the whole span (2 to 4), not invented steps in between.

Moves (`class-count-v2`, with `MoveSettings`; `class-count-v1` records none). Each class keeps
where its boxes stood in the last photo whose count was accepted, carried from photo to photo
by the camera moves the caller measured from the photos (`class_moves.camera_moves`). A box
that ends up at least `min_move_distance` from where it was is a move, placed between the last
photo with a box at the old spot and the first photo with one at the new spot:

- When a photo shows the class's confirmed count, its boxes are compared with the accepted
  positions straight away. A move needs no confirmation: the count did not change, so there
  is no missed detection to wait out. A detector that misses one box and puts a false one
  elsewhere in the same photo therefore gives a move (and, when it recovers, a move back).
- When the count changes, moves wait for the counting rule: once the new count is confirmed,
  the accepted positions are compared with the first photo of the confirming run. Boxes beyond
  the smaller of the two counts are the added or removed items, not moves.
- A photo whose count differs and is never confirmed is skipped: the comparison is made with
  the next photo showing the confirmed count, so the interval spans the skipped photos.
- When two consecutive photos cannot be lined up, every class's accepted positions are dropped
  and the next accepted photo starts afresh: moves across that gap are unknown, not absent.

What counting cannot see, by design: one item swapped for another of the same class, and an
item added while another of its class is removed in the same interval, since the count does not
change (with moves on, that case is recorded as a move when the two spots are far enough
apart). A photo whose framing leaves an object out is indistinguishable from a removal, which
the confirmation rule only partly guards against.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from objhist_tracking.class_moves import (
    BoxShift,
    MoveSettings,
    PlacedBox,
    moved_boxes,
    placed_boxes,
)
from objhist_tracking.keypoint_alignment import Homography
from objhist_tracking.tracker import (
    REMOVAL_MISSING_FRAMES,
    TrackerFrame,
    TrackerInputError,
    check_frame_sequence,
)

CLASS_COUNT_TRACKER_VERSION = "class-count-v1"
"""Counting only. Changes whenever the counting or confirmation rule changes."""

CLASS_COUNT_MOVES_TRACKER_VERSION = "class-count-v2"
"""Counting as in v1, plus moves. Changes whenever the counting or move rule changes."""

CHANGE_CONFIRMATION_FRAMES = REMOVAL_MISSING_FRAMES
"""Processed photos in a row a new count must hold before it is recorded. The same value as the
object tracker's removal rule (2), so both treat one odd photo as noise. Provisional: chosen
while looking at the first-kitchen sessions, not on a held-out split."""

CountEventType = Literal["added", "removed"]


@dataclass(frozen=True)
class CountSettings:
    min_confidence: float
    """Detections below this are not counted; at least the detector's own threshold."""
    change_confirmation_frames: int = CHANGE_CONFIRMATION_FRAMES
    moves: MoveSettings | None = None
    """None records counts only (`class-count-v1`)."""

    def __post_init__(self) -> None:
        if not (math.isfinite(self.min_confidence) and 0 <= self.min_confidence <= 1):
            raise TrackerInputError(f"min_confidence {self.min_confidence} is not in 0..1")
        if self.change_confirmation_frames < 1:
            raise TrackerInputError(
                f"change_confirmation_frames {self.change_confirmation_frames} must be at least 1"
            )

    @property
    def tracker_version(self) -> str:
        if self.moves is None:
            return CLASS_COUNT_TRACKER_VERSION
        return CLASS_COUNT_MOVES_TRACKER_VERSION

    def as_record(self) -> dict[str, str | float | int]:
        """Everything that decided the result, for `tracker_runs.settings_json`."""
        record: dict[str, str | float | int] = {
            "tracker_version": self.tracker_version,
            "min_confidence": self.min_confidence,
            "change_confirmation_frames": self.change_confirmation_frames,
        }
        if self.moves is not None:
            record.update(self.moves.as_record())
        return record


@dataclass(frozen=True)
class CountEvent:
    class_name: str
    event_type: CountEventType
    count_before: int
    count_after: int
    frame_before_id: str | None
    """The last photo that showed `count_before`; None only for the session's starting count."""
    frame_after_id: str
    """The first photo of the run that confirmed `count_after`."""


@dataclass(frozen=True)
class MoveEvent:
    """Some box of the class left one spot, and a box of the class is at another."""

    class_name: str
    frame_before_id: str
    """The last photo with a box at the old spot."""
    frame_after_id: str
    """The first photo with a box at the new spot."""
    detection_before_id: int
    detection_after_id: int
    distance: float
    """Between the two standing points (box bottom centres) after lining the photos up, in
    long-side units."""


@dataclass(frozen=True)
class CountResult:
    events: tuple[CountEvent, ...]
    final_counts: dict[str, int]
    """Each class's confirmed count after the last photo; classes never seen are left out."""
    moves: tuple[MoveEvent, ...] = ()
    """Empty without `MoveSettings`."""
    unaligned_gaps: tuple[tuple[str, str], ...] = ()
    """Consecutive photo pairs (earlier frame ID, later frame ID) that could not be lined up,
    so moves across them are unknown. Always empty without `MoveSettings`."""


@dataclass
class _PendingCount:
    """A count that differs from the confirmed one and has not yet held long enough."""

    count: int
    first_frame_id: str
    boxes: tuple[PlacedBox, ...] | None
    """The class's boxes in `first_frame_id`, carried along; None once the camera was lost."""
    frames: int = 1


@dataclass
class _ClassCount:
    confirmed: int
    last_confirmed_frame_id: str
    """The latest photo whose count equalled `confirmed`."""
    accepted: tuple[PlacedBox, ...] | None
    """The class's boxes in that photo, carried into the latest photo's coordinates; None when
    the camera could not be followed since."""
    pending: _PendingCount | None = None


def count_classes(
    frames: Sequence[TrackerFrame],
    settings: CountSettings,
    camera_moves: Sequence[Homography | None] = (),
) -> CountResult:
    """Count each class through one session's processed photos, given in capture order.

    With `MoveSettings`, `camera_moves` holds the camera move from each photo to the next (one
    fewer than the photos), None where the two could not be lined up."""
    check_frame_sequence(frames)
    if settings.moves is not None and len(camera_moves) != max(0, len(frames) - 1):
        raise TrackerInputError(
            f"{len(frames)} photos need {max(0, len(frames) - 1)} camera moves, "
            f"got {len(camera_moves)}"
        )
    states: dict[str, _ClassCount] = {}
    events: list[CountEvent] = []
    moves: list[MoveEvent] = []
    unaligned_gaps: list[tuple[str, str]] = []
    previous_frame_id: str | None = None
    for index, frame in enumerate(frames):
        boxes = placed_boxes(frame, settings.min_confidence)
        if settings.moves is not None and previous_frame_id is not None:
            transform = camera_moves[index - 1]
            if transform is None:
                unaligned_gaps.append((previous_frame_id, frame.frame_id))
            for state in states.values():
                _carry(state, transform)
        for class_name in sorted(boxes.keys() | states.keys()):
            here = boxes.get(class_name, ())
            state = states.get(class_name)
            if state is None:
                if previous_frame_id is None:
                    states[class_name] = _ClassCount(len(here), frame.frame_id, here)
                    events.append(
                        CountEvent(class_name, "added", 0, len(here), None, frame.frame_id)
                    )
                    continue
                # A class first seen after the start had a count of 0 in every earlier photo,
                # and no boxes, so there is nothing whose position could be lost.
                state = states[class_name] = _ClassCount(0, previous_frame_id, ())
            event, shifts = _observe(state, class_name, here, frame.frame_id, settings)
            if event is not None:
                events.append(event)
            moves.extend(_move_event(class_name, shift) for shift in shifts)
        previous_frame_id = frame.frame_id
    return CountResult(
        tuple(events),
        {name: state.confirmed for name, state in sorted(states.items()) if state.confirmed},
        tuple(moves),
        tuple(unaligned_gaps),
    )


def _carry(state: _ClassCount, transform: Homography | None) -> None:
    """Bring a class's remembered positions into the new photo's coordinates, or forget them
    when the camera move between the photos is unknown."""
    if transform is None:
        state.accepted = None
        if state.pending is not None:
            state.pending.boxes = None
        return
    if state.accepted is not None:
        state.accepted = tuple(box.carried(transform) for box in state.accepted)
    if state.pending is not None and state.pending.boxes is not None:
        state.pending.boxes = tuple(box.carried(transform) for box in state.pending.boxes)


def _observe(
    state: _ClassCount,
    class_name: str,
    here: tuple[PlacedBox, ...],
    frame_id: str,
    settings: CountSettings,
) -> tuple[CountEvent | None, tuple[BoxShift, ...]]:
    """Update one class with this photo's boxes; return the count event a confirmed change
    gives and the boxes that moved."""
    observed = len(here)
    if observed == state.confirmed:
        shifts = _shifts(state.accepted, here, settings)
        state.last_confirmed_frame_id = frame_id
        state.accepted = here
        state.pending = None
        return None, shifts
    pending = state.pending
    if pending is None or pending.count != observed:
        pending = state.pending = _PendingCount(observed, frame_id, here)
    else:
        pending.frames += 1
    if pending.frames < settings.change_confirmation_frames:
        return None, ()
    event = CountEvent(
        class_name,
        "added" if observed > state.confirmed else "removed",
        state.confirmed,
        observed,
        state.last_confirmed_frame_id,
        pending.first_frame_id,
    )
    shifts = _shifts(state.accepted, pending.boxes, settings)
    state.confirmed = observed
    state.last_confirmed_frame_id = frame_id
    state.accepted = here
    state.pending = None
    return event, shifts


def _shifts(
    before: tuple[PlacedBox, ...] | None,
    after: tuple[PlacedBox, ...] | None,
    settings: CountSettings,
) -> tuple[BoxShift, ...]:
    if settings.moves is None or before is None or after is None:
        return ()
    return moved_boxes(before, after, settings.moves)


def _move_event(class_name: str, shift: BoxShift) -> MoveEvent:
    return MoveEvent(
        class_name,
        shift.before.frame_id,
        shift.after.frame_id,
        shift.before.detection_id,
        shift.after.detection_id,
        shift.distance,
    )
