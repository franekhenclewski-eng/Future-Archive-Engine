"""
Locomotion 2.0.0 legs of the Cycles adapter, and the foot and leg measurement of a built rig.

The scene contract (src/core/scene-contract.ts, 2.0.0) carries each character's locomotion plan sampled per frame
(src/engines/character/gait, drawer 'identity'): the root, heading, pelvis and, per foot, the sole frame, the toe
angle and the ankle target. Blender plans nothing; this module puts the body exactly on that plan:

  pelvis  the armature object: its rotation is the plan's heading + pelvis yaw about Z and the pelvis list about the
          forward axis, its location puts the rest hip centre on the plan's hip centre (root + pelvis offset)
  legs    analytic two-bone IK in armature space (solve_leg): the knee lies in the plane of the hip, the ankle target
          and the rest knee direction turned by the foot's yaw; the knee is a hinge, so aiming adds no twist; the
          upperleg02/lowerleg02 twist bones stay at rest; the miss (target beyond reach) is returned, never hidden
  foot    the plan's sole orientation exactly (sole frame: x left, y up, z forward; origin = the ankle projected
          onto the sole plane at rest)
  toes    every proximal toe bone turns about one lateral line through the MTP joint (the head of MTP_TOE), so the
          toe segment is rigid and turns by the plan's toe angle

measure(rig) records the same geometry from the built rig in the rest pose: the leg's joint distances and the sole-
frame foot (ankle height, heel pivot, MTP joint, ball, tip, half width and the sagittal envelopes of the foot and toe
segments), from the evaluated meshes the rig wears. identity_asset.py writes it into the identity's measurements;
the plan's identity drawer reads it from src/engines/character/measurements.json, so the plan's foot is this foot.

ContactProbe reads, at the current frame, what the metrics (src/engines/character/contact-metrics.ts) measure: the
bone-attached reference points (heel = heel pivot on the foot bone, ball and tip on the MTP toe bone), the joints and
the lowest evaluated mesh vertex per foot region.

Coordinates here are armature space unless named world: Z up, the rig faces -Y, its left is +X.
This module must not import parity.py or pose_source.py (the production cache key follows render_contract.py's
static imports; tests/character-production-rig.test.ts).
"""
import math

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

# PLAN_WALK.heelStrike and PLAN_WALK.toeLimit (src/engines/character/gait/params.ts): the heel pivot is the lowest
# foot point at the nominal heel-strike pitch; tests/cycles-locomotion-contract.test.ts keeps the numbers equal
HS_DEG = 14.0
TOE_LIMIT_DEG = 55.0
# the pinned toe bone: its head is the MTP joint line, its frame carries the ball and tip reference points
MTP_TOE = 'toe3-1'
ENVELOPE_POINTS = 24
# a vertex belongs to a foot when the foot and toe bones carry at least this much of its weight
FOOT_WEIGHT = 0.5
# ... and counts for the lowest drawn point of that foot (meshMin) from this much
MESH_WEIGHT = 0.05
# sole frame (x left, y up, z forward) -> armature (the rig faces -Y, left is +X, Z up)
S0 = Matrix(((1.0, 0.0, 0.0), (0.0, 0.0, -1.0), (0.0, 1.0, 0.0)))
# y-up world (the contract) -> Blender world: (x, y, z) -> (x, -z, y)
Y_TO_Z = Matrix.Rotation(math.radians(90.0), 3, 'X')
SIDES = ('L', 'R')


def zup(v):
    return Vector((v[0], -v[2], v[1]))


def yup(v):
    return [v[0], v[2], -v[1]]


def quat_matrix(q):
    """3x3 rotation of a contract quaternion [x, y, z, w] (y-up)."""
    return Quaternion((q[3], q[0], q[1], q[2])).to_matrix()


def _frame(u, n):
    """Orthonormal frame (columns) whose first axis is u and whose second axis is n made perpendicular to u."""
    e1 = u.normalized()
    e2 = n - e1 * n.dot(e1)
    if e2.length < 1e-9:
        e2 = Vector((1.0, 0.0, 0.0)) - e1 * e1.x
    e2.normalize()
    e3 = e1.cross(e2)
    return Matrix((e1, e2, e3)).transposed()


def _tr(p):
    return Matrix.Translation(p)


def _m4(r3, head):
    m = r3.to_4x4()
    m.translation = head
    return m


def toe_roots(rig, s):
    """The proximal toe bones of a side (children of the foot bone)."""
    return sorted(b.name for b in rig.data.bones if b.parent is not None and b.parent.name == f'foot.{s}' and b.name.startswith('toe'))


# ---------------------------------------------------------------- the rig at rest

class Rest:
    """Rest-pose leg chain of a rig (armature space), computed once per rig."""

    def __init__(self, rig, sole_z):
        b = rig.data.bones
        self.sole_z = sole_z
        self.side = {}
        hips = []
        for s in SIDES:
            H = b[f'upperleg01.{s}'].head_local.copy()
            K = b[f'lowerleg01.{s}'].head_local.copy()
            A = b[f'foot.{s}'].head_local.copy()
            hips.append(H)
            u0 = (A - H).normalized()
            kv = K - H
            v0 = kv - u0 * kv.dot(u0)  # the rest knee direction, off the hip-ankle line
            if v0.length < 1e-6:
                v0 = Vector((0.0, -1.0, 0.0))
            v0.normalize()
            n0 = v0.cross(u0).normalized()  # the knee hinge axis at rest
            toes = toe_roots(rig, s)
            self.side[s] = {
                'H': H, 'K': K, 'A': A,
                'l1': (K - H).length, 'l2': (A - K).length,
                'v0': v0, 'n0': n0,
                'Ft0': _frame(K - H, n0), 'Fs0': _frame(A - K, n0),
                'hip': b[f'upperleg01.{s}'].matrix_local.copy(),
                'knee': b[f'lowerleg01.{s}'].matrix_local.copy(),
                'foot': b[f'foot.{s}'].matrix_local.copy(),
                'toes': {t: b[t].matrix_local.copy() for t in toes},
                'mtp': b[f'{MTP_TOE}.{s}'].head_local.copy(),
                'origin': Vector((A.x, A.y, sole_z)),
            }
        self.hip_centre = (hips[0] + hips[1]) / 2

    def to_arm(self, s, z, y, x=0.0):
        """Armature point of the rest sole-frame point (forward z, up y, left x) of side s."""
        return self.side[s]['origin'] + S0 @ Vector((x, y, z))


# ---------------------------------------------------------------- posing

def place(rig, rest, root, heading, pelvis, prev_heading=None):
    """Armature object on the plan's pelvis: rotation Rz(heading + yaw) Ry(-list), the rest hip centre on the plan's
    hip centre. The heading is unwrapped against the previous frame's. Returns the heading used."""
    h = heading + pelvis['yaw']
    if prev_heading is not None:
        h = prev_heading + (h - prev_heading + math.pi) % (2 * math.pi) - math.pi
    rig.rotation_mode = 'XYZ'
    rig.rotation_euler = (0.0, -pelvis['list'], h)
    R = rig.rotation_euler.to_matrix()
    centre = zup(root) + zup(pelvis['offset'])
    rig.location = centre - R @ rest.hip_centre
    rig.scale = (1.0, 1.0, 1.0)
    return h


def object_matrix(rig):
    """The object transform place() set (without a depsgraph update)."""
    m = rig.rotation_euler.to_matrix().to_4x4()
    m.translation = rig.location
    return m


def solve_leg(rig, rest, s, ankle_w, sole_q, toe, obj=None):
    """Pose one leg so that its ankle is at ankle_w (world, y-up contract point), its sole has the plan orientation
    sole_q (contract quaternion) and its toes are bent by `toe` (rad, > 0 = toes up relative to the foot). The pelvis
    must be placed first (place). Returns the miss in metres: how far the target is beyond the leg's reach (0 = on
    target). Sets matrix_basis of upperleg01, lowerleg01, foot and the proximal toe bones; the twist bones stay at
    rest."""
    r = rest.side[s]
    M = obj if obj is not None else object_matrix(rig)
    Minv = M.inverted()
    Rinv = M.to_3x3().inverted()
    T = Minv @ zup(ankle_w)
    R_sole = Rinv @ Y_TO_Z @ quat_matrix(sole_q)  # sole frame -> armature
    H, l1, l2 = r['H'], r['l1'], r['l2']
    dv = T - H
    d = dv.length
    u = dv.normalized() if d > 1e-9 else Vector((0.0, 0.0, -1.0))
    miss = 0.0
    lo, hi = abs(l1 - l2) + 1e-6, l1 + l2 - 1e-7
    if d > hi:
        miss, d = d - hi, hi
    elif d < lo:
        miss, d = lo - d, lo
    cos_a = max(-1.0, min(1.0, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)))
    a = math.acos(cos_a)
    # pole: the rest knee direction turned by the sole's yaw (the knee follows the foot, no extra twist)
    f = R_sole @ Vector((0.0, 0.0, 1.0))
    psi = math.atan2(f.x, -f.y)
    pole = Matrix.Rotation(psi, 3, 'Z') @ r['v0']
    v = pole - u * pole.dot(u)
    if v.length < 1e-6:
        v = Matrix.Rotation(psi, 3, 'Z') @ Vector((0.0, -1.0, 0.0))
        v = v - u * v.dot(u)
    v.normalize()
    t_dir = u * math.cos(a) + v * math.sin(a)
    K = H + t_dir * l1
    A = H + u * d
    n1 = v.cross(u).normalized()
    R1 = _frame(t_dir, n1) @ r['Ft0'].transposed()
    R2 = _frame(A - K, n1) @ r['Fs0'].transposed()
    hip_r, knee_r, foot_r = r['hip'], r['knee'], r['foot']
    M_hip = _m4(R1 @ hip_r.to_3x3(), H)
    M_knee = _m4(R2 @ knee_r.to_3x3(), K)
    M_foot = _m4(R_sole @ S0.transposed() @ foot_r.to_3x3(), A)
    pb = rig.pose.bones
    # pelvis.* and root are at rest: upperleg01's parent chain is its rest
    pb[f'upperleg01.{s}'].matrix_basis = hip_r.inverted() @ M_hip
    pb[f'upperleg02.{s}'].matrix_basis = Matrix.Identity(4)
    pb[f'lowerleg01.{s}'].matrix_basis = (M_hip @ hip_r.inverted() @ knee_r).inverted() @ M_knee
    pb[f'lowerleg02.{s}'].matrix_basis = Matrix.Identity(4)
    pb[f'foot.{s}'].matrix_basis = (M_knee @ knee_r.inverted() @ foot_r).inverted() @ M_foot
    bend = _tr(r['mtp']) @ Matrix.Rotation(-toe, 4, 'X') @ _tr(-r['mtp'])
    for name, tr in r['toes'].items():
        pb[name].matrix_basis = tr.inverted() @ bend @ tr
    return miss


# ---------------------------------------------------------------- keying

def key_pose(rig, frame, prev, bones=None):
    """Key the evaluated pose of every bone (constraints included) as plain location + rotation, keeping each
    bone's quaternion in the hemisphere of its previous key (no long-way-round interpolation). `prev` maps bone
    names to the last keyed quaternion and is updated."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = rig.evaluated_get(dg)
    mats = {p.name: ev.pose.bones[p.name].matrix.copy() for p in rig.pose.bones}
    for p in rig.pose.bones:
        if bones is not None and p.name not in bones:
            continue
        rest = p.bone.matrix_local
        if p.parent:
            local = (p.parent.bone.matrix_local.inverted() @ rest).inverted() @ mats[p.parent.name].inverted() @ mats[p.name]
        else:
            local = rest.inverted() @ mats[p.name]
        loc, q, _ = local.decompose()
        last = prev.get(p.name)
        if last is not None and q.dot(last) < 0:
            q.negate()
        prev[p.name] = q.copy()
        p.rotation_mode = 'QUATERNION'
        p.rotation_quaternion = q
        p.location = loc if loc.length > 1e-7 else Vector((0.0, 0.0, 0.0))
        p.keyframe_insert('rotation_quaternion', frame=frame)
        p.keyframe_insert('location', frame=frame)


def pose_locals(rig):
    """The evaluated pose as local (location, quaternion) per bone, constraints included."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = rig.evaluated_get(dg)
    mats = {p.name: ev.pose.bones[p.name].matrix.copy() for p in rig.pose.bones}
    out = {}
    for p in rig.pose.bones:
        rest = p.bone.matrix_local
        if p.parent:
            local = (p.parent.bone.matrix_local.inverted() @ rest).inverted() @ mats[p.parent.name].inverted() @ mats[p.name]
        else:
            local = rest.inverted() @ mats[p.name]
        loc, q, _ = local.decompose()
        out[p.name] = (loc, q)
    return out


def apply_locals(rig, a, b=None, w=0.0):
    """Set the pose from pose_locals() output a, or from a blended towards b by w (0..1). Removes constraints."""
    for p in rig.pose.bones:
        for c in list(p.constraints):
            p.constraints.remove(c)
        la, qa = a[p.name]
        if b is not None and w > 0:
            lb, qb = b[p.name]
            if qa.dot(qb) < 0:
                qb = -qb
            q = qa.slerp(qb, w)
            loc = la.lerp(lb, w)
        else:
            q, loc = qa, la
        p.rotation_mode = 'QUATERNION'
        p.rotation_quaternion = q
        p.location = loc


# ---------------------------------------------------------------- measurement

def _weights(me, names):
    """Per evaluated vertex: summed weight of the vertex groups in `names` (dict group index -> name)."""
    out = np.zeros(len(me.vertices))
    for i, v in enumerate(me.vertices):
        w = 0.0
        for g in v.groups:
            if g.group in names:
                w += g.weight
        out[i] = w
    return out


def _coords(me):
    a = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get('co', a)
    return a.reshape(-1, 3)


def foot_meshes(rig):
    """Rendered meshes parented to the rig that carry foot or toe weights: {side: [(object, foot weights, toe
    weights)]} over the EVALUATED mesh's vertices (rest topology = posed topology)."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    out = {s: [] for s in SIDES}
    for o in bpy.data.objects:
        if o.type != 'MESH' or o.parent != rig or o.hide_render:
            continue
        idx = {g.index: g.name for g in o.vertex_groups}
        me = o.evaluated_get(dg).data
        if not len(me.vertices):
            continue
        for s in SIDES:
            foot = {i: n for i, n in idx.items() if n == f'foot.{s}'}
            toe = {i: n for i, n in idx.items() if n.startswith('toe') and n.endswith(f'.{s}')}
            if not foot and not toe:
                continue
            wf, wt = _weights(me, foot), _weights(me, toe)
            if float((wf + wt).max()) < MESH_WEIGHT:
                continue
            out[s].append((o, wf, wt))
    return out


def _arm_coords(rig, o, dg):
    me = o.evaluated_get(dg).data
    c = _coords(me)
    m = np.array(rig.matrix_world.inverted() @ o.matrix_world)
    return c @ m[:3, :3].T + m[:3, 3]


def _support(points, lo=-80.0, hi=80.0, step=0.5):
    """The points of a sagittal outline (z, y) that are lowest at some pitch in [lo, hi] degrees (pitchPoint's y:
    z sin + y cos), in pitch order, at most ENVELOPE_POINTS."""
    if not len(points):
        return []
    P = np.asarray(points)
    seen, order = set(), []
    th = lo
    while th <= hi + 1e-9:
        r = math.radians(th)
        y = P[:, 0] * math.sin(r) + P[:, 1] * math.cos(r)
        k = int(np.argmin(y))
        if k not in seen:
            seen.add(k)
            order.append(k)
        th += step
    if len(order) > ENVELOPE_POINTS:
        keep = [order[round(i * (len(order) - 1) / (ENVELOPE_POINTS - 1))] for i in range(ENVELOPE_POINTS)]
        order = list(dict.fromkeys(keep))
    return [[float(P[k, 0]), float(P[k, 1])] for k in order]


def _lowest_at(points, theta_deg):
    """lowestAt of gait/body.ts: the point lowest at pitch theta (ties: the rearmost)."""
    r = math.radians(theta_deg)
    best, best_y = None, math.inf
    for z, y in points:
        yy = z * math.sin(r) + y * math.cos(r)
        if yy < best_y - 1e-12 or (abs(yy - best_y) <= 1e-12 and best is not None and z < best[0]):
            best, best_y = [z, y], yy
    return best


def measure(rig):
    """Leg and foot geometry of a built rig in its rest pose (sole frame, metres), as the plan's identity drawer
    reads it, plus the per-side details. The pose is left as it was."""
    keep = rig.data.pose_position
    rig.data.pose_position = 'REST'
    try:
        bpy.context.view_layer.update()
        dg = bpy.context.evaluated_depsgraph_get()
        meshes = foot_meshes(rig)
        per = {}
        for s in SIDES:
            pts, wfs, wts = [], [], []
            for o, wf, wt in meshes[s]:
                pts.append(_arm_coords(rig, o, dg))
                wfs.append(wf)
                wts.append(wt)
            P, WF, WT = np.concatenate(pts), np.concatenate(wfs), np.concatenate(wts)
            sel = (WF + WT) >= FOOT_WEIGHT
            per[s] = (P[sel], WF[sel], WT[sel])
        sole_z = float(min(per[s][0][:, 2].min() for s in SIDES))
        rest = Rest(rig, sole_z)
        sides = {}
        for s in SIDES:
            P, WF, WT = per[s]
            o = rest.side[s]['origin']
            local = (P - np.array(o)) @ np.array(S0)  # rows: armature offsets -> sole (x, y, z)
            toe = WT > WF
            foot_zy = local[~toe][:, [2, 1]]
            toe_zy = local[toe][:, [2, 1]]
            mtp = S0.transposed() @ (rest.side[s]['mtp'] - o)
            bottom = toe_zy[toe_zy[:, 1] <= float(toe_zy[:, 1].min()) + 0.0005]
            env_foot = _support(foot_zy)
            env_toe = _support(toe_zy)
            sides[s] = {
                'ankle': rest.side[s]['A'].z - sole_z,
                'heelPivot': _lowest_at(env_foot, HS_DEG),
                'mtp': [mtp.z, mtp.y],
                'ball': [mtp.z, float(toe_zy[:, 1].min())],
                'tip': [float(bottom[:, 0].max()), float(toe_zy[:, 1].min())],
                'halfWidth': float(local[:, 0].max() - local[:, 0].min()) / 2,
                'envFoot': foot_zy,
                'envToe': toe_zy,
                'hipHeight': rest.side[s]['H'].z - sole_z,
                'thigh': rest.side[s]['l1'],
                'shin': rest.side[s]['l2'],
                'hipHalfWidth': abs(rest.side[s]['H'].x - rest.hip_centre.x),
            }
        L, R = sides['L'], sides['R']
        avg = lambda k: (L[k] + R[k]) / 2  # noqa: E731
        avg2 = lambda k: [(L[k][0] + R[k][0]) / 2, (L[k][1] + R[k][1]) / 2]  # noqa: E731
        env_foot = _support(np.concatenate([L['envFoot'], R['envFoot']]))
        env_toe = _support(np.concatenate([L['envToe'], R['envToe']]))
        r5 = lambda v: round(float(v), 5) + 0.0  # noqa: E731
        r5p = lambda p: [r5(p[0]), r5(p[1])]  # noqa: E731
        foot = {
            'ankleSole': r5(avg('ankle')),
            'heelPivot': r5p(_lowest_at(env_foot, HS_DEG)),
            'mtp': r5p(avg2('mtp')),
            'mtpBone': MTP_TOE,
            'ball': r5p(avg2('ball')),
            'tip': r5p(avg2('tip')),
            'halfWidth': r5(avg('halfWidth')),
            'toeBones': [t.rsplit('.', 1)[0] for t in toe_roots(rig, 'L')],
            'toeLimit': r5(math.radians(TOE_LIMIT_DEG)),
            'envelope': {'foot': [r5p(p) for p in env_foot], 'toe': [r5p(p) for p in env_toe]},
        }
        leg = {
            'hipHeight': r5(avg('hipHeight')),
            'hipHalfWidth': r5(avg('hipHalfWidth')),
            'thigh': r5(avg('thigh')),
            'shin': r5(avg('shin')),
        }
        detail = {s: {k: (r5(v) if isinstance(v, float) else r5p(v)) for k, v in sides[s].items() if not k.startswith('env')} for s in SIDES}
        return {'foot': foot, 'restLeg': leg, 'soleZ': r5(sole_z), 'sides': detail}
    finally:
        rig.data.pose_position = keep
        bpy.context.view_layer.update()


def geometry_mismatch(measured, contract_geo, limit=0.002):
    """Differences over `limit` (m) between a rig's measure() and the contract's plan geometry (drawer identity):
    (kind, field, measured, contract) tuples; kind is 'leg-geometry-mismatch' or 'foot-geometry-mismatch'."""
    out = []
    leg, foot = contract_geo.get('leg') or {}, contract_geo.get('foot') or {}
    for k in ('hipHeight', 'hipHalfWidth', 'thigh', 'shin'):
        if k in leg and abs(measured['restLeg'][k] - leg[k]) > limit:
            out.append(('leg-geometry-mismatch', k, measured['restLeg'][k], leg[k]))
    m = measured['foot']
    if 'ankle' in foot and abs(m['ankleSole'] - foot['ankle']) > limit:
        out.append(('foot-geometry-mismatch', 'ankle', m['ankleSole'], foot['ankle']))
    for k in ('heelPivot', 'mtp', 'ball', 'tip'):
        if k in foot and math.hypot(m[k][0] - foot[k][0], m[k][1] - foot[k][1]) > limit:
            out.append(('foot-geometry-mismatch', k, m[k], foot[k]))
    return out


# ---------------------------------------------------------------- contact probe

class ContactProbe:
    """Reads one character's feet at the current (evaluated) frame: the samples of contact-metrics.ts, world y-up."""

    def __init__(self, rig, measured, rest):
        self.rig = rig
        self.rest = rest
        f = measured['foot']
        self.points = {}
        split = (f['heelPivot'][0] + f['mtp'][0]) / 2
        for s in SIDES:
            self.points[s] = {
                'heel': rest.to_arm(s, f['heelPivot'][0], f['heelPivot'][1]),
                'ball': rest.to_arm(s, f['ball'][0], f['ball'][1]),
                'tip': rest.to_arm(s, f['tip'][0], f['tip'][1]),
            }
        # the foot regions of every evaluated vertex, from the rest pose
        keep = rig.data.pose_position
        rig.data.pose_position = 'REST'
        bpy.context.view_layer.update()
        dg = bpy.context.evaluated_depsgraph_get()
        self.meshes = {s: [] for s in SIDES}
        try:
            for s, items in foot_meshes(rig).items():
                o0 = rest.side[s]['origin']
                for o, wf, wt in items:
                    P = _arm_coords(rig, o, dg)
                    z = -(P[:, 1] - o0.y)  # forward
                    on = (wf + wt) >= MESH_WEIGHT
                    main = (wf + wt) >= FOOT_WEIGHT
                    toe = main & (wt > wf)
                    heel = main & ~toe & (z < split)
                    ball = main & ~toe & (z >= split)
                    self.meshes[s].append((o, np.nonzero(on)[0], {'heel': np.nonzero(heel)[0], 'ball': np.nonzero(ball)[0], 'toe': np.nonzero(toe)[0]}))
        finally:
            rig.data.pose_position = keep
            bpy.context.view_layer.update()

    def sample(self, dg):
        """Per side: reference points, ankle, joints, lowest vertex per region and overall (world y-up lists)."""
        rig = self.rig
        ev = rig.evaluated_get(dg)
        mw = rig.matrix_world.copy()
        pb = ev.pose.bones
        out = {}
        for s in SIDES:
            foot = pb[f'foot.{s}']
            toe = pb[f'{MTP_TOE}.{s}']
            r = self.rest.side[s]
            fm = mw @ foot.matrix @ r['foot'].inverted()
            tm = mw @ toe.matrix @ rig.data.bones[f'{MTP_TOE}.{s}'].matrix_local.inverted()
            pts = self.points[s]
            low = {'heel': None, 'ball': None, 'toe': None}
            mesh_min = None
            for o, on, regions in self.meshes[s]:
                me = o.evaluated_get(dg).data
                W = _coords(me)
                m = np.array(o.matrix_world)
                W = W @ m[:3, :3].T + m[:3, 3]
                if len(on):
                    k = on[int(np.argmin(W[on, 2]))]
                    if mesh_min is None or W[k, 2] < mesh_min[2]:
                        mesh_min = W[k].copy()
                for name, ix in regions.items():
                    if len(ix):
                        k = ix[int(np.argmin(W[ix, 2]))]
                        if low[name] is None or W[k, 2] < low[name][2]:
                            low[name] = W[k].copy()
            yu = lambda v: [round(float(v[0]), 6), round(float(v[2]), 6), round(float(-v[1]), 6)]  # noqa: E731
            out[s] = {
                'heel': yu(fm @ pts['heel']),
                'ball': yu(tm @ pts['ball']),
                'tip': yu(tm @ pts['tip']),
                'ankle': yu(mw @ foot.head),
                'regionMin': {k: yu(v if v is not None else mw @ foot.head) for k, v in low.items()},
                'meshMin': yu(mesh_min if mesh_min is not None else mw @ foot.head),
                'joints': {
                    'hip': yu(mw @ pb[f'upperleg01.{s}'].head),
                    'knee': yu(mw @ pb[f'lowerleg01.{s}'].head),
                    'ankle': yu(mw @ foot.head),
                    'toe': yu(mw @ toe.head),
                },
            }
        return out
