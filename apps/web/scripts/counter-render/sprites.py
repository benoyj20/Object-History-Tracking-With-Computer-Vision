"""Sprites of the six detector classes for the console (/app), from objects.py's models under
the scan photo's daylight (scene.py's room and lamps, without its counter):

--turntable  Each class from TURN_ELEVATION_DEG at TURN_STEPS azimuths, orthographic and all at
             one scale (TURN_PX_PER_M), with its shadow, solid and as a cyan hologram; the
             glass and the plate look the same from every side, so they get one azimuth.
             Plus the counter top from straight above. The 3D view composes them on a canvas:
             an orthographic camera keeps every object's base point at its image's centre,
             so placing a sprite is the same projection as placing the counter.
--icons      Each class from three quarters above, framed tight, without a shadow (cut by the
             tight frame it reads as a dark box): the change log's marks.
--overlay    Each class from the scan photo's 45 degrees, framed tight, lengthwise and
             crosswise, as a cyan and an amber hologram: what a confirmed change put down or
             took away, drawn over the photo.

Writes <out>/sprites/<mode>/*.png and <out>/sprites/<mode>.json.

Run: blender -b --factory-startup -P sprites.py -- <output folder> --turntable|--icons|--overlay
     [--preview]
"""

import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).parent))
import holo as H
import objects as O
import scene as SC

ARGS = SC.ARGS
OUT = SC.OUT / "sprites"
PREVIEW = SC.PREVIEW
CM = O.CM
CLASSES = ("cup", "glass", "plate", "fork", "knife", "spoon")
# Round all the way: one azimuth stands for every other.
ROUND = {"glass", "plate"}

TURN_ELEVATION_DEG = 32.0
TURN_STEPS = 12 if PREVIEW else 48  # 7.5 degrees apart
# Every turntable sprite covers the same square of the scene, so all share one scale.
TURN_SPAN_M = 0.36  # the knife (30 cm) seen side on still fits
TURN_PX = 128 if PREVIEW else 320
TURN_PX_PER_M = TURN_PX / TURN_SPAN_M
# The counter the 3D view sets them on, and its top as a texture.
SLAB_W_M = 1.0
SLAB_D_M = 0.62
SLAB_PX_PER_M = 400 if PREVIEW else 1600

ICON_ELEVATION_DEG = 48.0
ICON_AZIMUTH_DEG = -28.0
ICON_PX = 96 if PREVIEW else 256
# Each icon's turn on the counter, so it reads at a glance: the cup's handle to the right,
# cutlery on the diagonal.
ICON_YAW_DEG = {"cup": 0, "glass": 0, "plate": 0, "fork": -45, "knife": -45, "spoon": -45}

OVERLAY_ELEVATION_DEG = 45.0  # scene.CAMERA_ELEVATION_DEG: the photos' own angle
OVERLAY_LONG_PX = 160 if PREVIEW else 512
# Lengthwise: the handle toward the camera, as placed at angle 0; crosswise: turned a
# quarter, lying left to right.
OVERLAY_YAWS = {"along": 0, "across": 90}
OVERLAY_COLOURS = {"put": H.SIGNAL_LINEAR, "took": H.WARN_LINEAR}

SAMPLES = 32 if PREVIEW else 256
FIT_MARGIN = 0.06  # share of a tight frame left clear on each side
HOLOGRAM_ALPHA = 0.5
HOLOGRAM_STRENGTH = 2.6


def stage() -> bpy.types.Object:
    """The photo's room and lamps with no counter, and a shadow catcher where its top was.
    Returns the catcher."""
    O.reset_scene()
    SC.kitchen()
    for obj in [o for o in bpy.context.scene.objects if o.type == "MESH"]:
        bpy.data.objects.remove(obj, do_unlink=True)
    # Shadows only from the ceiling lamp, nearly overhead: the window's and the bounce's
    # fall long and low, past a sprite's square, and would end in a hard edge there.
    for name in ("window", "bounce"):
        bpy.data.objects[name].data.use_shadow = False
    bpy.ops.mesh.primitive_plane_add(size=4, location=(0, 0, 0))
    catcher = bpy.context.active_object
    catcher.name = "catcher"
    catcher.is_shadow_catcher = True
    scene = bpy.context.scene
    scene.render.film_transparent = True
    scene.cycles.samples = SAMPLES
    scene.view_settings.exposure = 0.0
    return catcher


def place_at_origin(name: str, yaw_deg: float) -> list[bpy.types.Object]:
    """One object with its footprint centred on the origin: scene.place() centres cutlery on
    its spot, and plan (60, 30) is the world origin."""
    parts = SC.place(name, spot=((60, 30), yaw_deg))
    bpy.context.view_layer.update()
    return parts


def ortho_camera(elevation_deg: float, azimuth_deg: float, span_m: float) -> bpy.types.Object:
    data = bpy.data.cameras.new("sprite")
    data.type = "ORTHO"
    data.ortho_scale = span_m
    data.clip_start = 0.01
    data.clip_end = 20
    cam = bpy.data.objects.new("sprite", data)
    bpy.context.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    aim_camera(cam, Vector((0, 0, 0)), elevation_deg, azimuth_deg)
    return cam


def view_direction(elevation_deg: float, azimuth_deg: float) -> Vector:
    """From the aim point toward the camera, as journey.direction_at() measures it."""
    el, az = math.radians(elevation_deg), math.radians(azimuth_deg)
    return Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))


def aim_camera(cam: bpy.types.Object, target: Vector, elevation_deg: float, azimuth_deg: float):
    cam.matrix_world = SC.camera_pose(target, view_direction(elevation_deg, azimuth_deg), 300)


def tight_frame(cam: bpy.types.Object, objs: list[bpy.types.Object]) -> tuple[float, float]:
    """Fits the orthographic camera to the objects' silhouette plus FIT_MARGIN; returns the
    frame's width and height in metres."""
    to_camera = cam.matrix_world.inverted()
    points = [
        to_camera @ (o.matrix_world @ Vector(c))
        for o in objs
        for c in o.bound_box
        if o.type in {"MESH", "CURVE"}
    ]
    x0, x1 = min(p.x for p in points), max(p.x for p in points)
    y0, y1 = min(p.y for p in points), max(p.y for p in points)
    width, height = (x1 - x0) * (1 + 2 * FIT_MARGIN), (y1 - y0) * (1 + 2 * FIT_MARGIN)
    # Slide the camera within its own plane onto the silhouette's centre.
    cam.location += cam.matrix_world.to_3x3() @ Vector(((x0 + x1) / 2, (y0 + y1) / 2, 0))
    cam.data.ortho_scale = max(width, height)
    return width, height


def set_size(width_px: int, height_px: int) -> None:
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = width_px, height_px


def render(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.context.scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    print(f"RENDERED {path.relative_to(OUT)}")


def as_hologram(objs: list[bpy.types.Object], color) -> None:
    H.set_reveal(
        H.make_object_revealable(objs, "Z", HOLOGRAM_ALPHA, HOLOGRAM_STRENGTH, color),
        H.HIDDEN_REVEAL,
    )


def footprint_m(objs: list[bpy.types.Object]) -> dict[str, float]:
    corners = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    return {
        "w": round(max(c.x for c in corners) - min(c.x for c in corners), 4),
        "d": round(max(c.y for c in corners) - min(c.y for c in corners), 4),
        "h": round(max(c.z for c in corners), 4),
    }


# ---------------------------------------------------------------- modes


def turntable() -> dict:
    out = OUT / "turntable"
    classes = {}
    for name in CLASSES:
        steps = 1 if name in ROUND else TURN_STEPS
        footprint = None
        for variant in ("solid", "holo"):
            catcher = stage()
            objs = place_at_origin(name, 0)
            footprint = footprint_m(objs)
            if variant == "holo":
                as_hologram(objs, H.SIGNAL_LINEAR)
                catcher.hide_render = True  # light, not matter: no shadow
            cam = ortho_camera(TURN_ELEVATION_DEG, 0, TURN_SPAN_M)
            set_size(TURN_PX, TURN_PX)
            for k in range(steps):
                aim_camera(cam, Vector((0, 0, 0)), TURN_ELEVATION_DEG, k * 360 / TURN_STEPS)
                render(out / f"{name}-{variant}-{k:02d}.png")
        classes[name] = {"steps": steps, "footprint_m": footprint}
    # The counter top from straight above, lit by the same room.
    stage()
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0, 0, 0))
    top = bpy.context.active_object
    top.scale = (SLAB_W_M, SLAB_D_M, 1)
    top.data.materials.append(SC.oak())
    bpy.data.objects["catcher"].hide_render = True
    cam = ortho_camera(90, 0, SLAB_W_M)
    cam.matrix_world = Matrix.Translation((0, 0, 3))
    set_size(round(SLAB_W_M * SLAB_PX_PER_M), round(SLAB_D_M * SLAB_PX_PER_M))
    render(out / "counter-top.png")
    return {
        "elevation_deg": TURN_ELEVATION_DEG,
        "steps": TURN_STEPS,
        "px": TURN_PX,
        "px_per_m": round(TURN_PX_PER_M, 3),
        "slab_m": {"w": SLAB_W_M, "d": SLAB_D_M},
        "classes": classes,
    }


def icons() -> dict:
    out = OUT / "icons"
    for name in CLASSES:
        stage().hide_render = True
        objs = place_at_origin(name, ICON_YAW_DEG[name])
        cam = ortho_camera(ICON_ELEVATION_DEG, ICON_AZIMUTH_DEG, 1)
        tight_frame(cam, objs)
        set_size(ICON_PX, ICON_PX)
        render(out / f"{name}.png")
    return {"px": ICON_PX, "elevation_deg": ICON_ELEVATION_DEG, "azimuth_deg": ICON_AZIMUTH_DEG}


def overlay() -> dict:
    out = OUT / "overlay"
    made = {}
    for name in CLASSES:
        for yaw_key, yaw in OVERLAY_YAWS.items():
            for colour_key, colour in OVERLAY_COLOURS.items():
                catcher = stage()
                catcher.hide_render = True
                objs = place_at_origin(name, yaw)
                as_hologram(objs, colour)
                cam = ortho_camera(OVERLAY_ELEVATION_DEG, 0, 1)
                width, height = tight_frame(cam, objs)
                long_side = max(width, height)
                size = (
                    round(OVERLAY_LONG_PX * width / long_side),
                    round(OVERLAY_LONG_PX * height / long_side),
                )
                set_size(*size)
                render(out / f"{name}-{yaw_key}-{colour_key}.png")
                made[f"{name}-{yaw_key}"] = {"w": size[0], "h": size[1]}
    return {"elevation_deg": OVERLAY_ELEVATION_DEG, "sizes": made}


def main() -> None:
    modes = {"--turntable": turntable, "--icons": icons, "--overlay": overlay}
    chosen = [flag for flag in modes if flag in ARGS]
    if not chosen:
        raise SystemExit("give --turntable, --icons or --overlay")
    for flag in chosen:
        info = modes[flag]()
        name = flag.removeprefix("--")
        (OUT / f"{name}.json").write_text(json.dumps(info, indent=1))


main()
