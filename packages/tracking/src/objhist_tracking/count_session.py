"""Run the counting tracker on sessions in the SQLite history and store each run's events.

    uv run python -m objhist_tracking.count_session 2026-10-18-0930 [more sessions] \\
        [--detector <detector version>] [--min-confidence 0.4] [--history PATH]

Each session's processed photos and detections are read from the history (imported with
`objhist_tracking.import_detections`), counted by class with `objhist_tracking.class_counter`,
and stored as one tracker run (`tracker_runs`, version `class-count-v1`) with its
`class_count_events`, in one transaction. Running again adds a new run beside the earlier
ones; nothing is replaced. `--detector` and `--min-confidence` behave as in
`objhist_tracking.track_session`.

Opening a history applies migration `0004_class_count_events` to it if it is missing. That
cannot be undone, and code without that migration then refuses to open the history, so try it
on a copy of a history that older code still needs.
"""

import argparse
import sqlite3
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from objhist_tracking.class_counter import CountResult, CountSettings, count_classes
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


def run_counter(
    connection: sqlite3.Connection,
    session_id: str,
    detector_version: str | None = None,
    min_confidence: float | None = None,
) -> CountRunSummary:
    """Count one session by class and store the run; `min_confidence` defaults to the
    detector's own threshold."""
    detector_version = resolve_detector_version(connection, session_id, detector_version)
    settings = CountSettings(resolve_min_confidence(connection, detector_version, min_confidence))
    frames = load_session_frames(connection, session_id, detector_version)
    result = count_classes(frames, settings)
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
    return tracker_run_id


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
        "--history",
        type=Path,
        help="SQLite history file (default: $OBJHIST_DATA_DIR/histories/history.sqlite)",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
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
    try:
        for session_id in args.sessions:
            summary = run_counter(connection, session_id, args.detector, args.min_confidence)
            print(
                f"tracker run {summary.tracker_run_id}: {summary.session_id} from "
                f"{summary.detector_version}, {summary.frame_count} photos; "
                f"start: {_format_counts(summary.starting_counts)}; "
                f"then {summary.added_count} added, {summary.removed_count} removed; "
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
