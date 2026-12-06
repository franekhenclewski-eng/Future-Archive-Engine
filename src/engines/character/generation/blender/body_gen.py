"""
FAE body generator, provider `mh-skeletal` (Stage 2 Part II): a generation request → a human body mesh with a fitted
skeleton, measured on the built geometry.

  blender -b --factory-startup --python body_gen.py -- <request.json> <out-dir>

The request is written by the FAE character system (src/engines/character/system/generation.ts). It carries every
decision already made: shape-target weights (MakeHuman CC0 macro grid, measure, torso, face and hand targets), the
stature, and the joint-centre proportions the body must have (fae-anthro). Nothing here interprets a character: this
script only executes the request and measures what it built.

Steps:
  1. base mesh + weighted shape targets (MakeHuman CC0 assets, assets/cache/makehuman, sha256-pinned);
  2. uniform scale to the requested stature;
  3. skeletal proportioning: per-bone axial and uniform scale factors, applied to the mesh by linear blend skinning
     with the published skin weights, so the skeleton and the surface change together. The factors are solved
     iteratively against measurements of the actually built body in the reference pose P0 (identity_asset.measure:
     the same measurement the fae-anthro foundation was calibrated with);
  4. the armature is rebuilt from the deformed joints (same 163 bones, same weights);
  5. measurement of the final body (P0 joints, surface heights, girths by cross-section, hands and feet), mesh
     integrity checks (C4) and a geometry fingerprint;
  6. exports: body.glb (skinned, P0), views (front, side, back, head front and three-quarter) rendered in Cycles under a
     neutral clay material and fixed lights and cameras, so bodies can be compared one to one.

Writes <out-dir>/result.json. Exit code 1 on any failure (the error is printed with the prefix FAE_GEN_ERROR).
"""
import hashlib
import json
import math
import os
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
GENERATOR_VERSION = '1.1.1'  # 1.1.0: C4 in the bind pose (P0 kept as poseP0), bind-pose views; 1.1.1: new and removed self-intersection pairs, named
ITERATIONS = 5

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

def shaped_base(req):
    verts, uvs, faces, groups = mh.read_obj(os.path.join(mh.ROOT, 'base.obj'))
    V = np.array(verts, dtype=np.float64)
    applied = {}
    for name, w in sorted(req['targetWeights'].items()):
        if abs(w) < 1e-6:
            continue
        path = os.path.join(mh.ROOT, 'targets', name + '.target')
        if not os.path.exists(path):
            raise RuntimeError(f'target {name} is not in {mh.ROOT}/targets (run scripts/fetch-makehuman.sh)')
        t = mh.read_target(path)
        idx = np.array([r[0] for r in t], dtype=np.int64)
        d = np.array([r[1:] for r in t], dtype=np.float64)
        np.add.at(V, idx, d * w)
        applied[name] = round(w, 6)
    # MakeHuman: decimetres, Y up, facing +Z  →  metres, Z up, facing -Y
    B = np.stack([V[:, 0] * 0.1, -V[:, 2] * 0.1, V[:, 1] * 0.1], axis=1)
    body_faces = [k for k, g in enumerate(groups) if g == 'body']
    body_ids = sorted({i for k in body_faces for i in faces[k][0]})
    z = B[body_ids, 2]
    k = req['height'] / (z.max() - z.min())
    B *= k
    B[:, 2] -= B[body_ids, 2].min()
    return B, uvs, faces, groups, body_faces, body_ids, applied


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

    def transforms(self, axial, uniform):
        """Per bone: P (new head), L (3x3) such that T_b(x) = P + L (x - h_b). Uniform scale is inherited by the
        subtree (head, hands, feet scale as a whole); axial scale is the bone's own (a longer thigh does not stretch the
        shin)."""
        P, L, U = {}, {}, {}
        for n in self.order:
            p = self.bones[n]['parent']
            h, t = self.head[n], self.tail[n]
            d = t - h
            ln = np.linalg.norm(d)
            d = d / ln if ln > 1e-9 else np.array([0.0, 0.0, 1.0])
            U[n] = (U[p] if p else 1.0) * uniform.get(n, 1.0)
            a = axial.get(n, 1.0)
            L[n] = U[n] * (np.eye(3) + (a - 1.0) * np.outer(d, d))
            P[n] = (P[p] + L[p] @ (h - self.head[p])) if p else h.copy()
        return P, L

    def deform(self, B, axial, uniform):
        P, L = self.transforms(axial, uniform)
        out = B.copy()
        idx = np.where(self.weighted)[0]
        acc = np.zeros((len(idx), 3))
        X = B[idx]
        for j, n in enumerate(self.names):
            w = self.W[idx, j]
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

def clear_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.armatures, bpy.data.materials):
        for x in list(coll):
            if x.users == 0:
                coll.remove(x)


def build_objects(name, B, uvs, faces, groups, body_faces, sk, heads, tails, planes):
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
    for bn, vw in sk.weights.items():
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
    ia.reference_pose(rig)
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
    ]
    for name, (x, y, mode), fmt in shots:
        scene.render.resolution_x = fmt['width']
        scene.render.resolution_y = fmt['height']
        scene.render.resolution_percentage = 100
        cam_d.ortho_scale = fmt['orthoScale']
        cz = (head_top - 0.12) if mode == 'head' else fmt['centerZ']
        cam.location = (x, y, cz)
        cam.rotation_euler = (Vector((0, 0, cz)) - Vector((x, y, cz))).to_track_quat('-Z', 'Y').to_euler()
        path = os.path.join(out_dir, f'{name}.png')
        scene.render.filepath = path
        bpy.ops.render.render(write_still=True)
        files[name] = os.path.basename(path)
    return files


# ---------------------------------------------------------------------------------------------------------------------

def solve(req, B0, uvs, faces, groups, body_faces, sk, ia):
    T = req['proportions']
    axial, uniform = {}, {}
    hist = []
    rig = body = None
    for it in range(ITERATIONS + 1):
        # the factors are recorded rounded; build with exactly the recorded values so a rebuild is identical
        axial = {k: round(v, 5) for k, v in axial.items()}
        uniform = {k: round(v, 5) for k, v in uniform.items()}
        clear_scene()
        B, heads, tails, planes = sk.deform(B0, axial, uniform)
        rig, body, used = build_objects('GenBody', B, uvs, faces, groups, body_faces, sk, heads, tails, planes)
        ia.reference_pose(rig)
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
        err = {
            'stature': top - req['height'], 'eye': eye - T['heights']['eye'], 'shoulder': sh - T['heights']['shoulder'],
            **{f'{k}.{s}': seg[s][k] - T['sides'][s][k] for s in SIDES for k in ('upperArm', 'forearm', 'hand', 'thigh', 'shin', 'shoulderHalfWidth', 'hipHalfWidth')},
            **{f'foot.{s}': foot[s] - T['sides'][s]['foot'] for s in SIDES},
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
    factors = {'axial': {k: round(v, 5) for k, v in sorted(axial.items())}, 'uniform': {k: round(v, 5) for k, v in sorted(uniform.items())}}
    return rig, body, factors, hist


def main():
    t0 = time.time()
    argv = sys.argv[sys.argv.index('--') + 1:]
    req = json.load(open(argv[0]))
    out_dir = argv[1]
    os.makedirs(out_dir, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    import identity_asset as ia  # noqa: E402  (P0 and its measurement: the calibration's own)
    stages = {}
    B0, uvs, faces, groups, body_faces, body_ids, applied = shaped_base(req)
    stages['shape'] = round(time.time() - t0, 2)
    sk = Skeleton(B0)
    t1 = time.time()
    rig, body, factors, hist = solve(req, B0, uvs, faces, groups, body_faces, sk, ia)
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
    rig_ref, body_ref, _ = build_objects('RefBody', B_ref, uvs, faces, groups, body_faces, sk, h_ref, t_ref, pl_ref)
    bpy.context.view_layer.update()
    P_ref_bind = world_verts(body_ref)
    ia.reference_pose(rig_ref)
    ia.acting.ground_all(rig_ref)
    bpy.context.view_layer.update()
    P_ref = world_verts(body_ref)
    clear_scene()
    B, heads, tails, planes = sk.deform(B0, factors['axial'], factors['uniform'])
    rig, body, _ = build_objects('GenBody', B, uvs, faces, groups, body_faces, sk, heads, tails, planes)
    bpy.context.view_layer.update()
    P_gen_bind = world_verts(body)
    ia.reference_pose(rig)
    ia.acting.ground_all(rig)
    bpy.context.view_layer.update()
    P_gen2 = world_verts(body)
    if not np.allclose(P_gen, P_gen2, atol=1e-7):
        raise RuntimeError('the rebuilt body differs from the solved one (non-deterministic build)')
    used = sorted({i for k in body_faces for i in faces[k][0]})
    labels = [sk.names[int(np.argmax(sk.W[i]))] if sk.weighted[i] else '-' for i in used]
    # C4 judges what the generator does to the geometry: the bind (rest) pose, where proportioning acts. The same
    # check in P0 is kept as a diagnostic: P0 aims the arms straight down, and linear blend skinning with the default
    # weights pushes the upper arm into the torso (the unproportioned reference body already self-intersects there),
    # so P0 numbers mix the pose's own skinning artefact with the generator's work.
    integ = integrity(body, P_ref_bind, P_gen_bind, body_faces_local, labels)
    integ['poseP0'] = integrity(body, P_ref, P_gen2, body_faces_local, labels)
    ghash = geometry_hash(P_gen2, body_faces_local, rig)
    stages['measure'] = round(time.time() - t1, 2)
    t1 = time.time()
    glb = os.path.join(out_dir, 'body.glb')
    bpy.ops.object.select_all(action='DESELECT')
    bpy.ops.export_scene.gltf(filepath=glb, export_format='GLB', use_selection=False, export_apply=True, export_skins=True,
                              export_animations=False, export_yup=True)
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
        'id': req.get('id'), 'appliedTargets': applied, 'factors': factors, 'solverErrorsMm': hist,
        'measurements': meas, 'integrity': integ, 'geometryHash': ghash,
        'files': {'glb': 'body.glb', 'glbBytes': os.path.getsize(glb), 'views': views},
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
