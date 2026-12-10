"""The kitchen around the hero's counter (journey.py's night set only): an undermount steel
sink with a gooseneck tap on the left, a four-burner gas hob on the right under a chimney
range hood with two warm lights, cabinet doors with bar handles, and a counter and tiled wall
long and tall enough to hold them. scene.py's scan photo keeps its plain counter.

Everything here is an unparented mesh, so journey.kitchen_parts() sweeps it in with the
counter; the hood's parts are named "hood-..." and sweep in with the wall.
"""

import math
from itertools import pairwise

import bmesh
import bpy
import objects as O
from mathutils import Vector

CM = O.CM

# The counter and its cabinet run this long (the scan photo's are 2 m): wide enough that the
# hob and the sink keep clear of its ends.
COUNTER_LENGTH_M = 3.6
# The wall rises past the hood's chimney; its tiles are laid at their real 15 x 7.5 cm.
WALL_LENGTH_M = 4.4
WALL_HEIGHT_M = 1.6
WALL_FACE_Y = 0.32  # scene.kitchen()'s backsplash plane

SINK_CENTRE = (-0.66, -0.02)  # world x, y in metres; the place setting spans x -0.23..0.29
SINK_OPENING_M = (0.50, 0.36)
SINK_DEPTH_M = 0.2
SINK_CORNER_M = 0.03
SLAB_M = 0.04  # the oak top's thickness

HOB_CENTRE = (0.72, -0.01)
HOB_M = (0.60, 0.50)
# The grate bars' centre above the glass: high enough to clear the burner caps.
GRATE_BAR_Z = 0.03
HOB_BURNERS = (  # offset from the hob's centre (m) and crown radius (m)
    ((-0.15, 0.11), 0.042),
    ((-0.15, -0.11), 0.034),
    ((0.15, 0.11), 0.034),
    ((0.15, -0.09), 0.052),
)

HOOD_BOTTOM_Z = 0.66  # above the hob, as a gas hob's hood is hung
HOOD_M = (0.66, 0.48)  # canopy width (x) and depth out from the wall (y)
HOOD_SKIRT_M = 0.07
HOOD_SLOPE_TOP_Z = 0.86
CHIMNEY_WIDTH_M = 0.30
HOOD_LAMP_W = 9.0
HOOD_LAMP_LINEAR = (1.0, 0.72, 0.46)


# ---------------------------------------------------------------- materials


def brushed_steel(roughness: float = 0.26) -> bpy.types.Material:
    return O.principled(
        "brushed-steel", (0.72, 0.72, 0.73), roughness, Metallic=1.0, Anisotropic=0.6
    )


def chrome() -> bpy.types.Material:
    return O.principled("chrome", (0.9, 0.9, 0.92), 0.06, Metallic=1.0)


def cast_iron() -> bpy.types.Material:
    return O.principled("cast-iron", (0.018, 0.018, 0.02), 0.55)


def black_glass() -> bpy.types.Material:
    return O.principled("hob-glass", (0.006, 0.006, 0.008), 0.05, **{"Coat Weight": 0.6})


# ---------------------------------------------------------------- helpers


def box(name: str, centre, size, material, bevel_m: float = 0.0) -> bpy.types.Object:
    bpy.ops.mesh.primitive_cube_add(size=1, location=centre)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel_m:
        bev = obj.modifiers.new("edge", "BEVEL")
        bev.width = bevel_m
        bev.segments = 3
    obj.data.materials.append(material)
    return obj


def cylinder(name: str, centre, radius: float, depth: float, material, axis: str = "Z"):
    rotation = {"Z": (0, 0, 0), "X": (0, math.radians(90), 0), "Y": (math.radians(90), 0, 0)}
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=48, radius=radius, depth=depth, location=centre, rotation=rotation[axis]
    )
    obj = bpy.context.active_object
    obj.name = name
    bpy.ops.object.shade_smooth()
    obj.data.materials.append(material)
    return obj


def join(name: str, objs: list[bpy.types.Object]) -> bpy.types.Object:
    """One object from many, modifiers applied, so the reveal treats a fitting as one."""
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        for modifier in list(obj.modifiers):
            bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    joined = bpy.context.active_object
    joined.name = name
    return joined


# ---------------------------------------------------------------- the room


def lengthen_room() -> None:
    """The counter, its cabinet and the light strip longer; the wall taller and wider."""
    counter = bpy.data.objects["counter"]
    counter.scale.x = COUNTER_LENGTH_M
    cabinet = next(
        o
        for o in bpy.data.objects
        if o.type == "MESH"
        and any(s.material and s.material.name == "cabinet" for s in o.material_slots)
    )
    cabinet.scale.x = COUNTER_LENGTH_M
    wall = bpy.data.objects["backsplash"]
    wall.scale = (WALL_LENGTH_M, WALL_HEIGHT_M, 1)
    wall.location.z = WALL_HEIGHT_M / 2
    bpy.ops.object.select_all(action="DESELECT")
    wall.select_set(True)
    bpy.context.view_layer.objects.active = wall
    # Object-space tiles: with the scale applied, a tile is its real size.
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    # Satin, not glazed: a glossy coat mirrored the bright reflection room evenly over the
    # whole tall wall, so it never fell dark above the lit counter.
    tiles = wall.material_slots[0].material.node_tree.nodes["Principled BSDF"]
    tiles.inputs["Coat Weight"].default_value = 0.1
    tiles.inputs["Roughness"].default_value = 0.35


def cabinet_doors() -> None:
    """Door gaps and steel bar handles along the cabinet front (its face is at y -0.31 m)."""
    front_y = -0.312
    gap = O.principled("door-gap", (0.02, 0.02, 0.022), 0.6)
    steel = brushed_steel()
    edges = [-1.8, -1.5, -1.2, -0.9, -0.42, 0.0, 0.42, 1.02, 1.5, 1.8]  # door edges along x
    parts = []
    for i, x in enumerate(edges[1:-1]):
        parts.append(box(f"door-gap-{i}", (x, front_y, -0.47), (0.004, 0.004, 0.84), gap))
    # A drawer line under the hob, and a handle near the top of each door.
    parts.append(box("drawer-gap", (HOB_CENTRE[0], front_y, -0.19), (0.6, 0.004, 0.004), gap))
    for i, (a, b) in enumerate(pairwise(edges)):
        centre = (a + b) / 2
        z = -0.1 if not (a < HOB_CENTRE[0] < b) else -0.11
        parts.append(cylinder(f"handle-{i}", (centre, front_y - 0.022, z), 0.006, 0.16, steel, "X"))
        for side in (-0.07, 0.07):
            parts.append(
                cylinder(
                    f"handle-post-{i}",
                    (centre + side, front_y - 0.011, z),
                    0.004,
                    0.022,
                    steel,
                    "Y",
                )
            )
    join("cabinet-doors", parts)


# ---------------------------------------------------------------- the sink


def sink() -> None:
    """An undermount basin under a rounded cut in the oak, with its drain."""
    x, y = SINK_CENTRE
    w, d = SINK_OPENING_M
    counter = bpy.data.objects["counter"]
    cutter = box(
        "sink-cutter", (x, y, -SLAB_M / 2), (w, d, SLAB_M * 3), O.principled("cut", (0, 0, 0), 1)
    )
    rounding = cutter.modifiers.new("corners", "BEVEL")
    rounding.width = SINK_CORNER_M
    rounding.segments = 8
    rounding.affect = "EDGES"
    rounding.limit_method = "ANGLE"
    cut = counter.modifiers.new("sink", "BOOLEAN")
    cut.operation = "DIFFERENCE"
    cut.solver = "EXACT"
    cut.object = cutter
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = counter
    counter.select_set(True)
    # Keep the slab's own bevel last, so it rounds the cut's edges too.
    bpy.ops.object.modifier_move_to_index(modifier="sink", index=0)
    bpy.ops.object.modifier_apply(modifier="sink")
    bpy.data.objects.remove(cutter)

    # The basin: an open box tucked 1 cm under the slab on every side.
    steel = brushed_steel()
    mesh = bpy.data.meshes.new("basin")
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    top = [f for f in bm.faces if f.normal.z > 0.9]
    bmesh.ops.delete(bm, geom=top, context="FACES")
    bm.to_mesh(mesh)
    bm.free()
    basin = bpy.data.objects.new("sink-basin", mesh)
    bpy.context.collection.objects.link(basin)
    basin.scale = (w + 0.02, d + 0.02, SINK_DEPTH_M)
    basin.location = (x, y, -SLAB_M - SINK_DEPTH_M / 2 + 0.002)
    bpy.ops.object.select_all(action="DESELECT")
    basin.select_set(True)
    bpy.context.view_layer.objects.active = basin
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    shell = basin.modifiers.new("shell", "SOLIDIFY")
    shell.thickness = 0.008
    rounding = basin.modifiers.new("corners", "BEVEL")
    rounding.width = SINK_CORNER_M
    rounding.segments = 8
    basin.modifiers.new("smooth", "WEIGHTED_NORMAL")
    basin.data.materials.append(steel)
    floor_z = -SLAB_M - SINK_DEPTH_M + 0.003
    drain = cylinder("drain", (x + 0.08, y + 0.04, floor_z + 0.002), 0.042, 0.004, steel)
    hole = cylinder(
        "drain-hole", (x + 0.08, y + 0.04, floor_z + 0.003), 0.026, 0.004,
        O.principled("drain-dark", (0.01, 0.01, 0.01), 0.4),
    )  # fmt: skip
    join("sink", [basin, drain, hole])


def tap() -> None:
    """A chrome gooseneck at the back of the sink, its spout over the basin."""
    x = SINK_CENTRE[0]
    back = WALL_FACE_Y - 0.07
    curve = bpy.data.curves.new("tap", "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = 0.011
    curve.bevel_resolution = 6
    curve.resolution_u = 32
    curve.use_fill_caps = True
    spline = curve.splines.new("BEZIER")
    points = [
        (x, back, 0.0),
        (x, back, 0.26),
        (x, back - 0.07, 0.36),
        (x, back - 0.17, 0.33),
        (x, back - 0.2, 0.25),
    ]
    spline.bezier_points.add(len(points) - 1)
    for point, co in zip(spline.bezier_points, points, strict=True):
        point.co = co
        point.handle_left_type = point.handle_right_type = "AUTO"
    neck = bpy.data.objects.new("tap-neck", curve)
    bpy.context.collection.objects.link(neck)
    bpy.ops.object.select_all(action="DESELECT")
    neck.select_set(True)
    bpy.context.view_layer.objects.active = neck
    bpy.ops.object.convert(target="MESH")
    bpy.ops.object.shade_smooth()
    metal = chrome()
    neck.data.materials.append(metal)
    base = cylinder("tap-base", (x, back, 0.03), 0.026, 0.06, metal)
    nozzle = cylinder("tap-nozzle", (x, back - 0.2, 0.245), 0.0125, 0.02, metal)
    # A single lever on the base's right side, its arm leaning back toward the wall.
    lever_pivot = cylinder("tap-lever-pivot", (x + 0.03, back, 0.04), 0.011, 0.014, metal, "X")
    lever = box("tap-lever", (x + 0.04, back + 0.012, 0.075), (0.008, 0.012, 0.07), metal, 0.003)
    lever.rotation_euler = (math.radians(-20), 0, 0)
    join("tap", [neck, base, nozzle, lever_pivot, lever])


# ---------------------------------------------------------------- the hob and hood


def hob() -> None:
    """A black glass gas hob with four burners under cast-iron grates, knobs at the front."""
    cx, cy = HOB_CENTRE
    w, d = HOB_M
    plate_top = 0.006
    parts = [box("hob-plate", (cx, cy, plate_top / 2), (w, d, plate_top), black_glass(), 0.003)]
    alloy = O.principled("burner-alloy", (0.42, 0.42, 0.43), 0.45, Metallic=1.0)
    enamel = O.principled("burner-cap", (0.015, 0.015, 0.016), 0.3)
    iron = cast_iron()
    for (dx, dy), radius in HOB_BURNERS:
        x, y = cx + dx, cy + dy
        parts.append(cylinder("burner-crown", (x, y, plate_top + 0.008), radius, 0.016, alloy))
        parts.append(
            cylinder("burner-cap", (x, y, plate_top + 0.019), radius * 0.74, 0.007, enamel)
        )
        # Four fingers reach from the grate's frame in toward the flame ring.
        gx = cx + math.copysign(0.15, dx)
        to_frame = {
            0: gx + 0.13 - x,
            180: x - (gx - 0.13),
            90: (cy + (0.225 if dy > 0 else 0.0)) - y,
            270: y - (cy + (0.0 if dy > 0 else -0.225)),
        }
        for angle, frame_at in to_frame.items():
            a = math.radians(angle)
            inner = radius + 0.008
            reach = frame_at - inner
            mid = inner + reach / 2
            finger = box(
                "grate-finger",
                (x + math.cos(a) * mid, y + math.sin(a) * mid, plate_top + GRATE_BAR_Z),
                (reach, 0.009, 0.012),
                iron,
            )
            finger.rotation_euler.z = a
            parts.append(finger)
    # Two grates, each a frame over a pair of burners.
    for side in (-1, 1):
        gx = cx + side * 0.15
        for dy in (-0.225, 0.0, 0.225):
            at = (gx, cy + dy, plate_top + GRATE_BAR_Z)
            parts.append(box("grate-bar", at, (0.272, 0.012, 0.014), iron))
        for dx in (-0.13, 0.13):
            at = (gx + dx, cy, plate_top + GRATE_BAR_Z)
            parts.append(box("grate-bar", at, (0.012, 0.462, 0.014), iron))
        # Feet hold the grate off the glass.
        foot_h = GRATE_BAR_Z - 0.007
        for dx in (-0.13, 0.13):
            for dy in (-0.225, 0.0, 0.225):
                at = (gx + dx, cy + dy, plate_top + foot_h / 2)
                parts.append(box("grate-foot", at, (0.014, 0.014, foot_h), iron))
    steel = brushed_steel()
    for i, dx in enumerate((-0.2, -0.1, 0.1, 0.2)):
        knob_at = (cx + dx, cy - d / 2 + 0.035, plate_top + 0.011)
        parts.append(cylinder(f"knob-{i}", knob_at, 0.017, 0.022, steel))
        parts.append(
            box(
                "knob-mark",
                (knob_at[0], knob_at[1] + 0.008, plate_top + 0.0225),
                (0.003, 0.012, 0.002),
                enamel,
            )
        )
    join("hob", parts)


def frustum_mesh(name: str, bottom: tuple, top: tuple) -> bpy.types.Mesh:
    """A box whose top face is `top` = (x0, x1, y0, y1, z) over `bottom` (same, at its z)."""
    bm = bmesh.new()
    corners = []
    for x0, x1, y0, y1, z in (bottom, top):
        corners.append(
            [bm.verts.new((x, y, z)) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
        )
    lo, hi = corners
    bm.faces.new(lo[::-1])
    bm.faces.new(hi)
    for i in range(4):
        j = (i + 1) % 4
        bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    return mesh


def hood() -> None:
    """A chimney hood over the hob: a skirt, a sloped canopy, a chimney to the wall's top,
    and two warm lamps in its underside lighting the hob."""
    cx = HOB_CENTRE[0]
    w, d = HOOD_M
    wall_y = WALL_FACE_Y - 0.001
    front_y = wall_y - d
    # Rougher than the sink's steel: the hood's flat facets mirrored the moon lamp as hard
    # white shapes.
    steel = brushed_steel(roughness=0.4)
    skirt = box(
        "hood-skirt",
        (cx, wall_y - d / 2, HOOD_BOTTOM_Z + HOOD_SKIRT_M / 2),
        (w, d, HOOD_SKIRT_M),
        steel,
        0.004,
    )
    # The canopy's top is its bottom scaled about the wall's centre line by one factor, so
    # every sloped face is flat (two factors bent them, and the bend caught the light).
    cw = CHIMNEY_WIDTH_M
    cd = d * cw / w
    slope_bottom = HOOD_BOTTOM_Z + HOOD_SKIRT_M
    canopy = bpy.data.objects.new(
        "hood-canopy",
        frustum_mesh(
            "hood-canopy",
            (cx - w / 2, cx + w / 2, front_y, wall_y, slope_bottom),
            (cx - cw / 2, cx + cw / 2, wall_y - cd, wall_y, HOOD_SLOPE_TOP_Z),
        ),
    )
    bpy.context.collection.objects.link(canopy)
    canopy.data.materials.append(steel)
    chimney_h = WALL_HEIGHT_M - HOOD_SLOPE_TOP_Z
    chimney = box(
        "hood-chimney",
        (cx, wall_y - cd / 2, HOOD_SLOPE_TOP_Z + chimney_h / 2),
        (cw, cd, chimney_h),
        steel,
        0.003,
    )
    filter_panel = box(
        "hood-filter",
        (cx, wall_y - d / 2, HOOD_BOTTOM_Z - 0.001),
        (w - 0.04, d - 0.04, 0.002),
        O.principled("hood-filter", (0.12, 0.12, 0.125), 0.5, Metallic=1.0),
    )
    glow = bpy.data.materials.new("hood-lamp")
    glow.use_nodes = True
    tree = glow.node_tree
    tree.nodes.clear()
    emission = tree.nodes.new("ShaderNodeEmission")
    emission.inputs["Color"].default_value = (*HOOD_LAMP_LINEAR, 1)
    emission.inputs["Strength"].default_value = 30.0
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    tree.links.new(emission.outputs[0], out.inputs["Surface"])
    parts = [skirt, canopy, chimney, filter_panel]
    for side in (-1, 1):
        at = Vector((cx + side * 0.17, wall_y - d / 2 + 0.02, HOOD_BOTTOM_Z - 0.003))
        parts.append(cylinder("hood-lamp", at, 0.022, 0.003, glow))
        lamp = bpy.data.lights.new("hood-lamp", "SPOT")
        lamp.energy = HOOD_LAMP_W
        lamp.spot_size = math.radians(95)
        lamp.spot_blend = 0.8
        lamp.shadow_soft_size = 0.02
        lamp.color = HOOD_LAMP_LINEAR
        obj = bpy.data.objects.new("hood-lamp", lamp)
        obj.location = at - Vector((0, 0, 0.005))
        bpy.context.collection.objects.link(obj)  # aims straight down, as a spot does
    joined = join("hood", parts)
    joined.name = "hood"


PENDANT_AT = Vector((0.04, -0.12, 1.15))  # journey.light_shafts()'s spot, at the shade's mouth
PENDANT_SHADE_M = (0.15, 0.035, 0.2)  # mouth radius, crown radius, height


def pendant() -> None:
    """The pendant the pool of light hangs from: a dark metal dome, warm inside, on a cord.
    Its mouth sits just above the spot light, so the shade never shadows the pool."""
    mouth, crown, height = PENDANT_SHADE_M
    bottom = PENDANT_AT + Vector((0, 0, 0.01))
    bpy.ops.mesh.primitive_cone_add(
        vertices=64, radius1=mouth, radius2=crown, depth=height,
        location=bottom + Vector((0, 0, height / 2)), end_fill_type="NOTHING",
    )  # fmt: skip
    shade = bpy.context.active_object
    shade.name = "pendant-shade"
    shell = shade.modifiers.new("shell", "SOLIDIFY")
    shell.thickness = 0.003
    bpy.ops.object.shade_smooth()
    shade.data.materials.append(
        O.principled("pendant-outside", (0.02, 0.022, 0.025), 0.35, Metallic=1.0)
    )
    inner_glow = bpy.data.materials.new("pendant-inside")
    inner_glow.use_nodes = True
    tree = inner_glow.node_tree
    tree.nodes.clear()
    emission = tree.nodes.new("ShaderNodeEmission")
    emission.inputs["Color"].default_value = (1.0, 0.75, 0.5, 1)
    emission.inputs["Strength"].default_value = 4.0
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    tree.links.new(emission.outputs[0], out.inputs["Surface"])
    bulb = cylinder("pendant-bulb", bottom + Vector((0, 0, 0.04)), 0.03, 0.05, inner_glow)
    cord = cylinder(
        "pendant-cord", bottom + Vector((0, 0, height + 0.6)), 0.003, 1.2,
        O.principled("cord", (0.01, 0.01, 0.01), 0.5),
    )  # fmt: skip
    # The spot light sits inside the mouth: nothing of the fitting may shadow it.
    join("pendant", [shade, bulb, cord]).visible_shadow = False


def build() -> None:
    """Call after scene.kitchen() and before journey.kitchen_parts()."""
    lengthen_room()
    cabinet_doors()
    sink()
    tap()
    hob()
    hood()
    pendant()
    bpy.context.view_layer.update()
