"""
Upper-body export for the hair colliders of the character detail engine (Stage III Part V, hair; validation only;
global stage 4).

    blender -b --factory-startup <dressed.blend> --python body_export.py -- x <out.json>

Opens a dressed character read-only (nothing is saved), resets the pose to the rest pose (as head_export.py does for
its neutral state) and writes the surface the hair rests on: the evaluated, posed meshes of the skin (GenBody, with its
clothes mask as rendered) and of everything worn on the body (App_ garments, Eq_ body equipment), in a band from
BAND_BELOW below to BAND_ABOVE above the head of neck01, in world coordinates (metres, Z up, the character faces -Y).
An item of equipment that reaches into the band is written whole (1.1.0): it is a small closed solid of large faces, and
the band left of a backpack its top alone, a sheet in the air behind the shoulders.
Left out: hair cards (App_ hair items), shoes, the head parts (Gen_*: eyes, teeth, tongue, brows, lashes) and the
helmet shell and visor (the hair containers come from the head export).

Also written: the rest frames (head, tail, world matrix row-major 4 x 4) of the bones the torso collider and the
dynamics use, and `ground`, the lowest bind-pose vertex of GenBody (as the motion rig fixture defines it).

The TypeScript side (hair/torso.ts) turns the meshes into a radial surface in the hair head frame (torso collider).

Schema fae.character-detail.body-export/1. Exit 1 on failure (prefix FAE_BX_ERROR).
"""
import json
import os
import sys
import time
import traceback

import bpy

BODY_EXPORT_VERSION = '1.1.0'
SCHEMA = 'fae.character-detail.body-export/1'
BAND_BELOW = 0.40
BAND_ABOVE = 0.06
BONES = ('head', 'neck01', 'neck02', 'neck03', 'spine01', 'spine02', 'spine03', 'spine04', 'spine05', 'clavicle.L', 'clavicle.R',
         'shoulder01.L', 'shoulder01.R', 'upperarm01.L', 'upperarm01.R')
HAIR_IDS = ('short01', 'short02', 'short03', 'short04', 'bob01', 'bob02', 'ponytail01', 'afro01', 'long01', 'braid01')
NOT_BODY = ('shoes', 'boots', 'helmet_shell', 'helmet_visor')


def log(*a):
    print('FAE_BX', *a, flush=True)


def kind_of(o):
    """skin, garment or equipment for the meshes the hair rests on; None for everything else."""
    if o.type != 'MESH' or o.hide_render:
        return None
    if o.name == 'GenBody':
        return 'skin'
    if any(k in o.name for k in NOT_BODY):
        return None
    if o.name.startswith('App_'):
        return None if o.name[4:] in HAIR_IDS else 'garment'
    if o.name.startswith('Eq_'):
        return 'equipment'
    return None


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    out_path = argv[1]
    t0 = time.time()
    rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    for pb in rig.pose.bones:
        pb.rotation_mode = 'XYZ'
        pb.rotation_euler = (0, 0, 0)
        pb.location = (0, 0, 0)
        pb.scale = (1, 1, 1)
    bpy.context.view_layer.update()
    MW = rig.matrix_world

    def frame(name):
        pb = rig.pose.bones[name]
        M = MW @ pb.matrix
        return {'head': [round(x, 6) for x in (MW @ pb.head)], 'tail': [round(x, 6) for x in (MW @ pb.tail)],
                'matrix': [round(M[r][c], 7) for r in range(4) for c in range(4)]}

    bones = {b: frame(b) for b in BONES if b in rig.pose.bones}
    if 'neck01' not in bones or 'head' not in bones:
        raise RuntimeError('the rig has no neck01 or head bone')
    neck_z = bones['neck01']['head'][2]
    lo, hi = neck_z - BAND_BELOW, neck_z + BAND_ABOVE
    body = bpy.data.objects['GenBody']
    ground = min((body.matrix_world @ v.co).z for v in body.data.vertices)
    dg = bpy.context.evaluated_depsgraph_get()
    objs = {}
    for o in bpy.data.objects:
        kind = kind_of(o)
        if not kind:
            continue
        e = o.evaluated_get(dg)
        m = e.to_mesh()
        W = e.matrix_world
        keep = {}
        P = []
        at = [W @ v.co for v in m.vertices]
        whole = kind == 'equipment' and min(p.z for p in at) < hi and max(p.z for p in at) > lo
        for v, p in zip(m.vertices, at):
            if whole or lo < p.z < hi:
                keep[v.index] = len(P) // 3
                P.extend((round(p.x, 6), round(p.y, 6), round(p.z, 6)))
        m.calc_loop_triangles()
        T = []
        for t in m.loop_triangles:
            a, b, c = t.vertices
            if a in keep and b in keep and c in keep:
                T.extend((keep[a], keep[b], keep[c]))
        e.to_mesh_clear()
        if T:
            objs[o.name] = {'kind': kind, 'positions': P, 'triangles': T}
    out = {
        'schema': SCHEMA,
        'exporter': BODY_EXPORT_VERSION,
        'blender': bpy.app.version_string,
        'source': os.path.abspath(bpy.data.filepath),
        'band': {'below': BAND_BELOW, 'above': BAND_ABOVE, 'neckZ': round(neck_z, 6)},
        'ground': round(ground, 6),
        'bones': bones,
        'objects': objs,
        'seconds': round(time.time() - t0, 1),
    }
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    tmp = out_path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(out, f, separators=(',', ':'))
    os.replace(tmp, out_path)
    log('wrote', out_path, {k: len(v['triangles']) // 3 for k, v in objs.items()}, round(time.time() - t0, 1), 's')


try:
    main()
except Exception:
    traceback.print_exc()
    print('FAE_BX_ERROR', flush=True)
    sys.exit(1)
