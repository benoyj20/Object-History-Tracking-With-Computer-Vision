"""The demo counter at 9:42 am (photo 8 of the demo morning) with all six classes, rendered
once as a photo plus a click map: each object painted one flat colour, everything else black.

A full render also writes one close-up per object (closeup-<name>.png, listed with its crop
in closeups.json): the same camera zoomed onto the object, so each close-up is an exact,
sharper crop of the photo.

With --wireframe it writes only counter-wire.png instead: the same camera and scene as
Freestyle line art (cyan edges, flat surfaces, transparent background) for the landing
page's scan, aligned pixel for pixel with the photo.

Run: blender -b --factory-startup -P scene.py -- <output folder> [--preview] [--wireframe]
     [--view=<elevation deg>,<azimuth deg>,<distance cm, 0 to fit>]
Counter plan coordinates (cm): x from the left end (0-120), y from the backsplash (0) to the
front edge (60). Blender: x right, +y toward the backsplash, z up; the counter centre is the origin.
"""

import json
import math
import sys
from pathlib import Path

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).parent))
import objects as O

ARGS = sys.argv[sys.argv.index("--") + 1 :]
OUT = Path(ARGS[0])
PREVIEW = "--preview" in ARGS
WIREFRAME = "--wireframe" in ARGS
CM = O.CM

# Photo 8 of the demo morning: cup 2 already taken away, the spoon put down, the knife
# not yet taken away. (x, y) in plan cm; angle in degrees, 0 = handle toward the front edge.
PLACEMENT = {
    # A compact place setting, so a close phone shot holds all six: the cup and the glass
    # behind the plate on either side, the cutlery beside it.
    "cup": ((37, 16), 25),
    "plate": ((61, 31), 0),
    "glass": ((84, 14), 0),
    "fork": ((46, 32), 4),
    "knife": ((80, 34), -3),
    "spoon": ((89, 41), 15),
}
CLICK_COLOURS = {  # sRGB 0-255, far apart so antialiased edges never read as another object
    "cup": (230, 25, 75),
    "glass": (60, 180, 75),
    "plate": (255, 225, 25),
    "fork": (0, 130, 200),
    "knife": (245, 130, 48),
    "spoon": (145, 30, 180),
}
CUTLERY_LENGTH_CM = {"fork": 19.6, "knife": O.KNIFE_LENGTH_CM, "spoon": 17.5}


def plan_to_world(x_cm: float, y_cm: float) -> Vector:
    return Vector(((x_cm - 60) * CM, (30 - y_cm) * CM, 0))


# ---------------------------------------------------------------- the kitchen


def oak() -> bpy.types.Material:
    """Oak top from two layers of grain-stretched noise.

    Noise squashed along the board (large Y scale, small X scale) gives uneven streaks
    the way real wood fibres do; a wider layer adds the darker figure between them.
    Regular wave bands looked like corduroy, so none are used.
    """
    mat = bpy.data.materials.new("oak")
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.42
    coord = nodes.new("ShaderNodeTexCoord")

    def streaks(scale_xyz, noise_scale, detail, roughness):
        mapping = nodes.new("ShaderNodeMapping")
        mapping.inputs["Scale"].default_value = scale_xyz
        noise = nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = noise_scale
        noise.inputs["Detail"].default_value = detail
        noise.inputs["Roughness"].default_value = roughness
        links.new(coord.outputs["Object"], mapping.inputs["Vector"])
        links.new(mapping.outputs["Vector"], noise.inputs["Vector"])
        return noise

    fibre = streaks((0.35, 24.0, 1.0), 4.0, 12.0, 0.62)
    figure = streaks((0.25, 4.0, 1.0), 2.5, 4.0, 0.5)
    combine = nodes.new("ShaderNodeMix")
    combine.data_type = "FLOAT"
    combine.inputs["Factor"].default_value = 0.45
    links.new(fibre.outputs["Fac"], combine.inputs["A"])
    links.new(figure.outputs["Fac"], combine.inputs["B"])

    ramp = nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.36
    ramp.color_ramp.elements[0].color = (0.13, 0.062, 0.024, 1)
    ramp.color_ramp.elements[1].position = 0.62
    ramp.color_ramp.elements[1].color = (0.36, 0.20, 0.085, 1)
    links.new(combine.outputs["Result"], ramp.inputs["Fac"])
    links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])

    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.04
    links.new(fibre.outputs["Fac"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def tiles() -> bpy.types.Material:
    mat = bpy.data.materials.new("tiles")
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.12
    bsdf.inputs["Coat Weight"].default_value = 0.4
    coord = nodes.new("ShaderNodeTexCoord")
    brick = nodes.new("ShaderNodeTexBrick")
    brick.offset = 0.5
    brick.inputs["Color1"].default_value = (0.86, 0.85, 0.82, 1)
    brick.inputs["Color2"].default_value = (0.82, 0.81, 0.78, 1)
    brick.inputs["Mortar"].default_value = (0.55, 0.54, 0.5, 1)
    brick.inputs["Scale"].default_value = 1.0
    brick.inputs["Mortar Size"].default_value = 0.0025
    brick.inputs["Brick Width"].default_value = 0.15  # 15 x 7.5 cm subway tiles
    brick.inputs["Row Height"].default_value = 0.075
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.4
    bump.invert = True
    links.new(coord.outputs["Object"], brick.inputs["Vector"])
    links.new(brick.outputs["Color"], bsdf.inputs["Base Color"])
    links.new(brick.outputs["Fac"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def kitchen() -> None:
    # The room beyond the frame. It lights the scene only faintly (the lamps below do that),
    # but reflections and refraction see a bright room, as they would in a real kitchen:
    # clear glass looks dark and metallic when all it can show is a dim world.
    world = bpy.data.worlds.new("room")
    world.use_nodes = True
    nodes, links = world.node_tree.nodes, world.node_tree.links
    dim = nodes["Background"]
    dim.inputs["Color"].default_value = (0.78, 0.8, 0.82, 1)
    dim.inputs["Strength"].default_value = 0.12
    # Bright on the window side (left, -x), falling to dark grey on the far side. Cutlery
    # curves mostly across its width, so it reflects that whole sweep as a light-to-dark
    # sheen, and the glass picks up a dark edge; one flat colour makes polished metal matte.
    bright = nodes.new("ShaderNodeBackground")
    bright.inputs["Strength"].default_value = 1.0
    direction = nodes.new("ShaderNodeTexCoord")
    axes = nodes.new("ShaderNodeSeparateXYZ")
    toward_window = nodes.new("ShaderNodeMapRange")  # direction x from +1..-1 to 0..1
    toward_window.inputs["From Min"].default_value = 1.0
    toward_window.inputs["From Max"].default_value = -1.0
    sky = nodes.new("ShaderNodeValToRGB")
    sky.color_ramp.elements[0].position = 0.3
    sky.color_ramp.elements[0].color = (0.06, 0.06, 0.065, 1)
    sky.color_ramp.elements[1].position = 0.72
    sky.color_ramp.elements[1].color = (1.0, 0.99, 0.97, 1)
    links.new(direction.outputs["Generated"], axes.inputs["Vector"])
    links.new(axes.outputs["X"], toward_window.inputs["Value"])
    links.new(toward_window.outputs["Result"], sky.inputs["Fac"])
    links.new(sky.outputs["Color"], bright.inputs["Color"])
    path = nodes.new("ShaderNodeLightPath")
    seen_in_glass = nodes.new("ShaderNodeMath")
    seen_in_glass.operation = "MAXIMUM"
    links.new(path.outputs["Is Glossy Ray"], seen_in_glass.inputs[0])
    links.new(path.outputs["Is Transmission Ray"], seen_in_glass.inputs[1])
    mix = nodes.new("ShaderNodeMixShader")
    links.new(seen_in_glass.outputs["Value"], mix.inputs["Fac"])
    links.new(dim.outputs["Background"], mix.inputs[1])
    links.new(bright.outputs["Background"], mix.inputs[2])
    links.new(mix.outputs["Shader"], nodes["World Output"].inputs["Surface"])
    bpy.context.scene.world = world

    # Counter top: a 4 cm oak slab, wider than the frame so its ends never show.
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, -2 * CM))
    top = bpy.context.active_object
    top.name = "counter"
    top.scale = (2.0, 0.64, 0.04)
    bev = top.modifiers.new("edge", "BEVEL")
    bev.width = 0.4 * CM
    bev.segments = 4
    top.data.materials.append(oak())
    # Cabinet front under the counter.
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, -0.30, -0.47))
    cab = bpy.context.active_object
    cab.scale = (2.0, 0.02, 0.86)
    cab.data.materials.append(O.principled("cabinet", (0.75, 0.76, 0.73), 0.5))
    # Backsplash wall.
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0, 0.32, 0.4))
    wall = bpy.context.active_object
    wall.name = "backsplash"
    wall.scale = (2.0, 0.8, 1)
    wall.rotation_euler = (math.radians(90), 0, 0)
    wall.data.materials.append(tiles())

    def area(name, location, target, size, power, color=(1, 1, 1), size_y=None):
        light = bpy.data.lights.new(name, "AREA")
        light.shape = "RECTANGLE"
        light.size = size
        light.size_y = size_y or size
        light.energy = power
        light.color = color
        obj = bpy.data.objects.new(name, light)
        obj.location = location
        bpy.context.collection.objects.link(obj)
        obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()

    # Morning daylight from a window on the left, a ceiling light, and soft bounce.
    area("window", (-1.3, 0.1, 0.75), (0, 0, 0), 1.2, 110, (1.0, 0.95, 0.88), size_y=0.9)
    area("ceiling", (0.1, -0.1, 1.4), (0, 0, 0), 0.8, 22, (1.0, 0.92, 0.82))
    area("bounce", (0.6, -1.4, 0.6), (0, 0, 0), 1.5, 8, (0.92, 0.95, 1.0))


# ---------------------------------------------------------------- objects and camera


def place(
    name: str,
    spot: tuple[tuple[float, float], float] | None = None,
    label: str | None = None,
    made: list[bpy.types.Object] | None = None,
) -> list[bpy.types.Object]:
    """One object of class `name` at its PLACEMENT spot (or `spot`), under an empty named
    place-<label> (the class name by default)."""
    if made is None:
        made, _elevation = O.MAKERS[name]()
    (x, y), angle = spot or PLACEMENT[name]
    placer = bpy.data.objects.new(f"place-{label or name}", None)
    bpy.context.collection.objects.link(placer)
    for obj in made:
        if obj.parent is None:
            if obj.type == "EMPTY":
                obj.rotation_euler = (0, 0, 0)  # undo the look-test's diagonal pose
            obj.parent = placer
    # Cutlery is modelled from its handle end at the origin along +y; centre it on its spot.
    offset = Vector((0, -CUTLERY_LENGTH_CM.get(name, 0) / 2 * CM, 0))
    rot = Matrix.Rotation(math.radians(angle), 4, "Z")
    placer.matrix_world = Matrix.Translation(plan_to_world(x, y) + rot.to_3x3() @ offset) @ rot
    return [o for o in made if o.type in {"MESH", "CURVE"}]


# Camera, as a phone held over the counter: looking down at CAMERA_ELEVATION_DEG from the
# horizontal, turned CAMERA_AZIMUTH_DEG to the right of straight on, aimed at the middle of
# the objects and as close as it can be while every object stays FRAME_MARGIN inside the
# frame. `--view=elevation,azimuth,distance` overrides them for trials (distance 0: fit).
CAMERA_ELEVATION_DEG = 45.0
CAMERA_AZIMUTH_DEG = 0.0
PHONE_FOV_DEG = 48.0  # a phone's 2x camera, across the long side: the 1x wide lens made
# upright objects near the frame corners lean outward at this close range
FRAME_MARGIN = 0.05  # share of the half-frame kept clear on every side
ASPECT = 4 / 3


def camera_view() -> tuple[float, float, float]:
    for arg in ARGS:
        if arg.startswith("--view="):
            elevation, azimuth, distance = (
                float(v) for v in arg.removeprefix("--view=").split(",")
            )
            return elevation, azimuth, distance
    return CAMERA_ELEVATION_DEG, CAMERA_AZIMUTH_DEG, 0.0


def object_corners(parts: dict[str, list[bpy.types.Object]]) -> list[Vector]:
    return [
        o.matrix_world @ Vector(c) for objs in parts.values() for o in objs for c in o.bound_box
    ]


def camera_pose(target: Vector, direction: Vector, distance_cm: float) -> Matrix:
    location = target + direction * distance_cm * CM
    rotation = (target - location).to_track_quat("-Z", "Y").to_matrix().to_4x4()
    return Matrix.Translation(location) @ rotation


CLOSEST_SLACK_CM = 2.0


def frame_extents(pose: Matrix, corners: list[Vector]) -> tuple[float, float, float, float]:
    """Corners' extent across the frame, -1 to 1 at its edges: x low, x high, y low, y high."""
    to_camera = pose.inverted()
    half_w = math.tan(math.radians(PHONE_FOV_DEG / 2))
    half_h = half_w / ASPECT
    xs, ys = [], []
    for corner in corners:
        p = to_camera @ corner
        xs.append(p.x / -p.z / half_w)
        ys.append(p.y / -p.z / half_h)
    return min(xs), max(xs), min(ys), max(ys)


def fits(pose: Matrix, corners: list[Vector]) -> bool:
    """True when every corner projects inside the frame, FRAME_MARGIN clear of its edges."""
    to_camera = pose.inverted()
    half_w = math.tan(math.radians(PHONE_FOV_DEG / 2))
    half_h = half_w / ASPECT
    limit = 1 - FRAME_MARGIN
    for corner in corners:
        p = to_camera @ corner
        if p.z >= 0:  # behind the camera
            return False
        if abs(p.x / -p.z) > half_w * limit or abs(p.y / -p.z) > half_h * limit:
            return False
    return True


def closest_fit(target: Vector, direction: Vector, corners: list[Vector]) -> float:
    """Smallest distance (cm, to 0.25 cm) at which everything fits, by bisection."""
    near, far = 15.0, 200.0
    if not fits(camera_pose(target, direction, far), corners):
        return far
    while far - near > 0.25:
        mid = (near + far) / 2
        near, far = (
            (near, mid) if fits(camera_pose(target, direction, mid), corners) else (mid, far)
        )
    return far


def camera(parts: dict[str, list[bpy.types.Object]]) -> tuple[Vector, Vector, float]:
    """Sets the scene camera; returns its aim point, its direction from the aim point, and
    its distance in cm."""
    data = bpy.data.cameras.new("phone")
    data.sensor_width = 36
    data.lens = 18 / math.tan(math.radians(PHONE_FOV_DEG / 2))
    cam = bpy.data.objects.new("phone", data)
    bpy.context.collection.objects.link(cam)
    elevation_deg, azimuth_deg, distance_cm = camera_view()
    el, az = math.radians(elevation_deg), math.radians(azimuth_deg)
    direction = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
    corners = object_corners(parts)
    lo = Vector(min(c[i] for c in corners) for i in range(3))
    hi = Vector(max(c[i] for c in corners) for i in range(3))
    centre = (lo + hi) / 2
    target = centre
    if distance_cm <= 0:
        # Nearer objects look bigger, so the box centre is not the best aim: try aim points
        # around it, keep those within CLOSEST_SLACK_CM of the closest fit, and of those
        # take the one that centres the objects top to bottom.
        candidates = []
        for dx in range(-10, 11):
            for dy in range(-30, 11):
                aim = centre + Vector((dx, dy, 0)) * CM
                candidates.append((closest_fit(aim, direction, corners), aim))
        closest = min(d for d, _ in candidates)

        def off_centre(candidate: tuple[float, Vector]) -> float:
            d, aim = candidate
            _, _, y_lo, y_hi = frame_extents(camera_pose(aim, direction, d), corners)
            return abs(y_lo + y_hi)

        distance_cm, target = min(
            (c for c in candidates if c[0] <= closest + CLOSEST_SLACK_CM), key=off_centre
        )
    cam.matrix_world = camera_pose(target, direction, distance_cm)
    bpy.context.scene.camera = cam
    print(f"CAMERA elevation {elevation_deg} deg, azimuth {azimuth_deg} deg, {distance_cm} cm")
    return target, direction, distance_cm


# ---------------------------------------------------------------- render


PHOTO_PX = (1600, 1200)
CLOSEUP_PX = (1200, 900)
# Clear space on each side of an object: a share of its longest side, plus a little.
CLOSEUP_PADDING_SHARE = 0.15
CLOSEUP_PADDING_PX = 24
MIN_CLOSEUP_WIDTH_PX = 360  # in photo pixels: zooms in at most about 4.4 times


def render_photo(path: Path) -> None:
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = (800, 600) if PREVIEW else PHOTO_PX
    scene.cycles.samples = 96 if PREVIEW else 384
    scene.view_settings.exposure = 0.0
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def frame_bounds(objs: list[bpy.types.Object]) -> tuple[float, float, float, float]:
    """The objects' extent as shares of the frame (x0, y0, x1, y1; 0-1 from the top left),
    from their evaluated meshes."""
    scene = bpy.context.scene
    depsgraph = bpy.context.evaluated_depsgraph_get()
    xs, ys = [], []
    for obj in objs:
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        for vertex in mesh.vertices:
            p = world_to_camera_view(scene, scene.camera, evaluated.matrix_world @ vertex.co)
            xs.append(p.x)
            ys.append(1 - p.y)
        evaluated.to_mesh_clear()
    return min(xs), min(ys), max(xs), max(ys)


def pixel_bounds(objs: list[bpy.types.Object]) -> tuple[float, float, float, float]:
    """The objects' extent in photo pixels (x0, y0, x1, y1)."""
    width, height = PHOTO_PX
    x0, y0, x1, y1 = frame_bounds(objs)
    return x0 * width, y0 * height, x1 * width, y1 * height


def closeup_crop(bounds: tuple[float, float, float, float]) -> tuple[int, int, int, int]:
    """A 4:3 crop (x, y, w, h in photo pixels) around an object, padded and kept in frame."""
    x0, y0, x1, y1 = bounds
    width, height = PHOTO_PX
    pad = CLOSEUP_PADDING_SHARE * max(x1 - x0, y1 - y0) + CLOSEUP_PADDING_PX
    crop_w = max(x1 - x0 + 2 * pad, (y1 - y0 + 2 * pad) * 4 / 3, MIN_CLOSEUP_WIDTH_PX)
    crop_w = 4 * round(min(crop_w, width) / 4)  # a multiple of 4 keeps the height whole
    crop_h = crop_w * 3 // 4
    cx = min(max((x0 + x1) / 2, crop_w / 2), width - crop_w / 2)
    cy = min(max((y0 + y1) / 2, crop_h / 2), height - crop_h / 2)
    return round(cx - crop_w / 2), round(cy - crop_h / 2), crop_w, crop_h


def render_closeup(path: Path, crop: tuple[int, int, int, int]) -> None:
    """The same camera zoomed onto `crop`: a narrower lens and a shifted frame give exactly
    that part of the photo, rendered with more pixels."""
    scene = bpy.context.scene
    lens = scene.camera.data
    base_lens, width, height = lens.lens, *PHOTO_PX
    x, y, w, h = crop
    lens.lens = base_lens * width / w
    # Shift is measured in frame widths (the frame is wider than tall).
    lens.shift_x = (x + w / 2 - width / 2) / w
    lens.shift_y = (height / 2 - (y + h / 2)) / w
    scene.render.resolution_x, scene.render.resolution_y = CLOSEUP_PX
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    lens.lens, lens.shift_x, lens.shift_y = base_lens, 0.0, 0.0


def render_click_map(path: Path, parts: dict[str, list[bpy.types.Object]]) -> None:
    """Flat colours, no lights, no antialiasing blur: a pixel's colour names its object."""
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = PHOTO_PX
    for obj in scene.objects:
        if obj.type == "LIGHT":
            obj.hide_render = True
    black = O.principled("black", (0, 0, 0), 1.0)
    for obj in scene.objects:
        if obj.type in {"MESH", "CURVE"}:
            obj.data.materials.clear()
            obj.data.materials.append(black)
    for name, objs in parts.items():
        mat = bpy.data.materials.new(f"click-{name}")
        mat.use_nodes = True
        nodes = mat.node_tree.nodes
        nodes.clear()
        emit = nodes.new("ShaderNodeEmission")
        emit.inputs["Color"].default_value = (
            *(srgb_to_linear(c / 255) for c in CLICK_COLOURS[name]),
            1,
        )
        out = nodes.new("ShaderNodeOutputMaterial")
        mat.node_tree.links.new(emit.outputs["Emission"], out.inputs["Surface"])
        for obj in objs:
            obj.data.materials.clear()
            obj.data.materials.append(mat)
    for node in scene.world.node_tree.nodes:  # both the dim and the bright room
        if node.type == "BACKGROUND":
            node.inputs["Strength"].default_value = 0
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False
    scene.render.filter_size = 0.01
    scene.render.dither_intensity = 0
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


# The console's line art: ice cyan edges over flat surfaces a shade off the page navy.
WIRE_LINE_SRGB = (95, 224, 255)
WIRE_SURFACE_SRGB = (10, 26, 46)
WIRE_LINE_PX = 1.6


def render_wireframe(path: Path) -> None:
    """Freestyle line art of the scene: silhouettes, borders and creases in cyan over flat
    emission surfaces, no lights, on a transparent background (export.py fills it)."""
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = (800, 600) if PREVIEW else PHOTO_PX
    use_wire_look(WIRE_LINE_PX * (0.5 if PREVIEW else 1))
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def use_wire_look(line_px: float) -> None:
    """Switches the scene to the line-art look; undo_wire_look() switches it back."""
    scene = bpy.context.scene
    view_layer = bpy.context.view_layer
    for obj in scene.objects:
        if obj.type == "LIGHT":
            obj.hide_render = True
    surface = bpy.data.materials.new("wire-surface")
    surface.use_nodes = True
    nodes = surface.node_tree.nodes
    nodes.clear()
    emit = nodes.new("ShaderNodeEmission")
    emit.inputs["Color"].default_value = (
        *(srgb_to_linear(c / 255) for c in WIRE_SURFACE_SRGB),
        1,
    )
    out = nodes.new("ShaderNodeOutputMaterial")
    surface.node_tree.links.new(emit.outputs["Emission"], out.inputs["Surface"])
    view_layer.material_override = surface
    scene.render.film_transparent = True
    scene.render.use_freestyle = True
    scene.render.line_thickness_mode = "ABSOLUTE"
    scene.render.line_thickness = line_px
    view_layer.use_freestyle = True
    settings = view_layer.freestyle_settings
    lineset = settings.linesets[0] if settings.linesets else settings.linesets.new("lines")
    lineset.select_by_visibility = True
    lineset.visibility = "VISIBLE"
    lineset.select_by_edge_types = True
    lineset.select_silhouette = True
    lineset.select_border = True
    lineset.select_crease = True
    settings.crease_angle = math.radians(140)
    if lineset.linestyle is None:  # factory startup gives the default lineset no style
        lineset.linestyle = bpy.data.linestyles.new("console-lines")
    style = lineset.linestyle
    style.color = tuple(srgb_to_linear(c / 255) for c in WIRE_LINE_SRGB)
    style.thickness = 1.0
    scene.cycles.samples = 16
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0


def undo_wire_look() -> None:
    """Back to the look render_photo() uses (reset_scene() colour management, exposure 0)."""
    scene = bpy.context.scene
    view_layer = bpy.context.view_layer
    for obj in scene.objects:
        if obj.type == "LIGHT":
            obj.hide_render = False
    view_layer.material_override = None
    scene.render.film_transparent = False
    scene.render.use_freestyle = False
    view_layer.use_freestyle = False
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.0


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def main() -> None:
    O.reset_scene()
    kitchen()
    parts = {name: place(name) for name in PLACEMENT}
    bpy.context.view_layer.update()  # world matrices for the camera fit
    camera(parts)
    bpy.context.view_layer.update()
    suffix = "-preview" if PREVIEW else ""
    if WIREFRAME:
        render_wireframe(OUT / f"counter-wire{suffix}.png")
        print("RENDERED wireframe")
        return
    render_photo(OUT / f"counter{suffix}.png")
    print("RENDERED photo")
    if not PREVIEW:
        crops = {name: closeup_crop(pixel_bounds(objs)) for name, objs in parts.items()}
        for name, crop in crops.items():
            render_closeup(OUT / f"closeup-{name}.png", crop)
            print(f"RENDERED close-up {name} {crop}")
        (OUT / "closeups.json").write_text(json.dumps(crops, indent=1))
        render_click_map(OUT / "click-map.png", parts)
        (OUT / "click-map.json").write_text(json.dumps(CLICK_COLOURS, indent=1))
        print("RENDERED click map")


if __name__ == "__main__":  # journey.py imports this module for its scene and camera
    main()
