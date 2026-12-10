"""Export the console's (/app) Blender renders.

Reads what sprites.py, journey.py --empty, journey.py --assemble and setup.py wrote and writes,
under public/console/:

- turntable/<class>-solid.webp and -holo.webp: each class's azimuths as one sheet (TURN_COLUMNS
  across), and counter-top.webp, for the 3D view;
- icons/<class>.webp: the change log's marks;
- overlay/<class>-<along|across>-<put|took>.webp: holograms of what a change put down or took
  away;
- empty.webp: the bare night counter, for the empty state; progress/frame-NN.webp: the
  assembly at PROGRESS_FRAMES moments, for a video job's progress;
- setup.mp4 and setup.webp: the "prop the phone up" loop and its still;

and lib/console-renders.ts with every path and the numbers the canvas needs. Every asset gets
a provenance sidecar. Run from the repository root with the uv environment:

    uv run --no-sync python apps/web/scripts/counter-render/export_console.py \\
        --sprites <dir> --journey <dir> --assembly <dir> --setup <dir>
    pnpm --dir apps/web exec prettier --write lib/console-renders.ts
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
from export import WEB_DIR, save_webp, write_provenance

OUT = WEB_DIR / "public" / "console"
MODULE_OUT = WEB_DIR / "lib" / "console-renders.ts"
EXPORTER = "export_console.py"
CLASSES = ("cup", "glass", "plate", "fork", "knife", "spoon")
TURN_COLUMNS = 8
SPRITE_QUALITY = 86
# The video job's picture: this many moments of the assembly, each shown once the job
# reaches its share of the work.
PROGRESS_FRAMES = 24
PROGRESS_WIDTH_PX = 960
SETUP_CRF = 22


def fresh(folder: Path) -> Path:
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    return folder


def sheet(paths: list[Path]) -> Image.Image:
    frames = [Image.open(p).convert("RGBA") for p in paths]
    w, h = frames[0].size
    columns = min(TURN_COLUMNS, len(frames))
    rows = math.ceil(len(frames) / columns)
    out = Image.new("RGBA", (w * columns, h * rows), (0, 0, 0, 0))
    for k, frame in enumerate(frames):
        out.paste(frame, ((k % columns) * w, (k // columns) * h))
    return out


def export_turntable(src: Path) -> dict:
    info = json.loads((src / "turntable.json").read_text(encoding="utf-8"))
    out = fresh(OUT / "turntable")
    classes = {}
    for name in CLASSES:
        spec = info["classes"][name]
        entry = {
            "steps": spec["steps"],
            "columns": min(TURN_COLUMNS, spec["steps"]),
            "footprintM": spec["footprint_m"],
        }
        for variant in ("solid", "holo"):
            paths = [
                src / "turntable" / f"{name}-{variant}-{k:02d}.png" for k in range(spec["steps"])
            ]
            save_webp(
                sheet(paths),
                out / f"{name}-{variant}.webp",
                f"{spec['steps']} turns as one sheet",
                script="sprites.py",
                staging=f"a {name} model from {info['elevation_deg']} degrees up, orthographic, "
                + ("solid with its shadow" if variant == "solid" else "as a hologram"),
                quality=SPRITE_QUALITY,
                exporter=EXPORTER,
            )
            entry[variant] = f"/console/turntable/{name}-{variant}.webp"
        classes[name] = entry
    top = Image.open(src / "turntable" / "counter-top.png").convert("RGB")
    save_webp(
        top,
        out / "counter-top.webp",
        "the top seen straight down",
        script="sprites.py",
        staging="an oak counter top in the scan photo's daylight",
        exporter=EXPORTER,
    )
    return {
        "elevationDeg": info["elevation_deg"],
        "steps": info["steps"],
        "framePx": info["px"],
        "pxPerM": info["px_per_m"],
        "slab": {
            "wM": info["slab_m"]["w"],
            "dM": info["slab_m"]["d"],
            "top": "/console/turntable/counter-top.webp",
        },
        "classes": classes,
    }


def export_icons(src: Path) -> dict:
    info = json.loads((src / "icons.json").read_text(encoding="utf-8"))
    out = fresh(OUT / "icons")
    icons = {}
    for name in CLASSES:
        save_webp(
            Image.open(src / "icons" / f"{name}.png").convert("RGBA"),
            out / f"{name}.webp",
            "an icon",
            script="sprites.py",
            staging=f"a {name} model from three quarters above",
            quality=SPRITE_QUALITY,
            exporter=EXPORTER,
        )
        icons[name] = f"/console/icons/{name}.webp"
    return {"px": info["px"], "src": icons}


def export_overlays(src: Path) -> dict:
    info = json.loads((src / "overlay.json").read_text(encoding="utf-8"))
    out = fresh(OUT / "overlay")
    overlays: dict[str, dict] = {}
    for name in CLASSES:
        overlays[name] = {}
        for yaw in ("along", "across"):
            size = info["sizes"][f"{name}-{yaw}"]
            entry = {"w": size["w"], "h": size["h"]}
            for colour, what in (("put", "cyan: put down"), ("took", "amber: taken away")):
                file = f"{name}-{yaw}-{colour}.webp"
                save_webp(
                    Image.open(src / "overlay" / f"{name}-{yaw}-{colour}.png").convert("RGBA"),
                    out / file,
                    f"a hologram, {what}",
                    script="sprites.py",
                    staging=f"a {name} model from the photos' 45 degrees, {yaw} the view",
                    quality=SPRITE_QUALITY,
                    exporter=EXPORTER,
                )
                entry[colour] = f"/console/overlay/{file}"
            overlays[name][yaw] = entry
    return overlays


def export_journey(src: Path, assembly: Path) -> dict:
    """The bare counter (from `src`), and the assembly (rendered into `assembly`) at
    PROGRESS_FRAMES moments for a job's progress."""
    staging = "the demo counter at night under a pendant light"
    empty = Image.open(src / "empty.png").convert("RGB")
    save_webp(
        empty,
        OUT / "empty.webp",
        "the counter with nothing on it",
        script="journey.py --empty",
        staging=staging,
        exporter=EXPORTER,
    )
    frames = sorted((assembly / "assemble").glob("frame-*.png"))
    if not frames:
        raise ValueError(f"no assembly frames in {assembly / 'assemble'}")
    out = fresh(OUT / "progress")
    srcs = []
    for k in range(PROGRESS_FRAMES):
        frame = Image.open(frames[round(k * (len(frames) - 1) / (PROGRESS_FRAMES - 1))])
        frame = frame.convert("RGB")
        frame = frame.resize(
            (PROGRESS_WIDTH_PX, round(frame.height * PROGRESS_WIDTH_PX / frame.width)),
            Image.Resampling.LANCZOS,
        )
        name = f"frame-{k:02d}.webp"
        save_webp(
            frame,
            out / name,
            f"progress picture {k + 1} of {PROGRESS_FRAMES}",
            script="journey.py --assemble",
            staging=staging + ", assembling",
            quality=78,
            exporter=EXPORTER,
        )
        srcs.append(f"/console/progress/{name}")
    return {
        "empty": {"src": "/console/empty.webp", "width": empty.width, "height": empty.height},
        "progress": srcs,
    }


def export_setup(src: Path) -> dict:
    info = json.loads((src / "setup.json").read_text(encoding="utf-8"))
    frames = sorted((src / "setup").glob("frame-*.png"))
    if not frames:
        raise ValueError(f"no setup frames in {src / 'setup'}")
    video = OUT / "setup.mp4"
    video.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-framerate",
            str(info["fps"]),
            "-i",
            str(src / "setup" / "frame-%04d.png"),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            str(SETUP_CRF),
            "-preset",
            "slow",
            "-movflags",
            "+faststart",
            "-an",
            str(video),
        ],
        check=True,
        timeout=600,
    )
    write_provenance(
        video,
        "Origin: not generated by a video model. 3D animation made with Blender 4.5 (Cycles) by "
        "apps/web/scripts/counter-render/setup.py: a phone propped up facing the demo counter, "
        f"its screen showing what it films; no real kitchen. Encoded to H.264 by {EXPORTER}.",
    )
    still = Image.open(frames[0]).convert("RGB")
    save_webp(
        still,
        OUT / "setup.webp",
        "the loop's first frame",
        script="setup.py",
        staging="a phone propped up facing the demo counter",
        exporter=EXPORTER,
    )
    return {
        "video": "/console/setup.mp4",
        "still": "/console/setup.webp",
        "width": still.width,
        "height": still.height,
        "seconds": round(len(frames) / info["fps"], 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--sprites", type=Path, required=True, help="sprites.py's <out>/sprites")
    parser.add_argument(
        "--journey", type=Path, required=True, help="journey.py --empty's output folder"
    )
    parser.add_argument(
        "--assembly", type=Path, required=True, help="journey.py --assemble's output folder"
    )
    parser.add_argument("--setup", type=Path, required=True, help="setup.py's output folder")
    args = parser.parse_args()

    turntable = export_turntable(args.sprites)
    icons = export_icons(args.sprites)
    overlays = export_overlays(args.sprites)
    journey = export_journey(args.journey, args.assembly)
    setup = export_setup(args.setup)

    def literal(value: object) -> str:
        return json.dumps(value, indent=2)

    MODULE_OUT.write_text(
        f"""/*
 * The console's Blender renders (3D renders of the six modelled classes and the demo
 * counter, never a real kitchen). Generated by
 * apps/web/scripts/counter-render/export_console.py; never hand-edit the numbers.
 */

export interface TurntableClass {{
  /** Azimuths in the sheet: 1 for a class that looks the same from every side. */
  steps: number;
  columns: number;
  /** The model's size at turn 0: width (x), depth (y) and height, in metres. */
  footprintM: {{ w: number; d: number; h: number }};
  solid: string;
  holo: string;
}}

/**
 * Orthographic sprites from `elevationDeg`, one every 360 / `steps` degrees of camera
 * azimuth, all at `pxPerM`. Each object's base point is at its frame's centre.
 */
export const TURNTABLE: {{
  elevationDeg: number;
  steps: number;
  framePx: number;
  pxPerM: number;
  slab: {{ wM: number; dM: number; top: string }};
  classes: Record<string, TurntableClass>;
}} = {literal(turntable)};

/** The change log's marks: each class from three quarters above. */
export const CLASS_ICONS: {{ px: number; src: Record<string, string> }} = {literal(icons)};

export interface OverlaySprite {{
  w: number;
  h: number;
  /** Cyan: put down. */
  put: string;
  /** Amber: taken away. */
  took: string;
}}

/** Holograms of each class from the photos' 45 degrees, lengthwise and crosswise. */
export const CHANGE_OVERLAYS: Record<
  string,
  {{ along: OverlaySprite; across: OverlaySprite }}
> = {literal(overlays)};

/** The bare night counter, and the assembly at moments for a video job's progress. */
export const CONSOLE_SCENES: {{
  empty: {{ src: string; width: number; height: number }};
  progress: string[];
}} = {literal(journey)};

/** "Prop the phone up": a short loop and its still. */
export const SETUP_LOOP: {{
  video: string;
  still: string;
  width: number;
  height: number;
  seconds: number;
}} = {literal(setup)};
""",
        encoding="utf-8",
    )
    print(f"wrote public/console and {MODULE_OUT.name}")


if __name__ == "__main__":
    main()
