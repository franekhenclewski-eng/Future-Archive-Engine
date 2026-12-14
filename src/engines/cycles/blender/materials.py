"""
Procedural PBR materials (Cycles). No image textures: every pattern is generated, so there is nothing to license.
Texture coordinates are 'Generated' (rest geometry), so patterns stay attached to a deforming suit.
"""
import json

import bpy

MATERIAL_SPEC_VERSION = 1

_cache = {}


def _new(name):
    if name in _cache:
        try:
            _cache[name].name  # still alive? (a factory reset removes every material)
            return None, _cache[name]
        except ReferenceError:
            del _cache[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    _cache[name] = m
    nt = m.node_tree
    for n in list(nt.nodes):
        if n.type != 'OUTPUT_MATERIAL':
            nt.nodes.remove(n)
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(bsdf.outputs[0], nt.nodes['Material Output'].inputs[0])
    return nt, m, bsdf


def _get(name):
    r = _new(name)
    if r[0] is None:
        return None
    return r


def _flat(m, color, rough, metallic=0.0, emit=0.0, family='plain', **extra):
    """Record the shared material specification of a procedural material (MATERIAL_SPEC_VERSION).

    The procedural Cycles node tree adds detail (weave, wear, grime, smudges) on top of these values; every other
    renderer draws the material from this record alone (glTF export -> Three.js MeshPhysicalMaterial), so the two
    backends start from one definition instead of two hand-kept approximations. Keys (linear colours):
      family, baseColor, roughness, metallic, emissive, emissiveStrength, and optionally transmission, ior,
      thickness, coat, coatRoughness, sheen, sheenRoughness, specular, albedoScale (mean darkening that the
      procedural detail applies to baseColor: grime, variation, dust). albedoScale values are estimates read from the
      node tree; the material parity check (src/cli/parity.ts, Cycles procedural vs Cycles from the spec on the same
      character and light) measures how far the spec is from the procedural material."""
    m.diffuse_color = (*color, 1.0)
    m.roughness = rough
    m.metallic = metallic
    m['fae_emit'] = emit
    spec = {'version': MATERIAL_SPEC_VERSION, 'family': family, 'baseColor': [round(c, 5) for c in color], 'roughness': rough,
            'metallic': metallic, 'emissive': [round(c, 5) for c in (extra.pop('emissiveColor', color) if emit > 0 else (0.0, 0.0, 0.0))],
            'emissiveStrength': emit}
    spec.update(extra)
    m['fae_spec'] = json.dumps(spec, sort_keys=True)
    return m


def spec_of(m):
    """The shared specification recorded by _flat (None for materials made elsewhere)."""
    raw = m.get('fae_spec') if m is not None else None
    return json.loads(raw) if raw else None


def spec_material(src, spec):
    """A plain Principled BSDF carrying exactly the shared specification (what glTF can express): what every other
    renderer draws. Used for the identity asset export and, in Cycles, for the material parity check."""
    f = bpy.data.materials.new('fae_' + src.name)
    f.use_nodes = True
    b = f.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*[c * spec.get('albedoScale', 1.0) for c in spec['baseColor']], 1)
    b.inputs['Roughness'].default_value = spec['roughness']
    b.inputs['Metallic'].default_value = spec['metallic']
    if spec.get('transmission'):
        b.inputs['Transmission Weight'].default_value = spec['transmission']
    if spec.get('ior'):
        b.inputs['IOR'].default_value = spec['ior']
    if spec.get('coat'):
        b.inputs['Coat Weight'].default_value = spec['coat']
        b.inputs['Coat Roughness'].default_value = spec.get('coatRoughness', 0.03)
    if spec.get('sheen'):
        b.inputs['Sheen Weight'].default_value = spec['sheen']
        b.inputs['Sheen Roughness'].default_value = spec.get('sheenRoughness', 0.5)
    if 'specular' in spec:
        b.inputs['Specular IOR Level'].default_value = spec['specular']
    if spec.get('emissiveStrength', 0) > 0:
        b.inputs['Emission Color'].default_value = (*spec['emissive'], 1)
        b.inputs['Emission Strength'].default_value = spec['emissiveStrength']
    f['fae_spec'] = json.dumps(spec, sort_keys=True)
    f['fae_source'] = src.name
    return f


def spec_materials(objects):
    """Replace every procedural material on `objects` with its spec_material (parity check: Cycles drawing
    exactly what the identity asset carries). Returns the number of slots replaced."""
    n = 0
    for o in objects:
        if o.type != 'MESH':
            continue
        for slot in o.material_slots:
            sp = spec_of(slot.material)
            if sp is None or slot.material.name.startswith('fae_'):
                continue
            slot.material = bpy.data.materials.get('fae_' + slot.material.name) or spec_material(slot.material, sp)
            n += 1
    return n


def _coord(nt, scale=1.0, space='Generated'):
    """Generated: rest-shape box coordinates (characters; patterns ride on the deforming mesh).
    Object: metres in object space, scaled so a pattern frequency means the same as on a 1.8 m figure (sets)."""
    tc = nt.nodes.new('ShaderNodeTexCoord')
    mp = nt.nodes.new('ShaderNodeMapping')
    if space == 'Object':
        scale = scale / 1.8
        mp.inputs['Scale'].default_value = (scale, scale, scale)
    else:
        mp.inputs['Scale'].default_value = (scale * 1.0, scale * 1.0, scale * 2.0)
    nt.links.new(tc.outputs[space], mp.inputs['Vector'])
    return mp.outputs['Vector']


def _noise(nt, vec, scale, detail=4, rough=0.55, distort=0.0):
    n = nt.nodes.new('ShaderNodeTexNoise')
    n.inputs['Scale'].default_value = scale
    n.inputs['Detail'].default_value = detail
    n.inputs['Roughness'].default_value = rough
    n.inputs['Distortion'].default_value = distort
    nt.links.new(vec, n.inputs['Vector'])
    return n.outputs['Fac']


def _ramp(nt, fac, a, b, lo=0.0, hi=1.0):
    r = nt.nodes.new('ShaderNodeMapRange')
    r.inputs['From Min'].default_value = lo
    r.inputs['From Max'].default_value = hi
    r.inputs['To Min'].default_value = a
    r.inputs['To Max'].default_value = b
    nt.links.new(fac, r.inputs['Value'])
    return r.outputs['Result']


def _mix_color(nt, fac, c1, c2):
    m = nt.nodes.new('ShaderNodeMix')
    m.data_type = 'RGBA'
    if isinstance(fac, float):
        m.inputs['Factor'].default_value = fac
    else:
        nt.links.new(fac, m.inputs['Factor'])
    for sock, c in ((m.inputs[6], c1), (m.inputs[7], c2)):
        if isinstance(c, tuple):
            sock.default_value = (*c, 1.0)
        else:
            nt.links.new(c, sock)
    return m.outputs[2]


def _math(nt, op, a, b):
    m = nt.nodes.new('ShaderNodeMath')
    m.operation = op
    for i, x in enumerate((a, b)):
        if isinstance(x, (int, float)):
            m.inputs[i].default_value = x
        else:
            nt.links.new(x, m.inputs[i])
    return m.outputs[0]


def _bump(nt, height, strength, distance=0.002, normal=None):
    b = nt.nodes.new('ShaderNodeBump')
    b.inputs['Strength'].default_value = strength
    b.inputs['Distance'].default_value = distance
    nt.links.new(height, b.inputs['Height'])
    if normal is not None:
        nt.links.new(normal, b.inputs['Normal'])
    return b.outputs['Normal']


def _ao(nt, distance=0.05):
    a = nt.nodes.new('ShaderNodeAmbientOcclusion')
    a.inputs['Distance'].default_value = distance
    a.samples = 8
    return a.outputs['AO']


def fabric(name, color, scale=1.0):
    r = _get(name)
    if r is None:
        return _cache[name]
    nt, m, b = r
    v = _coord(nt)
    # weave: two crossed fine wave patterns (~1.6 mm pitch on a 1.8 m figure)
    w1 = nt.nodes.new('ShaderNodeTexWave')
    w1.wave_type = 'BANDS'
    w1.bands_direction = 'X'
    w1.inputs['Scale'].default_value = 700 * scale
    w2 = nt.nodes.new('ShaderNodeTexWave')
    w2.wave_type = 'BANDS'
    w2.bands_direction = 'Z'
    w2.inputs['Scale'].default_value = 700 * scale
    nt.links.new(v, w1.inputs['Vector'])
    nt.links.new(v, w2.inputs['Vector'])
    weave = _math(nt, 'MULTIPLY', w1.outputs['Fac'], w2.outputs['Fac'])
    # soft folds and creases: low-frequency distorted noise
    folds = _noise(nt, v, 9, detail=3, rough=0.5, distort=0.6)
    creases = _noise(nt, v, 26, detail=2, rough=0.4, distort=1.2)
    h = _math(nt, 'ADD', _math(nt, 'MULTIPLY', folds, 1.0), _math(nt, 'MULTIPLY', creases, 0.12))
    nrm = _bump(nt, h, 0.1, distance=0.006)  # stronger relief read as crumpled paper in the 1080p stills
    nrm = _bump(nt, weave, 0.12, distance=0.0008, normal=nrm)
    nt.links.new(nrm, b.inputs['Normal'])
    # colour variation, grime in occluded creases, dust towards the feet
    var = _noise(nt, v, 4, detail=2)
    base = _mix_color(nt, _ramp(nt, var, 0.0, 0.25), color, tuple(c * 0.82 for c in color))
    grime = _ramp(nt, _ao(nt, 0.06), 0.55, 0.0)
    base = _mix_color(nt, grime, base, tuple(c * 0.45 for c in color))
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    tc = nt.nodes.new('ShaderNodeTexCoord')
    nt.links.new(tc.outputs['Generated'], sep.inputs[0])
    dust = _math(nt, 'MULTIPLY', _ramp(nt, sep.outputs['Z'], 0.45, 0.0, 0.0, 0.3), _noise(nt, v, 14, detail=3))
    base = _mix_color(nt, dust, base, (0.33, 0.30, 0.26))
    nt.links.new(base, b.inputs['Base Color'])
    nt.links.new(_ramp(nt, var, 0.72, 0.86), b.inputs['Roughness'])
    b.inputs['Sheen Weight'].default_value = 0.35
    b.inputs['Sheen Roughness'].default_value = 0.45
    b.inputs['Specular IOR Level'].default_value = 0.35
    return _flat(m, color, 0.8, family='fabric', sheen=0.35, sheenRoughness=0.45, specular=0.35, albedoScale=0.78)


def rubber(name, color):
    r = _get(name)
    if r is None:
        return _cache[name]
    nt, m, b = r
    v = _coord(nt)
    n = _noise(nt, v, 60, detail=4)
    nt.links.new(_bump(nt, n, 0.08, 0.001), b.inputs['Normal'])
    big = _noise(nt, v, 5, detail=2)
    nt.links.new(_ramp(nt, big, 0.38, 0.6), b.inputs['Roughness'])
    nt.links.new(_mix_color(nt, _ramp(nt, _ao(nt, 0.03), 0.4, 0.0), color, tuple(c * 0.5 for c in color)), b.inputs['Base Color'])
    b.inputs['Specular IOR Level'].default_value = 0.5
    return _flat(m, color, 0.5, family='rubber', specular=0.5, albedoScale=0.85)


def painted(name, color, rough=0.34, space='Generated'):
    """Painted polymer/metal: roughness breakup, fine scratches, worn edges revealing the metal underneath."""
    r = _get(name)
    if r is None:
        return _cache[name]
    nt, m, b = r
    v = _coord(nt, space=space)
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    edge = _ramp(nt, geo.outputs['Pointiness'], 0.0, 1.0, 0.52, 0.6)
    chips = _ramp(nt, _noise(nt, v, 38, detail=6, rough=0.7), 0.0, 1.0, 0.55, 0.62)
    # edge wear needs dense geometry for Pointiness; large low-poly set pieces get none
    wear = _math(nt, 'MULTIPLY', _math(nt, 'MULTIPLY', edge, chips), 1.0 if space == 'Generated' else 0.0)
    scratch = _noise(nt, v, 140, detail=1, distort=3.0)
    scratch = _ramp(nt, scratch, 0.0, 1.0, 0.62, 0.66)
    base = _mix_color(nt, _ramp(nt, _noise(nt, v, 6, detail=3), 0.0, 0.18), color, tuple(c * 0.86 for c in color))
    base = _mix_color(nt, _ramp(nt, _ao(nt, 0.04), 0.45, 0.0), base, tuple(c * 0.55 for c in color))
    base = _mix_color(nt, wear, base, (0.55, 0.55, 0.56))
    nt.links.new(base, b.inputs['Base Color'])
    nt.links.new(wear, b.inputs['Metallic'])
    rr = _ramp(nt, _noise(nt, v, 12, detail=4), rough - 0.08, rough + 0.12)
    rr = _math(nt, 'MAXIMUM', rr, _math(nt, 'MULTIPLY', scratch, 0.55))
    nt.links.new(rr, b.inputs['Roughness'])
    nt.links.new(_bump(nt, _math(nt, 'ADD', _math(nt, 'MULTIPLY', wear, -1.0), _math(nt, 'MULTIPLY', scratch, -0.3)), 0.25, 0.0006), b.inputs['Normal'])
    b.inputs['Coat Weight'].default_value = 0.15
    b.inputs['Coat Roughness'].default_value = 0.2
    return _flat(m, color, rough, family='painted', coat=0.15, coatRoughness=0.2, albedoScale=0.9)


def metal(name, color, rough=0.3, space='Generated'):
    r = _get(name)
    if r is None:
        return _cache[name]
    nt, m, b = r
    v = _coord(nt, space=space)
    b.inputs['Metallic'].default_value = 1.0
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Anisotropic'].default_value = 0.6
    nt.links.new(_ramp(nt, _noise(nt, v, 30, detail=5), rough - 0.08, rough + 0.1), b.inputs['Roughness'])
    return _flat(m, color, rough, 1.0, family='metal')


def visor(name, kind='gold'):
    r = _get(name)
    if r is None:
        return _cache[name]
    nt, m, b = r
    v = _coord(nt)
    if kind == 'gold':
        b.inputs['Base Color'].default_value = (0.42, 0.27, 0.07, 1)
        b.inputs['Metallic'].default_value = 0.92
        b.inputs['Roughness'].default_value = 0.035
    elif kind == 'mirror':
        b.inputs['Base Color'].default_value = (0.5, 0.53, 0.58, 1)
        b.inputs['Metallic'].default_value = 1.0
        b.inputs['Roughness'].default_value = 0.03
    elif kind == 'tinted':  # semi-transparent smoked polycarbonate: the hood and mask behind it stay readable
        b.inputs['Base Color'].default_value = (0.16, 0.19, 0.2, 1)
        b.inputs['Transmission Weight'].default_value = 0.82
        b.inputs['Roughness'].default_value = 0.03
        b.inputs['IOR'].default_value = 1.58
        b.inputs['Coat Weight'].default_value = 0.6
        b.inputs['Coat Roughness'].default_value = 0.02
    else:  # smoke: dark glossy glass
        b.inputs['Base Color'].default_value = (0.004, 0.005, 0.006, 1)
        b.inputs['Roughness'].default_value = 0.02
        b.inputs['Specular IOR Level'].default_value = 1.0
        b.inputs['Coat Weight'].default_value = 1.0
        b.inputs['Coat Roughness'].default_value = 0.02
    # faint smudges break up the perfect reflection
    sm = _ramp(nt, _noise(nt, v, 18, detail=3), 0.0, 0.06, 0.45, 0.8)
    rr = nt.nodes.new('ShaderNodeMath')
    rr.operation = 'ADD'
    rr.inputs[1].default_value = b.inputs['Roughness'].default_value
    nt.links.new(sm, rr.inputs[0])
    nt.links.new(rr.outputs[0], b.inputs['Roughness'])
    bc = b.inputs['Base Color'].default_value
    extra = {'gold': {}, 'mirror': {}, 'tinted': {'transmission': 0.82, 'ior': 1.58, 'thickness': 0.003, 'coat': 0.6, 'coatRoughness': 0.02},
             'smoke': {'specular': 1.0, 'coat': 1.0, 'coatRoughness': 0.02}}.get(kind, {})
    rough = b.inputs['Roughness'].default_value if not b.inputs['Roughness'].is_linked else 0.035
    return _flat(m, (bc[0], bc[1], bc[2]), round(rough + 0.02, 3), {'gold': 0.92, 'mirror': 1.0}.get(kind, 0.0), family=f'visor:{kind}', **extra)


def emissive(name, color, strength=5.0):
    r = _get(name)
    if r is None:
        return _cache[name]
    nt, m, b = r
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Emission Color'].default_value = (*color, 1)
    b.inputs['Emission Strength'].default_value = strength
    return _flat(m, color, 0.4, 0.0, strength, family='emissive')


def paint_mark(name, color):
    r = _get(name)
    if r is None:
        return _cache[name]
    nt, m, b = r
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = 0.55
    return _flat(m, color, 0.55, family='paint-mark')


def plain(name, color, rough=0.5, metallic=0.0):
    r = _get(name)
    if r is None:
        return _cache[name]
    nt, m, b = r
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metallic
    return _flat(m, color, rough, metallic)
