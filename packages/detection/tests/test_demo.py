from pathlib import Path

import pytest

from objhist_detection import demo
from objhist_detection.inference_settings import pick_device


def test_demo_defaults_to_the_demo_folders_and_the_fastest_device() -> None:
    args = demo.build_parser().parse_args([])

    assert demo.preview_arguments(args, Path("best.pt")) == [
        str(demo.DEMO_IMAGES_DIR),
        "--weights",
        "best.pt",
        "--out-dir",
        str(demo.DEMO_OUTPUT_DIR),
        "--device",
        "auto",
        "--no-tiled",
    ]


def test_demo_runs_named_photos_as_the_history_does() -> None:
    args = demo.build_parser().parse_args(["a.jpg", "photos", "--device", "cpu"])

    command = demo.preview_arguments(args, Path("w.pt"))

    assert command[:2] == ["a.jpg", "photos"]
    assert command[command.index("--device") + 1] == "cpu"
    # Single 1280 px pass with duplicates merged, the mode the object history uses.
    assert "--no-tiled" in command
    assert "--inference-px" not in command and "--no-merge-duplicates" not in command


def test_demo_prefers_its_own_copy_of_the_weights(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    assert demo.default_weights() == demo.BEST_RUN_WEIGHTS

    demo.DEMO_WEIGHTS.parent.mkdir(parents=True)
    demo.DEMO_WEIGHTS.write_bytes(b"")

    assert demo.default_weights() == demo.DEMO_WEIGHTS


@pytest.mark.parametrize(
    ("cuda", "mps", "device"),
    [(True, True, "0"), (False, True, "mps"), (False, False, "cpu")],
)
def test_auto_device_picks_the_fastest_available(cuda: bool, mps: bool, device: str) -> None:
    assert pick_device(cuda_available=cuda, mps_available=mps) == device


def test_demo_explains_missing_weights(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    missing = tmp_path / "best.pt"

    assert demo.main(["photo.jpg", "--weights", str(missing)]) == 1
    assert "weights not found" in capsys.readouterr().err


def test_demo_explains_missing_photo_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    weights = tmp_path / "best.pt"
    weights.write_bytes(b"")
    monkeypatch.chdir(tmp_path)

    assert demo.main(["--weights", str(weights)]) == 1
    assert "demo/images/ does not exist" in capsys.readouterr().err
