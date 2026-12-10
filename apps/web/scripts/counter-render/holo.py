"""The console's hologram look for journey.py: a see-through emission shader with a bright rim
and scan bands, and a reveal that sweeps an object from hologram into its real materials.

A reveal is driven by one Value node per object (named REVEAL_NODE in each of the object's
materials): world-space points below it on the sweep axis are real, points above it are
hologram, and a thin bright band marks the edge. journey.py moves the value frame by frame.
"""

import math

import bpy

REVEAL_NODE = "reveal"
# Ice cyan, linear RGB (the console's signal colour), and its amber for "taken away".
SIGNAL_LINEAR = (0.30, 0.78, 1.0)
WARN_LINEAR = (1.0, 0.30, 0.02)
# Scan bands across the hologram, in metres apart.
SCAN_BAND_M = 0.012
EDGE_BAND_M = 0.004
EDGE_STRENGTH = 18.0
# Off the scale either way: fully hologram, fully real.
HIDDEN_REVEAL = -100.0
SHOWN_REVEAL = 100.0


def _math(nodes, links, operation, a, b=None, clamp=False):
    node = nodes.new("ShaderNodeMath")
    node.operation = operation
    node.use_clamp = clamp
    for index, value in enumerate((a, b)):
        if value is None:
            continue
        if isinstance(value, bpy.types.NodeSocket):
            links.new(value, node.inputs[index])
        else:
            node.inputs[index].default_value = value
    return node.outputs[0]


def hologram_shader(
    tree: bpy.types.NodeTree, color, strength: float, base_alpha: float = 0.05
) -> bpy.types.NodeSocket:
    """Adds the hologram to a material's node tree; returns its shader output. `base_alpha`
    is how solid surfaces facing the camera are; the rim is always near solid."""
    nodes, links = tree.nodes, tree.links
    geometry = nodes.new("ShaderNodeNewGeometry")
    position = nodes.new("ShaderNodeSeparateXYZ")
    links.new(geometry.outputs["Position"], position.inputs["Vector"])
    weight = nodes.new("ShaderNodeLayerWeight")
    weight.inputs["Blend"].default_value = 0.35
    # Brighter and more solid toward the silhouette, like light through a projection.
    rim = _math(nodes, links, "POWER", weight.outputs["Facing"], 2.2)
    wave = _math(
        nodes,
        links,
        "SINE",
        _math(nodes, links, "MULTIPLY", position.outputs["Z"], 2 * math.pi / SCAN_BAND_M),
    )
    band = _math(nodes, links, "GREATER_THAN", wave, 0.8)
    alpha = _math(
        nodes,
        links,
        "ADD",
        _math(nodes, links, "ADD", _math(nodes, links, "MULTIPLY", rim, 0.85), base_alpha),
        _math(nodes, links, "MULTIPLY", band, 0.22),
        clamp=True,
    )
    glow = _math(
        nodes,
        links,
        "ADD",
        _math(nodes, links, "ADD", _math(nodes, links, "MULTIPLY", rim, 1.6), 0.2),
        _math(nodes, links, "MULTIPLY", band, 0.7),
    )
    emission = nodes.new("ShaderNodeEmission")
    emission.inputs["Color"].default_value = (*color, 1)
    links.new(_math(nodes, links, "MULTIPLY", glow, strength), emission.inputs["Strength"])
    clear = nodes.new("ShaderNodeBsdfTransparent")
    mix = nodes.new("ShaderNodeMixShader")
    links.new(alpha, mix.inputs[0])
    links.new(clear.outputs[0], mix.inputs[1])
    links.new(emission.outputs[0], mix.inputs[2])
    return mix.outputs[0]


def _active_output(tree: bpy.types.NodeTree) -> bpy.types.Node:
    outputs = [n for n in tree.nodes if n.type == "OUTPUT_MATERIAL"]
    active = [n for n in outputs if n.is_active_output]
    if not (active or outputs):
        raise ValueError(f"material tree {tree.name} has no output")
    return (active or outputs)[0]


def make_revealable(
    material: bpy.types.Material,
    axis: str,
    hologram_alpha: float = 0.05,
    hologram_strength: float = 1.2,
    color: tuple[float, float, float] = SIGNAL_LINEAR,
) -> bpy.types.Material:
    """A copy of `material` that is hologram above its reveal value on `axis` (world X or
    Z) and itself below it, with a bright band at the edge. `hologram_alpha` and
    `hologram_strength` set how solid and how bright the hologram part is."""
    copy = material.copy()
    tree = copy.node_tree
    nodes, links = tree.nodes, tree.links
    out = _active_output(tree)
    if not out.inputs["Surface"].links:
        raise ValueError(f"material {material.name} has no surface shader")
    real = out.inputs["Surface"].links[0].from_socket
    reveal = nodes.new("ShaderNodeValue")
    reveal.name = REVEAL_NODE
    reveal.outputs[0].default_value = HIDDEN_REVEAL
    geometry = nodes.new("ShaderNodeNewGeometry")
    position = nodes.new("ShaderNodeSeparateXYZ")
    links.new(geometry.outputs["Position"], position.inputs["Vector"])
    ahead = _math(nodes, links, "SUBTRACT", reveal.outputs[0], position.outputs[axis])
    shown = _math(nodes, links, "GREATER_THAN", ahead, 0.0)
    edge = nodes.new("ShaderNodeMapRange")
    edge.clamp = True
    links.new(_math(nodes, links, "ABSOLUTE", ahead), edge.inputs["Value"])
    edge.inputs["From Min"].default_value = 0.0
    edge.inputs["From Max"].default_value = EDGE_BAND_M
    edge.inputs["To Min"].default_value = 1.0
    edge.inputs["To Max"].default_value = 0.0
    mix = nodes.new("ShaderNodeMixShader")
    links.new(shown, mix.inputs[0])
    links.new(hologram_shader(tree, color, hologram_strength, hologram_alpha), mix.inputs[1])
    links.new(real, mix.inputs[2])
    flash = nodes.new("ShaderNodeEmission")
    flash.inputs["Color"].default_value = (*color, 1)
    links.new(
        _math(nodes, links, "MULTIPLY", edge.outputs[0], EDGE_STRENGTH), flash.inputs["Strength"]
    )
    total = nodes.new("ShaderNodeAddShader")
    links.new(mix.outputs[0], total.inputs[0])
    links.new(flash.outputs[0], total.inputs[1])
    links.new(total.outputs[0], out.inputs["Surface"])
    return copy


def make_object_revealable(
    objs: list[bpy.types.Object],
    axis: str,
    hologram_alpha: float = 0.05,
    hologram_strength: float = 1.2,
    color: tuple[float, float, float] = SIGNAL_LINEAR,
) -> list[bpy.types.Node]:
    """Gives these objects their own revealable copies of their materials; returns the reveal
    Value nodes, which move together."""
    copies: dict[str, bpy.types.Material] = {}
    for obj in objs:
        for slot in obj.material_slots:
            if slot.material is None:
                continue
            if slot.material.name not in copies:
                copies[slot.material.name] = make_revealable(
                    slot.material, axis, hologram_alpha, hologram_strength, color
                )
            slot.material = copies[slot.material.name]
    return [m.node_tree.nodes[REVEAL_NODE] for m in copies.values()]


def set_reveal(values: list[bpy.types.Node], at: float) -> None:
    for node in values:
        node.outputs[0].default_value = at


def use_bloom(strength: float = 0.7, threshold: float = 1.0, size: float = 0.6) -> None:
    """Compositor bloom, so hologram rims and the reveal edge glow."""
    scene = bpy.context.scene
    scene.use_nodes = True
    tree = scene.node_tree
    tree.nodes.clear()
    layers = tree.nodes.new("CompositorNodeRLayers")
    glare = tree.nodes.new("CompositorNodeGlare")
    glare.glare_type = "BLOOM"
    glare.inputs["Threshold"].default_value = threshold
    glare.inputs["Strength"].default_value = strength
    glare.inputs["Size"].default_value = size
    composite = tree.nodes.new("CompositorNodeComposite")
    tree.links.new(layers.outputs["Image"], glare.inputs["Image"])
    tree.links.new(glare.outputs["Image"], composite.inputs["Image"])
