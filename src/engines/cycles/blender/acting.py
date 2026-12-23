"""
Acting library for the cinematic characters: standing and idle, arm IK with fingertip contact, pressing, pointing,
carried props and grounding. Shared by the Cycles backend (render_contract.py) and the look-dev labs in
poc/character-visual/blender. Moved here from the PoC scenes so there is one implementation.

Conventions: Blender Z up; a rig faces -Y at rest; `s` is the side 'L' / 'R'; times in seconds.
"""
import math

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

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


def contact(rig, s, target_empty, goal, iters=6, finger='finger2-3', tol=0.0005):
    """Move the wrist target until the fingertip sits on `goal`; returns the remaining error in metres.

    The hand turns with the forearm, so the fingertip does not follow the wrist one to one, and near a straight arm it swings
    past the goal and back. Each step therefore learns from what the last one did (Broyden's update of the inverse
    Jacobian), and the wrist stays where the fingertip came nearest."""
    x = target_empty.location.copy()
    left = goal - fingertip(rig, s, finger)
    best, at = left.length, x
    step = Matrix.Identity(3)
    for _ in range(iters):
        if best < tol:
            break
        dx = step @ left
        if dx.length > 0.08:
            dx *= 0.08 / dx.length
        x = x + dx
        target_empty.location = x
        now = goal - fingertip(rig, s, finger)
        got = step @ (left - now)
        scale = dx.dot(got)
        if abs(scale) > 1e-12:
            miss, row = dx - got, step.transposed() @ dx
            step = step + Matrix([[m * r / scale for r in row] for m in miss])
        left = now
        if left.length < best:
            best, at = left.length, x
    target_empty.location = at
    bpy.context.view_layer.update()
    return best


# the hands of the gestures: bend of the three joints of fingers 2 to 5 (degrees from the rest pose, whose fingers curve by
# about 25 already), whatever curl the hand had before
PRESS_FLEX = {2: (12, 14, 8), 3: (45, 60, 30), 4: (50, 65, 35), 5: (50, 65, 35)}
POINT_FLEX = {2: (0, 6, 4), 3: (45, 70, 40), 4: (45, 70, 40), 5: (45, 70, 40)}


def shape_fingers(rig, s, flex, amount=1.0):
    """Fingers 2 to 5 go from the bend they have to that of `flex`, by `amount` (0..1)."""
    for i, bend in flex.items():
        for j, deg in enumerate(bend, 1):
            p = pose.pb(rig, f'finger{i}-{j}.{s}')
            p.rotation_quaternion = p.rotation_quaternion.slerp(Quaternion(pose.FINGER_BEND, math.radians(deg)), amount)


def press_hand(rig, s, amount=1.0):
    """Index extended to press, the other fingers loosely curled, thumb tucked."""
    shape_fingers(rig, s, PRESS_FLEX, amount)
    pose.thumb_in(rig, s, 0.7 * amount)


def point_hand(rig, s, amount=1.0):
    """Index stretched out, the other fingers in the palm, the thumb along them."""
    shape_fingers(rig, s, POINT_FLEX, amount)
    pose.thumb_in(rig, s, 0.5 * amount)


REACH_FLEX = pose.relaxed_flex(0.35)  # an open hand that reaches for something


ARM_BONES = ('upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02')
# within this much of its full reach (m) the arm no longer follows its goal all the way: the elbow of a straight arm goes
# 16 mm for the last millimetre, so a breath made it twitch. At the full reach the fingertip is 0.37 of it short (4.4 mm)
SOFT_REACH = 0.012


def _turn(rig, bone, q):
    """Turn a bone, and what it carries, by a rotation of the rig's frame. The pose must be current."""
    p = pose.pb(rig, bone)
    m = p.matrix.to_quaternion()
    p.rotation_quaternion = p.rotation_quaternion @ (m.inverted() @ q @ m)


# an arm that reaches for what it cannot get stays this share of its length short of straight: locked, it could not go around
# the helmet. All of it for a target that is this share of the length out of reach
KEEP_BENT, OUT_OF_REACH = 0.05, 0.1


def most_of_arm(reach, limit):
    """How much of its length an arm takes for a target that is `reach` away from its shoulder at best, and `limit` within it
    (1: all)."""
    return 1 - KEEP_BENT * ease((reach / limit - 1) / OUT_OF_REACH)


def solve_elbow(shoulder, goal, upper, lower, pole, most=1.0):
    """Two bones of the lengths `upper` and `lower` from `shoulder` towards `goal`, the elbow on the side of the point `pole`
    (closed form, so that both follow the goal without a jump). Returns the elbow, the end, which stops short of a goal
    that is out of reach (SOFT_REACH), and the axis about which the elbow bends. most: how much of the arm's length it takes."""
    line = goal - shoulder
    far = max(line.length, 1e-6)
    u = line / far
    full = (upper + lower) * most
    near = full - SOFT_REACH
    d = max(abs(upper - lower) + 1e-5, far if far < near else full - SOFT_REACH * math.exp((near - far) / SOFT_REACH))
    side = pole - shoulder
    side = side - u * side.dot(u)
    if side.length < 1e-6:
        side = Vector((0, 0, -1)) - u * -u.z
    side.normalize()
    bend = math.acos(max(-1.0, min(1.0, (upper * upper + d * d - lower * lower) / (2 * upper * d))))
    return shoulder + (u * math.cos(bend) + side * math.sin(bend)) * upper, shoulder + u * d, side.cross(u)


def put_tip(rig, s, goal, pole, pronate, most=1.0):
    """The tip of the index finger of hand `s`, as it is shaped, on the world point `goal`: the arm solved whole, whatever pose
    it had. The hand keeps its angle to the forearm, so forearm and hand are one bone, from the elbow to the fingertip.
    pole: the world point towards which the elbow bends; pronate: how far the forearm turns the palm down from where the
    skeleton rests (degrees, half in each of its bones); most: solve_elbow."""
    for n in ARM_BONES:
        pose.pb(rig, f'{n}.{s}').rotation_quaternion = (1, 0, 0, 0)
    pose._upd()
    b = rig.pose.bones
    axis = b[f'lowerarm02.{s}'].tail - b[f'lowerarm01.{s}'].head
    for n in ('lowerarm01', 'lowerarm02'):
        pose.rot(rig, f'{n}.{s}', tuple(axis), pronate / 2 * (1 if s == 'R' else -1))
    pose._upd()
    top, elbow, wrist, tip = (v.copy() for v in (b[f'upperarm01.{s}'].head, b[f'lowerarm01.{s}'].head, b[f'lowerarm02.{s}'].tail, b[f'finger2-3.{s}'].tail))
    hinge = (elbow - top).cross(wrist - elbow)  # at rest the elbow is bent by about 45 degrees
    inv = rig.matrix_world.inverted()
    to, end, bends = solve_elbow(top, inv @ goal, (elbow - top).length, (tip - elbow).length, inv @ pole, most)
    upper = (legs._frame(to - top, bends) @ legs._frame(elbow - top, hinge).transposed()).to_quaternion()
    lower = (legs._frame(end - to, bends) @ legs._frame(tip - elbow, hinge).transposed()).to_quaternion()
    _turn(rig, f'upperarm01.{s}', upper)
    pose._upd()
    _turn(rig, f'lowerarm01.{s}', lower @ upper.inverted())
    pose._upd()


def straight_hand(rig, s):
    """The hand in line with its forearm, as the skeleton rests: bent back, as it lies on a thigh, it reaches 2 to 7 cm less."""
    pose.pb(rig, f'wrist.{s}').rotation_quaternion = (1, 0, 0, 0)


def tip_reach(rig, s, flex):
    """The farthest the tip of the index finger gets from the shoulder in the hand shape `flex` (m): the straight arm, the
    hand in line with it (straight_hand). The pose is left as it was."""
    tip = [pose.pb(rig, f'{n}.{s}') for n in ('wrist', 'finger2-1', 'finger2-2', 'finger2-3')]
    held = [p.rotation_quaternion.copy() for p in tip]
    straight_hand(rig, s)
    shape_fingers(rig, s, {2: flex[2]})
    pose._upd()
    b = rig.pose.bones
    elbow = b[f'lowerarm01.{s}'].head
    reach = (elbow - b[f'upperarm01.{s}'].head).length + (b[f'finger2-3.{s}'].tail - elbow).length
    for p, q in zip(tip, held):
        p.rotation_quaternion = q
    return reach


def rest_of_hand(rig, s):
    """Where hand `s` lies on its thigh as posed: elbow and wrist in the frame of the thigh bone, the turn of the hand in it,
    and how far the shoulder is from the wrist (hold_hand)."""
    pose._upd()
    b = rig.pose.bones
    thigh = b[f'upperleg01.{s}'].matrix.inverted()
    wrist = b[f'lowerarm02.{s}'].tail
    return thigh @ b[f'lowerarm01.{s}'].head, thigh @ wrist, thigh.to_quaternion() @ b[f'wrist.{s}'].matrix.to_quaternion(), (wrist - b[f'upperarm01.{s}'].head).length


# how far the elbow of a resting arm goes out for every metre that the shoulder comes nearer to the hand
ELBOW_OUT = 1.5


def hold_hand(rig, s, held, w):
    """Hand `s` lies where it rests on its thigh (`held`: rest_of_hand) by the weight w, however the trunk leans and turns
    over the leg: the elbow gives way, outwards the nearer the shoulder comes to the hand (straight back, it went through the
    thigh)."""
    pose._upd()
    before = [(pose.pb(rig, f'{n}.{s}'), pose.pb(rig, f'{n}.{s}').rotation_quaternion.copy()) for n in (*ARM_BONES, 'wrist')]
    b = rig.pose.bones
    thigh = b[f'upperleg01.{s}'].matrix
    top, elbow, wrist = (v.copy() for v in (b[f'upperarm01.{s}'].head, b[f'lowerarm01.{s}'].head, b[f'lowerarm02.{s}'].tail))
    rest = thigh @ held[1]
    out = Vector((ELBOW_OUT * (held[3] - (rest - top).length) * (1 if s == 'L' else -1), 0, 0))
    to, end, _ = solve_elbow(top, rest, (elbow - top).length, (wrist - elbow).length, thigh @ held[0] + out)
    upper = (elbow - top).rotation_difference(to - top)
    _turn(rig, f'upperarm01.{s}', upper)
    pose._upd()
    _turn(rig, f'lowerarm01.{s}', (upper @ (wrist - elbow)).rotation_difference(end - to))
    pose._upd()
    hand = pose.pb(rig, f'wrist.{s}')
    _turn(rig, hand.name, thigh.to_quaternion() @ held[2] @ hand.matrix.to_quaternion().inverted())
    for p, q in before:
        p.rotation_quaternion = q.slerp(p.rotation_quaternion, w)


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
CONTACT = 0.0003    # m: a finger this close to a board touches it
TABLET_SIZE = (0.17, 0.24, 0.011)  # width, height, thickness (m)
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
    pose.rot_local(rig, f'finger3-1.{s}', pose.FINGER_BEND, 10)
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


def hang_width(rig, clear=0.02, widest=0.5):
    """How much wider than a bare body's the arms hang (the rig's 'hang', added to `out` of pose.arms_down) for the drawn
    hands and forearms to stay `clear` metres off the drawn trunk, hips and thighs, their suit, belt and pouches: the sway
    of the idle and the swing of the walk take about half of that. Measured once, on the character as it is built: the arms
    come in from `widest` until a vertex is nearer. Leaves the pose reset."""
    pose.reset(rig)
    for s in 'LR':
        hang_arm(rig, s)
        pose.relax_hand(rig, s)
    pose._upd()
    dg = bpy.context.evaluated_depsgraph_get()
    pb = rig.pose.bones
    verts, faces, arms = [], [], {}
    for o in rig.children_recursive:
        if o.type != 'MESH' or o.hide_render:
            continue
        holder = o
        while holder.parent_type != 'BONE' and holder.parent and holder.parent != rig:
            holder = holder.parent
        held = holder.parent_bone if holder.parent_type == 'BONE' else ''
        names = {g.index: g.name for g in o.vertex_groups if g.name in rig.data.bones}
        ev = o.evaluated_get(dg)
        me = ev.to_mesh(preserve_all_data_layers=True, depsgraph=dg)
        me.calc_loop_triangles()
        body = {}
        for v in me.vertices:
            own = max((g for g in v.groups if g.group in names), key=lambda g: g.weight, default=None)
            bone = names[own.group] if own else held
            if bone.startswith(('lowerarm', 'wrist', 'metacarpal', 'finger')):
                arms.setdefault(bone, []).append(ev.matrix_world @ v.co)
            elif bone.startswith(('root', 'spine', 'pelvis', 'breast', 'upperleg', 'lowerleg')):
                body[v.index] = len(verts)
                verts.append(ev.matrix_world @ v.co)
        faces += [tuple(body[i] for i in t.vertices) for t in me.loop_triangles if all(i in body for i in t.vertices)]
        ev.to_mesh_clear()
    if not faces:
        return 0.0
    tree = BVHTree.FromPolygons(verts, faces, all_triangles=True)

    def world(bone):
        return rig.matrix_world @ pb[bone].matrix

    # each vertex goes along with the bone that carries most of it
    arms = {b: [inv @ p for p in ps] for b, ps in arms.items() for inv in (world(b).inverted(),)}
    width = widest
    for step in range(round(widest / 0.02) + 1):
        rig['hang'] = widest - 0.02 * step
        for s in 'LR':
            hang_arm(rig, s)
        pose._upd()
        if any(tree.find_nearest(m @ p, clear)[0] is not None for b, ps in arms.items() for m in (world(b),) for p in ps):
            break
        width = rig['hang']
    del rig['hang']
    pose.reset(rig)
    return max(0.0, width)


def _drawn_hand(rig, s):
    """The drawn hand `s` (its glove or its skin): a function that gives the surface as posed now, a list of n x 3 arrays
    of world points: the palm with its heel and the ball of the thumb (MakeHuman's finger1-1 is the thumb's metacarpal),
    the thumb and fingers 2 to 5, each vertex with the bone that carries most of it."""
    palm = ('wrist', 'metacarpal1', 'metacarpal2', 'metacarpal3', 'metacarpal4', 'finger1-1')
    of_bone = {f'finger{i}-{j}.{s}': i for i in range(1, 6) for j in (1, 2, 3)} | {f'{b}.{s}': 0 for b in palm}
    parts = []
    for o in bpy.data.objects:
        if o.type != 'MESH' or o.hide_render or not o.vertex_groups.get(f'finger3-3.{s}'):
            continue
        if not any(m.type == 'ARMATURE' and m.object == rig for m in o.modifiers):
            continue
        names = {g.index: g.name for g in o.vertex_groups if g.name in rig.data.bones}
        dg = bpy.context.evaluated_depsgraph_get()
        ev = o.evaluated_get(dg)
        me = ev.to_mesh(preserve_all_data_layers=True, depsgraph=dg)
        digit = np.full(len(me.vertices), -1)
        for v in me.vertices:
            own = max((g for g in v.groups if g.group in names), key=lambda g: g.weight, default=None)
            digit[v.index] = of_bone.get(names[own.group], -1) if own else -1
        ev.to_mesh_clear()
        parts.append((o, digit))

    def surface():
        pose._upd()
        dg = bpy.context.evaluated_depsgraph_get()
        by_digit = [[] for _ in range(6)]
        for o, digit in parts:
            ev = o.evaluated_get(dg)
            me = ev.to_mesh()
            co = np.empty(len(me.vertices) * 3, dtype=np.float32)
            me.vertices.foreach_get('co', co)
            ev.to_mesh_clear()
            m = np.array(ev.matrix_world, dtype=np.float64)
            co = co.astype(np.float64).reshape(-1, 3) @ m[:3, :3].T + m[:3, 3]
            for d in range(6):
                by_digit[d].append(co[digit == d])
        return [np.concatenate(x) for x in by_digit]
    return surface


def hold_tablet(rig, s, name='Tablet'):
    """The carry grip of the contract (character/interaction.ts) in hand `s` of an arm that hangs as posed (hang_arm): the
    board hangs plumb beside the thigh, its back face on fingers 2 to 5, its top edge under the palm in the crease of the
    knuckles, the thumb over the edge on its front face. The wrist is left as it is, neutral: each finger turns at its base
    until it hangs straight down, and then on until its drawn surface touches the face; the edge goes up to the palm; the
    thumb bends (cyclic coordinate descent) until its pad lies on the front. The board is parented rigidly to metacarpal3
    and the hand's pose is returned, so the caller re-applies exactly this grip on every frame (pose.apply_grip): hand and
    board never drift apart.

    Returns (board, grip, contact): grip = {bone: quaternion} of the hand's bones; contact = how far the drawn fingers, the
    palm and the thumb are from the board in metres (below 0: inside it)."""
    pb = rig.pose.bones
    for n in _hand_bones(rig, s):
        pose.pb(rig, n).rotation_quaternion = (1, 0, 0, 0)
    for i, flex in HOLD_FLEX.items():
        for j, deg in zip((1, 2, 3), flex):
            pose.rot_local(rig, f'finger{i}-{j}.{s}', pose.FINGER_BEND, deg)
    pose.thumb_in(rig, s, 0.25)
    pose._upd()
    out = _palmar(rig, s)
    n, u = Vector((out.x, out.y, 0)).normalized(), Vector((0, 0, -1))  # through the board, and down it
    w = u.cross(n)
    W, H, T = TABLET_SIZE
    axes = np.array([w, u, n])
    knuckles = [_world(rig, pb[f'finger{i}-1.{s}'].head) for i in range(2, 6)]
    side = (knuckles[0] + knuckles[3]).dot(w) / 2
    top = sum(k.dot(u) for k in knuckles) / 4 + 0.012  # just below the knuckles, or as far down as the palm asks
    hand = _drawn_hand(rig, s)
    base = {i: pb[f'finger{i}-1.{s}'].rotation_quaternion.copy() for i in range(2, 6)}

    def surface():
        """The drawn hand along the board's axes: across it (from its middle), down, and through it."""
        return [x @ axes.T - np.array([side, 0, 0]) for x in hand()]

    def turn_to(turn):
        for i in range(2, 6):
            pose.pb(rig, f'finger{i}-1.{s}').rotation_quaternion = base[i]
            pose.rot_local(rig, f'finger{i}-1.{s}', pose.FINGER_BEND, turn[i])

    def bend(low, high, far):
        """The least turn of each finger from `low` (degrees) at which far(i) holds, by bisection up to `high`."""
        lo, hi = dict(low), dict(high)
        for _ in range(12):
            mid = {i: (lo[i] + hi[i]) / 2 for i in lo}
            turn_to(mid)
            reached = far()
            for i in lo:
                (hi if reached[i] else lo)[i] = mid[i]
        turn_to(hi)
        return hi

    def face(points):
        """How far through the board's plane the points under its outline go."""
        under = (np.abs(points[:, 0]) < W / 2) & (points[:, 1] > top) & (points[:, 1] < top + H)
        return float(points[under, 2].max(initial=-math.inf))

    def distance(points):
        """How far the points are from the board (below 0: inside it)."""
        q = np.abs(points - np.array([0, top + H / 2, back + T / 2])) - np.array(TABLET_SIZE) / 2
        return float((np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(axis=1), 0)).min())

    def hangs():
        pose._upd()
        return {i: (pb[f'finger{i}-3.{s}'].tail - pb[f'finger{i}-1.{s}'].head).dot(inv @ n) >= 0 for i in range(2, 6)}

    inv = rig.matrix_world.to_3x3().inverted()
    straight = bend({i: -45.0 for i in range(2, 6)}, {i: 30.0 for i in range(2, 6)}, hangs)
    thumb0 = {f'finger1-{j}.{s}': pb[f'finger1-{j}.{s}'].rotation_quaternion.copy() for j in (1, 2, 3)}
    pad = FINGER_PAD
    for _ in range(5):
        turn_to(straight)
        back = max(face(x) for x in surface()[2:])
        bend(straight, {i: a + 45 for i, a in straight.items()}, lambda: {i: face(x) > back - CONTACT for i, x in enumerate(surface()[2:], 2)})
        for nm, q in thumb0.items():
            pb[nm].rotation_quaternion = q
        opp = (_world(rig, pb[f'finger2-2.{s}'].tail) + _world(rig, pb[f'finger3-2.{s}'].tail)) / 2
        goal = opp + u * (top + 0.035 - opp.dot(u)) + n * (back + T + pad - opp.dot(n))
        _thumb_to(rig, s, goal)
        palm, thumb = surface()[:2]
        tip = thumb[thumb[:, 1] > top + 0.02]
        pad += back + T + CONTACT - float(tip[:, 2].min(initial=math.inf)) if len(tip) else 0.0
        near = np.concatenate([palm, thumb[thumb[:, 1] <= top + 0.02]])
        cut = near[(np.abs(near[:, 0]) < W / 2) & (near[:, 2] > back) & (near[:, 2] < back + T)]
        top = max(top, float(cut[:, 1].max(initial=-math.inf)) + CONTACT)
    centre = w * side + u * (top + H / 2) + n * (back + T / 2)
    R = Matrix((list(-w) + [0], list(-u) + [0], list(n) + [0], [0, 0, 0, 1])).transposed()  # X = Y x Z: right-handed
    body = costume.rounded_box(f'{name}{s}', TABLET_SIZE, (0, 0, 0), costume.M.painted('tablet', (0.08, 0.085, 0.09), rough=0.38), bevel=0.005)
    scr = costume.rounded_box(f'{name}Screen{s}', (W - 0.02, H - 0.04, 0.002), (0, 0, 0), costume.M.emissive('tablet-screen', (0.25, 0.7, 0.8), 1.2), bevel=0.001)
    for ob, off in ((body, 0.0), (scr, T / 2 + 0.001)):
        ob.matrix_world = Matrix.Translation(centre + n * off) @ R
        _parent_keep_world(ob, rig, f'metacarpal3.{s}')
    palm, thumb, *fingers = surface()
    gaps = {f'finger{i}': round(distance(x), 4) for i, x in enumerate(fingers, 2)}
    gaps.update(palm=round(distance(palm), 4), thumb=round(distance(thumb), 4))
    return body, {nm: pb[nm].rotation_quaternion.copy() for nm in _hand_bones(rig, s)}, gaps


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


# how far out an arm swings, at most, on its way to point at a target (degrees): straight there, the glove and the forearm
# went through the hip and the chest of the suit
POINT_SWING = 12.0
# ... and on its way to where it rests in a kneel or a crouch
POSTURE_SWING = 15.0


def swing_out(rig, s, degrees, w):
    """The upper arm away from the body on the way of an action: nothing at its two ends."""
    pose.rot(rig, f'upperarm01.{s}', (0, 1, 0), (-1 if s == 'L' else 1) * degrees * 4 * w * (1 - w))


def point_at(rig, s, target, w):
    """Point hand `s` at a world target with weight w (0..1): the wrist at POINT_REACH of the arm's length along the
    shoulder-target line (extended, never locked straight), the hand in the pointing shape and the wrist bent so the
    index finger lies on the line to the target. The gesture is always solved whole and every joint goes to it by its
    weight, so the arm swings up from where it hung, around the trunk (POINT_SWING). (Solved for a wrist on its way at
    every weight, the elbow and the turn of the forearm changed over in a single frame: the hand of
    testbed-hybrid-control S03 went 23 cm.)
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
        swing_out(rig, s, POINT_SWING, w)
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
# a hand that reaches far down brings its shoulder forward: the trunk turns by this much about itself (degrees) at a lean this
# much deeper than the common rule's (rad)
REACH_TURN, DEEP_LEAN = 15.0, 0.3


def deep_reach(lean):
    """How deep a reach is by its lean: 0 up to the most of the common rule (reach_lean), 1 from DEEP_LEAN over it."""
    return max(0.0, min(1.0, (lean - REACH_LEAN_MAX) / DEEP_LEAN))


def reach_turn(s, lean):
    """The turn of the trunk (lean_torso) with which hand `s` reaches at that lean."""
    return (-1 if s == 'L' else 1) * REACH_TURN * deep_reach(lean)


def lean_torso(rig, lean, seat=0.0, turn=0.0):
    """Pitch the torso forward by a lean, split as the Three.js rig does (character.ts): standing spine 0.6, chest 0.25,
    hip flexion 0.35 (the pelvis tips, the legs stay); seated spine 0.95, chest 0.25. `seat` is how much of the body the
    seat carries (the plan's weight: between 0 and 1 while it sits down or gets up); turn: the leaned trunk about itself
    (degrees, > 0 to the character's left: the right shoulder forward)."""
    if lean <= 0:
        return
    deg = math.degrees(lean)
    pose.rot(rig, 'spine03', (1, 0, 0), deg * (0.6 + 0.35 * seat))
    pose.rot(rig, 'spine01', (1, 0, 0), deg * 0.25)
    if seat < 1:
        pose.rot(rig, 'spine05', (1, 0, 0), deg * 0.35 * (1 - seat))
    if turn:
        pose.twist(rig, 'spine03', turn)


# how much of its reach an arm stretches before the trunk leans on (share of the reach); what a deeper bow has to win (m), so
# that it does not come to its nearest by degrees that win nothing (the arm of a kneeling character touched the helmet then);
# and the share of the reach within which the fingertip still arrives, 4 mm short at most (SOFT_REACH)
STRETCHED, WORTH, SURE = 0.975, 0.005, 0.995


def lean_to_reach(rig, s, goal, limit, lean, seat=0.0, max_deg=35.0, margin=0.93):
    """The forward lean (rad, as lean_torso takes it) that brings the shoulder within `margin` x `limit` (arm + hand) of
    `goal`: `lean` itself when that is enough, otherwise the least more, up to `max_deg`. A key low on a desk in front
    of a standing figure is out of the arm's reach from an upright torso (testbed-hybrid-control S03: 75 mm short).
    Where no lean does that, the least one that comes as near as the arm needs, or as any. (It went to its limit then: past
    the lean that is nearest, the shoulder goes down more than forward, and the helmet came between the arm and a target at
    its height.)
    Returns the lean and the shoulder's distance from the goal at it. The pose is left as it was: the caller gives the
    lean its weight. (Bent here in steps of 2 degrees, at any weight of the action, the trunk took the whole lean in the
    first frame of the reach.)"""
    held = {bn: pose.pb(rig, bn).rotation_quaternion.copy() for bn in LEAN_BONES}

    def distance(x):
        for bn, q in held.items():
            pose.pb(rig, bn).rotation_quaternion = q
        lean_torso(rig, x, seat, reach_turn(s, x))
        bpy.context.view_layer.update()
        return (goal - shoulder_world(rig, s)).length

    near = margin * limit
    lo, hi = lean, lean + math.radians(max_deg)
    d = distance(lo)
    if d <= near:
        hi = lo
    else:
        a, b = lo, hi  # the lean that comes nearest: the distance falls to it and rises after it
        for _ in range(16 if max_deg > 0 else 0):
            third = (b - a) / 3
            if distance(a + third) <= distance(b - third):
                b -= third
            else:
                a += third
        hi, d = b, distance(b)
        if d > near:
            near = d + WORTH if d > limit else max(STRETCHED * limit, d, min(d + WORTH, SURE * limit))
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
    # its right shoulder is 0.1 further in in the clip: there the sleeve went up to a centimetre into the chest module of the
    # researcher, now it stays 2 cm clear
    'crouch-inspect': {'spine': (0.4, 0.0), 'head': (0.0, 0.0), 'curl': 0.9,
                       'L': ((-0.4, 0.0, 0.2), -1.2, (0.05, 0.0)), 'R': ((-0.95, 0.0, 0.0), -0.5, (0.1, 1.0))},
    # its arms are not the clip's (shoulders -2.0, 0, -0.35 and -2.1, 0, 0.35, elbows -1.9 and -1.8): those put both gloves
    # 6 to 9 mm into this helmet. Raised less, less bent and further out, they stay 2 to 4 cm clear of it
    'recoil': {'spine': (-0.12, 0.0), 'head': (0.25, 0.45), 'curl': 0.15,
               'L': ((-1.5, 0.0, -0.1), -1.5, (0.3, -0.9)), 'R': ((-1.6, 0.0, 0.1), -1.4, (0.3, 0.9))},
}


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


def posture(rig, kind, t, yaw=0.0, pitch=0.0, held=0.0, carrying=False):
    """The upper body of a kneel, a crouch or a recoil at full weight: the caller blends it over the idle by the action's
    weight, which is also what throws the arms up in a recoil. yaw, pitch, held: the turn of the head towards its targets as
    idle2 takes it, and their weight: they count from the upright trunk, so the neck makes up for the bend. carrying: the
    left arm holds a board at the side."""
    p = POSTURES[kind]
    bend = [math.degrees(x) for x in p['spine']]
    idle2(rig, t, look_yaw=yaw + math.degrees(p['head'][1]) * (1 - held),
          look_pitch=pitch - sum(bend) * held + math.degrees(p['head'][0]) * (1 - held), contrapposto=False)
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
        arm_by_angles(rig, s, (x + (wander if s == 'R' else 0.0), y, z), elbow + shake, wrist)
        for n in _hand_bones(rig, s):
            pose.pb(rig, n).rotation_quaternion = (1, 0, 0, 0)
        pose.relax_hand(rig, s, curl=p['curl'], thumb=0.55)
