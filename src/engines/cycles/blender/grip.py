"""Reading tablet grip for the Cycles adapter (character/interaction.ts "read").

Kept out of acting.py on purpose: acting.py is an identity-asset source (identity-assets.ts IDENTITY_SOURCES), and the
grip only affects shots that ask for it, so adding it must not rebuild the identity models. render_contract.py imports
it statically, so it is part of the production cache key (cycles cache: the import closure of render_contract.py).
"""
import math

from mathutils import Matrix, Vector

import costume
import pose
from acting import FINGER_PAD, TABLET_SIZE, _finger_axis, _hand_bones, _palmar, _parent_keep_world, _world

# reading grip (character/interaction.ts "read"): the wrist in front of the body, forearm forward, palm up
READ_WRIST = (0.03, -0.34, -0.25)    # wrist target from the shoulder, rig frame (model faces -Y), x mirrored per side
READ_FLEX = {2: (8, 4, 2), 3: (7, 4, 2), 4: (8, 5, 2), 5: (10, 6, 3)}


def _lift_finger(rig, s, i, n, height, tol=0.002):
    """Rotate finger i's base joint about its flex axis until its highest joint reaches `height` along `n`."""
    pb = rig.pose.bones
    top = lambda: max(_world(rig, pb[f'finger{i}-{j}.{s}'].tail).dot(n) for j in (1, 2, 3))  # noqa: E731
    step = 4.0
    for _ in range(40):
        err = height - top()
        if abs(err) < tol or step < 0.05:
            break
        before = top()
        pose.rot_local(rig, f'finger{i}-1.{s}', (1, 0, 0), step)
        pose._upd()
        after = top()
        if (after - before) * err < 0 or abs(after - height) > abs(before - height):
            pose.rot_local(rig, f'finger{i}-1.{s}', (1, 0, 0), -step)  # wrong way or overshoot: undo, flip, refine
            pose._upd()
            step = -step / 2


def read_tablet(rig, s, name='Tablet'):
    """Reading hold: the tablet rests on the palm of hand `s` in front of the body, screen up, its top edge away from
    the character (character/interaction.ts "read", the Three.js legacy grip). The arm is solved once with the
    analytic two-bone IK to a wrist point in front of the shoulder, the forearm is twisted until the palm faces up,
    the fingers lie nearly flat, and the board is fitted to the palm and finger pads from above (no penetration).
    The board is parented to metacarpal3.

    Returns (board, grip, arm, contact): grip = the hand's bone quaternions, arm = the arm's (both re-applied on every
    frame by the caller), contact = measured gaps (m) between the pads/palm and the back face."""
    pb = rig.pose.bones
    k = pose.side(s)
    sh = pb[f'upperarm01.{s}'].head
    T = sh + Vector((k * READ_WRIST[0], READ_WRIST[1], READ_WRIST[2]))
    pose.two_bone(rig, (f'upperarm01.{s}', f'upperarm02.{s}'), (f'lowerarm01.{s}', f'lowerarm02.{s}'), T, (k * 0.4, 0.5, -1))
    for n in _hand_bones(rig, s):
        pose.pb(rig, n).rotation_quaternion = (1, 0, 0, 0)
    for i, flex in READ_FLEX.items():
        for j, deg in zip((1, 2, 3), flex):
            pose.rot_local(rig, f'finger{i}-{j}.{s}', (1, 0, 0), deg)
    pose.thumb_in(rig, s, 0.15)
    pose._upd()
    # supinate: twist the forearm until the palm faces up (world +Z)
    up = Vector((0, 0, 1))
    for _ in range(3):
        fore = (_world(rig, pb[f'lowerarm02.{s}'].tail) - _world(rig, pb[f'lowerarm01.{s}'].head)).normalized()
        pal = _palmar(rig, s)
        a = pal - fore * pal.dot(fore)
        b = up - fore * up.dot(fore)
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
    n = _palmar(rig, s)  # out of the palm: the board lies on this side
    fa = _finger_axis(rig, s)
    u = (fa - n * fa.dot(n)).normalized()  # forward along the fingers: the board's top
    pts = [_world(rig, pb[f'finger{i}-{j}.{s}'].tail) for i in range(2, 6) for j in (1, 2, 3)]
    pts += [_world(rig, pb[f'metacarpal{i}.{s}'].tail) for i in range(1, 5)]
    back = max(x.dot(n) for x in pts) + FINGER_PAD
    # the fingers droop below the palm plane in the rest pose: lift each one at its base joint until its highest
    # joint touches the back of the board (the board itself stays flat on the palm)
    for i in range(2, 6):
        _lift_finger(rig, s, i, n, back - FINGER_PAD)
    W, H, T3 = TABLET_SIZE
    half = T3 / 2
    knuckle = _world(rig, pb[f'metacarpal3.{s}'].tail)
    centre = knuckle + u * 0.02 + n * (back + half - knuckle.dot(n))
    w = u.cross(n).normalized()
    R = Matrix((list(w) + [0], list(u) + [0], list(n) + [0], [0, 0, 0, 1])).transposed()  # X = Y x Z
    body = costume.rounded_box(f'{name}{s}', TABLET_SIZE, (0, 0, 0), costume.M.painted('tablet', (0.08, 0.085, 0.09), rough=0.38), bevel=0.005)
    scr = costume.rounded_box(f'{name}Screen{s}', (W - 0.02, H - 0.04, 0.002), (0, 0, 0), costume.M.emissive('tablet-screen', (0.25, 0.7, 0.8), 1.2), bevel=0.001)
    for ob, off in ((body, 0.0), (scr, half + 0.001)):
        ob.matrix_world = Matrix.Translation(centre + n * off) @ R
        _parent_keep_world(ob, rig, f'metacarpal3.{s}')
    gaps = {f'finger{i}': round(back - FINGER_PAD - max(_world(rig, pb[f'finger{i}-{j}.{s}'].tail).dot(n) for j in (1, 2, 3)), 4) for i in range(2, 6)}
    gaps['palm'] = round(back - FINGER_PAD - max(_world(rig, pb[f'metacarpal{i}.{s}'].tail).dot(n) for i in range(1, 5)), 4)
    gaps['palmUp'] = round(n.dot(up), 3)
    grip = {nm: pb[nm].rotation_quaternion.copy() for nm in _hand_bones(rig, s)}
    arm = {nm: pb[nm].rotation_quaternion.copy() for nm in (f'upperarm01.{s}', f'upperarm02.{s}', f'lowerarm01.{s}', f'lowerarm02.{s}')}
    return body, grip, arm, gaps
