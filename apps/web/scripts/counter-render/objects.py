"""Model the six tableware classes and render each one like a product photo.

Run: blender -b --factory-startup -P objects.py -- <output folder>
Units: the models are written in centimetres and scaled to metres (Blender's unit).
"""

import itertools
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

OUT = Path(sys.argv[sys.argv.index("--") + 1]) if "--" in sys.argv else Path(".")
CM = 0.01

# ---------------------------------------------------------------- scene and render


def reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "OPTIX"
    prefs.get_devices()
    for device in prefs.devices:
        device.use = device.type == "OPTIX"
    scene.cycles.device = "GPU"
    scene.cycles.samples = 160
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 1000
    scene.render.resolution_y = 750
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = -1.3


def principled(name: str, color, roughness: float, **inputs) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    for key, value in inputs.items():
        bsdf.inputs[key].default_value = value
    return mat


def studio() -> None:
    world = bpy.data.worlds.new("studio")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    # A vertical gradient: dark below the horizon, lighter above, like a room. Metal and
    # glass look like metal and glass only when they have contrast to reflect.
    nodes, links = world.node_tree.nodes, world.node_tree.links
    coord = nodes.new("ShaderNodeTexCoord")
    sep = nodes.new("ShaderNodeSeparateXYZ")
    ramp = nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.45
    ramp.color_ramp.elements[0].color = (0.03, 0.032, 0.035, 1)
    ramp.color_ramp.elements[1].position = 0.6
    ramp.color_ramp.elements[1].color = (0.28, 0.30, 0.32, 1)
    mapping = nodes.new("ShaderNodeMapRange")
    mapping.inputs["From Min"].default_value = -1
    mapping.inputs["From Max"].default_value = 1
    links.new(coord.outputs["Generated"], sep.inputs["Vector"])
    links.new(sep.outputs["Z"], mapping.inputs["Value"])
    links.new(mapping.outputs["Result"], ramp.inputs["Fac"])
    links.new(ramp.outputs["Color"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = 0.6
    bpy.context.scene.world = world

    bpy.ops.mesh.primitive_plane_add(size=8)
    floor = bpy.context.active_object
    floor.data.materials.append(principled("paper", (0.36, 0.37, 0.34), 0.7))

    def area(name, location, size, power, color=(1, 1, 1)):
        light = bpy.data.lights.new(name, "AREA")
        light.size = size
        light.energy = power
        light.color = color
        obj = bpy.data.objects.new(name, light)
        obj.location = location
        bpy.context.collection.objects.link(obj)
        direction = Vector((0, 0, 0.04)) - obj.location
        obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    area("key", (-0.55, -0.6, 0.75), 0.5, 32, (1.0, 0.96, 0.9))
    area("fill", (0.7, -0.35, 0.35), 0.8, 6, (0.9, 0.95, 1.0))
    area("rim", (0.15, 0.75, 0.55), 0.35, 22)
    area("strip", (0.45, 0.1, 0.6), 0.9, 10)  # a long highlight for the cutlery


def softbox(centre: Vector, camera_location: Vector) -> None:
    """A large light panel where a flat mirror under the camera would reflect, fading from
    bright to dark across it, so polished steel shows a sheen instead of one flat colour.
    The camera never sees the panel itself."""
    to_cam = camera_location - centre
    mirror = Vector((-to_cam.x, -to_cam.y, to_cam.z)).normalized()
    bpy.ops.mesh.primitive_plane_add(size=1)
    panel = bpy.context.active_object
    panel.name = "softbox"
    panel.scale = (1.0, 0.55, 1)
    panel.location = centre + mirror * 0.65
    panel.rotation_euler = (centre - panel.location).to_track_quat("Z", "Y").to_euler()
    panel.rotation_euler.rotate_axis("X", math.pi)
    panel.visible_camera = False
    mat = bpy.data.materials.new("softbox")
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    emit = nodes.new("ShaderNodeEmission")
    coord = nodes.new("ShaderNodeTexCoord")
    sep = nodes.new("ShaderNodeSeparateXYZ")
    ramp = nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.42
    ramp.color_ramp.elements[0].color = (0.02, 0.02, 0.02, 1)
    ramp.color_ramp.elements[1].position = 0.62
    ramp.color_ramp.elements[1].color = (1, 1, 1, 1)
    links.new(coord.outputs["Generated"], sep.inputs["Vector"])
    links.new(sep.outputs["X"], ramp.inputs["Fac"])
    links.new(ramp.outputs["Color"], emit.inputs["Color"])
    emit.inputs["Strength"].default_value = 2.6
    links.new(emit.outputs["Emission"], out.inputs["Surface"])
    panel.data.materials.append(mat)


def frame(obj_list, elevation_deg: float, azimuth_deg: float = -32, lens_mm: float = 60) -> None:
    points = [o.matrix_world @ Vector(c) for o in obj_list for c in o.bound_box]
    lo = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    hi = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    centre = (lo + hi) / 2
    radius = (hi - lo).length / 2
    cam_data = bpy.data.cameras.new("cam")
    cam_data.lens = lens_mm
    cam = bpy.data.objects.new("cam", cam_data)
    bpy.context.collection.objects.link(cam)
    half_fov = math.atan((cam_data.sensor_width * 0.75 / 2) / lens_mm)
    distance = radius / math.sin(half_fov) * 1.12
    el, az = math.radians(elevation_deg), math.radians(azimuth_deg)
    cam.location = (
        centre
        + Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
        * distance
    )
    cam.rotation_euler = (centre - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam_data.dof.use_dof = True
    cam_data.dof.focus_distance = (centre - cam.location).length
    cam_data.dof.aperture_fstop = 5.6
    bpy.context.scene.camera = cam
    softbox(centre, cam.location)


# ---------------------------------------------------------------- modelling helpers


def lathe(
    name: str, profile_cm, material, segments: int = 96, subsurf: int = 2
) -> bpy.types.Object:
    """Spin a closed (radius, height) profile around the Z axis."""
    mesh = bpy.data.meshes.new(name)
    verts = [(r * CM, 0.0, z * CM) for r, z in profile_cm]
    edges = [(i, i + 1) for i in range(len(verts) - 1)]
    mesh.from_pydata(verts, edges, [])
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    screw = obj.modifiers.new("lathe", "SCREW")
    screw.axis = "Z"
    screw.steps = segments
    screw.render_steps = segments
    screw.use_merge_vertices = True
    screw.merge_threshold = 0.0001
    screw.use_normal_calculate = True
    screw.use_smooth_shade = True  # the faces the spin makes are flat-shaded otherwise
    if subsurf:
        sub = obj.modifiers.new("smooth", "SUBSURF")
        sub.levels = subsurf
        sub.render_levels = subsurf
    obj.data.materials.append(material)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.shade_smooth()
    return obj


def resample(points, step: float):
    """Split each outline edge into pieces no longer than `step`."""
    out = []
    for i, a in enumerate(points):
        b = points[(i + 1) % len(points)]
        n = max(1, math.ceil(math.dist(a, b) / step))
        for k in range(n):
            t = k / n
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


def flat_piece(name: str, outline_cm, thickness_cm: float, material, z_of=None) -> bpy.types.Object:
    """Extrude a 2D outline (x across, y along the piece) into a thin bevelled solid.
    `z_of(y)` lifts the piece along its length, for a gentle curve."""
    bm = bmesh.new()
    pts = resample(outline_cm, 0.35)
    verts = [bm.verts.new((x * CM, y * CM, 0)) for x, y in pts]
    face = bm.faces.new(verts)
    extruded = bmesh.ops.extrude_face_region(bm, geom=[face])
    top = [v for v in extruded["geom"] if isinstance(v, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=top, vec=(0, 0, thickness_cm * CM))
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method="BEAUTY", ngon_method="BEAUTY")
    if z_of is not None:
        for v in bm.verts:
            v.co.z += z_of(v.co.y / CM) * CM
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bevel = obj.modifiers.new("edge", "BEVEL")
    bevel.width = 0.09 * CM
    bevel.segments = 5
    bevel.profile = 0.5
    bevel.limit_method = "ANGLE"
    bevel.harden_normals = True
    obj.data.materials.append(material)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.shade_smooth()
    obj.modifiers.new("normals", "WEIGHTED_NORMAL")
    return obj


# ---------------------------------------------------------------- the six classes


def make_cup(color):
    glaze = principled("glaze", color, 0.16, **{"Coat Weight": 0.7, "Coat Roughness": 0.05})
    body = lathe(
        "cup",
        [
            (0, 0),
            (3.5, 0),
            (3.85, 0.25),
            (4.05, 0.9),
            (4.2, 5),
            (4.3, 9.2),
            (4.24, 9.5),
            (4.0, 9.45),
            (3.92, 9.0),
            (3.8, 5),
            (3.7, 1.1),
            (3.3, 0.75),
            (0, 0.75),
        ],
        glaze,
    )
    curve = bpy.data.curves.new("handle", "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = 0.5 * CM
    curve.bevel_resolution = 6
    curve.use_fill_caps = True
    spline = curve.splines.new("NURBS")
    # Both ends run into the wall (outer radius about 4.1-4.3 cm at these heights, inner
    # 3.8 cm), so the handle grows out of the mug instead of stopping short of it.
    pts = [
        (3.9, 7.9),
        (4.5, 7.9),
        (5.9, 8.1),
        (7.1, 7.0),
        (7.1, 4.3),
        (5.9, 2.9),
        (4.5, 2.8),
        (3.9, 2.8),
    ]
    spline.points.add(len(pts) - 1)
    for p, (x, z) in zip(spline.points, pts, strict=True):
        p.co = (x * CM, 0, z * CM, 1)
    spline.order_u = 4
    spline.use_endpoint_u = True
    handle = bpy.data.objects.new("handle", curve)
    bpy.context.collection.objects.link(handle)
    handle.scale = (1, 1.35, 1)  # a flatter, wider strap than a round rod
    curve.materials.append(glaze)
    return [body, handle], 24


def make_glass():
    """An empty, clear tumbler: thin walls tapering out to a rounded rim, on a thick base whose
    inside bottom curves up into the wall, like a heavy drinking glass."""
    glass = principled("glass", (1.0, 1.0, 1.0), 0.0, **{"Transmission Weight": 1.0, "IOR": 1.5})
    body = lathe(
        "glass",
        [
            # Outside: a softened foot, then the wall straight up to the rim.
            (0, 0),
            (2.62, 0),
            (2.75, 0.08),
            (2.8, 0.3),
            (3.62, 10.6),
            # Rounded rim.
            (3.635, 10.68),
            (3.6, 10.74),
            (3.55, 10.72),
            (3.5, 10.62),
            # Inside: the wall down to the thick base, curving into a slightly domed bottom.
            (2.72, 1.6),
            (2.66, 1.45),
            (2.55, 1.36),
            (2.35, 1.29),
            (2.0, 1.25),
            (1.2, 1.23),
            (0, 1.22),
        ],
        glass,
        segments=256,
        subsurf=0,  # refraction magnifies any smoothing error, so clear objects stay exact
    )
    return [body], 22


def make_plate():
    ceramic = principled(
        "ceramic", (0.93, 0.92, 0.89), 0.2, **{"Coat Weight": 0.6, "Coat Roughness": 0.04}
    )
    plate = lathe(
        "plate",
        [
            (0, 0.3),
            (8.2, 0.3),
            (8.5, 0.0),
            (9.0, 0.0),
            (9.4, 0.45),
            (12.9, 1.55),
            (13.5, 1.95),
            (13.42, 2.1),
            (12.8, 1.88),
            (9.3, 0.95),
            (8.9, 0.78),
            (0, 0.78),
        ],
        ceramic,
    )
    return [plate], 30


# Polished stainless: bright and mirror-like.
STEEL = {"color": (0.93, 0.93, 0.95), "roughness": 0.06}


def steel():
    return principled("steel", STEEL["color"], STEEL["roughness"], Metallic=1.0, Anisotropic=0.15)


def smoothstep(a: float, b: float, y: float) -> float:
    t = min(1.0, max(0.0, (y - a) / (b - a)))
    return t * t * (3 - 2 * t)


def lerp_points(points, y: float) -> float:
    """Piecewise-smooth interpolation through (y, value) points."""
    for (y0, v0), (y1, v1) in itertools.pairwise(points):
        if y0 <= y <= y1:
            return v0 + (v1 - v0) * smoothstep(y0, y1, y)
    return points[0][1] if y < points[0][0] else points[-1][1]


def spline_points(points, y: float) -> float:
    """Catmull-Rom curve through (y, value) points: unlike lerp_points it keeps the slope
    between points, so a sloping profile stays one smooth line without ripples."""
    if y <= points[0][0]:
        return points[0][1]
    if y >= points[-1][0]:
        return points[-1][1]
    i = max(k for k in range(len(points) - 1) if points[k][0] <= y)
    (ya, va), (yb, vb) = points[i], points[i + 1]

    def slope(k):
        lo, hi = points[max(k - 1, 0)], points[min(k + 1, len(points) - 1)]
        return (hi[1] - lo[1]) / (hi[0] - lo[0])

    h = yb - ya
    t = (y - ya) / h
    ma, mb = slope(i) * h, slope(i + 1) * h
    return (
        (2 * t**3 - 3 * t**2 + 1) * va
        + (t**3 - 2 * t**2 + t) * ma
        + (-2 * t**3 + 3 * t**2) * vb
        + (t**3 - t**2) * mb
    )


def loft(
    name: str,
    y0: float,
    y1: float,
    half_width,
    half_thick,
    centre_z,
    material,
    centre_x=lambda y: 0.0,
    stations: int = 140,
    ring: int = 28,
    power: float = 2.0,
    cap_cm: float = 0.35,
) -> bpy.types.Object:
    """A smooth solid along y with an oval cross-section that changes along its length:
    the way cutlery is shaped. Both ends are closed with a rounded cap."""
    bm = bmesh.new()
    rings = []
    for i in range(stations + 1):
        y = y0 + (y1 - y0) * i / stations
        # Round the two ends: the section shrinks like a quarter circle over the last cap_cm.
        end = min(y - y0, y1 - y)
        cap = math.sqrt(max(0.0, 1 - (1 - min(1.0, end / cap_cm)) ** 2))
        w, t = max(0.004, half_width(y) * cap), max(0.004, half_thick(y) * cap)
        cx, cz = centre_x(y), centre_z(y)
        e = 2.0 / power  # power 2 is an oval; higher is a squarer, rounded rectangle

        def sq(v, e=e):
            return math.copysign(abs(v) ** e, v)

        rings.append(
            [
                bm.verts.new(
                    ((cx + w * sq(math.cos(a))) * CM, y * CM, (cz + t * sq(math.sin(a))) * CM)
                )
                for a in [2 * math.pi * k / ring for k in range(ring)]
            ]
        )
    for a, b in itertools.pairwise(rings):
        for k in range(ring):
            bm.faces.new((a[k], a[(k + 1) % ring], b[(k + 1) % ring], b[k]))
    for loop, flip in ((rings[0], True), (rings[-1], False)):
        centre = bm.verts.new(sum((v.co for v in loop), Vector()) / ring)
        for k in range(ring):
            tri = (loop[k], loop[(k + 1) % ring], centre)
            bm.faces.new(tri[::-1] if flip else tri)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(material)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def group(name: str, parts, angle_deg: float = -38) -> bpy.types.Object:
    pivot = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(pivot)
    for part in parts:
        part.parent = pivot
    pivot.rotation_euler.z = math.radians(angle_deg)
    return pivot


def make_fork():
    """A dinner fork after the user's reference photo, from the same set as the spoon: a flat
    handle widening to a broad rounded end, a narrow neck, and a head with four long pointed
    tines. Lying on the counter it rests on the handle's end and the back of its head; the
    handle stays high in between and the tines curve up off the counter. y = 0 is the end."""
    metal = steel()
    length = 19.6
    head_end = 15.0  # where the slots between the tines begin
    width = [
        (0, 0.44),
        (0.9, 0.62),
        (2.4, 0.66),
        (5.5, 0.56),
        (8.6, 0.38),
        (10.0, 0.25),
        (11.8, 0.24),
        (12.8, 0.42),
        (13.8, 0.85),
        (14.6, 0.98),
        (head_end, 1.0),
    ]
    thick = [(0, 0.12), (3, 0.14), (8.6, 0.15), (10.0, 0.16), (12.5, 0.12), (head_end, 0.09)]
    height = [
        (0.0, thick[0][1]),  # the end's underside touches the counter
        (0.8, 0.34),
        (2.2, 0.64),
        (4.5, 0.84),
        (7.5, 0.96),
        (10.0, 0.98),  # highest point, behind the neck
        (11.8, 0.62),
        (13.3, 0.1),  # the back of the head touches the counter
        (16.0, 0.3),
        (length, 0.78),  # tine tips curve up
    ]

    def fork_z(y):
        return spline_points(height, y)

    body = loft(
        "fork-body",
        0,
        head_end,
        lambda y: lerp_points(width, y),
        lambda y: lerp_points(thick, y),
        fork_z,
        metal,
        power=2.6,
        cap_cm=0.35,
        stations=220,
    )
    parts = [body]
    for i, cx in enumerate((-0.76, -0.253, 0.253, 0.76)):
        parts.append(
            loft(
                f"fork-tine-{i}",
                14.5,
                length,
                lambda y: 0.205 - 0.14 * smoothstep(15.5, length, y),
                lambda y: 0.085 - 0.035 * smoothstep(15.0, length, y),
                fork_z,
                metal,
                # The tines draw in very slightly toward their points.
                centre_x=lambda y, cx=cx: cx * (1 - 0.08 * smoothstep(15.0, length, y)),
                stations=90,
                ring=20,
                cap_cm=0.3,
            )
        )
    return [group("fork", parts), *parts], 55


KNIFE_LENGTH_CM = 30.0


def make_knife():
    """A chef's knife, after the user's reference photo: a deep blade with a straight spine
    that drops slightly into the point and a curved edge sweeping up to it, a short steel
    bolster, and a black three-rivet handle whose butt hooks down. Modelled lying on its
    side: x is across the blade (the edge toward -x), y along it from the butt."""
    blade_steel = principled("blade", STEEL["color"], 0.22, Metallic=1.0)  # satin, not mirror
    collar_steel = steel()
    plastic = principled(
        "handle", (0.018, 0.018, 0.02), 0.32, **{"Coat Weight": 0.25, "Coat Roughness": 0.2}
    )
    spine_x = 1.1  # the spine and the top of the handle line up here
    handle_end, blade_start, length = 11.5, 11.4, KNIFE_LENGTH_CM
    heel_depth = 3.9  # spine to edge at the heel

    # Lying flat, the knife rests on the thickest part of its handle (by the bolster) and
    # on the blade's point, so its middle plane tilts down gently toward the point.
    rest_z, point_z = 0.66, 0.035

    def mid_z(y):
        return rest_z + (point_z - rest_z) * (y - handle_end) / (length - handle_end)

    # Handle: half-height across the grip and half-thickness, with the butt hooking down.
    h_width = [(0, 1.05), (1.2, 1.12), (4, 1.02), (8, 0.98), (handle_end, 1.0)]
    h_thick = [(0, 0.62), (5, 0.7), (handle_end, 0.66)]

    def hook(y):
        return smoothstep(2.2, 0.0, y)

    def h_half(y):
        return lerp_points(h_width, y) + 0.3 * hook(y)

    handle = loft(
        "knife-handle",
        0,
        handle_end,
        h_half,
        lambda y: lerp_points(h_thick, y),
        mid_z,
        plastic,
        centre_x=lambda y: spine_x - h_half(y),
        power=2.6,
        cap_cm=0.9,
    )
    bolster = loft(
        "knife-bolster",
        handle_end - 0.3,
        handle_end + 0.9,
        lambda y: 1.02,
        lambda y: 0.62 - 0.5 * smoothstep(handle_end - 0.3, handle_end + 0.9, y),
        mid_z,
        collar_steel,
        centre_x=lambda y: spine_x - 1.02,
        power=2.6,
        cap_cm=0.2,
    )

    # Blade, measured down from the spine line: the top drops into the point over the last
    # 45 %, the edge runs straight for the first 38 % and then sweeps up to meet it.
    def top(y):
        t = (y - blade_start) / (length - blade_start)
        return 0.9 * max(0.0, (t - 0.55) / 0.45) ** 2

    def bottom(y):
        t = (y - blade_start) / (length - blade_start)
        u = max(0.0, (t - 0.38) / 0.62)
        heel = 1 - 0.1 * smoothstep(0.06, 0.0, t)  # a softly rounded heel corner
        return top(y) + (heel_depth * heel - top(y)) * max(0.0, 1 - u * u) ** 0.85

    blade = loft(
        "knife-blade",
        blade_start,
        length,
        lambda y: (bottom(y) - top(y)) / 2,
        lambda y: 0.07 - 0.035 * (y - blade_start) / (length - blade_start),
        mid_z,
        blade_steel,
        centre_x=lambda y: spine_x - (top(y) + bottom(y)) / 2,
        stations=220,
        ring=32,
        cap_cm=0.15,
    )

    rivets = []
    for i, y in enumerate((2.6, 5.9, 9.2)):
        surface_z = mid_z(y) + lerp_points(h_thick, y)
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=40,
            radius=0.22 * CM,
            depth=0.1 * CM,
            location=((spine_x - h_half(y)) * CM, y * CM, (surface_z - 0.03) * CM),
        )
        rivet = bpy.context.active_object
        rivet.name = f"knife-rivet-{i}"
        rivet.data.materials.append(collar_steel)
        bev = rivet.modifiers.new("edge", "BEVEL")
        bev.width = 0.03 * CM
        bev.segments = 3
        bpy.ops.object.shade_smooth()
        rivets.append(rivet)
    parts = [handle, bolster, blade, *rivets]
    return [group("knife", parts), *parts], 55


def make_spoon():
    """Teaspoon modelled on the user's reference photo: a pointed-oval bowl whose heel sits
    on the counter with its tip raised, a neck curving up out of the bowl, then a thick
    handle that stays high and nearly level until its last 2 cm bend down so the end
    touches the counter. A thin raised bead runs along the handle's edge."""
    metal = steel()
    bowl_tilt_deg = 9.0  # tip up: the spoon rests on the bowl's heel and the handle end
    bowl_centre_y = 14.4
    bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32, radius=1.0)
    bowl = bpy.context.active_object
    bowl.name = "spoon-bowl"
    bm = bmesh.new()
    bm.from_mesh(bowl.data)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z > 0.0001], context="VERTS")
    # Pointed oval: narrowing hard into the neck (-y) and to a rounded point at the tip (+y).
    for v in bm.verts:
        v.co.x *= 1 - 0.42 * max(0.0, -v.co.y) ** 1.3
        v.co.x *= 1 - 0.3 * max(0.0, v.co.y) ** 2.2
    bm.to_mesh(bowl.data)
    bm.free()
    bowl.scale = (2.05 * CM, 3.2 * CM, 0.8 * CM)
    bowl.rotation_euler.x = math.radians(bowl_tilt_deg)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    shell_cm = 0.12  # Solidify grows the shell outward (down) by this much
    lowest_cm = min(v.co.z for v in bowl.data.vertices) / CM
    bowl.location = (0, bowl_centre_y * CM, (shell_cm - lowest_cm) * CM)
    back_rim = min(bowl.data.vertices, key=lambda v: v.co.y)
    neck_y = bowl_centre_y + back_rim.co.y / CM + 0.2  # just inside the back rim
    neck_z = bowl.location.z / CM + back_rim.co.z / CM
    solid = bowl.modifiers.new("shell", "SOLIDIFY")
    solid.thickness = shell_cm * CM
    solid.offset = 1
    sub = bowl.modifiers.new("smooth", "SUBSURF")
    sub.levels = sub.render_levels = 2
    bowl.data.materials.append(metal)
    bpy.ops.object.shade_smooth()

    # Handle, y = 0 at its end: about 3 mm thick, a narrow neck widening steadily to a
    # long rounded end.
    width = [
        (0, 0.44),
        (0.9, 0.62),
        (2.4, 0.66),
        (5.5, 0.56),
        (8.6, 0.38),
        (10.0, 0.25),
        (neck_y, 0.3),
    ]
    thick = [(0, 0.12), (3, 0.14), (8.6, 0.15), (10.0, 0.16), (neck_y, 0.13)]
    height = [
        (0.0, thick[0][1]),  # the end's underside touches the counter
        (0.8, 0.34),
        (2.2, 0.64),  # the last 2 cm bend down to the counter
        (4.5, 0.84),
        (7.5, 0.96),
        (neck_y - 2.0, 1.02),  # highest point, behind the bowl
        (neck_y - 0.9, neck_z + 0.42),  # neck curving gently up out of the bowl
        (neck_y, neck_z + 0.06),
    ]

    def handle_width(y):
        return lerp_points(width, y)

    def handle_thick(y):
        return lerp_points(thick, y)

    def handle_z(y):
        return spline_points(height, y)

    handle = loft(
        "spoon-handle",
        0,
        neck_y,
        handle_width,
        handle_thick,
        handle_z,
        metal,
        power=2.6,
        cap_cm=0.6,
        stations=220,
    )
    # Decorative bead: a thin raised line following each edge of the handle's top face,
    # from near the end to where the handle narrows into the neck.
    bead_inset_cm = 0.14
    beads = [
        loft(
            f"spoon-bead-{side}",
            0.5,
            8.4,
            lambda y: 0.03,
            lambda y: 0.022,
            lambda y: handle_z(y) + handle_thick(y) * 0.86,
            metal,
            centre_x=lambda y, s=side: s * (handle_width(y) - bead_inset_cm),
            stations=160,
            ring=12,
            cap_cm=0.2,
        )
        for side in (-1, 1)
    ]
    return [group("spoon", [handle, bowl, *beads]), handle, bowl, *beads], 55


MAKERS = {
    "cup": lambda: make_cup((0.42, 0.05, 0.025)),
    "glass": make_glass,
    "plate": make_plate,
    "fork": make_fork,
    "knife": make_knife,
    "spoon": make_spoon,
}


def main() -> None:
    only = sys.argv[sys.argv.index("--") + 2 :] or list(MAKERS)
    for name in only:
        reset_scene()
        studio()
        objects, elevation = MAKERS[name]()
        bpy.context.view_layer.update()
        frame(objects, elevation)
        bpy.context.scene.render.filepath = str(OUT / f"{name}.png")
        bpy.ops.render.render(write_still=True)
        print(f"RENDERED {name}")


if __name__ == "__main__":
    main()
