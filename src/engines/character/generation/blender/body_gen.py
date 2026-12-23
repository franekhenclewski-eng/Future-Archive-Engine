"""
FAE body generator, provider `mh-skeletal` (internal Stage 2 Part II, global stage 3): a generation request → a human
body mesh with a fitted skeleton, measured on the built geometry.

  blender -b --factory-startup --python body_gen.py -- <request.json> <out-dir>

The request is written by the FAE character system (src/engines/character/system/generation.ts). It carries every
decision already made: shape-target weights (MakeHuman CC0 macro grid, measure, torso, face and hand targets), the
stature, and the joint-centre proportions the body must have (fae-anthro). Nothing here interprets a character: this
script only executes the request and measures what it built.

Steps:
  1. base mesh + weighted shape targets (MakeHuman CC0 assets, assets/cache/makehuman, sha256-pinned); macro targets
     blend young and old by age (1.2.0); surface targets that press the lips into each other are separated along the
     surface normals (or, failing that, reduced), recorded either way;
  2. uniform scale to the requested stature;
  3. skeletal proportioning: per-bone axial and uniform scale factors, applied to the mesh by linear blend skinning
     with the published skin weights, so the skeleton and the surface change together. The factors are solved
     iteratively against measurements of the actually built body in the reference pose P0 (identity_asset.measure:
     the same measurement the fae-anthro foundation was calibrated with);
  4. the armature is rebuilt from the deformed joints (same 163 bones); the rig's skin weights are the published ones
     with the shoulder and armpit band smoothed (1.2.0, SKIN_SMOOTHING); head proxies (eyes, brows, lashes, teeth,
     tongue; CC0) are fitted on the shaped base and moved by the same proportioning;
  5. measurement of the final body (P0 joints, surface heights, girths by cross-section, hands and feet), mesh
     integrity checks (C4, proxies against the skin included), deformation in six reference poses against the
     unproportioned body (C10) and a geometry fingerprint;
  6. exports: body.glb (skinned, P0, proxies included), views (front, side, back, head front and three-quarter, face
     close-up) rendered in Cycles under a neutral clay material (textured eyes, brows and lashes) and fixed lights and
     cameras, so bodies can be compared one to one.

Writes <out-dir>/result.json. Exit code 1 on any failure (the error is printed with the prefix FAE_GEN_ERROR).
"""
import hashlib
import json
import math
import os
import re
import resource
import sys
import time
import traceback

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
CYCLES_PY = os.path.abspath(os.path.join(HERE, '..', '..', '..', 'cycles', 'blender'))
sys.path.insert(0, CYCLES_PY)
import mh  # noqa: E402  (read_obj, read_target, asset root: unchanged, shared with the production builder)

GENERATOR = 'mh-skeletal'
GENERATOR_VERSION = '1.5.0'  # 1.1.0: C4 in the bind pose (P0 kept as poseP0), bind-pose views; 1.1.1: new and removed self-intersection pairs, named; 1.2.0: head proxies (eyes, brows, lashes, teeth, tongue) and body.blend (rig + body) for the production builder; 1.3.0: rest-shape weights smoothed at the neck-head and seat transitions (REST_SMOOTHING), rest finger segment lengths measured; 1.4.0: foot vertical scale solved to the planned ankle height (C1 ankleHeight), proxy weights non-negative (eye-to-lid C4 on e2e-03); 1.5.0: P0 with the upper arms turned out 6 degrees (reference_pose, decision D1)
ITERATIONS = 5
ia = None  # identity_asset (P0, poses), imported in main() once Blender is reset

#: P0 of generated characters (generator 1.5.0, decision D1): identity_asset.reference_pose, which aims every arm
#: segment straight down, then each upper arm turned out by this angle about the front axis. The straight-down P0 put
#: the wrist under the shoulder and the hand inside the thigh, so every garment failed C5 in P0
#: (docs/character-system/C5_P0_HAND_CONTACT.md). Skeletal measurements do not change: they are segment lengths and
#: shoulder, hip, knee and ankle positions, none of which an upper-arm rotation moves. Production identity assets
#: (identity_asset.py: ARCHIVE 001-003, cast[].body) keep the straight-down P0 as the rest pose they are driven from.
P0_ARM_ABDUCTION_DEG = 6.0


def reference_pose(rig):
    """P0 of a generated character (see P0_ARM_ABDUCTION_DEG)."""
    ia.reference_pose(rig)
    for s, sign in (('L', -1.0), ('R', 1.0)):
        ia.pose.rot(rig, f'upperarm01.{s}', (0, 1, 0), sign * P0_ARM_ABDUCTION_DEG)  # the wrist away from the body
    bpy.context.view_layer.update()

SIDES = ('L', 'R')
LEG_UP = ('upperleg01', 'upperleg02')
LEG_LO = ('lowerleg01', 'lowerleg02')
ARM_UP = ('upperarm01', 'upperarm02')
ARM_LO = ('lowerarm01', 'lowerarm02')
SPINE = ('spine05', 'spine04', 'spine03', 'spine02', 'spine01')
NECK = ('neck01', 'neck02', 'neck03')


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------------------------------------------------------------
# 1–2. Shaped base mesh

MACRO_TARGET = re.compile(r'^((african|asian|caucasian)-(male|female)-(young|old)|universal-.*|(male|female)-(young|old)-.*)$')
RESOLVE_STEPS = 8
SEPARATE_STEP_DM = 0.001  # 0.1 mm
SEPARATE_MAX_STEPS = 30  # at most 3 mm per vertex


def load_target(name):
    path = os.path.join(mh.ROOT, 'targets', name + '.target')
    if not os.path.exists(path):
        raise RuntimeError(f'target {name} is not in {mh.ROOT}/targets (run scripts/fetch-makehuman.sh)')
    t = mh.read_target(path)
    if not t:  # an empty target is the base of its grid (zero displacement)
        return None
    return np.array([r[0] for r in t], dtype=np.int64), np.array([r[1:] for r in t], dtype=np.float64)


def body_pairs(V, tris):
    tree = BVHTree.FromPolygons([tuple(x) for x in V], tris, all_triangles=True, epsilon=0.0)
    return {(a, b) for a, b in tree.overlap(tree) if a < b and not (set(tris[a]) & set(tris[b]))}


def shaped_base(req):
    """Base mesh + target weights. Surface targets (soft tissue, face, hands) are checked against the macro-only body:
    if they make the surface cut through itself (full lips pressed into the opposite lip), the overlapping surfaces are
    first deflated along their normals (`separated`: the requested shape is kept elsewhere); only if that does not
    resolve it within 3 mm are the targets that cause it scaled down together, by bisection (`resolved`). Either is recorded and
    reported as a warning, never silent."""
    verts, uvs, faces, groups = mh.read_obj(os.path.join(mh.ROOT, 'base.obj'))
    V0 = np.array(verts, dtype=np.float64)
    body_faces = [k for k, g in enumerate(groups) if g == 'body']
    body_ids = sorted({i for k in body_faces for i in faces[k][0]})
    tris = [(f[0], f[i], f[i + 1]) for f in (faces[k][0] for k in body_faces) for i in range(1, len(f) - 1)]
    weights = {n: w for n, w in sorted(req['targetWeights'].items()) if abs(w) >= 1e-6}
    data = {n: load_target(n) for n in weights}
    data = {n: d for n, d in data.items() if d is not None}

    def apply(names, scale=None):
        V = V0.copy()
        for n in names:
            idx, d = data[n]
            np.add.at(V, idx, d * weights[n] * (scale.get(n, 1.0) if scale else 1.0))
        return V

    macro = [n for n in data if MACRO_TARGET.match(n)]
    surface = [n for n in data if not MACRO_TARGET.match(n)]
    V_macro = apply(macro)
    V = apply(macro + surface)
    resolved = []
    separated = None
    report = {'macroOnly': None, 'shaped': None, 'new': 0}
    if surface:
        p0, p1 = body_pairs(V_macro, tris), body_pairs(V, tris)
        new = p1 - p0
        report = {'macroOnly': len(p0), 'shaped': len(p1), 'new': len(new)}
        if new:
            # 1. separate: the new pairs are surfaces pressed into each other (full lips into the opposite lip).
            #    Move the vertices of every intersecting triangle back along their normal (deflate the overlap),
            #    0.1 mm a step, until no new pair is left: the shape the targets asked for is kept elsewhere.
            T = np.array(tris)
            Vs = V.copy()
            moved = np.zeros(len(V))
            steps = 0
            left = new
            while left and steps < SEPARATE_MAX_STEPS:
                fn = np.cross(Vs[T[:, 1]] - Vs[T[:, 0]], Vs[T[:, 2]] - Vs[T[:, 0]])
                vn = np.zeros_like(Vs)
                for c in range(3):
                    np.add.at(vn, T[:, c], fn)
                vn /= np.maximum(np.linalg.norm(vn, axis=1, keepdims=True), 1e-12)
                ids = sorted({v for a2, b2 in left for v in (*tris[a2], *tris[b2])})
                Vs[ids] -= vn[ids] * SEPARATE_STEP_DM
                moved[ids] += SEPARATE_STEP_DM
                steps += 1
                left = body_pairs(Vs, tris) - p0
            if not left:
                V = Vs
                report.update({'method': 'separate', 'steps': steps, 'movedVertices': int((moved > 0).sum()),
                               'maxMoveMm': round(float(moved.max()) * 100, 2), 'newAfter': 0})
                separated = report
            else:
                # 2. fallback: scale down together the targets that on their own add pairs, to the largest factor
                #    without new pairs (recorded: the face is then less strong than requested)
                culprits = sorted(n for n in surface if body_pairs(apply(macro + [n]), tris) - p0) or sorted(surface)
                new_at = lambda names, f: body_pairs(apply(macro + surface, {n: f for n in names}), tris) - p0  # noqa: E731
                if new_at(culprits, 0.0):
                    culprits = sorted(surface)
                lo, hi = 0.0, 1.0
                for _ in range(RESOLVE_STEPS):
                    mid = (lo + hi) / 2
                    if new_at(culprits, mid):
                        hi = mid
                    else:
                        lo = mid
                f = round(lo, 4)
                V = apply(macro + surface, {n: f for n in culprits})
                resolved = [{'target': n, 'requested': round(weights[n], 6), 'built': round(weights[n] * f, 6)} for n in culprits]
                report.update({'method': 'reduce', 'resolvedFactor': f, 'targets': culprits, 'newAfter': len(body_pairs(V, tris) - p0)})
    applied = {n: round(weights[n] * next((r['built'] / r['requested'] for r in resolved if r['target'] == n), 1.0), 6) for n in data}
    # MakeHuman: decimetres, Y up, facing +Z  →  metres, Z up, facing -Y
    B = np.stack([V[:, 0] * 0.1, -V[:, 2] * 0.1, V[:, 1] * 0.1], axis=1)
    z = B[body_ids, 2]
    k = req['height'] / (z.max() - z.min())
    B *= k
    B[:, 2] -= B[body_ids, 2].min()
    return B, uvs, faces, groups, body_faces, body_ids, applied, {'surfaceTargets': report, 'resolved': resolved, 'separated': separated}


# ---------------------------------------------------------------------------------------------------------------------
# 3. Skeletal proportioning by linear blend skinning

class Skeleton:
    def __init__(self, B):
        self.skel = json.load(open(os.path.join(mh.ROOT, 'default.mhskel')))
        self.bones = self.skel['bones']
        self.order = []  # parents before children
        seen = set()

        def visit(n):
            if n in seen:
                return
            p = self.bones[n]['parent']
            if p:
                visit(p)
            seen.add(n)
            self.order.append(n)

        for n in self.bones:
            visit(n)
        self.B0 = B
        self.joint = {nm: B[ids].mean(axis=0) for nm, ids in self.skel['joints'].items()}
        self.head = {n: self.joint[b['head']] for n, b in self.bones.items()}
        self.tail = {n: self.joint[b['tail']] for n, b in self.bones.items()}
        w = json.load(open(os.path.join(mh.ROOT, 'default_weights.mhw')))['weights']
        self.names = list(self.bones)
        col = {n: i for i, n in enumerate(self.names)}
        rows, cols, vals = [], [], []
        for bn, vw in w.items():
            for i, x in vw:
                rows.append(i)
                cols.append(col[bn])
                vals.append(x)
        W = np.zeros((len(B), len(self.names)))
        np.add.at(W, (np.array(rows), np.array(cols)), np.array(vals))
        s = W.sum(axis=1, keepdims=True)
        self.weighted = s[:, 0] > 1e-9
        W[self.weighted] /= s[self.weighted]
        self.W = W
        self.weights = w
        # the weights of the rest-shape proportioning (deform, deform_points); the published weights unless a
        # transition zone is smoothed (rest_weights)
        self.Wd = W

    def transforms(self, axial, uniform, vertical=None):
        """Per bone: P (new head), L (3x3) such that T_b(x) = P + L (x - h_b). Uniform scale is inherited by the
        subtree (head, hands, feet scale as a whole); axial scale is the bone's own (a longer thigh does not stretch the
        shin); vertical scale (1.4.0) is inherited by the subtree and scales world z only: the foot's height below the
        ankle, which its length (uniform) does not set."""
        vertical = vertical or {}
        P, L, U, V = {}, {}, {}, {}
        for n in self.order:
            p = self.bones[n]['parent']
            h, t = self.head[n], self.tail[n]
            d = t - h
            ln = np.linalg.norm(d)
            d = d / ln if ln > 1e-9 else np.array([0.0, 0.0, 1.0])
            U[n] = (U[p] if p else 1.0) * uniform.get(n, 1.0)
            V[n] = (V[p] if p else 1.0) * vertical.get(n, 1.0)
            a = axial.get(n, 1.0)
            L[n] = U[n] * (np.eye(3) + (a - 1.0) * np.outer(d, d))
            if V[n] != 1.0:
                L[n] = np.diag([1.0, 1.0, V[n]]) @ L[n]
            P[n] = (P[p] + L[p] @ (h - self.head[p])) if p else h.copy()
        return P, L

    def deform_points(self, X, W, axial, uniform, vertical=None):
        """Points with their own bone weights (rows of W, normalised, non-negative), moved exactly as the skin is."""
        P, L = self.transforms(axial, uniform, vertical)
        acc = np.zeros_like(X)
        for j, n in enumerate(self.names):
            w = W[:, j]
            nz = w > 0
            if nz.any():
                acc[nz] += w[nz, None] * (P[n] + (X[nz] - self.head[n]) @ L[n].T)
        return acc

    def deform(self, B, axial, uniform, vertical=None):
        P, L = self.transforms(axial, uniform, vertical)
        out = B.copy()
        idx = np.where(self.weighted)[0]
        acc = np.zeros((len(idx), 3))
        X = B[idx]
        for j, n in enumerate(self.names):
            w = self.Wd[idx, j]
            nz = w > 0
            if not nz.any():
                continue
            acc[nz] += w[nz, None] * (P[n] + (X[nz] - self.head[n]) @ L[n].T)
        out[idx] = acc
        heads = {n: P[n] for n in self.names}
        tails = {n: P[n] + L[n] @ (self.tail[n] - self.head[n]) for n in self.names}
        planes = {}
        for n, b in self.bones.items():
            pl = self.skel['planes'].get(b['rotation_plane'])
            if pl:
                planes[n] = [P[n] + L[n] @ (self.joint[j] - self.head[n]) for j in pl]
        return out, heads, tails, planes


# ---------------------------------------------------------------------------------------------------------------------
# 4. Blender objects

SHOULDER_BONES = ('clavicle', 'shoulder01', 'upperarm01', 'upperarm02')
# the zone the shoulder weights may spread into: the shoulder bones and the upper trunk; the forearm, hand, neck, lower
# spine and pelvis are a fixed boundary (their weights are never changed)
SHOULDER_ZONE = SHOULDER_BONES + ('spine01', 'spine02', 'spine03', 'breast')
SKIN_SMOOTHING = {'iterations': 20, 'alpha': 0.5, 'maxInfluences': 4}
# transition zones of the rest-shape proportioning (rest_weights, 1.3.0). Measured on the nine benchmark and control
# bodies (docs/character-system/C10_DEFORMATION_IMPROVEMENTS.md): the neck zone removes bench-06's neck stretch (1.75 -> 1.53)
# and its new teeth pairs; the seat zone removes bench-04's compressed crotch edges (0.43 -> 0.85) and halves its
# walk and sit stretch. Uniform smoothing at the seat (0.45) and a neck zone grown by three rings (more reach
# intersections) were measured and not taken. FAE_GEN_EXPERIMENT (JSON: restSmoothing, rigidProxies) overrides both
# for a measured experiment and is recorded in result.json; a production request never sets it.
REST_SMOOTHING = [
    {'name': 'neck', 'bones': ['neck01', 'neck02', 'neck03'], 'zone': ['neck01', 'neck02', 'neck03', 'head', 'jaw', 'spine01'],
     'iterations': 20, 'alpha': 0.5, 'metric': 'inverse-length'},
    {'name': 'seat', 'bones': ['pelvis.L', 'pelvis.R', 'upperleg01.L', 'upperleg01.R'], 'zone': ['spine05', 'spine04', 'pelvis', 'upperleg01', 'root'],
     'iterations': 20, 'alpha': 0.5, 'metric': 'inverse-length'},
]
RIGID_PROXIES = set()
# bounds of the foot's vertical scale (1.4.0): a planned ankle height outside what these give is not met, and C1's
# ankleHeight check reports it, rather than the foot being flattened or stretched beyond a plausible shape
FOOT_VERTICAL = (0.7, 1.3)
EXPERIMENT = json.loads(os.environ.get('FAE_GEN_EXPERIMENT', '{}') or '{}')
if 'restSmoothing' in EXPERIMENT:
    REST_SMOOTHING = EXPERIMENT['restSmoothing']
if 'rigidProxies' in EXPERIMENT:
    RIGID_PROXIES = set(EXPERIMENT['rigidProxies'])


def smoothed_skin(sk, faces, body_faces, iterations, alpha, max_influences=4):
    """Skin weights for the rig (also used by the solve, which measures in P0): the shoulder and armpit weights
    smoothed over the surface. The published weights change from upper arm to trunk over a narrow band at the armpit, so
    an arm lowered from the bind pose collapses that band and folds it (C10: edges down to a tenth of their length).
    Smoothing widens the band. Only vertices that carry a shoulder bone and whose dominant bone is in the shoulder zone
    change; each of them keeps at most `max_influences` bones (glTF carries four). Every other vertex keeps the
    published weights exactly."""
    W = sk.W.copy()
    n = len(W)
    col = {b: i for i, b in enumerate(sk.names)}
    sh = [col[f'{b}.{x}'] for b in SHOULDER_BONES for x in SIDES if f'{b}.{x}' in col]
    zone = np.array([sk.names[int(np.argmax(W[i]))].split('.')[0] in SHOULDER_ZONE if sk.weighted[i] else False for i in range(n)])
    region = zone & (W[:, sh].sum(axis=1) > 1e-3)
    nbr = [set() for _ in range(n)]
    for k in body_faces:
        f = faces[k][0]
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            nbr[a].add(b)
            nbr[b].add(a)
    idx = np.array([i for i in np.nonzero(region)[0] if nbr[i]])
    rows = [np.array(sorted(nbr[i])) for i in idx]
    for _ in range(iterations):
        avg = np.array([W[r].mean(axis=0) for r in rows])
        W[idx] = (1 - alpha) * W[idx] + alpha * avg
    sub = W[idx]
    keep = np.argsort(-sub, axis=1)[:, :max_influences]
    Wk = np.zeros_like(sub)
    np.put_along_axis(Wk, keep, np.take_along_axis(sub, keep, axis=1), axis=1)
    Wk /= Wk.sum(axis=1, keepdims=True)
    Wk[Wk < 1e-4] = 0
    Wk /= Wk.sum(axis=1, keepdims=True)
    W[idx] = Wk
    changed = set(idx.tolist())
    out = {}
    for bn, vw in sk.weights.items():
        out[bn] = [(i, w) for i, w in vw if i not in changed]
    for j, bn in enumerate(sk.names):
        nz = np.nonzero(Wk[:, j])[0]
        out.setdefault(bn, []).extend((int(idx[i]), float(Wk[i, j])) for i in nz)
    return {bn: vw for bn, vw in out.items() if vw}, len(idx)


def surface_neighbours(n, faces, body_faces):
    nbr = [set() for _ in range(n)]
    for k in body_faces:
        f = faces[k][0]
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            nbr[a].add(b)
            nbr[b].add(a)
    return nbr


def rest_weights(sk, faces, body_faces, zones):
    """Weights for the rest-shape proportioning only (the rig keeps its own skin). Linear blend skinning stretches an
    edge by the weight gradient times the difference of the two bones' transforms; where a stretched neck meets a
    uniformly scaled head, or a shortened pelvis meets the lower spine, the published weights change over one or two
    rings and the edges there stretch or compress far beyond either bone's own scale. Each zone smooths the weights of
    the vertices that carry one of its `bones` and whose dominant bone is in `zone`, grown by `grow` rings inside the
    zone; every other vertex is a fixed boundary. No influence limit: this moves vertex positions, nothing is
    exported as weights."""
    W = sk.W.copy()
    n = len(W)
    col = {b: i for i, b in enumerate(sk.names)}
    nbr = surface_neighbours(n, faces, body_faces)
    dom = [sk.names[int(np.argmax(W[i]))] if sk.weighted[i] else '' for i in range(n)]
    report = []
    for z in zones:
        cols = [col[b] for b in z['bones'] if b in col]
        inzone = np.array([d in z['zone'] or d.split('.')[0] in z['zone'] for d in dom])
        region = inzone & (W[:, cols].sum(axis=1) > 1e-3)
        for _ in range(z.get('grow', 0)):
            grown = region.copy()
            for i in np.nonzero(region)[0]:
                for j in nbr[i]:
                    if inzone[j]:
                        grown[j] = True
            region = grown
        idx = np.array([i for i in np.nonzero(region)[0] if nbr[i]])
        rows = [np.array(sorted(nbr[i])) for i in idx]
        # 'uniform': every neighbour counts the same (the shoulder's smoothing); 'inverse-length': a neighbour counts
        # by 1/edge length on the shaped base, so vertices a millimetre apart end up with nearly the same weights
        # (uniform smoothing leaves a weight step across a very short edge, which then compresses or stretches it)
        if z.get('metric', 'uniform') == 'inverse-length':
            k = [1.0 / np.maximum(np.linalg.norm(sk.B0[r] - sk.B0[i], axis=1), 1e-5) for i, r in zip(idx, rows)]
            k = [x / x.sum() for x in k]
        else:
            k = [np.full(len(r), 1.0 / len(r)) for r in rows]
        for _ in range(z['iterations']):
            avg = np.array([(W[r] * kk[:, None]).sum(axis=0) for r, kk in zip(rows, k)])
            W[idx] = (1 - z['alpha']) * W[idx] + z['alpha'] * avg
        W[idx] /= W[idx].sum(axis=1, keepdims=True)
        report.append({'name': z['name'], 'vertices': int(len(idx))})
    return W, report


def clear_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.armatures, bpy.data.materials):
        for x in list(coll):
            if x.users == 0:
                coll.remove(x)


def build_objects(name, B, uvs, faces, groups, body_faces, sk, heads, tails, planes, skin=None):
    used = sorted({i for k in body_faces for i in faces[k][0]})
    remap = {old: new for new, old in enumerate(used)}
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([tuple(B[i]) for i in used], [], [[remap[i] for i in faces[k][0]] for k in body_faces])
    uv = mesh.uv_layers.new(name='UVMap')
    loop = 0
    for k in body_faces:
        for t in faces[k][1]:
            uv.data[loop].uv = uvs[t] if t >= 0 else (0, 0)
            loop += 1
    mesh.validate()
    for p in mesh.polygons:
        p.use_smooth = True
    body = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(body)
    arm_data = bpy.data.armatures.new(name + 'Rig')
    rig = bpy.data.objects.new(name + 'Rig', arm_data)
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    ebs = {}
    for bn in sk.names:
        eb = arm_data.edit_bones.new(bn)
        eb.head = Vector(heads[bn])
        eb.tail = Vector(tails[bn])
        if (eb.tail - eb.head).length < 1e-4:
            eb.tail = eb.head + Vector((0, 0, 0.01))
        if bn in planes:
            a, c, d = (Vector(x) for x in planes[bn])
            n = (c - a).cross(d - c)
            if n.length > 1e-6:
                eb.align_roll(n.normalized())
        ebs[bn] = eb
    for bn, b in sk.bones.items():
        if b['parent']:
            ebs[bn].parent = ebs[b['parent']]
            ebs[bn].use_connect = False
    bpy.ops.object.mode_set(mode='OBJECT')
    for bn, vw in (skin if skin is not None else sk.weights).items():
        vg = body.vertex_groups.new(name=bn)
        for i, w in vw:
            if i in remap:
                vg.add([remap[i]], w, 'REPLACE')
    body.parent = rig
    mod = body.modifiers.new('Armature', 'ARMATURE')
    mod.object = rig
    mod.use_deform_preserve_volume = True
    return rig, body, used


# ---------------------------------------------------------------------------------------------------------------------
# 5. Measurement

def world_verts(obj):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg)
    m = ev.to_mesh()
    M = obj.matrix_world
    out = np.array([tuple(M @ v.co) for v in m.vertices])
    ev.to_mesh_clear()
    return out


def group_verts(body, names, min_w=0.5):
    """Indices of vertices whose summed weight in these vertex groups is at least min_w."""
    gi = {body.vertex_groups[n].index for n in names if n in body.vertex_groups}
    out = []
    for v in body.data.vertices:
        if sum(g.weight for g in v.groups if g.group in gi) >= min_w:
            out.append(v.index)
    return out


def subtree(sk, root):
    out = {root}
    for n in sk.order:
        if sk.bones[n]['parent'] in out:
            out.add(n)
    return out


def section_perimeter(P, faces, z, keep_x=None):
    """Convex-hull perimeter (a tape measure) of the torso's horizontal cross-section at height z: the loop of the
    section that encloses the body axis (x≈0); arms, hands and other loops are ignored."""
    pts_by_face = []
    for f in faces:
        n = len(f)
        seg = []
        for i in range(n):
            a, b = P[f[i]], P[f[(i + 1) % n]]
            if (a[2] - z) * (b[2] - z) < 0:
                t = (z - a[2]) / (b[2] - a[2])
                seg.append(a[:2] + t * (b[:2] - a[:2]))
        if len(seg) == 2:
            pts_by_face.append(seg)
    if not pts_by_face:
        return None
    # union-find on segment endpoints (rounded) → loops
    key = lambda p: (round(float(p[0]), 6), round(float(p[1]), 6))  # noqa: E731
    parent = {}

    def find(x):
        while parent.setdefault(x, x) != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b in pts_by_face:
        ra, rb = find(key(a)), find(key(b))
        if ra != rb:
            parent[ra] = rb
    loops = {}
    for a, b in pts_by_face:
        loops.setdefault(find(key(a)), []).extend([a, b])
    best = None
    for pts in loops.values():
        A = np.array(pts)
        if A[:, 0].min() < 0 < A[:, 0].max() and (best is None or len(A) > len(best)):
            best = A
    if best is None:
        return None
    hull = convex_hull(best)
    per = sum(np.linalg.norm(hull[i] - hull[i - 1]) for i in range(len(hull)))
    return float(per), float(best[:, 0].max() - best[:, 0].min()), float(best[:, 1].max() - best[:, 1].min())


def convex_hull(A):
    pts = sorted(set((float(x), float(y)) for x, y in A))
    if len(pts) < 3:
        return np.array(pts)

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lo, hi = [], []
    for p in pts:
        while len(lo) >= 2 and cross(lo[-2], lo[-1], p) <= 0:
            lo.pop()
        lo.append(p)
    for p in reversed(pts):
        while len(hi) >= 2 and cross(hi[-2], hi[-1], p) <= 0:
            hi.pop()
        hi.append(p)
    return np.array(lo[:-1] + hi[:-1])


def measure_body(rig, body, sk, req, ia):
    """P0 joint measurements (identity_asset.measure, the fae-anthro calibration's own measurement) plus surface
    measures of the built mesh."""
    reference_pose(rig)
    ia.acting.ground_all(rig)
    bpy.context.view_layer.update()
    m = ia.measure(rig, body, {'height': req['height']})
    P = world_verts(body)
    faces = [list(p.vertices) for p in body.data.polygons]
    top = float(P[:, 2].max())
    m['meshTop'] = round(top, 4)
    m['meshBottom'] = round(float(P[:, 2].min()), 4)
    m['stature'] = round(top - float(P[:, 2].min()), 4)
    head_ids = group_verts(body, subtree(sk, 'head'), 0.5)
    if head_ids:
        hz = P[head_ids, 2]
        m['headHeight'] = round(top - float(hz.min()), 4)  # vertex to the lowest head-bound point (chin/jaw)
        hx = P[head_ids, 0]
        hy = P[head_ids, 1]
        m['headWidth'] = round(float(hx.max() - hx.min()), 4)
        m['headDepth'] = round(float(hy.max() - hy.min()), 4)
    sides = {}
    for s in SIDES:
        foot = group_verts(body, subtree(sk, f'foot.{s}'), 0.5)
        hand = group_verts(body, subtree(sk, f'wrist.{s}'), 0.5)
        fy = P[foot, 1] if foot else np.array([0.0])
        fx = P[foot, 0] if foot else np.array([0.0])
        hp = P[hand] if hand else np.zeros((1, 3))
        sides[s] = {
            'footLength': round(float(fy.max() - fy.min()), 4),
            'footWidth': round(float(fx.max() - fx.min()), 4),
        }
        # the hand mesh's vertical extent in P0 (the hand hangs: wrist crease to fingertip, skin included)
        m.setdefault('hands', {})[s] = {'meshLengthZ': round(float(hp[:, 2].max() - hp[:, 2].min()), 4)}
        b = rig.pose.bones
        mc = rig.matrix_world
        knuckles = [mc @ b[f'finger{i}-1.{s}'].head for i in (2, 5)]
        m.setdefault('palmWidth', {})[s] = round((knuckles[0] - knuckles[1]).length, 4)
        lens = {}
        for i in range(1, 6):
            p0 = mc @ b[f'finger{i}-1.{s}'].head
            p3 = mc @ b[f'finger{i}-3.{s}'].tail
            lens[f'finger{i}'] = round((p3 - p0).length, 4)
        m.setdefault('fingers', {})[s] = lens
        # rest bone lengths of each digit (thumb: metacarpal, proximal, distal), for the grasp engine (1.3.0)
        segs = {}
        for i in range(1, 6):
            segs[f'finger{i}'] = [round(((mc @ rig.data.bones[f'finger{i}-{k}.{s}'].tail_local) - (mc @ rig.data.bones[f'finger{i}-{k}.{s}'].head_local)).length, 4) for k in (1, 2, 3)]
        m.setdefault('fingerSegments', {})[s] = segs
    m['feet'] = sides
    m['footLength'] = round((sides['L']['footLength'] + sides['R']['footLength']) / 2, 4)
    # girths (rest of the torso only: the loop around the body axis)
    H = req['height']
    hipz = m['hipHeight']
    sh = m['shoulderHeight']
    best_waist = None
    for k in range(25):
        z = hipz + (sh - hipz) * (0.25 + 0.4 * k / 24)
        r = section_perimeter(P, faces, z)
        if r and (best_waist is None or r[0] < best_waist[1]):
            best_waist = (z, r[0], r[1], r[2])
    chest_z = sh - 0.11 * H
    best_hip = None
    for k in range(13):
        z = hipz - 0.08 * H + 0.12 * H * k / 12
        r = section_perimeter(P, faces, z)
        if r and (best_hip is None or r[0] > best_hip[1]):
            best_hip = (z, r[0], r[1], r[2])
    c = section_perimeter(P, faces, chest_z)
    m['girths'] = {
        'chest': {'z': round(chest_z, 4), 'circumference': round(c[0], 4), 'width': round(c[1], 4), 'depth': round(c[2], 4)} if c else None,
        'waist': {'z': round(best_waist[0], 4), 'circumference': round(best_waist[1], 4), 'width': round(best_waist[2], 4), 'depth': round(best_waist[3], 4)} if best_waist else None,
        'hips': {'z': round(best_hip[0], 4), 'circumference': round(best_hip[1], 4), 'width': round(best_hip[2], 4), 'depth': round(best_hip[3], 4)} if best_hip else None,
    }
    sidem = {}
    for s in SIDES:
        sp = rig.matrix_world @ rig.pose.bones[f'upperarm01.{s}'].head
        hp = rig.matrix_world @ rig.pose.bones[f'upperleg01.{s}'].head
        sidem[s] = {'shoulder': [round(x, 4) for x in sp], 'hip': [round(x, 4) for x in hp]}
    m['joints'] = sidem
    return m, P


def segment_measures(rig, ia):
    """Per side segment lengths in P0 (asymmetry needs both sides, identity_asset.measure averages them)."""
    b = rig.pose.bones
    M = rig.matrix_world
    w = lambda n, e='head': M @ (b[n].head if e == 'head' else b[n].tail)  # noqa: E731
    out = {}
    for s in SIDES:
        sh, el, wr = w(f'upperarm01.{s}'), w(f'lowerarm01.{s}'), w(f'lowerarm02.{s}', 'tail')
        hip, kn, an = w(f'upperleg01.{s}'), w(f'lowerleg01.{s}'), w(f'lowerleg02.{s}', 'tail')
        mid = w(f'finger3-3.{s}', 'tail')
        out[s] = {
            'upperArm': (el - sh).length, 'forearm': (wr - el).length, 'hand': (mid - wr).length,
            'thigh': (kn - hip).length, 'shin': (an - kn).length,
            'shoulderHalfWidth': abs(sh.x), 'hipHalfWidth': abs(hip.x),
            'clavicleSpan': abs(sh.x - w(f'clavicle.{s}').x), 'pelvisSpan': abs(hip.x - w(f'pelvis.{s}').x),
        }
    return out


# ---------------------------------------------------------------------------------------------------------------------
# C4: mesh integrity

def integrity(body, base_P, P, faces, labels=None):
    me = body.data
    bm = bmesh.new()
    bm.from_mesh(me)
    non_manifold = sum(1 for e in bm.edges if len(e.link_faces) > 2)
    boundary = sum(1 for e in bm.edges if len(e.link_faces) == 1)
    loose_verts = sum(1 for v in bm.verts if not v.link_edges)
    bm.free()
    tri_count = sum(len(f) - 2 for f in faces)

    def face_normals(X):
        n = []
        for f in faces:
            a = X[f[0]]
            acc = np.zeros(3)
            for i in range(1, len(f) - 1):
                acc += np.cross(X[f[i]] - a, X[f[i + 1]] - a)
            n.append(acc)
        return np.array(n)

    N0, N1 = face_normals(base_P), face_normals(P)
    area1 = np.linalg.norm(N1, axis=1) / 2
    degenerate = int((area1 < 1e-9).sum())
    cosang = (N0 * N1).sum(axis=1) / np.maximum(np.linalg.norm(N0, axis=1) * np.linalg.norm(N1, axis=1), 1e-18)
    flipped = int((cosang < 0).sum())
    max_turn = float(np.degrees(np.arccos(np.clip(cosang.min(), -1, 1))))
    edges = {(min(f[i], f[(i + 1) % len(f)]), max(f[i], f[(i + 1) % len(f)])) for f in faces for i in range(len(f))}
    E = np.array(sorted(edges))
    l0 = np.linalg.norm(base_P[E[:, 0]] - base_P[E[:, 1]], axis=1)
    l1 = np.linalg.norm(P[E[:, 0]] - P[E[:, 1]], axis=1)
    ratio = l1 / np.maximum(l0, 1e-12)

    def self_hits(X):
        tris = []
        for f in faces:
            for i in range(1, len(f) - 1):
                tris.append((f[0], f[i], f[i + 1]))
        tree = BVHTree.FromPolygons([tuple(x) for x in X], tris, all_triangles=True, epsilon=0.0)
        pairs = tree.overlap(tree)
        return {(a, b) for a, b in pairs if a < b and not (set(tris[a]) & set(tris[b]))}, tris

    # where the extremes are: the dominant bone of each vertex (so a failing C4 names the region)
    worst = {}
    if labels is not None:
        lr = np.abs(np.log(np.maximum(ratio, 1e-9)))
        worst['edges'] = [{'ratio': round(float(ratio[i]), 3), 'bones': sorted({labels[E[i, 0]], labels[E[i, 1]]})} for i in np.argsort(-lr)[:6]]
        turn = np.degrees(np.arccos(np.clip(cosang, -1, 1)))
        worst['normals'] = [{'deg': round(float(turn[i]), 1), 'bones': sorted({labels[v] for v in faces[i]})} for i in np.argsort(-turn)[:6]]
    (pairs0, tris), (pairs1, _) = self_hits(base_P), self_hits(P)
    hits0, hits1 = len(pairs0), len(pairs1)
    # the net count can hide a new intersection behind a removed one: also count the pairs that are new, and name them
    new_pairs = sorted(pairs1 - pairs0)
    new_where = []
    if labels is not None:
        for a, b in new_pairs[:6]:
            new_where.append(sorted({labels[v] for v in (*tris[a], *tris[b])}))
    # signed volume (closed surfaces only approximate it; the body has small openings at the eyes and mouth)
    vol = 0.0
    for f in faces:
        a = P[f[0]]
        for i in range(1, len(f) - 1):
            vol += np.dot(a, np.cross(P[f[i]], P[f[i + 1]])) / 6
    return {
        'vertices': len(me.vertices), 'faces': len(me.polygons), 'triangles': tri_count,
        'nonManifoldEdges': non_manifold, 'boundaryEdges': boundary, 'looseVertices': loose_verts,
        'degenerateFaces': degenerate, 'flippedFaces': flipped, 'maxNormalTurnDeg': round(max_turn, 2),
        'edgeStretch': {'min': round(float(ratio.min()), 4), 'max': round(float(ratio.max()), 4), 'p99': round(float(np.percentile(ratio, 99)), 4), 'p1': round(float(np.percentile(ratio, 1)), 4)},
        'selfIntersections': {'reference': hits0, 'generated': hits1, 'added': hits1 - hits0, 'new': len(new_pairs),
                              'removed': len(pairs0 - pairs1), **({'newAt': new_where} if labels is not None else {})},
        'volume': round(vol, 5),
        **({'worst': worst} if worst else {}),
    }


# C10: deformation in reference poses. Each pose is applied to the bind pose; the measures are invariant to the pose's
# rigid motion: edge length ratio (posed ÷ bind), folded faces (a face's normal turned more than 90° away from its
# bone's rotation of the bind normal: the surface has folded over), and self-intersection pairs that the bind pose does
# not have (some are contact, e.g. a hanging arm against the torso; they are named by bone).

def _arms_down(rig, s, back=0.05):
    # out 0.2 (11 degrees): the fingers bend towards the palm, and at 0.13 the hanging hand lies in the thigh of a body
    ia.pose.arms_down(rig, s, out=0.2, back=back)


def pose_stand(rig):
    for s in SIDES:
        _arms_down(rig, s)
        ia.pose.relax_hand(rig, s)
    ia.pose.contrapposto(rig, 'R')


def pose_walk(rig):
    # left heel strike, right toe-off; arms swing opposite
    a, b = math.radians(25), math.radians(5)
    ia.pose.aim(rig, 'upperleg01.L', (0, -math.sin(a), -math.cos(a)))
    ia.pose.aim(rig, 'upperleg02.L', (0, -math.sin(a), -math.cos(a)))
    ia.pose.aim(rig, 'lowerleg01.L', (0, -math.sin(b), -math.cos(b)))
    ia.pose.aim(rig, 'lowerleg02.L', (0, -math.sin(b), -math.cos(b)))
    a, b = math.radians(12), math.radians(40)
    ia.pose.aim(rig, 'upperleg01.R', (0, math.sin(a), -math.cos(a)))
    ia.pose.aim(rig, 'upperleg02.R', (0, math.sin(a), -math.cos(a)))
    ia.pose.aim(rig, 'lowerleg01.R', (0, math.sin(b), -math.cos(b)))
    ia.pose.aim(rig, 'lowerleg02.R', (0, math.sin(b), -math.cos(b)))
    _arms_down(rig, 'L', back=0.35)
    _arms_down(rig, 'R', back=-0.35)
    for s in SIDES:
        ia.pose.relax_hand(rig, s)


def pose_sit(rig):
    for s in SIDES:
        for bn in ('upperleg01', 'upperleg02'):
            ia.pose.aim(rig, f'{bn}.{s}', (0, -1, -0.08))
        for bn in ('lowerleg01', 'lowerleg02'):
            ia.pose.aim(rig, f'{bn}.{s}', (0, 0.05, -1))
        _arms_down(rig, s)
        ia.pose.relax_hand(rig, s)


def pose_reach(rig):
    for bn in ('upperarm01', 'upperarm02'):
        ia.pose.aim(rig, f'{bn}.R', (-0.12, -1, 0.05))
    for bn in ('lowerarm01', 'lowerarm02'):
        ia.pose.aim(rig, f'{bn}.R', (-0.05, -1, 0.1))
    _arms_down(rig, 'L')
    ia.pose.relax_hand(rig, 'L')


def pose_overhead(rig):
    for bn in ('upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02'):
        ia.pose.aim(rig, f'{bn}.R', (-0.25, -0.1, 1))
    _arms_down(rig, 'L')
    ia.pose.relax_hand(rig, 'L')


C10_POSES = (('P0', None), ('stand', pose_stand), ('walk', pose_walk), ('sit', pose_sit), ('reach', pose_reach), ('overhead', pose_overhead))


def region_of(bone):
    b = bone.split('.')[0]
    if b.startswith(('finger', 'metacarpal', 'wrist')):
        return 'hands'
    if b in ('clavicle', 'shoulder01', 'upperarm01', 'upperarm02'):
        return 'shoulders'
    if b in ('upperleg01', 'upperleg02', 'pelvis', 'spine05', 'root'):
        return 'hips'
    return 'other'


C10_REGIONS = ('shoulders', 'hips', 'hands', 'other')


def deformation(rig, body, P_bind, faces, labels):
    """C10 measures of `body` in every reference pose (the rig is left in the bind pose)."""
    tris = tris_of(faces)
    tri_face = [k for k, f in enumerate(faces) for _ in range(len(f) - 2)]
    edges = np.array(sorted({(min(f[i], f[(i + 1) % len(f)]), max(f[i], f[(i + 1) % len(f)])) for f in faces for i in range(len(f))}))
    l0 = np.linalg.norm(P_bind[edges[:, 0]] - P_bind[edges[:, 1]], axis=1)

    def normals(X):
        out = np.zeros((len(faces), 3))
        for k, f in enumerate(faces):
            a = X[f[0]]
            for i in range(1, len(f) - 1):
                out[k] += np.cross(X[f[i]] - a, X[f[i + 1]] - a)
        return out

    def pairs(X):
        tree = BVHTree.FromPolygons([tuple(x) for x in X], tris, all_triangles=True, epsilon=0.0)
        return {(a, b) for a, b in tree.overlap(tree) if a < b and not (set(tris[a]) & set(tris[b]))}

    N0 = normals(P_bind)
    pairs0 = pairs(P_bind)
    # each face's bone: the most common dominant bone of its vertices
    face_bone = []
    for f in faces:
        c = {}
        for v in f:
            c[labels[v]] = c.get(labels[v], 0) + 1
        face_bone.append(max(sorted(c), key=lambda b: c[b]))
    prio = {'hands': 0, 'shoulders': 1, 'hips': 2, 'other': 3}
    edge_region = np.array([min((region_of(labels[a]), region_of(labels[b])), key=lambda r: prio[r]) for a, b in edges])
    out = {}
    for name, fn in C10_POSES:
        ia.pose.reset(rig)
        if name == 'P0':
            reference_pose(rig)
        else:
            fn(rig)
        bpy.context.view_layer.update()
        P = world_verts(body)
        rot = {}
        for bn in set(face_bone):
            if bn in rig.pose.bones:
                pbn = rig.pose.bones[bn]
                rot[bn] = np.array((pbn.matrix @ pbn.bone.matrix_local.inverted()).to_3x3().normalized())
        N1 = normals(P)
        exp = np.array([rot[b] @ N0[k] if b in rot else N0[k] for k, b in enumerate(face_bone)])
        cos = (exp * N1).sum(axis=1) / np.maximum(np.linalg.norm(exp, axis=1) * np.linalg.norm(N1, axis=1), 1e-18)
        dev = np.degrees(np.arccos(np.clip(cos, -1, 1)))
        folded = np.nonzero(dev > 90)[0]
        ratio = np.linalg.norm(P[edges[:, 0]] - P[edges[:, 1]], axis=1) / np.maximum(l0, 1e-12)
        lr = np.abs(np.log(np.maximum(ratio, 1e-9)))
        new = sorted(pairs(P) - pairs0)
        where = {}
        for a, b in new:
            key = ' / '.join(sorted({face_bone[tri_face[a]], face_bone[tri_face[b]]}))
            where[key] = where.get(key, 0) + 1
        regions = {}
        for rg in C10_REGIONS:
            em = edge_region == rg
            fm = np.array([region_of(b) == rg for b in face_bone])
            regions[rg] = {'edgeMin': round(float(ratio[em].min()), 4), 'edgeMax': round(float(ratio[em].max()), 4),
                           'folded': int((dev[fm] > 90).sum()),
                           'newIntersections': sum(1 for a, b in new if rg in (region_of(face_bone[tri_face[a]]), region_of(face_bone[tri_face[b]])))}
        out[name] = {
            'regions': regions,
            'edgeStretch': {'min': round(float(ratio.min()), 4), 'max': round(float(ratio.max()), 4)},
            'worstEdges': [{'ratio': round(float(ratio[i]), 3), 'bones': sorted({labels[edges[i, 0]], labels[edges[i, 1]]})} for i in np.argsort(-lr)[:4]],
            'foldedFaces': int(len(folded)), 'maxNormalDeviationDeg': round(float(dev.max()), 1),
            'foldedAt': sorted({face_bone[k] for k in folded})[:8],
            'newIntersections': len(new),
            'intersectionsAt': dict(sorted(where.items(), key=lambda kv: -kv[1])[:6]),
        }
    ia.pose.reset(rig)
    bpy.context.view_layer.update()
    return out


def geometry_hash(P, faces, rig):
    h = hashlib.sha256()
    h.update(np.round(P, 5).astype(np.float64).tobytes())
    for f in faces:
        h.update(np.array(f, dtype=np.int32).tobytes())
    for b in rig.data.bones:
        h.update(b.name.encode())
        h.update(np.round(np.array(tuple(b.head_local) + tuple(b.tail_local)), 5).tobytes())
    return h.hexdigest()[:16]


# ---------------------------------------------------------------------------------------------------------------------
# 4b. Head proxies: eyes, brows, lashes, teeth, tongue (MakeHuman CC0 system assets, scripts/fetch-makehuman.sh PROXYPINS)

PROXIES = (  # name, mhclo (relative to <makehuman>/proxies), colour texture or None, flat colour, roughness
    ('eyes', 'eyes/high-poly/high-poly.mhclo', 'eyes/materials/brown_eye.png', None, 0.12),
    ('eyebrows', 'eyebrows/eyebrow001/eyebrow001.mhclo', 'eyebrows/eyebrow001/eyebrow001.png', None, 0.7),
    ('eyelashes', 'eyelashes/eyelashes01/eyelashes01.mhclo', 'eyelashes/eyelashes01/eyelashes01.png', None, 0.7),
    ('teeth', 'teeth/teeth_base/teeth_base.mhclo', None, (0.78, 0.75, 0.66), 0.3),
    ('tongue', 'tongue/tongue01/tongue01.mhclo', None, (0.42, 0.16, 0.16), 0.45),
)


def read_mhclo(path):
    """A MakeHuman proxy fitting: per proxy vertex three base-mesh vertices with barycentric weights and an offset,
    or a single base vertex; offsets are scaled per axis by the distance of two base vertices (x/y/z_scale)."""
    scale, refs, ws, offs, obj = {}, [], [], [], None
    in_verts = False
    with open(path) as f:
        for line in f:
            p = line.split()
            if not p or p[0].startswith('#'):
                continue
            if in_verts and p[0].isdigit():
                if len(p) == 9:
                    refs.append([int(x) for x in p[:3]])
                    ws.append([float(x) for x in p[3:6]])
                    offs.append([float(x) for x in p[6:9]])
                elif len(p) == 1:
                    refs.append([int(p[0])] * 3)
                    ws.append([1.0, 0.0, 0.0])
                    offs.append([0.0, 0.0, 0.0])
                else:
                    raise RuntimeError(f'{path}: unexpected vertex line {line.strip()!r}')
                continue
            if p[0].isdigit():
                continue  # delete_verts ranges (never applied: the anatomy is kept)
            # a key ends the vertex table only if it starts another section: some assets (shoes02, bob01, ...) put
            # `material` after `verts 0`, and MakeHuman's own reader keeps reading vertices after it
            if p[0] in ('verts', 'delete_verts'):
                in_verts = p[0] == 'verts'
            if p[0] in ('x_scale', 'y_scale', 'z_scale'):
                scale[p[0][0]] = (int(p[1]), int(p[2]), float(p[3]))
            elif p[0] == 'obj_file':
                obj = p[1]
                if obj in ('.', '..') or '/' in obj or '\\' in obj or not obj or obj.startswith(('~', '/')):
                    raise RuntimeError(f'{path}: obj_file must be a plain file name in the asset directory')
    if set(scale) != {'x', 'y', 'z'} or not obj or not refs:
        raise RuntimeError(f'{path}: incomplete proxy file')
    return {'scale': scale, 'refs': np.array(refs, dtype=np.int64), 'w': np.array(ws), 'd': np.array(offs),
            'obj': os.path.join(os.path.dirname(path), obj)}


def fit_proxy(B, clo):
    """Proxy vertex positions on the base mesh B (metres, Z up, facing -Y). MakeHuman's axes: x → X, y (up) → Z,
    z (front) → -Y. The scale ratio uses B, so stature and the skeletal solve size the offsets too."""
    def s(axis, col):
        a, b, ref = clo['scale'][axis]
        return abs(B[a, col] - B[b, col]) / ref
    sx, sy, sz = s('x', 0), s('y', 2), s('z', 1)
    d = clo['d']
    off = np.stack([d[:, 0] * sx, -d[:, 2] * sz, d[:, 1] * sy], axis=1)
    return (B[clo['refs']] * clo['w'][:, :, None]).sum(axis=1) + off


def proxy_material(name, tex, colour, rough):
    m = bpy.data.materials.new('fae_' + name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    bsdf.inputs['Roughness'].default_value = rough
    if tex:
        img = bpy.data.images.load(os.path.join(mh.ROOT, 'proxies', tex), check_existing=True)
        tn = nt.nodes.new('ShaderNodeTexImage')
        tn.image = img
        nt.links.new(tn.outputs['Color'], bsdf.inputs['Base Color'])
        nt.links.new(tn.outputs['Alpha'], bsdf.inputs['Alpha'])
    else:
        bsdf.inputs['Base Color'].default_value = (*colour, 1)
    return m


def proxy_weights(sk, clo, name, W=None):
    """Skin weights of the proxy vertices: the barycentric blend of their reference vertices' weights. MakeHuman's
    reference weights (clo['w']) may be slightly negative (a point fitted just outside its reference triangle), so the
    blend can carry small negative bone weights; those are dropped and the rest renormalised (1.4.0). Before 1.4.0 the
    rig dropped them (vertex groups take w > 0) but the proportioning summed only w > 0 without renormalising: an
    eye vertex with eye.L 1.0006 / orbicularis03.L -0.0006 was moved by 1.0006 of its transform, 0.87 mm off at eye
    height, and differently on every body, which swapped near-tangent eye-to-lid pairs (C4 on e2e-03)."""
    Wp = ((sk.W if W is None else W)[clo['refs']] * clo['w'][:, :, None]).sum(axis=1)
    Wp = np.clip(Wp, 0.0, None)
    s = Wp.sum(axis=1, keepdims=True)
    if (s[:, 0] < 1e-9).any():
        raise RuntimeError(f'proxy {name}: {int((s[:, 0] < 1e-9).sum())} vertices reference unweighted base vertices')
    return Wp / s


def proxy_positions(B0, sk, clo, name, factors):
    """Fitted on the shaped base B0 (stature-scaled, before proportioning, where MakeHuman's per-axis offset scales
    are valid), then moved by the skeletal proportioning with the weights of the reference vertices: the proxy follows
    the generated head exactly as the skin it sits on. (Fitting on the proportioned body instead takes the offset scales
    from body-wide vertex pairs, so a broad-shouldered body pushed the eyes through the lids. Moving the fitted points
    by the barycentric displacement of their reference vertices instead was tried for 1.2.0 and gave 8-116 new
    eye-to-lid pairs: it does not scale the offsets with the head.)"""
    Wp = proxy_weights(sk, clo, name, sk.Wd)
    if name in RIGID_PROXIES:
        Wp = np.repeat(Wp.mean(axis=0, keepdims=True), len(Wp), axis=0)
    return sk.deform_points(fit_proxy(B0, clo), Wp, factors['axial'], factors['uniform'], factors.get('vertical'))


def build_proxies(B0, sk, rig, which, factors):
    """Fit, weight and rig the head proxies: each proxy vertex takes the skin weights of its reference vertices, so
    it follows the rig like the skin it sits on."""
    out = {}
    for name, rel, tex, colour, rough in PROXIES:
        if name not in which:
            continue
        clo = read_mhclo(os.path.join(mh.ROOT, 'proxies', rel))
        _, puvs, pfaces, _ = mh.read_obj(clo['obj'])
        X = proxy_positions(B0, sk, clo, name, factors)
        Wp = proxy_weights(sk, clo, name)
        mesh = bpy.data.meshes.new('Gen_' + name)
        mesh.from_pydata([tuple(x) for x in X], [], [f[0] for f in pfaces])
        uv = mesh.uv_layers.new(name='UVMap')
        loop = 0
        for f in pfaces:
            for t in f[1]:
                uv.data[loop].uv = puvs[t] if t >= 0 else (0, 0)
                loop += 1
        mesh.validate()
        for p in mesh.polygons:
            p.use_smooth = True
        mesh.materials.append(proxy_material(name, tex, colour, rough))
        obj = bpy.data.objects.new('Gen_' + name, mesh)
        bpy.context.collection.objects.link(obj)
        for j in np.nonzero((Wp > 0).any(axis=0))[0]:
            vg = obj.vertex_groups.new(name=sk.names[j])
            for i in np.nonzero(Wp[:, j] > 0)[0]:
                vg.add([int(i)], float(Wp[i, j]), 'REPLACE')
        obj.parent = rig
        mod = obj.modifiers.new('Armature', 'ARMATURE')
        mod.object = rig
        mod.use_deform_preserve_volume = True
        out[name] = {'obj': obj, 'faces': [list(p.vertices) for p in mesh.polygons]}
    return out


def tris_of(faces):
    return [(f[0], f[i], f[i + 1]) for f in faces for i in range(1, len(f) - 1)]


def proxy_skin_hits(X, pfaces, P, bfaces):
    """Triangle pairs where a proxy cuts through the skin."""
    tp = BVHTree.FromPolygons([tuple(x) for x in X], tris_of(pfaces), all_triangles=True, epsilon=0.0)
    tb = BVHTree.FromPolygons([tuple(x) for x in P], tris_of(bfaces), all_triangles=True, epsilon=0.0)
    return set(tp.overlap(tb))


HEAD_FRAME_QUANTUM = 1e-6  # m: 1 um, below anything a render or a fit can show


def head_frame(sk, factors):
    """The generated head's similarity (scale s about the reference head joint, moved to the generated joint): every
    head proxy and the skin they touch follow it. Returns the map from generated bind-pose coordinates back to the
    reference head's frame."""
    P, L = sk.transforms(factors['axial'], factors['uniform'], factors.get('vertical'))
    s = float(L['head'][0, 0])
    if not np.allclose(L['head'], s * np.eye(3), atol=1e-12):
        raise RuntimeError('the head transform is not a similarity: the head-frame proxy check does not apply')
    ph, hh = P['head'].copy(), sk.head['head'].copy()
    return lambda Y: (np.asarray(Y, dtype=np.float64) - ph) / s + hh


def canonical_hits(X, pfaces, P, bfaces, back=None):
    """proxy_skin_hits evaluated in the reference head's frame, on coordinates rounded to HEAD_FRAME_QUANTUM (1.4.0).

    Why: a triangle-pair intersection test is invariant under a similarity, so where the generated head is a scaled copy
    of the reference head the pairs must be the same. Measured on the bind pose they were not: the skin comes from the
    Blender mesh (float32) and the proxy from numpy (float64), and an eye whose rim touches the lid within a micrometre
    (MakeHuman fits the eyeballs into the lids: ~1000 contact pairs) flipped single pairs between neighbouring triangles
    (bench-07: 2 swapped, 2 removed; a pure similarity of the reference reproduces them; the same body measured through
    another code path gave a different count). Both are now taken from numpy (float64; the caller checks the mesh agrees
    within 1 um), mapped into the head frame and put on a 1 um grid: the reference and a scaled copy then give identical
    inputs, and any real change of the fit larger than 1 um still changes the pairs. The limit (0 new pairs)
    is unchanged. Before 1.4.0 the test ran on raw coordinates (integrity.proxyFrame in result.json says which)."""
    q = lambda Y: np.round((back(Y) if back else np.asarray(Y, dtype=np.float64)) / HEAD_FRAME_QUANTUM) * HEAD_FRAME_QUANTUM  # noqa: E731
    return proxy_skin_hits(q(X), pfaces, q(P), bfaces)


def proxy_hash(proxies):
    h = hashlib.sha256()
    for name in sorted(proxies):
        h.update(name.encode())
        h.update(np.round(world_verts(proxies[name]['obj']), 5).astype(np.float64).tobytes())
        for f in proxies[name]['faces']:
            h.update(np.array(f, dtype=np.int32).tobytes())
    return h.hexdigest()[:16]


# ---------------------------------------------------------------------------------------------------------------------
# 6. Views

def clay_material():
    m = bpy.data.materials.new('fae_clay')
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = (0.55, 0.53, 0.5, 1)
    bsdf.inputs['Roughness'].default_value = 0.55
    return m


def render_views(body, out_dir, req):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    v = req.get('views', {})
    scene.cycles.samples = v.get('samples', 24)
    scene.cycles.use_denoising = True
    scene.cycles.seed = 0
    scene.render.film_transparent = False
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'None'
    scene.view_settings.exposure = 0.0
    world = bpy.data.worlds.new('fae_neutral')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.18, 0.18, 0.19, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.6
    scene.world = world
    body.data.materials.clear()
    body.data.materials.append(clay_material())
    floor_me = bpy.data.meshes.new('floor')
    floor_me.from_pydata([(-3, -3, 0), (3, -3, 0), (3, 3, 0), (-3, 3, 0)], [], [(0, 1, 2, 3)])
    floor = bpy.data.objects.new('floor', floor_me)
    fm = bpy.data.materials.new('fae_floor')
    fm.use_nodes = True
    fm.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value = (0.3, 0.3, 0.31, 1)
    floor_me.materials.append(fm)
    scene.collection.objects.link(floor)

    def light(name, loc, energy, size):
        ld = bpy.data.lights.new(name, 'AREA')
        ld.energy = energy
        ld.size = size
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        d = Vector((0, 0, 1.0)) - Vector(loc)
        lo.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
        scene.collection.objects.link(lo)

    # one neutral presentation for every body: key from the front left, soft fill, rim from behind (watts)
    light('key', (-2.2, -3.0, 2.6), 220, 2.0)
    light('fill', (2.6, -2.2, 1.6), 60, 2.5)
    light('rim', (0.8, 3.0, 2.8), 140, 1.5)
    cam_d = bpy.data.cameras.new('cam')
    cam_d.type = 'ORTHO'
    cam = bpy.data.objects.new('cam', cam_d)
    scene.collection.objects.link(cam)
    scene.camera = cam
    files = {}
    full = v.get('fullBody', {'width': 720, 'height': 900, 'orthoScale': 2.25, 'centerZ': 1.08})  # 1.8 m wide: the bind pose's arms
    head_top = max((body.matrix_world @ vv.co).z for vv in body.data.vertices)
    shots = [
        ('front', (0, -6, None), full),
        ('side', (6, 0, None), full),
        ('back', (0, 6, None), full),
        ('head_front', (0, -6, 'head'), {'width': 360, 'height': 360, 'orthoScale': 0.34}),
        ('head_three_quarter', (4.2, -4.2, 'head'), {'width': 360, 'height': 360, 'orthoScale': 0.34}),
        # the face close-up for C11 (eyes, brows, lashes, lips at 2.5 px per mm)
        ('face', (0, -6, 'face'), {'width': 520, 'height': 520, 'orthoScale': 0.2}),
    ]
    for name, (x, y, mode), fmt in shots:
        scene.render.resolution_x = fmt['width']
        scene.render.resolution_y = fmt['height']
        scene.render.resolution_percentage = 100
        cam_d.ortho_scale = fmt['orthoScale']
        cz = (head_top - 0.12) if mode == 'head' else (head_top - 0.13) if mode == 'face' else fmt['centerZ']
        cam.location = (x, y, cz)
        cam.rotation_euler = (Vector((0, 0, cz)) - Vector((x, y, cz))).to_track_quat('-Z', 'Y').to_euler()
        path = os.path.join(out_dir, f'{name}.png')
        scene.render.filepath = path
        bpy.ops.render.render(write_still=True)
        files[name] = os.path.basename(path)
    return files


# ---------------------------------------------------------------------------------------------------------------------

def solve(req, B0, uvs, faces, groups, body_faces, sk, ia, skin=None):
    T = req['proportions']
    axial, uniform, vertical = {}, {}, {}
    hist = []
    rig = body = None
    for it in range(ITERATIONS + 1):
        # the factors are recorded rounded; build with exactly the recorded values so a rebuild is identical
        axial = {k: round(v, 5) for k, v in axial.items()}
        uniform = {k: round(v, 5) for k, v in uniform.items()}
        vertical = {k: round(v, 5) for k, v in vertical.items()}
        clear_scene()
        B, heads, tails, planes = sk.deform(B0, axial, uniform, vertical)
        rig, body, used = build_objects('GenBody', B, uvs, faces, groups, body_faces, sk, heads, tails, planes, skin)
        reference_pose(rig)
        ia.acting.ground_all(rig)
        bpy.context.view_layer.update()
        seg = segment_measures(rig, ia)
        P = world_verts(body)
        top = float(P[:, 2].max()) - float(P[:, 2].min())
        eye = (rig.matrix_world @ rig.pose.bones['eye.L'].head).z - float(P[:, 2].min())
        sh = sum((rig.matrix_world @ rig.pose.bones[f'upperarm01.{s}'].head).z for s in SIDES) / 2 - float(P[:, 2].min())
        foot = {}
        for s in SIDES:
            ids = group_verts(body, subtree(sk, f'foot.{s}'), 0.5)
            fy = P[ids, 1]
            foot[s] = float(fy.max() - fy.min())
        ankle = {s: (rig.matrix_world @ rig.pose.bones[f'lowerleg02.{s}'].tail).z - float(P[:, 2].min()) for s in SIDES}
        err = {
            'stature': top - req['height'], 'eye': eye - T['heights']['eye'], 'shoulder': sh - T['heights']['shoulder'],
            **{f'{k}.{s}': seg[s][k] - T['sides'][s][k] for s in SIDES for k in ('upperArm', 'forearm', 'hand', 'thigh', 'shin', 'shoulderHalfWidth', 'hipHalfWidth')},
            **{f'foot.{s}': foot[s] - T['sides'][s]['foot'] for s in SIDES},
            **{f'ankle.{s}': ankle[s] - T['heights']['ankle'] for s in SIDES},
        }
        hist.append({k: round(v * 1000, 2) for k, v in err.items()})  # mm
        log(f'FAE_GEN_SOLVE it={it} max|err|={max(abs(v) for v in err.values()) * 1000:.2f} mm')
        if it == ITERATIONS:
            break
        # update the factors from the measured errors (each factor scales the span that carries its error)
        for s in SIDES:
            tg, ms = T['sides'][s], seg[s]
            for bones, k in ((LEG_UP, 'thigh'), (LEG_LO, 'shin'), (ARM_UP, 'upperArm'), (ARM_LO, 'forearm')):
                r = tg[k] / ms[k]
                for b in bones:
                    axial[f'{b}.{s}'] = axial.get(f'{b}.{s}', 1.0) * r
            uniform[f'wrist.{s}'] = uniform.get(f'wrist.{s}', 1.0) * tg['hand'] / ms['hand']
            uniform[f'foot.{s}'] = uniform.get(f'foot.{s}', 1.0) * tg['foot'] / foot[s]
            # the ankle over the sole: the foot's height below the ankle (its length is set by the uniform scale)
            v = vertical.get(f'foot.{s}', 1.0) * T['heights']['ankle'] / ankle[s]
            vertical[f'foot.{s}'] = min(max(v, FOOT_VERTICAL[0]), FOOT_VERTICAL[1])
            span = ms['clavicleSpan']
            axial[f'clavicle.{s}'] = axial.get(f'clavicle.{s}', 1.0) * (span + tg['shoulderHalfWidth'] - ms['shoulderHalfWidth']) / span
            span = ms['pelvisSpan']
            axial[f'pelvis.{s}'] = axial.get(f'pelvis.{s}', 1.0) * (span + tg['hipHalfWidth'] - ms['hipHalfWidth']) / span
        # trunk: shoulders to their height over the (already corrected) legs; neck: eyes; head: eye to vertex
        hip_z = sum((rig.matrix_world @ rig.pose.bones[f'upperleg01.{s}'].head).z for s in SIDES) / 2 - float(P[:, 2].min())
        trunk = sh - hip_z
        leg_err = sum(T['sides'][s]['thigh'] + T['sides'][s]['shin'] - seg[s]['thigh'] - seg[s]['shin'] for s in SIDES) / 2
        want_trunk = T['heights']['shoulder'] - (hip_z + leg_err)
        k = want_trunk / trunk
        for b in SPINE:
            axial[b] = axial.get(b, 1.0) * k
        neck_span = eye - sh
        want_neck = (T['heights']['eye'] - T['heights']['shoulder'])
        k = want_neck / neck_span
        for b in NECK:
            axial[b] = axial.get(b, 1.0) * k
        uniform['head'] = uniform.get('head', 1.0) * (req['height'] - T['heights']['eye']) / (top - eye)
    factors = {'axial': {k: round(v, 5) for k, v in sorted(axial.items())}, 'uniform': {k: round(v, 5) for k, v in sorted(uniform.items())},
               'vertical': {k: round(v, 5) for k, v in sorted(vertical.items())}}
    return rig, body, factors, hist


def main():
    t0 = time.time()
    argv = sys.argv[sys.argv.index('--') + 1:]
    req = json.load(open(argv[0]))
    out_dir = argv[1]
    os.makedirs(out_dir, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    global ia
    import identity_asset as ia  # noqa: E402  (P0 and its measurement: the calibration's own)
    stages = {}
    B0, uvs, faces, groups, body_faces, body_ids, applied, surface = shaped_base(req)
    stages['shape'] = round(time.time() - t0, 2)
    sk = Skeleton(B0)
    rest = None
    if REST_SMOOTHING:
        sk.Wd, rest = rest_weights(sk, faces, body_faces, REST_SMOOTHING)
    t1 = time.time()
    sm = SKIN_SMOOTHING
    skin, smoothed_vertices = smoothed_skin(sk, faces, body_faces, sm['iterations'], sm['alpha'], sm['maxInfluences'])
    rig, body, factors, hist = solve(req, B0, uvs, faces, groups, body_faces, sk, ia, skin)
    stages['solve'] = round(time.time() - t1, 2)
    t1 = time.time()
    meas, P = measure_body(rig, body, sk, req, ia)
    seg = segment_measures(rig, ia)
    meas['sides'] = {s: {k: round(v, 4) for k, v in seg[s].items()} for s in SIDES}
    # the reference for integrity: the same shaped base without skeletal proportioning, in the same pose
    body_faces_local = [list(p.vertices) for p in body.data.polygons]
    P_gen = world_verts(body)
    rig_ref_state = (rig, body)
    clear_scene()
    B_ref, h_ref, t_ref, pl_ref = sk.deform(B0, {}, {})
    rig_ref, body_ref, _ = build_objects('RefBody', B_ref, uvs, faces, groups, body_faces, sk, h_ref, t_ref, pl_ref, skin)
    bpy.context.view_layer.update()
    P_ref_bind = world_verts(body_ref)
    used = sorted({i for k in body_faces for i in faces[k][0]})
    labels = [sk.names[int(np.argmax(sk.W[i]))] if sk.weighted[i] else '-' for i in used]
    c10_ref = deformation(rig_ref, body_ref, P_ref_bind, body_faces_local, labels)
    reference_pose(rig_ref)
    ia.acting.ground_all(rig_ref)
    bpy.context.view_layer.update()
    P_ref = world_verts(body_ref)
    clear_scene()
    B, heads, tails, planes = sk.deform(B0, factors['axial'], factors['uniform'], factors.get('vertical'))
    rig, body, _ = build_objects('GenBody', B, uvs, faces, groups, body_faces, sk, heads, tails, planes, skin)
    which = req.get('proxies', [p[0] for p in PROXIES])
    proxies = build_proxies(B0, sk, rig, which, factors)
    bpy.context.view_layer.update()
    P_gen_bind = world_verts(body)
    c10 = deformation(rig, body, P_gen_bind, body_faces_local, labels)
    reference_pose(rig)
    ia.acting.ground_all(rig)
    bpy.context.view_layer.update()
    P_gen2 = world_verts(body)
    if not np.allclose(P_gen, P_gen2, atol=1e-7):
        raise RuntimeError('the rebuilt body differs from the solved one (non-deterministic build)')
    # C4 judges what the generator does to the geometry: the bind (rest) pose, where proportioning acts. The same
    # check in P0 is kept as a diagnostic: P0 aims the arms straight down, and linear blend skinning with the default
    # weights pushes the upper arm into the torso (the unproportioned reference body already self-intersects there),
    # so P0 numbers mix the pose's own skinning artefact with the generator's work.
    integ = integrity(body, P_ref_bind, P_gen_bind, body_faces_local, labels)
    integ['poseP0'] = integrity(body, P_ref, P_gen2, body_faces_local, labels)
    # proxies against the skin, bind pose: the same fit on the unproportioned reference gives the pairs the assets
    # already have (lashes rooted in the lid, for example); new pairs are what the generated head does to them
    integ['proxies'] = {}
    integ['proxyFrame'] = {'frame': 'reference head', 'quantumM': HEAD_FRAME_QUANTUM, 'skin': 'numpy float64'}
    back = head_frame(sk, factors)
    # the skin as numpy built it (float64): the Blender mesh stores it in float32, whose rounding alone flips contact
    # pairs (1.4.0 first used the mesh and kept 1-4 such pairs); the bind pose is the built geometry itself
    S_ref, S_gen = B_ref[used], B[used]
    for S, M in ((S_ref, P_ref_bind), (S_gen, P_gen_bind)):
        if not np.allclose(S, M, atol=1e-6):
            raise RuntimeError('the bind-pose mesh differs from the numpy skin it was built from')
    for name in sorted(proxies):
        clo = read_mhclo(os.path.join(mh.ROOT, 'proxies', next(p[1] for p in PROXIES if p[0] == name)))
        pf = proxies[name]['faces']
        h0 = canonical_hits(proxy_positions(B0, sk, clo, name, {'axial': {}, 'uniform': {}}), pf, S_ref, body_faces_local)
        h1 = canonical_hits(proxy_positions(B0, sk, clo, name, factors), pf, S_gen, body_faces_local, back)
        btris = tris_of(body_faces_local)
        new_at = sorted({labels[v] for _, b in sorted(h1 - h0)[:50] for v in btris[b]})
        integ['proxies'][name] = {'vertices': len(proxies[name]['obj'].data.vertices), 'skinHitsReference': len(h0),
                                  'skinHitsGenerated': len(h1), 'new': len(h1 - h0), 'newAt': new_at}
    ghash = geometry_hash(P_gen2, body_faces_local, rig)
    phash = proxy_hash(proxies) if proxies else None
    stages['measure'] = round(time.time() - t1, 2)
    t1 = time.time()
    glb = os.path.join(out_dir, 'body.glb')
    bpy.ops.object.select_all(action='DESELECT')
    bpy.ops.export_scene.gltf(filepath=glb, export_format='GLB', use_selection=False, export_apply=True, export_skins=True,
                              export_animations=False, export_yup=True)
    # rig and body for the production builder (cast[].body; builder.py appends them and dresses them): bind pose, no
    # material (the costume hides the body), no proxies (the sealed suit's hood covers the face)
    ia.pose.reset(rig)
    blend = os.path.join(out_dir, 'body.blend')
    bpy.data.libraries.write(blend, {rig, body}, fake_user=False, compress=True)
    stages['export'] = round(time.time() - t1, 2)
    t1 = time.time()
    # neutral references in the bind pose (the generated geometry itself, free of the P0 arm-skinning artefact)
    ia.pose.reset(rig)
    ia.acting.ground_all(rig)
    views = render_views(body, out_dir, req) if req.get('views', {}).get('enabled', True) else {}
    stages['views'] = round(time.time() - t1, 2)
    doc = {
        'generator': GENERATOR, 'generatorVersion': GENERATOR_VERSION,
        'blender': bpy.app.version_string, 'requestHash': req.get('requestHash'),
        'id': req.get('id'), 'appliedTargets': applied, 'surfaceTargets': surface, 'factors': factors, 'solverErrorsMm': hist,
        'skin': {**SKIN_SMOOTHING, 'zone': list(SHOULDER_ZONE), 'smoothedVertices': smoothed_vertices},
        'restWeights': {'zones': REST_SMOOTHING, 'smoothed': rest, 'rigidProxies': sorted(RIGID_PROXIES)},
        'experiment': EXPERIMENT or None,
        'measurements': meas, 'integrity': integ, 'deformation': {'generated': c10, 'reference': c10_ref}, 'geometryHash': ghash, 'proxyHash': phash,
        'proxies': sorted(proxies),
        'files': {'glb': 'body.glb', 'glbBytes': os.path.getsize(glb), 'blend': 'body.blend', 'blendObjects': [rig.name, body.name], 'views': views},
        'timing': {**stages, 'total': round(time.time() - t0, 2)},
        'peakRssMb': round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1),
    }
    with open(os.path.join(out_dir, 'result.json'), 'w') as f:
        json.dump(doc, f, indent=2, sort_keys=True)
    log(f'FAE_GEN_OK {req.get("id")} hash={ghash} total={doc["timing"]["total"]}s')


if __name__ == '__main__':
    try:
        main()
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        print(f'FAE_GEN_ERROR {type(e).__name__}: {e}', flush=True)
        sys.exit(1)
