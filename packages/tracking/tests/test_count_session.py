"""Counting sessions stored in a real (temporary) history, built with the import code."""

import json
import sqlite3
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import cv2
import numpy as np
import pytest
from PIL import Image

from objhist_core import BoundingBox, Detection, DetectorRun, FrameDetections, SessionDetections
from objhist_tracking.count_session import main, run_counter
from objhist_tracking.history_store import open_history_store
from objhist_tracking.import_detections import import_session
from objhist_tracking.track_session import TrackSessionError, run_tracker

SESSION_ID = "2026-10-18-0930"
DETECTOR = "test-detector-000000000000-single1280"
START = datetime(2026, 10, 18, 13, 30, tzinfo=UTC)


def detection(class_name: str, x_px: float = 500, confidence: float = 0.9) -> Detection:
    box = BoundingBox(x_min=x_px - 20, y_min=480, x_max=x_px + 20, y_max=520)
    return Detection(class_name=class_name, confidence=confidence, box=box)


def session(photos: list[list[Detection]]) -> SessionDetections:
    """One photo per list, 15 minutes apart, in a 1000 x 1000 px frame."""
    run = DetectorRun(
        version=DETECTOR,
        weights_sha256="0" * 64,
        class_names=("cup", "fork"),
        confidence_threshold=0.25,
        settings={"imgsz": 1280},
        framework_version="test",
    )
    return SessionDetections(
        session_id=SESSION_ID,
        created_at=START,
        capture_time_source="exif",
        detector=run,
        frames=tuple(
            FrameDetections(
                frame_id=frame(index),
                captured_at=START + timedelta(minutes=15 * index),
                image_width_px=1000,
                image_height_px=1000,
                detector_version=run.version,
                detections=tuple(detections),
            )
            for index, detections in enumerate(photos)
        ),
    )


def frame(index: int) -> str:
    return f"{SESSION_ID}/f{index}.jpg"


def counter_photo(seed: int = 3) -> Image.Image:
    """A 1000 x 1000 px random texture standing in for the counter, for lining photos up."""
    blocks = np.random.default_rng(seed).integers(0, 256, size=(100, 100), dtype=np.uint8)
    image = cv2.resize(blocks, (1000, 1000), interpolation=cv2.INTER_NEAREST)
    return Image.fromarray(cv2.GaussianBlur(image, (5, 5), 1.0)).convert("RGB")


def still_camera(frame_id: str) -> Image.Image:
    """Every photo taken from the same spot."""
    return counter_photo()


def write_photos(sequences_dir: Path, count: int) -> None:
    (sequences_dir / SESSION_ID).mkdir(parents=True)
    for index in range(count):
        counter_photo().save(sequences_dir / frame(index), quality=95)


# Two cups and a fork; one cup is missed in f1 only, and a fork is added in f2 and stays.
CUP_MISSED_ONCE_AND_FORK_ADDED = [
    [detection("cup", 300), detection("cup", 700), detection("fork")],
    [detection("cup", 300), detection("fork")],
    [detection("cup", 300), detection("cup", 700), detection("fork"), detection("fork", 900)],
    [detection("cup", 300), detection("cup", 700), detection("fork"), detection("fork", 900)],
]


@pytest.fixture
def history(tmp_path: Path) -> Iterator[sqlite3.Connection]:
    connection = open_history_store(tmp_path / "history.sqlite")
    yield connection
    connection.close()


def test_run_stores_class_count_events(history: sqlite3.Connection) -> None:
    import_session(history, session(CUP_MISSED_ONCE_AND_FORK_ADDED))

    summary = run_counter(history, SESSION_ID)

    assert summary.frame_count == 4
    assert summary.starting_counts == {"cup": 2, "fork": 1}
    assert (summary.added_count, summary.removed_count) == (1, 0)
    assert summary.final_counts == {"cup": 2, "fork": 2}
    events = history.execute(
        "SELECT class_name, event_type, count_before, count_after, frame_before_id, "
        "frame_after_id FROM class_count_events WHERE tracker_run_id = ? ORDER BY event_id",
        (summary.tracker_run_id,),
    ).fetchall()
    assert events == [
        ("cup", "added", 0, 2, None, frame(0)),
        ("fork", "added", 0, 1, None, frame(0)),
        ("fork", "added", 1, 2, frame(1), frame(2)),
    ]


def test_run_records_its_configuration_and_writes_no_objects(
    history: sqlite3.Connection,
) -> None:
    import_session(history, session(CUP_MISSED_ONCE_AND_FORK_ADDED))

    summary = run_counter(history, SESSION_ID, load_photo=still_camera)

    row = history.execute(
        "SELECT tracker_version, detector_version, appearance_model, confidence_threshold, "
        "settings_json FROM tracker_runs WHERE tracker_run_id = ?",
        (summary.tracker_run_id,),
    ).fetchone()
    assert row[:4] == ("class-count-v2", DETECTOR, None, 0.25)
    settings = json.loads(row[4])
    assert settings["change_confirmation_frames"] == 2
    assert settings["min_move_distance"] == 0.08
    assert settings["keypoint_detector"] == "sift"
    for table in ("objects", "observations", "events"):
        assert history.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,)


def test_counting_and_object_tracking_runs_sit_side_by_side(
    history: sqlite3.Connection,
) -> None:
    import_session(history, session(CUP_MISSED_ONCE_AND_FORK_ADDED))

    tracked = run_tracker(history, SESSION_ID)
    counted = run_counter(history, SESSION_ID)
    again = run_counter(history, SESSION_ID)

    assert len({tracked.tracker_run_id, counted.tracker_run_id, again.tracker_run_id}) == 3
    per_run = history.execute(
        "SELECT tracker_run_id, count(*) FROM class_count_events GROUP BY tracker_run_id"
    ).fetchall()
    assert per_run == [(counted.tracker_run_id, 3), (again.tracker_run_id, 3)]


def test_higher_confidence_threshold_ignores_weak_detections(history: sqlite3.Connection) -> None:
    weak_cup = detection("cup", 700, confidence=0.3)
    import_session(history, session([[detection("cup", 300), weak_cup]]))

    summary = run_counter(history, SESSION_ID, min_confidence=0.5)

    assert summary.starting_counts == {"cup": 1}
    assert history.execute("SELECT confidence_threshold FROM tracker_runs").fetchone() == (0.5,)


def test_threshold_below_the_detectors_is_refused(history: sqlite3.Connection) -> None:
    import_session(history, session([[detection("cup")]]))

    with pytest.raises(TrackSessionError, match="cannot use 0.1"):
        run_counter(history, SESSION_ID, min_confidence=0.1)
    assert history.execute("SELECT count(*) FROM tracker_runs").fetchone() == (0,)


def test_session_never_imported_is_refused(history: sqlite3.Connection) -> None:
    with pytest.raises(TrackSessionError, match="no imported detections"):
        run_counter(history, SESSION_ID)


def test_schema_refuses_a_removal_without_an_earlier_photo(history: sqlite3.Connection) -> None:
    import_session(history, session(CUP_MISSED_ONCE_AND_FORK_ADDED))
    run_id = run_counter(history, SESSION_ID).tracker_run_id

    with pytest.raises(sqlite3.IntegrityError), history:
        history.execute(
            "INSERT INTO class_count_events (tracker_run_id, class_name, event_type, "
            "count_before, count_after, frame_before_id, frame_after_id) "
            "VALUES (?, 'cup', 'removed', 2, 1, NULL, ?)",
            (run_id, frame(1)),
        )


def test_schema_refuses_an_event_type_that_contradicts_the_counts(
    history: sqlite3.Connection,
) -> None:
    import_session(history, session(CUP_MISSED_ONCE_AND_FORK_ADDED))
    run_id = run_counter(history, SESSION_ID).tracker_run_id

    with pytest.raises(sqlite3.IntegrityError), history:
        history.execute(
            "INSERT INTO class_count_events (tracker_run_id, class_name, event_type, "
            "count_before, count_after, frame_before_id, frame_after_id) "
            "VALUES (?, 'cup', 'added', 2, 1, ?, ?)",
            (run_id, frame(0), frame(1)),
        )


def test_command_counts_a_session(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    history_path = tmp_path / "history.sqlite"
    connection = open_history_store(history_path)
    import_session(connection, session(CUP_MISSED_ONCE_AND_FORK_ADDED))
    connection.close()

    write_photos(tmp_path / "sequences", 4)

    exit_code = main(
        [
            SESSION_ID,
            "--history",
            str(history_path),
            "--moves",
            "--sequences-dir",
            str(tmp_path / "sequences"),
        ]
    )

    assert exit_code == 0
    out = capsys.readouterr().out
    assert "(class-count-v2)" in out
    assert "start: 2 cup, 1 fork; then 1 added, 0 removed, 0 moved (0 photo gaps" in out
    assert "end: 2 cup, 2 fork" in out


def test_command_stops_at_a_missing_photo(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    history_path = tmp_path / "history.sqlite"
    connection = open_history_store(history_path)
    import_session(connection, session(CUP_MISSED_ONCE_AND_FORK_ADDED))
    connection.close()
    write_photos(tmp_path / "sequences", 3)

    exit_code = main(
        [
            SESSION_ID,
            "--history",
            str(history_path),
            "--moves",
            "--sequences-dir",
            str(tmp_path / "sequences"),
        ]
    )

    assert exit_code == 1
    error = capsys.readouterr().err
    assert f"photo {frame(3)} cannot be read" in error and "leave out --moves" in error
    connection = open_history_store(history_path)
    assert connection.execute("SELECT count(*) FROM tracker_runs").fetchone() == (0,)
    connection.close()


def test_command_without_a_history_does_not_create_one(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    history_path = tmp_path / "missing.sqlite"

    assert main([SESSION_ID, "--history", str(history_path)]) == 1
    assert "no history" in capsys.readouterr().err
    assert not history_path.exists()


# The fork at x 500 moves to x 800 between f0 and f1 and stays there.
FORK_MOVED = [
    [detection("cup", 100), detection("cup", 300), detection("fork", 500), detection("fork", 950)],
    [detection("cup", 100), detection("cup", 300), detection("fork", 800), detection("fork", 950)],
    [detection("cup", 100), detection("cup", 300), detection("fork", 800), detection("fork", 950)],
]


def test_run_stores_moves(history: sqlite3.Connection) -> None:
    import_session(history, session(FORK_MOVED))

    summary = run_counter(history, SESSION_ID, load_photo=still_camera)

    assert (summary.tracker_version, summary.move_count, summary.unaligned_gaps) == (
        "class-count-v2",
        1,
        0,
    )
    rows = history.execute(
        "SELECT m.class_name, m.frame_before_id, m.frame_after_id, before.x_min_px, "
        "after.x_min_px, m.distance_long_sides FROM class_move_events m "
        "JOIN detections before ON before.detection_id = m.detection_before_id "
        "JOIN detections after ON after.detection_id = m.detection_after_id "
        "WHERE m.tracker_run_id = ?",
        (summary.tracker_run_id,),
    ).fetchall()
    assert rows == [("fork", frame(0), frame(1), 480.0, 780.0, pytest.approx(0.3))]


def test_run_stores_the_photo_pairs_it_could_not_line_up(history: sqlite3.Connection) -> None:
    import_session(history, session(FORK_MOVED))

    def camera_lost_after_f0(frame_id: str) -> Image.Image:
        return counter_photo(3 if frame_id == frame(0) else 4)

    summary = run_counter(history, SESSION_ID, load_photo=camera_lost_after_f0)

    assert (summary.move_count, summary.unaligned_gaps) == (0, 1)
    gaps = history.execute(
        "SELECT frame_before_id, frame_after_id FROM class_move_gaps WHERE tracker_run_id = ?",
        (summary.tracker_run_id,),
    ).fetchall()
    assert gaps == [(frame(0), frame(1))]


def test_counting_without_moves_is_version_1(history: sqlite3.Connection) -> None:
    import_session(history, session(FORK_MOVED))

    summary = run_counter(history, SESSION_ID)

    assert (summary.tracker_version, summary.move_count) == ("class-count-v1", 0)
    assert history.execute("SELECT count(*) FROM class_move_events").fetchone() == (0,)


def test_command_counts_without_moves_by_default(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    history_path = tmp_path / "history.sqlite"
    connection = open_history_store(history_path)
    import_session(connection, session(FORK_MOVED))
    connection.close()

    assert main([SESSION_ID, "--history", str(history_path)]) == 0
    out = capsys.readouterr().out
    assert "(class-count-v1)" in out and " moved" not in out


def test_photo_folder_without_moves_is_refused(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit):
        main([SESSION_ID, "--sequences-dir", str(tmp_path)])
    assert "only used with --moves" in capsys.readouterr().err
