from pathlib import Path

import pytest

from objhist_detection import demo


def test_demo_defaults_to_the_best_weights_and_the_demo_folders() -> None:
    args = demo.build_parser().parse_args([])

    assert args.weights == demo.BEST_WEIGHTS
    assert demo.preview_arguments(args, "cpu") == [
        str(demo.DEMO_IMAGES_DIR),
        "--weights",
        str(demo.BEST_WEIGHTS),
        "--out-dir",
        str(demo.DEMO_OUTPUT_DIR),
        "--device",
        "cpu",
        "--no-tiled",
    ]


def test_demo_runs_named_photos_as_the_history_does() -> None:
    args = demo.build_parser().parse_args(["a.jpg", "photos", "--weights", "w.pt"])

    command = demo.preview_arguments(args, "0")

    assert command[:2] == ["a.jpg", "photos"]
    assert command[command.index("--weights") + 1] == "w.pt"
    assert command[command.index("--device") + 1] == "0"
    # Single 1280 px pass with duplicates merged, the mode the object history uses.
    assert "--no-tiled" in command
    assert "--inference-px" not in command and "--no-merge-duplicates" not in command


@pytest.mark.parametrize(
    ("cuda", "mps", "device"),
    [(True, True, "0"), (False, True, "mps"), (False, False, "cpu")],
)
def test_demo_picks_the_fastest_available_device(cuda: bool, mps: bool, device: str) -> None:
    assert demo.pick_device(cuda_available=cuda, mps_available=mps) == device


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
