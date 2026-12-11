"""A synthetic demo history with drawn photos, for tests, recorded fixtures, and checking the
web page without real kitchen captures.

`python -m objhist_service.demo <folder>` writes `history.sqlite`, `sequences/<session>/*.jpg`
and `preset.toml` into an empty folder and prints the environment variables that point the
service at them. Every photo is drawn here and carries made-up EXIF, including GPS, so tests
can prove the service strips it. Nothing in it is real. Each session is counted twice: once
without moves (`class-count-v1`, which the preset selects) and, when photos are drawn, once with
moves (`class-count-v2`, ADR 0012), which lines the drawn photos up from the counter's speckles.

Two sessions on 2026-12-01 at UTC-05:00 (photos numbered from 1, as the web page shows them):

- morning (10 photos, 09:00-09:54, 6 minutes apart): two cups, a plate, a glass, a fork and a
  knife; one cup is taken away after photo 3, a spoon is put down after photo 6, and the knife
  is taken away after photo 8. The landing page shows this session (apps/web/lib/landing-demo.ts),
  so it must not change without regenerating that export.
- evening (6 photos, 18:30-18:55, 5 minutes apart): a plate, a glass and a cup; a second cup
  is put down after photo 3, and the glass is moved from the back right to the front left
  after photo 4.
"""

import argparse
import math
import random
import sys
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

from objhist_core import BoundingBox, Detection, DetectorRun, FrameDetections, SessionDetections
from objhist_tracking.count_session import photo_loader, run_counter
from objhist_tracking.history_store import open_history_store
from objhist_tracking.import_detections import import_session

DEMO_DETECTOR_VERSION = "demo-detector-000000000000-single1280"
DEMO_OFFSET = timezone(timedelta(hours=-5))
IMAGE_WIDTH_PX = 1600
IMAGE_HEIGHT_PX = 1200
CLASS_NAMES = ("cup", "fork", "glass", "knife", "plate", "spoon")
COUNTER_TEXTURE_SEED = 7
COUNTER_FLECKS = 900

# Where each object sits (pixel box) when it is on the counter.
PLACES: dict[str, tuple[str, tuple[int, int, int, int]]] = {
    "cup-a": ("cup", (220, 330, 430, 560)),
    "cup-b": ("cup", (500, 250, 700, 470)),
    "cup-c": ("cup", (1080, 640, 1290, 870)),
    "plate": ("plate", (760, 520, 1180, 900)),
    "glass": ("glass", (1240, 230, 1390, 500)),
    "glass-moved": ("glass", (150, 660, 300, 930)),
    "fork": ("fork", (420, 700, 500, 1060)),
    "knife": ("knife", (560, 690, 630, 1080)),
    "spoon": ("spoon", (1330, 640, 1420, 1020)),
}


@dataclass(frozen=True)
class DemoSession:
    session_id: str
    start: datetime
    interval: timedelta
    photos: tuple[tuple[str, ...], ...]


MORNING = ("cup-a", "cup-b", "plate", "glass", "fork", "knife")
DEMO_SESSIONS = (
    DemoSession(
        "2026-12-01-0900",
        datetime(2026, 12, 1, 9, 0, tzinfo=DEMO_OFFSET),
        timedelta(minutes=6),
        (
            MORNING,
            MORNING,
            MORNING,
            ("cup-a", "plate", "glass", "fork", "knife"),
            ("cup-a", "plate", "glass", "fork", "knife"),
            ("cup-a", "plate", "glass", "fork", "knife"),
            ("cup-a", "plate", "glass", "fork", "knife", "spoon"),
            ("cup-a", "plate", "glass", "fork", "knife", "spoon"),
            ("cup-a", "plate", "glass", "fork", "spoon"),
            ("cup-a", "plate", "glass", "fork", "spoon"),
        ),
    ),
    DemoSession(
        "2026-12-01-1830",
        datetime(2026, 12, 1, 18, 30, tzinfo=DEMO_OFFSET),
        timedelta(minutes=5),
        (
            ("plate", "glass", "cup-a"),
            ("plate", "glass", "cup-a"),
            ("plate", "glass", "cup-a"),
            ("plate", "glass", "cup-a", "cup-c"),
            ("plate", "glass-moved", "cup-a", "cup-c"),
            ("plate", "glass-moved", "cup-a", "cup-c"),
        ),
    ),
)


@dataclass(frozen=True)
class DemoHistory:
    history_path: Path
    sequences_dir: Path
    preset_path: Path


def build_demo(folder: Path, *, images: bool = True) -> DemoHistory:
    """Write the demo into `folder` (which must not already hold a history)."""
    folder.mkdir(parents=True, exist_ok=True)
    history_path = folder / "history.sqlite"
    if history_path.exists():
        raise FileExistsError(f"{history_path} already exists")
    sequences_dir = folder / "sequences"
    if images:
        for session in DEMO_SESSIONS:
            for index, names in enumerate(session.photos):
                path = sequences_dir / session.session_id / _filename(index)
                path.parent.mkdir(parents=True, exist_ok=True)
                draw_photo(names, seed=index).save(path, format="JPEG", quality=88, exif=_exif())
    connection = open_history_store(history_path)
    try:
        for session in DEMO_SESSIONS:
            import_session(connection, _detections(session))
            run_counter(connection, session.session_id, DEMO_DETECTOR_VERSION, None)
            if images:
                run_counter(
                    connection,
                    session.session_id,
                    DEMO_DETECTOR_VERSION,
                    None,
                    photo_loader(sequences_dir),
                )
    finally:
        connection.close()
    preset_path = folder / "preset.toml"
    preset_path.write_text(
        'name = "demo"\n'
        'description = "Synthetic demo history (drawn photos, nothing real)"\n'
        'tracker_version = "class-count-v1"\n'
        f'detector_version = "{DEMO_DETECTOR_VERSION}"\n',
        encoding="utf-8",
    )
    return DemoHistory(history_path, sequences_dir, preset_path)


def _filename(index: int) -> str:
    return f"{index + 1:06d}.jpg"


def _detections(session: DemoSession) -> SessionDetections:
    detector = DetectorRun(
        version=DEMO_DETECTOR_VERSION,
        weights_sha256="0" * 64,
        class_names=CLASS_NAMES,
        confidence_threshold=0.25,
        settings={"imgsz": 1280},
        framework_version="demo",
    )
    frames = []
    for index, names in enumerate(session.photos):
        detections = []
        for slot, name in enumerate(names):
            class_name, (x0, y0, x1, y1) = PLACES[name]
            # Deterministic, slightly varying confidences and a 0-4 px jitter between photos.
            jitter = (index * 7 + slot * 3) % 5
            detections.append(
                Detection(
                    class_name=class_name,
                    confidence=round(0.82 + ((index + slot) % 7) * 0.02, 2),
                    box=BoundingBox(
                        x_min=x0 + jitter, y_min=y0 + jitter, x_max=x1 + jitter, y_max=y1
                    ),
                )
            )
        frames.append(
            FrameDetections(
                frame_id=f"{session.session_id}/{_filename(index)}",
                captured_at=session.start + index * session.interval,
                image_width_px=IMAGE_WIDTH_PX,
                image_height_px=IMAGE_HEIGHT_PX,
                detector_version=DEMO_DETECTOR_VERSION,
                detections=tuple(detections),
            )
        )
    return SessionDetections(
        session_id=session.session_id,
        created_at=session.start,
        capture_time_source="exif",
        detector=detector,
        frames=tuple(frames),
    )


def draw_photo(names: tuple[str, ...], seed: int = 0) -> Image.Image:
    """A flat illustration of a light wood counter with the named objects on it. Colours are
    chosen so every object, including steel cutlery and the glass, stands out clearly."""
    image = Image.new("RGB", (IMAGE_WIDTH_PX, IMAGE_HEIGHT_PX), (222, 196, 154))
    draw = ImageDraw.Draw(image)
    # Wood grain and a backsplash band, varied a little per photo like changing light.
    shade = (seed % 3) * 3
    for y in range(170, IMAGE_HEIGHT_PX, 8):
        tone = 214 + (y * 13 % 19) - shade
        draw.line([(0, y), (IMAGE_WIDTH_PX, y)], fill=(tone, tone - 26, tone - 66), width=8)
    for y in range(230, IMAGE_HEIGHT_PX, 210):
        draw.line([(0, y), (IMAGE_WIDTH_PX, y + 18)], fill=(196, 166, 120), width=3)
    draw.rectangle([0, 0, IMAGE_WIDTH_PX, 170], fill=(236, 234, 228))
    for x in range(0, IMAGE_WIDTH_PX, 120):
        draw.line([(x, 0), (x, 170)], fill=(214, 211, 203), width=3)
    draw.line([(0, 170), (IMAGE_WIDTH_PX, 170)], fill=(150, 120, 84), width=8)
    # Knots and flecks in the wood, the same in every photo: the counter's own texture, which
    # keypoint alignment lines the photos up from.
    flecks = random.Random(COUNTER_TEXTURE_SEED)
    for _ in range(COUNTER_FLECKS):
        x = flecks.randrange(0, IMAGE_WIDTH_PX)
        y = flecks.randrange(180, IMAGE_HEIGHT_PX)
        radius = flecks.randrange(3, 11)
        tone = flecks.randrange(120, 190)
        draw.ellipse(
            [x - radius, y - radius // 2, x + radius, y + radius // 2],
            fill=(tone, tone - 34, tone - 80),
        )
    for name in names:
        class_name, box = PLACES[name]
        _draw_object(image, draw, class_name, box, name)
    return image.filter(ImageFilter.GaussianBlur(radius=0.8))


SHADOW = (178, 148, 104)
STEEL = (78, 84, 94)
STEEL_EDGE = (34, 38, 44)
STEEL_SHINE = (170, 178, 190)


def _draw_object(
    image: Image.Image,
    draw: ImageDraw.ImageDraw,
    class_name: str,
    box: tuple[int, int, int, int],
    name: str,
) -> None:
    x0, y0, x1, y1 = box
    if class_name == "plate":
        draw.ellipse([x0 + 12, y0 + 16, x1 + 12, y1 + 16], fill=SHADOW)
        draw.ellipse(box, fill=(250, 250, 247), outline=(176, 172, 162), width=6)
        draw.ellipse([x0 + 70, y0 + 64, x1 - 70, y1 - 64], outline=(214, 211, 202), width=4)
    elif class_name == "cup":
        body = (
            (196, 84, 60)
            if name == "cup-a"
            else (58, 96, 140)
            if name == "cup-b"
            else (92, 130, 88)
        )
        draw.ellipse([x0 + 10, y1 - 40, x1 + 10, y1 + 10], fill=SHADOW)
        draw.rounded_rectangle([x0 + 20, y0 + 30, x1 - 50, y1 - 10], radius=24, fill=body)
        draw.ellipse([x0 + 20, y0 + 10, x1 - 50, y0 + 60], fill=(60, 40, 30))
        draw.arc([x1 - 90, y0 + 70, x1 - 5, y0 + 170], start=270, end=90, fill=body, width=18)
    elif class_name == "glass":
        draw.rounded_rectangle([x0 + 10, y0 + 14, x1 + 10, y1 + 14], radius=18, fill=SHADOW)
        draw.rounded_rectangle(box, radius=18, fill=(196, 222, 236), outline=(52, 96, 124), width=7)
        draw.rectangle([x0 + 16, y0 + 110, x1 - 16, y1 - 14], fill=(108, 168, 206))
        draw.line([(x0 + 22, y0 + 20), (x0 + 22, y1 - 24)], fill=(246, 251, 255), width=8)
    else:
        _draw_cutlery(image, draw, class_name, box)


def _draw_cutlery(
    image: Image.Image,
    draw: ImageDraw.ImageDraw,
    class_name: str,
    box: tuple[int, int, int, int],
) -> None:
    """Steel cutlery as one silhouette, so overlapping parts leave no seams: drawn into a mask,
    then given a shadow and a dark outline so it stands out on the wood."""
    x0, y0, x1, y1 = box
    cx = (x0 + x1) // 2
    mask = Image.new("L", image.size, 0)
    shape = ImageDraw.Draw(mask)
    if class_name == "fork":
        for dx in (-25, 0, 25):
            shape.rounded_rectangle([cx + dx - 6, y0, cx + dx + 6, y0 + 110], radius=6, fill=255)
        shape.rounded_rectangle([cx - 31, y0 + 88, cx + 31, y0 + 125], radius=16, fill=255)
        shape.polygon(
            [(cx - 29, y0 + 112), (cx + 29, y0 + 112), (cx + 12, y0 + 168), (cx - 12, y0 + 168)],
            fill=255,
        )
        shape.rounded_rectangle([cx - 13, y0 + 150, cx + 13, y1], radius=13, fill=255)
    elif class_name == "spoon":
        shape.ellipse([x0, y0, x1, y0 + 130], fill=255)
        shape.rounded_rectangle([cx - 12, y0 + 100, cx + 12, y1], radius=12, fill=255)
    else:
        # A table knife: a straight spine on the right, a rounded tip curving down to the
        # cutting edge on the left, a short bolster, then the handle.
        spine_x, edge_x, tip_depth = cx + 14, cx - 16, 80
        tip = [
            (
                spine_x - (spine_x - edge_x) * math.sin(math.radians(t)),
                y0 + tip_depth - tip_depth * math.cos(math.radians(t)),
            )
            for t in range(0, 91, 10)
        ]
        shape.polygon([*tip, (edge_x, y0 + 205), (spine_x, y0 + 205)], fill=255)
        shape.rounded_rectangle([cx - 15, y0 + 198, cx + 15, y0 + 218], radius=5, fill=255)
        shape.rounded_rectangle([cx - 12, y0 + 210, cx + 12, y1], radius=12, fill=255)
    outline = mask.filter(ImageFilter.MaxFilter(7))
    image.paste(SHADOW, mask=ImageChops.offset(outline, 7, 9))
    image.paste(STEEL_EDGE, mask=outline)
    image.paste(STEEL, mask=mask)
    # Highlights, inside the silhouette.
    if class_name == "spoon":
        draw.ellipse([x0 + 16, y0 + 14, x0 + 34, y0 + 70], fill=STEEL_SHINE)
    elif class_name == "knife":
        draw.line([(cx + 6, y0 + 30), (cx + 6, y0 + 190)], fill=STEEL_SHINE, width=5)
    handle_top = y0 + 230 if class_name == "knife" else y0 + 175
    draw.line([(cx - 4, handle_top), (cx - 4, y1 - 14)], fill=STEEL_SHINE, width=3)


def _exif() -> bytes:
    """Made-up EXIF with an orientation tag and GPS coordinates, so tests can check that the
    service removes metadata."""
    exif = Image.Exif()
    exif[0x0112] = 1  # Orientation: upright
    exif[0x010F] = "Demo camera"  # Make
    gps = exif.get_ifd(0x8825)
    gps[1] = "N"
    gps[2] = (42.0, 20.0, 15.0)
    gps[3] = "W"
    gps[4] = (71.0, 5.0, 30.0)
    return exif.tobytes()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("folder", type=Path, help="an empty or new folder")
    args = parser.parse_args(argv)
    try:
        demo = build_demo(args.folder)
    except FileExistsError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print("Start the service with these settings:")
    print(f"OBJHIST_HISTORY_PATH={demo.history_path.resolve()}")
    print(f"OBJHIST_SEQUENCES_DIR={demo.sequences_dir.resolve()}")
    print(f"OBJHIST_ASSISTANT_PRESET={demo.preset_path.resolve()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
