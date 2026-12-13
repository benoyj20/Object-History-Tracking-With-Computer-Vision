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
   one 1280 px pass with overlapping boxes merged. It writes the boxes as a JSON file.
3. One photo of the session as the detector saw it: a boxed copy in
   `demo/output/<session>/`, and that photo's boxes from the JSON file as a table.
4. `objhist_tracking.import_detections` saves the detections in a new SQLite history.
5. The counting tracker (`objhist_tracking.count_session`) records what was put down and taken
   away.
6. A second tracker run records what moved.
7. It prints each session's history: what was there at the first photo, every change as the
   interval between the last photo before it and the first photo after it (the photos are
   snapshots, so the exact moment is not known), and the counts at the last photo.
8. Recorded answers from the assistant on this history (`demo/recorded-answers.json`), so its
   answers show even without a Claude key.
9. It starts the history service on the new history and the web app, and opens
   http://127.0.0.1:3000/app. Ctrl+C stops both. `--no-web` ends after step 8.

Everything it writes goes to `demo/output/` and `demo/history/`, replacing an earlier run's
files. `demo/history/service.env` holds the service settings, to start it by hand with
`uv run --env-file demo/history/service.env uvicorn --factory objhist_service.main:create_app`.
"""

import argparse
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import textwrap
import time
import urllib.error
import urllib.request
import webbrowser
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from types import FrameType
from typing import TextIO

from objhist_assistant.history_reader import (
    CountChange,
    HistoryReader,
    HistoryReaderError,
    open_history_readonly,
)
from objhist_assistant.presets import PresetError, load_preset, resolve_preset
from objhist_core import BoundingBox, FrameDetections, SessionDetections
from objhist_service.demo_console import BOLD, CYAN, GREEN, INDENT, TEXT_WIDTH, Console, indented
from objhist_service.settings import DEFAULT_VIDEO_WEIGHTS

DEMO_IMAGES_DIR = Path("demo/images")
DEMO_OUTPUT_DIR = Path("demo/output")
DEMO_SESSIONS_DIR = Path("demo/sessions")
DEMO_HISTORY_DIR = Path("demo/history")
RECORDED_ANSWERS = Path("demo/recorded-answers.json")
"""Real answers from the assistant on the demo history, each the service's full /ask response,
recorded with a Claude key so the demo can show them on a machine without one."""
DEMO_WEIGHTS = Path("demo/model") / f"{DEFAULT_VIDEO_WEIGHTS.parent.parent.name}.pt"
"""A copy handed out with the demo, named after its run so the detector version (which
`objhist_detection.detect` takes from the run's folder or else the file name) stays the same."""
WEB_APP_DIR = Path("apps/web")
HISTORY_FILENAME = "history.sqlite"
PRESET_FILENAME = "preset.toml"
SERVICE_ENV_FILENAME = "service.env"
DETECTIONS_DIRNAME = "detections"
LOGS_DIRNAME = "logs"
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


def preview_arguments(photos: Path, weights: Path, out_dir: Path, device: str) -> list[str]:
    """`preview` on a photo or a folder of photos: boxed copies and `detections.json`."""
    return [
        "objhist_detection.preview",
        str(photos),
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


def _number_of(count: int, word: str, plural: str | None = None) -> str:
    return f"{count} {word}" if count == 1 else f"{count} {plural or word + 's'}"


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


def first_frame(detections_file: Path) -> FrameDetections:
    """The first photo of a session, from the detector's JSON file."""
    session = SessionDetections.model_validate_json(detections_file.read_text(encoding="utf-8"))
    return session.frames[0]


def _where(box: BoundingBox, width_px: int, height_px: int) -> str:
    """Where the box's centre is in the photo, in thirds: "top left", "centre", ..."""
    across = (box.x_min + box.x_max) / 2 / width_px
    down = (box.y_min + box.y_max) / 2 / height_px
    column = "left" if across < 1 / 3 else "right" if across > 2 / 3 else "centre"
    row = "top" if down < 1 / 3 else "bottom" if down > 2 / 3 else "middle"
    if row == "middle":
        return column
    return row if column == "centre" else f"{row} {column}"


def describe_frame(frame: FrameDetections) -> list[str]:
    """A photo's boxes as a table, the same content as its entry in the JSON file."""
    count = _number_of(len(frame.detections), "object")
    lines = [
        (
            f"{frame.frame_id}, taken {_clock(frame.captured_at)}, "
            f"{frame.image_width_px} x {frame.image_height_px} px: {count} found"
        ),
        f"  {'class':<7}{'confidence':>11}  {'where':<14}box in pixels (left, top) to (right, bottom)",
    ]
    for detection in sorted(frame.detections, key=lambda d: (d.class_name, d.box.x_min)):
        box = detection.box
        where = _where(box, frame.image_width_px, frame.image_height_px)
        lines.append(
            f"  {detection.class_name:<7}{detection.confidence:>11.2f}  {where:<14}"
            f"({box.x_min:.0f}, {box.y_min:.0f}) to ({box.x_max:.0f}, {box.y_max:.0f})"
        )
    return lines


# --- Running the steps ---------------------------------------------------------------------

INTRO = """\
Object history demo
-------------------
This runs the whole system on the files in demo/, one step at a time:
  1-3  the trained detector finds the objects in photos and draws a box around each
  4-7  a real session, still photos from a phone video, is recorded as an object history
  8    recorded answers from the assistant about that history
  9    the web page opens on that history in your browser
It takes about a minute with an NVIDIA GPU and a few minutes on a CPU.
Press Ctrl+C at any time to stop."""
PHOTO_SUFFIXES = (".jpg", ".jpeg", ".png")


@dataclass(frozen=True)
class RecordedDemo:
    """What steps 1 to 7 made, for the web page's instructions."""

    history_lines: list[str]
    photo_count: int
    change_count: int
    detector_version: str


def _child_environment() -> dict[str, str]:
    """The commands write UTF-8 even into a pipe on Windows, so their output can be shown."""
    return {**os.environ, "PYTHONIOENCODING": "utf-8"}


def _run(
    console: Console,
    title: str,
    description: str,
    result: str,
    module_arguments: list[str],
    working: str,
) -> None:
    """One of the project's commands as a step: what it does and what its result shows, a
    spinner while it works, then its output."""
    console.heading(title, description, result)
    with console.spinner(working) as spinner:
        try:
            completed = subprocess.run(
                [sys.executable, "-m", *module_arguments],
                check=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=_child_environment(),
                timeout=STEP_TIMEOUT_SECONDS,
            )
        except subprocess.TimeoutExpired as error:
            raise DemoError(f"{title} took longer than {STEP_TIMEOUT_SECONDS} s") from error
        seconds = spinner.elapsed_seconds
    output = (completed.stdout + completed.stderr).strip()
    if output:
        console.print(indented(output))
    if completed.returncode != 0:
        raise DemoError(f"{title} failed (exit code {completed.returncode}); its output is above")
    console.done(seconds)


def _photo_count(folder: Path) -> int:
    return sum(1 for path in folder.iterdir() if path.suffix.lower() in PHOTO_SUFFIXES)


def _read_history(history_dir: Path) -> HistoryReader:
    connection = open_history_readonly(history_dir / HISTORY_FILENAME)
    resolved = resolve_preset(connection, load_preset(str(history_dir / PRESET_FILENAME)))
    return HistoryReader(connection, resolved)


def show_session_photo(
    console: Console, session: str, version: str, weights: Path, device: str
) -> None:
    """Step 3: the session's first photo with its boxes drawn, and its boxes from step 2's JSON
    file as a table. The drawing runs the same detector with the same settings again."""
    detections_file = DEMO_HISTORY_DIR / DETECTIONS_DIRNAME / version / f"{session}.json"
    frame = first_frame(detections_file)
    out_dir = DEMO_OUTPUT_DIR / session
    _run(
        console,
        "3. One photo of the session, as the detector saw it",
        "To show what that JSON file holds, the detector draws its boxes on the session's "
        f"first photo again (saved in {out_dir.as_posix()}/).",
        "the detector's line for this photo, then the same photo's boxes read from the JSON "
        "file as a table: what each object is, how sure the detector is (1.00 is certain), "
        "where it is in the photo (in thirds: top, middle, bottom; left, centre, right), and "
        "its box in pixels from the photo's top left corner.",
        preview_arguments(DEMO_SESSIONS_DIR / frame.frame_id, weights, out_dir, device),
        "Drawing the boxes on one photo",
    )
    console.print()
    console.print(console.style(f"{INDENT}Its boxes as saved for the history:", BOLD))
    console.print(indented("\n".join(describe_frame(frame))))


def record_history(console: Console, weights: Path, device: str) -> RecordedDemo:
    """Steps 1 to 7."""
    sessions = find_sessions(DEMO_SESSIONS_DIR)
    if not DEMO_IMAGES_DIR.is_dir():
        raise DemoError(f"{DEMO_IMAGES_DIR.as_posix()}/ does not exist (see demo/README.md)")
    clear_previous_demo(DEMO_HISTORY_DIR)
    DEMO_HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    history = DEMO_HISTORY_DIR / HISTORY_FILENAME
    image_count = _photo_count(DEMO_IMAGES_DIR)
    _run(
        console,
        "1. The detector on the photos in demo/images/",
        f"The trained YOLO26s model looks at {_number_of(image_count, 'photo')}, one from each "
        "of three kitchens, and finds the cups, glasses, plates, forks, knives and spoons. "
        "Copies with a box drawn around each object go to demo/output/.",
        "which device the model runs on, then one line per photo: its name and each object "
        "found, with how sure the detector is (1.00 is certain).",
        preview_arguments(DEMO_IMAGES_DIR, weights, DEMO_OUTPUT_DIR, device),
        f"Finding objects in {_number_of(image_count, 'photo')}",
    )
    session_photos = sum(_photo_count(DEMO_SESSIONS_DIR / session) for session in sessions)
    _run(
        console,
        "2. The detector on every photo of the session",
        f"The same model looks at all {session_photos} photos of {', '.join(sessions)}: still "
        "photos picked from a phone video recorded after the model was trained, so it never "
        "saw them. It runs the way the object history uses it, one pass over each photo at "
        "1280 px, and writes every box to a JSON file that the next steps read.",
        "the session, how many photos it read, how many boxes it found in all, and the JSON "
        "file it wrote.",
        detect_arguments(sessions, DEMO_SESSIONS_DIR, weights, DEMO_HISTORY_DIR, device),
        f"Finding objects in {session_photos} photos",
    )
    version = detector_version(DEMO_HISTORY_DIR)
    show_session_photo(console, sessions[0], version, weights, device)
    _run(
        console,
        "4. Saving the detections in a new history",
        "The photos' capture times and their boxes go into a new SQLite file, "
        f"{history.as_posix()}, which the tracker, the web page and the assistant read.",
        "the session saved, with its number of photos and boxes, and the history file.",
        import_arguments(DEMO_HISTORY_DIR, version, history),
        "Saving",
    )
    _run(
        console,
        "5. Counting what was put down and taken away",
        "The tracker counts each kind of object photo by photo and records each thing put "
        "down or taken away, with the two photos it happened between.",
        "the tracker run: what was on the counter at the first photo (start), how many things "
        "were then put down (added) and taken away (removed), and what was there at the last "
        "photo (end).",
        count_arguments(sessions, version, history, moves=False),
        "Counting",
    )
    _run(
        console,
        "6. Finding what moved",
        "A second tracker run compares where each object stands from photo to photo and "
        "records the ones that moved on the counter.",
        "the same counts as step 5, plus how many objects moved.",
        count_arguments(sessions, version, history, moves=True),
        "Comparing positions",
    )
    (DEMO_HISTORY_DIR / PRESET_FILENAME).write_text(preset_text(version), encoding="utf-8")
    settings = service_settings(DEMO_HISTORY_DIR, DEMO_SESSIONS_DIR)
    (DEMO_HISTORY_DIR / SERVICE_ENV_FILENAME).write_text(
        "".join(f"{name}={value}\n" for name, value in settings.items()), encoding="utf-8"
    )
    reader = _read_history(DEMO_HISTORY_DIR)
    lines: list[str] = []
    change_count = 0
    for session in sessions:
        lines += describe_session(reader, session)
        change_count += sum(
            1
            for change in reader.class_events(session_id=session, limit=10_000).events
            if change.change != "present_at_first_photo"
        )
    return RecordedDemo(lines, session_photos, change_count, version)


def print_history(console: Console, recorded: RecordedDemo, sessions_dir: Path) -> None:
    console.heading(
        "7. The recorded history",
        "What the history now holds. The photos are snapshots a few seconds apart, so each "
        "change is shown as the time between the last photo before it and the first photo "
        "after it, not as one exact moment.",
        "for each session, its photos and time span, what was on the counter at the first "
        "photo, every change (what was put down or taken away, between which times, and the "
        "count before -> after), what was there at the last photo, and the number of changes "
        "and moves.",
    )
    console.print(indented("\n".join(recorded.history_lines)))
    sessions = sorted(path.name for path in sessions_dir.iterdir() if path.is_dir())
    console.print()
    console.print(console.style(f"{INDENT}Files to look at:", BOLD))
    rows = [
        ("demo/output/", "the photos from step 1 with their boxes drawn"),
        *((f"demo/output/{s}/", "the session photo from step 3 with its boxes") for s in sessions),
        (f"{(DEMO_HISTORY_DIR / HISTORY_FILENAME).as_posix()}", "the recorded history"),
    ]
    width = max(len(path) for path, _ in rows) + 2
    for path, what in rows:
        console.print(f"{INDENT}   {path:<{width}}{what}")


# --- Step 8: recorded answers from the assistant ------------------------------------------


def _lookup_text(evidence: dict[str, object]) -> str:
    arguments = evidence.get("arguments")
    given = (
        [f"{name} {value}" for name, value in arguments.items() if value is not None]
        if isinstance(arguments, dict)
        else []
    )
    return f"{evidence.get('tool')} ({', '.join(given)})" if given else str(evidence.get("tool"))


def recorded_answer_lines(recorded: dict[str, object], current_detector: str) -> list[str]:
    """The recorded questions and answers as text, with what each answer looked up and how
    many of its times and counts the answer check found in those lookups."""
    answers = recorded.get("answers")
    if not isinstance(answers, list) or not answers:
        raise DemoError(f"{RECORDED_ANSWERS} holds no answers")
    lines: list[str] = []
    for entry in answers:
        response = entry["response"]
        detector = response["data"]["detector_version"]
        if detector != current_detector:
            raise DemoError(
                f"{RECORDED_ANSWERS} was recorded with detector {detector}, not this history's "
                f"{current_detector}"
            )
        claims = response["check"]["claims"]
        found = sum(1 for claim in claims if claim["status"] == "supported")
        lookups = list(dict.fromkeys(_lookup_text(e) for e in response["evidence"]))
        lines.append(f"Q: {entry['question']}")
        for paragraph in response["text"].splitlines():
            wrapped = textwrap.wrap(paragraph, TEXT_WIDTH - 8) or [""]
            lines += [f"   {line}" for line in wrapped]
        lines.append(f"   Looked up: {'; '.join(lookups)}")
        lines.append(
            f"   Check: {found} of {_number_of(len(claims), 'time or count', 'times and counts')}"
            " found in the lookups"
        )
        lines.append("")
    first = answers[0]["response"]
    lines.append(
        f"Recorded {str(recorded.get('recorded_at', ''))[:10]} with {first['model']} "
        f"({first['prompt_version']}) on this same history."
    )
    return lines


def print_recorded_answers(console: Console, current_detector: str) -> None:
    console.heading(
        "8. The assistant, in recorded answers",
        "The assistant answers questions about the history in plain words. It looks things up "
        "with read-only queries of the history, writes the answer from what they returned, and "
        "a check then looks for every time and count of the answer in those lookups. These "
        "answers were recorded with Claude on this same history, so they show without a "
        "Claude key; the Ask tab on the web page answers live when a key is set.",
        "each question, the answer, the lookups it made, and how many of its times and counts "
        "the check found in them.",
    )
    if not RECORDED_ANSWERS.is_file():
        console.print(f"{INDENT}(skipped: {RECORDED_ANSWERS.as_posix()} is not here)")
        return
    try:
        recorded = json.loads(RECORDED_ANSWERS.read_text(encoding="utf-8"))
        lines = recorded_answer_lines(recorded, current_detector)
    except (ValueError, KeyError, TypeError, DemoError) as error:
        console.print(f"{INDENT}(skipped: {error})")
        return
    console.print(indented("\n".join(lines)))


# --- Step 9: the web page ------------------------------------------------------------------

LOG_TAIL_LINES = 15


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


def _start(
    arguments: list[str], environment: Mapping[str, str], log: TextIO
) -> subprocess.Popen[bytes]:
    """Start a server with its output going to `log`, so the terminal stays readable."""
    if sys.platform == "win32":
        # Its own process group, so Ctrl+C reaches only this demo, which stops the servers
        # itself (pnpm would otherwise stop to ask "Terminate batch job?").
        return subprocess.Popen(
            arguments,
            env=dict(environment),
            stdout=log,
            stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP,
        )
    return subprocess.Popen(
        arguments,
        env=dict(environment),
        stdout=log,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )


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


def _log_tail(path: Path) -> str:
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    return indented("\n".join(lines[-LOG_TAIL_LINES:])) if lines else f"{INDENT}(empty)"


def _wait_until_ready(
    console: Console,
    process: subprocess.Popen[bytes],
    url: str,
    what: str,
    working: str,
    log_path: Path,
) -> None:
    deadline = time.monotonic() + SERVER_START_TIMEOUT_SECONDS
    with console.spinner(working):
        while not _answers(url):
            if process.poll() is not None or time.monotonic() > deadline:
                stopped = process.poll() is not None
                problem = "stopped while starting" if stopped else "did not start in time"
                raise DemoError(
                    f"the {what} {problem}. The end of its log, {log_path.as_posix()}:\n"
                    f"{_log_tail(log_path)}"
                )
            time.sleep(READY_POLL_SECONDS)


def _assistant_configured() -> bool:
    """Whether the service can reach Claude, from its health check."""
    url = f"http://{HOST}:{SERVICE_PORT}/health"
    try:
        with urllib.request.urlopen(url, timeout=REQUEST_TIMEOUT_SECONDS) as response:
            health = json.loads(response.read())
    except (urllib.error.URLError, OSError, ValueError):
        return False
    assistant = health.get("assistant") if isinstance(health, dict) else None
    return isinstance(assistant, dict) and assistant.get("configured") is True


def ready_instructions(
    recorded: RecordedDemo, *, opened: bool, assistant_configured: bool
) -> list[str]:
    """What to do on the page, printed once it is ready."""
    where = "opened in your browser" if opened else "open it in your browser"
    ask = (
        'Ask tab: ask a question such as "When was the plate taken away?" The answer comes '
        "from the recorded history, with the photos it rests on."
        if assistant_configured
        else "Ask tab: needs a Claude key, so here it says the assistant is not configured "
        "(step 8 shows recorded answers instead). To ask your own questions, put "
        "ANTHROPIC_API_KEY=... in a .env file in the repository folder and reload the page: "
        "the service checks for the key again, so the demo keeps running."
    )
    tips = [
        (
            f"Step through the {recorded.photo_count} photos with the Left and Right arrow "
            "keys; the boxes on each photo are the detector's."
        ),
        (
            f"Changes tab: the {_number_of(recorded.change_count, 'change')}, each with the "
            "two photo times it happened between."
        ),
        "Compare tab: pick any two photos to see the counts, changes and moves between them.",
        ask,
    ]
    lines = [f"The web page is ready: {PAGE_URL}  ({where})", "", "What to try there:"]
    for tip in tips:
        wrapped = textwrap.wrap(tip, TEXT_WIDTH - 8)
        lines.append(f"  - {wrapped[0]}")
        lines += [f"    {line}" for line in wrapped[1:]]
    lines += [
        "",
        f"Server logs: {(DEMO_HISTORY_DIR / LOGS_DIRNAME).as_posix()}/",
        "Press Ctrl+C here to stop the web page and the history service.",
    ]
    return lines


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


def install_web_packages(console: Console, pnpm: str) -> None:
    """On the first run, install the web app's packages at the versions in the lockfile, so the
    whole demo is one command."""
    if (WEB_APP_DIR / "node_modules").is_dir():
        return
    with console.spinner("Installing the web app's packages (first run only, about a minute)"):
        try:
            completed = subprocess.run(
                [pnpm, "install", "--frozen-lockfile"],
                check=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=STEP_TIMEOUT_SECONDS,
            )
        except subprocess.TimeoutExpired as error:
            raise DemoError("pnpm install took too long") from error
    output = (completed.stdout + completed.stderr).strip()
    if completed.returncode != 0:
        raise DemoError(f"pnpm install failed (exit code {completed.returncode}):\n{output}")
    console.print(indented("\n".join(output.splitlines()[-2:])))


def serve_web_page(console: Console, recorded: RecordedDemo, *, open_browser: bool) -> None:
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        raise DemoError("pnpm is not installed")
    logs = DEMO_HISTORY_DIR / LOGS_DIRNAME
    console.heading(
        "9. The web page",
        "The history service (FastAPI) serves the recorded history and the web app (Next.js) "
        f"shows it. Their logs go to {logs.as_posix()}/ rather than this window.",
        "the link to open and what to try on the page.",
    )
    install_web_packages(console, pnpm)
    logs.mkdir(parents=True, exist_ok=True)
    settings = service_settings(DEMO_HISTORY_DIR, DEMO_SESSIONS_DIR)
    service_log_path, web_log_path = logs / "service.log", logs / "web.log"
    with (
        service_log_path.open("w", encoding="utf-8") as service_log,
        web_log_path.open("w", encoding="utf-8") as web_log,
    ):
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
            service_log,
        )
        web: subprocess.Popen[bytes] | None = None
        # A closed window or `kill` stops the servers too, not only Ctrl+C.
        signal.signal(signal.SIGTERM, _stop_on_signal)
        if sys.platform == "win32":
            signal.signal(signal.SIGBREAK, _stop_on_signal)
        try:
            _wait_until_ready(
                console,
                service,
                f"http://{HOST}:{SERVICE_PORT}/health",
                "history service",
                "Starting the history service",
                service_log_path,
            )
            web = _start(web_command(pnpm), web_environment(os.environ), web_log)
            _wait_until_ready(
                console,
                web,
                PAGE_URL,
                "web app",
                "Starting the web app (its first start builds the page, up to a minute)",
                web_log_path,
            )
            if open_browser:
                webbrowser.open(PAGE_URL)
            instructions = ready_instructions(
                recorded, opened=open_browser, assistant_configured=_assistant_configured()
            )
            console.print()
            console.print(console.style(instructions[0], BOLD, GREEN))
            console.print("\n".join(instructions[1:]))
            with console.spinner("Running. Press Ctrl+C to stop"):
                while service.poll() is None and web.poll() is None:
                    time.sleep(READY_POLL_SECONDS)
            console.error(f"a server stopped, so the demo stops too; see {logs.as_posix()}/")
        except KeyboardInterrupt:
            console.print("\nStopping the web page and the history service.")
        finally:
            if web is not None:
                _stop(web)
            _stop(service)


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    weights: Path = args.weights or default_weights()
    console = Console()
    title, *rest = INTRO.splitlines()
    console.print(console.style(title, BOLD, CYAN))
    console.print("\n".join(rest))
    try:
        if not weights.is_file():
            raise DemoError(
                f"weights not found at {weights}. Copy the trained best.pt to "
                f"{DEMO_WEIGHTS.as_posix()}, or pass --weights <path to best.pt>."
            )
        recorded = record_history(console, weights, args.device)
    except (DemoError, OSError, HistoryReaderError, PresetError) as error:
        console.print()
        console.error(str(error))
        return 1
    except KeyboardInterrupt:
        console.print("\nStopped.")
        return 1
    print_history(console, recorded, DEMO_SESSIONS_DIR)
    print_recorded_answers(console, recorded.detector_version)
    if args.no_web:
        return 0
    problem = web_problem()
    if problem is not None:
        console.print()
        console.error(f"the history is recorded, but the web page was not started: {problem}.")
        return 1
    try:
        serve_web_page(console, recorded, open_browser=not args.no_browser)
    except DemoError as error:
        console.print()
        console.error(str(error))
        return 1
    console.print("Done.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
