import subprocess
from pathlib import Path

import pytest

from objhist_assistant.history_reader import HistoryReader, open_history_readonly
from objhist_assistant.presets import load_preset, resolve_preset
from objhist_service import full_demo
from objhist_service.demo import DEMO_DETECTOR_VERSION, build_demo


def _reader(history: Path, preset: Path) -> HistoryReader:
    connection = open_history_readonly(history)
    return HistoryReader(connection, resolve_preset(connection, load_preset(str(preset))))


def test_full_demo_prints_each_change_as_the_interval_between_two_photos(
    tmp_path: Path,
) -> None:
    demo = build_demo(tmp_path, images=False)
    reader = _reader(demo.history_path, demo.preset_path)

    # The synthetic morning: a cup taken away after photo 3, a spoon put down after photo 6
    # and the knife taken away after photo 8, photos 6 minutes apart from 9:00.
    assert full_demo.describe_session(reader, "2026-12-01-0900") == [
        "Session 2026-12-01-0900: 10 photos on December 1, 9:00:00 am to 9:54:00 am (UTC-05:00)",
        "  at the first photo: cup 2, fork 1, glass 1, knife 1, plate 1",
        "  between 9:12:00 am and 9:18:00 am: cup taken away (2 -> 1)",
        "  between 9:30:00 am and 9:36:00 am: spoon put down (0 -> 1)",
        "  between 9:42:00 am and 9:48:00 am: knife taken away (1 -> 0)",
        "  at the last photo: cup 1, fork 1, glass 1, plate 1, spoon 1",
        "  3 changes; 0 moves on the counter",
    ]
    # The evening: a second cup put down after photo 3, and the glass moved after photo 4.
    assert full_demo.describe_session(reader, "2026-12-01-1830")[2:] == [
        "  between 6:40:00 pm and 6:45:00 pm: cup put down (1 -> 2)",
        "  at the last photo: cup 2, glass 1, plate 1",
        "  1 change; 1 move on the counter",
    ]


def test_full_demo_preset_selects_the_counting_run_of_its_detector(tmp_path: Path) -> None:
    demo = build_demo(tmp_path, images=False)
    preset = tmp_path / "demo-preset.toml"
    preset.write_text(full_demo.preset_text(DEMO_DETECTOR_VERSION), encoding="utf-8")

    reader = _reader(demo.history_path, preset)

    assert [s.session_id for s in reader.sessions()] == ["2026-12-01-0900", "2026-12-01-1830"]


def test_full_demo_runs_the_pipeline_commands_with_its_settings(tmp_path: Path) -> None:
    out = tmp_path / "history"
    history = out / "h.sqlite"

    photos = full_demo.preview_arguments(Path("img"), Path("w.pt"), Path("o"), "auto")
    detect = full_demo.detect_arguments(["a", "b"], Path("s"), Path("w.pt"), out, "auto")
    imported = full_demo.import_arguments(out, "det-v1", history)
    counts = full_demo.count_arguments(["a", "b"], "det-v1", history, moves=False)
    moves = full_demo.count_arguments(["a"], "det-v1", history, moves=True)

    # Both detector steps run one 1280 px pass with duplicates merged, as the history does.
    assert photos == [
        "objhist_detection.preview",
        "img",
        "--weights",
        "w.pt",
        "--out-dir",
        "o",
        "--device",
        "auto",
        "--no-tiled",
    ]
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
    # The detector writes into a folder per version; the import reads that folder.
    assert imported == [
        "objhist_tracking.import_detections",
        str(out / "detections" / "det-v1"),
        "--history",
        str(history),
    ]
    assert counts == [
        "objhist_tracking.count_session",
        "a",
        "b",
        "--detector",
        "det-v1",
        "--history",
        str(history),
    ]
    assert moves[-1] == "--moves"


def test_full_demo_settings_win_over_a_loaded_env_file() -> None:
    settings = full_demo.service_settings(Path("demo/history"), Path("demo/sessions"))
    loaded = {"OBJHIST_ASSISTANT_PRESET": "default", "PATH": "/bin"}

    environment = full_demo.service_environment(loaded, settings)

    assert settings == {
        "OBJHIST_HISTORY_PATH": "demo/history/history.sqlite",
        "OBJHIST_SEQUENCES_DIR": "demo/sessions",
        "OBJHIST_VIDEO_SESSIONS_DIR": "demo/sessions",
        "OBJHIST_ASSISTANT_PRESET": "demo/history/preset.toml",
        "OBJHIST_THUMBNAIL_DIR": "demo/history/thumbnails",
    }
    assert environment["OBJHIST_ASSISTANT_PRESET"] == "demo/history/preset.toml"
    assert environment["PATH"] == "/bin"


def test_full_demo_web_page_talks_to_the_demo_service() -> None:
    assert full_demo.web_command("pnpm") == [
        "pnpm",
        "--filter",
        "@objhist/web",
        "dev",
        "--port",
        "3000",
    ]
    environment = full_demo.web_environment({"OBJHIST_API_URL": "http://example.test:9"})
    assert environment["OBJHIST_API_URL"] == "http://127.0.0.1:8000"


def test_full_demo_finds_session_folders(tmp_path: Path) -> None:
    for name in ("b", "a"):
        (tmp_path / name).mkdir()
    (tmp_path / "notes.txt").write_text("not a session", encoding="utf-8")

    assert full_demo.find_sessions(tmp_path) == ["a", "b"]
    with pytest.raises(full_demo.DemoError, match="does not exist"):
        full_demo.find_sessions(tmp_path / "missing")
    with pytest.raises(full_demo.DemoError, match="no session folders"):
        full_demo.find_sessions(tmp_path / "a")


def test_full_demo_replaces_only_its_own_files(tmp_path: Path) -> None:
    (tmp_path / "history.sqlite").write_bytes(b"")
    (tmp_path / "preset.toml").write_text("", encoding="utf-8")
    (tmp_path / "service.env").write_text("", encoding="utf-8")
    (tmp_path / "detections" / "v1").mkdir(parents=True)
    (tmp_path / "thumbnails").mkdir()
    (tmp_path / "keep.txt").write_text("", encoding="utf-8")

    full_demo.clear_previous_demo(tmp_path)

    assert sorted(p.name for p in tmp_path.iterdir()) == ["keep.txt", "thumbnails"]


def test_full_demo_explains_missing_weights(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    code = full_demo.main(["--weights", str(tmp_path / "best.pt"), "--no-web"])

    assert code == 1
    assert "weights not found" in capsys.readouterr().err


def test_full_demo_installs_the_web_packages_only_when_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[list[str]] = []

    def run(arguments: list[str], **_: object) -> subprocess.CompletedProcess[bytes]:
        calls.append(arguments)
        return subprocess.CompletedProcess(arguments, 0)

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(full_demo.subprocess, "run", run)

    full_demo.install_web_packages("pnpm")
    (tmp_path / "apps" / "web" / "node_modules").mkdir(parents=True)
    full_demo.install_web_packages("pnpm")

    # The lockfile's versions, once: a second run finds the packages installed.
    assert calls == [["pnpm", "install", "--frozen-lockfile"]]
