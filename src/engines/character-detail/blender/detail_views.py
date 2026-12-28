"""
Detail views for the character detail engine's visual validation (Stage III Part V,
docs/character-detail/VISUAL_VALIDATION.md; global stage 4).

    blender -b --factory-startup <dressed.blend> --python detail_views.py -- x <plan.json> <out_dir>

Opens a dressed character read-only (nothing is saved) and renders close views of the head in Cycles, one PNG per
shot of plan.json, plus <out_dir>/views.json (what each shot set up and how long it took). Nothing here decides
whether a picture is good: the pictures are for a person to look at, and the record of what was looked at is in the
docs.

plan.json:
  { "samples": int, "width": int, "height": int,
    "shots": [{
      "id": str,
      "state": {"jaw": deg, "eyeYaw": deg (+ = character's left), "eyePitch": deg (+ = up),
                "headYaw": deg (+ = character's left)},   (optional; headYaw turns the head on the neck about the head
                bone's long axis, as `hair-sequence --scenario head-turn` does: strands and shells follow the head bone)
      "target": "head" | "eyes" | "mouth" | "eye.L" | "eye.R" | [x, y, z],
      "azimuth": deg (0 = in front), "elevation": deg, "distance": m, "lens": mm,
      "light": "key" | "rim" | "top" | "flat",
      "visor": "as-is" | "opaque" | "clear" | "thin" | "open" | "none",
               (clear: clear glass, transmission 1, metallic 0, as look preset glass-clear; thin: a thin sheet
                without refraction, Fresnel-weighted mix of a white transparent and a glossy BSDF, so shadow rays
                pass through it (a diagnostic for VISUAL_VALIDATION F14, not a look preset); open: visor hidden;
                none: helmet and visor hidden)
      "visorShadow": bool,   (optional, default true; false: the visor casts no shadow, so direct light reaches the
                              face through it; a diagnostic for VISUAL_VALIDATION F14, not a look)
      "hide": [object name prefixes],                       (optional)
      "hood": {"auto": true, "margin": m, "thickness": m, "faceOpening": deg} (world-aligned around the head), or
              {"radius": [rx, ry, rz], "centre": [x, y, z], "faceDir", "downDir" (head frame), ...} (optional),
      "strands": [{"file": path, "colour": [r, g, b] (linear), "radius": m, "taper": tip/root, "gain": g | [r, g, b]}],
                 (optional; points in the head frame; radius: root radius when the file gives no widths; gain: colour
                  factor before the exponent, default 1)
      "shells": [{"file": path, "colour": [r, g, b], "kind": "plain" | "underlayer" | "cards" | "envelope", "gain": g | [r, g, b],
                  "specularTint": bool}]
                 (optional; a triangle mesh in the head frame; gain: colour factor of underlayer, cards and envelope,
                  default MESH_HAIR_GAIN; specularTint (cards, envelope; default false): the specular takes the hue of
                  the colour (Principled 'Specular Tint' = colour ÷ its largest channel) instead of white; the hair
                  commands write the gains and the tint of hair/render-calibration.ts)
    }] }

strands file, either {"frame": "head", "strands": [[x, y, z, x, y, z, ...], ...]} (metres, head bone frame), or
  {"frame": "head", "format": "f32", "count": N, "points": P, "data": file} with `data` (relative to the JSON file)
  holding little-endian float32: N × P × 3 positions, then N root widths (m), then N tints (colour factors).
  Strands are drawn as Cycles hair curves (Principled Hair BSDF, Chiang model, (colour × tint) ^ HAIR_COLOUR_EXPONENT,
  per-strand random roughness), radius tapering from the root to `taper` × root over the last 40 % of the length.
shells file: {"frame": "head", "positions": [x, y, z, ...], "triangles": [i, j, k, ...]} plus, optionally, "alpha"
  (per vertex: the underlayer's opacity), "uvs" (per vertex, u across, v along a card), "opacity" and "tint" (per
  triangle). kind underlayer: matte, opacity from "alpha"; cards: alpha from a procedural strand mask on the card UVs
  × "opacity" (no texture asset is used); envelope: opacity from "alpha" (its edge); plain: opaque. Every kind
  is shaded smooth (cards since 1.7.0).

Bones are posed with the axis/sign search of head_export.py (the rig's local axes are not assumed). Exit 1 on
failure (prefix FAE_DV_ERROR).
"""
import json
import math
import os
import sys
import time
import traceback

import bpy
from mathutils import Euler, Matrix, Vector

DETAIL_VIEWS_VERSION = '1.8.0'


def log(*a):
    print('FAE_DV', *a, flush=True)


def reset(rig):
    for pb in rig.pose.bones:
        pb.rotation_mode = 'XYZ'
        pb.rotation_euler = (0, 0, 0)
        pb.location = (0, 0, 0)
        pb.scale = (1, 1, 1)


def axis_for(rig, bones, want, deg=10):
    """As head_export.axis_for 1.1.0: the local axis and sign whose rotation moves the bones' tails most along `want`."""
    w = Vector(want).normalized()
    reset(rig)
    bpy.context.view_layer.update()
    ref = [(rig.matrix_world @ rig.pose.bones[b].tail).copy() for b in bones]
    best = None
    for ax in 'XZ':
        for sgn in (1, -1):
            reset(rig)
            for b in bones:
                pb = rig.pose.bones[b]
                e = Euler((0, 0, 0))
                e['XYZ'.index(ax)] = math.radians(deg * sgn)
                pb.rotation_euler = e
            bpy.context.view_layer.update()
            score = 0.0
            for b, t in zip(bones, ref):
                dv = (rig.matrix_world @ rig.pose.bones[b].tail) - t
                score += dv.dot(w) / dv.length if dv.length > 1e-7 else -1.0
            score /= len(bones)
            if best is None or score > best[2]:
                best = (ax, sgn, score)
    reset(rig)
    bpy.context.view_layer.update()
    return best[0], best[1]


def pose_state(rig, st, axes):
    reset(rig)
    if st.get('jaw') and axes.get('jaw'):
        ax, sgn = axes['jaw']
        e = Euler((0, 0, 0))
        e['XYZ'.index(ax)] = math.radians(st['jaw'] * sgn)
        rig.pose.bones['jaw'].rotation_euler = e
    for b in ('eye.L', 'eye.R'):
        if b not in rig.pose.bones:
            continue
        e = Euler((0, 0, 0))
        if st.get('eyeYaw') and axes.get('eyeYaw'):
            ax, sgn = axes['eyeYaw']
            e['XYZ'.index(ax)] += math.radians(st['eyeYaw'] * sgn)
        if st.get('eyePitch') and axes.get('eyePitch'):
            ax, sgn = axes['eyePitch']
            e['XYZ'.index(ax)] += math.radians(st['eyePitch'] * sgn)
        # a combined gaze as head_export.py 1.4.0 poses it: the pitch turns first, then the yaw
        if axes.get('eyeYaw') and axes.get('eyePitch') and axes['eyeYaw'][0] != axes['eyePitch'][0]:
            rig.pose.bones[b].rotation_mode = axes['eyePitch'][0] + 'Y' + axes['eyeYaw'][0]
        rig.pose.bones[b].rotation_euler = tuple(e)
    if st.get('headYaw'):
        # the bone's y runs up the head: a turn about it is the hair frame's turn about its z (scalp.ts headFrameFromBone)
        rig.pose.bones['head'].rotation_euler = Euler((0, math.radians(st['headYaw']), 0))
    bpy.context.view_layer.update()


def bone_matrix(rig, name):
    return rig.matrix_world @ rig.pose.bones[name].matrix


def mean_point(obj):
    dg = bpy.context.evaluated_depsgraph_get()
    e = obj.evaluated_get(dg)
    m = e.to_mesh()
    s = Vector((0, 0, 0))
    for v in m.vertices:
        s += obj.matrix_world @ v.co
    n = len(m.vertices)
    e.to_mesh_clear()
    return s / max(n, 1)


def front_point(obj):
    """The most forward (smallest y) vertex of an object, evaluated: the front of the teeth for the mouth target."""
    dg = bpy.context.evaluated_depsgraph_get()
    e = obj.evaluated_get(dg)
    m = e.to_mesh()
    best = None
    for v in m.vertices:
        p = obj.matrix_world @ v.co
        if best is None or p.y < best.y:
            best = p.copy()
    e.to_mesh_clear()
    return best


def target_of(rig, spec):
    if isinstance(spec, list):
        return Vector(spec)
    if spec in ('eye.L', 'eye.R'):
        return rig.matrix_world @ rig.pose.bones[spec].head
    if spec == 'eyes':
        return (rig.matrix_world @ rig.pose.bones['eye.L'].head + rig.matrix_world @ rig.pose.bones['eye.R'].head) / 2
    if spec == 'mouth':
        teeth = bpy.data.objects.get('Gen_teeth')
        p = front_point(teeth)
        return Vector((0, p.y, p.z))
    # the face: 3 cm below the eyes' midpoint
    e = (rig.matrix_world @ rig.pose.bones['eye.L'].head + rig.matrix_world @ rig.pose.bones['eye.R'].head) / 2
    return e + Vector((0, 0, -0.03))


def material(name, colour, rough=0.5, alpha=1.0, transmission=0.0, ior=1.5):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (*colour, 1)
    b.inputs['Roughness'].default_value = rough
    if alpha < 1:
        b.inputs['Alpha'].default_value = alpha
    if transmission > 0:
        b.inputs['Transmission Weight'].default_value = transmission
        b.inputs['IOR'].default_value = ior
    return m


def thin_glass(name, ior=1.5, rough=0.02):
    """A thin sheet: no refraction, reflection by Fresnel, the rest passes straight through (shadow rays too)."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    mix = nt.nodes.new('ShaderNodeMixShader')
    fres = nt.nodes.new('ShaderNodeFresnel')
    fres.inputs['IOR'].default_value = ior
    tr = nt.nodes.new('ShaderNodeBsdfTransparent')
    tr.inputs['Color'].default_value = (1, 1, 1, 1)
    gl = nt.nodes.new('ShaderNodeBsdfGlossy')
    gl.inputs['Color'].default_value = (1, 1, 1, 1)
    gl.inputs['Roughness'].default_value = rough
    # reflect on front faces only: on back faces the Fresnel node uses 1/IOR and reaches total internal reflection,
    # which turns the curved sides of a solidified sheet into mirrors (seen as a black band in the first try)
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    front = nt.nodes.new('ShaderNodeMath')
    front.operation = 'SUBTRACT'
    front.inputs[0].default_value = 1.0
    nt.links.new(geo.outputs['Backfacing'], front.inputs[1])
    fac = nt.nodes.new('ShaderNodeMath')
    fac.operation = 'MULTIPLY'
    nt.links.new(fres.outputs['Fac'], fac.inputs[0])
    nt.links.new(front.outputs['Value'], fac.inputs[1])
    nt.links.new(fac.outputs['Value'], mix.inputs['Fac'])
    nt.links.new(tr.outputs['BSDF'], mix.inputs[1])
    nt.links.new(gl.outputs['BSDF'], mix.inputs[2])
    nt.links.new(mix.outputs['Shader'], out.inputs['Surface'])
    return m


def _nodes(m):
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    return nt, nt.nodes.new('ShaderNodeOutputMaterial')


def _math(nt, op, a, b):
    n = nt.nodes.new('ShaderNodeMath')
    n.operation = op
    for k, v in enumerate((a, b)):
        if isinstance(v, (int, float)):
            n.inputs[k].default_value = v
        else:
            nt.links.new(v, n.inputs[k])
    return n.outputs['Value']


def _attribute(nt, name, kind='GEOMETRY'):
    a = nt.nodes.new('ShaderNodeAttribute')
    a.attribute_type = kind
    a.attribute_name = name
    return a.outputs['Fac']


def _tinted(nt, colour, tint):
    """colour (linear RGB) × a scalar socket."""
    rgb = nt.nodes.new('ShaderNodeRGB')
    rgb.outputs[0].default_value = (*colour, 1)
    mix = nt.nodes.new('ShaderNodeVectorMath')
    mix.operation = 'SCALE'
    nt.links.new(rgb.outputs[0], mix.inputs[0])
    nt.links.new(tint, mix.inputs['Scale'])
    return mix.outputs['Vector']


# Principled Hair's direct colouring maps a colour to an absorption that makes a whole head of hair that colour after
# multiple scattering: the spec colour used as is (an albedo, as the cards and shells use it) rendered linear
# (0.08, 0.05, 0.03) as light blond. Raising it to this power before the BSDF matched a Principled BSDF of the spec
# colour on the same strands (mean of two hair patches, e2e-01 short L0, key light: exponent 2 → 0.165 / 0.366,
# 3 → 0.116 / 0.283, Principled BSDF 0.139 / 0.323 linear red). Calibrated for that dark brown only.
HAIR_COLOUR_EXPONENT = 2.5


def hair_material(name, colour):
    """Principled Hair BSDF (Chiang), direct colouring: (colour × the strand's tint) ^ HAIR_COLOUR_EXPONENT; random
    roughness per strand."""
    m = bpy.data.materials.new(name)
    nt, out = _nodes(m)
    h = nt.nodes.new('ShaderNodeBsdfHairPrincipled')
    h.model = 'CHIANG'
    h.parametrization = 'COLOR'
    sep = nt.nodes.new('ShaderNodeSeparateColor')
    nt.links.new(_tinted(nt, colour, _attribute(nt, 'tint')), sep.inputs['Color'])
    comb = nt.nodes.new('ShaderNodeCombineColor')
    for k in ('Red', 'Green', 'Blue'):
        nt.links.new(_math(nt, 'POWER', sep.outputs[k], HAIR_COLOUR_EXPONENT), comb.inputs[k])
    nt.links.new(comb.outputs['Color'], h.inputs['Color'])
    h.inputs['Roughness'].default_value = 0.3
    h.inputs['Radial Roughness'].default_value = 0.3
    h.inputs['Coat'].default_value = 0.0
    h.inputs['IOR'].default_value = 1.55
    h.inputs['Offset'].default_value = math.radians(2.0)
    h.inputs['Random Roughness'].default_value = 0.2
    info = nt.nodes.new('ShaderNodeHairInfo')
    nt.links.new(info.outputs['Random'], h.inputs['Random'])
    nt.links.new(h.outputs['BSDF'], out.inputs['Surface'])
    return m


def strands_object(name, path, M, colour, radius, taper=0.25):
    """Hair curves (one curve per strand) in the world, from a strands file in the head frame."""
    import numpy as np
    with open(path) as f:
        data = json.load(f)
    if data.get('format') == 'f32':
        n, P = int(data['count']), int(data['points'])
        raw = np.fromfile(os.path.join(os.path.dirname(path), data['data']), dtype='<f4')
        if raw.size != n * P * 3 + 2 * n:
            raise ValueError(f'{path}: {raw.size} floats, expected {n * P * 3 + 2 * n}')
        pts = raw[:n * P * 3].reshape(-1, 3).astype(np.float64)
        widths = raw[n * P * 3:n * P * 3 + n].astype(np.float64)
        tints = raw[n * P * 3 + n:].astype(np.float64)
        sizes = [P] * n
    else:
        lines = [s for s in data['strands'] if len(s) >= 6]
        n = len(lines)
        sizes = [len(s) // 3 for s in lines]
        pts = np.array([v for s in lines for v in s], dtype=np.float64).reshape(-1, 3)
        widths = np.full(n, 2 * radius)
        tints = np.ones(n)
    Mn = np.array(M)
    world = pts @ Mn[:3, :3].T + Mn[:3, 3]
    cu = bpy.data.hair_curves.new(name)
    cu.add_curves(sizes)
    cu.position_data.foreach_set('vector', world.astype(np.float32).ravel())
    # radius: root radius over the first 60 % of the length, then down to taper × root at the tip
    u = np.concatenate([np.linspace(0, 1, k) for k in sizes])
    root = np.repeat(widths / 2, sizes)
    ramp = np.clip((u - 0.6) / 0.4, 0, 1)
    rad = root * (1 - (1 - taper) * ramp * ramp * (3 - 2 * ramp))
    r = cu.attributes.get('radius') or cu.attributes.new('radius', 'FLOAT', 'POINT')
    r.data.foreach_set('value', rad.astype(np.float32))
    t = cu.attributes.new('tint', 'FLOAT', 'CURVE')
    t.data.foreach_set('value', tints.astype(np.float32))
    ob = bpy.data.objects.new(name, cu)
    bpy.context.scene.collection.objects.link(ob)
    ob.data.materials.append(hair_material(name + '_mat', colour))
    return ob, n


def gained(colour, gain):
    """colour × gain (a number or one factor per channel)."""
    g = gain if isinstance(gain, (list, tuple)) else (gain, gain, gain)
    return tuple(c * k for c, k in zip(colour, g))


def underlayer_material(name, colour, gain=None):
    """The hair-coloured scalp under the strands: matte, opacity from the vertex attribute `alpha`."""
    m = bpy.data.materials.new(name)
    nt, out = _nodes(m)
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    b.inputs['Base Color'].default_value = (*gained(colour, MESH_HAIR_GAIN if gain is None else gain), 1)
    b.inputs['Roughness'].default_value = 0.8
    nt.links.new(_attribute(nt, 'alpha'), b.inputs['Alpha'])
    nt.links.new(b.outputs['BSDF'], out.inputs['Surface'])
    return m


def hue(colour):
    """The colour scaled so its largest channel is 1 (a specular tint of that hue)."""
    m = max(colour) or 1.0
    return tuple(c / m for c in colour)


def _strand_taper(nt, v):
    """The width factor of the strands at arc fraction v (strands_object: 1 over the first 60 %, then down to
    STRAND_TAPER at the tip, smoothstep)."""
    ramp = nt.nodes.new('ShaderNodeMapRange')
    ramp.interpolation_type = 'SMOOTHSTEP'
    ramp.inputs['From Min'].default_value = 0.6
    ramp.inputs['From Max'].default_value = 1.0
    nt.links.new(v, ramp.inputs['Value'])
    return _math(nt, 'SUBTRACT', 1.0, _math(nt, 'MULTIPLY', ramp.outputs['Result'], 1.0 - STRAND_TAPER))


# Strands taper to this × the root radius at the tip (strands_object's default taper).
STRAND_TAPER = 0.25
# Stripes (strand bundles) across a card and their wander along it (periods of the stripe pattern).
CARD_STRIPES = 60.0
CARD_WANDER = 1.5
# The card's coverage across it follows the clump: 1 − |2u − 1|³ (mean 0.75), normalised so the mean stays `opacity`.
CARD_EDGE_MEAN = 0.75
# Base colour factor of a stripe: CARD_SHADE[0] + CARD_SHADE[1] × a noise (≈ 0.3…0.7) of the stripe's index, mean ≈ 1
# (1.5.0: 0.85 + 0.3 × the mask noise, ±6 %: the cards read flatter than the strands)
CARD_SHADE = (0.4, 1.2)


def card_material(name, colour, gain=None, spec_tint=False):
    """Cards (1.6.0): alpha is a stripe pattern on the card UVs (u across, v along) whose share of covered area is the
    card's `opacity` (projected strand area of the clump ÷ card area): a sawtooth across the card (uniform in 0..1,
    wandering along it with a noise) is compared with the duty `opacity` × the clump's profile across the card
    (1 − |2u − 1|³ ÷ its mean) × the strands' taper along it. 1.5.0 multiplied the opacity by a thresholded noise
    (mean ≈ 0.5), the edge fade (0.75) and a tip fade: the cards covered about a third of what their strands cover, and
    the skin showed through them (bob, braid, buzz and short L2 lighter than L0 even with a black mesh, round C).
    The base colour varies per stripe (darker and lighter strands, as L0's) by a second noise; with spec_tint the
    specular takes the hair's hue (hue())."""
    m = bpy.data.materials.new(name)
    nt, out = _nodes(m)
    uv = nt.nodes.new('ShaderNodeUVMap')
    uv.uv_map = 'UVMap'
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(uv.outputs['UV'], sep.inputs[0])
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (CARD_STRIPES, CARD_WANDER, 1.0)
    nt.links.new(uv.outputs['UV'], mp.inputs['Vector'])
    noise = nt.nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 1.0
    noise.inputs['Detail'].default_value = 2.0
    nt.links.new(mp.outputs['Vector'], noise.inputs['Vector'])
    # sawtooth across the card: fract(u × stripes + wander), uniform in 0..1
    saw = _math(nt, 'FRACT', _math(nt, 'ADD', _math(nt, 'MULTIPLY', sep.outputs['X'], CARD_STRIPES), _math(nt, 'MULTIPLY', noise.outputs['Fac'], 2.0)), 0.0)
    profile = _math(nt, 'DIVIDE', _math(nt, 'SUBTRACT', 1.0, _math(nt, 'POWER', _math(nt, 'ABSOLUTE', _math(nt, 'SUBTRACT', _math(nt, 'MULTIPLY', sep.outputs['X'], 2.0), 1.0), 0.0), 3.0)), CARD_EDGE_MEAN)
    duty = _math(nt, 'MINIMUM', _math(nt, 'MULTIPLY', _math(nt, 'MULTIPLY', _attribute(nt, 'opacity'), profile), _strand_taper(nt, sep.outputs['Y'])), 1.0)
    # covered where the sawtooth is below the duty (a soft step a 25th of a stripe wide)
    alpha = _math(nt, 'MINIMUM', _math(nt, 'MAXIMUM', _math(nt, 'ADD', _math(nt, 'MULTIPLY', _math(nt, 'SUBTRACT', duty, saw), 25.0), 0.5), 0.0), 1.0)
    # one shade per stripe: a noise of the stripe's index (floor of the sawtooth's argument) along the card
    stripe = _math(nt, 'FLOOR', _math(nt, 'ADD', _math(nt, 'MULTIPLY', sep.outputs['X'], CARD_STRIPES), _math(nt, 'MULTIPLY', noise.outputs['Fac'], 2.0)), 0.0)
    comb = nt.nodes.new('ShaderNodeCombineXYZ')
    nt.links.new(stripe, comb.inputs['X'])
    nt.links.new(_math(nt, 'MULTIPLY', sep.outputs['Y'], 2.0), comb.inputs['Y'])
    n2 = nt.nodes.new('ShaderNodeTexNoise')
    n2.inputs['Scale'].default_value = 0.5
    n2.inputs['Detail'].default_value = 1.0
    nt.links.new(comb.outputs['Vector'], n2.inputs['Vector'])
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    shade = _math(nt, 'ADD', CARD_SHADE[0], _math(nt, 'MULTIPLY', n2.outputs['Fac'], CARD_SHADE[1]))
    nt.links.new(_tinted(nt, gained(colour, MESH_HAIR_GAIN if gain is None else gain), _math(nt, 'MULTIPLY', _attribute(nt, 'tint'), shade)), b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.5
    b.inputs['Specular IOR Level'].default_value = 0.3
    if spec_tint:
        b.inputs['Specular Tint'].default_value = (*hue(colour), 1)
    nt.links.new(alpha, b.inputs['Alpha'])
    nt.links.new(b.outputs['BSDF'], out.inputs['Surface'])
    return m


# Cards, the envelope and the underlayer are meshes with a Principled BSDF of the spec colour × a gain: this one when
# the plan gives none (1.4.0 used it for every style and level; long hair at L2/L3 rendered 16-35 % lighter than L0).
# The hair commands write per-style, per-level gains from hair/render-calibration.ts (1.5.0).
MESH_HAIR_GAIN = 0.65


def envelope_material(name, colour, gain=None, spec_tint=False):
    """The L3 envelope: matte-ish hair colour, opacity from the vertex attribute `alpha` (fades over the edge cells);
    with spec_tint the specular takes the hair's hue (hue())."""
    m = bpy.data.materials.new(name)
    nt, out = _nodes(m)
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    b.inputs['Base Color'].default_value = (*gained(colour, MESH_HAIR_GAIN if gain is None else gain), 1)
    b.inputs['Roughness'].default_value = 0.55
    b.inputs['Specular IOR Level'].default_value = 0.3
    if spec_tint:
        b.inputs['Specular Tint'].default_value = (*hue(colour), 1)
    nt.links.new(_attribute(nt, 'alpha'), b.inputs['Alpha'])
    nt.links.new(b.outputs['BSDF'], out.inputs['Surface'])
    return m


def shell_object(name, path, M, colour, kind='plain', gain=None, spec_tint=False):
    with open(path) as f:
        data = json.load(f)
    P = data['positions']
    T = data['triangles']
    verts = [tuple(M @ Vector((P[3 * i], P[3 * i + 1], P[3 * i + 2]))) for i in range(len(P) // 3)]
    faces = [tuple(T[3 * i:3 * i + 3]) for i in range(len(T) // 3)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    if 'alpha' in data:
        a = me.attributes.new('alpha', 'FLOAT', 'POINT')
        a.data.foreach_set('value', data['alpha'])
    for key in ('opacity', 'tint'):
        a = me.attributes.new(key, 'FLOAT', 'FACE')
        a.data.foreach_set('value', data.get(key, [1.0] * len(faces)))
    if 'uvs' in data:
        uvl = me.uv_layers.new(name='UVMap')
        U = data['uvs']
        for poly in me.polygons:
            for li in poly.loop_indices:
                v = me.loops[li].vertex_index
                uvl.data[li].uv = (U[2 * v], U[2 * v + 1])
    # smooth shading (1.5.0): the envelope and the drawn container are smooth surfaces; flat facets showed the cell
    # grid of the envelope and a saw-tooth along its edge in the renders. Cards too (1.7.0): a card's segments are
    # bent, and flat each caught the key light on its own (small bright facets on dark cards, round G)
    for poly in me.polygons:
        poly.use_smooth = True
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if kind == 'underlayer':
        ob.data.materials.append(underlayer_material(name + '_mat', colour, gain))
    elif kind == 'cards':
        ob.data.materials.append(card_material(name + '_mat', colour, gain, spec_tint))
    elif kind == 'envelope':
        ob.data.materials.append(envelope_material(name + '_mat', colour, gain, spec_tint))
    else:
        ob.data.materials.append(material(name + '_mat', colour, rough=0.6))
    return ob


def head_box(rig):
    """World bounding box of the posed body vertices of the head: above the jaw bone's head, within 0.16 m of the eyes."""
    body = bpy.data.objects['GenBody']
    dg = bpy.context.evaluated_depsgraph_get()
    e = body.evaluated_get(dg)
    m = e.to_mesh()
    eyes = (rig.matrix_world @ rig.pose.bones['eye.L'].head + rig.matrix_world @ rig.pose.bones['eye.R'].head) / 2
    chin = (rig.matrix_world @ rig.pose.bones['jaw'].tail).z if 'jaw' in rig.pose.bones else eyes.z - 0.1
    pts = [body.matrix_world @ v.co for v in m.vertices]
    pts = [p for p in pts if p.z > chin and math.hypot(p.x - eyes.x, p.y - eyes.y) < 0.16]
    e.to_mesh_clear()
    lo = Vector(map(min, *pts))
    hi = Vector(map(max, *pts))
    return lo, hi


def hood_object(name, spec, M):
    """An ellipsoid shell around the head, open over the face (a proxy: no hood asset exists in the catalogue)."""
    rx, ry, rz = spec['radius']
    cx, cy, cz = spec.get('centre', (0, 0, 0))
    opening = math.radians(spec.get('faceOpening', 70))
    verts, faces = [], []
    nu, nv = 96, 48
    for j in range(nv + 1):
        el = -math.pi / 2 + math.pi * j / nv
        for i in range(nu):
            az = 2 * math.pi * i / nu
            verts.append((cx + rx * math.cos(el) * math.sin(az), cy + ry * math.cos(el) * math.cos(az), cz + rz * math.sin(el)))
    # the opening is cut around the face direction (default: world -Y, the way the character faces, in the head frame)
    # and under the chin (default: world down); both can be given in the head frame
    R = M.to_3x3().inverted()
    face_dir = Vector(spec['faceDir']).normalized() if 'faceDir' in spec else (R @ Vector((0, -1, 0))).normalized()
    down_dir = Vector(spec['downDir']).normalized() if 'downDir' in spec else (R @ Vector((0, 0, -1))).normalized()
    for j in range(nv):
        for i in range(nu):
            a, b = j * nu + i, j * nu + (i + 1) % nu
            c, d = (j + 1) * nu + (i + 1) % nu, (j + 1) * nu + i
            mid = (Vector(verts[a]) + Vector(verts[c])) / 2 - Vector((cx, cy, cz))
            if mid.length > 0 and mid.normalized().dot(face_dir) > math.cos(opening / 2):
                continue
            if mid.length > 0 and mid.normalized().dot(down_dir) > 0.75:
                continue
            faces.append((a, b, c, d))
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(M @ Vector(v)) for v in verts], [], faces)
    me.update()
    for p in me.polygons:
        p.use_smooth = True
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new('solid', 'SOLIDIFY')
    mod.thickness = spec.get('thickness', 0.01)
    ob.data.materials.append(material(name + '_mat', spec.get('colour', (0.12, 0.13, 0.15)), rough=0.9))
    return ob


def set_lights(scene, kind, centre):
    for o in [o for o in scene.objects if o.type == 'LIGHT']:
        bpy.data.objects.remove(o, do_unlink=True)
    world = scene.world or bpy.data.worlds.new('W')
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get('Background')
    rigs = {
        # (azimuth, elevation, power W, size m) around the head; azimuth 0 = in front
        'key': ([(-35, 25, 60, 0.4), (40, 10, 20, 0.6), (170, 30, 35, 0.3)], 0.25),
        'rim': ([(150, 20, 80, 0.3), (-150, 20, 80, 0.3), (0, 0, 6, 0.8)], 0.15),
        'top': ([(0, 75, 90, 0.3)], 0.08),
        'flat': ([(0, 10, 30, 1.2), (90, 10, 15, 1.2), (-90, 10, 15, 1.2)], 0.5),
    }
    lamps, ambient = rigs[kind]
    bg.inputs['Color'].default_value = (0.18, 0.18, 0.19, 1)
    bg.inputs['Strength'].default_value = ambient
    for k, (az, el, power, size) in enumerate(lamps):
        ld = bpy.data.lights.new(f'L{k}', 'AREA')
        ld.energy = power
        ld.size = size
        lo = bpy.data.objects.new(f'L{k}', ld)
        scene.collection.objects.link(lo)
        a, e = math.radians(az), math.radians(el)
        d = 1.2
        lo.location = centre + Vector((d * math.cos(e) * math.sin(a), -d * math.cos(e) * math.cos(a), d * math.sin(e)))
        lo.rotation_euler = (centre - lo.location).to_track_quat('-Z', 'Y').to_euler()


def place_camera(cam, target, az, el, dist, lens):
    a, e = math.radians(az), math.radians(el)
    cam.location = target + Vector((dist * math.cos(e) * math.sin(a), -dist * math.cos(e) * math.cos(a), dist * math.sin(e)))
    cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = lens
    cam.data.clip_start = 0.01


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    with open(argv[1]) as f:
        plan = json.load(f)
    out_dir = argv[2]
    os.makedirs(out_dir, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = int(plan.get('samples', 48))
    scene.cycles.use_denoising = True
    # hair curves as round tubes; enough transparent bounces for stacked cards and the underlayer fade
    if hasattr(scene, 'cycles_curves'):
        scene.cycles_curves.shape = 'THICK'
        scene.cycles_curves.subdivisions = 2
    scene.cycles.transparent_max_bounces = 64
    scene.render.resolution_x = int(plan.get('width', 640))
    scene.render.resolution_y = int(plan.get('height', 640))
    scene.render.film_transparent = False
    scene.view_settings.view_transform = 'AgX' if 'AgX' in [i.identifier for i in scene.view_settings.bl_rna.properties['view_transform'].enum_items] else 'Filmic'

    rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    eyes = [b for b in ('eye.L', 'eye.R') if b in rig.pose.bones]
    axes = {
        'jaw': axis_for(rig, ['jaw'], (0, 0.5, -1)) if 'jaw' in rig.pose.bones else None,
        'eyeYaw': axis_for(rig, eyes, (1, 0, 0)) if eyes else None,
        'eyePitch': axis_for(rig, eyes, (0, 0, 1)) if eyes else None,
    }
    cam_data = bpy.data.cameras.new('DV_cam')
    cam = bpy.data.objects.new('DV_cam', cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    helmet = bpy.data.objects.get('Eq_helmet_shell')
    visor = bpy.data.objects.get('Eq_helmet_visor')
    visor_mats = list(visor.data.materials) if visor else []
    opaque = material('DV_visor_opaque', (0.05, 0.055, 0.06), rough=0.25)
    # as look preset glass-clear (src/core/look/materials.ts): white, roughness 0.02, transmission 1, IOR 1.5
    clear = material('DV_visor_clear', (1.0, 1.0, 1.0), rough=0.02, transmission=1.0, ior=1.5)
    thin = thin_glass('DV_visor_thin')
    records = []
    for shot in plan['shots']:
        t0 = time.time()
        pose_state(rig, shot.get('state', {}), axes)
        hidden = []
        mode = shot.get('visor', 'as-is')
        if visor:
            visor.hide_render = mode in ('open', 'none')
            visor.visible_shadow = bool(shot.get('visorShadow', True))
            if mode in ('opaque', 'clear', 'thin'):
                visor.data.materials.clear()
                visor.data.materials.append({'opaque': opaque, 'clear': clear, 'thin': thin}[mode])
            else:
                visor.data.materials.clear()
                for m in visor_mats:
                    visor.data.materials.append(m)
        if helmet:
            helmet.hide_render = mode == 'none'
        for o in scene.objects:
            if any(o.name.startswith(p) for p in shot.get('hide', [])):
                o.hide_render = True
                hidden.append(o.name)
        M = bone_matrix(rig, 'head')
        added = []
        counts = {}
        for k, s in enumerate(shot.get('strands', [])):
            colour = gained(tuple(s.get('colour', (0.05, 0.035, 0.02))), s.get('gain', 1.0))
            ob, n = strands_object(f"DV_strands_{k}", s['file'], M, colour, s.get('radius', 0.0004), s.get('taper', 0.25))
            added.append(ob)
            counts[ob.name] = n
        for k, s in enumerate(shot.get('shells', [])):
            added.append(shell_object(f"DV_shell_{k}", s['file'], M, tuple(s.get('colour', (0.05, 0.035, 0.02))), s.get('kind', 'plain'), s.get('gain'), bool(s.get('specularTint', False))))
        if shot.get('hood'):
            h = dict(shot['hood'])
            if h.get('auto'):
                # world-aligned ellipsoid around the head's bounding box, open toward -Y (the face) and below the chin
                lo, hi = head_box(rig)
                margin = h.get('margin', 0.02)
                h['centre'] = list((lo + hi) / 2 + Vector((0, 0.01, 0.01)))
                h['radius'] = [(hi.x - lo.x) / 2 + margin, (hi.y - lo.y) / 2 + margin, (hi.z - lo.z) / 2 + margin]
                h['faceDir'], h['downDir'] = (0, -1, 0), (0, 0, -1)
                added.append(hood_object('DV_hood', h, Matrix.Identity(4)))
            else:
                added.append(hood_object('DV_hood', h, M))
        target = target_of(rig, shot.get('target', 'head'))
        set_lights(scene, shot.get('light', 'key'), target)
        place_camera(cam, target, shot.get('azimuth', 0), shot.get('elevation', 0), shot.get('distance', 0.6), shot.get('lens', 85))
        path = os.path.join(out_dir, shot['id'] + '.png')
        scene.render.filepath = path
        bpy.ops.render.render(write_still=True)
        for ob in added:
            bpy.data.objects.remove(ob, do_unlink=True)
        for name in hidden:
            bpy.data.objects[name].hide_render = False
        records.append({'id': shot['id'], 'file': os.path.basename(path), 'head': [[round(v, 5) for v in row] for row in list(M)[:3]], 'target': [round(x, 5) for x in target], 'camera': [round(x, 5) for x in cam.location],
                        'strands': counts, 'hidden': hidden, 'seconds': round(time.time() - t0, 2)})
        log(shot['id'], f"{records[-1]['seconds']} s")
    with open(os.path.join(out_dir, 'views.json'), 'w') as f:
        json.dump({'version': DETAIL_VIEWS_VERSION, 'blend': bpy.data.filepath, 'axes': {k: list(v) if v else None for k, v in axes.items()},
                   'samples': scene.cycles.samples, 'size': [scene.render.resolution_x, scene.render.resolution_y], 'shots': records}, f, indent=1)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('FAE_DV_ERROR', traceback.format_exc(), flush=True)
        sys.exit(1)
