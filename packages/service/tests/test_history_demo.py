from pathlib import Path

import pytest

from objhist_assistant.history_reader import HistoryReader, open_history_readonly
from objhist_assistant.presets import load_preset, resolve_preset
from objhist_service import history_demo
from objhist_service.demo import DEMO_DETECTOR_VERSION, build_demo


def _reader(history: Path, preset: Path) -> HistoryReader:
    connection = open_history_readonly(history)
    return HistoryReader(connection, resolve_preset(connection, load_preset(str(preset))))


def test_history_demo_prints_each_change_as_the_interval_between_two_photos(
    tmp_path: Path,
) -> None:
    demo = build_demo(tmp_path, images=False)
    reader = _reader(demo.history_path, demo.preset_path)

    # The synthetic morning: a cup taken away after photo 3, a spoon put down after photo 6
    # and the knife taken away after photo 8, photos 6 minutes apart from 9:00.
    assert history_demo.describe_session(reader, "2026-12-01-0900") == [
        "Session 2026-12-01-0900: 10 photos on December 1, 9:00:00 am to 9:54:00 am (UTC-05:00)",
        "  at the first photo: cup 2, fork 1, glass 1, knife 1, plate 1",
        "  between 9:12:00 am and 9:18:00 am: cup taken away (2 -> 1)",
        "  between 9:30:00 am and 9:36:00 am: spoon put down (0 -> 1)",
        "  between 9:42:00 am and 9:48:00 am: knife taken away (1 -> 0)",
        "  at the last photo: cup 1, fork 1, glass 1, plate 1, spoon 1",
        "  3 changes; 0 moves on the counter",
    ]
    # The evening: a second cup put down after photo 3, and the glass moved after photo 4.
    assert history_demo.describe_session(reader, "2026-12-01-1830")[2:] == [
        "  between 6:40:00 pm and 6:45:00 pm: cup put down (1 -> 2)",
        "  at the last photo: cup 2, glass 1, plate 1",
        "  1 change; 1 move on the counter",
    ]


def test_history_demo_preset_selects_the_counting_run_of_its_detector(tmp_path: Path) -> None:
    demo = build_demo(tmp_path, images=False)
    preset = tmp_path / "demo-preset.toml"
    preset.write_text(history_demo.preset_text(DEMO_DETECTOR_VERSION), encoding="utf-8")

    reader = _reader(demo.history_path, preset)

    assert [s.session_id for s in reader.sessions()] == ["2026-12-01-0900", "2026-12-01-1830"]


def test_history_demo_runs_the_pipeline_commands_with_its_settings(tmp_path: Path) -> None:
    out = tmp_path / "history"

    detect = history_demo.detect_arguments(["a", "b"], Path("s"), Path("w.pt"), out, "auto")
    counts = history_demo.count_arguments(["a", "b"], "det-v1", out / "h.sqlite", moves=False)
    moves = history_demo.count_arguments(["a"], "det-v1", out / "h.sqlite", moves=True)

    assert detect == [
        "objhist_detection.detect",
        "--weights",
        "w.pt",
        "--session",
        "a",
        "--session",
        "b",
        "--sequences-dir",
        "s",
        "--out-dir",
        str(out / "detections"),
        "--device",
        "auto",
        "--no-tiled",
    ]
    assert counts == [
        "objhist_tracking.count_session",
        "a",
        "b",
        "--detector",
        "det-v1",
        "--history",
        str(out / "h.sqlite"),
    ]
    assert moves[-1] == "--moves"
    # The detector writes into a folder per version; the import reads that folder.
    assert history_demo.import_arguments(out, "det-v1", out / "h.sqlite") == [
        "objhist_tracking.import_detections",
        str(out / "detections" / "det-v1"),
        "--history",
        str(out / "h.sqlite"),
    ]


def test_history_demo_points_the_service_at_its_own_files() -> None:
    text = history_demo.service_env_text(Path("demo/history"), Path("demo/sessions"))

    assert text.splitlines() == [
        "OBJHIST_HISTORY_PATH=demo/history/history.sqlite",
        "OBJHIST_SEQUENCES_DIR=demo/sessions",
        "OBJHIST_ASSISTANT_PRESET=demo/history/preset.toml",
        "OBJHIST_THUMBNAIL_DIR=demo/history/thumbnails",
    ]


def test_history_demo_finds_session_folders_and_names_missing_ones(tmp_path: Path) -> None:
    for name in ("b", "a"):
        (tmp_path / name).mkdir()
    (tmp_path / "notes.txt").write_text("not a session", encoding="utf-8")

    assert history_demo.find_sessions(tmp_path, None) == ["a", "b"]
    assert history_demo.find_sessions(tmp_path, ["b"]) == ["b"]
    with pytest.raises(history_demo.DemoError, match="no session folder c"):
        history_demo.find_sessions(tmp_path, ["c"])
    with pytest.raises(history_demo.DemoError, match="does not exist"):
        history_demo.find_sessions(tmp_path / "missing", None)


def test_history_demo_replaces_only_its_own_files_and_only_when_asked(tmp_path: Path) -> None:
    (tmp_path / "history.sqlite").write_bytes(b"")
    (tmp_path / "preset.toml").write_text("", encoding="utf-8")
    (tmp_path / "detections" / "v1").mkdir(parents=True)
    (tmp_path / "thumbnails").mkdir()
    (tmp_path / "keep.txt").write_text("", encoding="utf-8")

    with pytest.raises(history_demo.DemoError, match="pass --force"):
        history_demo.clear_previous_demo(tmp_path, force=False)
    history_demo.clear_previous_demo(tmp_path, force=True)

    assert sorted(p.name for p in tmp_path.iterdir()) == ["keep.txt", "thumbnails"]


def test_history_demo_explains_missing_weights(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    code = history_demo.main(["--weights", str(tmp_path / "best.pt"), "--out-dir", str(tmp_path)])

    assert code == 1
    assert "weights not found" in capsys.readouterr().err
