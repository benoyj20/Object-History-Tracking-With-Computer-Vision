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

Moves (ADR 0012) are read for each covered session from one `class-count-v2` run: the
preset's own run for `class-count-v2` data, otherwise the newest one made from the same
detections as the session's counting run, as the console's Moves tab reads them. A session
without such a run has no moves recorded, which `moves()` reports rather than an empty list:
whether anything moved there is unknown.
"""

import copy
import dataclasses
import json
import math
import sqlite3
import threading
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

from objhist_assistant.presets import CONFIDENCE_MATCH_TOLERANCE, ResolvedPreset
from objhist_assistant.spatial import Box, place_objects

REQUIRED_SCHEMA_VERSION = 4
"""Migration `0004_class_count_events` added the counting tracker's events. Moves need
`0005_class_move_events`, which any history holding `class-count-v2` runs has."""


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


MoveCamera = Literal["fixed", "lined_up"]
"""How a moves run compared photos: `fixed` compares positions directly, the camera assumed
not to move (runs since 2026-12-12); `lined_up` first lined each pair of photos up on their
shared background and compared only the pairs it could line up (earlier runs)."""


def move_camera(settings: dict[str, str | float | int], tracker_run_id: object) -> MoveCamera:
    """A moves run's camera assumption from its recorded settings: `camera: fixed`, or the
    keypoint alignment settings earlier runs recorded instead. Raises HistoryReaderError for
    a run with neither, which no known version of the tracker writes."""
    if settings.get("camera") == "fixed":
        return "fixed"
    if "keypoint_detector" in settings:
        return "lined_up"
    raise HistoryReaderError(f"moves run {tracker_run_id} records no camera assumption")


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
    """How far its standing point shifted, as a fraction of the photo's long side."""
    camera: MoveCamera
    """How the run that recorded it compared the two photos."""


@dataclass(frozen=True)
class MovePage:
    recorded: bool
    """False when the preset's tracker records no moves; then nothing is known about moves."""
    moves: tuple[Move, ...]
    truncated: bool
    """More moves matched than were returned."""
    moved_counts: dict[str, int]
    """Moves per class over every matching move, including those not returned."""
    sessions_not_recorded: tuple[str, ...] = ()
    """Sessions in the asked-about range with no moves run: whether anything moved in them
    is unknown, and none of `moves` comes from them."""


@dataclass(frozen=True)
class EventPage:
    events: tuple[CountChange, ...]
    truncated: bool
    """More events matched than were returned."""


MOVES_TRACKER_VERSION = "class-count-v2"
"""The counting tracker version that also records moves (ADR 0012, `class_move_events`)."""
MOVES_SCHEMA_VERSION = 5
"""Migration `0005_class_move_events` added the moves table."""


@dataclass(frozen=True)
class MovedBox:
    photo: Photo
    photo_index: int
    """Zero-based position of `photo` among its session's photos."""
    box_index: int
    """The box's position among the photo's boxes at the counting run's confidence threshold,
    in the detector's order: the same list `photo_detections_of` returns."""


@dataclass(frozen=True)
class ClassMove:
    """Some box of the class left one spot and a box of the class is at another; no identity
    is claimed. Sparse photos, so it happened between `before.photo` (the last with a box at
    the old spot) and `after.photo` (the first with one at the new spot)."""

    class_name: str
    before: MovedBox
    after: MovedBox
    distance_long_sides: float
    """Between where the two boxes stand, after lining the photos up, in units of the photo's
    long side."""


MovesStatus = Literal["recorded", "not_recorded"]


@dataclass(frozen=True)
class SessionMoves:
    status: MovesStatus
    """`not_recorded`: the history has no moves run for this session that matches its
    counting run (same detector and confidence threshold), so nothing is known about moves;
    it does not mean nothing moved."""
    tracker_run_id: int | None
    settings: dict[str, str | float | int]
    """The moves run's `settings_json` (thresholds and alignment); empty when not recorded."""
    moves: tuple[ClassMove, ...]
    """Oldest first, by the photo the new spot was first seen in."""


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
        self._moves_runs = self._find_moves_runs()
        """The moves run read for each covered session that has one: (run ID, settings JSON)."""
        self._moves_lock = threading.Lock()
        self._loaded_moves: tuple[Move, ...] | None = None
        """Every move of those runs, by the photo that showed the new spot; read and checked
        on first use, so an inconsistent moves run fails only the questions about moves."""

    @property
    def records_moves(self) -> bool:
        """Whether any covered session has its moves recorded."""
        return bool(self._moves_runs)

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
        scoped._moves_runs = {s: found for s, found in self._moves_runs.items() if s == session_id}
        scoped._moves_lock = threading.Lock()
        scoped._loaded_moves = None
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

    def photos_in(
        self,
        session_id: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
    ) -> tuple[Photo, ...]:
        """Every processed photo of the covered sessions, by time, optionally of one session
        and taken from `start` to `end` (both timezone-aware, both optional, inclusive)."""
        for bound in (start, end):
            if bound is not None:
                _require_aware(bound)
        return tuple(
            photo
            for photo in self._photos
            if (session_id is None or photo.session_id == session_id)
            and (start is None or photo.captured_at >= start)
            and (end is None or photo.captured_at <= end)
        )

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

    def class_moves(self, session_id: str) -> SessionMoves:
        """The moves recorded for one covered session, read on request from the newest
        `class-count-v2` run that was made from the same detections as the session's counting
        run (same detector version and confidence threshold). Raises KeyError for a session the
        preset does not cover, and HistoryReaderError when a move names a photo or box the
        counting run does not show."""
        run = self._run_by_session[session_id]
        chosen = self._moves_run(session_id)
        if chosen is None:
            return SessionMoves("not_recorded", None, {}, ())
        moves_run_id, settings_json = chosen
        settings = _run_settings(settings_json, moves_run_id)
        boxes = self._box_indexes(session_id, run.confidence_threshold)
        positions = {photo.frame_id: index for index, photo in enumerate(self.photos(session_id))}
        rows = self._rows(
            "SELECT class_name, frame_before_id, frame_after_id, detection_before_id, "
            "detection_after_id, distance_long_sides FROM class_move_events "
            "WHERE tracker_run_id = ? ORDER BY event_id",
            (moves_run_id,),
        )
        moves = [
            ClassMove(
                str(class_name),
                self._moved_box(boxes, positions, str(before_frame), before_detection),
                self._moved_box(boxes, positions, str(after_frame), after_detection),
                _distance(distance),
            )
            for class_name, before_frame, after_frame, before_detection, after_detection, distance in rows
        ]
        moves.sort(key=lambda m: (m.after.photo.captured_at, m.before.photo.captured_at))
        return SessionMoves("recorded", int(str(moves_run_id)), settings, tuple(moves))

    def move_count(self, session_id: str) -> int | None:
        """How many moves `class_moves` would list for one covered session, or None when they
        were not recorded. Counts rows only, so it is cheap enough for every session in a list.
        Raises KeyError for a session the preset does not cover."""
        chosen = self._moves_run(session_id)
        if chosen is None:
            return None
        (count,) = self._rows(
            "SELECT COUNT(*) FROM class_move_events WHERE tracker_run_id = ?", (chosen[0],)
        )[0]
        return int(str(count))

    def _moves_run(self, session_id: str) -> tuple[object, object] | None:
        """The moves run `class_moves` reads for a covered session, as (run ID, settings
        JSON): the newest `class-count-v2` run made from the same detections as the session's
        counting run (same detector version and confidence threshold). None when there is none,
        or the history predates moves. Raises KeyError for a session the preset does not cover."""
        run = self._run_by_session[session_id]
        if not self._has_moves_table():
            return None
        candidates = self._rows(
            "SELECT tracker_run_id, confidence_threshold, settings_json FROM tracker_runs "
            "WHERE session_id = ? AND tracker_version = ? AND detector_version = ? "
            "ORDER BY created_at DESC, tracker_run_id DESC",
            (session_id, MOVES_TRACKER_VERSION, self.resolved.preset.detector_version),
        )
        return next(
            (
                (run_id, settings_json)
                for run_id, threshold, settings_json in candidates
                if isinstance(threshold, float)
                and abs(threshold - run.confidence_threshold) <= CONFIDENCE_MATCH_TOLERANCE
            ),
            None,
        )

    def _has_moves_table(self) -> bool:
        return bool(
            self._rows(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'class_move_events'",
                (),
            )
        )

    def _box_indexes(
        self, session_id: str, confidence_threshold: float
    ) -> dict[object, tuple[str, int]]:
        """Each counted detection of the session: its photo and its index in that photo's
        boxes, numbered as `photo_detections_of` lists them."""
        rows = self._rows(
            "SELECT d.detection_id, d.frame_id FROM detections d "
            "JOIN frames f ON f.frame_id = d.frame_id "
            "WHERE f.session_id = ? AND d.detector_version = ? AND d.confidence >= ? "
            "ORDER BY d.frame_id, d.detection_index",
            (session_id, self.resolved.preset.detector_version, confidence_threshold),
        )
        indexes: dict[object, tuple[str, int]] = {}
        seen: dict[str, int] = defaultdict(int)
        for detection_id, frame_id in rows:
            frame = str(frame_id)
            indexes[detection_id] = (frame, seen[frame])
            seen[frame] += 1
        return indexes

    def _moved_box(
        self,
        boxes: dict[object, tuple[str, int]],
        positions: dict[str, int],
        frame_id: str,
        detection_id: object,
    ) -> MovedBox:
        found = boxes.get(detection_id)
        if found is None or found[0] != frame_id or frame_id not in positions:
            raise HistoryReaderError(
                f"a move refers to detection {detection_id} in photo {frame_id}, which the "
                "counting run does not show"
            )
        return MovedBox(self._known_photo(frame_id), positions[frame_id], found[1])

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
        interval overlaps `start`..`end` (both timezone-aware, both optional)."""
        for bound in (start, end):
            if bound is not None:
                _require_aware(bound)
        in_range = [
            summary.session_id
            for summary in self.sessions()
            if (session_id is None or summary.session_id == session_id)
            and (end is None or summary.first_photo.captured_at <= end)
            and (start is None or summary.last_photo.captured_at >= start)
        ]
        not_recorded = tuple(s for s in in_range if s not in self._moves_runs)
        if not self._moves_runs or (in_range and len(not_recorded) == len(in_range)):
            return MovePage(False, (), False, {}, not_recorded)

        matching = [
            move
            for move in self._moves()
            if (class_name is None or move.class_name == class_name)
            and (session_id is None or move.session_id == session_id)
            and (end is None or move.happened_after.captured_at <= end)
            and (start is None or move.happened_by.captured_at >= start)
        ]
        moved_counts: dict[str, int] = defaultdict(int)
        for move in matching:
            moved_counts[move.class_name] += 1
        return MovePage(
            True,
            tuple(matching[:limit]),
            len(matching) > limit,
            dict(sorted(moved_counts.items())),
            not_recorded,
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

    def _find_moves_runs(self) -> dict[str, tuple[object, object]]:
        found: dict[str, tuple[object, object]] = {}
        own_runs = self.resolved.preset.tracker_version == MOVES_TRACKER_VERSION
        for session_id, run in self._run_by_session.items():
            chosen = (
                self._run_with_settings(run.tracker_run_id)
                if own_runs
                else self._moves_run(session_id)
            )
            if chosen is not None:
                found[session_id] = chosen
        return found

    def _run_with_settings(self, tracker_run_id: int) -> tuple[object, object]:
        ((settings_json,),) = self._rows(
            "SELECT settings_json FROM tracker_runs WHERE tracker_run_id = ?", (tracker_run_id,)
        )
        return tracker_run_id, settings_json

    def _moves(self) -> tuple[Move, ...]:
        """Raises HistoryReaderError when a moves run is inconsistent with the history."""
        with self._moves_lock:
            if self._loaded_moves is None:
                self._loaded_moves = self._load_moves()
            return self._loaded_moves

    def _load_moves(self) -> tuple[Move, ...]:
        cameras = {
            int(str(run_id)): move_camera(_run_settings(settings_json, run_id), run_id)
            for run_id, settings_json in self._moves_runs.values()
        }
        run_ids = sorted(cameras)
        if not run_ids:
            return ()
        placeholders = ", ".join("?" for _ in run_ids)
        rows = self._rows(
            "SELECT m.tracker_run_id, r.session_id, m.class_name, m.frame_before_id, "
            "m.frame_after_id, m.distance_long_sides, "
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
            tuple(run_ids),
        )
        moves = []
        for row in rows:
            run_id, session_id, class_name, before_id, after_id, distance = row[:6]
            before_box, after_box = row[6:12], row[12:18]
            class_name = str(class_name)
            moves.append(
                Move(
                    str(session_id),
                    class_name,
                    self._known_photo(str(before_id)),
                    self._known_photo(str(after_id)),
                    _region(class_name, *before_box),
                    _region(class_name, *after_box),
                    _distance(distance),
                    cameras[int(str(run_id))],
                )
            )
        moves.sort(key=lambda m: (m.happened_by.captured_at, m.session_id, m.class_name))
        return tuple(moves)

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


def _run_settings(settings_json: object, tracker_run_id: object) -> dict[str, str | float | int]:
    """A tracker run's recorded settings: a JSON object of plain values."""
    try:
        settings = json.loads(str(settings_json))
    except json.JSONDecodeError as error:
        raise HistoryReaderError(
            f"tracker run {tracker_run_id} has unreadable settings: {error}"
        ) from error
    if not isinstance(settings, dict) or not all(
        isinstance(key, str) and isinstance(value, str | float | int)
        for key, value in settings.items()
    ):
        raise HistoryReaderError(f"tracker run {tracker_run_id} has settings that are not flat")
    return settings


def _distance(value: object) -> float:
    if not isinstance(value, float | int) or not math.isfinite(value) or value <= 0:
        raise HistoryReaderError(f"a move has distance {value!r}, which is not above 0")
    return float(value)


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
