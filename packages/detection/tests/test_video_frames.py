"""Video to still-frame sessions, on small synthetic videos written by OpenCV here: a drawn
counter, a dark "hand" sweeping across it, and objects as coloured squares. No real
recordings."""

import csv
import struct
from collections.abc import Callable
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import cv2
import numpy as np
import pytest

from objhist_detection.capture_times import session_capture_times
from objhist_detection.counter_labels.sessions import find_session_photos
from objhist_detection.video_frames import (
    CAMERA_MOVING_SHARE,
    EXIT_NO_START_TIME,
    MP4_EPOCH,
    STILL_MOTION_SHARE,
    VideoFramesError,
    VideoStart,
    main,
    read_video_start,
    video_session_id,
    write_video_session,
)

FPS = 10
SIZE = (320, 240)
START = datetime(2026, 12, 9, 14, 30, 5, tzinfo=timezone(timedelta(hours=-5)))


def counter(objects: tuple[tuple[int, int, tuple[int, int, int]], ...] = ()) -> np.ndarray:
    """A smooth wooden-looking gradient with square objects at (x, y) in a BGR colour."""
    width, height = SIZE
    ramp = np.linspace(90, 170, width, dtype=np.float32)
    image = np.empty((height, width, 3), np.uint8)
    image[..., 0] = (ramp * 0.55).astype(np.uint8)
    image[..., 1] = (ramp * 0.75).astype(np.uint8)
    image[..., 2] = ramp.astype(np.uint8)
    for x, y, colour in objects:
        cv2.rectangle(image, (x, y), (x + 40, y + 40), colour, thickness=-1)
    return image


CUP = (40, 100, (40, 60, 200))
PLATE = (220, 90, (230, 230, 230))


def write_video(path: Path, seconds: float, frame_at: Callable[[float], np.ndarray]) -> Path:
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), FPS, SIZE)
    assert writer.isOpened(), "OpenCV cannot write MP4 here"
    for index in range(round(seconds * FPS)):
        writer.write(frame_at(index / FPS))
    writer.release()
    return path


def with_hand(image: np.ndarray, progress: float) -> np.ndarray:
    """A dark arm sweeping in from the left; `progress` 0..1 across the picture."""
    frame = image.copy()
    x = int(-60 + progress * (SIZE[0] + 60))
    cv2.rectangle(frame, (x, 60), (x + 60, 200), (30, 30, 40), thickness=-1)
    return frame


def put_down_plate(t: float) -> np.ndarray:
    """Still with a cup until 3.5 s, a hand puts a plate down until 5.5 s, then still."""
    if t < 3.5:
        return counter((CUP,))
    if t < 5.5:
        return with_hand(counter((CUP,) if t < 4.5 else (CUP, PLATE)), (t - 3.5) / 2)
    return counter((CUP, PLATE))


def kept_seconds(session_dir: Path) -> list[float]:
    """Candidate times of the kept frames, from their names (`at-00037.5s.jpg`)."""
    return sorted(float(path.stem[3:-1]) for path in session_dir.glob("at-*.jpg"))


def motion_marks(session_dir: Path) -> list[tuple[float, int]]:
    with (session_dir / "motion.csv").open(encoding="utf-8") as f:
        rows = list(csv.reader(f))
    assert rows[0] == ["filename", "after_motion"]
    return [(float(name[3:-5]), int(flag)) for name, flag in rows[1:]]


def take_away_and_put_back(t: float) -> np.ndarray:
    """A plate taken away by a hand at 3-4 s, left away for about two and a half seconds,
    and put back at 6.5-7.5 s."""
    if t < 3:
        return counter((CUP, PLATE))
    if t < 4:
        return with_hand(counter((CUP, PLATE) if t < 3.5 else (CUP,)), t - 3)
    if t < 6.5:
        return counter((CUP,))
    if t < 7.5:
        return with_hand(counter((CUP,) if t < 7 else (CUP, PLATE)), t - 6.5)
    return counter((CUP, PLATE))


def test_keeps_the_still_seconds_either_side_of_a_change(tmp_path: Path) -> None:
    video = write_video(tmp_path / "put-down.mp4", 10, put_down_plate)
    session = write_video_session(video, tmp_path / "sessions", VideoStart(START, "given"))

    session_dir = tmp_path / "sessions" / session.session_id
    # Still from 1 s (a full settled second) to 3.5 s; the hand moves from 3.5 to 5.5 s;
    # still again from 7 s. Each run keeps its first and last half-second.
    assert kept_seconds(session_dir) == [1.0, 3.5, 7.0, 9.5]
    assert motion_marks(session_dir) == [(1.0, 1), (3.5, 0), (7.0, 1), (9.5, 0)]
    assert session.frame_count == 4
    assert session.session_id == "video-2026-12-09-143005"
    assert session.video_seconds == pytest.approx(10, abs=0.2)


def test_frames_carry_the_video_start_plus_their_position(tmp_path: Path) -> None:
    video = write_video(tmp_path / "put-down.mp4", 10, put_down_plate)
    session = write_video_session(video, tmp_path / "sessions", VideoStart(START, "given"))

    photos = find_session_photos(tmp_path / "sessions", [session.session_id])
    source, times = session_capture_times(tmp_path / "sessions" / session.session_id, photos)
    assert source == "manifest"
    offsets = [(times[photo.filename] - START).total_seconds() for photo in photos]
    assert offsets == pytest.approx([1, 3.5, 7, 9.5], abs=0.11)
    assert all(time.utcoffset() == timedelta(hours=-5) for time in times.values())


def test_a_long_still_stretch_keeps_one_frame_every_ten_seconds(tmp_path: Path) -> None:
    video = write_video(tmp_path / "still.mp4", 25, lambda _t: counter((CUP,)))
    session = write_video_session(video, tmp_path / "sessions", VideoStart(START, "given"))

    assert kept_seconds(tmp_path / "sessions" / session.session_id) == [1.0, 11.0, 21.0, 24.5]


def test_an_object_away_for_a_few_seconds_gets_two_frames(tmp_path: Path) -> None:
    """Two frames of the moment it was away, so the tracker's two-photo rule can record
    the removal and the return instead of taking one frame for a missed detection."""
    video = write_video(tmp_path / "away.mp4", 11, take_away_and_put_back)
    session = write_video_session(video, tmp_path / "sessions", VideoStart(START, "given"))

    session_dir = tmp_path / "sessions" / session.session_id
    assert kept_seconds(session_dir) == [1.0, 3.0, 5.0, 6.5, 9.0, 10.5]
    # The plate is gone in 5.0 and 6.5; the gaps before 5.0 and after 6.5 had motion.
    assert motion_marks(session_dir) == [
        (1.0, 1),
        (3.0, 0),
        (5.0, 1),
        (6.5, 0),
        (9.0, 1),
        (10.5, 0),
    ]


def with_flicker(image: np.ndarray, t: float) -> np.ndarray:
    """A small patch in a corner that changes at every motion reading: about 1.7% of the
    picture, like a hand resting at the edge or a flickering light."""
    frame = image.copy()
    if (round(t * FPS) // 2) % 2:
        cv2.rectangle(frame, (250, 180), (281, 211), (200, 200, 200), thickness=-1)
    return frame


def take_away_with_flicker_while_away(t: float) -> np.ndarray:
    frame = take_away_and_put_back(t)
    return with_flicker(frame, t) if 4 <= t < 6.5 else frame


def test_small_motion_while_away_hides_the_moment_at_a_strict_limit(tmp_path: Path) -> None:
    video = write_video(tmp_path / "away.mp4", 11, take_away_with_flicker_while_away)
    session = write_video_session(
        video, tmp_path / "sessions", VideoStart(START, "given"), still_motion_share=0.01
    )

    # No frame shows the plate away, so the history could not record the removal.
    assert kept_seconds(tmp_path / "sessions" / session.session_id) == [1.0, 3.0, 9.0, 10.5]


def test_the_default_limit_keeps_frames_through_small_motion(tmp_path: Path) -> None:
    video = write_video(tmp_path / "away.mp4", 11, take_away_with_flicker_while_away)
    session = write_video_session(video, tmp_path / "sessions", VideoStart(START, "given"))

    assert kept_seconds(tmp_path / "sessions" / session.session_id) == [
        1.0,
        3.0,
        5.0,
        6.5,
        9.0,
        10.5,
    ]


@pytest.mark.parametrize("share", [0.0, -0.01, CAMERA_MOVING_SHARE, 1.0])
def test_a_still_limit_outside_its_range_is_refused(tmp_path: Path, share: float) -> None:
    video = write_video(tmp_path / "put-down.mp4", 10, put_down_plate)
    with pytest.raises(ValueError, match="still motion share"):
        write_video_session(
            video, tmp_path / "sessions", VideoStart(START, "given"), still_motion_share=share
        )


def test_a_moving_camera_is_refused(tmp_path: Path) -> None:
    # Big blocks of light and dark, like tiles and cupboard doors seen while walking.
    rng = np.random.default_rng(5)
    blocks = rng.integers(0, 2, (SIZE[1] // 16, SIZE[0] * 4 // 16, 1), dtype=np.uint8) * 200
    texture = cv2.resize(
        np.repeat(blocks, 3, axis=2), (SIZE[0] * 4, SIZE[1]), interpolation=cv2.INTER_NEAREST
    )

    def panning(t: float) -> np.ndarray:
        x = int(t * 60)
        return np.ascontiguousarray(texture[:, x : x + SIZE[0]])

    video = write_video(tmp_path / "pan.mp4", 6, panning)
    with pytest.raises(VideoFramesError, match="camera seems to move"):
        write_video_session(video, tmp_path / "sessions", VideoStart(START, "given"))
    assert not (tmp_path / "sessions" / video_session_id(START)).exists()


def test_a_video_that_never_settles_is_refused(tmp_path: Path) -> None:
    def busy(t: float) -> np.ndarray:
        return with_hand(counter((CUP,)), (t % 1.5) / 1.5)

    video = write_video(tmp_path / "busy.mp4", 6, busy)
    with pytest.raises(VideoFramesError, match="still moment"):
        write_video_session(video, tmp_path / "sessions", VideoStart(START, "given"))
    leftovers = [p for p in (tmp_path).iterdir() if p.name.startswith(".video-frames-")]
    assert leftovers == []


def test_the_same_start_time_twice_is_refused(tmp_path: Path) -> None:
    video = write_video(tmp_path / "put-down.mp4", 10, put_down_plate)
    write_video_session(video, tmp_path / "sessions", VideoStart(START, "given"))
    with pytest.raises(VideoFramesError, match="already a session"):
        write_video_session(video, tmp_path / "sessions", VideoStart(START, "given"))


def test_an_unreadable_file_is_refused(tmp_path: Path) -> None:
    video = tmp_path / "notes.mp4"
    video.write_bytes(b"not a video at all")
    with pytest.raises(VideoFramesError, match="could not open the video"):
        write_video_session(video, tmp_path / "sessions", VideoStart(START, "given"))


# --- Start time from the file's metadata -----------------------------------------------


def box(box_type: bytes, payload: bytes) -> bytes:
    return struct.pack(">I4s", 8 + len(payload), box_type) + payload


def mvhd(created: datetime, version: int = 0) -> bytes:
    seconds = int((created - MP4_EPOCH).total_seconds())
    if version == 1:
        times = struct.pack(">QQ", seconds, seconds)
    else:
        times = struct.pack(">II", seconds, seconds)
    return box(b"mvhd", bytes([version, 0, 0, 0]) + times + bytes(80))


def apple_meta(creation_date: str, *, mp4_style: bool = False) -> bytes:
    key = b"com.apple.quicktime.creationdate"
    other = b"com.apple.quicktime.make"
    keys = box(
        b"keys",
        bytes(4)
        + struct.pack(">I", 2)
        + struct.pack(">I4s", 8 + len(other), b"mdta")
        + other
        + struct.pack(">I4s", 8 + len(key), b"mdta")
        + key,
    )
    value = box(b"data", struct.pack(">II", 1, 0) + creation_date.encode())
    ilst = box(
        b"ilst",
        box(struct.pack(">I", 1), box(b"data", bytes(8) + b"Apple"))
        + box(struct.pack(">I", 2), value),
    )
    hdlr = box(b"hdlr", bytes(8) + b"mdta" + bytes(12))
    return box(b"meta", (bytes(4) if mp4_style else b"") + hdlr + keys + ilst)


def movie_file(path: Path, *moov_children: bytes, moov_first: bool = False) -> Path:
    ftyp = box(b"ftyp", b"qt  " + bytes(4))
    moov = box(b"moov", b"".join(moov_children))
    mdat = box(b"mdat", bytes(64))
    path.write_bytes(ftyp + (moov + mdat if moov_first else mdat + moov))
    return path


@pytest.mark.parametrize("version", [0, 1])
@pytest.mark.parametrize("moov_first", [False, True])
def test_movie_header_creation_time_is_utc(tmp_path: Path, version: int, moov_first: bool) -> None:
    created = datetime(2026, 12, 9, 19, 30, 5, tzinfo=UTC)
    path = movie_file(tmp_path / "a.mp4", mvhd(created, version), moov_first=moov_first)

    start = read_video_start(path)
    assert start is not None
    assert start.source == "mvhd"
    assert start.started_at == created
    assert start.started_at.utcoffset() is not None


@pytest.mark.parametrize("mp4_style", [False, True])
def test_apple_creation_date_wins_with_its_own_offset(tmp_path: Path, mp4_style: bool) -> None:
    path = movie_file(
        tmp_path / "IMG_0001.MOV",
        mvhd(datetime(2026, 12, 9, 19, 30, 9, tzinfo=UTC)),
        apple_meta("2026-12-09T14:30:05-0500", mp4_style=mp4_style),
    )

    start = read_video_start(path)
    assert start == VideoStart(START, "apple-creationdate")
    assert start.started_at.utcoffset() == timedelta(hours=-5)


def test_no_usable_creation_time(tmp_path: Path) -> None:
    assert read_video_start(movie_file(tmp_path / "zero.mp4", mvhd(MP4_EPOCH))) is None
    no_moov = tmp_path / "no-moov.mp4"
    no_moov.write_bytes(box(b"ftyp", b"isom" + bytes(4)) + box(b"mdat", bytes(32)))
    assert read_video_start(no_moov) is None
    truncated = tmp_path / "truncated.mp4"
    truncated.write_bytes(struct.pack(">I4s", 4096, b"moov") + bytes(10))
    assert read_video_start(truncated) is None


# --- Command line ------------------------------------------------------------------------


def test_cli_writes_the_session_and_reports_it(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    video = write_video(tmp_path / "put-down.mp4", 10, put_down_plate)
    out_dir = tmp_path / "sessions"

    code = main([str(video), "--out-dir", str(out_dir), "--started-at", START.isoformat()])

    assert code == 0
    lines = capsys.readouterr().out.splitlines()
    assert lines[0].startswith("progress 0 ")
    assert lines[-1].startswith("result ")
    assert '"session_id": "video-2026-12-09-143005"' in lines[-1]
    assert '"start_time_source": "given"' in lines[-1]
    assert f'"still_motion_share": {STILL_MOTION_SHARE}' in lines[-1]
    with (out_dir / "video-2026-12-09-143005" / "manifest.csv").open(encoding="utf-8") as f:
        rows = list(csv.reader(f))
    assert rows[0] == ["filename", "captured_at"]
    assert rows[1] == ["at-00001.0s.jpg", rows[1][1]]
    assert datetime.fromisoformat(rows[1][1]).utcoffset() == timedelta(hours=-5)


def test_cli_asks_for_the_start_time_when_the_file_has_none(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    video = movie_file(tmp_path / "zero.mp4", mvhd(MP4_EPOCH))

    assert main([str(video), "--out-dir", str(tmp_path / "sessions")]) == EXIT_NO_START_TIME
    assert "enter the time recording started" in capsys.readouterr().err


def test_cli_takes_and_reports_a_still_limit(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    video = write_video(tmp_path / "away.mp4", 11, take_away_with_flicker_while_away)
    out_dir = tmp_path / "sessions"
    args = [str(video), "--out-dir", str(out_dir), "--started-at", START.isoformat()]

    assert main([*args, "--still-motion-share", "0.01"]) == 0

    assert '"still_motion_share": 0.01' in capsys.readouterr().out.splitlines()[-1]
    assert kept_seconds(out_dir / "video-2026-12-09-143005") == [1.0, 3.0, 9.0, 10.5]


@pytest.mark.parametrize("share", ["0", "0.4", "abc"])
def test_cli_rejects_a_still_limit_outside_its_range(tmp_path: Path, share: str) -> None:
    with pytest.raises(SystemExit):
        main(
            [
                str(tmp_path / "a.mp4"),
                "--out-dir",
                str(tmp_path),
                "--still-motion-share",
                share,
            ]
        )


def test_cli_rejects_a_start_time_without_offset(tmp_path: Path) -> None:
    with pytest.raises(SystemExit):
        main(
            [
                str(tmp_path / "a.mp4"),
                "--out-dir",
                str(tmp_path),
                "--started-at",
                "2026-12-09T14:30",
            ]
        )
