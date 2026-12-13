"""Demo: run the trained counter detector on a few photos and draw what it finds.

    uv run python -m objhist_detection.demo                     # photos in demo/images/
    uv run python -m objhist_detection.demo path/to/photo.jpg   # or name photos or folders

Uses the project's current best detector (YOLO26s fine-tuned on counter photos, see
`docs/detector-results.md`) the way the object history runs it: one 1280 px pass with
overlapping boxes merged, confidence at least 0.25. For each photo it prints what it found and
writes a copy with the boxes drawn, plus `detections.json` (weights hash, settings, and every
box), to `demo/output/`. It runs on an NVIDIA GPU or Apple GPU when one is available, otherwise
on the CPU, which takes a few seconds a photo.

This is `objhist_detection.preview` with the demo's defaults filled in.
"""

import argparse
import sys
from collections.abc import Sequence
from pathlib import Path

from objhist_detection import preview

BEST_WEIGHTS = Path(
    "runs/detect/yolo26s-counter-random-relabeled-flipud-2026-10-28-1280-e15/weights/best.pt"
)
DEMO_IMAGES_DIR = Path("demo/images")
DEMO_OUTPUT_DIR = Path("demo/output")
AUTO_DEVICE = "auto"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "photos",
        nargs="*",
        type=Path,
        help=f"photos or folders of photos (default: {DEMO_IMAGES_DIR.as_posix()}/)",
    )
    parser.add_argument("--weights", type=Path, default=BEST_WEIGHTS, help="detector weights")
    parser.add_argument("--out-dir", type=Path, default=DEMO_OUTPUT_DIR)
    parser.add_argument(
        "--device",
        default=AUTO_DEVICE,
        help="'auto' (CUDA, then Apple GPU, then CPU), a CUDA device index, 'mps' or 'cpu'",
    )
    return parser


def pick_device(*, cuda_available: bool, mps_available: bool) -> str:
    if cuda_available:
        return "0"
    if mps_available:
        return "mps"
    return "cpu"


def preview_arguments(args: argparse.Namespace, device: str) -> list[str]:
    """The `preview` command line that runs the demo."""
    photos = args.photos or [DEMO_IMAGES_DIR]
    return [
        *(str(photo) for photo in photos),
        "--weights",
        str(args.weights),
        "--out-dir",
        str(args.out_dir),
        "--device",
        device,
        "--no-tiled",
    ]


def _available_device() -> str:
    # Imported here so `--help` and missing-file errors do not load PyTorch.
    import torch

    return pick_device(
        cuda_available=torch.cuda.is_available(),
        mps_available=torch.backends.mps.is_available(),
    )


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if not args.weights.is_file():
        print(
            f"error: weights not found at {args.weights}. Put the trained best.pt there, "
            "or pass --weights <path to best.pt>.",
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
    device = _available_device() if args.device == AUTO_DEVICE else args.device
    print(f"detector: {args.weights}  device: {device}")
    return preview.main(preview_arguments(args, device))


if __name__ == "__main__":
    sys.exit(main())
