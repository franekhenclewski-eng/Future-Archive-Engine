"""
Posing helpers for the MakeHuman default rig: rotations about armature-space axes (independent of bone roll),
two-bone IK for arms and legs (Blender IK constraints, twist bones locked), and authored poses.
"""
import math

import bpy
from mathutils import Matrix, Quaternion, Vector

ARM = ['clavicle', 'shoulder01', 'upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02', 'wrist']
FINGERS = [f'finger{i}-{j}' for i in range(1, 6) for j in range(1, 4)]


def pb(rig, name):
    p = rig.pose.bones[name]
    p.rotation_mode = 'QUATERNION'
    return p


def _upd():
    bpy.context.view_layer.update()


def rot(rig, name, axis, deg):
    """Rotate a bone by `deg` about an armature-space axis, in its CURRENT posed frame (roll-independent)."""
    _upd()
    p = pb(rig, name)
    m = p.matrix.to_quaternion()
    delta = m.inverted() @ Quaternion(Vector(axis).normalized(), math.radians(deg)) @ m
    p.rotation_quaternion = p.rotation_quaternion @ delta


def aim(rig, name, direction):
    """Swing a bone so it points along an armature-space direction (no twist)."""
    _upd()
    p = pb(rig, name)
    cur = (p.tail - p.head).normalized()
    q = cur.rotation_difference(Vector(direction).normalized())
    m = p.matrix.to_quaternion()
    p.rotation_quaternion = p.rotation_quaternion @ (m.inverted() @ q @ m)


def twist(rig, name, deg):
    """Twist a bone about its own posed axis."""
    _upd()
    p = pb(rig, name)
    rot(rig, name, (p.tail - p.head).normalized(), deg)


def rot_local(rig, name, axis, deg):
    p = pb(rig, name)
    p.rotation_quaternion = Quaternion(Vector(axis), math.radians(deg)) @ p.rotation_quaternion


def reset(rig):
    for p in rig.pose.bones:
        p.rotation_mode = 'QUATERNION'
        p.rotation_quaternion = (1, 0, 0, 0)
        p.location = (0, 0, 0)
    for p in rig.pose.bones:
        for c in list(p.constraints):
            p.constraints.remove(c)


def side(s):
    """'L' is the character's left (+X, the model faces -Y)."""
    return 1 if s == 'L' else -1


def arms_down(rig, s, out=0.13, back=0.05, flex=12, palm=0):
    """Arms hanging at the sides: upper arm slightly out and back, elbow softly flexed, palm toward the thigh. `out` is a
    bare body's; what the character wears holds the arms wider by the rig's own 'hang' (acting.hang_width)."""
    k = side(s)
    out += rig.get('hang', 0.0)
    aim(rig, f'upperarm01.{s}', (k * out, back, -1))
    aim(rig, f'upperarm02.{s}', (k * out, back, -1))
    f = math.radians(flex)
    d = (k * out * 0.6, back - math.sin(f), -math.cos(f))
    aim(rig, f'lowerarm01.{s}', d)
    aim(rig, f'lowerarm02.{s}', d)
    if palm:
        twist(rig, f'lowerarm02.{s}', k * palm)


# local axis about which fingers 2-5 bend towards the palm: a finger bone's Z is the normal of the plane it bends in
# (mh.py rolls it there); about its X the finger swings sideways, towards the thumb
FINGER_BEND = (0, 0, -1)


def relaxed_flex(curl=1.0):
    """The bend (degrees) of the three joints of fingers 2 to 5 in a relaxed hand, increasing from index to little finger."""
    return {i: tuple(curl * (10 + 4 * i + (6 if j > 1 else 0)) for j in (1, 2, 3)) for i in range(2, 6)}


def relax_hand(rig, s, curl=1.0, thumb=0.6):
    """Natural relaxed curl (relaxed_flex)."""
    for i, bend in relaxed_flex(curl).items():
        for j, deg in enumerate(bend, 1):
            rot_local(rig, f'finger{i}-{j}.{s}', FINGER_BEND, deg)
    thumb_in(rig, s, thumb)


def thumb_in(rig, s, amount=0.6):
    """Bring the thumb from the rest pose (sticking out forward) in alongside the index finger, armature space."""
    _upd()
    idx = rig.pose.bones[f'finger2-1.{s}']
    d_idx = (idx.tail - idx.head).normalized()
    for j, f in ((1, 0.8), (2, 1.0), (3, 1.0)):
        p = rig.pose.bones[f'finger1-{j}.{s}']
        cur = (p.tail - p.head).normalized()
        aim(rig, f'finger1-{j}.{s}', cur.lerp(d_idx, amount * f))


def apply_grip(rig, grip):
    """Set a solved hand pose ({bone: local quaternion}, e.g. acting.hold_tablet's) exactly, replacing any curl: the
    hand's shape relative to what it holds is the same on every frame."""
    for n, q in grip.items():
        pb(rig, n).rotation_quaternion = q


def grip_hand(rig, s, curl=1.0):
    for i in range(2, 6):
        for j in range(1, 4):
            rot_local(rig, f'finger{i}-{j}.{s}', FINGER_BEND, curl * (35 + 10 * (j - 1)))
    thumb_in(rig, s, 0.35 * curl)


def contrapposto(rig, weight='R', amount=1.0):
    """Weight on one leg: pelvis drops on the free side, the free knee bends, shoulders counter-tilt."""
    k = side(weight)
    a = amount
    rot(rig, 'spine05', (0, 1, 0), -k * 3 * a)  # pelvis region tilt
    rot(rig, 'spine03', (0, 1, 0), k * 4 * a)  # counter-tilt in the chest
    rot(rig, 'spine04', (0, 0, 1), k * 3 * a)
    free = 'L' if weight == 'R' else 'R'
    rot(rig, f'upperleg01.{free}', (1, 0, 0), 6 * a)
    rot(rig, f'lowerleg01.{free}', (1, 0, 0), -10 * a)
    rot(rig, f'upperleg01.{free}', (0, 1, 0), side(free) * 2 * a)
    rot(rig, 'neck01', (0, 1, 0), -k * 2 * a)


# how a turn of the head is spread over the neck
NECK = (('neck01', 0.3), ('neck02', 0.3), ('head', 0.4))


def look(rig, yaw=0, pitch=0):
    for b, f in NECK:
        rot(rig, b, (0, 0, 1), yaw * f)
        rot(rig, b, (1, 0, 0), pitch * f)


def ik(rig, tip, target, pole=None, chain=4, lock=()):
    p = rig.pose.bones[tip]
    c = p.constraints.new('IK')
    c.target = target
    c.chain_count = chain
    if pole is not None:
        c.pole_target = pole
        c.pole_angle = math.radians(-90)
    for b in lock:
        q = rig.pose.bones[b]
        q.lock_ik_x = q.lock_ik_y = q.lock_ik_z = True
    return c


def empty(name, loc, size=0.05):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = size
    e.location = loc
    bpy.context.collection.objects.link(e)
    return e


def ground(rig, body):
    """Move the rig so the lowest point of the posed body touches z = 0."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = body.evaluated_get(dg)
    zs = [(ev.matrix_world @ v.co).z for v in ev.data.vertices]
    rig.location.z -= min(zs)
    bpy.context.view_layer.update()


def two_bone(rig, upper, lower, target, pole_dir):
    """Analytic two-bone IK in armature space: the joint lies in the plane of root, target and pole_dir.
    `upper`/`lower` are tuples of consecutive (twist) bones treated as one segment each. Returns the reach error."""
    _upd()
    P = rig.pose.bones
    H = P[upper[0]].head.copy()
    L1 = sum(rig.data.bones[b].length for b in upper)
    L2 = sum(rig.data.bones[b].length for b in lower)
    T = Vector(target)
    d_vec = T - H
    d = min(d_vec.length, (L1 + L2) * 0.9995)
    u = d_vec.normalized()
    a = (L1 * L1 - L2 * L2 + d * d) / (2 * d)
    h = math.sqrt(max(0.0, L1 * L1 - a * a))
    pv = Vector(pole_dir)
    v = (pv - u * pv.dot(u)).normalized()
    K = H + u * a + v * h
    for b in upper:
        aim(rig, b, K - H)
    _upd()
    for b in lower:
        aim(rig, b, T - P[lower[0]].head)
    _upd()
    return (P[lower[-1]].tail - T).length
