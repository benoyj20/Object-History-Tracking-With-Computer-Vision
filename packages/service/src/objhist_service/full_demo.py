"""One demo of the whole system: the trained detector on photos, a real session recorded as an
object history, and the web page on that history.

    uv run --no-env-file --all-packages --extra cpu python -m objhist_service.full_demo

That one command also installs everything on the first run: `uv run` installs the Python
packages (`--extra cu130` instead of `cpu` for an NVIDIA GPU), and the demo runs `pnpm install`
for the web app when its packages are missing. `--no-env-file` keeps `uv` from requiring a
`.env` file; the service still reads one if it exists, for the Claude key.

It reads the files handed out with the demo (see `demo/README.md`): the trained weights in
`demo/model/`, a few photos in `demo/images/`, and one folder per session in `demo/sessions/`
(photos in capture order, with capture times in `manifest.csv` or the photos' EXIF). Each step
is the project's own command, run in turn:

1. The detector on `demo/images/` (`objhist_detection.preview`): boxed copies of the photos and
   `detections.json` go to `demo/output/`.
2. The detector on every session photo (`objhist_detection.detect`), as the history uses it:
   one 1280 px pass with overlapping boxes merged.
3. `objhist_tracking.import_detections` saves the detections in a new SQLite history.
4. The counting tracker (`objhist_tracking.count_session`) records what was put down and taken
   away.
5. A second tracker run records what moved.
6. It prints each session's history: what was there at the first photo, every change as the
   interval between the last photo before it and the first photo after it (the photos are
   snapshots, so the exact moment is not known), and the counts at the last photo.
7. It starts the history service on the new history and the web app, and opens
   http://127.0.0.1:3000/app. Ctrl+C stops both. `--no-web` ends after step 6.

Everything it writes goes to `demo/output/` and `demo/history/`, replacing an earlier run's
files. `demo/history/service.env` holds the service settings, to start it by hand with
`uv run --env-file demo/history/service.env uvicorn --factory objhist_service.main:create_app`.
"""

import argparse
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from collections.abc import Mapping, Sequence
from datetime import datetime
from pathlib import Path
from types import FrameType

from objhist_assistant.history_reader import (
    CountChange,
    HistoryReader,
    HistoryReaderError,
    open_history_readonly,
)
from objhist_assistant.presets import PresetError, load_preset, resolve_preset
from objhist_service.settings import DEFAULT_VIDEO_WEIGHTS

DEMO_IMAGES_DIR = Path("demo/images")
DEMO_OUTPUT_DIR = Path("demo/output")
DEMO_SESSIONS_DIR = Path("demo/sessions")
DEMO_HISTORY_DIR = Path("demo/history")
DEMO_WEIGHTS = Path("demo/model") / f"{DEFAULT_VIDEO_WEIGHTS.parent.parent.name}.pt"
"""A copy handed out with the demo, named after its run so the detector version (which
`objhist_detection.detect` takes from the run's folder or else the file name) stays the same."""
WEB_APP_DIR = Path("apps/web")
HISTORY_FILENAME = "history.sqlite"
PRESET_FILENAME = "preset.toml"
SERVICE_ENV_FILENAME = "service.env"
DETECTIONS_DIRNAME = "detections"
COUNT_TRACKER_VERSION = "class-count-v1"
"""The counting run the page and the assistant read (ADR 0007); the moves run sits beside it."""
CHANGE_WORDS = {"added": "put down", "removed": "taken away"}

STEP_TIMEOUT_SECONDS = 2 * 60 * 60
"""Generous: the detector on a CPU takes a few seconds a photo."""
HOST = "127.0.0.1"
SERVICE_PORT = 8000
WEB_PORT = 3000
"""The ports `make service` and `make dev-web` use. Next.js runs one dev server per project, so
the demo's web page cannot run beside another one on other ports."""
PAGE_URL = f"http://{HOST}:{WEB_PORT}/app"
SERVER_START_TIMEOUT_SECONDS = 180
"""The web app's first compile can take a minute."""
READY_POLL_SECONDS = 1.0
REQUEST_TIMEOUT_SECONDS = 5.0


class DemoError(Exception):
    """A step failed or an input is missing; the message says what to do."""


def default_weights() -> Path:
    """The demo's copy of the best weights when present, else the training run's file."""
    return DEMO_WEIGHTS if DEMO_WEIGHTS.is_file() else DEFAULT_VIDEO_WEIGHTS


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--weights",
        type=Path,
        help=f"detector weights (default: {DEMO_WEIGHTS.as_posix()}, else the best run's)",
    )
    parser.add_argument(
        "--device",
        default="auto",
        help="'auto' (CUDA, then Apple GPU, then CPU), a CUDA device index, 'mps' or 'cpu'",
    )
    parser.add_argument("--no-web", action="store_true", help="stop after printing the history")
    parser.add_argument(
        "--no-browser", action="store_true", help="start the web page but do not open it"
    )
    return parser


# --- Inputs and the pipeline commands ------------------------------------------------------


def find_sessions(sessions_dir: Path) -> list[str]:
    if not sessions_dir.is_dir():
        raise DemoError(
            f"{sessions_dir.as_posix()}/ does not exist. Put one folder of photos per session "
            "there (see demo/README.md)."
        )
    found = sorted(path.name for path in sessions_dir.iterdir() if path.is_dir())
    if not found:
        raise DemoError(f"no session folders in {sessions_dir.as_posix()}/")
    return found


def clear_previous_demo(history_dir: Path) -> None:
    """Remove only the files an earlier run of this demo wrote into `history_dir`."""
    for name in (HISTORY_FILENAME, f"{HISTORY_FILENAME}-wal", f"{HISTORY_FILENAME}-shm"):
        (history_dir / name).unlink(missing_ok=True)
    for name in (PRESET_FILENAME, SERVICE_ENV_FILENAME):
        (history_dir / name).unlink(missing_ok=True)
    shutil.rmtree(history_dir / DETECTIONS_DIRNAME, ignore_errors=True)


def preview_arguments(images_dir: Path, weights: Path, out_dir: Path, device: str) -> list[str]:
    return [
        "objhist_detection.preview",
        str(images_dir),
        "--weights",
        str(weights),
        "--out-dir",
        str(out_dir),
        "--device",
        device,
        "--no-tiled",
    ]


def detect_arguments(
    sessions: Sequence[str], sessions_dir: Path, weights: Path, history_dir: Path, device: str
) -> list[str]:
    arguments = ["objhist_detection.detect", "--weights", str(weights)]
    for session in sessions:
        arguments += ["--session", session]
    arguments += ["--sequences-dir", str(sessions_dir)]
    arguments += ["--out-dir", str(history_dir / DETECTIONS_DIRNAME)]
    return [*arguments, "--device", device, "--no-tiled"]


def detector_version(history_dir: Path) -> str:
    """The detector version `detect` named its output folder after."""
    folders = [p.name for p in (history_dir / DETECTIONS_DIRNAME).iterdir() if p.is_dir()]
    if len(folders) != 1:
        raise DemoError(f"expected one detector output folder, found {folders}")
    return folders[0]


def import_arguments(history_dir: Path, version: str, history: Path) -> list[str]:
    """`import_detections` reads the session files in one folder, the detector's own."""
    detections = history_dir / DETECTIONS_DIRNAME / version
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
        'description = "Demo history built by objhist_service.full_demo"\n'
        f'tracker_version = "{COUNT_TRACKER_VERSION}"\n'
        f'detector_version = "{version}"\n'
        'run_choice = "latest"\n'
    )


def service_settings(history_dir: Path, sessions_dir: Path) -> dict[str, str]:
    """The history service's settings for the demo history; relative paths are taken from the
    repository root. The service looks for the photos of `video-...` sessions (frames from an
    uploaded video) in its video sessions folder and for all others in its sequences folder, so
    both point at the demo's sessions."""
    return {
        "OBJHIST_HISTORY_PATH": (history_dir / HISTORY_FILENAME).as_posix(),
        "OBJHIST_SEQUENCES_DIR": sessions_dir.as_posix(),
        "OBJHIST_VIDEO_SESSIONS_DIR": sessions_dir.as_posix(),
        "OBJHIST_ASSISTANT_PRESET": (history_dir / PRESET_FILENAME).as_posix(),
        "OBJHIST_THUMBNAIL_DIR": (history_dir / "thumbnails").as_posix(),
    }


def web_command(pnpm: str) -> list[str]:
    """`pnpm dev` passes the extra arguments on to `next dev`."""
    return [pnpm, "--filter", "@objhist/web", "dev", "--port", str(WEB_PORT)]


def web_environment(base: Mapping[str, str]) -> dict[str, str]:
    """The web app finds the history service through `OBJHIST_API_URL`; the demo's service
    wins over another address set for everyday use."""
    return {**base, "OBJHIST_API_URL": f"http://{HOST}:{SERVICE_PORT}"}


def service_environment(base: Mapping[str, str], settings: Mapping[str, str]) -> dict[str, str]:
    """The demo's settings win over the same names already in the environment, such as those
    `uv run` loaded from a `.env` file (`UV_ENV_FILE`)."""
    return {**base, **settings}


# --- The recorded history as text ----------------------------------------------------------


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
    moves_text = "moves not recorded" if moves is None else f"{_number_of(moves, 'move')}"
    return [
        (
            f"Session {session_id}: {summary.photo_count} photos on {first:%B} {first.day}, "
            f"{_clock(first)} to {_clock(last)} (UTC{zone[:3]}:{zone[3:]})"
        ),
        f"  at the first photo: {_counts_text(at_start)}",
        *(_change_line(change) for change in later),
        f"  at the last photo: {_counts_text(final)}",
        f"  {_number_of(len(later), 'change')}; {moves_text} on the counter",
    ]


# --- Running the steps ---------------------------------------------------------------------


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


def _read_history(history_dir: Path) -> HistoryReader:
    connection = open_history_readonly(history_dir / HISTORY_FILENAME)
    resolved = resolve_preset(connection, load_preset(str(history_dir / PRESET_FILENAME)))
    return HistoryReader(connection, resolved)


def record_history(weights: Path, device: str) -> list[str]:
    """Steps 1 to 5; returns the lines of step 6, the recorded history."""
    sessions = find_sessions(DEMO_SESSIONS_DIR)
    if not DEMO_IMAGES_DIR.is_dir():
        raise DemoError(f"{DEMO_IMAGES_DIR.as_posix()}/ does not exist (see demo/README.md)")
    clear_previous_demo(DEMO_HISTORY_DIR)
    DEMO_HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    history = DEMO_HISTORY_DIR / HISTORY_FILENAME
    _run(
        f"1. The detector on the photos in {DEMO_IMAGES_DIR.as_posix()}/",
        preview_arguments(DEMO_IMAGES_DIR, weights, DEMO_OUTPUT_DIR, device),
    )
    _run(
        f"2. The detector on every photo of {', '.join(sessions)}",
        detect_arguments(sessions, DEMO_SESSIONS_DIR, weights, DEMO_HISTORY_DIR, device),
    )
    version = detector_version(DEMO_HISTORY_DIR)
    _run(
        "3. Saving the detections in a new history",
        import_arguments(DEMO_HISTORY_DIR, version, history),
    )
    _run(
        "4. Counting what was put down and taken away",
        count_arguments(sessions, version, history, moves=False),
    )
    _run("5. Finding what moved", count_arguments(sessions, version, history, moves=True))
    (DEMO_HISTORY_DIR / PRESET_FILENAME).write_text(preset_text(version), encoding="utf-8")
    settings = service_settings(DEMO_HISTORY_DIR, DEMO_SESSIONS_DIR)
    (DEMO_HISTORY_DIR / SERVICE_ENV_FILENAME).write_text(
        "".join(f"{name}={value}\n" for name, value in settings.items()), encoding="utf-8"
    )
    reader = _read_history(DEMO_HISTORY_DIR)
    lines = ["", "== 6. The recorded history"]
    for session in sessions:
        lines += describe_session(reader, session)
    return lines


# --- Step 7: the web page ------------------------------------------------------------------


def _port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(1)
        return probe.connect_ex((HOST, port)) == 0


def _answers(url: str) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=REQUEST_TIMEOUT_SECONDS) as response:
            return response.status == 200
    except (urllib.error.URLError, OSError):
        return False


def _start(arguments: list[str], environment: Mapping[str, str]) -> subprocess.Popen[bytes]:
    if sys.platform == "win32":
        # Its own process group, so Ctrl+C reaches only this demo, which stops the servers
        # itself (pnpm would otherwise stop to ask "Terminate batch job?").
        return subprocess.Popen(
            arguments, env=dict(environment), creationflags=subprocess.CREATE_NEW_PROCESS_GROUP
        )
    return subprocess.Popen(arguments, env=dict(environment), start_new_session=True)


def _stop(process: subprocess.Popen[bytes]) -> None:
    """Stop the process and everything it started (pnpm starts Next.js as a child)."""
    if process.poll() is not None:
        return
    if sys.platform == "win32":
        subprocess.run(
            ["taskkill", "/PID", str(process.pid), "/T", "/F"],
            check=False,
            capture_output=True,
            timeout=REQUEST_TIMEOUT_SECONDS * 6,
        )
    else:
        os.killpg(process.pid, signal.SIGTERM)
    try:
        process.wait(timeout=REQUEST_TIMEOUT_SECONDS * 2)
    except subprocess.TimeoutExpired:
        process.kill()


def _wait_until_ready(process: subprocess.Popen[bytes], url: str, what: str) -> None:
    deadline = time.monotonic() + SERVER_START_TIMEOUT_SECONDS
    while not _answers(url):
        if process.poll() is not None:
            raise DemoError(f"the {what} stopped while starting; see its output above")
        if time.monotonic() > deadline:
            raise DemoError(f"the {what} did not start within {SERVER_START_TIMEOUT_SECONDS} s")
        time.sleep(READY_POLL_SECONDS)


def _stop_on_signal(_signum: int, _frame: FrameType | None) -> None:
    raise KeyboardInterrupt


def web_problem() -> str | None:
    """Why the web page cannot start here, or None."""
    if shutil.which("pnpm") is None:
        return "pnpm is not installed (see demo/README.md)"
    busy = [str(port) for port in (SERVICE_PORT, WEB_PORT) if _port_in_use(port)]
    if busy:
        return (
            f"something already runs on port {' and '.join(busy)}, probably the app itself. "
            "Stop it and run the demo again (only one web app can run at a time), or open the "
            "history by hand as demo/README.md describes"
        )
    return None


def install_web_packages(pnpm: str) -> None:
    """On the first run, install the web app's packages at the versions in the lockfile, so the
    whole demo is one command."""
    if (WEB_APP_DIR / "node_modules").is_dir():
        return
    print("\n== 7a. Installing the web app's packages (first run only)", flush=True)
    try:
        completed = subprocess.run(
            [pnpm, "install", "--frozen-lockfile"], check=False, timeout=STEP_TIMEOUT_SECONDS
        )
    except subprocess.TimeoutExpired as error:
        raise DemoError("pnpm install took too long") from error
    if completed.returncode != 0:
        raise DemoError(f"pnpm install failed (exit code {completed.returncode}); see above")


def serve_web_page(*, open_browser: bool) -> None:
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        raise DemoError("pnpm is not installed")
    install_web_packages(pnpm)
    settings = service_settings(DEMO_HISTORY_DIR, DEMO_SESSIONS_DIR)
    print("\n== 7. Starting the history service and the web page", flush=True)
    service = _start(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "--factory",
            "objhist_service.main:create_app",
            "--host",
            HOST,
            "--port",
            str(SERVICE_PORT),
        ],
        service_environment(os.environ, settings),
    )
    web: subprocess.Popen[bytes] | None = None
    # A closed window or `kill` stops the servers too, not only Ctrl+C.
    signal.signal(signal.SIGTERM, _stop_on_signal)
    if sys.platform == "win32":
        signal.signal(signal.SIGBREAK, _stop_on_signal)
    try:
        _wait_until_ready(service, f"http://{HOST}:{SERVICE_PORT}/health", "history service")
        web = _start(web_command(pnpm), web_environment(os.environ))
        _wait_until_ready(web, PAGE_URL, "web app")
        print(f"\nThe web page is ready: {PAGE_URL}  (Ctrl+C stops it)", flush=True)
        if open_browser:
            webbrowser.open(PAGE_URL)
        while service.poll() is None and web.poll() is None:
            time.sleep(READY_POLL_SECONDS)
        print("a server stopped; stopping the demo", file=sys.stderr)
    except KeyboardInterrupt:
        print("\nStopping the web page and the history service.")
    finally:
        if web is not None:
            _stop(web)
        _stop(service)


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    weights: Path = args.weights or default_weights()
    try:
        if not weights.is_file():
            raise DemoError(
                f"weights not found at {weights}. Copy the trained best.pt to "
                f"{DEMO_WEIGHTS.as_posix()}, or pass --weights <path to best.pt>."
            )
        lines = record_history(weights, args.device)
    except (DemoError, OSError, HistoryReaderError, PresetError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print("\n".join(lines))
    if args.no_web:
        return 0
    problem = web_problem()
    if problem is not None:
        print(f"\nThe history is recorded, but the web page was not started: {problem}.")
        return 1
    try:
        serve_web_page(open_browser=not args.no_browser)
    except DemoError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
