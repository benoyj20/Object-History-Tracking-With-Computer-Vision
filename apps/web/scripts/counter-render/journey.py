"""The landing page's opening shot, from scene.py's scene, with its own camera and light so
it never repeats the scan photo's view:

--assemble       ASSEMBLE_FRAMES of a cinematic shot at ASSEMBLE_FPS (16:9, from the front
                 right swinging toward straight on, shallow focus, motion blur, bloom), lit at
                 night: a warm pendant over the setting, moonlight in the window, a cyan strip
                 at the wall's foot. Out of a dark void the counter sweeps into existence, then
                 each object drops in as a hologram and solidifies from the bottom up, while
                 the camera dollies in. The motion is keyframed, so Cycles blurs it between
                 frames. Writes assemble/frame-NNNN.png and assemble.json (each frame's camera
                 and how many objects have landed).
--empty          One frame of the same night set at the shot's final camera with nothing on
                 the counter: empty.png, for the console's empty state.

Run: blender -b --factory-startup -P journey.py -- <output folder> --assemble|--empty [--preview]
"""

import json
import math
import random
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Vector

sys.path.insert(0, str(Path(__file__).parent))
import fittings as F
import holo as H
import objects as O
import scene as SC

ARGS = SC.ARGS
OUT = SC.OUT
PREVIEW = SC.PREVIEW
CM = O.CM

# ---------------------------------------------------------------- shared


def hero_scene() -> dict[str, list[bpy.types.Object]]:
    """The kitchen and the hero state's six objects, exactly as scene.py places them."""
    O.reset_scene()
    SC.kitchen()
    parts = {name: SC.place(name) for name in SC.PLACEMENT}
    bpy.context.view_layer.update()
    return parts


def set_size(size_px: tuple[int, int]) -> None:
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = size_px


def render(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.context.scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    print(f"RENDERED {path.name}")


def smootherstep(t: float) -> float:
    t = min(1.0, max(0.0, t))
    return t * t * t * (t * (6 * t - 15) + 10)


def ease_out(t: float) -> float:
    t = min(1.0, max(0.0, t))
    return 1 - (1 - t) ** 3


def span(progress: float, start: float, length: float) -> float:
    """0 before `start`, 1 after `start + length`, linear between."""
    return min(1.0, max(0.0, (progress - start) / length))


def direction_at(elevation_deg: float, azimuth_deg: float) -> Vector:
    """From the aim point toward the camera, as scene.camera_view() measures it."""
    el, az = math.radians(elevation_deg), math.radians(azimuth_deg)
    return Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))


def bounds(objs: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    corners = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    lo = Vector(min(c[i] for c in corners) for i in range(3))
    hi = Vector(max(c[i] for c in corners) for i in range(3))
    return lo, hi


def kitchen_parts() -> tuple[list[bpy.types.Object], list[bpy.types.Object]]:
    """The counter with its cabinet and fittings, and the backsplash with the hood and the
    pendant: kitchen()
    and fittings.build() leave them unparented."""
    loose = [o for o in bpy.context.scene.objects if o.type == "MESH" and o.parent is None]
    wall = [o for o in loose if o.name == "backsplash" or o.name.startswith(("hood", "pendant"))]
    return [o for o in loose if o not in wall], wall


# ---------------------------------------------------------------- assemble

# --stills renders only these frames, at full quality: the set sweeping in, the drops, the
# finished counter.
STILLS = "--stills" in ARGS
STILL_FRAMES = (
    tuple(int(f) for f in ARGS[ARGS.index("--still-frames") + 1].split(","))
    if "--still-frames" in ARGS
    else (40, 75, 120, 194)
)
# 6.5 seconds at 30 frames a second; a preview plays the same 6.5 s at a fifth of the rate.
ASSEMBLE_FPS = 6 if PREVIEW else 30
ASSEMBLE_FRAMES = 39 if PREVIEW else 195
ASSEMBLE_PX = (640, 360) if PREVIEW else (1920, 1080)
ASSEMBLE_SAMPLES = 16 if PREVIEW else 96
# Half a frame open: the drops and the dolly blur like a film camera's.
SHUTTER_FRAMES = 0.5
# A wide cinema lens, about 54 degrees across the 16:9 frame: the setting with the kitchen
# around it (sink, hob and hood), filling the page's full width.
ASSEMBLE_LENS_MM = 35.0
ASSEMBLE_FSTOP = 2.8
# The empty still has no subject to focus on: stopped down, the whole counter is sharp.
EMPTY_FSTOP = 8.0
# ...from the closing camera, so the empty state shows the hero's kitchen.
EMPTY_DOLLY_T = 1.0
# The objects sit right of centre, leaving the left of the frame (the sink) to the page's
# headline; shifted up, the frame holds the hood over the hob.
ASSEMBLE_SHIFT_X = -0.12
ASSEMBLE_SHIFT_Y = 0.1
# The dolly: an orbit from the hob's side, higher, round to the sink's side, where the
# counter runs away to the hob and hood on the right and the fork stands clear of the plate.
ASSEMBLE_START = {"elevation_deg": 30.0, "azimuth_deg": 58.0, "distance_cm": 250.0}
ASSEMBLE_END = {"elevation_deg": 18.0, "azimuth_deg": -30.0, "distance_cm": 240.0}
# When each part of the scene arrives, as shares of the sequence.
COUNTER_SWEEP = (0.02, 0.22)  # start, length: left to right across the slab
WALL_SWEEP = (0.10, 0.22)
ARRIVALS = {  # start of the drop; the plate first, the spoon (the morning's last change) last
    "plate": 0.24,
    "cup": 0.33,
    "glass": 0.41,
    "fork": 0.49,
    "knife": 0.55,
    "spoon": 0.62,
}
DROP_SHARE = 0.09
SOLIDIFY_SHARE = 0.08
DROP_HEIGHT_CM = 26.0
DROP_SPIN_DEG = 28.0
# The void around the counter: the page's navy, linear, and more saturated than the
# page's own (#080f1c), since AgX's tone mapping greys dark blues.
VOID_LINEAR = (0.0008, 0.0030, 0.0150)
HAZE_DENSITY = 0.004
# The haze scatters blue: lit white by the room lights it would grey the void.
HAZE_LINEAR = (0.28, 0.48, 1.0)
# Night, unlike the photo's morning: a warm pendant over the setting, moonlight in the
# window, and a cyan strip at the wall's foot.
# The pool of light is the subject: bright on the setting, the wall behind it dimmer.
PENDANT_W = 120  # brighter, the plate under it clips to flat white
NIGHT_CERAMIC_LINEAR = (0.8, 0.79, 0.765)
PENDANT_LINEAR = (1.0, 0.68, 0.40)
MOON_LINEAR = (0.42, 0.58, 1.0)
MOON_AT = (-2.3, -0.4, 0.9)
WINDOW_SHARE = 0.08  # moonlight, from MOON_AT past the wall's end; the wall's top falls dark
STRIP_STRENGTH = 10.0
NIGHT_ROOM_SHARE = 0.12
ASSEMBLE_EXPOSURE = -0.4  # the tall wall falls toward night; the strip and holograms still glow
# Holograms solid enough to read as objects arriving, not ghosts: faces facing the camera
# are this opaque, and their glow this strong (holo.py's defaults are a faint 0.05 and 1.2).
OBJECT_HOLOGRAM_ALPHA = 0.5
OBJECT_HOLOGRAM_STRENGTH = 2.6
SET_HOLOGRAM_ALPHA = 0.18
SET_HOLOGRAM_STRENGTH = 1.8
MOTES = 160
MOTE_SEED = 1201  # fixed: every render of the sequence places them identically
MOTE_RISE_CM = 9.0


def void_world() -> None:
    """Camera rays see the navy void (through holograms too); reflections still see the
    bright room kitchen() set up."""
    world = bpy.context.scene.world
    nodes, links = world.node_tree.nodes, world.node_tree.links
    out = nodes["World Output"]
    room = out.inputs["Surface"].links[0].from_socket
    void = nodes.new("ShaderNodeBackground")
    void.inputs["Color"].default_value = (*VOID_LINEAR, 1)
    path = nodes.new("ShaderNodeLightPath")
    mix = nodes.new("ShaderNodeMixShader")
    links.new(path.outputs["Is Camera Ray"], mix.inputs[0])
    links.new(room, mix.inputs[1])
    links.new(void.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], out.inputs["Surface"])


def light_shafts() -> None:
    """One warm pendant straight above the setting: a pool of light on the slab that falls
    off into the dark, its cone drawn in a thin haze."""
    lamp = bpy.data.lights.new("pendant", "SPOT")
    lamp.energy = PENDANT_W
    lamp.spot_size = math.radians(34)
    lamp.spot_blend = 0.5
    lamp.shadow_soft_size = 0.05
    lamp.color = PENDANT_LINEAR
    obj = bpy.data.objects.new("pendant", lamp)
    # Forward of the setting's centre, so the cone falls on the slab, not the wall.
    obj.location = (0.04, -0.12, 1.15)
    bpy.context.collection.objects.link(obj)
    obj.rotation_euler = (
        (Vector((0.04, -0.02, 0)) - obj.location).to_track_quat("-Z", "Y").to_euler()
    )
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, -0.2, 0.55))
    haze = bpy.context.active_object
    haze.name = "haze"
    haze.scale = (3.6, 2.6, 1.3)
    material = bpy.data.materials.new("haze")
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()
    volume = tree.nodes.new("ShaderNodeVolumePrincipled")
    volume.inputs["Density"].default_value = HAZE_DENSITY
    volume.inputs["Color"].default_value = (*HAZE_LINEAR, 1)
    volume.inputs["Anisotropy"].default_value = 0.55  # light scatters forward, into shafts
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    tree.links.new(volume.outputs[0], out.inputs["Volume"])
    haze.data.materials.append(material)
    haze.visible_shadow = False


def night_lighting() -> bpy.types.Object:
    """The hero's own light, unlike the scan photo's daylight: moonlight through the
    window, the room lamps off, a cool rim from behind the objects, and a cyan light strip
    along the wall's foot. Returns the strip, which switches on once the wall is in."""
    for name, share in (("window", WINDOW_SHARE), ("ceiling", 0.0), ("bounce", 0.1)):
        bpy.data.objects[name].data.energy *= share
    # The room the glossy wood, tiles and metal reflect is at night too; lit as the
    # morning's, it washes every surface evenly. Call before void_world(), which adds
    # the void's own background.
    for node in bpy.context.scene.world.node_tree.nodes:
        if node.type == "BACKGROUND":
            node.inputs["Strength"].default_value *= NIGHT_ROOM_SHARE
    window = bpy.data.objects["window"]
    window.data.color = MOON_LINEAR
    # Past the kitchen wall's end (the scan photo's wall stops short of it): standing in
    # front of the wall, its plane cut a hard edge of light across the tiles.
    window.location = MOON_AT
    window.rotation_euler = (
        (Vector((0, 0, 0.1)) - window.location).to_track_quat("-Z", "Y").to_euler()
    )
    rim = bpy.data.lights.new("rim", "AREA")
    rim.size = 0.4
    rim.energy = 18  # nearer the plate than it was: brighter, its white glowed
    rim.color = (0.55, 0.85, 1.0)
    # A beam onto the objects only: with the tall kitchen wall, a full hemisphere lit it.
    rim.spread = math.radians(60)
    rim_obj = bpy.data.objects.new("rim", rim)
    # Behind the setting's middle, clear of the hood (from x 0.39 m, 0.66 m up), and never
    # seen itself: Cycles shows an area light to the camera and in metal, and this one
    # showed as a white wedge under the hood.
    rim_obj.location = (0.08, 0.25, 0.5)
    rim_obj.visible_camera = False
    rim_obj.visible_glossy = False
    bpy.context.collection.objects.link(rim_obj)
    rim_obj.rotation_euler = (
        (Vector((0, -0.1, 0.05)) - rim_obj.location).to_track_quat("-Z", "Y").to_euler()
    )
    glow = bpy.data.materials.new("strip")
    glow.use_nodes = True
    tree = glow.node_tree
    tree.nodes.clear()
    emission = tree.nodes.new("ShaderNodeEmission")
    emission.inputs["Color"].default_value = (*H.SIGNAL_LINEAR, 1)
    emission.inputs["Strength"].default_value = STRIP_STRENGTH
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    tree.links.new(emission.outputs[0], out.inputs["Surface"])
    # Just in front of the backsplash (its face is at y = 0.32 m), on the slab.
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.314, 0.004))
    strip = bpy.context.active_object
    strip.name = "strip"
    strip.scale = (F.COUNTER_LENGTH_M, 0.008, 0.006)
    strip.data.materials.append(glow)
    strip.visible_shadow = False
    return strip


def motes() -> list[tuple[bpy.types.Object, Vector]]:
    """Specks of glowing dust in the light, each with its starting point."""
    rng = random.Random(MOTE_SEED)
    glow = bpy.data.materials.new("mote")
    glow.use_nodes = True
    tree = glow.node_tree
    tree.nodes.clear()
    emission = tree.nodes.new("ShaderNodeEmission")
    emission.inputs["Color"].default_value = (*H.SIGNAL_LINEAR, 1)
    emission.inputs["Strength"].default_value = 6.0
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    tree.links.new(emission.outputs[0], out.inputs["Surface"])
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=1)
    template = bpy.context.active_object
    template.data.materials.append(glow)
    made = []
    for i in range(MOTES):
        speck = template if i == 0 else template.copy()
        if i:
            bpy.context.collection.objects.link(speck)
        start = Vector((rng.uniform(-0.55, 0.55), rng.uniform(-0.25, 0.3), rng.uniform(0.02, 0.4)))
        speck.scale = (rng.uniform(0.6, 1.6) * 0.0012,) * 3
        speck.location = start
        speck.visible_shadow = False
        made.append((speck, start))
    return made


def assemble_camera(aim: Vector) -> bpy.types.Object:
    data = bpy.data.cameras.new("cinema")
    data.sensor_width = 36
    data.lens = ASSEMBLE_LENS_MM
    data.shift_x = ASSEMBLE_SHIFT_X
    data.shift_y = ASSEMBLE_SHIFT_Y
    data.dof.use_dof = True
    data.dof.aperture_fstop = ASSEMBLE_FSTOP
    data.dof.aperture_blades = 7
    cam = bpy.data.objects.new("cinema", data)
    bpy.context.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    return cam


# The last keyed rotation of each object, so the next key turns the short way from it.
_LAST_EULER: dict[str, Euler] = {}


def key_transform(obj: bpy.types.Object, matrix: Matrix, frame: int) -> None:
    """Keys an unparented object's pose, its rotation kept continuous with its last key so
    interpolation between frames never spins the long way round."""
    location, rotation, scale = matrix.decompose()
    last = _LAST_EULER.get(obj.name)
    euler = rotation.to_euler("XYZ", last) if last else rotation.to_euler("XYZ")
    obj.location, obj.rotation_euler, obj.scale = location, euler, scale
    _LAST_EULER[obj.name] = euler.copy()
    for path in ("location", "rotation_euler", "scale"):
        obj.keyframe_insert(path, frame=frame)


def key_reveal(values: list[bpy.types.Node], at: float, frame: int) -> None:
    for node in values:
        node.outputs[0].default_value = at
        node.outputs[0].keyframe_insert("default_value", frame=frame)


def key_hidden(obj: bpy.types.Object, hidden: bool, frame: int) -> None:
    obj.hide_render = hidden
    obj.keyframe_insert("hide_render", frame=frame)


def every_action() -> list[bpy.types.Action]:
    owners = [*bpy.data.objects, *bpy.data.cameras, *bpy.data.materials]
    trees = [m.node_tree for m in bpy.data.materials if m.node_tree]
    return [
        o.animation_data.action
        for o in [*owners, *trees]
        if o.animation_data and o.animation_data.action
    ]


def set_interpolation() -> None:
    """Linear between the per-frame keys, so motion blur sees the real path; reveals and
    visibility step, since a shader value has no motion to blur."""
    for action in every_action():
        for curve in _fcurves(action):
            stepped = "default_value" in curve.data_path or curve.data_path == "hide_render"
            for point in curve.keyframe_points:
                point.interpolation = "CONSTANT" if stepped else "LINEAR"


def _fcurves(action: bpy.types.Action) -> list[bpy.types.FCurve]:
    # Blender 4.4+ keeps curves in layered channel bags; older actions list them directly.
    if hasattr(action, "layers") and action.layers:
        return [
            curve
            for layer in action.layers
            for strip in layer.strips
            for bag in strip.channelbags
            for curve in bag.fcurves
        ]
    return list(action.fcurves)


def night_set() -> dict:
    """The night set with its camera; returns what the shot animates."""
    parts = hero_scene()
    # Porcelain at its real albedo (about 0.8; the scan photo's 0.93 reads in daylight):
    # under the pendant the brighter glaze clipped to a flat white disc.
    ceramic = bpy.data.materials["ceramic"].node_tree.nodes["Principled BSDF"]
    ceramic.inputs["Base Color"].default_value = (*NIGHT_CERAMIC_LINEAR, 1)
    F.build()
    counter, wall = kitchen_parts()
    set_look = {"hologram_alpha": SET_HOLOGRAM_ALPHA, "hologram_strength": SET_HOLOGRAM_STRENGTH}
    object_look = {
        "hologram_alpha": OBJECT_HOLOGRAM_ALPHA,
        "hologram_strength": OBJECT_HOLOGRAM_STRENGTH,
    }
    lo, hi = bounds([o for objs in parts.values() for o in objs])
    made = {
        "parts": parts,
        "counter": counter,
        "wall": wall,
        "counter_reveal": H.make_object_revealable(counter, "X", **set_look),
        "wall_reveal": H.make_object_revealable(wall, "X", **set_look),
        "reveals": {
            name: H.make_object_revealable(objs, "Z", **object_look) for name, objs in parts.items()
        },
        "placers": {name: bpy.data.objects[f"place-{name}"] for name in parts},
        "tops": {name: bounds(objs)[1].z for name, objs in parts.items()},
        "aim": (lo + hi) / 2 + Vector((0, 0, 1.5 * CM)),
        "focus": SC.plan_to_world(*SC.PLACEMENT["plate"][0]) + Vector((0, 0, 1 * CM)),
        "counter_bounds": bounds(counter),
        "wall_bounds": bounds(wall),
    }
    made["rest"] = {name: placer.matrix_world.copy() for name, placer in made["placers"].items()}
    made["strip"] = night_lighting()
    made["hood_lamps"] = [
        o for o in bpy.data.objects if o.type == "LIGHT" and o.name.startswith("hood-lamp")
    ]
    void_world()
    light_shafts()
    made["specks"] = motes()
    made["camera"] = assemble_camera(made["aim"])
    # Only light brighter than any lit surface blooms: hologram rims, the reveal edge, motes.
    H.use_bloom(strength=0.5, threshold=2.5, size=0.5)
    scene = bpy.context.scene
    set_size(ASSEMBLE_PX)
    scene.cycles.samples = ASSEMBLE_SAMPLES
    scene.cycles.use_denoising = True
    scene.cycles.volume_bounces = 1
    scene.view_settings.exposure = ASSEMBLE_EXPOSURE
    return made


def camera_at(made: dict, t: float) -> dict:
    """The dolly's pose at eased time `t`, applied to the camera."""
    pose = {
        k: ASSEMBLE_START[k] + (ASSEMBLE_END[k] - ASSEMBLE_START[k]) * t for k in ASSEMBLE_START
    }
    cam = made["camera"]
    direction = direction_at(pose["elevation_deg"], pose["azimuth_deg"])
    cam.matrix_world = SC.camera_pose(made["aim"], direction, pose["distance_cm"])
    cam.data.dof.focus_distance = (made["focus"] - cam.matrix_world.translation).length
    return pose


def assemble() -> None:
    made = night_set()
    parts, counter, wall = made["parts"], made["counter"], made["wall"]
    counter_lo, counter_hi = made["counter_bounds"]
    wall_lo, wall_hi = made["wall_bounds"]
    cam, placers, rest, reveals, tops = (
        made["camera"],
        made["placers"],
        made["rest"],
        made["reveals"],
        made["tops"],
    )
    scene = bpy.context.scene
    scene.render.fps = ASSEMBLE_FPS
    scene.frame_start, scene.frame_end = 0, ASSEMBLE_FRAMES - 1
    scene.render.use_motion_blur = True
    scene.render.motion_blur_shutter = SHUTTER_FRAMES

    frames = []
    for i in range(ASSEMBLE_FRAMES):
        p = i / (ASSEMBLE_FRAMES - 1)
        pose = camera_at(made, smootherstep(p))
        key_transform(cam, cam.matrix_world.copy(), i)
        cam.data.dof.keyframe_insert("focus_distance", frame=i)

        sweep = span(p, *COUNTER_SWEEP)
        key_reveal(
            made["counter_reveal"],
            counter_lo.x + (counter_hi.x - counter_lo.x) * sweep if sweep < 1 else H.SHOWN_REVEAL,
            i,
        )
        for obj in counter:
            key_hidden(obj, p < COUNTER_SWEEP[0], i)
        sweep = span(p, *WALL_SWEEP)
        key_reveal(
            made["wall_reveal"],
            wall_lo.x + (wall_hi.x - wall_lo.x) * sweep if sweep < 1 else H.SHOWN_REVEAL,
            i,
        )
        for obj in wall:
            key_hidden(obj, p < WALL_SWEEP[0], i)
        key_hidden(made["strip"], p < sum(WALL_SWEEP), i)
        for lamp in made["hood_lamps"]:
            key_hidden(lamp, p < sum(WALL_SWEEP), i)

        landed = 0
        for name, start in ARRIVALS.items():
            drop = span(p, start, DROP_SHARE)
            solid = span(p, start + DROP_SHARE, SOLIDIFY_SHARE)
            for obj in parts[name]:
                key_hidden(obj, p < start, i)
            fall = 1 - ease_out(drop)
            spin = Matrix.Rotation(math.radians(DROP_SPIN_DEG * fall), 4, "Z")
            lift = Matrix.Translation((0, 0, DROP_HEIGHT_CM * CM * fall))
            key_transform(placers[name], lift @ rest[name] @ spin, i)
            if solid >= 1:
                key_reveal(reveals[name], H.SHOWN_REVEAL, i)
                landed += 1
            elif drop >= 1:
                key_reveal(reveals[name], tops[name] * solid + 0.2 * CM, i)
            else:
                key_reveal(reveals[name], H.HIDDEN_REVEAL, i)
        frames.append(
            {
                "elevation_deg": round(pose["elevation_deg"], 2),
                "azimuth_deg": round(pose["azimuth_deg"], 2),
                "distance_cm": round(pose["distance_cm"], 1),
                "landed": landed,
            }
        )
    # The motes rise steadily: two keys, linear between.
    for speck, start in made["specks"]:
        for frame, share in ((0, 0.0), (ASSEMBLE_FRAMES - 1, 1.0)):
            speck.location = start + Vector((0, 0, MOTE_RISE_CM * CM * share))
            speck.keyframe_insert("location", frame=frame)
    set_interpolation()

    if STILLS:
        # A full-quality look at a few moments before committing to every frame.
        for frame in STILL_FRAMES:
            scene.frame_set(frame)
            render(OUT / "stills" / f"frame-{frame:04d}.png")
        return

    out = OUT / "assemble"
    out.mkdir(parents=True, exist_ok=True)
    scene.render.filepath = str(out / "frame-")
    scene.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(animation=True)
    print(f"RENDERED {ASSEMBLE_FRAMES} frames")
    (OUT / "assemble.json").write_text(
        json.dumps(
            {
                "size_px": ASSEMBLE_PX,
                "fps": ASSEMBLE_FPS,
                "lens_mm": ASSEMBLE_LENS_MM,
                "fstop": ASSEMBLE_FSTOP,
                "objects": list(ARRIVALS),
                "frames": frames,
            },
            indent=1,
        )
    )


def empty() -> None:
    """The finished set with nothing on it, from partway along the shot's dolly."""
    made = night_set()
    for objs in made["parts"].values():
        for obj in objs:
            obj.hide_render = True
    for values in (made["counter_reveal"], made["wall_reveal"]):
        H.set_reveal(values, H.SHOWN_REVEAL)
    for speck, start in made["specks"]:
        speck.location = start + Vector((0, 0, MOTE_RISE_CM * CM))
    camera_at(made, smootherstep(EMPTY_DOLLY_T))
    made["camera"].data.dof.aperture_fstop = EMPTY_FSTOP
    bpy.context.view_layer.update()
    render(OUT / "empty.png")


def main() -> None:
    if "--assemble" in ARGS:
        assemble()
    elif "--empty" in ARGS:
        empty()
    else:
        raise SystemExit("give --assemble or --empty")


if __name__ == "__main__":  # Blender -P runs it as __main__; a review script imports it
    main()
