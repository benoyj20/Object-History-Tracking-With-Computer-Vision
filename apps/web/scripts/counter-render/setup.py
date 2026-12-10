"""The "Add a video" panel's loop: how to prop the phone up. scene.py's counter in its morning
light, with a phone on a small tripod at the counter's front edge, landscape, tipped down at
the setting. Two passes:

1. What the phone films, from its own back camera (a phone's 1x lens), with a recording dot
   and shutter ring drawn on: setup/phone-view.png.
2. A camera over the shoulder, behind the phone, swaying gently on a closed path so the loop
   has no seam; the phone's screen shows pass 1. setup/frame-NNNN.png and setup.json.

Run: blender -b --factory-startup -P setup.py -- <output folder> [--preview]
"""

import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).parent))
import objects as O
import scene as SC

OUT = SC.OUT / "setup"
PREVIEW = SC.PREVIEW
CM = O.CM

FPS = 30
FRAMES = 30 if PREVIEW else 120  # 4 seconds, then it repeats
SIZE_PX = (640, 360) if PREVIEW else (1600, 900)
SAMPLES = 24 if PREVIEW else 160
PHONE_VIEW_PX = (640, 360) if PREVIEW else (1600, 900)
PHONE_VIEW_SAMPLES = 64 if PREVIEW else 256

# A phone in landscape: 15 x 7.2 x 0.8 cm, screen toward the person, camera toward the wall.
PHONE_CM = (15.0, 0.8, 7.2)
SCREEN_INSET_CM = 0.35
# The screen must read as what the phone films: at 1.2 its picture stays below AgX's
# highlight roll-off (brighter, its whites wash out), and an anti-glare finish keeps the
# bright wall from mirroring over it.
SCREEN_EMISSION = 1.2
SCREEN_ROUGHNESS = 0.3
SCREEN_SPECULAR = 0.04
# On a mini tripod at the counter's front edge (world y -0.32 m), its head this high above the
# top, tipped down at the middle of the setting.
PHONE_AT = Vector((0.03, -0.28, 0.42))
PHONE_AIM = Vector((0.03, 0.0, 0.02))
# Wide, about 90 degrees across (18 mm on full frame): from the counter's front edge the
# cutlery is close, and the whole setting has to be in frame.
PHONE_LENS_MM = 18.0
# Over the shoulder: behind the phone and a little above, looking past it at the counter.
VIEWER_BACK_CM = 40.0
VIEWER_UP_CM = 20.0
VIEWER_LENS_MM = 35.0
VIEWER_FSTOP = 3.2
SWAY_DEG = 6.0  # side to side about the phone, once per loop
BOB_CM = 1.2


def phone_matrix() -> Matrix:
    """Local x along the long side, -y the screen's side, z up the short side."""
    forward = (PHONE_AIM - PHONE_AT).normalized()
    rotation = forward.to_track_quat("Y", "Z").to_matrix().to_4x4()
    return Matrix.Translation(PHONE_AT) @ rotation


def material(name: str, color, roughness: float, metallic: float = 0.0) -> bpy.types.Material:
    return O.principled(name, color, roughness, Metallic=metallic)


def box(name: str, size_cm, location_cm, parent: bpy.types.Object, mat) -> bpy.types.Object:
    bpy.ops.mesh.primitive_cube_add(size=1)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = tuple(s * CM for s in size_cm)
    obj.location = tuple(v * CM for v in location_cm)
    obj.parent = parent
    bevel = obj.modifiers.new("round", "BEVEL")
    bevel.width = min(size_cm) * 0.45 * CM
    bevel.segments = 6
    obj.data.materials.append(mat)
    return obj


def phone(screen_image: Path | None) -> bpy.types.Object:
    rig = bpy.data.objects.new("phone", None)
    bpy.context.collection.objects.link(rig)
    rig.matrix_world = phone_matrix()
    body = box(
        "phone-body",
        PHONE_CM,
        (0, 0, 0),
        rig,
        material("graphite", (0.03, 0.033, 0.04), 0.28, 0.85),
    )
    body.modifiers["round"].width = 0.38 * CM
    # The camera bump on the back, at the top left as seen from behind the phone.
    box(
        "camera-bump",
        (3.2, 0.25, 3.2),
        (-5.2, 0.5, 1.6),
        rig,
        material("bump", (0.02, 0.02, 0.025), 0.2, 0.6),
    )
    for dx, dz in ((-6.0, 2.3), (-4.4, 2.3), (-6.0, 0.9)):
        bpy.ops.mesh.primitive_cylinder_add(radius=0.55 * CM, depth=0.3 * CM)
        lens = bpy.context.active_object
        lens.parent = rig
        lens.location = (dx * CM, 0.66 * CM, dz * CM)
        lens.rotation_euler = (math.radians(90), 0, 0)
        lens.data.materials.append(material("lens", (0.0, 0.0, 0.0), 0.04, 0.0))
    # The screen: a plane just off the -y face, UVs left to right and bottom to top as the
    # person behind the phone sees it.
    bpy.ops.mesh.primitive_plane_add(size=1)
    screen = bpy.context.active_object
    screen.name = "screen"
    screen.parent = rig
    screen.scale = (
        (PHONE_CM[0] - 2 * SCREEN_INSET_CM) * CM,
        (PHONE_CM[2] - 2 * SCREEN_INSET_CM) * CM,
        1,
    )
    screen.location = (0, -(PHONE_CM[1] / 2 + 0.02) * CM, 0)
    screen.rotation_euler = (math.radians(90), 0, 0)
    glass = bpy.data.materials.new("screen")
    glass.use_nodes = True
    bsdf = glass.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.0, 0.0, 0.0, 1)
    bsdf.inputs["Roughness"].default_value = SCREEN_ROUGHNESS
    bsdf.inputs["Specular IOR Level"].default_value = SCREEN_SPECULAR
    if screen_image is not None:
        texture = glass.node_tree.nodes.new("ShaderNodeTexImage")
        texture.image = bpy.data.images.load(str(screen_image))
        glass.node_tree.links.new(texture.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = SCREEN_EMISSION
    screen.data.materials.append(glass)
    return rig


def tripod() -> None:
    """Three legs from the head under the phone down to the counter top, and a clamp."""
    plastic = material("tripod", (0.015, 0.016, 0.018), 0.45)
    head = PHONE_AT - Vector((0, 0, 4.2 * CM))
    for k in range(3):
        angle = math.radians(90 + 120 * k)
        foot = Vector((head.x + math.cos(angle) * 9 * CM, head.y + math.sin(angle) * 6 * CM, 0))
        foot.y = max(foot.y, -0.31)  # on the counter: its front edge is at y = -0.32 m
        middle, length = (head + foot) / 2, (head - foot).length
        bpy.ops.mesh.primitive_cylinder_add(radius=0.45 * CM, depth=length, location=middle)
        leg = bpy.context.active_object
        leg.rotation_euler = (foot - head).to_track_quat("Z", "Y").to_euler()
        leg.data.materials.append(plastic)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=1.3 * CM, location=head)
    bpy.context.active_object.data.materials.append(plastic)
    bpy.ops.mesh.primitive_cylinder_add(
        radius=0.5 * CM, depth=3.4 * CM, location=head + Vector((0, 0, 1.8 * CM))
    )
    bpy.context.active_object.data.materials.append(plastic)


def set_scene(size_px, samples) -> None:
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = size_px
    scene.cycles.samples = samples
    scene.view_settings.exposure = 0.0


def build(screen_image: Path | None) -> bpy.types.Object:
    O.reset_scene()
    SC.kitchen()
    for name in SC.PLACEMENT:
        SC.place(name)
    rig = phone(screen_image)
    tripod()
    bpy.context.view_layer.update()
    return rig


def draw_camera_ui(path: Path) -> None:
    """A recording dot and a shutter ring over the phone's view, so the screen reads as a
    camera that is filming. Painted into Blender's own image pixels, so the script needs
    nothing outside Blender."""
    image = bpy.data.images.load(str(path))
    w, h = image.size
    pixels = list(image.pixels)

    def paint(cx: float, cy: float, r_outer: float, r_inner: float, rgb) -> None:
        for y in range(max(0, int(cy - r_outer) - 1), min(h, int(cy + r_outer) + 2)):
            for x in range(max(0, int(cx - r_outer) - 1), min(w, int(cx + r_outer) + 2)):
                d = math.hypot(x - cx, y - cy)
                cover = min(1.0, max(0.0, r_outer - d + 0.5)) * min(
                    1.0, max(0.0, d - r_inner + 0.5)
                )
                if cover <= 0:
                    continue
                i = (y * w + x) * 4
                for c in range(3):
                    pixels[i + c] = pixels[i + c] * (1 - cover) + rgb[c] * cover

    unit = h / 100
    # Image rows run bottom to top: the dot at the top left, the ring at the right middle.
    paint(6 * unit, h - 7 * unit, 2.2 * unit, 0, (0.9, 0.05, 0.03))
    paint(w - 9 * unit, h / 2, 6.5 * unit, 5.3 * unit, (1, 1, 1))
    paint(w - 9 * unit, h / 2, 4.6 * unit, 0, (0.9, 0.05, 0.03))
    image.pixels = pixels
    image.filepath_raw = str(path)
    image.save()


def phone_view() -> Path:
    rig = build(None)
    data = bpy.data.cameras.new("phone-camera")
    data.sensor_width = 36
    data.lens = PHONE_LENS_MM
    cam = bpy.data.objects.new("phone-camera", data)
    bpy.context.collection.objects.link(cam)
    # Just in front of the back camera, looking along the phone's +y.
    # A camera looks down its -z; a quarter turn about x points that along the phone's +y.
    lens = Matrix.Translation((-5.2 * CM, 1.2 * CM, 1.6 * CM))
    cam.matrix_world = rig.matrix_world @ lens @ Matrix.Rotation(math.radians(90), 4, "X")
    bpy.context.scene.camera = cam
    for obj in bpy.context.scene.objects:  # the phone does not film itself
        if obj.parent == rig or obj == rig:
            obj.hide_render = True
    set_scene(PHONE_VIEW_PX, PHONE_VIEW_SAMPLES)
    path = OUT / "phone-view.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.context.scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    draw_camera_ui(path)
    print("RENDERED phone view")
    return path


def viewer_pose(t: float) -> Matrix:
    """Behind the phone and above it, swinging SWAY_DEG either side once per loop."""
    sway = math.radians(SWAY_DEG) * math.sin(2 * math.pi * t)
    back = (PHONE_AT - PHONE_AIM).normalized()
    back.z = 0
    back.normalize()
    turned = Matrix.Rotation(sway, 3, "Z") @ back
    location = PHONE_AT + turned * VIEWER_BACK_CM * CM
    location.z += (VIEWER_UP_CM + BOB_CM * math.cos(2 * math.pi * t)) * CM
    # Just past the phone: it sits in the upper half, the setting it films below and beyond.
    aim = PHONE_AT.lerp(PHONE_AIM, 0.42)
    rotation = (aim - location).to_track_quat("-Z", "Y").to_matrix().to_4x4()
    return Matrix.Translation(location) @ rotation


def loop(screen_image: Path) -> None:
    build(screen_image)
    data = bpy.data.cameras.new("viewer")
    data.sensor_width = 36
    data.lens = VIEWER_LENS_MM
    data.dof.use_dof = True
    data.dof.aperture_fstop = VIEWER_FSTOP
    cam = bpy.data.objects.new("viewer", data)
    bpy.context.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    screen = bpy.data.objects["screen"]
    set_scene(SIZE_PX, SAMPLES)
    for i in range(FRAMES):
        cam.matrix_world = viewer_pose(i / FRAMES)
        bpy.context.view_layer.update()
        # Focus between the screen and the setting: both read, the far wall softens.
        target = screen.matrix_world.translation.lerp(PHONE_AIM, 0.25)
        data.dof.focus_distance = (target - cam.matrix_world.translation).length
        bpy.context.scene.render.filepath = str(OUT / f"frame-{i:04d}.png")
        bpy.ops.render.render(write_still=True)
        print(f"RENDERED loop {i + 1}/{FRAMES}")
    (OUT.parent / "setup.json").write_text(
        json.dumps({"fps": FPS, "frames": FRAMES, "size_px": SIZE_PX})
    )


def main() -> None:
    loop(phone_view())


main()
