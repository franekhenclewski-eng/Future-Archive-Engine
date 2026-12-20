"""C5 hand-contact diagnostic (internal Stage 2 Part V, global stage 3). Read-only: it measures a dressed character and
saves nothing.

Run on a dressed character produced by appearance_gen (its dressed.blend):

    blender -b <appearance dir>/dressed.blend --python c5_hand_contact.py -- <out.json> [degrees ...]

It answers one question: where does the P0 hand penetration come from? For each pose it reports, counted against
the bind pose (so wrists that already sit under a cuff in bind are not counted):

- hand skin vertices newly inside a garment, and their depth;
- hand skin vertices inside the trunk/leg skin (the hand going into the thigh itself, garment or not);
- forearm skin vertices outside the sleeve that covers them in bind (the cuff pierced by the forearm); a bare forearm
  (short sleeve) is not counted.

Depths beyond 4 cm are not counted: at that distance the nearest-surface sign test is not reliable.

Poses: bind, stand (body_gen.pose_stand), P0 (identity_asset.reference_pose), P0 without its forearm twist, and P0
with the upper arms turned outward by each requested angle. The P0 variants are experiments on a copy in memory;
P0 itself is not changed by this script.

The signed distance is to the nearest garment surface (all garments of the outfit together) within 8 cm, so a
vertex between two layers can be counted against the inner one; the bind baseline removes the static cases.
"""
import sys, os, json
import bpy, numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import body_gen as bg
import identity_asset as ia

bg.ia = ia
args = sys.argv[sys.argv.index('--') + 1:]
out = args[0]
angles = [float(a) for a in args[1:]] or [3.0, 6.0, 9.0, 12.0]
EPS, FAR = 0.0015, 0.04

rig = bpy.data.objects['GenBodyRig']
body = bpy.data.objects['GenBody']
report = json.load(open(os.path.join(os.path.dirname(bpy.data.filepath), 'appearance.json')))
garments = [bpy.data.objects[f'App_{k}'] for k, v in report['items'].items() if v.get('kind') == 'garment' and f'App_{k}' in bpy.data.objects]
# the mask hides covered skin in the evaluated mesh; the measurement needs every skin vertex
for m in body.modifiers:
    if m.type == 'MASK':
        m.show_viewport = m.show_render = False

names = {g.index: g.name for g in body.vertex_groups}
dom = [names.get(max(v.groups, key=lambda g: g.weight).group, '') if len(v.groups) else '' for v in body.data.vertices]
HAND = np.array([d.startswith(('finger', 'metacarpal', 'wrist')) for d in dom])
ARM = HAND | np.array([d.startswith(('lowerarm', 'upperarm', 'clavicle', 'shoulder')) for d in dom])
FORE = np.array([d.startswith('lowerarm') for d in dom])


def evaluated(o):
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = e.to_mesh()
    V = np.array([tuple(o.matrix_world @ v.co) for v in m.vertices])
    F = [tuple(p.vertices) for p in m.polygons]
    e.to_mesh_clear()
    return V, F


def signed(bvh, P, r=0.08):
    d = np.full(len(P), np.nan)
    for i, p in enumerate(P):
        loc, n, _, dist = bvh.find_nearest(Vector(p), r)
        if loc is not None:
            d[i] = dist if (Vector(p) - loc).dot(n) >= 0 else -dist
    return d


def measure():
    bpy.context.view_layer.update()
    BV, BF = evaluated(body)
    gv, gf, off = [], [], 0
    for g in garments:
        V, F = evaluated(g)
        gv.append(V)
        gf += [tuple(i + off for i in f) for f in F]
        off += len(V)
    gb = BVHTree.FromPolygons([tuple(map(float, v)) for v in np.concatenate(gv)], gf)
    trunk = BVHTree.FromPolygons([tuple(map(float, v)) for v in BV], [f for f in BF if not any(ARM[i] for i in f)])
    hi, fi = np.nonzero(HAND)[0], np.nonzero(FORE)[0]
    return {'hg': signed(gb, BV[hi]), 'hs': signed(trunk, BV[hi]), 'fo': signed(gb, BV[fi])}


def mm(x):
    return round(float(x) * 1000, 1)


def summary(m, base):
    newin = (m['hg'] < -EPS) & (m['hg'] > -FAR) & ~base['hin']
    dep = -m['hg'][newin]
    skin = (m['hs'] < -EPS) & (m['hs'] > -FAR) & ~base['sin']
    # only forearm skin that a sleeve covers in bind can come out through a cuff; bare forearms are not counted
    fout = (m['fo'] > EPS) & (m['fo'] < FAR) & base['sleeved']
    w = rig.matrix_world @ rig.pose.bones['wrist.L'].head
    sh = rig.matrix_world @ rig.pose.bones['upperarm01.L'].head
    return {
        'handNewlyInsideGarment': int(newin.sum()),
        'depthP90Mm': mm(np.percentile(dep, 90)) if len(dep) else 0.0,
        'depthMaxMm': mm(dep.max()) if len(dep) else 0.0,
        'handInsideSkin': int(np.nansum(skin)),
        'handSkinP90Mm': mm(np.percentile(-m['hs'][skin], 90)) if skin.any() else 0.0,
        'forearmOutsideSleeve': int(np.nansum(fout)),
        'forearmOutsideMaxMm': mm(np.nanmax(m['fo'][fout])) if fout.any() else 0.0,
        'wristX': round(abs(w.x), 3),
        'shoulderX': round(abs(sh.x), 3),
    }


def p0_abducted(k):
    def f(r):
        ia.reference_pose(r)
        for s, sign in (('L', -1.0), ('R', 1.0)):
            ia.pose.rot(r, f'upperarm01.{s}', (0, 1, 0), sign * k)   # about the front axis, wrist away from the body
    return f


def p0_no_twist(r):
    ia.pose.reset(r)
    for s in 'LR':
        for b in ('upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02', 'wrist'):
            ia.pose.aim(r, f'{b}.{s}', (0, 0, -1))


ia.pose.reset(rig)
b = measure()
base = {'hin': (b['hg'] < -EPS) & (b['hg'] > -FAR), 'sin': b['hs'] < -EPS, 'sleeved': b['fo'] < -EPS}
poses = [('bind', ia.pose.reset), ('stand', lambda r: (ia.pose.reset(r), bg.pose_stand(r))), ('P0', ia.reference_pose),
         ('P0 without forearm twist', p0_no_twist)] + [(f'P0 + upper arms out {k:g} deg', p0_abducted(k)) for k in angles]
res = {'character': report['id'], 'garments': [g.name[4:] for g in garments], 'handVertices': int(HAND.sum()),
       'forearmVertices': int(FORE.sum()), 'baseline': {'handInsideGarmentInBind': int(base['hin'].sum()),
                                                        'forearmVerticesSleevedInBind': int(base['sleeved'].sum())}, 'poses': {}}
for name, fn in poses:
    ia.pose.reset(rig)
    fn(rig)
    res['poses'][name] = summary(measure(), base)
    print('FAE_C5', name, json.dumps(res['poses'][name]), flush=True)
ia.pose.reset(rig)
json.dump(res, open(out, 'w'), indent=1)
