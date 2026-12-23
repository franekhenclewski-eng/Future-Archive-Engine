"""Reading tablet grip for the Cycles adapter (character/interaction.ts "read").

Kept out of acting.py on purpose: acting.py is an identity-asset source (identity-assets.ts IDENTITY_SOURCES), and the
grip only affects shots that ask for it, so adding it must not rebuild the identity models. render_contract.py imports
it statically, so it is part of the production cache key (cycles cache: the import closure of render_contract.py).
"""
import math

import bpy
import numpy as np
from mathutils import Matrix, Vector

import costume
import pose
from acting import FINGER_BEND, TABLET_SIZE, _finger_axis, _hand_bones, _palmar, _parent_keep_world, _world, turn_palm

# reading grip (character/interaction.ts "read"): the wrist in front of the body, forearm forward, palm up
READ_WRIST = (0.03, -0.34, -0.25)    # wrist target from the shoulder, rig frame (model faces -Y), x mirrored per side
READ_FLEX = {2: (8, 4, 2), 3: (7, 4, 2), 4: (8, 5, 2), 5: (10, 6, 3)}
FLEX_RANGE = (-30.0, 45.0)  # degrees a finger may turn at its base from READ_FLEX, extended to flexed
THUMB_RANGE = (60.0, 0.0)   # degrees the thumb may turn down at its base, out of the way to as it was
CONTACT = 0.0003            # m: a finger this close under the board touches it
THUMB_FREE = 0.005          # m between the thumb and the board (the thumb of the contract is free)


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


def read_tablet(rig, s, name='Tablet'):
    """Reading hold: the tablet rests on the palm of hand `s` in front of the body, screen up, its top edge away from
    the character (character/interaction.ts "read", the Three.js legacy grip). The arm is solved once with the
    analytic two-bone IK to a wrist point in front of the shoulder, the forearm is twisted until the palm faces up,
    the board is lowered onto the drawn palm, each finger flexes at its base from fully extended until its surface first
    touches the back face, and the thumb turns down the least it must to stay THUMB_FREE clear of the board (no
    penetration; the same fit as the Three.js grip, character/runtime/grip-fit.ts). The board is parented to metacarpal3.

    Returns (board, grip, arm, contact): grip = the hand's bone quaternions, arm = the arm's (both re-applied on every
    frame by the caller), contact = the gaps (m) between the drawn hand and the board, per finger, palm and thumb."""
    pb = rig.pose.bones
    k = pose.side(s)
    sh = pb[f'upperarm01.{s}'].head
    T = sh + Vector((k * READ_WRIST[0], READ_WRIST[1], READ_WRIST[2]))
    pose.two_bone(rig, (f'upperarm01.{s}', f'upperarm02.{s}'), (f'lowerarm01.{s}', f'lowerarm02.{s}'), T, (k * 0.4, 0.5, -1))
    for n in _hand_bones(rig, s):
        pose.pb(rig, n).rotation_quaternion = (1, 0, 0, 0)
    for i, flex in READ_FLEX.items():
        for j, deg in zip((1, 2, 3), flex):
            pose.rot_local(rig, f'finger{i}-{j}.{s}', FINGER_BEND, deg)
    pose.thumb_in(rig, s, 0.15)
    pose._upd()
    up = Vector((0, 0, 1))
    turn_palm(rig, s, up)  # supinate
    n = _palmar(rig, s)  # out of the palm: the board lies on this side
    fa = _finger_axis(rig, s)
    u = (fa - n * fa.dot(n)).normalized()  # forward along the fingers: the board's top
    W, H, T3 = TABLET_SIZE
    half = T3 / 2
    w = u.cross(n).normalized()
    middle = _world(rig, pb[f'metacarpal3.{s}'].tail) + u * 0.02
    hand = _drawn_hand(rig, s)

    def height(points):
        """The highest of the points under the board's outline, along its normal."""
        d = points - np.array(middle)
        under = (np.abs(d @ np.array(w)) < W / 2) & (np.abs(d @ np.array(u)) < H / 2)
        return float((points[under] @ np.array(n)).max(initial=-math.inf))

    def board_centre():
        return middle + n * (back + half - middle.dot(n))

    def distance(points):
        """How far the points are from the board (below 0: inside it)."""
        d = points - np.array(board_centre())
        q = np.abs(np.stack([d @ np.array(x) for x in (w, u, n)], axis=1)) - np.array(TABLET_SIZE) / 2
        return float((np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(axis=1), 0)).min())

    bases = {i: pose.pb(rig, f'finger{i}-1.{s}').rotation_quaternion.copy() for i in range(1, 6)}
    out = _world(rig, pb[f'finger1-3.{s}'].tail) - _world(rig, pb[f'finger1-1.{s}'].head)
    down = rig.matrix_world.to_3x3().inverted() @ (u if u.cross(out).dot(n) < 0 else -u)

    def turn_to(turn):
        for i in range(1, 6):
            base = f'finger{i}-1.{s}'
            pose.pb(rig, base).rotation_quaternion = bases[i]
            if i == 1:
                pose.rot(rig, base, tuple(down), turn[i])
            else:
                pose.rot_local(rig, base, FINGER_BEND, turn[i])

    # the board comes down onto the palm with every digit out of its way; then each finger turns up to its first contact
    # and the thumb as far as it stays free. They take the skin of the palm along (about a millimetre), so the board goes
    # back onto it and the digits follow
    ranges = {1: THUMB_RANGE, **{i: FLEX_RANGE for i in range(2, 6)}}
    clear = {i: r[0] for i, r in ranges.items()}
    turn_to(clear)
    back = height(hand()[0])
    for _ in range(3):
        clear, meets = ({i: r[e] for i, r in ranges.items()} for e in (0, 1))
        for _ in range(12):
            mid = {i: (clear[i] + meets[i]) / 2 for i in ranges}
            turn_to(mid)
            _, thumb, *fingers = hand()
            (clear if distance(thumb) > THUMB_FREE else meets)[1] = mid[1]
            for i, x in enumerate(fingers, 2):
                (clear if back - height(x) > CONTACT else meets)[i] = mid[i]
        turn_to(clear)
        back = height(hand()[0])
    centre = board_centre()
    R = Matrix((list(w) + [0], list(u) + [0], list(n) + [0], [0, 0, 0, 1])).transposed()  # X = Y x Z
    body = costume.rounded_box(f'{name}{s}', TABLET_SIZE, (0, 0, 0), costume.M.painted('tablet', (0.08, 0.085, 0.09), rough=0.38), bevel=0.005)
    scr = costume.rounded_box(f'{name}Screen{s}', (W - 0.02, H - 0.04, 0.002), (0, 0, 0), costume.M.emissive('tablet-screen', (0.25, 0.7, 0.8), 1.2), bevel=0.001)
    for ob, off in ((body, 0.0), (scr, half + 0.001)):
        ob.matrix_world = Matrix.Translation(centre + n * off) @ R
        _parent_keep_world(ob, rig, f'metacarpal3.{s}')
    palm, thumb, *fingers = hand()
    gaps = {f'finger{i}': round(back - height(x), 4) for i, x in enumerate(fingers, 2)}
    gaps.update(palm=round(back - height(palm), 4), thumb=round(distance(thumb), 4))
    gaps['palmUp'] = round(n.dot(up), 3)
    grip = {nm: pb[nm].rotation_quaternion.copy() for nm in _hand_bones(rig, s)}
    arm = {nm: pb[nm].rotation_quaternion.copy() for nm in (f'upperarm01.{s}', f'upperarm02.{s}', f'lowerarm01.{s}', f'lowerarm02.{s}')}
    return body, grip, arm, gaps
