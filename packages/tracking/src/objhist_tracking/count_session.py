"""Run the counting tracker on sessions in the SQLite history and store each run's events.

    uv run python -m objhist_tracking.count_session 2026-10-18-0930 [more sessions] \\
        [--detector <detector version>] [--min-confidence 0.4] [--history PATH] \\
        [--moves [--sequences-dir PATH]]

Each session's processed photos and detections are read from the history (imported with
`objhist_tracking.import_detections`), counted by class (`objhist_tracking.class_counter`),
and stored as one tracker run (`tracker_runs`, version `class-count-v1`) with its
`class_count_events`, in one transaction. Running again adds a new run beside the earlier
ones; nothing is replaced. `--detector` and `--min-confidence` behave as in
`objhist_tracking.track_session`.

`--moves` also records moved events (version `class-count-v2`, `class_move_events`; ADR 0012,
proposed, so opt-in until agreed). Moves need the photos themselves, to line them up
(`--sequences-dir`, default `$OBJHIST_DATA_DIR/raw/sequences`); a photo that is missing or
unreadable stops the session.

Opening a history applies the missing migrations to it (`0004_class_count_events`,
`0005_class_move_events`). That cannot be undone, and code without those migrations then
refuses to write to the history, so try it on a copy of a history that older code still needs.
"""

import argparse
import sqlite3
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from PIL import Image

from objhist_tracking.appearance import load_upright_photo
from objhist_tracking.class_counter import CountResult, CountSettings, count_classes
from objhist_tracking.class_moves import MoveSettings, PhotoLoader, camera_moves
from objhist_tracking.embed_detections import default_sequences_dir, photo_path
from objhist_tracking.embedding_store import EmbeddingError
from objhist_tracking.history_store import (
    HistoryStoreError,
    default_history_path,
    open_history_store,
)
from objhist_tracking.track_session import (
    TrackSessionError,
    insert_tracker_run,
    load_session_frames,
    resolve_detector_version,
    resolve_min_confidence,
)
from objhist_tracking.tracker import TrackerInputError


@dataclass(frozen=True)
class CountRunSummary:
    tracker_run_id: int
    session_id: str
    detector_version: str
    frame_count: int
    starting_counts: dict[str, int]
    """Each class's count in the session's first photo, the events with no earlier photo."""
    added_count: int
    """Items added after the first photo, summed over the added events."""
    removed_count: int
    final_counts: dict[str, int]
    tracker_version: str
    move_count: int
    unaligned_gaps: int
    """Consecutive photo pairs the camera could not be followed across; moves there are
    unknown."""


def run_counter(
    connection: sqlite3.Connection,
    session_id: str,
    detector_version: str | None = None,
    min_confidence: float | None = None,
    load_photo: PhotoLoader | None = None,
) -> CountRunSummary:
    """Count one session by class and store the run; with `load_photo`, which lines the photos
    up, also record moves. `min_confidence` defaults to the detector's own threshold."""
    detector_version = resolve_detector_version(connection, session_id, detector_version)
    move_settings = None if load_photo is None else MoveSettings()
    settings = CountSettings(
        resolve_min_confidence(connection, detector_version, min_confidence),
        moves=move_settings,
    )
    frames = load_session_frames(connection, session_id, detector_version)
    camera = (
        ()
        if load_photo is None or move_settings is None
        else camera_moves(frames, load_photo, move_settings.keypoints)
    )
    result = count_classes(frames, settings, camera)
    tracker_run_id = _save_run(connection, session_id, detector_version, settings, result)
    later = [event for event in result.events if event.frame_before_id is not None]
    return CountRunSummary(
        tracker_run_id=tracker_run_id,
        session_id=session_id,
        detector_version=detector_version,
        frame_count=len(frames),
        starting_counts={
            event.class_name: event.count_after
            for event in result.events
            if event.frame_before_id is None
        },
        added_count=sum(e.count_after - e.count_before for e in later if e.event_type == "added"),
        removed_count=sum(
            e.count_before - e.count_after for e in later if e.event_type == "removed"
        ),
        final_counts=result.final_counts,
        tracker_version=settings.tracker_version,
        move_count=len(result.moves),
        unaligned_gaps=len(result.unaligned_gaps),
    )


def _save_run(
    connection: sqlite3.Connection,
    session_id: str,
    detector_version: str,
    settings: CountSettings,
    result: CountResult,
) -> int:
    with connection:
        tracker_run_id = insert_tracker_run(
            connection,
            session_id,
            detector_version,
            settings.tracker_version,
            None,
            settings.min_confidence,
            settings.as_record(),
        )
        connection.executemany(
            "INSERT INTO class_count_events (tracker_run_id, class_name, event_type, "
            "count_before, count_after, frame_before_id, frame_after_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    tracker_run_id,
                    event.class_name,
                    event.event_type,
                    event.count_before,
                    event.count_after,
                    event.frame_before_id,
                    event.frame_after_id,
                )
                for event in result.events
            ],
        )
        connection.executemany(
            "INSERT INTO class_move_events (tracker_run_id, class_name, frame_before_id, "
            "frame_after_id, detection_before_id, detection_after_id, distance_long_sides) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    tracker_run_id,
                    move.class_name,
                    move.frame_before_id,
                    move.frame_after_id,
                    move.detection_before_id,
                    move.detection_after_id,
                    move.distance,
                )
                for move in result.moves
            ],
        )
        connection.executemany(
            "INSERT INTO class_move_gaps (tracker_run_id, frame_before_id, frame_after_id) "
            "VALUES (?, ?, ?)",
            [(tracker_run_id, before, after) for before, after in result.unaligned_gaps],
        )
    return tracker_run_id


def photo_loader(sequences_dir: Path) -> PhotoLoader:
    """Loads a frame's upright photo from `<sequences_dir>/<frame ID>`, failing with the frame
    named when it is missing or unreadable."""

    def unreadable(frame_id: str, reason: str) -> TrackSessionError:
        return TrackSessionError(
            f"photo {frame_id} cannot be read from {sequences_dir} to line up the camera "
            f"({reason}); leave out --moves to count without it"
        )

    def load(frame_id: str) -> Image.Image:
        try:
            path = photo_path(sequences_dir, frame_id)
        except EmbeddingError as error:
            raise unreadable(frame_id, str(error)) from error
        # Checked before opening: when ultralytics is loaded in the same process, its patched
        # Image.open turns a missing file into an unrelated ImportError (no pi_heif).
        if not path.is_file():
            raise unreadable(frame_id, "no such file")
        try:
            return load_upright_photo(path)
        except OSError as error:
            raise unreadable(frame_id, str(error)) from error

    return load


def _format_counts(counts: dict[str, int]) -> str:
    return ", ".join(f"{count} {name}" for name, count in counts.items()) or "nothing"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("sessions", nargs="+", help="session IDs to count")
    parser.add_argument(
        "--detector", help="detector version (default: the session's only imported one)"
    )
    parser.add_argument(
        "--min-confidence",
        type=float,
        help="ignore detections below this (default: the detector's own threshold)",
    )
    parser.add_argument(
        "--moves",
        action="store_true",
        help="also record moves, lining the photos up (class-count-v2)",
    )
    parser.add_argument(
        "--sequences-dir",
        type=Path,
        help="photo folder for --moves (default: $OBJHIST_DATA_DIR/raw/sequences)",
    )
    parser.add_argument(
        "--history",
        type=Path,
        help="SQLite history file (default: $OBJHIST_DATA_DIR/histories/history.sqlite)",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.sequences_dir is not None and not args.moves:
        parser.error("--sequences-dir is only used with --moves")
    history_path: Path = args.history or default_history_path()
    if not history_path.is_file():
        print(
            f"error: no history at {history_path}; import detections first with "
            "python -m objhist_tracking.import_detections",
            file=sys.stderr,
        )
        return 1
    try:
        connection = open_history_store(history_path)
    except (HistoryStoreError, OSError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    load_photo = photo_loader(args.sequences_dir or default_sequences_dir()) if args.moves else None
    try:
        for session_id in args.sessions:
            summary = run_counter(
                connection, session_id, args.detector, args.min_confidence, load_photo
            )
            moved = (
                f", {summary.move_count} moved ({summary.unaligned_gaps} photo gaps not lined up)"
                if args.moves
                else ""
            )
            print(
                f"tracker run {summary.tracker_run_id} ({summary.tracker_version}): "
                f"{summary.session_id} from {summary.detector_version}, "
                f"{summary.frame_count} photos; start: {_format_counts(summary.starting_counts)}; "
                f"then {summary.added_count} added, {summary.removed_count} removed{moved}; "
                f"end: {_format_counts(summary.final_counts)}"
            )
    except (TrackSessionError, TrackerInputError, sqlite3.Error) as error:
        print(f"error: {error}", file=sys.stderr)
        print("runs listed above were stored; the failing session stored nothing", file=sys.stderr)
        return 1
    finally:
        connection.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
