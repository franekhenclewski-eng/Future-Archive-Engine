"""C5 sleeve-contact diagnostic (internal Stage 2 Part V, F3; global stage 3). Read-only: it measures a dressed
character and saves nothing.

    blender -b <appearance dir>/dressed.blend --python c5_sleeve_contact.py -- <out.json> [stand|walk|present]

C5 (appearance_gen, step 4) counts a covered skin vertex as poking through when its signed distance to the *nearest*
surface of the garment is above pokeTolerance. That definition is unchanged and stays authoritative. This script asks
why the remaining failures happen at the upper arm in stand and walk, by measuring each counted vertex three ways:

- nearest: the C5 measure itself (re-computed here over all covered skin, hidden included);
- own cover: the vertex against the posed garment point it lay under in bind (same face, same barycentric), along
  that point's posed normal. Positive = the skin has left the patch of cloth that covered it;
- weights: the L1 difference between the skin weights of the vertex and the garment weights at that garment point
  (a weight-transfer defect shows as a large difference on visible skin);
- garmentVertsInsideSkin: garment vertices inside the posed skin (cloth sunk into the body: the torso panel into an
  arm hanging against it).

A vertex counted by nearest but not by own cover is under its own cloth and is counted because another sheet of the
same garment came closer from the outside (sheets interpenetrating). See docs/character-system/C5_SLEEVE_CONTACT.md.
"""
import sys, os, json
import bpy, numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..'))
sys.path.insert(0, REPO + '/character/generation/blender')
sys.path.insert(0, REPO + '/cycles/blender')
import body_gen as bg
import identity_asset as ia
bg.ia = ia
args = sys.argv[sys.argv.index('--') + 1:]
out = args[0]
pose = args[1] if len(args) > 1 else 'stand'
TOL, LAT = 0.002, 0.002

rig = bpy.data.objects['GenBodyRig']
body = bpy.data.objects['GenBody']
rep = json.load(open(os.path.join(os.path.dirname(bpy.data.filepath), 'appearance.json')))
for m in body.modifiers:
    if m.type == 'MASK':
        m.show_viewport = m.show_render = False
bnames = {g.index: g.name for g in body.vertex_groups}


def weights(o):
    names = {g.index: g.name for g in o.vertex_groups}
    W = []
    for v in o.data.vertices:
        W.append({names[g.group]: g.weight for g in v.groups if g.weight > 1e-4})
    return W


def ev(o):
    bpy.context.view_layer.update()
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = e.to_mesh()
    V = np.array([tuple(v.co) for v in m.vertices])
    e.to_mesh_clear()
    return V


def tris(F):
    T = []
    for f in F:
        for i in range(1, len(f) - 1):
            T.append((f[0], f[i], f[i + 1]))
    return T


def bary(P, tri, x):
    A, B, C = P[tri[0]], P[tri[1]], P[tri[2]]
    v0, v1, v2 = B - A, C - A, x - A
    d00, d01, d11, d20, d21 = v0 @ v0, v0 @ v1, v1 @ v1, v2 @ v0, v2 @ v1
    den = d00 * d11 - d01 * d01
    if abs(den) < 1e-18:
        return np.array([1.0, 0, 0])
    v = (d11 * d20 - d01 * d21) / den
    w = (d00 * d21 - d01 * d20) / den
    return np.clip(np.array([1 - v - w, v, w]), 0, 1)


def signed(tree, X):
    d = np.zeros(len(X)); lat = np.zeros(len(X)); idx = np.zeros(len(X), int); loc_ = np.zeros((len(X), 3))
    for i, x in enumerate(X):
        loc, n, k, dist = tree.find_nearest(Vector(x))
        v = Vector(x) - loc
        a = v.dot(n)
        d[i] = dist if a >= 0 else -dist
        lat[i] = (v - n * a).length
        idx[i] = k; loc_[i] = loc
    return d, lat, idx, loc_


WB = weights(body)
dom = [max(w, key=w.get) if w else '-' for w in WB]
res = {'pose': pose, 'items': {}}
ia.pose.reset(rig)
PB0 = ev(body)
G = {}
for k, v in rep['items'].items():
    if v.get('kind') != 'garment' or f'App_{k}' not in bpy.data.objects:
        continue
    o = bpy.data.objects[f'App_{k}']
    F = [tuple(p.vertices) for p in o.data.polygons]
    G[k] = {'o': o, 'F': F, 'T': tris(F), 'W': weights(o), 'P0': ev(o)}
# boundary (hem) vertices of each garment
for k, g in G.items():
    from collections import Counter
    ec = Counter()
    for f in g['F']:
        for i in range(len(f)):
            ec[tuple(sorted((f[i], f[(i + 1) % len(f)])))] += 1
    bv = sorted({a for e, c in ec.items() if c == 1 for a in e})
    g['hem'] = np.array(bv, int)

if pose == 'stand':
    bg.pose_stand(rig)
elif pose == 'walk':
    bg.pose_walk(rig)
elif pose == 'present':
    bg.reference_pose(rig)
PB1 = ev(body)
for k, g in G.items():
    g['P1'] = ev(g['o'])
    T = g['T']
    t0 = BVHTree.FromPolygons([tuple(x) for x in g['P0']], T, all_triangles=True, epsilon=0.0)
    d0, lat0, i0, loc0 = signed(t0, PB0)
    cover = np.nonzero((d0 < 0) & (d0 > -0.04) & (lat0 <= LAT))[0]
    t1 = BVHTree.FromPolygons([tuple(x) for x in g['P1']], T, all_triangles=True, epsilon=0.0)
    d1, _, _, _ = signed(t1, PB1[cover])
    pk = cover[d1 > TOL]
    # correspondence check: each covered vertex against the posed garment point it lay under in bind (same face,
    # same barycentric), along that point's posed normal
    own = np.zeros(len(cover))
    for j, v in enumerate(cover):
        tri = T[i0[v]]
        b = bary(g['P0'], tri, loc0[v])
        A, Bq, C = g['P1'][tri[0]], g['P1'][tri[1]], g['P1'][tri[2]]
        n1 = np.cross(Bq - A, C - A); n1 /= (np.linalg.norm(n1) + 1e-12)
        A0, B0q, C0 = g['P0'][tri[0]], g['P0'][tri[1]], g['P0'][tri[2]]
        n0 = np.cross(B0q - A0, C0 - A0); n0 /= (np.linalg.norm(n0) + 1e-12)
        if (PB0[v] - loc0[v]) @ n0 > 0:  # face wound inwards: flip so the skin is on the negative side in bind
            n1 = -n1
        gp1 = b[0] * A + b[1] * Bq + b[2] * C
        own[j] = (PB1[v] - gp1) @ n1
    ownpk = cover[own > TOL]
    # the garment's own sheets crossing: sleeve-weighted garment vertices inside the skin
    tb = BVHTree.FromPolygons([tuple(x) for x in PB1], tris([tuple(p.vertices) for p in body.data.polygons]), all_triangles=True, epsilon=0.0)
    dg, _, _, _ = signed(tb, g['P1'])
    gin = int(((dg < -0.001) & (dg > -0.04)).sum())
    rows = []
    hemP0 = g['P0'][g['hem']] if len(g['hem']) else np.zeros((0, 3))
    for j, v in enumerate(pk):
        tri = T[i0[v]]
        b = bary(g['P0'], tri, loc0[v])
        gp1 = sum(b[q] * g['P1'][tri[q]] for q in range(3))
        # garment weights at that point
        gw = {}
        for q in range(3):
            for n, w in g['W'][tri[q]].items():
                gw[n] = gw.get(n, 0) + b[q] * w
        bw = WB[v]
        keys = set(gw) | set(bw)
        l1 = sum(abs(gw.get(n, 0) - bw.get(n, 0)) for n in keys)
        rel = (PB1[v] - PB0[v]) - (gp1 - loc0[v])
        hemd = float(np.min(np.linalg.norm(hemP0 - loc0[v], axis=1))) if len(hemP0) else -1
        rows.append({'v': int(v), 'dom': dom[v], 'bindDepthMm': round(-d0[v] * 1000, 2), 'pokeMm': round(float(d1[np.nonzero(cover == v)[0][0]]) * 1000, 2),
                     'hemDistMm': round(hemd * 1000, 1), 'weightL1': round(l1, 3), 'relMoveMm': round(float(np.linalg.norm(rel)) * 1000, 2),
                     'garmentTop': sorted(gw.items(), key=lambda t: -t[1])[:3], 'bodyTop': sorted(bw.items(), key=lambda t: -t[1])[:3]})
    # also: overall statistic of weight mismatch on covered upper-arm skin
    ua = [v for v in cover if dom[v].startswith('upperarm')]
    l1s = []
    for v in ua:
        tri = T[i0[v]]; b = bary(g['P0'], tri, loc0[v]); gw = {}
        for q in range(3):
            for n, w in g['W'][tri[q]].items():
                gw[n] = gw.get(n, 0) + b[q] * w
        keys = set(gw) | set(WB[v]); l1s.append(sum(abs(gw.get(n, 0) - WB[v].get(n, 0)) for n in keys))
    res['items'][k] = {'covered': int(len(cover)), 'poke': int(len(pk)), 'ownCoverPoke': int(len(ownpk)), 'ownCoverPokeMaxMm': round(float(own.max())*1000,2), 'ownCoverPokeRegions': {d: sum(1 for v in ownpk if dom[v]==d) for d in set(dom[v] for v in ownpk)}, 'garmentVertsInsideSkin': gin, 'nearestPokeAlsoOwn': int(np.isin(pk, ownpk).sum()), 'rows': rows,
                       'upperarmCovered': len(ua), 'upperarmWeightL1': {'mean': round(float(np.mean(l1s)), 3) if l1s else None, 'p90': round(float(np.percentile(l1s, 90)), 3) if l1s else None},
                       'upperarmBindDepthMm': {'p10': round(float(np.percentile(-d0[ua], 10)) * 1000, 2) if ua else None, 'min': round(float(np.min(-d0[ua])) * 1000, 2) if ua else None}}
json.dump(res, open(out, 'w'), indent=1)
print('DONE', out)
