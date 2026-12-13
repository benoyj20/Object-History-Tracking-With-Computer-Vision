"""Read-only answers about the counting history, for the assistant's tools.

The history is opened with SQLite's read-only mode, so nothing here can change it, and every
query is fixed and parameterized. A `HistoryReader` is bound to one resolved preset: it reads
that preset's tracker runs, their sessions' photos, and their class-count events once, when it
is created, and answers from that snapshot. Runs added to the history later are seen only by a
new reader.

Snapshots are sparse, so a change is never reported at one instant: each one lies between the
last photo that showed the old count and the first that showed the new one. Between sessions,
and after the last photo, nothing was observed; answers say "as of" the photo they rest on.
Times are given in each photo's own UTC offset. A photo's detector boxes are read on request,
at the confidence threshold of the counting run that covers its session.

Moves are read only for a `class-count-v2` preset (ADR 0012), with the photo pairs its runs
could not line up: between those, whether anything moved is unknown. With a `class-count-v1`
preset the history records no moves at all, which `moves()` reports rather than an empty list.
"""

import copy
import dataclasses
import sqlite3
import threading
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

from objhist_assistant.presets import ResolvedPreset
from objhist_assistant.spatial import Box, place_objects

REQUIRED_SCHEMA_VERSION = 4
"""Migration `0004_class_count_events` added the counting tracker's events. Moves need
`0005_class_move_events`, which any history holding `class-count-v2` runs has."""

MOVES_TRACKER_VERSION = "class-count-v2"
"""The counting tracker version that records moves."""


class HistoryReaderError(RuntimeError):
    """The history cannot be read as the assistant needs."""


@dataclass(frozen=True)
class Photo:
    frame_id: str
    session_id: str
    captured_at: datetime
    """Timezone-aware, in the photo's own UTC offset."""


@dataclass(frozen=True)
class CountChange:
    session_id: str
    class_name: str
    change: Literal["added", "removed", "present_at_first_photo"]
    count_before: int
    count_after: int
    happened_after: Photo | None
    """The last photo with `count_before`; None when the items were already in the session's
    first photo, so their placement time is unknown."""
    happened_by: Photo
    """The first photo with `count_after`."""


@dataclass(frozen=True)
class SessionSummary:
    session_id: str
    photo_count: int
    first_photo: Photo
    last_photo: Photo


CountsStatus = Literal["within_session", "after_session_end", "before_first_photo"]


@dataclass(frozen=True)
class CountsAt:
    status: CountsStatus
    """`within_session`: the time falls inside a session's photos. `after_session_end`: it falls
    after a session's last photo, before any later one, so the counts are as of that photo and
    nothing since was observed. `before_first_photo`: before any photo; nothing is known."""
    as_of: Photo | None
    """The last photo at or before the time; None for `before_first_photo`."""
    counts: dict[str, int]
    """Confirmed count per class as of `as_of`; classes with none are left out."""
    changes_in_progress: tuple[CountChange, ...]
    """Changes whose interval contains the time, so the count at that moment is uncertain."""
    next_photo: Photo | None
    """The first photo after the time, if any."""


@dataclass(frozen=True)
class PhotoDetections:
    status: CountsStatus
    """As for `CountsAt`."""
    photo: Photo | None
    """The last photo at or before the time; None for `before_first_photo`."""
    next_photo: Photo | None
    image_width_px: int
    image_height_px: int
    boxes: tuple[Box, ...]
    """The detector's boxes in `photo` at the counting run's confidence threshold, in the
    detector's order."""


@dataclass(frozen=True)
class DetectedCounts:
    photo: Photo
    counts: dict[str, int]
    """Boxes per class the detector found in `photo` at the counting run's confidence
    threshold: the per-photo counts the counting tracker read, before its confirmation rule.
    Classes with no box are left out."""


@dataclass(frozen=True)
class Move:
    """A box of the class left one spot and a box of the class stands at another; which item
    of the class moved is not known."""

    session_id: str
    class_name: str
    happened_after: Photo
    """The last photo with a box at the old spot."""
    happened_by: Photo
    """The first photo with a box at the new spot."""
    from_region: str
    """Where the old box was in `happened_after`, as thirds of that photo ("bottom left")."""
    to_region: str
    """Where the new box is in `happened_by`, as thirds of that photo."""
    distance: float
    """How far it moved once the photos were lined up, as a fraction of the photo's long side."""


@dataclass(frozen=True)
class UnalignedPair:
    """Two consecutive photos the camera could not be followed between: whether anything moved
    from one to the other is unknown."""

    session_id: str
    after: Photo
    until: Photo


@dataclass(frozen=True)
class MovePage:
    recorded: bool
    """False when the preset's tracker records no moves; then nothing is known about moves."""
    moves: tuple[Move, ...]
    truncated: bool
    """More moves matched than were returned."""
    moved_counts: dict[str, int]
    """Moves per class over every matching move, including those not returned."""
    unaligned: tuple[UnalignedPair, ...]
    """Pairs in the matching sessions and time range where moves are unknown."""


@dataclass(frozen=True)
class EventPage:
    events: tuple[CountChange, ...]
    truncated: bool
    """More events matched than were returned."""


def open_history_readonly(path: Path, *, check_same_thread: bool = True) -> sqlite3.Connection:
    """Open the history at `path` read-only and check it has the counting tracker's tables.

    A server that builds one reader and answers from worker threads passes
    `check_same_thread=False`; that is safe because the connection is read-only and the reader
    does not change after it is built."""
    if not path.is_file():
        raise HistoryReaderError(
            f"no history at {path}; create one with python -m objhist_tracking.import_detections"
        )
    connection = sqlite3.connect(
        f"{path.resolve().as_uri()}?mode=ro", uri=True, check_same_thread=check_same_thread
    )
    try:
        row = connection.execute("SELECT max(version) FROM schema_migrations").fetchone()
    except sqlite3.DatabaseError as error:
        connection.close()
        raise HistoryReaderError(f"{path} is not a usable history: {error}") from error
    version = row[0] if row else None
    if version is None or version < REQUIRED_SCHEMA_VERSION:
        connection.close()
        raise HistoryReaderError(
            f"{path} is at schema version {version}, but the assistant needs "
            f"{REQUIRED_SCHEMA_VERSION} (class-count events); run "
            "python -m objhist_tracking.count_session on it first"
        )
    return connection


class HistoryReader:
    """Answers about the sessions and runs that one resolved preset selects."""

    def __init__(self, connection: sqlite3.Connection, resolved: ResolvedPreset) -> None:
        self._connection = connection
        self._query_lock = threading.Lock()
        """One `sqlite3.Connection` must not run two statements at once, even read-only: the
        history service shares this reader across its worker threads, and overlapping queries
        fail with "bad parameter or other API misuse" or return wrong rows."""
        self.resolved = resolved
        self._run_by_session = {run.session_id: run for run in resolved.runs}
        self._photos = self._load_photos()
        """Every photo of the covered sessions the preset's detector processed, by time."""
        self._photos_by_id = {photo.frame_id: photo for photo in self._photos}
        self._changes = self._load_changes()
        """Every class-count event of the preset's runs, by the time it was confirmed."""
        self.records_moves = resolved.preset.tracker_version == MOVES_TRACKER_VERSION
        self._moves = self._load_moves() if self.records_moves else ()
        """Every move of the preset's runs, by the photo that showed the new spot."""
        self._unaligned = self._load_unaligned() if self.records_moves else ()

    def for_session(self, session_id: str) -> "HistoryReader":
        """A reader that sees only one covered session: its photos, its changes and its
        run, as if the history held nothing else. It shares this reader's connection and
        query lock, so it is cheap to make per conversation. Raises KeyError for a session
        the preset does not cover."""
        run = self._run_by_session.get(session_id)
        if run is None:
            raise KeyError(f"no counted session {session_id!r} in this history")
        scoped = copy.copy(self)
        scoped.resolved = dataclasses.replace(self.resolved, runs=(run,), sessions_without_run=())
        scoped._run_by_session = {session_id: run}
        scoped._photos = tuple(p for p in self._photos if p.session_id == session_id)
        scoped._photos_by_id = {p.frame_id: p for p in scoped._photos}
        scoped._changes = tuple(c for c in self._changes if c.session_id == session_id)
        scoped._moves = tuple(m for m in self._moves if m.session_id == session_id)
        scoped._unaligned = tuple(u for u in self._unaligned if u.session_id == session_id)
        return scoped

    # Queries --------------------------------------------------------------------------------

    def sessions(self) -> tuple[SessionSummary, ...]:
        by_session: dict[str, list[Photo]] = defaultdict(list)
        for photo in self._photos:
            by_session[photo.session_id].append(photo)
        return tuple(
            SessionSummary(session_id, len(photos), photos[0], photos[-1])
            for session_id, photos in sorted(
                by_session.items(), key=lambda item: item[1][0].captured_at
            )
        )

    def class_names(self) -> tuple[str, ...]:
        """Every class any covered session ever counted."""
        return tuple(sorted({change.class_name for change in self._changes}))

    def counts_at(self, at: datetime | None) -> CountsAt:
        """Confirmed counts per class at `at` (timezone-aware), or as of the latest photo."""
        status, as_of, next_photo = self._photo_at(at)
        if as_of is None:
            return CountsAt(status, None, {}, (), next_photo)
        at = as_of.captured_at if at is None else at
        session_changes = [c for c in self._changes if c.session_id == as_of.session_id]
        counts: dict[str, int] = {}
        for change in session_changes:
            if change.happened_by.captured_at <= as_of.captured_at:
                counts[change.class_name] = change.count_after
        in_progress = tuple(
            change
            for change in session_changes
            if change.happened_after is not None
            and change.happened_after.captured_at <= at < change.happened_by.captured_at
        )
        return CountsAt(
            status,
            as_of,
            {name: count for name, count in sorted(counts.items()) if count > 0},
            in_progress,
            next_photo,
        )

    def photo_detections(self, at: datetime | None) -> PhotoDetections:
        """The detector's boxes in the last photo at or before `at` (timezone-aware), or in the
        latest photo. One photo's detections can miss or double-count objects."""
        status, photo, next_photo = self._photo_at(at)
        if photo is None:
            return PhotoDetections(status, None, next_photo, 0, 0, ())
        return self._detections(status, photo, next_photo)

    def photos(self, session_id: str) -> tuple[Photo, ...]:
        """Every photo of one covered session that the preset's detector processed, by time;
        empty for an unknown session."""
        return tuple(photo for photo in self._photos if photo.session_id == session_id)

    def photo(self, frame_id: str) -> Photo | None:
        """One processed photo of a covered session, or None."""
        return self._photos_by_id.get(frame_id)

    def photo_detections_of(self, frame_id: str) -> PhotoDetections | None:
        """The detector's boxes in one photo picked by its frame ID (not by time, so photos
        that share a capture time stay distinct), or None for an unknown photo."""
        photo = self._photos_by_id.get(frame_id)
        if photo is None:
            return None
        index = self._photos.index(photo)
        next_photo = self._photos[index + 1] if index + 1 < len(self._photos) else None
        return self._detections("within_session", photo, next_photo)

    def detected_counts(self, session_id: str) -> tuple[DetectedCounts, ...]:
        """The detector's per-class counts in every photo of one covered session, by time;
        empty for an unknown session. One query for the whole session."""
        photos = self.photos(session_id)
        if not photos:
            return ()
        run = self._run_by_session[session_id]
        rows = self._rows(
            "SELECT d.frame_id, d.class_name, COUNT(*) "
            "FROM detections d JOIN frames f ON f.frame_id = d.frame_id "
            "WHERE f.session_id = ? AND d.detector_version = ? AND d.confidence >= ? "
            "GROUP BY d.frame_id, d.class_name",
            (session_id, self.resolved.preset.detector_version, run.confidence_threshold),
        )
        by_photo: dict[str, dict[str, int]] = defaultdict(dict)
        for frame_id, class_name, count in rows:
            by_photo[frame_id][class_name] = count
        return tuple(
            DetectedCounts(photo, dict(sorted(by_photo[photo.frame_id].items())))
            for photo in photos
        )

    def _detections(
        self, status: CountsStatus, photo: Photo, next_photo: Photo | None
    ) -> PhotoDetections:
        run = self._run_by_session[photo.session_id]
        ((width_px, height_px),) = self._rows(
            "SELECT image_width_px, image_height_px FROM frames WHERE frame_id = ?",
            (photo.frame_id,),
        )
        rows = self._rows(
            "SELECT class_name, confidence, x_min_px, y_min_px, x_max_px, y_max_px "
            "FROM detections WHERE frame_id = ? AND detector_version = ? AND confidence >= ? "
            "ORDER BY detection_index",
            (photo.frame_id, self.resolved.preset.detector_version, run.confidence_threshold),
        )
        return PhotoDetections(
            status, photo, next_photo, width_px, height_px, tuple(Box(*row) for row in rows)
        )

    def class_events(
        self,
        class_name: str | None = None,
        session_id: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        limit: int = 100,
    ) -> EventPage:
        """Count changes, oldest first, optionally for one class or session, and only those
        whose interval overlaps `start`..`end` (both timezone-aware, both optional)."""
        for bound in (start, end):
            if bound is not None:
                _require_aware(bound)
        matching = [
            change
            for change in self._changes
            if (class_name is None or change.class_name == class_name)
            and (session_id is None or change.session_id == session_id)
            and (end is None or _interval_start(change) <= end)
            and (start is None or change.happened_by.captured_at >= start)
        ]
        return EventPage(tuple(matching[:limit]), len(matching) > limit)

    def moves(
        self,
        class_name: str | None = None,
        session_id: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        limit: int = 100,
    ) -> MovePage:
        """Moves, oldest first, optionally for one class or session, and only those whose
        interval overlaps `start`..`end` (both timezone-aware, both optional); with the photo
        pairs in the same sessions and range where moves are unknown."""
        for bound in (start, end):
            if bound is not None:
                _require_aware(bound)
        if not self.records_moves:
            return MovePage(False, (), False, {}, ())

        def overlaps(after: Photo, by: Photo) -> bool:
            return (end is None or after.captured_at <= end) and (
                start is None or by.captured_at >= start
            )

        matching = [
            move
            for move in self._moves
            if (class_name is None or move.class_name == class_name)
            and (session_id is None or move.session_id == session_id)
            and overlaps(move.happened_after, move.happened_by)
        ]
        moved_counts: dict[str, int] = defaultdict(int)
        for move in matching:
            moved_counts[move.class_name] += 1
        unaligned = tuple(
            pair
            for pair in self._unaligned
            if (session_id is None or pair.session_id == session_id)
            and overlaps(pair.after, pair.until)
        )
        return MovePage(
            True,
            tuple(matching[:limit]),
            len(matching) > limit,
            dict(sorted(moved_counts.items())),
            unaligned,
        )

    def _photo_at(self, at: datetime | None) -> tuple[CountsStatus, Photo | None, Photo | None]:
        """The status of `at`, the last photo at or before it, and the next photo after it.
        `at=None` means the latest photo."""
        if not self._photos:
            return "before_first_photo", None, None
        if at is None:
            return "within_session", self._photos[-1], None
        _require_aware(at)
        earlier = [photo for photo in self._photos if photo.captured_at <= at]
        later = [photo for photo in self._photos if photo.captured_at > at]
        next_photo = later[0] if later else None
        if not earlier:
            return "before_first_photo", None, next_photo
        as_of = earlier[-1]
        within = at == as_of.captured_at or (
            next_photo is not None and next_photo.session_id == as_of.session_id
        )
        return ("within_session" if within else "after_session_end"), as_of, next_photo

    def _rows(self, sql: str, parameters: tuple[object, ...]) -> list[tuple[object, ...]]:
        """Run one fixed, parameterized query to completion, one thread at a time."""
        with self._query_lock:
            return self._connection.execute(sql, parameters).fetchall()

    # Loading --------------------------------------------------------------------------------

    def _load_photos(self) -> tuple[Photo, ...]:
        if not self._run_by_session:
            return ()
        placeholders = ", ".join("?" for _ in self._run_by_session)
        rows = self._connection.execute(
            "SELECT f.frame_id, f.session_id, f.captured_at_utc, f.utc_offset_seconds "
            "FROM frames f JOIN processed_frames p ON p.frame_id = f.frame_id "
            f"WHERE p.detector_version = ? AND f.session_id IN ({placeholders}) "
            "ORDER BY f.captured_at_utc",
            (self.resolved.preset.detector_version, *self._run_by_session),
        ).fetchall()
        return tuple(_photo(*row) for row in rows)

    def _load_changes(self) -> tuple[CountChange, ...]:
        run_ids = self.resolved.tracker_run_ids
        if not run_ids:
            return ()
        placeholders = ", ".join("?" for _ in run_ids)
        rows = self._connection.execute(
            "SELECT r.session_id, e.class_name, e.event_type, e.count_before, e.count_after, "
            "e.frame_before_id, e.frame_after_id "
            "FROM class_count_events e JOIN tracker_runs r USING (tracker_run_id) "
            f"WHERE e.tracker_run_id IN ({placeholders}) ORDER BY e.event_id",
            run_ids,
        ).fetchall()
        changes = []
        for session_id, class_name, event_type, before, after, before_id, after_id in rows:
            happened_by = self._known_photo(after_id)
            happened_after = None if before_id is None else self._known_photo(before_id)
            change = event_type if before_id is not None else "present_at_first_photo"
            changes.append(
                CountChange(
                    session_id, class_name, change, before, after, happened_after, happened_by
                )
            )
        changes.sort(key=lambda c: (c.happened_by.captured_at, c.session_id, c.class_name))
        return tuple(changes)

    def _load_moves(self) -> tuple[Move, ...]:
        run_ids = self.resolved.tracker_run_ids
        if not run_ids:
            return ()
        placeholders = ", ".join("?" for _ in run_ids)
        rows = self._connection.execute(
            "SELECT r.session_id, m.class_name, m.frame_before_id, m.frame_after_id, "
            "m.distance_long_sides, "
            "fb.image_width_px, fb.image_height_px, "
            "b.x_min_px, b.y_min_px, b.x_max_px, b.y_max_px, "
            "fa.image_width_px, fa.image_height_px, "
            "a.x_min_px, a.y_min_px, a.x_max_px, a.y_max_px "
            "FROM class_move_events m JOIN tracker_runs r USING (tracker_run_id) "
            "JOIN detections b ON b.detection_id = m.detection_before_id "
            "JOIN detections a ON a.detection_id = m.detection_after_id "
            "JOIN frames fb ON fb.frame_id = m.frame_before_id "
            "JOIN frames fa ON fa.frame_id = m.frame_after_id "
            f"WHERE m.tracker_run_id IN ({placeholders}) ORDER BY m.event_id",
            run_ids,
        ).fetchall()
        moves = []
        for row in rows:
            session_id, class_name, before_id, after_id, distance = row[:5]
            before_box, after_box = row[5:11], row[11:17]
            moves.append(
                Move(
                    session_id,
                    class_name,
                    self._known_photo(before_id),
                    self._known_photo(after_id),
                    _region(class_name, *before_box),
                    _region(class_name, *after_box),
                    distance,
                )
            )
        moves.sort(key=lambda m: (m.happened_by.captured_at, m.session_id, m.class_name))
        return tuple(moves)

    def _load_unaligned(self) -> tuple[UnalignedPair, ...]:
        run_ids = self.resolved.tracker_run_ids
        if not run_ids:
            return ()
        placeholders = ", ".join("?" for _ in run_ids)
        rows = self._connection.execute(
            "SELECT r.session_id, g.frame_before_id, g.frame_after_id "
            "FROM class_move_gaps g JOIN tracker_runs r USING (tracker_run_id) "
            f"WHERE g.tracker_run_id IN ({placeholders})",
            run_ids,
        ).fetchall()
        pairs = [
            UnalignedPair(session_id, self._known_photo(before), self._known_photo(after))
            for session_id, before, after in rows
        ]
        pairs.sort(key=lambda p: p.after.captured_at)
        return tuple(pairs)

    def _known_photo(self, frame_id: str) -> Photo:
        photo = self._photos_by_id.get(frame_id)
        if photo is None:
            # The schema links events to frames, but not to the run's detector or session; a
            # mismatch means the history is inconsistent, which must not be answered around.
            raise HistoryReaderError(
                f"an event refers to photo {frame_id}, which the preset's detector did not "
                "process in that session"
            )
        return photo


def _photo(frame_id: str, session_id: str, captured_at_utc: str, offset_seconds: int) -> Photo:
    captured_utc = datetime.fromisoformat(captured_at_utc).astimezone(UTC)
    local = captured_utc.astimezone(timezone(timedelta(seconds=offset_seconds)))
    return Photo(frame_id, session_id, local)


def _region(
    class_name: str,
    width_px: int,
    height_px: int,
    x_min_px: float,
    y_min_px: float,
    x_max_px: float,
    y_max_px: float,
) -> str:
    """A box's region of its own photo, as `photo_detections` names regions."""
    (placed,) = place_objects(
        [Box(class_name, 1.0, x_min_px, y_min_px, x_max_px, y_max_px)], width_px, height_px
    )
    return f"{placed.vertical} {placed.horizontal}"


def _interval_start(change: CountChange) -> datetime:
    """When a change could have started; for items present at the first photo, that photo."""
    return (change.happened_after or change.happened_by).captured_at


def _require_aware(moment: datetime) -> None:
    if moment.tzinfo is None or moment.utcoffset() is None:
        raise HistoryReaderError(f"time {moment.isoformat()} has no UTC offset")
