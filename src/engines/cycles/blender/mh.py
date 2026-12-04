"""
MakeHuman (CC0 assets) → Blender body + armature, without the MakeHuman application (AGPL code is not used).

Reads the base mesh, applies shape targets (per-vertex deltas) with weights, builds the default 163-bone skeleton
from its joint helper vertices and binds the mesh with the published skin weights. Helper geometry is removed.

All inputs live in assets/cache/makehuman (fetched by scripts/fetch-makehuman.sh, sha256-pinned).
Units: the base mesh is in decimetres, Y up, facing +Z; Blender gets metres, Z up, facing -Y.
"""
import json
import os

import bpy
from mathutils import Vector

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..'))
ROOT = os.environ.get('FAE_MAKEHUMAN_DIR') or os.path.join(REPO, 'assets', 'cache', 'makehuman')


def _to_blender(x, y, z):
    return (x * 0.1, -z * 0.1, y * 0.1)


def read_obj(path):
    verts, uvs, faces, groups = [], [], [], []
    group = None
    with open(path) as f:
        for line in f:
            if line.startswith('v '):
                _, x, y, z = line.split()[:4]
                verts.append([float(x), float(y), float(z)])
            elif line.startswith('vt '):
                _, u, v = line.split()[:3]
                uvs.append((float(u), float(v)))
            elif line.startswith('g '):
                group = line.split()[1]
            elif line.startswith('f '):
                idx = [p.split('/') for p in line.split()[1:]]
                faces.append(([int(i[0]) - 1 for i in idx], [int(i[1]) - 1 if len(i) > 1 and i[1] else -1 for i in idx]))
                groups.append(group)
    return verts, uvs, faces, groups


def read_target(path):
    out = []
    with open(path) as f:
        for line in f:
            if line[0].isdigit():
                i, dx, dy, dz = line.split()
                out.append((int(i), float(dx), float(dy), float(dz)))
    return out


def macro_weights(gender=0.5, muscle=0.5, weight=0.5, height=0.5, proportions=0.5, ethnic=(1 / 3, 1 / 3, 1 / 3)):
    """Target file → weight, following MakeHuman's macro modifier rules for a young adult (age 25)."""
    w = {}
    sexes = {'female': 1 - gender, 'male': gender}
    for (e, ew) in zip(('african', 'asian', 'caucasian'), ethnic):
        for s, sw in sexes.items():
            w[f'{e}-{s}-young'] = ew * sw
    for s, sw in sexes.items():
        if muscle > 0.5:
            w[f'universal-{s}-young-maxmuscle-averageweight'] = sw * (muscle - 0.5) * 2
        if weight < 0.5:
            w[f'universal-{s}-young-averagemuscle-minweight'] = sw * (0.5 - weight) * 2
        if height > 0.5:
            w[f'{s}-young-averagemuscle-averageweight-maxheight'] = sw * (height - 0.5) * 2
        elif height < 0.5:
            w[f'{s}-young-averagemuscle-averageweight-minheight'] = sw * (0.5 - height) * 2
        w[f'{s}-young-averagemuscle-averageweight-idealproportions'] = sw * proportions
    return {k: v for k, v in w.items() if v > 1e-4}


def build(name='Body', target_height=None, **macro):
    """Body mesh + 163-bone rig from the macro parameters. With `target_height` (metres) the morphed body is scaled
    uniformly to that standing height *before* the skeleton is fitted, so rig, weights and costume all see one
    consistent size (the identity's height is shared with the Three.js backend)."""
    verts, uvs, faces, groups = read_obj(os.path.join(ROOT, 'base.obj'))
    for t, tw in macro_weights(**macro).items():
        for i, dx, dy, dz in read_target(os.path.join(ROOT, 'targets', t + '.target')):
            v = verts[i]
            v[0] += dx * tw
            v[1] += dy * tw
            v[2] += dz * tw
    if target_height:
        body_ids = {i for k, g in enumerate(groups) if g == 'body' for i in faces[k][0]}
        ys = [verts[i][1] for i in body_ids]
        k = target_height / ((max(ys) - min(ys)) * 0.1)
        for v in verts:
            v[0] *= k
            v[1] *= k
            v[2] *= k

    skel = json.load(open(os.path.join(ROOT, 'default.mhskel')))
    weights = json.load(open(os.path.join(ROOT, 'default_weights.mhw')))['weights']

    def joint(nm):
        ids = skel['joints'][nm]
        p = Vector((0, 0, 0))
        for i in ids:
            p += Vector(_to_blender(*verts[i]))
        return p / len(ids)

    # keep only the body surface
    keep = [k for k, g in enumerate(groups) if g == 'body']
    used = sorted({i for k in keep for i in faces[k][0]})
    remap = {old: new for new, old in enumerate(used)}
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([_to_blender(*verts[i]) for i in used], [], [[remap[i] for i in faces[k][0]] for k in keep])
    uv = mesh.uv_layers.new(name='UVMap')
    loop = 0
    for k in keep:
        for t in faces[k][1]:
            uv.data[loop].uv = uvs[t] if t >= 0 else (0, 0)
            loop += 1
    mesh.validate()
    for p in mesh.polygons:
        p.use_smooth = True
    body = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(body)

    # armature from the joint helpers
    arm_data = bpy.data.armatures.new(name + 'Rig')
    rig = bpy.data.objects.new(name + 'Rig', arm_data)
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    ebs = {}
    for bn, b in skel['bones'].items():
        eb = arm_data.edit_bones.new(bn)
        eb.head = joint(b['head'])
        eb.tail = joint(b['tail'])
        if (eb.tail - eb.head).length < 1e-4:
            eb.tail = eb.head + Vector((0, 0, 0.01))
        plane = skel['planes'].get(b['rotation_plane'])
        if plane:
            a, c, d = (joint(x) for x in plane)
            n = (c - a).cross(d - c)
            if n.length > 1e-6:
                eb.align_roll(n.normalized())
        ebs[bn] = eb
    for bn, b in skel['bones'].items():
        if b['parent']:
            ebs[bn].parent = ebs[b['parent']]
            ebs[bn].use_connect = False
    bpy.ops.object.mode_set(mode='OBJECT')

    for bn, vw in weights.items():
        vg = body.vertex_groups.new(name=bn)
        for i, w in vw:
            if i in remap:
                vg.add([remap[i]], w, 'REPLACE')
    body.parent = rig
    mod = body.modifiers.new('Armature', 'ARMATURE')
    mod.object = rig
    mod.use_deform_preserve_volume = True
    return rig, body


def height_of(body):
    zs = [(body.matrix_world @ v.co).z for v in body.data.vertices]
    return max(zs) - min(zs)
