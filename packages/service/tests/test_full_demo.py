import io
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from objhist_assistant.history_reader import HistoryReader, open_history_readonly
from objhist_assistant.presets import load_preset, resolve_preset
from objhist_core import (
    BoundingBox,
    Detection,
    DetectorRun,
    FrameDetections,
    SessionDetections,
)
from objhist_service import full_demo
from objhist_service.demo import DEMO_DETECTOR_VERSION, build_demo
from objhist_service.demo_console import Console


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

    def run(arguments: list[str], **_: object) -> subprocess.CompletedProcess[str]:
        calls.append(arguments)
        return subprocess.CompletedProcess(arguments, 0, stdout="Done in 1s\n", stderr="")

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(full_demo.subprocess, "run", run)

    console = Console(io.StringIO(), colours=False)
    full_demo.install_web_packages(console, "pnpm")
    (tmp_path / "apps" / "web" / "node_modules").mkdir(parents=True)
    full_demo.install_web_packages(console, "pnpm")

    # The lockfile's versions, once: a second run finds the packages installed.
    assert calls == [["pnpm", "install", "--frozen-lockfile"]]


def _frame(detections: tuple[Detection, ...]) -> FrameDetections:
    return FrameDetections(
        frame_id="s/at-00001.0s.jpg",
        captured_at=datetime(2026, 12, 9, 16, 3, 31, tzinfo=timezone(timedelta(hours=-5))),
        image_width_px=300,
        image_height_px=300,
        detector_version="det-v1",
        detections=detections,
    )


def _detection(name: str, confidence: float, x: float, y: float) -> Detection:
    return Detection(
        class_name=name,
        confidence=confidence,
        box=BoundingBox(x_min=x, y_min=y, x_max=x + 20, y_max=y + 20),
    )


def test_full_demo_prints_a_photos_boxes_as_a_table() -> None:
    frame = _frame(
        (
            _detection("plate", 0.97, 140, 140),
            _detection("cup", 0.9, 240, 10),
            _detection("cup", 0.81, 10, 250),
        )
    )

    # Sorted by class, then left to right; "where" is the third of the photo the centre is in.
    assert full_demo.describe_frame(frame) == [
        "s/at-00001.0s.jpg, taken 4:03:31 pm, 300 x 300 px: 3 objects found",
        "  class   confidence  where         box in pixels (left, top) to (right, bottom)",
        "  cup           0.81  bottom left   (10, 250) to (30, 270)",
        "  cup           0.90  top right     (240, 10) to (260, 30)",
        "  plate         0.97  centre        (140, 140) to (160, 160)",
    ]
    assert full_demo.describe_frame(_frame(()))[0].endswith("0 objects found")


def test_full_demo_reads_the_first_photo_of_the_detectors_file(tmp_path: Path) -> None:
    first = _frame((_detection("cup", 0.9, 10, 10),))
    second = first.model_copy(
        update={
            "frame_id": "s/at-00002.0s.jpg",
            "captured_at": first.captured_at + timedelta(seconds=1),
        }
    )
    session = SessionDetections(
        session_id="s",
        created_at=first.captured_at,
        capture_time_source="manifest",
        detector=DetectorRun(
            version="det-v1",
            weights_sha256="0" * 64,
            class_names=("cup",),
            confidence_threshold=0.25,
            settings={},
            framework_version="test",
        ),
        frames=(first, second),
    )
    path = tmp_path / "s.json"
    path.write_text(session.model_dump_json(), encoding="utf-8")

    assert full_demo.first_frame(path) == first


def test_full_demo_tells_what_to_try_on_the_page() -> None:
    recorded = full_demo.RecordedDemo(
        history_lines=[], photo_count=36, change_count=22, detector_version="det-v1"
    )

    with_claude = full_demo.ready_instructions(recorded, opened=True, assistant_configured=True)
    without = full_demo.ready_instructions(recorded, opened=False, assistant_configured=False)

    assert (
        with_claude[0]
        == "The web page is ready: http://127.0.0.1:3000/app  (opened in your browser)"
    )
    text = "\n".join(with_claude)
    assert "36 photos" in text and "22 changes" in text
    assert "When was the plate taken away?" in text
    assert "Press Ctrl+C here to stop" in text
    assert without[0].endswith("(open it in your browser)")
    assert "assistant is not configured" in "\n".join(without)


def _recorded(detector: str = "det-v1") -> dict[str, object]:
    response = {
        "text": "The plate was taken away between 4:04:04 and 4:04:07 pm.",
        "model": "claude-test",
        "prompt_version": "assistant-prompt-v14",
        "data": {"detector_version": detector},
        "check": {
            "claims": [
                {"text": "between 4:04:04 and 4:04:07 pm", "status": "supported"},
                {"text": "2 cups", "status": "unsupported"},
            ]
        },
        "evidence": [
            {"tool": "class_events", "arguments": {"class_name": "plate", "session_id": None}},
            {"tool": "class_events", "arguments": {"class_name": "plate", "session_id": None}},
        ],
    }
    return {
        "recorded_at": "2026-12-13T23:33:09+00:00",
        "answers": [{"question": "When was the plate taken away?", "response": response}],
    }


def test_full_demo_shows_recorded_answers_with_their_lookups_and_check() -> None:
    assert full_demo.recorded_answer_lines(_recorded(), "det-v1") == [
        "Q: When was the plate taken away?",
        "   The plate was taken away between 4:04:04 and 4:04:07 pm.",
        "   Looked up: class_events (class_name plate)",
        "   Check: 1 of 2 times and counts found in the lookups",
        "",
        "Recorded 2026-12-13 with claude-test (assistant-prompt-v14) on this same history.",
    ]


def test_full_demo_refuses_answers_recorded_on_another_history() -> None:
    with pytest.raises(full_demo.DemoError, match="recorded with detector det-v0"):
        full_demo.recorded_answer_lines(_recorded("det-v0"), "det-v1")
    with pytest.raises(full_demo.DemoError, match="holds no answers"):
        full_demo.recorded_answer_lines({"answers": []}, "det-v1")
