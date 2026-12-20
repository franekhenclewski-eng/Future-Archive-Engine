"""O5 skinning evaluation (internal Stage 2 Part V, global stage 3). Read-only: it measures a dressed character and
saves nothing.

    blender -b <appearance dir>/dressed.blend --python skinning_compare.py -- <out.json>

Cycles deforms with dual quaternions and every weight; Three.js with linear skinning and 4 influences. This script
estimates what dual-quaternion skinning in Three.js would leave over, without implementing it: for the body and each
garment, in every pose of the appearance check (bind excluded), it compares against the production deformation
(dual quaternions, the object's own weights):

- `dqs4`: dual quaternions with the 4 largest weights, renormalised (what a 4-influence GPU DQS would draw);
- `lbs4`: linear skinning with the 4 largest weights (what Three.js draws today);
- `lbsAll`: linear skinning with every weight (separates the truncation from the blending).

Reports per object and pose: p99 and max vertex distance in mm, and the evaluation time of each variant in Blender
(CPU; not a GPU cost). Garment weights are already at most 4 influences (appearance_gen top4), so for garments
`dqs4` equals production and only the blending differs.
"""
import sys, os, json, time
import bpy, numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import body_gen as bg
import identity_asset as ia

bg.ia = ia
out = sys.argv[sys.argv.index('--') + 1]
rig = bpy.data.objects['GenBodyRig']
body = bpy.data.objects['GenBody']
report = json.load(open(os.path.join(os.path.dirname(bpy.data.filepath), 'appearance.json')))
garments = [bpy.data.objects[f'App_{k}'] for k, v in report['items'].items() if v.get('kind') == 'garment' and f'App_{k}' in bpy.data.objects]
for m in body.modifiers:
    if m.type == 'MASK':
        m.show_viewport = m.show_render = False   # every vertex, so the variants line up index by index
bones = set(rig.data.bones.keys())


def truncated(o):
    """A copy of `o` whose bone weights keep the 4 largest per vertex, renormalised."""
    c = o.copy()
    c.data = o.data.copy()
    bpy.context.scene.collection.objects.link(c)
    gi = {g.index: g.name for g in c.vertex_groups}
    for v in c.data.vertices:
        ws = sorted(((g.weight, gi[g.group]) for g in v.groups if gi[g.group] in bones), reverse=True)
        keep, drop = ws[:4], ws[4:]
        tot = sum(w for w, _ in keep) or 1.0
        for _, n in drop:
            c.vertex_groups[n].remove([v.index])
        for w, n in keep:
            c.vertex_groups[n].add([v.index], w / tot, 'REPLACE')
    return c


def arm(o):
    return next(m for m in o.modifiers if m.type == 'ARMATURE')


def positions(o):
    t = time.perf_counter()
    bpy.context.view_layer.update()
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = e.to_mesh()
    P = np.array([tuple(v.co) for v in m.vertices])
    e.to_mesh_clear()
    return P, time.perf_counter() - t


def stats(a, b):
    d = np.linalg.norm(a - b, axis=1) * 1000
    return {'p99Mm': round(float(np.percentile(d, 99)), 2), 'maxMm': round(float(d.max()), 2), 'over2MmPct': round(float((d > 2).mean() * 100), 2)}


objs = [body] + garments
copies = {o.name: truncated(o) for o in objs}
poses = {'stand': bg.pose_stand, 'walk': bg.pose_walk, 'sit': bg.pose_sit, 'reach': bg.pose_reach, 'overhead': bg.pose_overhead, 'P0': bg.reference_pose}
res = {'character': report['id'], 'garments': [g.name[4:] for g in garments], 'objects': {}}
for o in objs:
    c = copies[o.name]
    r = {'vertices': len(o.data.vertices), 'maxInfluences': max((sum(1 for g in v.groups) for v in o.data.vertices), default=0), 'poses': {}, 'seconds': {}}
    secs = {'dqsAll': 0.0, 'dqs4': 0.0, 'lbs4': 0.0, 'lbsAll': 0.0}
    for pn, fn in poses.items():
        ia.pose.reset(rig)
        fn(rig)
        bpy.context.view_layer.update()
        arm(o).use_deform_preserve_volume = True
        ref, t = positions(o); secs['dqsAll'] += t
        arm(c).use_deform_preserve_volume = True
        d4, t = positions(c); secs['dqs4'] += t
        arm(c).use_deform_preserve_volume = False
        l4, t = positions(c); secs['lbs4'] += t
        arm(o).use_deform_preserve_volume = False
        la, t = positions(o); secs['lbsAll'] += t
        arm(o).use_deform_preserve_volume = True
        r['poses'][pn] = {'dqs4': stats(d4, ref), 'lbs4': stats(l4, ref), 'lbsAll': stats(la, ref)}
        print('FAE_SKIN', o.name, pn, json.dumps(r['poses'][pn]), flush=True)
    r['seconds'] = {k: round(v, 3) for k, v in secs.items()}
    res['objects'][o.name] = r
ia.pose.reset(rig)
json.dump(res, open(out, 'w'), indent=1)
