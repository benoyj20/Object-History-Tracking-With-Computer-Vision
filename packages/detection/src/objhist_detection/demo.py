"""Demo: run the trained counter detector on a few photos and draw what it finds.

    uv run python -m objhist_detection.demo                     # photos in demo/images/
    uv run python -m objhist_detection.demo path/to/photo.jpg   # or name photos or folders

Uses the project's current best detector (YOLO26s fine-tuned on counter photos, see
`docs/detector-results.md`) the way the object history runs it: one 1280 px pass with
overlapping boxes merged, confidence at least 0.25. For each photo it prints what it found and
writes a copy with the boxes drawn, plus `detections.json` (weights hash, settings, and every
box), to `demo/output/`. It runs on an NVIDIA GPU or Apple GPU when one is available, otherwise
on the CPU, which takes a few seconds a photo.

The weights are `demo/model/<run name>.pt` when that file exists (a copy handed out with the
demo), otherwise the training run's own `best.pt` under `runs/`.

This is `objhist_detection.preview` with the demo's defaults filled in.
"""

import argparse
import sys
from collections.abc import Sequence
from pathlib import Path

from objhist_detection import preview
from objhist_detection.inference_settings import AUTO_DEVICE, DEVICE_HELP

BEST_RUN_WEIGHTS = Path(
    "runs/detect/yolo26s-counter-random-relabeled-flipud-2026-10-28-1280-e15/weights/best.pt"
)
DEMO_WEIGHTS = Path("demo/model") / f"{BEST_RUN_WEIGHTS.parent.parent.name}.pt"
"""A copy handed out with the demo. Named after its run, because `detect` names the detector
version after the run (`<run>/weights/best.pt`, otherwise the file's own name)."""
DEMO_IMAGES_DIR = Path("demo/images")
DEMO_OUTPUT_DIR = Path("demo/output")


def default_weights() -> Path:
    """The demo's copy of the best weights when present, else the training run's file."""
    return DEMO_WEIGHTS if DEMO_WEIGHTS.is_file() else BEST_RUN_WEIGHTS


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "photos",
        nargs="*",
        type=Path,
        help=f"photos or folders of photos (default: {DEMO_IMAGES_DIR.as_posix()}/)",
    )
    parser.add_argument(
        "--weights",
        type=Path,
        help=f"detector weights (default: {DEMO_WEIGHTS.as_posix()}, else the best run's)",
    )
    parser.add_argument("--out-dir", type=Path, default=DEMO_OUTPUT_DIR)
    parser.add_argument("--device", default=AUTO_DEVICE, help=DEVICE_HELP)
    return parser


def preview_arguments(args: argparse.Namespace, weights: Path) -> list[str]:
    """The `preview` command line that runs the demo."""
    photos = args.photos or [DEMO_IMAGES_DIR]
    return [
        *(str(photo) for photo in photos),
        "--weights",
        str(weights),
        "--out-dir",
        str(args.out_dir),
        "--device",
        args.device,
        "--no-tiled",
    ]


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    weights: Path = args.weights or default_weights()
    if not weights.is_file():
        print(
            f"error: weights not found at {weights}. Copy the trained best.pt to "
            f"{DEMO_WEIGHTS.as_posix()}, or pass --weights <path to best.pt>.",
            file=sys.stderr,
        )
        return 1
    if not args.photos and not DEMO_IMAGES_DIR.is_dir():
        print(
            f"error: no photos given and {DEMO_IMAGES_DIR.as_posix()}/ does not exist. Put a few "
            "counter photos there, or name photos on the command line.",
            file=sys.stderr,
        )
        return 1
    return preview.main(preview_arguments(args, weights))


if __name__ == "__main__":
    sys.exit(main())
