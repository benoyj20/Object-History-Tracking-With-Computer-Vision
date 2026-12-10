"""Turn a phone video of the counter into a capture session of still frames.

    uv run python -m objhist_detection.video_frames <video> --out-dir data/raw/video-sessions

The history is built from snapshots, so a video is reduced to the moments where the counter
is still: a candidate frame every half second, kept only when nothing in the picture moved
during the second before it (so hands are out of the way), and long still stretches thinned
to their first and last frame plus one every few seconds. Half-second candidates mean a
still moment of 1.5 seconds or more always gives at least two frames, so the counting
tracker's two-photo confirmation can confirm what that moment shows (an object taken away
and put back a few seconds later). Each frame's capture time is the video's start time plus
the frame's position, written to the session's `manifest.csv`, the capture-time source
`detect` reads for photos without EXIF. `motion.csv` records which frames come right after
motion, for the change-confidence model. See docs/plans/2026-12-09-video-sessions.md.

Prints `progress <seconds read> <seconds in video>` lines while it reads and a final
`result {json}` line; errors go to stderr as `error: <what to do>` with exit code 1, or
`EXIT_NO_START_TIME` (3) when the video does not say when it was recorded and no
`--started-at` was given, so a caller can ask for the time instead of parsing the message.
"""

import argparse
import csv
import dataclasses
import json
import shutil
import struct
import sys
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import BinaryIO, Literal

import cv2
import numpy as np

from objhist_detection.capture_times import MANIFEST_COLUMNS, SESSION_MANIFEST_FILENAME

VIDEO_SAMPLE_SECONDS = 0.5
"""A candidate photo every half second of video."""
STILL_WINDOW_SECONDS = 1.0
"""A candidate is kept when the picture was still for this long before it."""
MOTION_READS_PER_SECOND = 5
"""How often the picture is compared with itself to measure motion."""
MOTION_WIDTH_PX = 160
"""Motion is measured on a small greyscale copy; a hand is still many pixels wide."""
MOTION_BLUR_KERNEL_PX = 5
"""Blur before comparing, so sensor noise and video compression do not count as motion."""
MOTION_PIXEL_LEVELS = 12
"""A pixel moved when its brightness changed by more than this (of 255)."""
STILL_MOTION_SHARE = 0.025
"""By default a reading is still when under 2.5% of the picture moved since the previous one.
It was 1% until 2026-12-10: in video-2026-12-09-160330 a glass taken away for about three
seconds left only one photo, because the seconds around it moved 1.5-2% (small leftover
motion at the edge of a settled counter), so the two-photo rule could not record it; at
2.5% the same video gave two photos of it and no new changes. `--still-motion-share` sets
another value."""
STILL_RUN_KEEP_EVERY_SECONDS = 10.0
"""Inside a still run, keep one frame this often besides its first and last."""
CAMERA_MOVING_SHARE = 0.4
"""A reading where this much of the picture moved is the camera moving, not an object."""
CAMERA_MOVING_READS_SHARE = 0.5
"""If at least half the readings are camera motion, the phone was not held still."""
MIN_STILL_FRAMES = 2
"""A history needs at least a before and an after."""
MAX_VIDEO_SECONDS = 60 * 60
"""Longer recordings are refused rather than read for many minutes."""
MAX_MOOV_BYTES = 64 * 1024 * 1024
"""The metadata box of a phone video is a few megabytes at most."""
JPEG_QUALITY = 92
VIDEO_SESSION_PREFIX = "video-"
"""Video sessions are named `video-YYYY-MM-DD-HHMMSS` after their start time."""
FRAME_FILENAME_FORMAT = "at-{at_seconds:07.1f}s.jpg"
"""Named by the candidate's place in the video, e.g. `at-00037.5s.jpg`."""
MOTION_FILENAME = "motion.csv"
MOTION_COLUMNS = ("filename", "after_motion")
"""`after_motion` is 1 when the picture moved between the previous kept frame and this one
(always for the first frame of a still run), 0 inside a still run, where nothing moved."""

MP4_EPOCH = datetime(1904, 1, 1, tzinfo=UTC)
"""ISO base media (MP4 and QuickTime) times count seconds from 1904 in UTC."""
APPLE_CREATION_DATE_KEY = b"com.apple.quicktime.creationdate"
EARLIEST_PLAUSIBLE_START = datetime(2000, 1, 1, tzinfo=UTC)
"""A zero or garbage creation time means the file has none."""

StartTimeSource = Literal["apple-creationdate", "mvhd", "given"]


EXIT_NO_START_TIME = 3
"""Exit code when the video has no start time of its own; the history service asks for one."""


class VideoFramesError(ValueError):
    """The video cannot be turned into a session; the message says what to do."""


class NoStartTimeError(VideoFramesError):
    """The video does not say when it was recorded, and no start time was given."""


@dataclass(frozen=True)
class VideoStart:
    started_at: datetime
    source: StartTimeSource


@dataclass(frozen=True)
class StillFrame:
    at_seconds: float
    """The candidate time (a multiple of `VIDEO_SAMPLE_SECONDS`); it names the file."""
    offset_seconds: float
    """The frame's own position in the video, used for its capture time."""
    image: np.ndarray
    after_motion: bool = False
    """The picture moved since the previous kept frame: this frame starts a still run."""


@dataclass(frozen=True)
class VideoSession:
    session_id: str
    frame_count: int
    video_seconds: float
    started_at: datetime
    start_time_source: StartTimeSource


# --- Start time from the file's metadata -----------------------------------------------


def _read_box_header(handle: BinaryIO, limit: int) -> tuple[bytes, int, int] | None:
    """The next box's type, payload start and end, or None at `limit`."""
    start = handle.tell()
    if start + 8 > limit:
        return None
    header = handle.read(8)
    if len(header) < 8:
        return None
    size, box_type = struct.unpack(">I4s", header)
    payload = start + 8
    if size == 1:
        large = handle.read(8)
        if len(large) < 8:
            return None
        (size,) = struct.unpack(">Q", large)
        payload = start + 16
    elif size == 0:
        size = limit - start
    if size < payload - start or start + size > limit:
        return None
    return box_type, payload, start + size


def _child_boxes(data: bytes, start: int, end: int) -> Iterator[tuple[bytes, int, int]]:
    """Boxes inside `data[start:end]`, as (type, payload start, end)."""
    position = start
    while position + 8 <= end:
        size, box_type = struct.unpack_from(">I4s", data, position)
        payload = position + 8
        if size == 1:
            if position + 16 > end:
                return
            (size,) = struct.unpack_from(">Q", data, position + 8)
            payload = position + 16
        elif size == 0:
            size = end - position
        if size < payload - position or position + size > end:
            return
        yield box_type, payload, position + size
        position += size


def _read_moov(path: Path) -> bytes | None:
    """The `moov` box's payload: it may sit before or after the media data."""
    file_size = path.stat().st_size
    with path.open("rb") as handle:
        while (box := _read_box_header(handle, file_size)) is not None:
            box_type, payload, end = box
            if box_type == b"moov":
                if end - payload > MAX_MOOV_BYTES:
                    return None
                handle.seek(payload)
                return handle.read(end - payload)
            handle.seek(end)
    return None


def _mvhd_creation_time(moov: bytes) -> datetime | None:
    for box_type, payload, end in _child_boxes(moov, 0, len(moov)):
        if box_type != b"mvhd" or end - payload < 12:
            continue
        version = moov[payload]
        if version == 1:
            (seconds,) = struct.unpack_from(">Q", moov, payload + 4)
        else:
            (seconds,) = struct.unpack_from(">I", moov, payload + 4)
        created = MP4_EPOCH + timedelta(seconds=seconds)
        return created if created >= EARLIEST_PLAUSIBLE_START else None
    return None


def _meta_children(moov: bytes, payload: int, end: int) -> Iterator[tuple[bytes, int, int]]:
    """A QuickTime `meta` box holds boxes directly; an MP4 one has 4 bytes of version and
    flags first. Tell them apart by whether a known child type follows."""
    if end - payload >= 12 and moov[payload + 4 : payload + 8] in (b"hdlr", b"keys"):
        return _child_boxes(moov, payload, end)
    return _child_boxes(moov, payload + 4, end)


def _apple_creation_date(moov: bytes) -> datetime | None:
    """`com.apple.quicktime.creationdate`: the local start time with its UTC offset, which
    iPhones write. Stored as a key list (`keys`) and values indexed by key (`ilst`)."""
    for box_type, payload, end in _child_boxes(moov, 0, len(moov)):
        if box_type != b"meta":
            continue
        children = list(_meta_children(moov, payload, end))
        key_index = None
        for child_type, child_payload, child_end in children:
            if child_type != b"keys" or child_end - child_payload < 8:
                continue
            (count,) = struct.unpack_from(">I", moov, child_payload + 4)
            position = child_payload + 8
            for index in range(1, count + 1):
                if position + 8 > child_end:
                    break
                (size,) = struct.unpack_from(">I", moov, position)
                if size < 8 or position + size > child_end:
                    break
                if moov[position + 8 : position + size] == APPLE_CREATION_DATE_KEY:
                    key_index = index
                position += size
        if key_index is None:
            continue
        for child_type, child_payload, child_end in children:
            if child_type != b"ilst":
                continue
            for item_type, item_payload, item_end in _child_boxes(moov, child_payload, child_end):
                if struct.unpack(">I", item_type)[0] != key_index:
                    continue
                for data_type, data_payload, data_end in _child_boxes(moov, item_payload, item_end):
                    if data_type != b"data" or data_end - data_payload < 8:
                        continue
                    text = moov[data_payload + 8 : data_end].decode("utf-8", errors="replace")
                    try:
                        parsed = datetime.fromisoformat(text.strip())
                    except ValueError:
                        return None
                    return parsed if parsed.tzinfo is not None else None
    return None


def read_video_start(path: Path) -> VideoStart | None:
    """When recording started, from the file: Apple's creation date (local time and offset)
    if present, else the movie header's creation time (UTC, shown in this machine's zone)."""
    try:
        moov = _read_moov(path)
    except OSError as error:
        raise VideoFramesError(f"could not read the video file: {error.strerror}") from error
    if moov is None:
        return None
    if (apple := _apple_creation_date(moov)) is not None:
        return VideoStart(apple, "apple-creationdate")
    if (created := _mvhd_creation_time(moov)) is not None:
        return VideoStart(created.astimezone(), "mvhd")
    return None


def video_session_id(started_at: datetime) -> str:
    return f"{VIDEO_SESSION_PREFIX}{started_at:%Y-%m-%d-%H%M%S}"


# --- Still frames ------------------------------------------------------------------------


def _motion_image(frame: np.ndarray) -> np.ndarray:
    height, width = frame.shape[:2]
    small = cv2.resize(
        frame,
        (MOTION_WIDTH_PX, max(1, round(height * MOTION_WIDTH_PX / width))),
        interpolation=cv2.INTER_AREA,
    )
    grey = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    return cv2.GaussianBlur(grey, (MOTION_BLUR_KERNEL_PX, MOTION_BLUR_KERNEL_PX), 0)


def _moved_share(previous: np.ndarray, current: np.ndarray) -> float:
    return float(np.mean(cv2.absdiff(previous, current) > MOTION_PIXEL_LEVELS))


class _RunThinner:
    """Keeps the first frame of each still run, one every `STILL_RUN_KEEP_EVERY_SECONDS`,
    and the last, holding at most one frame in memory until its run ends."""

    def __init__(self, emit: Callable[[StillFrame], None]) -> None:
        self._emit = emit
        self._last_kept_at: float | None = None
        self._held: StillFrame | None = None

    def still(self, frame: StillFrame) -> None:
        if self._last_kept_at is None:
            self._keep(dataclasses.replace(frame, after_motion=True))
        elif frame.at_seconds - self._last_kept_at >= STILL_RUN_KEEP_EVERY_SECONDS - 1e-6:
            self._keep(frame)
        else:
            self._held = frame

    def moving(self) -> None:
        if self._held is not None:
            self._emit(self._held)
        self._held = None
        self._last_kept_at = None

    def _keep(self, frame: StillFrame) -> None:
        self._held = None
        self._last_kept_at = frame.at_seconds
        self._emit(frame)


def still_frames(
    path: Path,
    emit: Callable[[StillFrame], None],
    progress: Callable[[int, int], None] | None = None,
    still_motion_share: float = STILL_MOTION_SHARE,
) -> float:
    """Read the video once, calling `emit` with each kept frame in order. Returns the
    video's length in seconds. Raises VideoFramesError for an unreadable video, a moving
    camera, or too few still moments, and ValueError for a still limit out of range."""
    check_still_motion_share(still_motion_share)
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        raise VideoFramesError(
            "could not open the video; record it as MP4 or MOV with the phone's camera app"
        )
    try:
        fps = capture.get(cv2.CAP_PROP_FPS)
        frame_count = capture.get(cv2.CAP_PROP_FRAME_COUNT)
        total_seconds = frame_count / fps if fps > 0 and frame_count > 0 else 0.0
        if total_seconds > MAX_VIDEO_SECONDS:
            raise VideoFramesError(
                f"the video is {total_seconds / 60:.0f} minutes long; keep it under "
                f"{MAX_VIDEO_SECONDS // 60} minutes"
            )
        kept = 0

        def keep(frame: StillFrame) -> None:
            nonlocal kept
            kept += 1
            emit(frame)

        thinner = _RunThinner(keep)
        read_every = 1.0 / MOTION_READS_PER_SECOND
        # Readings in a settled second: one per read, or one per frame in a slow video.
        reads_needed = max(1, min(MOTION_READS_PER_SECOND, int(fps) if fps > 0 else 1) - 1)
        next_read = 0.0
        next_candidate = 0
        previous_motion: np.ndarray | None = None
        # (time, moved share) of the last second's readings, for the next candidate.
        readings: list[tuple[float, float]] = []
        read_count = 0
        camera_moving_reads = 0
        last_offset = 0.0
        while capture.grab():
            offset = capture.get(cv2.CAP_PROP_POS_MSEC) / 1000
            last_offset = max(last_offset, offset)
            is_read = offset + 1e-6 >= next_read
            is_candidate = offset + 1e-6 >= next_candidate * VIDEO_SAMPLE_SECONDS
            if not (is_read or is_candidate):
                continue
            ok, frame = capture.retrieve()
            if not ok or frame is None:
                continue
            if is_read:
                motion = _motion_image(frame)
                if previous_motion is not None and previous_motion.shape == motion.shape:
                    share = _moved_share(previous_motion, motion)
                    readings.append((offset, share))
                    read_count += 1
                    camera_moving_reads += share > CAMERA_MOVING_SHARE
                previous_motion = motion
                while next_read <= offset + 1e-6:
                    next_read += read_every
            if is_candidate:
                at_seconds = next_candidate * VIDEO_SAMPLE_SECONDS
                window = [
                    share
                    for at, share in readings
                    if offset - STILL_WINDOW_SECONDS < at <= offset + 1e-6
                ]
                # A full second of readings, all still: the counter had settled.
                settled = (
                    offset >= STILL_WINDOW_SECONDS
                    and len(window) >= reads_needed
                    and max(window) < still_motion_share
                )
                if settled:
                    thinner.still(StillFrame(at_seconds, offset, frame.copy()))
                else:
                    thinner.moving()
                while next_candidate * VIDEO_SAMPLE_SECONDS <= offset + 1e-6:
                    next_candidate += 1
                readings = [
                    (at, share) for at, share in readings if at > offset - STILL_WINDOW_SECONDS
                ]
                if progress is not None:
                    progress(int(at_seconds), max(int(total_seconds), int(at_seconds)))
        thinner.moving()
    finally:
        capture.release()
    if next_candidate == 0:
        raise VideoFramesError("the video has no frames that could be read")
    if read_count > 0 and camera_moving_reads >= CAMERA_MOVING_READS_SHARE * read_count:
        raise VideoFramesError(
            "the camera seems to move through most of the video; prop the phone up so it "
            "stays still while you move things"
        )
    if kept < MIN_STILL_FRAMES:
        raise VideoFramesError(
            f"found {kept} still moment{'s' if kept != 1 else ''}, need at least "
            f"{MIN_STILL_FRAMES}; keep the phone still and pause about two seconds after each "
            "change"
        )
    return max(total_seconds, last_offset)


def check_still_motion_share(share: float) -> float:
    """A still limit must leave room between "nothing moved" and the camera moving."""
    if not 0 < share < CAMERA_MOVING_SHARE:
        raise ValueError(
            f"the still motion share must be above 0 and below {CAMERA_MOVING_SHARE}, not {share}"
        )
    return share


# --- Writing the session -----------------------------------------------------------------


def write_video_session(
    video: Path,
    out_dir: Path,
    start: VideoStart,
    progress: Callable[[int, int], None] | None = None,
    still_motion_share: float = STILL_MOTION_SHARE,
) -> VideoSession:
    """Write the kept frames, `manifest.csv` and `motion.csv` to `out_dir/<session id>/`. Frames
    are written to a temporary folder next to `out_dir` (not inside it, where `detect` would
    take it for a session) and moved in once complete, so a failure leaves nothing behind."""
    check_still_motion_share(still_motion_share)
    session_id = video_session_id(start.started_at)
    target = out_dir / session_id
    if target.exists():
        raise VideoFramesError(
            f"a video that started at {start.started_at:%Y-%m-%d %H:%M:%S} is already a "
            f"session ({session_id})"
        )
    out_dir.mkdir(parents=True, exist_ok=True)
    rows: list[tuple[str, str]] = []
    motion_rows: list[tuple[str, int]] = []
    with tempfile.TemporaryDirectory(prefix=".video-frames-", dir=out_dir.parent) as staging:
        session_dir = Path(staging) / session_id
        session_dir.mkdir()

        def save(frame: StillFrame) -> None:
            filename = FRAME_FILENAME_FORMAT.format(at_seconds=frame.at_seconds)
            if not cv2.imwrite(
                str(session_dir / filename),
                frame.image,
                [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY],
            ):
                raise VideoFramesError("could not write a frame; is the disk full?")
            captured_at = start.started_at + timedelta(seconds=frame.offset_seconds)
            rows.append((filename, captured_at.isoformat(timespec="milliseconds")))
            motion_rows.append((filename, int(frame.after_motion)))

        video_seconds = still_frames(video, save, progress, still_motion_share)
        manifest = session_dir / SESSION_MANIFEST_FILENAME
        with manifest.open("w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f, lineterminator="\n")
            writer.writerow(MANIFEST_COLUMNS)
            writer.writerows(rows)
        with (session_dir / MOTION_FILENAME).open("w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f, lineterminator="\n")
            writer.writerow(MOTION_COLUMNS)
            writer.writerows(motion_rows)
        shutil.move(session_dir, target)
    return VideoSession(session_id, len(rows), video_seconds, start.started_at, start.source)


# --- Command line ------------------------------------------------------------------------


def _aware_datetime(text: str) -> datetime:
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError as error:
        raise argparse.ArgumentTypeError(f"not an ISO 8601 time: {text!r}") from error
    if parsed.tzinfo is None:
        raise argparse.ArgumentTypeError(
            f"{text!r} needs a UTC offset, e.g. 2026-12-09T14:30-05:00"
        )
    return parsed


def _still_motion_share(text: str) -> float:
    try:
        return check_still_motion_share(float(text))
    except ValueError as error:
        raise argparse.ArgumentTypeError(str(error)) from error


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("video", type=Path, help="an MP4 or MOV recording")
    parser.add_argument(
        "--out-dir", type=Path, required=True, help="video sessions folder to write into"
    )
    parser.add_argument(
        "--started-at",
        type=_aware_datetime,
        help="when recording started, with UTC offset; overrides the file's own time",
    )
    parser.add_argument(
        "--still-motion-share",
        type=_still_motion_share,
        default=STILL_MOTION_SHARE,
        help=f"share of the picture that may move while still (default {STILL_MOTION_SHARE})",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    def report(done: int, total: int) -> None:
        print(f"progress {done} {total}", flush=True)

    try:
        if not args.video.is_file():
            raise VideoFramesError("the video file is missing")
        start = (
            VideoStart(args.started_at, "given")
            if args.started_at is not None
            else read_video_start(args.video)
        )
        if start is None:
            raise NoStartTimeError(
                "the video does not say when it was recorded; enter the time recording started"
            )
        session = write_video_session(
            args.video, args.out_dir, start, report, args.still_motion_share
        )
    except VideoFramesError as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_NO_START_TIME if isinstance(error, NoStartTimeError) else 1
    result = {
        "session_id": session.session_id,
        "frame_count": session.frame_count,
        "video_seconds": round(session.video_seconds, 3),
        "started_at": session.started_at.isoformat(),
        "start_time_source": session.start_time_source,
        "still_motion_share": args.still_motion_share,
    }
    print(f"result {json.dumps(result)}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
