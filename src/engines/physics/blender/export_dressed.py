"""Export a dressed character in its reference poses for the physics engine (Stage III Part II, global stage 4).
Read-only: the .blend is not saved.

    blender -b <appearance dir>/dressed.blend --python export_dressed.py -- <out.json>
    blender -b --python export_dressed.py -- <appearance dir>/dressed.blend <out.json>     (npm run physics -- dressed)

For the body, every garment (hair excluded: Part V) and every rigid equipment part, it writes the triangles and the
vertex positions in the bind pose and in each pose of the appearance generator (appearance_gen.POSES, same pose
functions), in the rig's space (metres, Z up). It also writes what the generator's checks use, recomputed here in the
same way (appearance_gen step 4):

- body: the dominant bone of each vertex (region labels) and the visible mask (skin not hidden by the clothes mask);
- garments: clearance, layer, the items under it (report `under`), the skin it covers in bind (signed distance in
  (-4 cm, 0) and lateral offset <= coverLateral) and, per item under it, the inner vertices it covers.

The physics engine measures and corrects contact on these arrays (src/engines/physics/garment/). The positions are
rounded to 0.01 mm.
"""
import sys, os, json
import bpy, numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
ENGINES = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, ENGINES + '/character/generation/blender')
sys.path.insert(0, ENGINES + '/cycles/blender')
import body_gen as bg
import identity_asset as ia
bg.ia = ia

args = sys.argv[sys.argv.index('--') + 1:]
if len(args) == 2:
    bpy.ops.wm.open_mainfile(filepath=args[0])
out = args[-1]
LAT, REACH = 0.002, 0.04
POSES = (('bind', lambda rig: None), ('stand', bg.pose_stand), ('walk', bg.pose_walk), ('sit', bg.pose_sit), ('reach', bg.pose_reach),
         ('overhead', bg.pose_overhead), ('present', lambda rig: bg.reference_pose(rig)))

rig = bpy.data.objects['GenBodyRig']
body = bpy.data.objects['GenBody']
adir = os.path.dirname(bpy.data.filepath)
rep = json.load(open(os.path.join(adir, 'appearance.json')))
req = json.load(open(os.path.join(adir, 'request.json')))
for m in body.modifiers:
    if m.type == 'MASK':
        m.show_viewport = m.show_render = False


def ev(o):
    bpy.context.view_layer.update()
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = e.to_mesh()
    V = np.array([tuple(v.co) for v in m.vertices])
    e.to_mesh_clear()
    return V


def tris(o):
    T = []
    for p in o.data.polygons:
        v = list(p.vertices)
        for i in range(1, len(v) - 1):
            T.append((v[0], v[i], v[i + 1]))
    return T


def signed(tree, X):
    d = np.zeros(len(X)); lat = np.zeros(len(X))
    for i, x in enumerate(X):
        loc, n, _, dist = tree.find_nearest(Vector(x))
        if loc is None:
            d[i] = np.inf; lat[i] = np.inf
            continue
        v = Vector(x) - loc
        a = v.dot(n)
        d[i] = dist if a >= 0 else -dist
        lat[i] = (v - n * a).length
    return d, lat


def flat(X):
    return [round(float(v), 5) for v in np.asarray(X).reshape(-1)]


names = {g.index: g.name for g in body.vertex_groups}
dom = []
for v in body.data.vertices:
    best = max(((names[g.group], g.weight) for g in v.groups if names[g.group] != 'fae_hidden_by_clothes'), key=lambda t: t[1], default=('-', 0))
    dom.append(best[0])
hidden_idx = body.vertex_groups.get('fae_hidden_by_clothes')
hidden = np.zeros(len(body.data.vertices), dtype=bool)
if hidden_idx is not None:
    for v in body.data.vertices:
        for g in v.groups:
            if g.group == hidden_idx.index and g.weight > 0.5:
                hidden[v.index] = True

ia.pose.reset(rig)
objs = {'body': body}
garments = []
for k, v in rep['items'].items():
    if v.get('kind') in ('garment', 'shoes') and f'App_{k}' in bpy.data.objects:
        objs[k] = bpy.data.objects[f'App_{k}']
        garments.append(k)
equipment = [k for k in rep.get('equipment', {}) if f'Eq_{k}' in bpy.data.objects]
for k in equipment:
    objs['eq:' + k] = bpy.data.objects[f'Eq_{k}']

T = {k: tris(o) for k, o in objs.items()}
P = {k: {} for k in objs}
for pname, fn in POSES:
    ia.pose.reset(rig)
    fn(rig)
    for k, o in objs.items():
        P[k][pname] = ev(o)
ia.pose.reset(rig)

# cover in bind, as appearance_gen step 3 (on the final garment geometry)
PB0 = P['body']['bind']
items = {}
for g in garments:
    tr = BVHTree.FromPolygons([tuple(x) for x in P[g]['bind']], T[g], all_triangles=True, epsilon=0.0)
    d, lat = signed(tr, PB0)
    cover = np.nonzero((d < 0) & (d > -REACH) & (lat <= LAT))[0]
    under = [u for u in rep['items'][g].get('under', []) if u != 'body' and u in garments]
    cover_items = {}
    for u in under:
        db, lb = signed(tr, P[u]['bind'])
        cover_items[u] = [int(i) for i in np.nonzero((lb <= LAT) & (db > -REACH) & (db < 0.02))[0]]
    it_req = next((x for x in req['items'] if x['id'] == g), {})
    items[g] = {'kind': rep['items'][g]['kind'], 'layer': rep['items'][g]['layer'], 'clearance': rep['items'][g]['clearanceMm'] / 1000,
                'under': under, 'covers': it_req.get('covers', []), 'cover': [int(i) for i in cover], 'coverItems': cover_items,
                'tris': [list(t) for t in T[g]], 'positions': {p: flat(X) for p, X in P[g].items()}}

eq = {}
for k in equipment:
    info = rep['equipment'][k]
    eq[k] = {'shape': info.get('shape'), 'bone': info.get('bone'), 'socket': info.get('socket'), 'surface': info.get('surface'),
             'liftMm': info.get('liftMm'), 'tris': [list(t) for t in T['eq:' + k]], 'positions': {p: flat(X) for p, X in P['eq:' + k].items()}}

res = {
    'schema': 'fae.physics.dressed-poses/1',
    'appearance': os.path.basename(adir),
    'appearanceVersion': rep.get('version'),
    'units': 'm, rig space, Z up',
    'poses': [p for p, _ in POSES],
    'pokeTolerance': req.get('pokeTolerance', 0.002),
    'coverLateral': req.get('coverLateral', LAT),
    'body': {'tris': [list(t) for t in T['body']], 'dom': dom, 'visible': [bool(not h) for h in hidden],
             'positions': {p: flat(X) for p, X in P['body'].items()}},
    'items': items,
    'equipment': eq,
    'sockets': rep.get('sockets', {}),
}
json.dump(res, open(out, 'w'), separators=(',', ':'))
print('DONE', out, len(PB0), 'body vertices;', len(garments), 'garments;', len(equipment), 'equipment parts')
