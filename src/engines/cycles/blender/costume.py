"""
Costume system (proof of concept): a protective suit derived from the body mesh, so it inherits the anatomy and the
skin weights and deforms with the rig, plus rigid equipment modules parented to bones and a helmet with a visor.

Layers:
  suit      body-derived shell: zones by dominant bone (torso, arms, gloves, legs, boots), per-zone inflation,
            ribbed bellows at knees and elbows (real geometry), materials per zone
  shells    hard pieces cut from the suit surface (shoulder caps, knee and shin guards) with thickness
  modules   rigid parts on bones: helmet + visor + neck ring, air unit, chest module, belt, wrist unit, soles
Roles (ROLES) choose colours, visor coating, modules and markings; the geometry recipe is shared, so roles stay
one family.
"""
import math

import bmesh
import os

import bpy
from mathutils import Matrix, Vector

import legs
import materials as M

ZONE_OF = [
    ('head', ('head', 'neck02', 'neck03', 'jaw', 'eye', 'oculi', 'oris', 'levator', 'orbicularis', 'risorius', 'temporalis', 'tongue', 'special03', 'special04', 'special05', 'special06')),
    ('hand', ('wrist', 'metacarpal', 'finger')),
    ('forearm', ('lowerarm',)),
    ('upperarm', ('upperarm',)),
    ('foot', ('foot', 'toe')),
    ('shin', ('lowerleg',)),
    ('thigh', ('upperleg',)),
    ('torso', ('clavicle', 'shoulder', 'breast', 'spine', 'pelvis', 'root', 'special01', 'neck01')),
]

ROLES = {
    'researcher': dict(
        helmet='dome',
        fabric=(0.44, 0.46, 0.45), panel=(0.16, 0.18, 0.2), accent=(0.05, 0.42, 0.44), rubber=(0.035, 0.038, 0.04),
        shell=(0.6, 0.6, 0.57), visor='gold', modules=('air-unit', 'chest-module', 'belt', 'wrist-unit', 'shoulder-caps', 'knee-guards'),
        marking='HB-04  BIO RESEARCH', light=(0.3, 0.9, 1.0),
    ),
    'operator': dict(
        helmet='halo',
        fabric=(0.075, 0.08, 0.085), panel=(0.035, 0.037, 0.04), accent=(0.75, 0.32, 0.06), rubber=(0.03, 0.03, 0.03),
        shell=(0.24, 0.25, 0.26), visor='smoke', modules=('chest-module', 'belt', 'wrist-unit', 'shoulder-caps', 'knee-guards', 'hip-pack'),
        marking='OPS-11  SYSTEMS', light=(1.0, 0.55, 0.2),
    ),
    'security': dict(
        helmet='slot',
        fabric=(0.09, 0.11, 0.14), panel=(0.04, 0.05, 0.06), accent=(0.55, 0.06, 0.05), rubber=(0.025, 0.025, 0.028),
        shell=(0.13, 0.15, 0.18), visor='mirror', modules=('chest-plate', 'belt', 'shoulder-caps', 'knee-guards', 'shin-guards', 'hip-pack'),
        marking='SEC-02', light=(1.0, 0.2, 0.15),
    ),
}

# Iteration switch: 1 reproduces the first PoC exactly (visual regression baseline), 2 enables the second iteration
# (constructed gloves, geometric folds, over-layer, helmet variants). Set with FAE_CHAR_ITER.
ITER = int(os.environ.get('FAE_CHAR_ITER', '2'))

INFLATE = {'head': 0.004, 'torso': 0.03, 'upperarm': 0.024, 'forearm': 0.02, 'hand': 0.0025, 'thigh': 0.028, 'shin': 0.024, 'foot': 0.012}
# zones whose anatomy the suit hides (smoothed in rest pose before inflation)
LOOSE = ('torso', 'upperarm', 'forearm', 'thigh', 'shin')


def zone_of_bone(name):
    for z, prefixes in ZONE_OF:
        if name.startswith(prefixes):
            return z
    return 'torso'


def _dominant(obj, v):
    best, bw = None, 0.0
    for g in v.groups:
        nm = obj.vertex_groups[g.group].name
        if g.weight > bw and not nm.startswith('fae_'):  # helper groups (inflate, folds) are not bones
            best, bw = nm, g.weight
    return best


def _neighbors(bm):
    return [[e.other_vert(v).index for e in v.link_edges] for v in bm.verts]


def bones_neck_z(rig):
    return rig.data.bones['neck01'].head_local.z - 0.02


def cut_iso(bm, key):
    """Split every edge where the float vertex layer `key` changes sign and connect the splits inside each face:
    afterwards no face straddles the zero line of the field."""
    lay = bm.verts.layers.float[key]
    new = set()
    for e in list(bm.edges):
        a, b = e.verts
        fa, fb = a[lay], b[lay]
        if (fa > 0) == (fb > 0):
            continue
        t = fa / (fa - fb)
        if t < 0.02 or t > 0.98:  # the line passes (almost) through a vertex: nudge the vertex instead
            (a if t < 0.02 else b)[lay] = 1e-4 if (fb > 0 if t < 0.02 else fa > 0) else -1e-4
            continue
        _, nv = bmesh.utils.edge_split(e, a, t)
        nv[lay] = 0.0
        new.add(nv)
    for f in list(bm.faces):
        vs = [v for v in f.verts if v in new]
        if len(vs) == 2:
            bmesh.ops.connect_verts(bm, verts=vs)


def build_suit(body, rig, role, name='Suit'):
    R = ROLES[role]
    suit = body.copy()
    suit.data = body.data.copy()
    suit.name = name
    bpy.context.collection.objects.link(suit)
    suit.modifiers.clear()

    # finer surface for ribs and folds: subdivide once (weights are interpolated)
    sub = suit.modifiers.new('sub', 'SUBSURF')
    sub.levels = 1
    bpy.context.view_layer.objects.active = suit
    bpy.ops.object.modifier_apply(modifier='sub')

    me = suit.data
    zones = [zone_of_bone(_dominant(suit, v) or 'spine01') for v in me.vertices]

    # a protective suit hides the anatomy: relax the surface of the loose zones (rest pose)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    loose = [v for v in bm.verts if zones[v.index] in LOOSE]
    for _ in range(18):
        bmesh.ops.smooth_vert(bm, verts=loose, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    # the torso needs more: chest and seat must read as garment volume, not anatomy
    trunk = [v for v in bm.verts if zones[v.index] == 'torso' and v.co.z < bones_neck_z(rig)]
    for _ in range(45):
        bmesh.ops.smooth_vert(bm, verts=trunk, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    if ITER >= 2:  # the hood under a tinted visor: a featureless balaclava, no facial features
        hood = [v for v in bm.verts if zones[v.index] == 'head' and v.co.z > bones_neck_z(rig) + 0.04]
        for _ in range(30):
            bmesh.ops.smooth_vert(bm, verts=hood, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    if ITER >= 2:
        drape_front(bm, zones, rig)
        # crotch and seat: a working coverall does not follow the anatomy between the legs; smooth it hard and let
        # the inseam sit a little lower
        pel = rig.data.bones['spine05'].head_local
        crotch = [v for v in bm.verts if zones[v.index] in ('torso', 'thigh') and abs(v.co.x) < 0.11 and pel.z - 0.24 < v.co.z < pel.z - 0.02]
        for _ in range(40):
            bmesh.ops.smooth_vert(bm, verts=crotch, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
        for v in crotch:
            v.co.z -= 0.012 * max(0.0, 1 - abs(v.co.x) / 0.11)
    bm.to_mesh(me)
    bm.free()
    me.update()

    # per-vertex inflation, smoothed across zone borders
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    nb = _neighbors(bm)
    bm.free()
    amt = [INFLATE.get(z, 0.012) for z in zones]
    for _ in range(6):
        amt = [0.5 * amt[i] + 0.5 * (sum(amt[j] for j in nb[i]) / max(1, len(nb[i]))) for i in range(len(amt))]

    # ribbed bellows at elbows and knees (rest-pose geometry)
    bones = rig.data.bones
    ribs = [0.0] * len(amt)
    bellows = [0.0] * len(amt)
    joints = []
    for s in 'LR':
        joints.append((bones[f'lowerarm01.{s}'].head_local, (bones[f'lowerarm01.{s}'].tail_local - bones[f'upperarm01.{s}'].head_local).normalized(), 0.055, ('upperarm', 'forearm')))
        joints.append((bones[f'lowerleg01.{s}'].head_local, (bones[f'lowerleg02.{s}'].tail_local - bones[f'upperleg01.{s}'].head_local).normalized(), 0.065, ('thigh', 'shin')))
    f_bellows = [-1.0] * len(amt)  # > 0 inside an elbow/knee bellows band (signed distance along the limb)
    f_panel = [-1.0] * len(amt)  # > 0 on the lower-limb panels (forearm, shin), beyond the bellows
    for i, v in enumerate(me.vertices):
        if zones[i] not in ('upperarm', 'forearm', 'thigh', 'shin', 'hand', 'foot'):
            continue
        for c, axis, half, zz in joints:
            if zones[i] not in zz + (('hand',) if 'forearm' in zz else ('foot',)):
                continue
            d = v.co - c
            s_ = d.dot(axis)
            radial = (d - axis * s_).length
            if radial > 0.11:
                continue
            if zones[i] in zz:
                f_bellows[i] = max(f_bellows[i], half - abs(s_))
            if zones[i] != zz[0]:
                f_panel[i] = max(f_panel[i], s_ - half)
            if abs(s_) < half and radial < 0.09 and zones[i] in zz:
                w = 0.5 + 0.5 * math.cos(math.pi * s_ / half)
                ribs[i] = max(ribs[i], w * (0.5 + 0.5 * math.cos(2 * math.pi * s_ / 0.017)))
                bellows[i] = 1.0
    rib_amp = 0.0045 if ITER < 2 else 0.0012  # iteration 2: soft compression folds replace the uniform rings
    vg = suit.vertex_groups.new(name='fae_inflate')
    for i in range(len(amt)):
        vg.add([i], min(1.0, (amt[i] + rib_amp * ribs[i]) / 0.04), 'REPLACE')
    disp = suit.modifiers.new('inflate', 'DISPLACE')
    disp.direction = 'NORMAL'
    disp.strength = 0.04
    disp.mid_level = 0.0
    disp.vertex_group = 'fae_inflate'
    if ITER >= 2:
        fold = fold_field(me, zones, rig)
        vf = suit.vertex_groups.new(name='fae_folds')
        for i, f in enumerate(fold):
            vf.add([i], max(0.0, min(1.0, 0.5 + f / (2 * FOLD_MAX))), 'REPLACE')
        dfo = suit.modifiers.new('folds', 'DISPLACE')
        dfo.direction = 'NORMAL'
        dfo.strength = 2 * FOLD_MAX
        dfo.mid_level = 0.5
        dfo.vertex_group = 'fae_folds'
    # material zones per face
    for mat in (M.fabric('suit-' + role, R['fabric']), M.fabric('panel-' + role, R['panel'], scale=1.4), M.rubber('rubber-' + role, R['rubber']), M.fabric('accent-' + role, R['accent'], scale=1.2), M.fabric('hood', (0.025, 0.026, 0.028), scale=1.6)):
        me.materials.append(mat)
    # cut the mesh along the zero lines of the region fields, so panel/bellows borders are clean curves instead
    # of the stair-steps a per-face assignment leaves (weights and other vertex data are interpolated by the split)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    for key, vals in (('fae_bellows', f_bellows), ('fae_panel', f_panel)):
        lay = bm.verts.layers.float.new(key)
        for v in bm.verts:
            v[lay] = vals[v.index]
    cut_iso(bm, 'fae_bellows')
    cut_iso(bm, 'fae_panel')
    lb = bm.verts.layers.float['fae_bellows']
    lp = bm.verts.layers.float['fae_panel']
    face_fields = [(sum(v[lb] for v in f.verts) / len(f.verts), sum(v[lp] for v in f.verts) / len(f.verts)) for f in bm.faces]
    bm.to_mesh(me)
    bm.free()
    me.update()
    zones = [zone_of_bone(_dominant(suit, v) or 'spine01') for v in me.vertices]
    for p, (fb, fp) in zip(me.polygons, face_fields):
        zs = [zones[i] for i in p.vertices]
        z = max(set(zs), key=zs.count)
        if z == 'head':
            p.material_index = 4
        elif fb > 0 or z in ('hand', 'foot'):
            p.material_index = 2
        elif fp > 0:
            p.material_index = 1
        else:
            p.material_index = 0
    arm = suit.modifiers.new('Armature', 'ARMATURE')
    arm.object = rig
    arm.use_deform_preserve_volume = True
    sub = suit.modifiers.new('smooth', 'SUBSURF')
    sub.levels = 0
    sub.render_levels = 1
    suit.parent = rig
    body.hide_render = True
    body.hide_viewport = True
    return suit, zones


FOLD_MAX = 0.008


def drape_front(bm, zones, rig):
    """Fabric hangs from the most forward point of the chest instead of following the body under it: per 12 mm
    column, going down, the front surface may recede by at most 14 % of the drop. Fades out towards the belt so the
    waist can still be cinched. Hides the bust/belly contour the way a real coverall does."""
    b = rig.data.bones
    top = bones_neck_z(rig) - 0.04
    belt = b['spine05'].head_local.z + 0.075
    cy = b['spine03'].head_local.y
    cols = {}
    moved = set()
    for v in sorted((v for v in bm.verts if zones[v.index] == 'torso' and v.co.y < cy and belt - 0.02 < v.co.z < top), key=lambda v: -v.co.z):
        key = round(v.co.x / 0.012)
        prev = cols.get(key)
        if prev is not None:
            py, pz = prev
            curtain = py + 0.05 * (pz - v.co.z)
            w = min(1.0, max(0.0, (v.co.z - belt) / 0.1))
            # feather towards the flanks: a curtain that stops abruptly at the side leaves a crease under the
            # chest (seen at three-quarter view); full effect within 7 cm of the centre line, none beyond 15 cm
            w *= min(1.0, max(0.0, (0.15 - abs(v.co.x)) / 0.08))
            if v.co.y > curtain and w > 0.0:
                v.co.y += (curtain - v.co.y) * w
                moved.add(v)
        if prev is None or v.co.y < prev[0] + 0.05 * (prev[1] - v.co.z):
            cols[key] = (v.co.y, v.co.z)
    # the per-column curtain is discontinuous across columns: relax the moved region and a ring around it
    region = set(moved)
    for _ in range(3):  # three rings around the moved vertices, so the transition to the flank is relaxed too
        for v in list(region):
            for e in v.link_edges:
                region.add(e.other_vert(v))
    region = [v for v in region if zones[v.index] == 'torso']
    for _ in range(30):
        bmesh.ops.smooth_vert(bm, verts=region, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)


def fold_field(me, zones, rig):
    """Signed normal offsets (metres) for geometric folds in the rest pose: compression folds inside elbows and
    behind knees, bunching above the belt, stacking above the boots, drag folds from the armpits, and a low,
    irregular undulation everywhere so the suit stops reading as an inflated skin. Amplitudes stay below
    FOLD_MAX; phases vary around the limb so no fold is a perfect ring."""
    from mathutils import noise
    b = rig.data.bones
    belt = b['spine05'].head_local.z + 0.075
    out = [0.0] * len(me.vertices)
    joints = []
    for s in 'LR':
        e = b[f'lowerarm01.{s}']
        joints.append(('elbow', e.head_local, (e.tail_local - b[f'upperarm01.{s}'].head_local).normalized(), Vector((0, -1, 0)), ('upperarm', 'forearm')))
        k = b[f'lowerleg01.{s}']
        joints.append(('knee', k.head_local, (b[f'lowerleg02.{s}'].tail_local - b[f'upperleg01.{s}'].head_local).normalized(), Vector((0, 1, 0)), ('thigh', 'shin')))
    ankles = {s: b[f'foot.{s}'].head_local.z + 0.13 for s in 'LR'}
    arms = {s: b[f'upperarm01.{s}'].head_local for s in 'LR'}
    for i, v in enumerate(me.vertices):
        z = zones[i]
        p, n = v.co, v.normal
        f = 0.0012 * noise.noise(p * 7.0) + 0.0007 * noise.noise(p * 15.0 + Vector((3.1, 0, 0)))
        if z in ('upperarm', 'forearm', 'thigh', 'shin'):
            for kind, c, ax, inner, zz in joints:
                if z not in zz:
                    continue
                d = p - c
                s_ = d.dot(ax)
                if abs(s_) > 0.09 or (d - ax * s_).length > 0.11:
                    continue
                env = 0.5 + 0.5 * math.cos(math.pi * s_ / 0.09)
                side = max(0.0, n.dot(inner) + 0.25) / 1.25
                ph = 2.2 * noise.noise(p * 9.0)
                wl = 0.024 if kind == 'elbow' else 0.03
                f += (0.0042 if kind == 'elbow' else 0.0048) * env * side * math.sin(2 * math.pi * s_ / wl + ph)
                f += 0.0012 * env * (1 - side) * math.sin(2 * math.pi * s_ / (wl * 1.6) + ph)
        if z == 'shin':
            top = ankles['L' if p.x > 0 else 'R']
            h = p.z - top
            if -0.01 < h < 0.11:
                env = math.sin(math.pi * (h + 0.01) / 0.12)
                f += 0.0035 * env * math.sin(2 * math.pi * h / 0.032 + 2.5 * noise.noise(p * 11.0) + 3 * p.x)
        if z == 'torso':
            h = p.z - belt
            if 0.02 < h < 0.11:
                env = math.sin(math.pi * (h - 0.02) / 0.09)
                # fabric bunches front and back above a cinched belt; at 3.8 mm on the flanks it read as ribs
                facing = 0.3 + 0.7 * abs(n.y)
                f += 0.0026 * env * facing * math.sin(2 * math.pi * h / 0.028 + 2.8 * noise.noise(p * 10.0))
            for s, sh in arms.items():
                d = p - sh
                # iteration 1 of the folds reached 16 cm down the flank with 3.2 mm waves; on the side of the rib
                # cage they read as ribs/serratus (anatomy) rather than cloth. Folds from the armpit belong to
                # the armpit hollow itself, are shallow at rest, and run out before the ribs.
                if d.length < 0.11 and -0.09 < d.z < 0.02:
                    kk = 1 if s == 'L' else -1
                    u = Vector((-kk * 0.55, 0, -0.83))  # diagonal from the armpit towards the sternum/waist
                    across = d - u * d.dot(u)
                    env = max(0.0, 1 - d.length / 0.11) ** 2
                    f += 0.0016 * env * math.sin(2 * math.pi * across.length / 0.04 + 1.5 * noise.noise(p * 8.0))
        out[i] = max(-FOLD_MAX, min(FOLD_MAX, f))
    return out


def shell_piece(suit, rig, name, centre, radius, offset, thickness, mat, squash=(1, 1, 1)):
    """A hard shell cut from the suit surface around `centre` (rest space), lifted by `offset`, with thickness."""
    me = suit.data
    sel = set()
    for v in me.vertices:
        d = v.co - Vector(centre)
        d = Vector((d.x / squash[0], d.y / squash[1], d.z / squash[2]))
        if d.length < radius:
            sel.add(v.index)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    drop = [f for f in bm.faces if not all(v.index in sel for v in f.verts)]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context='VERTS')
    nm = bpy.data.meshes.new(name)
    bm.to_mesh(nm)
    bm.free()
    ob = bpy.data.objects.new(name, nm)
    bpy.context.collection.objects.link(ob)
    # copy weights: the cut keeps vertex group data
    for g in suit.vertex_groups:
        ob.vertex_groups.new(name=g.name)
    nm.materials.append(mat)
    for p in nm.polygons:
        p.use_smooth = True
    ob.parent = rig
    d = ob.modifiers.new('lift', 'DISPLACE')
    d.direction = 'NORMAL'
    d.mid_level = 0
    d.strength = 0.03 + offset  # suit inflation (max) + lift
    d.vertex_group = 'fae_inflate'
    d2 = ob.modifiers.new('lift2', 'DISPLACE')
    d2.direction = 'NORMAL'
    d2.mid_level = 0
    d2.strength = offset
    so = ob.modifiers.new('thick', 'SOLIDIFY')
    so.thickness = thickness
    so.offset = 1
    so.use_even_offset = True
    bv = ob.modifiers.new('bevel', 'BEVEL')
    bv.width = thickness * 0.35
    bv.segments = 2
    bv.limit_method = 'ANGLE'
    a = ob.modifiers.new('Armature', 'ARMATURE')
    a.object = rig
    s = ob.modifiers.new('smooth', 'SUBSURF')
    s.levels = 0
    s.render_levels = 1
    return ob


def _bmesh_object(name, bm, mat):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    if mat:
        me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = True
    return ob


def attach(ob, rig, bone, keep_world=True):
    """Parent rigidly to a bone, keeping the object's rest-space placement (no-op when rig is None)."""
    if rig is None:
        return
    mw = ob.matrix_basis.copy()
    ob.parent = rig
    ob.parent_type = 'BONE'
    ob.parent_bone = bone
    b = rig.data.bones[bone]
    # bone-parent space is at the bone tail
    tail = Matrix.Translation(b.tail_local) @ b.matrix_local.to_3x3().to_4x4()
    ob.matrix_parent_inverse = (rig.matrix_world @ tail).inverted()
    ob.matrix_basis = mw


def rounded_box(name, size, centre, mat, bevel=0.01, segments=3, rot=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    ob = _bmesh_object(name, bm, mat)
    b = ob.modifiers.new('bevel', 'BEVEL')
    b.width = bevel
    b.segments = segments
    ob.location = centre
    ob.rotation_euler = rot
    b.harden_normals = True
    return ob


def helmet(rig, role, head_centre, name='Helmet'):
    """Sealed helmet: polymer shell with a cut visor opening, coated visor, neck ring, side lamps and a sensor."""
    R = ROLES[role]
    c = Vector(head_centre)
    shell_mat = M.painted(f'helmet-{role}', R['shell'])
    visor_mat = M.visor(f'visor-{role}', R['visor'])
    dark = M.rubber('seal', (0.02, 0.02, 0.022))
    parts = []
    # shell: a sphere stretched front-back, visor window removed (front, ±62° wide, from brow to chin)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=64, v_segments=40, radius=1.0)
    bmesh.ops.scale(bm, vec=Vector((0.142, 0.158, 0.165)), verts=bm.verts)

    def in_visor(p, margin=0.0):
        d = Vector((p.x / 0.142, p.y / 0.158, p.z / 0.165))
        yaw = math.degrees(math.atan2(d.x, -d.y))
        return -d.y > 0 and abs(yaw) < 60 + margin and -0.42 - margin / 100 < d.z < 0.42 + margin / 100

    drop = [f for f in bm.faces if all(in_visor(v.co) for v in f.verts)]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    # open the bottom for the neck
    drop = [f for f in bm.faces if all(v.co.z < -0.118 for v in f.verts)]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    sh = _bmesh_object(name, bm, shell_mat)
    so = sh.modifiers.new('thick', 'SOLIDIFY')
    so.thickness = 0.012
    so.offset = 1
    bv = sh.modifiers.new('bevel', 'BEVEL')
    bv.width = 0.004
    bv.segments = 2
    bv.limit_method = 'ANGLE'
    sh.location = c
    parts.append(sh)
    # visor: inset sphere segment
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=64, v_segments=40, radius=1.0)
    bmesh.ops.scale(bm, vec=Vector((0.148, 0.164, 0.168)), verts=bm.verts)
    drop = [f for f in bm.faces if not all(in_visor(v.co, margin=4) for v in f.verts)]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    vi = _bmesh_object(name + 'Visor', bm, visor_mat)
    s2 = vi.modifiers.new('thick', 'SOLIDIFY')
    s2.thickness = 0.004
    vi.location = c
    parts.append(vi)
    # visor frame
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=64, v_segments=40, radius=1.0)
    bmesh.ops.scale(bm, vec=Vector((0.156, 0.172, 0.176)), verts=bm.verts)
    keep = lambda p: in_visor(p, margin=9) and not in_visor(p, margin=2)
    drop = [f for f in bm.faces if not all(keep(v.co) for v in f.verts)]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    fr = _bmesh_object(name + 'Frame', bm, dark)
    s3 = fr.modifiers.new('thick', 'SOLIDIFY')
    s3.thickness = 0.008
    fr.location = c
    parts.append(fr)
    # neck ring
    bpy.ops.mesh.primitive_torus_add(major_radius=0.128, minor_radius=0.019, major_segments=64, minor_segments=16)
    ring = bpy.context.active_object
    ring.name = name + 'Ring'
    ring.data.materials.append(M.metal('ring-metal', (0.55, 0.56, 0.58), rough=0.32))
    for p_ in ring.data.polygons:
        p_.use_smooth = True
    ring.scale = (1.0, 1.1, 1.5)
    ring.location = c + Vector((0, 0.008, -0.172))
    bpy.context.view_layer.update()
    ring.matrix_basis = ring.matrix_world.copy()
    parts.append(ring)
    # side lamps and a crown sensor
    for s in (-1, 1):
        lamp = rounded_box(name + f'Lamp{s}', (0.022, 0.06, 0.026), c + Vector((s * 0.146, -0.02, 0.02)), dark, bevel=0.006)
        parts.append(lamp)
        led = rounded_box(name + f'Led{s}', (0.004, 0.04, 0.006), c + Vector((s * 0.158, -0.03, 0.02)), M.emissive(f'led-{role}', R['light'], 6), bevel=0.0015)
        parts.append(led)
    # a low ridge that follows the shell from the brow to the back (reads as a seam/reinforcement, not a bump)
    cu = bpy.data.curves.new(name + 'Ridge', 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = 0.007
    cu.bevel_resolution = 3
    sp = cu.splines.new('POLY')
    pts_ = []
    for k in range(25):
        t = math.radians(35 + 115 * k / 24)
        pts_.append(c + Vector((0, -0.163 * math.cos(t) + 0.004, 0.170 * math.sin(t))))
    sp.points.add(len(pts_) - 1)
    for q, p_ in zip(sp.points, pts_):
        q.co = (*p_, 1)
    ridge = bpy.data.objects.new(name + 'Ridge', cu)
    bpy.context.collection.objects.link(ridge)
    ridge.data.materials.append(shell_mat)
    ridge.scale = (1.8, 1, 1)
    ridge.location = (0, 0, 0)
    # scale about the head centre: bake the offset so the ridge stays on the shell midline
    for q in sp.points:
        q.co = (0, q.co[1], q.co[2], 1)
    ridge.location = (c.x, 0, 0)
    parts.append(ridge)
    for p in parts:
        attach(p, rig, 'head')
    return parts


HELMETS = {
    # visor window: half-width (deg of yaw), bottom and top (unit-sphere z); visor coat; extras
    'dome': dict(yaw=64, z0=-0.46, z1=0.44, scale=(0.142, 0.158, 0.165), lamps='side', resp=False, chin=False),
    'halo': dict(yaw=80, z0=-0.62, z1=0.5, scale=(0.146, 0.162, 0.168), lamps='brow', resp='mask', chin=False),
    'slot': dict(yaw=52, z0=-0.06, z1=0.3, scale=(0.14, 0.156, 0.163), lamps='crown', resp='module', chin=True),
}


def _sphere_part(name, scale, keep, mat, c, thickness, offset=1.0, bevel=0.0):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=72, v_segments=48, radius=1.0)
    drop = [f for f in bm.faces if not all(keep(v.co) for v in f.verts)]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bmesh.ops.scale(bm, vec=Vector(scale), verts=bm.verts)
    ob = _bmesh_object(name, bm, mat)
    so = ob.modifiers.new('thick', 'SOLIDIFY')
    so.thickness = thickness
    so.offset = offset
    so.use_even_offset = True
    if bevel:
        bv = ob.modifiers.new('bevel', 'BEVEL')
        bv.width = bevel
        bv.segments = 2
        bv.limit_method = 'ANGLE'
    ob.location = c
    return ob


def _cyl(name, r, depth, loc, direction, mat, segments=32, bevel=0.002):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segments, radius1=r, radius2=r, depth=depth)
    ob = _bmesh_object(name, bm, mat)
    bv = ob.modifiers.new('bevel', 'BEVEL')
    bv.width = bevel
    bv.segments = 2
    bv.limit_method = 'ANGLE'
    bv.harden_normals = True
    ob.location = loc
    ob.rotation_euler = Vector((0, 0, 1)).rotation_difference(Vector(direction).normalized()).to_euler()
    return ob


def helmet2(rig, role, head_centre, variant='dome', name='Helmet'):
    """Iteration 2 helmets: one design language (painted polymer shell, dark seals, brushed metal neck ring,
    coated visor in a rubber frame), three variants that differ in visor window, lighting and respiratory kit.
    No variant shows an uncovered face: dome/slot visors are opaque coatings; the halo visor is tinted and covers
    a hood and a respirator mask."""
    R = ROLES[role]
    H = HELMETS[variant]
    c = Vector(head_centre)
    sx, sy, sz = H['scale']
    shell_mat = M.painted(f'helmet-{role}', R['shell'])
    dark = M.rubber('seal', (0.02, 0.02, 0.022))
    trim = M.painted('helmet-trim', (0.06, 0.062, 0.066), rough=0.4)
    metal = M.metal('ring-metal', (0.55, 0.56, 0.58), rough=0.32)
    led = M.emissive(f'led-{role}', R['light'], 7)
    visor_kind = 'tinted' if variant == 'halo' else R['visor']
    visor_mat = M.visor(f'visor-{role}-{visor_kind}', visor_kind)
    parts = []

    def in_visor(p, margin=0.0):
        yaw = math.degrees(math.atan2(p.x, -p.y))
        return -p.y > 0 and abs(yaw) < H['yaw'] + margin and H['z0'] - margin / 100 < p.z < H['z1'] + margin / 100

    neck_cut = -0.72
    parts.append(_sphere_part(name, H['scale'], lambda p: not in_visor(p) and p.z > neck_cut, shell_mat, c, 0.012, 1.0, 0.004))
    # visor slightly proud of the shell opening, framed by a rubber gasket
    parts.append(_sphere_part(name + 'Visor', (sx * 1.04, sy * 1.04, sz * 1.02), lambda p: in_visor(p, 4), visor_mat, c, 0.004, 0.0))
    parts.append(_sphere_part(name + 'Frame', (sx * 1.09, sy * 1.085, sz * 1.065), lambda p: in_visor(p, 13) and not in_visor(p, 1.5), dark, c, 0.008, 0.0, 0.002))
    # a second shell layer: brow guard over the visor top, two side panels with a seam groove
    parts.append(_sphere_part(name + 'Brow', (sx * 1.1, sy * 1.1, sz * 1.08),
                              lambda p: -p.y > -0.25 and H['z1'] + 0.06 < p.z < H['z1'] + 0.3 and abs(math.degrees(math.atan2(p.x, -p.y))) < H['yaw'] + 25,
                              trim, c, 0.009, 1.0, 0.003))
    for k in (-1, 1):
        parts.append(_sphere_part(name + f'Side{k}', (sx * 1.085, sy * 1.07, sz * 1.06),
                                  (lambda kk: lambda p: p.x * kk > 0.82 and -0.55 < p.z < 0.35)(k), trim, c, 0.006, 1.0, 0.002))
    if H['chin']:
        parts.append(_sphere_part(name + 'Chin', (sx * 1.1, sy * 1.12, sz * 1.08),
                                  lambda p: -p.y > 0.25 and -0.66 < p.z < H['z0'] - 0.03 and abs(math.degrees(math.atan2(p.x, -p.y))) < 70,
                                  shell_mat, c, 0.012, 1.0, 0.004))
    # neck ring: metal collar with a rubber seal above it
    for nm, rr, mr, mat, dz in (('Ring', 0.128, 0.019, metal, -0.172), ('Seal', 0.122, 0.012, dark, -0.15)):
        bpy.ops.mesh.primitive_torus_add(major_radius=rr, minor_radius=mr, major_segments=64, minor_segments=16)
        ring = bpy.context.active_object
        ring.name = name + nm
        ring.data.materials.append(mat)
        for p_ in ring.data.polygons:
            p_.use_smooth = True
        ring.scale = (1.0, 1.1, 1.5 if nm == 'Ring' else 1.0)
        ring.location = c + Vector((0, 0.008, dz))
        bpy.context.view_layer.update()
        ring.matrix_basis = ring.matrix_world.copy()
        parts.append(ring)
    # lighting
    if H['lamps'] == 'side':
        for k in (-1, 1):
            parts.append(rounded_box(name + f'Lamp{k}', (0.024, 0.064, 0.028), c + Vector((k * sx * 1.07, -0.02, 0.02)), dark, bevel=0.007))
            parts.append(rounded_box(name + f'Led{k}', (0.004, 0.044, 0.007), c + Vector((k * (sx * 1.07 + 0.013), -0.03, 0.02)), led, bevel=0.0015))
    elif H['lamps'] == 'brow':
        cu = bpy.data.curves.new(name + 'LightStrip', 'CURVE')
        cu.dimensions = '3D'
        cu.bevel_depth = 0.0028
        sp = cu.splines.new('POLY')
        zz = H['z1'] + 0.085
        pts_ = []
        for k in range(31):
            yaw = math.radians(-(H['yaw'] + 10) + 2 * (H['yaw'] + 10) * k / 30)
            r = math.sqrt(max(0.0, 1 - zz * zz))
            pts_.append(Vector((r * math.sin(yaw) * sx * 1.125, -r * math.cos(yaw) * sy * 1.125, zz * sz * 1.1)))
        sp.points.add(len(pts_) - 1)
        for q, p_ in zip(sp.points, pts_):
            q.co = (*p_, 1)
        ob = bpy.data.objects.new(name + 'LightStrip', cu)
        bpy.context.collection.objects.link(ob)
        ob.data.materials.append(led)
        ob.location = c
        parts.append(ob)
    else:  # crown lamp
        parts.append(rounded_box(name + 'CrownLamp', (0.07, 0.034, 0.026), c + Vector((0, -sy * 0.62, sz * 0.86)), dark, bevel=0.008, rot=(math.radians(-30), 0, 0)))
        parts.append(rounded_box(name + 'CrownLed', (0.054, 0.004, 0.012), c + Vector((0, -sy * 0.62 - 0.018, sz * 0.86 - 0.008)), led, bevel=0.0015, rot=(math.radians(-30), 0, 0)))
    # respiratory equipment
    if H['resp'] == 'mask':
        mm = M.rubber('mask-rubber', (0.03, 0.031, 0.033))
        parts.append(cap(name + 'Mask', (0.052, 0.045, 0.05), c + Vector((0, -0.085, -0.062)), mm, lambda x, y, z: y < -0.05, None, None, 0.006))
        for k in (-1, 1):
            parts.append(_cyl(name + f'Filter{k}', 0.021, 0.016, c + Vector((k * 0.05, -0.105, -0.08)), (k * 0.7, -1, -0.35), trim))
    elif H['resp'] == 'module':
        parts.append(rounded_box(name + 'Resp', (0.075, 0.04, 0.05), c + Vector((0, -sy * 1.1 - 0.008, -0.075)), trim, bevel=0.012))
        for k in (-1, 1):
            parts.append(_cyl(name + f'Filter{k}', 0.02, 0.022, c + Vector((k * 0.05, -sy * 0.98, -0.1)), (k * 0.8, -0.8, -0.3), dark))
        parts.append(hose(name + 'RespHose', [c + Vector((0.03, -sy * 1.05, -0.1)), c + Vector((0.11, -0.06, -0.17)), c + Vector((0.12, 0.05, -0.22))], 0.011, M.rubber('hose', (0.05, 0.05, 0.055)), None, None))
    # comms pod on the right side (all variants), seam ridge on top
    parts.append(_cyl(name + 'Comms', 0.03, 0.014, c + Vector((-sx * 1.1, 0.012, -0.01)), (-1, 0, 0), trim))
    cu = bpy.data.curves.new(name + 'Ridge', 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = 0.006
    cu.bevel_resolution = 3
    sp = cu.splines.new('POLY')
    pts_ = []
    for k in range(25):
        t = math.radians(52 + 100 * k / 24)
        pts_.append(Vector((0, -sy * 1.02 * math.cos(t), sz * 1.02 * math.sin(t))))
    sp.points.add(len(pts_) - 1)
    for q, p_ in zip(sp.points, pts_):
        q.co = (*p_, 1)
    ridge = bpy.data.objects.new(name + 'Ridge', cu)
    bpy.context.collection.objects.link(ridge)
    ridge.data.materials.append(shell_mat)
    ridge.location = c
    parts.append(ridge)
    for p in parts:
        if p.parent is None:
            attach(p, rig, 'head')
    return parts


def text_plate(name, text, size, loc, rot, mat):
    cu = bpy.data.curves.new(name, 'FONT')
    cu.body = text
    cu.size = size
    cu.extrude = 0.0006
    cu.align_x = 'CENTER'
    ob = bpy.data.objects.new(name, cu)
    bpy.context.collection.objects.link(ob)
    ob.data.materials.append(mat)
    ob.location = loc
    ob.rotation_euler = rot
    return ob


def modules(rig, suit, role, marking=None):
    """Equipment modules for a role. Positions come from the rest skeleton, so they fit any body."""
    R = ROLES[role]
    b = rig.data.bones
    shell_mat = M.painted(f'module-{role}', R['shell'])
    dark = M.painted('module-dark', (0.045, 0.047, 0.05), rough=0.45)
    metal = M.metal('brushed', (0.6, 0.61, 0.62), rough=0.3)
    led = M.emissive(f'led-{role}', R['light'], 6)
    out = []
    chest = (b['spine02'].head_local + b['spine01'].head_local) / 2
    back = chest.copy()
    pelvis = b['spine05'].head_local
    mods = R['modules']
    if 'air-unit' in mods:
        u = rounded_box('AirUnit', (0.30, 0.13, 0.42), back + Vector((0, 0.17, -0.02)), shell_mat, bevel=0.03)
        attach(u, rig, 'spine02')
        out.append(u)
        for s in (-1, 1):
            t = rounded_box(f'AirTank{s}', (0.09, 0.09, 0.34), back + Vector((s * 0.09, 0.255, -0.02)), metal, bevel=0.03, segments=5)
            attach(t, rig, 'spine02')
            out.append(t)
        # hoses from the unit to the helmet ring
        for s in (-1, 1):
            out.append(hose(f'Hose{s}', [back + Vector((s * 0.11, 0.12, 0.17)), back + Vector((s * 0.15, 0.04, 0.28)), b['neck01'].head_local + Vector((s * 0.11, -0.01, 0.06))], 0.014, M.rubber('hose', (0.05, 0.05, 0.055)), rig, 'spine01'))
    pts, kd = surface(suit)
    if 'chest-module' in mods:
        front = -0.13
        if ITER >= 2:  # sit on the (draped) suit surface, not at a fixed offset from the skeleton
            near = [p for p in pts if abs(p.x - chest.x) < 0.05 and abs(p.z - (chest.z - 0.05)) < 0.04 and p.y < chest.y]
            if near:
                front = min(p.y for p in near) - chest.y - 0.02
        u = rounded_box('ChestModule', (0.17, 0.05, 0.1), chest + Vector((0.0, front, -0.05)), dark, bevel=0.01)
        attach(u, rig, 'spine02')
        out.append(u)
        scr = rounded_box('ChestScreen', (0.08, 0.004, 0.035), chest + Vector((0.03, front - 0.027, -0.045)), led, bevel=0.002)
        attach(scr, rig, 'spine02')
        out.append(scr)
    if 'chest-plate' in mods:
        out.append(cap('ChestPlate', (0.17, 0.07, 0.16), chest + Vector((0, -0.075, -0.01)), shell_mat, lambda x, y, z: y < -0.25 and z > -0.75, rig, 'spine02', 0.014))
    if 'belt' in mods:
        out.append(band(suit, rig, pts, kd, 'Belt', pelvis.z + 0.075, 0.05, 0.004, dark))
        for s in (-1, 1):
            pouch = rounded_box(f'Pouch{s}', (0.07, 0.05, 0.085), pelvis + Vector((s * 0.16, -0.06, 0.035)), dark, bevel=0.012)
            attach(pouch, rig, 'spine05')
            out.append(pouch)
    if 'hip-pack' in mods:
        hp = rounded_box('HipPack', (0.2, 0.07, 0.1), pelvis + Vector((0, 0.17, 0.05)), dark, bevel=0.02)
        attach(hp, rig, 'spine05')
        out.append(hp)
    if 'wrist-unit' in mods:
        w = b['lowerarm02.L']
        p = w.head_local.lerp(w.tail_local, 0.5)
        ax = (w.tail_local - w.head_local).normalized()
        r = radius_at(pts, p, ax, 0.02, 0.08)
        u = rounded_box('WristUnit', (0.05, 0.03, 0.075), p + Vector((0.0, -r - 0.008, 0.0)), dark, bevel=0.007)
        attach(u, rig, 'lowerarm02.L')
        out.append(u)
        scr = rounded_box('WristScreen', (0.034, 0.003, 0.05), p + Vector((0.0, -r - 0.024, 0.0)), led, bevel=0.002)
        attach(scr, rig, 'lowerarm02.L')
        out.append(scr)
    for s in 'LR':
        k = 1 if s == 'L' else -1
        # glove cuffs (gauntlets) over the wrist
        w = b[f'lowerarm02.{s}']
        ax = (w.tail_local - b[f'lowerarm01.{s}'].head_local).normalized()
        if ITER >= 2:  # a rolled rim at the top of the gauntlet
            p = w.tail_local - ax * 0.072
            r = radius_at(pts, p, ax, 0.008, 0.055) + 0.0075
            depth = 0.014
        else:
            p = w.head_local.lerp(w.tail_local, 0.86)
            ax = (w.tail_local - w.head_local).normalized()
            r = radius_at(pts, p, ax, 0.015, 0.055) + 0.004
            depth = 0.06
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=False, segments=40, radius1=r * (1.0 if ITER >= 2 else 1.08), radius2=r, depth=depth)
        cuff = _bmesh_object(f'Cuff{s}', bm, M.rubber('rubber-' + role, R['rubber']))
        sc_ = cuff.modifiers.new('thick', 'SOLIDIFY')
        sc_.thickness = 0.006
        cuff.location = p
        cuff.rotation_euler = Vector((0, 0, 1)).rotation_difference(ax).to_euler()
        attach(cuff, rig, f'lowerarm02.{s}')
        out.append(cuff)
        if 'shoulder-caps' in mods:
            sh = b[f'upperarm01.{s}'].head_local
            out.append(cap(f'ShoulderCap{s}', (0.085, 0.09, 0.075), sh + Vector((k * 0.01, 0.0, 0.0)), shell_mat, (lambda kk: lambda x, y, z: z > -0.05 and x * kk > -0.35)(k), rig, f'upperarm01.{s}', 0.01))
        if 'knee-guards' in mods:
            kn = b[f'lowerleg01.{s}'].head_local
            r = radius_at(pts, kn, Vector((0, 0, 1)), 0.02, 0.1)
            out.append(cap(f'KneeGuard{s}', (0.05, 0.036, 0.062), kn + Vector((0, -r + 0.026, -0.01)), dark, lambda x, y, z: y < -0.2, rig, f'lowerleg01.{s}', 0.012))
        if 'shin-guards' in mods:
            c = b[f'lowerleg01.{s}'].head_local.lerp(b[f'lowerleg02.{s}'].tail_local, 0.45)
            r = radius_at(pts, c, Vector((0, 0, 1)), 0.02, 0.1)
            out.append(cap(f'ShinGuard{s}', (0.055, 0.04, 0.13), c + Vector((0, -r + 0.03, 0)), shell_mat, lambda x, y, z: y < -0.3, rig, f'lowerleg02.{s}', 0.01))
        out.extend(boot(suit, rig, pts, kd, s, M.painted('boot', (0.05, 0.05, 0.052), rough=0.5), M.rubber('sole', (0.02, 0.02, 0.02))))
    # role marking on the chest
    my = -0.152
    if ITER >= 2:
        near = [p for p in pts if abs(p.x - (chest.x - 0.05)) < 0.03 and abs(p.z - (chest.z + 0.065)) < 0.02 and p.y < chest.y]
        if near:
            my = min(p.y for p in near) - chest.y - 0.002
    tp = text_plate('Marking', marking or R['marking'], 0.022, chest + Vector((-0.05, my, 0.065)), (math.radians(90), 0, 0), M.paint_mark('mark', (0.85, 0.85, 0.8)))
    attach(tp, rig, 'spine02')
    out.append(tp)
    return out


def belt_ring(suit, rig, z, mat):
    """A belt band cut from the suit at height z (rest space)."""
    ob = shell_piece(suit, rig, 'Belt', (0, 0, z), 0.03, 0.006, 0.008, mat, squash=(20, 20, 1))
    return ob


def hose(name, pts, radius, mat, rig, bone):
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '3D'
    sp = cu.splines.new('BEZIER')
    sp.bezier_points.add(len(pts) - 1)
    for bp, p in zip(sp.bezier_points, pts):
        bp.co = p
        bp.handle_left_type = bp.handle_right_type = 'AUTO'
    cu.bevel_depth = radius
    cu.bevel_resolution = 4
    ob = bpy.data.objects.new(name, cu)
    bpy.context.collection.objects.link(ob)
    ob.data.materials.append(mat)
    attach(ob, rig, bone)
    return ob


def surface(suit):
    """Rest-space points of the inflated suit surface (what the eye sees), with a kd-tree."""
    from mathutils import kdtree
    me = suit.data
    vg = suit.vertex_groups['fae_inflate'].index
    vf = suit.vertex_groups['fae_folds'].index if 'fae_folds' in suit.vertex_groups else None
    pts = []
    for v in me.vertices:
        w = next((g.weight for g in v.groups if g.group == vg), 0.0)
        f = next((g.weight - 0.5 for g in v.groups if g.group == vf), 0.0) * 2 * FOLD_MAX if vf is not None else 0.0
        pts.append(v.co + v.normal * (w * 0.04 + max(0.0, f)))
    kd = kdtree.KDTree(len(pts))
    for i, p in enumerate(pts):
        kd.insert(p, i)
    kd.balance()
    return pts, kd


def skin_to_suit(ob, suit, kd, rig, exclude=()):
    """Give a new mesh the skin weights of the nearest suit vertex and an armature modifier.
    `exclude`: bone-name prefixes this part must not follow (e.g. torso straps ignore the arms), renormalised."""
    groups = {g.index: g.name for g in suit.vertex_groups if not g.name.startswith('fae_')}
    made = {}

    def group(nm):
        if nm not in made:
            made[nm] = ob.vertex_groups.new(name=nm)
        return made[nm]

    for v in ob.data.vertices:
        co = ob.matrix_basis @ v.co
        _, i, _ = kd.find(co)
        ws = [(groups[g.group], g.weight) for g in suit.data.vertices[i].groups if g.group in groups and not groups[g.group].startswith(exclude or ('\0',))]
        tot = sum(w for _, w in ws)
        if tot <= 1e-6:
            group('spine02').add([v.index], 1.0, 'REPLACE')
            continue
        for nm, w in ws:
            group(nm).add([v.index], w / tot, 'REPLACE')
    ob.parent = rig
    a = ob.modifiers.new('Armature', 'ARMATURE')
    a.object = rig
    return ob


# the ball of the sole: how far behind the toe bend line (the MTP joints) the tread stays down with the toes when the
# heel lifts, and over how much more it goes over to the foot (m)
BALL_TREAD = 0.025
BALL_FADE = 0.025


def flex_lines(rig, s):
    """Where the tread of a sole bends, front to back: [(armature y, weight of the toes)]. The sole has an edge at each."""
    mtp = rig.data.bones[f'{legs.MTP_TOE}.{s}'].head_local.y
    return [(mtp + BALL_TREAD + BALL_FADE * k / 4, 1.0 - (k / 4) ** 2 * (3 - 2 * k / 4)) for k in range(5)]


def flex_sole(sole, rig, s, tread_top):
    """Bend the tread of a sole where a shoe bends. A foot segment that turns about the MTP joints, 5 to 6 cm above the
    floor, drags the tread below them backwards as the heel lifts (by the height times the sine of the pitch), so the
    ball of the foot would scrub. The tread below and just behind the joints therefore moves with the toes, which stand
    still through heel-off, the rest with the foot, and the wall between tread and upper stretches. Farther back the
    same turn lifts the tread off the floor before it slides. Vertices above `tread_top` keep the weights of the suit, so
    the sole stays closed against the upper."""
    lines = flex_lines(rig, s)
    toe, foot = (sole.vertex_groups.get(n) or sole.vertex_groups.new(name=n) for n in (f'{legs.MTP_TOE}.{s}', f'foot.{s}'))
    for v in sole.data.vertices:
        co = sole.matrix_basis @ v.co
        if co.z > tread_top:
            continue
        w = 1.0 if co.y <= lines[0][0] else 0.0
        for (y0, w0), (y1, w1) in zip(lines, lines[1:]):
            if y0 < co.y <= y1:
                w = w0 + (w1 - w0) * (co.y - y0) / (y1 - y0)
        for g in sole.vertex_groups:
            g.remove([v.index])
        for g, x in ((toe, w), (foot, 1.0 - w)):
            if x > 1e-4:
                g.add([v.index], x, 'REPLACE')


def boot(suit, rig, pts, kd, s, mat, sole_mat, ring_n=40):
    """Boot lofted from horizontal sections of the suit's foot and ankle: every 8 mm the convex outline of the
    surface at that height is resampled by angle and pushed out a few millimetres. Convex sections merge the toes
    into one toe cap and give a clean boot silhouette that still follows the foot's real length and heel."""
    from mathutils import geometry
    b = rig.data.bones
    ankle = b[f'foot.{s}'].head_local
    sign = 1 if s == 'L' else -1
    me = suit.data
    zones = [zone_of_bone(_dominant(suit, v) or 'spine01') for v in me.vertices]
    top = ankle.z + 0.13
    keep = [i for i, z in enumerate(zones) if (z == 'foot' or (z == 'shin' and pts[i].z < top + 0.01)) and pts[i].x * sign > 0]
    foot_min = min(pts[i].z for i in keep)
    rings = []
    z = foot_min
    while z <= top + 1e-6:
        band = [pts[i] for i in keep if abs(pts[i].z - z) < 0.007]
        if len(band) >= 3:
            hull = [band[i] for i in geometry.convex_hull_2d([(q.x, q.y) for q in band])]
            c = sum(hull, Vector()) / len(hull)
            c.z = 0
            ring = []
            for k in range(ring_n):
                t = 2 * math.pi * k / ring_n
                d = Vector((math.sin(t), -math.cos(t), 0))
                best = 0.0
                for j in range(len(hull)):
                    p0 = Vector((hull[j].x, hull[j].y, 0)) - c
                    p1 = Vector((hull[(j + 1) % len(hull)].x, hull[(j + 1) % len(hull)].y, 0)) - c
                    e = p1 - p0
                    den = d.x * e.y - d.y * e.x
                    if abs(den) < 1e-9:
                        continue
                    u = (p0.x * e.y - p0.y * e.x) / den
                    v = (p0.x * d.y - p0.y * d.x) / den
                    if u > 0 and -1e-6 <= v <= 1 + 1e-6:
                        best = max(best, u)
                h = (z - foot_min) / (top - foot_min)
                r = best + 0.008 - 0.003 * h
                ring.append(Vector((c.x + d.x * r, c.y + d.y * r, z)))
            rings.append(ring)
        z += 0.008
    # smooth the radii between neighbouring sections (no stair steps between slices)
    for _ in range(3):
        sm = [rings[0]]
        for i in range(1, len(rings) - 1):
            sm.append([rings[i][k].lerp((rings[i - 1][k] + rings[i + 1][k]) / 2, 0.5) for k in range(ring_n)])
        sm.append(rings[-1])
        rings = sm
    bm = bmesh.new()
    vs = [[bm.verts.new(p) for p in ring] for ring in rings]
    for i in range(len(vs) - 1):
        for k in range(ring_n):
            bm.faces.new((vs[i][k], vs[i][(k + 1) % ring_n], vs[i + 1][(k + 1) % ring_n], vs[i + 1][k]))
    bm.faces.new(list(reversed(vs[0])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = _bmesh_object(f'Boot{s}', bm, mat)
    so = ob.modifiers.new('thick', 'SOLIDIFY')
    so.thickness = 0.006
    so.offset = -1.0
    sub = ob.modifiers.new('sub', 'SUBSURF')
    sub.levels = 1
    sub.render_levels = 2
    keep = set(keep)
    # sole: convex outline of the lowest band of the foot, slightly proud, with a heel step
    from mathutils import geometry
    low = [pts[i] for i in keep if pts[i].z < foot_min + 0.03]
    hull = geometry.convex_hull_2d([(q.x, q.y) for q in low])
    ring = [Vector((low[i].x, low[i].y, 0)) for i in hull]
    c = sum(ring, Vector()) / len(ring)
    ring = [c + (q - c) * 1.0 + (q - c).normalized() * 0.006 for q in ring]
    sb = bmesh.new()
    face = sb.faces.new([sb.verts.new((q.x, q.y, foot_min - 0.018)) for q in ring])
    ext = bmesh.ops.extrude_face_region(sb, geom=[face])
    for v in [e for e in ext['geom'] if isinstance(e, bmesh.types.BMVert)]:
        v.co.z = foot_min + 0.008
    # an edge across the sole at every line where its tread bends (flex_sole)
    for y, _ in flex_lines(rig, s):
        bmesh.ops.bisect_plane(sb, geom=sb.verts[:] + sb.edges[:] + sb.faces[:], dist=1e-6, plane_co=(0, y, 0), plane_no=(0, 1, 0))
    bmesh.ops.recalc_face_normals(sb, faces=sb.faces)
    sole = _bmesh_object(f'Sole{s}', sb, sole_mat)
    bv = sole.modifiers.new('bevel', 'BEVEL')
    bv.width = 0.004
    bv.segments = 2
    bv.harden_normals = True
    for p in sole.data.polygons:
        p.use_smooth = True
    skin_to_suit(sole, suit, kd, rig)
    flex_sole(sole, rig, s, foot_min)
    return skin_to_suit(ob, suit, kd, rig), sole


def band(suit, rig, pts, kd, name, z, height, gap, mat, bins=72):
    """A band hugging the suit's cross-section at height z (belt), from torso points only."""
    import math as m_
    zones = [zone_of_bone(_dominant(suit, v) or 'spine01') for v in suit.data.vertices]
    pts = [p for p, zn in zip(pts, zones) if zn == 'torso']
    ring = [0.0] * bins
    cx = sum(p.x for p in pts if abs(p.z - z) < 0.012) / max(1, sum(1 for p in pts if abs(p.z - z) < 0.012))
    cy = sum(p.y for p in pts if abs(p.z - z) < 0.012) / max(1, sum(1 for p in pts if abs(p.z - z) < 0.012))
    for p in pts:
        if abs(p.z - z) < 0.012:
            a = m_.atan2(p.y - cy, p.x - cx)
            k = int((a + m_.pi) / (2 * m_.pi) * bins) % bins
            ring[k] = max(ring[k], m_.hypot(p.x - cx, p.y - cy))
    for _ in range(3):
        ring = [max(ring[i], 0.5 * (ring[i - 1] + ring[(i + 1) % bins])) for i in range(bins)]
    bm = bmesh.new()
    rows = []
    for dz in (-height / 2, height / 2):
        row = []
        for k in range(bins):
            a = (k + 0.5) / bins * 2 * m_.pi - m_.pi
            r = ring[k] + gap
            row.append(bm.verts.new((cx + r * m_.cos(a), cy + r * m_.sin(a), z + dz)))
        rows.append(row)
    for k in range(bins):
        bm.faces.new((rows[0][k], rows[0][(k + 1) % bins], rows[1][(k + 1) % bins], rows[1][k]))
    rim = bm.edges.layers.float.new('bevel_weight_edge')
    for e in bm.edges:
        e[rim] = float(e.is_boundary)
    ob = _bmesh_object(name, bm, mat)
    so = ob.modifiers.new('thick', 'SOLIDIFY')
    so.thickness = 0.008
    so.offset = 1
    bv = ob.modifiers.new('bevel', 'BEVEL')
    bv.width = 0.003
    bv.segments = 2
    # the rim by name (its weight), not by angle: the band bends with the waist, and a fold over the angle limit was
    # bevelled in one frame and not in the next (864 / 872 vertices)
    bv.limit_method = 'WEIGHT'
    skin_to_suit(ob, suit, kd, rig, exclude=ARM_BONES)  # a belt never follows the hands resting next to it
    ob.modifiers.move(len(ob.modifiers) - 1, 0)  # armature first, then thickness
    return ob


def cap(name, radii, centre, mat, keep, rig, bone, thickness=0.01, rot=(0, 0, 0)):
    """A rigid shell: part of an ellipsoid (keep(x, y, z) on the unit sphere selects the part)."""
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=32, radius=1.0)
    drop = [f for f in bm.faces if not all(keep(v.co.x, v.co.y, v.co.z) for v in f.verts)]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bmesh.ops.scale(bm, vec=Vector(radii), verts=bm.verts)
    ob = _bmesh_object(name, bm, mat)
    so = ob.modifiers.new('thick', 'SOLIDIFY')
    so.thickness = thickness
    so.offset = -1
    bv = ob.modifiers.new('bevel', 'BEVEL')
    bv.width = thickness * 0.4
    bv.segments = 3
    bv.limit_method = 'ANGLE'
    ob.location = centre
    ob.rotation_euler = rot
    attach(ob, rig, bone)
    return ob


def radius_at(pts, centre, axis, window=0.02, maxr=0.14):
    """Largest distance of the suit surface from an axis through centre, near centre (ignores other limbs)."""
    best = 0.0
    for p in pts:
        d = p - centre
        s_ = d.dot(axis)
        if abs(s_) < window:
            r = (d - axis * s_).length
            if r < maxr:
                best = max(best, r)
    return best


def surface_line(pts, zones, keep, extreme, z0, z1, step=0.015, band=0.008):
    """Points along the suit surface: at each height, the point among `keep` that maximises `extreme`."""
    out = []
    z = z0
    while z <= z1:
        cand = [p for p, zn in zip(pts, zones) if abs(p.z - z) < band and keep(p, zn)]
        if cand:
            out.append(max(cand, key=extreme).copy())
        z += step
    # strong smoothing; strip() projects the points back onto the surface
    for _ in range(40):
        out = [out[0]] + [(out[i - 1] + out[i] * 2 + out[i + 1]) / 4 for i in range(1, len(out) - 1)] + [out[-1]]
    return out


ARM_BONES = ('clavicle', 'shoulder', 'upperarm', 'lowerarm', 'wrist', 'finger', 'metacarpal')


def strip(name, line, normal_of, width, lift, mat, suit, kd, rig, thickness=0.004, exclude=()):
    """A flat strip (strap, piping, zip) lying on the surface along `line`; deforms with the suit."""
    bm = bmesh.new()
    rows = []
    proj = []
    for p in line:
        q, i, _ = kd.find(p)
        n = suit.data.vertices[i].normal
        proj.append(p + n * (q - p).dot(n))  # onto the tangent plane of the nearest surface point
    line = proj
    for i, p in enumerate(line):
        t = (line[min(i + 1, len(line) - 1)] - line[max(i - 1, 0)]).normalized()
        n = normal_of(p)
        side = t.cross(n).normalized()
        c = p + n * lift
        rows.append((bm.verts.new(c - side * width / 2), bm.verts.new(c + side * width / 2)))
    for i in range(len(rows) - 1):
        a, b_ = rows[i]
        c, d = rows[i + 1]
        bm.faces.new((a, b_, d, c))
    ob = _bmesh_object(name, bm, mat)
    so = ob.modifiers.new('thick', 'SOLIDIFY')
    so.thickness = thickness
    so.offset = 1
    skin_to_suit(ob, suit, kd, rig, exclude)
    ob.modifiers.move(len(ob.modifiers) - 1, 0)
    return ob


def details(suit, rig, role, pts, kd):
    """Construction details: front closure, side piping, harness straps with buckles."""
    R = ROLES[role]
    zones = [zone_of_bone(_dominant(suit, v) or 'spine01') for v in suit.data.vertices]
    me = suit.data

    def normal_of(p):
        _, i, _ = kd.find(p)
        return me.vertices[i].normal.copy()

    b = rig.data.bones
    pelvis = b['spine05'].head_local
    neck = b['neck01'].head_local
    web = M.fabric('webbing', (0.03, 0.032, 0.034), scale=2.2)
    pipe = M.fabric('accent-' + role, R['accent'], scale=1.2)
    zip_ = M.rubber('zip', (0.02, 0.02, 0.022))
    out = []
    # front closure: centre line from the crotch to the collar
    line = surface_line(pts, zones, lambda p, zn: zn == 'torso' and abs(p.x) < 0.012, lambda p: -p.y, pelvis.z - 0.06, neck.z + 0.02)
    out.append(strip('Closure', line, normal_of, 0.022, 0.002, zip_, suit, kd, rig, 0.005, exclude=ARM_BONES))
    for s in 'LR':
        k = 1 if s == 'L' else -1
        # outer piping: torso side and outer leg
        # (torso side piping dropped: on a curved flank the extreme-point line wobbles visibly)
        knee = b[f'lowerleg01.{s}'].head_local
        line = surface_line(pts, zones, lambda p, zn, k=k: zn in ('thigh', 'shin') and p.x * k > 0, lambda p, k=k: p.x * k, b[f'foot.{s}'].head_local.z + 0.16, pelvis.z - 0.12)
        out.append(strip(f'PipingLeg{s}', line, normal_of, 0.012, 0.0015, pipe, suit, kd, rig))
        # harness strap over the chest, from the belt to the shoulder
        xs = 0.085 * k
        line = surface_line(pts, zones, lambda p, zn, xs=xs: zn == 'torso' and abs(p.x - xs) < 0.012 and p.y < 0, lambda p: -p.y, pelvis.z + 0.1, b[f'clavicle.{s}'].head_local.z + 0.02)
        out.append(strip(f'StrapFront{s}', line, normal_of, 0.038, 0.004, web, suit, kd, rig, 0.005, exclude=ARM_BONES[2:]))
        line = surface_line(pts, zones, lambda p, zn, xs=xs: zn == 'torso' and abs(p.x - xs) < 0.012 and p.y > 0, lambda p: p.y, pelvis.z + 0.1, b[f'clavicle.{s}'].head_local.z + 0.02)
        out.append(strip(f'StrapBack{s}', line, normal_of, 0.038, 0.004, web, suit, kd, rig, 0.005, exclude=ARM_BONES[2:]))
        # buckle on the chest strap
        mid = line[len(line) // 2]
        fl = surface_line(pts, zones, lambda p, zn, xs=xs: zn == 'torso' and abs(p.x - xs) < 0.012 and p.y < 0, lambda p: -p.y, pelvis.z + 0.3, pelvis.z + 0.32, step=0.01)
        if fl:
            bk = rounded_box(f'Buckle{s}', (0.05, 0.012, 0.035), fl[0] + Vector((0, -0.01, 0)), M.metal('buckle', (0.35, 0.36, 0.37), 0.35), bevel=0.004)
            attach(bk, rig, 'spine03')
            out.append(bk)
    return out


def head_centre(rig):
    h = rig.data.bones['head']
    return h.head_local.lerp(h.tail_local, 0.55) + Vector((0, -0.012, 0))


def palm_axis(rig, bone):
    """Rest-space direction the inside of the hand faces at `bone` (local -Z of the MakeHuman hand bones; checked
    by rendering the grip material in the hand lab)."""
    return -rig.data.bones[bone].matrix_local.to_3x3().col[2].normalized()  # verified on hand-lab renders


def _seg_dist(p, a, b):
    ab = b - a
    t = max(0.0, min(1.0, (p - a).dot(ab) / max(ab.length_squared, 1e-9)))
    return (p - (a + ab * t)).length


def glove(body, suit, rig, role, s):
    """Constructed glove (iteration 2): its own mesh cut from the body's hand, so fingers keep their separation;
    a 1.8 mm shell, a grip palm, reinforced fingertips, a raised knuckle guard (real geometry, not bump) and a
    gauntlet that rises over the sleeve. Weights come from the body, so it deforms with the hand rig."""
    R = ROLES[role]
    k = 1 if s == 'L' else -1
    g = body.copy()
    g.data = body.data.copy()
    g.name = f'Glove{s}'
    bpy.context.collection.objects.link(g)
    g.modifiers.clear()
    g.hide_render = g.hide_viewport = False
    bones = rig.data.bones
    wrist = bones[f'lowerarm02.{s}'].tail_local
    fore_dir = (bones[f'lowerarm02.{s}'].tail_local - bones[f'lowerarm01.{s}'].head_local).normalized()
    me = g.data
    keep = set()
    dom = {}
    for v in me.vertices:
        if v.co.x * k <= 0.05:
            continue
        b = _dominant(g, v) or ''
        dom[v.index] = b
        z = zone_of_bone(b)
        along = (v.co - wrist).dot(fore_dir)  # < 0: towards the elbow
        if z == 'hand' or (z == 'forearm' and along > -0.075):
            keep.add(v.index)
    bm = bmesh.new()
    bm.from_mesh(me)
    drop = [f for f in bm.faces if not all(v.index in keep for v in f.verts)]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(me)
    bm.free()
    sub = g.modifiers.new('sub', 'SUBSURF')
    sub.levels = 1
    bpy.context.view_layer.objects.active = g
    bpy.ops.object.modifier_apply(modifier='sub')
    me = g.data
    # fields on the rest mesh: palm side, fingertip, knuckle guard, gauntlet ramp
    mcp = [bones[f'finger{i}-1.{s}'].head_local for i in range(2, 6)]
    f_palm, f_tip, f_knuck, lift = [], [], [], []
    for v in me.vertices:
        b = _dominant(g, v) or f'lowerarm02.{s}'
        n = v.normal
        along = (v.co - wrist).dot(fore_dir)
        if zone_of_bone(b) == 'hand' and b.startswith(('finger', 'metacarpal', 'wrist')):
            ax = palm_axis(rig, b if not b.startswith('wrist') else f'metacarpal3.{s}')
            inside = n.dot(ax)
        else:
            inside = -1.0
        f_palm.append(inside - 0.3 if along > 0.01 else -1.0)
        if b.startswith('finger') and b.split('.')[0].endswith('-3'):
            bb = bones[b]
            t = (v.co - bb.head_local).dot((bb.tail_local - bb.head_local).normalized()) / bb.length
            f_tip.append(t - 0.3)
        else:
            f_tip.append(-1.0)
        d = min(_seg_dist(v.co, mcp[i], mcp[i + 1]) for i in range(3))
        back = -inside if inside > -1.0 else -1.0
        f_knuck.append(min(back - 0.35, 0.017 - d) if b.startswith(('finger', 'metacarpal')) else -1.0)
        # gauntlet: from 1.8 mm on the hand to over the sleeve (suit forearm inflation 20 mm + 4 mm)
        r = min(1.0, max(0.0, (-along - 0.005) / 0.03))
        lift.append(0.0018 + r * r * (3 - 2 * r) * 0.0235)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    for key, vals in (('palm', f_palm), ('tip', f_tip), ('knuck', f_knuck), ('lift', lift)):
        lay = bm.verts.layers.float.new(key)
        for v in bm.verts:
            v[lay] = vals[v.index]
    for key in ('knuck', 'tip', 'palm'):
        cut_iso(bm, key)
    L = {key: bm.verts.layers.float[key] for key in ('palm', 'tip', 'knuck', 'lift')}
    face_fields = [tuple(sum(v[L[key]] for v in f.verts) / len(f.verts) for key in ('palm', 'tip', 'knuck')) for f in bm.faces]
    lifts = [v[L['lift']] + (0.0022 if v[L['knuck']] > 0 else 0.0) + (0.0006 if v[L['tip']] > 0 else 0.0) for v in bm.verts]
    bm.to_mesh(me)
    bm.free()
    me.update()
    glove_col = tuple(c * 1.4 + 0.012 for c in R['rubber'])
    mats = [M.rubber(f'glove-{role}', glove_col), M.fabric(f'glove-grip-{role}', tuple(c * 0.8 for c in R['rubber']), scale=3.0),
            M.rubber(f'glove-tip-{role}', tuple(c * 0.75 for c in R['rubber'])), M.painted('knuckle-guard', (0.055, 0.057, 0.06), rough=0.42)]
    for m in mats:
        me.materials.append(m)
    for p, (fp, ft, fk) in zip(me.polygons, face_fields):
        p.material_index = 3 if fk > 0 else 2 if ft > 0 else 1 if fp > 0 else 0
        p.use_smooth = True
    vg = g.vertex_groups.new(name='fae_glove_lift')
    for i, w in enumerate(lifts):
        vg.add([i], min(1.0, w / 0.03), 'REPLACE')
    d = g.modifiers.new('lift', 'DISPLACE')
    d.direction = 'NORMAL'
    d.mid_level = 0.0
    d.strength = 0.03
    d.vertex_group = 'fae_glove_lift'
    a = g.modifiers.new('Armature', 'ARMATURE')
    a.object = rig
    a.use_deform_preserve_volume = True
    sm = g.modifiers.new('smooth', 'SUBSURF')
    sm.levels = 0
    sm.render_levels = 1
    g.parent = rig
    return g


def remove_hands(suit, rig):
    """Iteration 2: the sleeve ends 5 cm before the wrist, under the glove's gauntlet (which reaches its full
    over-sleeve height 3.5 cm before the wrist), so the cut edge is never visible; the gloves replace the hand zone."""
    me = suit.data
    bones = rig.data.bones
    cut = set()
    for v in me.vertices:
        z = zone_of_bone(_dominant(suit, v) or '')
        if z == 'hand':
            cut.add(v.index)
        elif z == 'forearm':
            s = 'L' if v.co.x > 0 else 'R'
            wrist = bones[f'lowerarm02.{s}'].tail_local
            ax = (wrist - bones[f'lowerarm01.{s}'].head_local).normalized()
            if (v.co - wrist).dot(ax) > -0.05:
                cut.add(v.index)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if any(v.index in cut for v in f.verts)], context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(me)
    bm.free()
    me.update()


def dress(rig, body, role, variant=None, marking=None):
    suit, zones = build_suit(body, rig, role)
    gloves = []
    if ITER >= 2:
        remove_hands(suit, rig)
        gloves = [glove(body, suit, rig, role, s) for s in 'LR']
    if ITER >= 2:
        parts = gloves + helmet2(rig, role, head_centre(rig), variant or ROLES[role]['helmet'])
    else:
        parts = helmet(rig, role, head_centre(rig))
    parts += modules(rig, suit, role, marking)
    pts, kd = surface(suit)
    parts += details(suit, rig, role, pts, kd)
    return suit, parts
