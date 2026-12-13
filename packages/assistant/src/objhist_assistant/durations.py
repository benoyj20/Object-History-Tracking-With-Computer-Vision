"""How long things were gone from the counter, and how long they stayed on it, from the
class-count changes (ADR 0007).

Photos are snapshots, so a change is only known to lie between two photos, and so are both ends
of a span. For a span that starts with change S (after photo `S.happened_after`, by photo
`S.happened_by`) and ends with change E:

- the shortest it can have lasted runs from the first photo showing the new state
  (`S.happened_by`) to the last photo still showing it (`E.happened_after`);
- the longest runs from the last photo before it (`S.happened_after`) to the first photo after
  it (`E.happened_by`).

A thing gone is a span from a removal to the next addition of its class in the session; a thing
on the counter is a span from an addition (or the session's first photo) to the next removal.
Items already in the first photo started at an unknown time, and spans not ended by the last
photo end at an unknown time: their longest is unknown (None), and their shortest counts to the
first or last photo. Items of one class cannot be told apart, so when a session ever holds more
than one of a class, its changes are paired in order (first gone, first back), which
`paired_in_order` marks: the spans are then of "a cup", not of any particular cup.
"""

import math
from collections import defaultdict, deque
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Literal

from objhist_assistant.history_reader import CountChange, Photo, SessionSummary

SpanKind = Literal["gone", "on_counter"]


@dataclass(frozen=True)
class Span:
    session_id: str
    class_name: str
    kind: SpanKind
    started: CountChange
    """The change that began it: a removal for `gone`; an addition, or the items already in the
    first photo (`present_at_first_photo`), for `on_counter`."""
    ended: CountChange | None
    """The change that ended it; None when it still held at the session's last photo."""
    last_photo: Photo
    """The session's last photo, where an unended span was last seen to hold."""
    shortest: timedelta
    longest: timedelta | None
    """None when a start or end is unknown: already there at the first photo, or unended."""
    paired_in_order: bool


@dataclass(frozen=True)
class RankedSpan:
    span: Span
    could_be_longest: bool
    """No other span of its kind is surely longer: its longest is unknown or at least every
    other span's shortest."""
    could_be_shortest: bool
    """No other span of its kind is surely shorter."""


def class_spans(
    changes: Sequence[CountChange], sessions: Sequence[SessionSummary]
) -> tuple[Span, ...]:
    """Every gone and on-the-counter span of each class in each session, ordered by the time
    it began. `changes` are the class-count changes, oldest first."""
    last_photos = {s.session_id: s.last_photo for s in sessions}
    by_class: dict[tuple[str, str], list[CountChange]] = defaultdict(list)
    for change in changes:
        if change.session_id in last_photos:
            by_class[(change.session_id, change.class_name)].append(change)
    spans: list[Span] = []
    for (session_id, class_name), class_changes in by_class.items():
        spans.extend(
            _spans_of_class(session_id, class_name, class_changes, last_photos[session_id])
        )
    spans.sort(
        key=lambda s: (s.started.happened_by.captured_at, s.session_id, s.class_name, s.kind)
    )
    return tuple(spans)


def rank(spans: Sequence[Span]) -> tuple[RankedSpan, ...]:
    """Mark, within each kind, the spans that could be the longest and the shortest."""
    ranked = []
    for span in spans:
        same_kind = [s for s in spans if s.kind == span.kind]
        surely_at_least = max(s.shortest for s in same_kind)
        known_longest = [s.longest for s in same_kind if s.longest is not None]
        surely_at_most = min(known_longest, default=None)
        ranked.append(
            RankedSpan(
                span,
                could_be_longest=span.longest is None or span.longest >= surely_at_least,
                could_be_shortest=surely_at_most is None or span.shortest <= surely_at_most,
            )
        )
    return tuple(ranked)


def duration_text(duration: timedelta, *, round_up: bool) -> str:
    """A duration in words: tenths of a second below a minute, else whole seconds (or minutes
    from an hour on), rounded down for a shortest and up for a longest so the range only
    widens."""
    seconds = duration.total_seconds()
    if seconds < 60:
        tenths = math.ceil(seconds * 10) if round_up else math.floor(seconds * 10)
        value = tenths / 10
        shown = f"{value:g}"
        return f"{shown} second" if value == 1 else f"{shown} seconds"
    if seconds < 3600:
        whole = math.ceil(seconds) if round_up else math.floor(seconds)
        minutes, rest = divmod(whole, 60)
        return _join(_unit(minutes, "minute"), _unit(rest, "second"))
    whole_minutes = math.ceil(seconds / 60) if round_up else math.floor(seconds / 60)
    hours, minutes = divmod(whole_minutes, 60)
    return _join(_unit(hours, "hour"), _unit(minutes, "minute"))


def _spans_of_class(
    session_id: str, class_name: str, changes: list[CountChange], last_photo: Photo
) -> list[Span]:
    paired = any(max(c.count_before, c.count_after) > 1 for c in changes)
    on_counter: deque[CountChange] = deque()
    gone: deque[CountChange] = deque()
    spans: list[Span] = []

    def close(kind: SpanKind, started: CountChange, ended: CountChange | None) -> None:
        spans.append(_span(session_id, class_name, kind, started, ended, last_photo, paired))

    for change in changes:
        items = abs(change.count_after - change.count_before)
        if change.change == "present_at_first_photo":
            on_counter.extend([change] * change.count_after)
        elif change.change == "added":
            for _ in range(items):
                if gone:
                    close("gone", gone.popleft(), change)
                on_counter.append(change)
        else:
            for _ in range(items):
                if on_counter:
                    close("on_counter", on_counter.popleft(), change)
                gone.append(change)
    for started in on_counter:
        close("on_counter", started, None)
    for started in gone:
        close("gone", started, None)
    return spans


def _span(
    session_id: str,
    class_name: str,
    kind: SpanKind,
    started: CountChange,
    ended: CountChange | None,
    last_photo: Photo,
    paired: bool,
) -> Span:
    surely_from = started.happened_by.captured_at
    surely_until = last_photo.captured_at if ended is None else _after(ended).captured_at
    possibly_from = None if started.happened_after is None else started.happened_after.captured_at
    possibly_until = None if ended is None else ended.happened_by.captured_at
    shortest = max(surely_until - surely_from, timedelta(0))
    longest = (
        None if possibly_from is None or possibly_until is None else possibly_until - possibly_from
    )
    return Span(session_id, class_name, kind, started, ended, last_photo, shortest, longest, paired)


def _after(change: CountChange) -> Photo:
    # Only the session's first-photo items lack a photo before them, and they never end a span.
    if change.happened_after is None:
        raise ValueError(f"a {change.change} change has no photo before it")
    return change.happened_after


def _unit(value: int, name: str) -> str:
    return "" if value == 0 else f"{value} {name}" if value == 1 else f"{value} {name}s"


def _join(*parts: str) -> str:
    return " ".join(part for part in parts if part) or "0 seconds"
