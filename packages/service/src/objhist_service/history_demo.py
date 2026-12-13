"""Demo of the whole system on real counter sessions: detect, count, record, then show.

    uv run python -m objhist_service.history_demo      # every session folder in demo/sessions/

Each session folder holds one session's photos in capture order, with their capture times in
`manifest.csv` (columns `filename,captured_at`) or in the photos' EXIF. The demo runs the same
steps the web page runs for an uploaded video, each as its own command:

1. the trained detector on every photo (`objhist_detection.detect`, one 1280 px pass);
2. `objhist_tracking.import_detections` into a new SQLite history;
3. the counting tracker (`objhist_tracking.count_session`), once for the counts and once for
   where things moved.

It then prints each session's history from that file, read the way the assistant reads it:
what was on the counter at the first photo, every change as the interval between the last photo
before it and the first photo after it (the photos are snapshots, so the exact moment is not
known), and the counts at the last photo. It writes `history.sqlite`, `preset.toml`,
`service.env` and the detections to `--out-dir` (default `demo/history/`). `service.env` points
the history service, and so the web page, at the new history: pass it to `uv run --env-file`,
which sets it in place of a `.env` that `uv` would otherwise load (`UV_ENV_FILE`); the service
still reads `.env` itself for anything not set, such as the Claude key.
"""

import argparse
import shutil
import subprocess
import sys
from collections.abc import Sequence
from datetime import datetime
from pathlib import Path

from objhist_assistant.history_reader import (
    CountChange,
    HistoryReader,
    HistoryReaderError,
    open_history_readonly,
)
from objhist_assistant.presets import PresetError, load_preset, resolve_preset
from objhist_service.settings import DEFAULT_VIDEO_WEIGHTS

DEMO_SESSIONS_DIR = Path("demo/sessions")
DEMO_HISTORY_DIR = Path("demo/history")
DEMO_WEIGHTS = Path("demo/model") / f"{DEFAULT_VIDEO_WEIGHTS.parent.parent.name}.pt"
"""A copy handed out with the demo, named after its run so the detector version (which
`objhist_detection.detect` takes from the run's folder or else the file name) stays the same."""
HISTORY_FILENAME = "history.sqlite"
PRESET_FILENAME = "preset.toml"
SERVICE_ENV_FILENAME = "service.env"
DETECTIONS_DIRNAME = "detections"
COUNT_TRACKER_VERSION = "class-count-v1"
"""The counting run the page and the assistant read (ADR 0007); the moves run sits beside it."""
STEP_TIMEOUT_SECONDS = 2 * 60 * 60
"""Generous: the detector on a CPU takes a few seconds a photo."""
CHANGE_WORDS = {"added": "put down", "removed": "taken away"}


class DemoError(Exception):
    """A step failed or the inputs are missing; the message says what to do."""


def default_weights() -> Path:
    """The demo's copy of the best weights when present, else the training run's file."""
    return DEMO_WEIGHTS if DEMO_WEIGHTS.is_file() else DEFAULT_VIDEO_WEIGHTS


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--sessions-dir", type=Path, default=DEMO_SESSIONS_DIR)
    parser.add_argument(
        "--session",
        action="append",
        dest="sessions",
        metavar="SESSION_ID",
        help="session folder to run (repeatable); default is every folder in --sessions-dir",
    )
    parser.add_argument(
        "--weights",
        type=Path,
        help=f"detector weights (default: {DEMO_WEIGHTS.as_posix()}, else the best run's)",
    )
    parser.add_argument("--out-dir", type=Path, default=DEMO_HISTORY_DIR)
    parser.add_argument(
        "--device",
        default="auto",
        help="'auto' (CUDA, then Apple GPU, then CPU), a CUDA device index, 'mps' or 'cpu'",
    )
    parser.add_argument(
        "--force", action="store_true", help="replace a history this demo built before"
    )
    return parser


def find_sessions(sessions_dir: Path, chosen: Sequence[str] | None) -> list[str]:
    if not sessions_dir.is_dir():
        raise DemoError(
            f"{sessions_dir.as_posix()}/ does not exist. Put one folder of photos per session "
            "there, or pass --sessions-dir."
        )
    found = sorted(path.name for path in sessions_dir.iterdir() if path.is_dir())
    if chosen:
        missing = [session for session in chosen if session not in found]
        if missing:
            raise DemoError(f"no session folder {', '.join(missing)} in {sessions_dir}")
        return list(chosen)
    if not found:
        raise DemoError(f"no session folders in {sessions_dir}")
    return found


def clear_previous_demo(out_dir: Path, *, force: bool) -> None:
    """Remove only the files an earlier run of this demo wrote."""
    history = out_dir / HISTORY_FILENAME
    if history.exists() and not force:
        raise DemoError(f"{history} already exists; pass --force to build it again")
    for name in (HISTORY_FILENAME, f"{HISTORY_FILENAME}-wal", f"{HISTORY_FILENAME}-shm"):
        (out_dir / name).unlink(missing_ok=True)
    for name in (PRESET_FILENAME, SERVICE_ENV_FILENAME):
        (out_dir / name).unlink(missing_ok=True)
    shutil.rmtree(out_dir / DETECTIONS_DIRNAME, ignore_errors=True)


def detect_arguments(
    sessions: Sequence[str], sessions_dir: Path, weights: Path, out_dir: Path, device: str
) -> list[str]:
    arguments = ["objhist_detection.detect", "--weights", str(weights)]
    for session in sessions:
        arguments += ["--session", session]
    arguments += ["--sequences-dir", str(sessions_dir)]
    arguments += ["--out-dir", str(out_dir / DETECTIONS_DIRNAME)]
    return [*arguments, "--device", device, "--no-tiled"]


def detector_version(out_dir: Path) -> str:
    """The detector version `detect` named its output folder after."""
    folders = [path.name for path in (out_dir / DETECTIONS_DIRNAME).iterdir() if path.is_dir()]
    if len(folders) != 1:
        raise DemoError(f"expected one detector output folder, found {folders}")
    return folders[0]


def import_arguments(out_dir: Path, version: str, history: Path) -> list[str]:
    """`import_detections` reads the session files in one folder, the detector's own."""
    detections = out_dir / DETECTIONS_DIRNAME / version
    return ["objhist_tracking.import_detections", str(detections), "--history", str(history)]


def count_arguments(
    sessions: Sequence[str], version: str, history: Path, *, moves: bool
) -> list[str]:
    arguments = ["objhist_tracking.count_session", *sessions, "--detector", version]
    arguments += ["--history", str(history)]
    return [*arguments, "--moves"] if moves else arguments


def preset_text(version: str) -> str:
    return (
        'name = "demo"\n'
        'description = "Demo history built by objhist_service.history_demo"\n'
        f'tracker_version = "{COUNT_TRACKER_VERSION}"\n'
        f'detector_version = "{version}"\n'
        'run_choice = "latest"\n'
    )


def service_env_text(out_dir: Path, sessions_dir: Path) -> str:
    """Settings for the history service; relative paths are taken from the repository root."""
    return (
        f"OBJHIST_HISTORY_PATH={(out_dir / HISTORY_FILENAME).as_posix()}\n"
        f"OBJHIST_SEQUENCES_DIR={sessions_dir.as_posix()}\n"
        f"OBJHIST_ASSISTANT_PRESET={(out_dir / PRESET_FILENAME).as_posix()}\n"
        f"OBJHIST_THUMBNAIL_DIR={(out_dir / 'thumbnails').as_posix()}\n"
    )


def _clock(moment: datetime) -> str:
    hour = moment.hour % 12 or 12
    return f"{hour}:{moment.minute:02d}:{moment.second:02d} {'am' if moment.hour < 12 else 'pm'}"


def _counts_text(counts: dict[str, int]) -> str:
    """`cup 2, fork 1`: class names stay as the detector spells them, so no plurals."""
    return ", ".join(f"{name} {count}" for name, count in sorted(counts.items())) or "nothing"


def _number_of(count: int, word: str) -> str:
    return f"{count} {word}" if count == 1 else f"{count} {word}s"


def _change_line(change: CountChange) -> str:
    # Every change after the first photo has the photo before it; the reader's type allows None
    # only for things already there at the first photo, which are listed separately.
    if change.happened_after is None:
        raise ValueError(f"{change.class_name} change has no photo before it")
    start = _clock(change.happened_after.captured_at)
    end = _clock(change.happened_by.captured_at)
    what = CHANGE_WORDS[change.change]
    return (
        f"  between {start} and {end}: {change.class_name} {what} "
        f"({change.count_before} -> {change.count_after})"
    )


def describe_session(reader: HistoryReader, session_id: str) -> list[str]:
    """The session's history as lines of text, as the counting run recorded it."""
    summary = next(s for s in reader.sessions() if s.session_id == session_id)
    first = summary.first_photo.captured_at
    last = summary.last_photo.captured_at
    zone = first.strftime("%z")
    changes = reader.class_events(session_id=session_id, limit=10_000).events
    at_start = {
        c.class_name: c.count_after for c in changes if c.change == "present_at_first_photo"
    }
    later = [c for c in changes if c.change != "present_at_first_photo"]
    final = reader.counts_at(summary.last_photo.captured_at).counts
    moves = reader.move_count(session_id)
    lines = [
        (
            f"Session {session_id}: {summary.photo_count} photos on {first:%B} {first.day}, "
            f"{_clock(first)} to {_clock(last)} (UTC{zone[:3]}:{zone[3:]})"
        ),
        f"  at the first photo: {_counts_text(at_start)}",
        *(_change_line(change) for change in later),
        f"  at the last photo: {_counts_text(final)}",
        f"  {_number_of(len(later), 'change')}; "
        + (
            "moves not recorded" if moves is None else f"{_number_of(moves, 'move')} on the counter"
        ),
    ]
    return lines


def _run(what: str, module_arguments: list[str]) -> None:
    print(f"\n== {what}", flush=True)
    try:
        completed = subprocess.run(
            [sys.executable, "-m", *module_arguments], check=False, timeout=STEP_TIMEOUT_SECONDS
        )
    except subprocess.TimeoutExpired as error:
        raise DemoError(f"{what} took longer than {STEP_TIMEOUT_SECONDS} seconds") from error
    if completed.returncode != 0:
        raise DemoError(f"{what} failed (exit code {completed.returncode}); see above")


def _read_history(out_dir: Path) -> HistoryReader:
    connection = open_history_readonly(out_dir / HISTORY_FILENAME)
    resolved = resolve_preset(connection, load_preset(str(out_dir / PRESET_FILENAME)))
    return HistoryReader(connection, resolved)


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    weights: Path = args.weights or default_weights()
    history = args.out_dir / HISTORY_FILENAME
    try:
        if not weights.is_file():
            raise DemoError(
                f"weights not found at {weights}. Copy the trained best.pt to "
                f"{DEMO_WEIGHTS.as_posix()}, or pass --weights <path to best.pt>."
            )
        sessions = find_sessions(args.sessions_dir, args.sessions)
        clear_previous_demo(args.out_dir, force=args.force)
        args.out_dir.mkdir(parents=True, exist_ok=True)
        _run(
            "1. Detecting objects in every photo",
            detect_arguments(sessions, args.sessions_dir, weights, args.out_dir, args.device),
        )
        version = detector_version(args.out_dir)
        _run(
            "2. Saving the detections in a new history",
            import_arguments(args.out_dir, version, history),
        )
        _run(
            "3. Counting what was put down and taken away",
            count_arguments(sessions, version, history, moves=False),
        )
        _run("4. Finding what moved", count_arguments(sessions, version, history, moves=True))
        (args.out_dir / PRESET_FILENAME).write_text(preset_text(version), encoding="utf-8")
        env_path = args.out_dir / SERVICE_ENV_FILENAME
        env_path.write_text(service_env_text(args.out_dir, args.sessions_dir), encoding="utf-8")
        reader = _read_history(args.out_dir)
    except (DemoError, OSError, HistoryReaderError, PresetError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print("\n== The recorded history")
    for session in sessions:
        print("\n".join(describe_session(reader, session)))
    print(
        "\nOpen it on the web page (two terminals, from the repository root):\n"
        f"  uv run --env-file {env_path.as_posix()} "
        "uvicorn --factory objhist_service.main:create_app --port 8000\n"
        "  pnpm install && pnpm --filter @objhist/web dev   # then open "
        "http://127.0.0.1:3000/app"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
