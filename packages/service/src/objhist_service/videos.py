"""Turning an uploaded video into a history session, in the background.

An upload becomes a job. One background thread runs the pipeline's own command-line steps
one after another, each as its own process with a fixed argument list (no shell) and a
timeout, so the service never loads PyTorch and the GPU is free again when the detector
exits (docs/adr/0010-video-sessions-written-by-the-service.md):

1. `objhist_detection.video_frames`: still frames and `manifest.csv` (reports progress).
2. `objhist_detection.detect --no-tiled` with `OBJHIST_VIDEO_WEIGHTS`, checked to give the
   served preset's detector version.
3. A backup of the history, then `objhist_tracking.import_detections` and
   `objhist_tracking.count_session` for the served detector: once for the counts the
   assistant reads (`class-count-v1`), and once with `--moves` for where objects moved
   (`class-count-v2`, ADR 0012). A failure of the moves run does not fail the upload: the
   session is kept, and the page says its moves were not recorded.
4. The service reloads the history so the session appears without a restart, and gives the
   session the name sent with the upload, if any (session_names.py).

One job runs at a time. Jobs are kept in memory only; each job's folder under
`OBJHIST_UPLOADS_DIR` holds the video as sent and a log with every command's output, which
can name local paths and so never reaches the page.
"""

import dataclasses
import json
import logging
import os
import shutil
import sqlite3
import subprocess
import sys
import threading
import uuid
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Literal, Protocol, TextIO

from .session_names import SessionNames, SessionNamesError
from .settings import REPO_ROOT, ServiceSettings

MAX_VIDEO_BYTES = 4 * 1024**3
"""A few minutes of 4K phone video; longer recordings are refused by length anyway."""
VIDEO_MEDIA_TYPES = {"video/mp4": ".mp4", "video/quicktime": ".mov"}
"""What phones record. The extension only names the saved file."""
JOB_ID_PATTERN = r"^[0-9a-f]{32}$"
MAX_KEPT_JOBS = 50
"""Finished jobs are remembered for the page until this many newer ones exist."""

FRAMES_TIMEOUT_SECONDS = 30 * 60
DETECT_TIMEOUT_SECONDS = 60 * 60
HISTORY_STEP_TIMEOUT_SECONDS = 10 * 60

VideoStage = Literal["uploading", "finding_frames", "detecting", "saving", "done", "failed"]
StartTimeSource = Literal["apple-creationdate", "mvhd", "given"]
"""Where the video's start time came from (objhist_detection.video_frames)."""
START_TIME_SOURCES: tuple[StartTimeSource, ...] = ("apple-creationdate", "mvhd", "given")
FailureReason = Literal["start_time_missing"]
"""A failure the page can act on (VideoJobOut.failure_reason)."""
NO_START_TIME_EXIT_CODE = 3
"""`objhist_detection.video_frames` exits with this when the video does not say when it was
recorded (its `EXIT_NO_START_TIME`); the service runs it as a command, so the number is
repeated here rather than imported."""

_log = logging.getLogger(__name__)


class VideoBusyError(Exception):
    """Another video is being processed."""


@dataclass
class VideoJob:
    job_id: str
    filename: str
    created_at: datetime
    stage: VideoStage = "uploading"
    uploaded_bytes: int = 0
    seconds_read: int | None = None
    video_seconds: int | None = None
    session_id: str | None = None
    frame_count: int | None = None
    started_at: datetime | None = None
    start_time_source: StartTimeSource | None = None
    error: str | None = None
    failed_stage: VideoStage | None = None
    """The step that was running when the job failed."""
    failure_reason: FailureReason | None = None
    finished_at: datetime | None = None
    name: str | None = None
    """The session name sent with the upload, already cleaned."""
    name_error: str | None = None


@dataclass(frozen=True)
class ServedDetector:
    """The detector and threshold of the preset the page shows."""

    detector_version: str
    min_confidence: float | None


class CommandRunner(Protocol):
    def __call__(
        self,
        args: list[str],
        *,
        timeout_seconds: float,
        on_line: Callable[[str], None],
        log: TextIO,
    ) -> tuple[int, str]:
        """Run `args`, calling `on_line` with each stdout line; return the exit code and the
        last stderr line."""
        ...


def run_command(
    args: list[str],
    *,
    timeout_seconds: float,
    on_line: Callable[[str], None],
    log: TextIO,
) -> tuple[int, str]:
    """The real runner: a child process from the repository root, killed after the timeout.
    Its output is copied to the job log; stderr is read on its own thread so neither pipe can
    fill up and block the child."""
    log.write(f"$ {' '.join(args)}\n")
    log.flush()
    process = subprocess.Popen(
        args,
        cwd=REPO_ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        env={**os.environ, "PYTHONUNBUFFERED": "1"},
    )
    stderr_lines: list[str] = []

    def read_stderr() -> None:
        assert process.stderr is not None
        for line in process.stderr:
            stderr_lines.append(line.rstrip("\n"))
            log.write(f"stderr: {line}")

    reader = threading.Thread(target=read_stderr, daemon=True)
    reader.start()
    timed_out = threading.Event()

    def stop() -> None:
        timed_out.set()
        process.kill()

    timer = threading.Timer(timeout_seconds, stop)
    timer.start()
    try:
        assert process.stdout is not None
        for line in process.stdout:
            log.write(line)
            on_line(line.rstrip("\n"))
        code = process.wait()
    finally:
        timer.cancel()
        reader.join(timeout=5)
        log.flush()
    if timed_out.is_set():
        log.write(f"stopped after {timeout_seconds:.0f} s\n")
        return code or 1, f"error: it took longer than {timeout_seconds / 60:.0f} minutes"
    last = next((line for line in reversed(stderr_lines) if line.strip()), "")
    return code, last


class VideoJobs:
    """The jobs the page can ask about, and the one background worker."""

    def __init__(
        self,
        settings: ServiceSettings,
        served_detector: Callable[[], ServedDetector | None],
        on_history_changed: Callable[[], None],
        session_names: SessionNames,
        *,
        runner: CommandRunner = run_command,
        clock: Callable[[], datetime] = lambda: datetime.now().astimezone(),
        python: str = sys.executable,
    ) -> None:
        self._settings = settings
        self._served_detector = served_detector
        self._on_history_changed = on_history_changed
        self._session_names = session_names
        self._runner = runner
        self._clock = clock
        self._python = python
        self._lock = threading.Lock()
        self._jobs: OrderedDict[str, VideoJob] = OrderedDict()
        self._active: str | None = None
        self._worker: threading.Thread | None = None

    # --- What the routes call ------------------------------------------------------------

    def reserve(self, filename: str, name: str | None = None) -> VideoJob:
        """Claim the worker for a new upload, before its body is read. `name` (cleaned) is
        given to the session once it is in the history."""
        with self._lock:
            if self._active is not None:
                raise VideoBusyError
            job = VideoJob(uuid.uuid4().hex, filename, self._clock(), name=name)
            self._jobs[job.job_id] = job
            self._active = job.job_id
            while len(self._jobs) > MAX_KEPT_JOBS:
                oldest = next(iter(self._jobs))
                if oldest == self._active:
                    break
                self._jobs.pop(oldest)
            return dataclasses.replace(job)

    def job_dir(self, job_id: str) -> Path:
        return self._settings.resolved_uploads_dir / job_id

    def uploaded(self, job_id: str, size_bytes: int) -> None:
        self._update(job_id, uploaded_bytes=size_bytes)

    def upload_failed(self, job_id: str, reason: str) -> None:
        self._finish(job_id, error=reason)
        shutil.rmtree(self.job_dir(job_id), ignore_errors=True)

    def start(self, job_id: str, video: Path, started_at: datetime | None) -> None:
        """Process a fully uploaded video on the background thread."""
        self._update(job_id, stage="finding_frames")
        thread = threading.Thread(
            target=self._process,
            args=(job_id, video, started_at),
            name=f"video-{job_id[:8]}",
            daemon=True,
        )
        self._worker = thread
        thread.start()

    def wait_idle(self, timeout_seconds: float) -> bool:
        """Wait for the running job to finish; False if it is still running."""
        worker = self._worker
        if worker is not None:
            worker.join(timeout_seconds)
            return not worker.is_alive()
        return True

    def get(self, job_id: str) -> VideoJob | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return dataclasses.replace(job) if job is not None else None

    # --- The pipeline --------------------------------------------------------------------

    def _process(self, job_id: str, video: Path, started_at: datetime | None) -> None:
        log_path = self.job_dir(job_id) / "job.log"
        session_dir: Path | None = None
        detections: Path | None = None
        imported = False
        try:
            with log_path.open("a", encoding="utf-8") as log:
                served = self._served_detector()
                if served is None:
                    raise _StepFailed("The history is unavailable, so the video was not added.")
                session_id = self._find_frames(job_id, video, started_at, log)
                session_dir = self._settings.resolved_video_sessions_dir / session_id
                self._update(job_id, stage="detecting")
                detections = self._detect(session_id, served, log)
                self._update(job_id, stage="saving")
                self._backup_history(job_id)
                self._history_step(
                    "Saving the detections",
                    ["-m", "objhist_tracking.import_detections", str(detections)],
                    log,
                )
                imported = True
                count_args = ["-m", "objhist_tracking.count_session", session_id]
                count_args += ["--detector", served.detector_version]
                if served.min_confidence is not None:
                    count_args += ["--min-confidence", str(served.min_confidence)]
                self._history_step("Counting the objects", count_args, log)
                # A second run beside the first records moves (`class-count-v2`, ADR 0012),
                # lining the frames up from the counter. The preset still reads the first run's
                # counts, so the session's history is unchanged; the page reads the moves.
                moves_args = [*count_args, "--moves", "--sequences-dir"]
                moves_args.append(str(self._settings.resolved_video_sessions_dir))
                try:
                    self._history_step("Finding what moved", moves_args, log)
                except _StepFailed:
                    # The counts are saved; without this run the page says moves were not
                    # recorded for the session, so a failure here must not fail the upload.
                    log.write("moves were not recorded; the session is kept without them\n")
                    _log.warning("video job %s: moves were not recorded", job_id)
            self._on_history_changed()
            self._save_name(job_id, session_id)
            self._finish(job_id, stage="done")
        except _StepFailed as failure:
            if not imported:
                # Nothing is in the history yet: remove the frames and detections so the same
                # video can be uploaded again.
                for leftover in (session_dir, detections):
                    if leftover is not None and leftover.is_dir():
                        shutil.rmtree(leftover, ignore_errors=True)
                    elif leftover is not None:
                        leftover.unlink(missing_ok=True)
            self._finish(job_id, error=str(failure), failure_reason=failure.reason)
        except (OSError, ValueError, KeyError, sqlite3.Error, subprocess.SubprocessError):
            # Files, the history backup, the child processes or their result line. The job
            # must end as failed, or the worker would stay claimed and the page would wait.
            _log.exception("video job %s failed", job_id)
            self._finish(job_id, error=f"Something went wrong; see {self._log_hint(job_id)}.")

    def _find_frames(
        self, job_id: str, video: Path, started_at: datetime | None, log: TextIO
    ) -> str:
        args = [self._python, "-m", "objhist_detection.video_frames", str(video)]
        args += ["--out-dir", str(self._settings.resolved_video_sessions_dir)]
        if started_at is not None:
            args += ["--started-at", started_at.isoformat()]
        if self._settings.video_still_motion_share is not None:
            args += ["--still-motion-share", str(self._settings.video_still_motion_share)]
        result: dict[str, object] = {}

        def on_line(line: str) -> None:
            kind, _, rest = line.partition(" ")
            if kind == "progress":
                done, _, total = rest.partition(" ")
                if done.isdigit() and total.isdigit():
                    self._update(job_id, seconds_read=int(done), video_seconds=int(total))
            elif kind == "result":
                result.update(json.loads(rest))

        code, last_error = self._runner(
            args, timeout_seconds=FRAMES_TIMEOUT_SECONDS, on_line=on_line, log=log
        )
        if code != 0 or not result:
            # video_frames writes its own errors for people ("error: <what to do>").
            message = last_error.removeprefix("error: ").strip()
            raise _StepFailed(
                _sentence(message) if message else "Reading the video failed.",
                reason="start_time_missing"
                if code == NO_START_TIME_EXIT_CODE and started_at is None
                else None,
            )
        session_id = str(result["session_id"])
        source = next((s for s in START_TIME_SOURCES if s == result["start_time_source"]), None)
        if source is None:
            raise ValueError(f"unknown start time source {result['start_time_source']!r}")
        self._update(
            job_id,
            session_id=session_id,
            frame_count=int(str(result["frame_count"])),
            video_seconds=round(float(str(result["video_seconds"]))),
            started_at=datetime.fromisoformat(str(result["started_at"])),
            start_time_source=source,
        )
        return session_id

    def _detect(self, session_id: str, served: ServedDetector, log: TextIO) -> Path:
        settings = self._settings
        args = [self._python, "-m", "objhist_detection.detect"]
        args += ["--weights", str(settings.resolved_video_weights), "--session", session_id]
        args += ["--sequences-dir", str(settings.resolved_video_sessions_dir)]
        args += ["--out-dir", str(settings.resolved_video_detections_dir)]
        args += ["--device", settings.video_device, "--no-tiled"]
        code, _ = self._runner(
            args, timeout_seconds=DETECT_TIMEOUT_SECONDS, on_line=lambda _line: None, log=log
        )
        if code != 0:
            raise _StepFailed(
                "The detector failed. Check OBJHIST_VIDEO_WEIGHTS and OBJHIST_VIDEO_DEVICE "
                "(cpu without an NVIDIA GPU)."
            )
        expected = settings.resolved_video_detections_dir / served.detector_version
        expected = expected / f"{session_id}.json"
        if not expected.is_file():
            raise _StepFailed(
                "OBJHIST_VIDEO_WEIGHTS is not the detector the page shows "
                f"({served.detector_version}), so the session would never appear."
            )
        return expected

    def _backup_history(self, job_id: str) -> None:
        """A consistent copy through SQLite's backup API, safe while the service reads."""
        history = self._settings.resolved_history_path
        backups = self._settings.resolved_history_backups_dir
        backups.mkdir(parents=True, exist_ok=True)
        target = backups / f"history-{self._clock():%Y%m%dT%H%M%S}-{job_id[:8]}.sqlite"
        source = sqlite3.connect(f"{history.resolve().as_uri()}?mode=ro", uri=True)
        try:
            copy = sqlite3.connect(target)
            try:
                source.backup(copy)
            finally:
                copy.close()
        finally:
            source.close()

    def _history_step(self, what: str, module_args: list[str], log: TextIO) -> None:
        args = [self._python, *module_args]
        args += ["--history", str(self._settings.resolved_history_path)]
        code, _ = self._runner(
            args,
            timeout_seconds=HISTORY_STEP_TIMEOUT_SECONDS,
            on_line=lambda _line: None,
            log=log,
        )
        if code != 0:
            # These errors can name local paths, so the page gets the log's location instead.
            job_id = log_job_id(log)
            raise _StepFailed(f"{what} failed; see {self._log_hint(job_id)}.")

    def _save_name(self, job_id: str, session_id: str) -> None:
        """Name the new session. The session is in the history by now, so a name that cannot
        be saved does not fail the job; the job says so and the page offers a rename."""
        with self._lock:
            job = self._jobs.get(job_id)
            name = job.name if job is not None else None
        if name is None:
            return
        try:
            self._session_names.set(session_id, name)
        except SessionNamesError as error:
            _log.warning("video job %s: session name not saved: %s", job_id, error)
            self._update(
                job_id,
                name_error=f"The session was added, but its name was not saved. {error} "
                "Rename it from the session bar.",
            )

    # --- State -----------------------------------------------------------------------------

    @staticmethod
    def _log_hint(job_id: str) -> str:
        return f"job.log in the uploads folder, job {job_id}"

    def _update(self, job_id: str, **changes: object) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None:
                for name, value in changes.items():
                    setattr(job, name, value)

    def _finish(
        self,
        job_id: str,
        *,
        stage: VideoStage = "failed",
        error: str | None = None,
        failure_reason: FailureReason | None = None,
    ) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None:
                if stage == "failed":
                    job.failed_stage = job.stage
                job.stage = stage
                job.error = error
                job.failure_reason = failure_reason
                job.finished_at = self._clock()
            if self._active == job_id:
                self._active = None


def log_job_id(log: TextIO) -> str:
    """The job a log belongs to: its folder is named after the job."""
    return Path(getattr(log, "name", "unknown/job.log")).parent.name


class _StepFailed(Exception):
    """A step failed with a message for the page, and a reason when the page can act on it."""

    def __init__(self, message: str, *, reason: FailureReason | None = None) -> None:
        super().__init__(message)
        self.reason = reason


def _sentence(text: str) -> str:
    text = text.strip()
    return text[:1].upper() + text[1:] + ("" if text.endswith(".") else ".")
