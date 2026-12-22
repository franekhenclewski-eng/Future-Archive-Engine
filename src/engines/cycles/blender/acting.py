"""
Acting library for the cinematic characters: standing and idle, arm IK with fingertip contact, pressing, pointing,
carried props and grounding. Shared by the Cycles backend (render_contract.py) and the look-dev labs in
poc/character-visual/blender. Moved here from the PoC scenes so there is one implementation.

Conventions: Blender Z up; a rig faces -Y at rest; `s` is the side 'L' / 'R'; times in seconds.
"""
import math

import bpy
from mathutils import Matrix, Quaternion, Vector  # noqa: F401

import costume
import legs
import pose

# On the MakeHuman arm chain an IK pole angle of -90 deg does not aim the elbow at the pole; 180 does (measured,
# docs/character-visual/06-iteration-2.md section 6.6). -90 stays the arm_ik default so iteration 1 reproduces.
POLE_TOWARDS = 180.0


def ground_all(rig):
    """Move the rig so the lowest point of everything it wears (soles included) touches z = 0."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    low = math.inf
    for o in bpy.data.objects:
        if o.type == 'MESH' and o.parent == rig and not o.hide_render:
            ev = o.evaluated_get(dg)
            mw = ev.matrix_world
            if len(ev.data.vertices):
                low = min(low, min((mw @ v.co).z for v in ev.data.vertices))
    rig.location.z -= low
    bpy.context.view_layer.update()


def place(rig, suit, x, y, heading_deg):
    """heading: degrees about Z from the rest facing (-Y)."""
    rig.rotation_mode = 'XYZ'
    rig.rotation_euler = (0, 0, math.radians(heading_deg))
    rig.location = (x, y, rig.location.z)
    ground_all(rig)


def head_empty(rig, name='FocusHead'):
    e = pose.empty(name, (0, 0, 0))
    e.parent = rig
    e.parent_type = 'BONE'
    e.parent_bone = 'head'
    e.location = (0, 0, 0)
    return e


def stand(rig, weight='R', look_yaw=0.0, look_pitch=0.0, t=0.0, breathe=1.0):
    """Natural standing pose with breathing and a slow weight shift at time t (seconds)."""
    pose.reset(rig)
    for s in 'LR':
        pose.arms_down(rig, s, out=0.12, back=0.06, flex=14 + 3 * math.sin(t * 0.7 + (s == 'L')), palm=0)
        pose.relax_hand(rig, s, curl=0.9)
    amt = 0.85 + 0.15 * math.sin(t * 0.45)
    pose.contrapposto(rig, weight, amt)
    b = math.sin(2 * math.pi * t / 4.2) * breathe  # one breath every 4.2 s
    pose.rot(rig, 'spine02', (1, 0, 0), -0.8 * b)
    pose.rot(rig, 'spine03', (1, 0, 0), -0.5 * b)
    pose.rot(rig, 'clavicle.L', (0, 1, 0), 0.6 * b)
    pose.rot(rig, 'clavicle.R', (0, 1, 0), -0.6 * b)
    pose.look(rig, look_yaw + 1.5 * math.sin(t * 0.9), look_pitch + 0.8 * math.sin(t * 1.3))


def key_pose(rig, frame, bones=None):
    for p in rig.pose.bones:
        if bones and p.name not in bones:
            continue
        p.keyframe_insert('rotation_quaternion', frame=frame)


def tablet_prop(rig, s):
    """A data tablet held by its top edge in hand `s`: the tablet lies against the palm side of the fingers, its
    long side along the fingers (rest-space placement from the hand bones, rigid to metacarpal3)."""
    b = rig.data.bones[f'metacarpal3.{s}']
    R3 = b.matrix_local.to_3x3()
    X, Y, Z = R3.col[0].normalized(), R3.col[1].normalized(), R3.col[2].normalized()
    centre = b.tail_local + Y * 0.06 - Z * 0.022
    body = costume.rounded_box(f'Tablet{s}', (0.17, 0.24, 0.011), (0, 0, 0), costume.M.painted('tablet', (0.08, 0.085, 0.09), rough=0.38), bevel=0.005)
    scr = costume.rounded_box(f'TabletScreen{s}', (0.15, 0.2, 0.002), (0, 0, 0), costume.M.emissive('tablet-screen', (0.25, 0.7, 0.8), 1.2), bevel=0.001)
    from mathutils import Matrix
    M4 = Matrix((list(X) + [0], list(Y) + [0], list(Z) + [0], [0, 0, 0, 1])).transposed()
    for ob, off in ((body, 0.0), (scr, 0.0065)):
        bpy.context.view_layer.update()
        ob.matrix_basis = rig.matrix_world @ Matrix.Translation(centre + Z * off) @ M4  # rest placement, rig's world
        costume.attach(ob, rig, f'metacarpal3.{s}')
    return body


def arm_length(rig, s):
    b = rig.data.bones
    return sum(b[f'{n}.{s}'].length for n in ('upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02'))


def shoulder_world(rig, s):
    bpy.context.view_layer.update()
    return rig.matrix_world @ rig.pose.bones[f'upperarm01.{s}'].head


def arm_ik(rig, s, target, pole_local, name, pole_angle=-90.0):
    """IK from the shoulder to the wrist (twist bones locked), pole in the rig's frame relative to the shoulder.

    pole_angle: measured on this rig, -90 (the iteration-1 value, kept as the default so iteration 1 reproduces)
    does NOT put the elbow towards the pole; 180 does (elbow follows the pole's side, back/down). New code passes
    POLE_TOWARDS."""
    t = pose.empty(f'{name}Target{s}', target)
    sh = rig.data.bones[f'upperarm01.{s}'].head_local
    pl = pose.empty(f'{name}Pole{s}', rig.matrix_world @ (sh + Vector(pole_local)))
    for bn in (f'upperarm02.{s}', f'lowerarm02.{s}'):
        q = rig.pose.bones[bn]
        q.lock_ik_x = q.lock_ik_z = True
    c = rig.pose.bones[f'lowerarm02.{s}'].constraints.new('IK')
    c.target = t
    c.pole_target = pl
    c.pole_angle = math.radians(pole_angle)
    c.chain_count = 4
    return t


def fingertip(rig, s, finger='finger2-3'):
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = rig.evaluated_get(dg)
    return rig.matrix_world @ ev.pose.bones[f'{finger}.{s}'].tail


def contact(rig, s, target_empty, goal, iters=6, finger='finger2-3'):
    """Move the wrist target until the fingertip sits on `goal`; returns the remaining error in metres."""
    for _ in range(iters):
        err = goal - fingertip(rig, s, finger)
        if err.length < 0.002:
            break
        target_empty.location += err
    return (goal - fingertip(rig, s, finger)).length


def press_hand(rig, s, amount=1.0):
    """Index extended to press, the other fingers loosely curled, thumb tucked."""
    for i in range(3, 6):
        for j in range(1, 4):
            pose.rot_local(rig, f'finger{i}-{j}.{s}', (1, 0, 0), amount * (40 + 12 * (j - 1)))
    for j in range(1, 4):
        pose.rot_local(rig, f'finger2-{j}.{s}', (1, 0, 0), amount * (8 + 4 * j))
    pose.thumb_in(rig, s, 0.7 * amount)


def point_hand(rig, s, amount=1.0):
    for i in range(3, 6):
        for j in range(1, 4):
            pose.rot_local(rig, f'finger{i}-{j}.{s}', (1, 0, 0), amount * (55 + 15 * (j - 1)))
    pose.thumb_in(rig, s, 0.8 * amount)


def ease(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def idle2(rig, t, look_yaw=0.0, look_pitch=0.0, weight='R', contrapposto=True):
    """Iteration 2 idle: deeper, irregular breathing, a slow weight shift with a posture correction, small
    asynchronous head and hand movements. Two incommensurate periods keep it from looping visibly.

    contrapposto=False (scene contract 2.0.0): no weight shift. The pelvis and both legs are the locomotion plan's
    (legs.py), which already carries the standing sway; a pelvis tilt and a free-leg bend here would move the feet
    off their footprints."""
    pose.reset(rig)
    br = math.sin(2 * math.pi * t / 3.9) + 0.25 * math.sin(2 * math.pi * t / 1.7 + 0.6)
    shift = 0.75 + 0.25 * math.sin(2 * math.pi * t / 6.3)
    for s in 'LR':
        k = 1 if s == 'L' else -1
        pose.arms_down(rig, s, out=0.12 + 0.01 * br, back=0.06, flex=14 + 4 * math.sin(t * 0.8 + (s == 'L') * 1.3), palm=0)
        pose.relax_hand(rig, s, curl=0.85 + 0.12 * math.sin(t * 1.1 + k), thumb=0.55 + 0.1 * math.sin(t * 0.7 + k))
    if contrapposto:
        pose.contrapposto(rig, weight, shift)
    pose.rot(rig, 'spine02', (1, 0, 0), -1.4 * br)
    pose.rot(rig, 'spine03', (1, 0, 0), -0.8 * br)
    pose.rot(rig, 'clavicle.L', (0, 1, 0), 1.0 * br)
    pose.rot(rig, 'clavicle.R', (0, 1, 0), -1.0 * br)
    pose.rot(rig, 'spine04', (0, 0, 1), 2.0 * math.sin(2 * math.pi * t / 6.3 + 1.0))
    pose.look(rig, look_yaw + 3.0 * math.sin(t * 0.9) + 1.5 * math.sin(t * 2.3), look_pitch + 1.6 * math.sin(t * 1.3) - 0.6 * br)


def bake_key(rig, frame):
    """Key the evaluated pose (IK included) as plain rotations, so constraints can be removed."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = rig.evaluated_get(dg)
    mats = {p.name: ev.pose.bones[p.name].matrix.copy() for p in rig.pose.bones}
    for p in rig.pose.bones:
        rest = p.bone.matrix_local
        if p.parent:
            local = (p.parent.bone.matrix_local.inverted() @ rest).inverted() @ mats[p.parent.name].inverted() @ mats[p.name]
        else:
            local = rest.inverted() @ mats[p.name]
        p.rotation_quaternion = local.to_quaternion()
        p.keyframe_insert('rotation_quaternion', frame=frame)


# ---------------------------------------------------------------- holding a thin board: grip first, board from the hand
POINT_REACH = 0.86  # wrist distance from the shoulder when pointing, as a fraction of the arm (0.93 looked locked)
FINGER_PAD = 0.009  # glove pad half-thickness (m): the bone runs inside the finger, the pad surface is this far out
TABLET_SIZE = (0.17, 0.24, 0.011)  # width, height, thickness (m)
# local axis about which fingers 2-5 bend towards the palm: a finger bone's Z is the normal of the plane it bends in
# (mh.py rolls it there); about its X the finger swings sideways, towards the thumb
FINGER_BEND = (0, 0, -1)
# the holding pose of fingers 2-5 (degrees of bend: proximal, middle, distal): fingers nearly flat
# on the back face, a slightly firmer index/middle, the little finger a little more curled (as a real pinch hold)
HOLD_FLEX = {2: (14, 8, 4), 3: (12, 7, 4), 4: (14, 9, 5), 5: (18, 11, 6)}


def _hand_bones(rig, s):
    return [p.name for p in rig.pose.bones if p.name.endswith(f'.{s}') and p.name.split('.')[0].startswith(('finger', 'metacarpal'))]


def _world(rig, v):
    return rig.matrix_world @ v


def _palmar(rig, s):
    """Unit vector (world) towards which fingers 2-5 bend (out of the palm), measured on the middle finger."""
    pose._upd()
    before = _world(rig, rig.pose.bones[f'finger3-3.{s}'].tail)
    saved = rig.pose.bones[f'finger3-1.{s}'].rotation_quaternion.copy()
    pose.rot_local(rig, f'finger3-1.{s}', FINGER_BEND, 10)
    pose._upd()
    after = _world(rig, rig.pose.bones[f'finger3-3.{s}'].tail)
    rig.pose.bones[f'finger3-1.{s}'].rotation_quaternion = saved
    pose._upd()
    u = _finger_axis(rig, s)
    d = after - before
    d -= u * d.dot(u)
    return d.normalized()


def _finger_axis(rig, s):
    pb = rig.pose.bones
    return (_world(rig, pb[f'finger3-3.{s}'].tail) - _world(rig, pb[f'metacarpal3.{s}'].head)).normalized()


def _thumb_to(rig, s, goal, iters=12):
    """Cyclic coordinate descent of the thumb tip to `goal` (15 degrees per joint step at most)."""
    pb = rig.pose.bones
    chain = [f'finger1-{j}.{s}' for j in (1, 2, 3)]
    inv = rig.matrix_world.to_3x3().inverted()
    for _ in range(iters):
        for n in reversed(chain):
            pose._upd()
            head = _world(rig, pb[n].head)
            a, b = _world(rig, pb[chain[-1]].tail) - head, goal - head
            if a.length < 1e-6 or b.length < 1e-6:
                continue
            q = a.rotation_difference(b)
            if q.angle > 1e-4:
                pose.rot(rig, n, tuple(inv @ q.axis), math.degrees(min(q.angle, math.radians(15))))
    pose._upd()
    return [_world(rig, pb[n].tail) for n in chain]


def hang_arm(rig, s):
    """The arm that carries at its side, at the middle of its sway (idle2; the walk's carrying arm is 3 degrees from it)."""
    pose.arms_down(rig, s, out=0.12, back=0.06, flex=14)


def hold_tablet(rig, s, name='Tablet', hang=False):
    """Pinch hold of a tablet's top edge in hand `s`, grip first: the fingers take the holding pose, the board's
    plane is fitted to their pads (least squares), each finger then flexes at the knuckle until its pad touches the
    back face (never through it), the top edge sits in the crease of the knuckles and the thumb wraps over the edge
    onto the front face (cyclic coordinate descent); if a thumb joint would pass through the board the edge moves
    down below it. The board is parented rigidly to metacarpal3 and the hand pose is returned, so the caller
    re-applies exactly this grip on every frame (pose.apply_grip): hand and board never drift apart.

    hang: the carry grip of the contract (character/interaction.ts), the board upright beside the thigh. The grip is
    solved in the hanging arm: the wrist straightens until the fingers' plane is vertical, and the board hangs down in it
    from the pinch, across the fingers' slant, instead of along the fingers (40 degrees off). The wrist is then part of
    the grip. Without it the board follows the fingers of the arm as posed.

    Returns (board, grip, contact): grip = {bone: quaternion} of the hand's bones; contact = measured gaps in metres
    (pad surface to face; negative = penetration) per finger and thumb, the thumb tip's distance to its goal and the
    deepest thumb joint inside the board (0 = none)."""
    import numpy as np
    from mathutils import Matrix
    pb = rig.pose.bones
    if hang:
        hang_arm(rig, s)
    for n in _hand_bones(rig, s):
        pose.pb(rig, n).rotation_quaternion = (1, 0, 0, 0)
    for i, flex in HOLD_FLEX.items():
        for j, deg in zip((1, 2, 3), flex):
            pose.rot_local(rig, f'finger{i}-{j}.{s}', FINGER_BEND, deg)
    pose.thumb_in(rig, s, 0.25)
    pose._upd()

    def pads(i):
        return [_world(rig, pb[f'finger{i}-{j}.{s}'].tail) for j in (1, 2, 3)]

    pts = np.array([list(x) for i in range(2, 6) for x in pads(i)])
    _, _, vt = np.linalg.svd(pts - pts.mean(axis=0))
    n = Vector(vt[2]).normalized()
    if n.dot(_palmar(rig, s)) < 0:
        n = -n  # into the board (the palm side)
    fa = _finger_axis(rig, s)
    u = (fa - n * fa.dot(n)).normalized()  # down the board
    # the fingers fan out, so the least-squares plane touches one finger and leaves the others behind it: roll the
    # plane about the finger axis to the support plane with the smallest total pad gap (the board rests on several)
    def spread(m):
        tips = [max(x.dot(m) for x in pads(i)) for i in range(2, 6)]
        return sum(max(tips) - t for t in tips)
    n = min((Quaternion(u, math.radians(a)) @ n for a in range(-40, 41, 2)), key=spread)
    turned = 0.0
    if hang:
        q = n.rotation_difference(Vector((n.x, n.y, 0)))
        turned = math.degrees(q.angle)
        if turned > 0.01:
            pose.rot(rig, f'wrist.{s}', tuple(rig.matrix_world.to_3x3().inverted() @ q.axis), turned)
            pose._upd()
        n, u = q @ n, Vector((0, 0, -1))
    back = max(x.dot(n) for i in range(2, 6) for x in pads(i)) + FINGER_PAD
    # every finger to the face, at the knuckle in half-degree steps until its pad touches: flexion (up to 30 degrees)
    # or, for a finger the plane leaves in front of its arc, a slight extension (up to 12) as a hand pressed flat does
    flexed = {}

    def gap(i):
        return back - FINGER_PAD - max(x.dot(n) for x in pads(i))

    for i in range(2, 6):
        bone = f'finger{i}-1.{s}'
        extra = 0.0
        g0 = gap(i)
        pose.rot_local(rig, bone, FINGER_BEND, 0.5)
        pose._upd()
        step, cap = (0.5, 30.0) if gap(i) < g0 else (-0.5, 12.0)
        pose.rot_local(rig, bone, FINGER_BEND, -0.5)
        pose._upd()
        best = (gap(i), 0.0)
        while abs(extra) < cap and gap(i) > 0.0005:
            pose.rot_local(rig, bone, FINGER_BEND, step)
            pose._upd()
            extra += step
            best = min(best, (gap(i), extra))
        if gap(i) > 0.0005 and best[1] != extra:  # cannot reach the face: keep the closest, not the most curled
            pose.rot_local(rig, bone, FINGER_BEND, best[1] - extra)
            pose._upd()
            extra = best[1]
        if gap(i) < -0.0005:
            pose.rot_local(rig, bone, FINGER_BEND, -step)
            pose._upd()
            extra -= step
        flexed[i] = extra
    W, H, T = TABLET_SIZE
    half = T / 2
    front = back + T
    knuckles = [_world(rig, pb[f'finger{i}-1.{s}'].head) for i in range(2, 6)]
    top = sum(k.dot(u) for k in knuckles) / 4 + 0.012  # top edge just below the knuckle crease
    opp = (_world(rig, pb[f'finger2-2.{s}'].tail) + _world(rig, pb[f'finger3-2.{s}'].tail)) / 2
    for _ in range(3):
        goal = opp + u * (top + 0.035 - opp.dot(u)) + n * (front + FINGER_PAD - opp.dot(n))
        thumb = _thumb_to(rig, s, goal)
        inside = [x for x in thumb[:-1] if x.dot(u) > top and x.dot(n) - FINGER_PAD < front and x.dot(n) + FINGER_PAD > back]
        if not inside:
            break
        top = max(x.dot(u) for x in inside) + FINGER_PAD + 0.002  # the edge goes below the joint
    mid = (knuckles[0] + knuckles[3]) / 2
    centre = mid + u * (top - mid.dot(u) + H / 2) + n * (back + half - mid.dot(n))
    w = u.cross(n).normalized()
    R = Matrix((list(-w) + [0], list(-u) + [0], list(n) + [0], [0, 0, 0, 1])).transposed()  # X = Y x Z: right-handed
    body = costume.rounded_box(f'{name}{s}', TABLET_SIZE, (0, 0, 0), costume.M.painted('tablet', (0.08, 0.085, 0.09), rough=0.38), bevel=0.005)
    scr = costume.rounded_box(f'{name}Screen{s}', (W - 0.02, H - 0.04, 0.002), (0, 0, 0), costume.M.emissive('tablet-screen', (0.25, 0.7, 0.8), 1.2), bevel=0.001)
    for ob, off in ((body, 0.0), (scr, half + 0.001)):
        ob.matrix_world = Matrix.Translation(centre + n * off) @ R
        _parent_keep_world(ob, rig, f'metacarpal3.{s}')
    gaps = {f'finger{i}': round(back - FINGER_PAD - max(x.dot(n) for x in pads(i)), 4) for i in range(2, 6)}
    gaps.update({f'flex{i}': v for i, v in flexed.items()})  # extra knuckle flexion each finger needed (degrees)
    gaps['thumb'] = round(thumb[-1].dot(n) - FINGER_PAD - front, 4)
    gaps['thumbToGoal'] = round((thumb[-1] - goal).length, 4)
    deepest = [min(x.dot(n) + FINGER_PAD - back, front - (x.dot(n) - FINGER_PAD)) for x in thumb[:-1]
               if x.dot(u) > top and x.dot(n) - FINGER_PAD < front and x.dot(n) + FINGER_PAD > back]
    gaps['thumbInside'] = round(-max(deepest), 4) if deepest else 0.0
    grip = {nm: pb[nm].rotation_quaternion.copy() for nm in _hand_bones(rig, s)}
    if hang:
        gaps['wristTurn'] = round(turned, 1)
        grip[f'wrist.{s}'] = pb[f'wrist.{s}'].rotation_quaternion.copy()
    return body, grip, gaps


def apply_grip(rig, grip):
    pose.apply_grip(rig, grip)


def _parent_keep_world(ob, rig, bone):
    """Bone-parent `ob` to the rig's CURRENT pose, keeping its world transform."""
    bpy.context.view_layer.update()
    mw = ob.matrix_world.copy()
    ob.parent = rig
    ob.parent_type = 'BONE'
    ob.parent_bone = bone
    bpy.context.view_layer.update()
    ob.matrix_world = mw


# ---------------------------------------------------------------- pointing: the index finger on the line to the target
def _evaluated(rig):
    bpy.context.view_layer.update()
    return rig.evaluated_get(bpy.context.evaluated_depsgraph_get()).pose.bones


def index_ray(rig, s):
    """World origin and direction of the index finger (knuckle -> tip), evaluated (IK included)."""
    ev = _evaluated(rig)
    a = rig.matrix_world @ ev[f'finger2-1.{s}'].head
    b = rig.matrix_world @ ev[f'finger2-3.{s}'].tail
    return a, (b - a).normalized()


def pointing_error_deg(rig, s, target):
    a, d = index_ray(rig, s)
    return math.degrees(d.angle((target - a).normalized()))


def aim_index(rig, s, target, max_dev=35.0, iters=5):
    """Bend the wrist so the extended index finger lies on the line from its knuckle to the target (the gesture
    reads as pointing *at* something, not an arm raised towards it). The hand first comes in line with the forearm
    and then turns towards the target, never more than max_dev degrees off the forearm (a wrist does not bend further).
    Returns the remaining error in degrees."""
    for _ in range(iters):
        ev = _evaluated(rig)
        W = rig.matrix_world.to_3x3()
        fore = (W @ (ev[f'lowerarm02.{s}'].tail - ev[f'lowerarm01.{s}'].head)).normalized()
        a, d = index_ray(rig, s)
        want = (target - a).normalized()
        dev = fore.angle(want)
        if dev > math.radians(max_dev):
            want = fore.slerp(want, math.radians(max_dev) / dev)
        q = d.rotation_difference(want)
        if q.angle < math.radians(0.3):
            break
        m = (W @ ev[f'wrist.{s}'].matrix.to_3x3()).to_quaternion()
        p = pose.pb(rig, f'wrist.{s}')
        p.rotation_quaternion = p.rotation_quaternion @ (m.inverted() @ q @ m)
    return pointing_error_deg(rig, s, target)


def point_at(rig, s, target, w):
    """Point hand `s` at a world target with weight w (0..1): the wrist at POINT_REACH of the arm's length along the
    shoulder-target line (extended, never locked straight), the hand in the pointing shape and the wrist bent so the
    index finger lies on the line to the target. The gesture is always solved whole and every joint goes to it by its
    weight, so the arm swings up from where it hung. (Solved for a wrist on its way at every weight, the elbow and the
    turn of the forearm changed over in a single frame: the hand of testbed-hybrid-control S03 went 23 cm.)
    Returns the arm extension of the whole gesture (shoulder-to-wrist over arm length)."""
    k = 1 if s == 'L' else -1
    before = legs.pose_locals(rig)
    sh = shoulder_world(rig, s)
    arm_ik(rig, s, sh + (target - sh).normalized() * arm_length(rig, s) * POINT_REACH, (0.35 * k, 0.15, -0.45), 'TmpPoint')
    point_hand(rig, s)
    aim_index(rig, s, target)
    extension = arm_extension(rig, s)
    if w < 1.0:
        legs.apply_locals(rig, before, legs.pose_locals(rig), w)
    return extension


def arm_extension(rig, s):
    """Shoulder-to-wrist distance over the arm's length: 1.0 = locked straight."""
    ev = _evaluated(rig)
    sh = ev[f'upperarm01.{s}'].head
    wr = ev[f'lowerarm02.{s}'].tail
    return (wr - sh).length / arm_length(rig, s)


# ---------------------------------------------------------------- reach lean (same numbers as posture.ts reachLean)
REACH_LEAN_START, REACH_LEAN_RANGE, REACH_LEAN_MAX = 0.42, 0.25, 0.32


def reach_lean(distance, height):
    """Forward lean (rad, before the posture split) towards a target `distance` m away horizontally."""
    x = (distance - REACH_LEAN_START * height) / (REACH_LEAN_RANGE * height)
    return min(1.0, max(0.0, x)) * REACH_LEAN_MAX


LEAN_BONES = ('spine03', 'spine01', 'spine05')


def lean_torso(rig, lean, seat=0.0):
    """Pitch the torso forward by a lean, split as the Three.js rig does (character.ts): standing spine 0.6, chest 0.25,
    hip flexion 0.35 (the pelvis tips, the legs stay); seated spine 0.95, chest 0.25. `seat` is how much of the body the
    seat carries (the plan's weight: between 0 and 1 while it sits down or gets up)."""
    if lean <= 0:
        return
    deg = math.degrees(lean)
    pose.rot(rig, 'spine03', (1, 0, 0), deg * (0.6 + 0.35 * seat))
    pose.rot(rig, 'spine01', (1, 0, 0), deg * 0.25)
    if seat < 1:
        pose.rot(rig, 'spine05', (1, 0, 0), deg * 0.35 * (1 - seat))


def lean_to_reach(rig, s, goal, limit, lean, seat=0.0, max_deg=30.0, margin=0.93):
    """The forward lean (rad, as lean_torso takes it) that brings the shoulder within `margin` x `limit` (arm + hand) of
    `goal`: `lean` itself when that is enough, otherwise the least more, up to `max_deg`. A key low on a desk in front
    of a standing figure is out of the arm's reach from an upright torso (testbed-hybrid-control S03: 75 mm short).
    Returns the lean and the shoulder's distance from the goal at it. The pose is left as it was: the caller gives the
    lean its weight. (Bent here in steps of 2 degrees, at any weight of the action, the trunk took the whole lean in the
    first frame of the reach.)"""
    held = {bn: pose.pb(rig, bn).rotation_quaternion.copy() for bn in LEAN_BONES}

    def distance(x):
        for bn, q in held.items():
            pose.pb(rig, bn).rotation_quaternion = q
        lean_torso(rig, x, seat)
        bpy.context.view_layer.update()
        return (goal - shoulder_world(rig, s)).length

    near = margin * limit
    lo, hi = lean, lean + math.radians(max_deg)
    d = distance(lo)
    if d <= near:
        hi = lo
    else:
        d = distance(hi)
        if d <= near:
            for _ in range(12):  # to 0.01 degrees
                mid = (lo + hi) / 2
                dm = distance(mid)
                if dm > near:
                    lo = mid
                else:
                    hi, d = mid, dm
    for bn, q in held.items():
        pose.pb(rig, bn).rotation_quaternion = q
    bpy.context.view_layer.update()
    return hi, d


# ---------------------------------------------------------------- kneel, crouch-inspect, recoil: the upper body
# The Three.js clips' own numbers (clips.ts kneelClip, crouchClip, recoilClip), in radians: pitch of the spine and the
# chest, turn of the head without a target (pitch, yaw), per arm the shoulder (three.js Euler XYZ), the elbow and the
# wrist's (pitch, turn), and the curl of the fingers. The pelvis, the legs and the feet are the locomotion plan's.
POSTURES = {
    'kneel': {'spine': (0.3, 0.1), 'head': (0.0, 0.0), 'curl': 0.9,
              'L': ((-0.7, 0.0, 0.1), -1.1, (0.2, -0.4)), 'R': ((-0.8, 0.0, -0.05), -0.4, (0.1, 1.0))},
    'crouch-inspect': {'spine': (0.4, 0.0), 'head': (0.0, 0.0), 'curl': 0.9,
                       'L': ((-0.4, 0.0, 0.2), -1.2, (0.05, 0.0)), 'R': ((-0.95, 0.0, 0.1), -0.5, (0.1, 1.0))},
    'recoil': {'spine': (-0.12, 0.0), 'head': (0.25, 0.45), 'curl': 0.15,
               'L': ((-2.0, 0.0, -0.35), -1.9, (0.3, -0.9)), 'R': ((-2.1, 0.0, 0.35), -1.8, (0.3, 0.9))},
}
RECOIL_RISE = 0.35  # s: a recoil throws the arms up this fast


def turn_palm(rig, s, towards):
    """Twist the forearm (half in each of its bones) until the palm faces the world direction `towards` as nearly as the
    forearm's axis allows (_palmar)."""
    pb = rig.pose.bones
    for _ in range(3):
        fore = (_world(rig, pb[f'lowerarm02.{s}'].tail) - _world(rig, pb[f'lowerarm01.{s}'].head)).normalized()
        pal = _palmar(rig, s)
        a = pal - fore * pal.dot(fore)
        b = towards - fore * towards.dot(fore)
        if a.length < 1e-6 or b.length < 1e-6:
            break
        ang = math.degrees(a.normalized().angle(b.normalized()))
        sign = 1 if a.cross(b).dot(fore) > 0 else -1
        if ang < 0.5:
            break
        inv = rig.matrix_world.to_3x3().inverted()
        axis = tuple(inv @ fore)
        pose.rot(rig, f'lowerarm01.{s}', axis, sign * ang * 0.5)
        pose.rot(rig, f'lowerarm02.{s}', axis, sign * ang * 0.5)
        pose._upd()


def arm_by_angles(rig, s, shoulder, elbow, wrist):
    """One arm from the joint angles of the Three.js rig, relative to the chest as it is posed: that rig's arm hangs along
    -y with the palm towards the thigh, x to the left and z forward. The upper arm turns about itself (half in each of its
    bones) until the elbow bends the way it bends at rest."""
    def turn(angle, axis):
        return Matrix.Rotation(angle, 3, axis)

    rest = rig.data.bones
    top = pose.pb(rig, 'spine01')
    pose._upd()
    chest = top.matrix.to_3x3() @ rest['spine01'].matrix_local.to_3x3().inverted()
    arm = chest @ turn(math.radians(90), 'X') @ turn(shoulder[0], 'X') @ turn(shoulder[1], 'Y') @ turn(shoulder[2], 'Z')
    fore = arm @ turn(elbow, 'X')
    down = Vector((0, -1, 0))
    upper, lower = arm @ down, fore @ down
    for n in (f'upperarm01.{s}', f'upperarm02.{s}'):
        pose.aim(rig, n, upper)
    pose._upd()
    end, next_ = rest[f'upperarm02.{s}'], rest[f'lowerarm01.{s}']
    hinge = (end.tail_local - end.head_local).cross(next_.tail_local - next_.head_local)  # the rest elbow bends 45 degrees
    hinge = pose.pb(rig, end.name).matrix.to_3x3() @ end.matrix_local.to_3x3().inverted() @ hinge
    want = upper.cross(lower)
    ang = math.degrees(math.atan2(hinge.cross(want).dot(upper), hinge.dot(want)))
    for n in (f'upperarm01.{s}', f'upperarm02.{s}'):
        pose.twist(rig, n, ang / 2)
    for n in (f'lowerarm01.{s}', f'lowerarm02.{s}'):
        pose.aim(rig, n, lower)
    k = 1 if s == 'L' else -1
    palm = fore @ turn(wrist[0], 'X') @ turn(wrist[1], 'Y') @ Vector((-k, 0, 0))
    turn_palm(rig, s, rig.matrix_world.to_3x3() @ palm)


def posture(rig, kind, u, t, yaw=0.0, pitch=0.0, held=0.0, carrying=False):
    """The upper body of a kneel, a crouch or a recoil `u` seconds after it starts, at full weight (the caller blends it
    over the idle). yaw, pitch, held: the turn of the head towards its targets as idle2 takes it, and their weight: they
    count from the upright trunk, so the neck makes up for the bend. carrying: the left arm holds a board at the side."""
    p = POSTURES[kind]
    rise = ease(u / RECOIL_RISE) if kind == 'recoil' else 1.0
    bend = [math.degrees(x) * rise for x in p['spine']]
    idle2(rig, t, look_yaw=yaw + math.degrees(p['head'][1]) * rise * (1 - held),
          look_pitch=pitch - sum(bend) * held + math.degrees(p['head'][0]) * rise * (1 - held), contrapposto=False)
    pose.rot(rig, 'spine03', (1, 0, 0), bend[0])
    pose.rot(rig, 'spine01', (1, 0, 0), bend[1])
    # the arms are never quite still: they tremble in a recoil, and the reaching one wanders
    shake = 0.02 * (math.sin(2 * math.pi * 3.1 * t) + math.sin(2 * math.pi * 4.7 * t + 1)) if kind == 'recoil' else 0.0
    wander = 0.0 if kind == 'recoil' else 0.03 * (math.sin(0.9 * t) + math.sin(2.1 * t + 1))
    for s in 'LR':
        if carrying and s == 'L' and kind != 'recoil':
            hang_arm(rig, s)
            continue
        (x, y, z), elbow, wrist = p[s]
        if s == 'R':
            x += wander
        arm_by_angles(rig, s, (x * rise + (1 - rise) * 0.06, y, z * rise), elbow * rise - (1 - rise) * 0.22 + shake, [a * rise for a in wrist])
        for n in _hand_bones(rig, s):
            pose.pb(rig, n).rotation_quaternion = (1, 0, 0, 0)
        pose.relax_hand(rig, s, curl=0.85 + (p['curl'] - 0.85) * rise, thumb=0.55)
