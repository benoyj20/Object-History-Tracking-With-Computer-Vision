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

What counting cannot see, by design: one item swapped for another of the same class, and an
item added while another of its class is removed in the same interval, since the count does not
change. Moves are not recorded. A photo whose framing leaves an object out is indistinguishable
from a removal, which the confirmation rule only partly guards against.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from objhist_tracking.tracker import (
    REMOVAL_MISSING_FRAMES,
    TrackerFrame,
    TrackerInputError,
    check_frame_sequence,
)

CLASS_COUNT_TRACKER_VERSION = "class-count-v1"
"""Changes whenever the counting or confirmation rule changes."""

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

    def __post_init__(self) -> None:
        if not (math.isfinite(self.min_confidence) and 0 <= self.min_confidence <= 1):
            raise TrackerInputError(f"min_confidence {self.min_confidence} is not in 0..1")
        if self.change_confirmation_frames < 1:
            raise TrackerInputError(
                f"change_confirmation_frames {self.change_confirmation_frames} must be at least 1"
            )

    @property
    def tracker_version(self) -> str:
        return CLASS_COUNT_TRACKER_VERSION

    def as_record(self) -> dict[str, str | float | int]:
        """Everything that decided the result, for `tracker_runs.settings_json`."""
        return {
            "tracker_version": self.tracker_version,
            "min_confidence": self.min_confidence,
            "change_confirmation_frames": self.change_confirmation_frames,
        }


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
class CountResult:
    events: tuple[CountEvent, ...]
    final_counts: dict[str, int]
    """Each class's confirmed count after the last photo; classes never seen are left out."""


@dataclass
class _PendingCount:
    """A count that differs from the confirmed one and has not yet held long enough."""

    count: int
    first_frame_id: str
    frames: int = 1


@dataclass
class _ClassCount:
    confirmed: int
    last_confirmed_frame_id: str
    """The latest photo whose count equalled `confirmed`."""
    pending: _PendingCount | None = None


def count_classes(frames: Sequence[TrackerFrame], settings: CountSettings) -> CountResult:
    """Count each class through one session's processed photos, given in capture order."""
    check_frame_sequence(frames)
    states: dict[str, _ClassCount] = {}
    events: list[CountEvent] = []
    previous_frame_id: str | None = None
    for frame in frames:
        counts = _class_counts(frame, settings.min_confidence)
        for class_name in sorted(counts.keys() | states.keys()):
            observed = counts.get(class_name, 0)
            state = states.get(class_name)
            if state is None:
                if previous_frame_id is None:
                    states[class_name] = _ClassCount(observed, frame.frame_id)
                    events.append(
                        CountEvent(class_name, "added", 0, observed, None, frame.frame_id)
                    )
                    continue
                # A class first seen after the start had a count of 0 in every earlier photo.
                state = states[class_name] = _ClassCount(0, previous_frame_id)
            event = _observe(state, class_name, observed, frame.frame_id, settings)
            if event is not None:
                events.append(event)
        previous_frame_id = frame.frame_id
    return CountResult(
        tuple(events),
        {name: state.confirmed for name, state in sorted(states.items()) if state.confirmed},
    )


def _class_counts(frame: TrackerFrame, min_confidence: float) -> dict[str, int]:
    counts: dict[str, int] = {}
    for detection in frame.detections:
        if detection.confidence >= min_confidence:
            counts[detection.class_name] = counts.get(detection.class_name, 0) + 1
    return counts


def _observe(
    state: _ClassCount, class_name: str, observed: int, frame_id: str, settings: CountSettings
) -> CountEvent | None:
    """Update one class with this photo's count; return the event a confirmed change gives."""
    if observed == state.confirmed:
        state.last_confirmed_frame_id = frame_id
        state.pending = None
        return None
    pending = state.pending
    if pending is None or pending.count != observed:
        pending = state.pending = _PendingCount(observed, frame_id)
    else:
        pending.frames += 1
    if pending.frames < settings.change_confirmation_frames:
        return None
    event = CountEvent(
        class_name,
        "added" if observed > state.confirmed else "removed",
        state.confirmed,
        observed,
        state.last_confirmed_frame_id,
        pending.first_frame_id,
    )
    state.confirmed = observed
    state.last_confirmed_frame_id = frame_id
    state.pending = None
    return event
