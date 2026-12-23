"""
The acting of a standing character, as render_contract.build_character keys it, on the built operator:
  FAE_MAKEHUMAN_DIR=... blender -b --factory-startup --python-exit-code 1 --python tests/blender/acting_selftest.py
Run by tests/cycles-acting-blender.test.ts when the production Blender and the MakeHuman assets are installed.
FAE_CYCLES_PY_DIR names another adapter to run it on. Prints PASS/FAIL <name> per test; exit 1 on any failure.

The character stands on a constant plan (or turns on the spot), so everything that moves is the acting. Every value is
read from the keyed animation after the build, frame by frame, as a render reads it.

  press_low_key     a key low in front (CF8, CF9): no bone jumps from one frame to the next, the fingertip meets the key
  eyes_low_key      a key so low that the reach lean takes the head past it: the head comes down to it and stays there
  eyes_behind       a target straight behind: the head looks at it over one shoulder, standing, walking and turning around
  breath_steady     the walk's upper body goes over from one speed to another without a step
  type_steady       the finger of a typing hand goes from key to key while it is up
  one_warning       a target out of reach is reported once, with the most that the finger misses
  point_steady      an arm that comes up to point comes up over its frames, and points at the target
  one_hand          a character that turns past straight ahead keeps the hand it started with
  overlapping       of two actions that overlap in one hand the later takes it along, and a look takes the head along
  hands_clear       the drawn hands and forearms stay off the drawn trunk, hips and thighs: idle, walk, point and press
  chest_clear       and off the trunk and the helmet at a target in front of the chest, where the forearm crosses it
  high_target       a trunk leans towards a target over its shoulder no further than that brings the shoulder nearer
  recoil_clear      the arms thrown up in a recoil come up over its frames and stay out of the helmet
  finger_hinge      every bend of the fingers goes towards the palm, not sideways across the hand
  belt_topology     the belt has one vertex count however the waist, the pelvis and the thighs bend it (CF7)
  carry_upright     the board carried in the hanging hand stands upright, on the drawn fingers, the wrist neutral (V005)
  read_contact      the board read from lies on the drawn palm and fingers, with the thumb free of it (GRIP-READ)
"""
import math
import os
import re
import sys
import traceback

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.dont_write_bytecode = True  # no __pycache__ in the adapter directory
REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
sys.path[:0] = [os.environ.get('FAE_CYCLES_PY_DIR') or os.path.join(REPO, 'src/engines/cycles/blender'), os.path.join(REPO, 'tests/blender')]
import acting  # noqa: E402
import builder  # noqa: E402
import legs  # noqa: E402
import locomotion  # noqa: E402
import pose  # noqa: E402
import render_contract as rc  # noqa: E402
from drawn_parts import drawn_parts  # noqa: E402  (beside this file)

IDENT, FPS = 'operator-ops11', 30
# the largest way a bone end goes in one frame (m): the plan's limit for the keyed acting (CF8, CF9)
STEP = 0.060
results = []


def test(fn):
    try:
        msg = fn() or ''
        results.append(True)
        print(f'PASS {fn.__name__} {msg}', flush=True)
    except Exception as e:  # noqa: BLE001
        results.append(False)
        print(f'FAIL {fn.__name__}: {e}', flush=True)
        traceback.print_exc()
    return fn


bpy.ops.wm.read_factory_settings(use_empty=True)
LIB = builder.load(IDENT)
RIG, SUIT, PARTS = builder.build(IDENT, name='Probe')
MEAS = legs.measure(RIG)
builder.build = lambda *a, **k: (RIG, SUIT, PARTS)  # one build for every shot below
legs.measure = lambda rig: MEAS


def shot(seconds, actions=(), heading=lambda t: 0.0, fps=FPS, speed=0.0, **character):
    """Key a shot of the operator (contract space: y up, facing +z at heading 0): it stands at the origin, or glides from
    there along +z at `speed` m/s with the upper body of a walk."""
    for o in [o for o in bpy.data.objects if o.name.startswith('Tablet')]:
        bpy.data.objects.remove(o)
    if RIG.animation_data:
        RIG.animation_data_clear()
    leg, foot = MEAS['restLeg'], MEAS['foot']
    frames = []
    for f in range(round(seconds * fps)):
        h, on = heading(f / fps), speed * f / fps
        feet = {}
        for s, k in (('L', 1), ('R', -1)):
            x, z = k * leg['hipHalfWidth'] * math.cos(h), -k * leg['hipHalfWidth'] * math.sin(h)
            feet[s] = {'sole': {'origin': [x, 0, z + on], 'quat': [0, math.sin(h / 2), 0, math.cos(h / 2)]}, 'toe': 0, 'ankleTarget': [x, foot['ankleSole'], z + on], 'phase': 'stand'}
        frames.append({'f': f, 'root': [0, 0, on], 'heading': h, 'pelvis': {'offset': [0, leg['hipHeight'] - 0.002, 0], 'yaw': 0, 'list': 0}, 'feet': feet, 'cyclePhase': on / 1.3, 'speed': speed, 'walking': speed > 0})
    c = {'cast': 'operator', 'characterId': IDENT, 'identityHash': LIB['identityHash'], 'height': LIB['height'], 'cinematic': LIB['cinematic'], 'holding': 'none', 'actions': list(actions),
         'locomotion': {'samplesPerFrame': 1, 'frames': frames, 'geometry': {'leg': {}, 'foot': {}}}, **character}
    rc.WARN.clear()
    log = []
    rc.build_character(c, fps, log)
    return len(frames), log


def at(f):
    bpy.context.scene.frame_set(f + 1)
    bpy.context.view_layer.update()


def ends():
    return {b.name: RIG.matrix_world @ b.tail for b in RIG.pose.bones}


def steps(n):
    """The largest way of a bone end in one frame of the shot: (m, bone, frame)."""
    worst, last = (0.0, '', 0), None
    for f in range(n):
        at(f)
        now = ends()
        for b in now if last else ():
            worst = max(worst, ((now[b] - last[b]).length, b, f))
        last = now
    return worst


def smooth(n):
    d, bone, f = steps(n)
    assert d < STEP, f'{bone} goes {1000 * d:.1f} mm into frame {f}, limit {1000 * STEP:.0f} mm'
    return f'largest step {1000 * d:.1f} mm ({bone}, frame {f})'


def target(x, y, z):
    return [x, y, z], Vector((x, -z, y))


def turns(n, bone, body=False):
    """The degrees a bone turns into every frame of the shot but the first; body: over the heading of the body."""
    out, last = [], None
    for f in range(n):
        at(f)
        m = RIG.pose.bones[bone].matrix
        q = (m if body else RIG.matrix_world @ m).to_quaternion()
        if last:
            out.append(math.degrees(last.rotation_difference(q).angle))
        last = q
    return [min(x, 360 - x) for x in out]


@test
def press_low_key():
    # the key of testbed-hybrid-control S03: 38 cm in front, 81.5 cm high, straight ahead
    raw, key = target(0.0, 0.815, 0.38)
    n, log = shot(1.6, [{'type': 'press', 'start': 0.4, 'target': raw}])
    msg = smooth(n)
    at(round(0.9 * FPS) + 2)  # the middle of the press: the fingertip dips 3 mm below the key's top
    tip = {s: (acting.fingertip(RIG, s) - (key - Vector((0, 0, 0.003)))).length for s in 'LR'}
    assert min(tip.values()) < 0.005, f'the fingertip is {1000 * min(tip.values()):.1f} mm from the pressed key'
    assert max(log) < 0.003, f'the fingertip misses its goal by {1000 * max(log):.1f} mm'
    return f'{msg}, fingertip {1000 * min(tip.values()):.1f} mm from the pressed key'


@test
def eyes_low_key():
    start = 0.4
    n, _ = shot(1.4, [{'type': 'press', 'start': start, 'target': target(0.0, 0.6, 0.35)[0]}])
    turn = turns(n, 'head')
    first = round(start * FPS)
    way = turn[first:first + round(rc.ACTION_BLEND * FPS)]
    msg = f'the head turns {max(turn):.1f} degrees into frame {turn.index(max(turn)) + 1}, {sum(way):.0f} on its way down'
    assert max(turn) < 1.8 * sum(way) / len(way), f'the head jumps: {msg}'
    return msg


@test
def eyes_behind():
    # a head that reaches 70 degrees goes 140 over its body from one shoulder to the other: over an action's 0.4 s, or over the
    # 80 degrees that a turning body takes for it, never more than 12 degrees in a frame of 1/30 s
    behind = [0.0, 1.55, -3.0]
    msg = []
    for name, seconds, start, move in (
        ('standing', 1.6, 0.2, {}),
        ('walking', 1.6, 0.2, {'speed': 1.2}),
        ('turning', 2.6, -1.0, {'heading': lambda t: math.pi * rc.acting.ease((t - 0.3) / 2.0) - 0.3}),
    ):
        n, _ = shot(seconds, [{'type': 'look', 'start': start, 'target': behind}], **move)
        turn = turns(n, 'head', body=True)
        msg.append(f'{name} {max(turn):.1f} degrees into frame {turn.index(max(turn)) + 1}')
        assert max(turn) < 12, f"the head flips from shoulder to shoulder: {', '.join(msg)}"
    return ', '.join(msg)


@test
def breath_steady():
    if RIG.animation_data:
        RIG.animation_data_clear()
    worst = (0.0, 0, 0)
    for t in (3.0, 7.9, 13.1):
        last = None
        for k in range(101):
            locomotion.walk_upper(RIG, t, 0.0, k / 100)
            bpy.context.view_layer.update()
            now = RIG.matrix_world @ RIG.pose.bones['head'].tail
            if last:
                worst = max(worst, ((now - last).length, t, k / 100))
            last = now
    msg = f'a hundredth of the speed moves the head {1000 * worst[0]:.2f} mm at {worst[2]:.2f} of the cruise, {worst[1]} s'
    assert worst[0] < 0.001, f'the upper body steps: {msg}'
    return msg


@test
def type_steady():
    fps, start = 60, 0.2
    n, log = shot(2.4, [{'type': 'type', 'start': start, 'target': target(-0.1, 1.05, 0.42)[0]}], fps=fps)
    first = round((start + rc.ACTION_BLEND) * fps) + 1
    tip = []
    for f in range(first, n):
        at(f)
        tip.append(acting.fingertip(RIG, 'R'))
    way = [(b - a).length for a, b in zip(tip, tip[1:])]
    worst = max(way)
    msg = f'largest step {1000 * worst:.1f} mm (frame {first + 1 + way.index(worst)} at {fps} fps), off its goal {1000 * max(log):.2f} mm'
    # a press goes 33 mm down in 0.17 s, 5.1 mm in its fastest frame; a key lies up to 42 mm from the next
    assert worst < 0.008, f'the finger jumps between the keys: {msg}'
    assert max(log) < 0.001, f'the finger misses its key: {msg}'
    return msg


@test
def one_warning():
    raw, key = target(-0.2, 1.3, 1.5)
    # a body that turns away takes the shoulder further from its target
    n, _ = shot(1.4, [{'type': 'reach', 'start': 0.2, 'target': raw}], heading=lambda t: 0.9 * min(1.0, t))
    said = [w for w in rc.WARN if 'out of reach' in w]
    miss = 0.0
    for f in range(round((0.2 + rc.ACTION_BLEND) * FPS) + 1, n):
        at(f)
        miss = max(miss, min((acting.fingertip(RIG, s) - key).length for s in 'LR'))
    assert len(said) == 1, f'{len(said)} warnings: {said}'
    told = float(re.search(r'out of reach by ([\d.]+) cm', said[0])[1])
    assert abs(told - 100 * miss) < 0.1, f'the finger misses by up to {100 * miss:.1f} cm: {said[0]}'
    return said[0]


@test
def point_steady():
    # the hand goes from the thigh to an outstretched arm, over a metre in the 0.4 s an action takes to come in, so it
    # is held to its own way: smoothstep's fastest frame goes 1.5 times the even share of it
    raw, tgt = target(-1.4, 2.2, 4.0)
    start = 0.3
    n, _ = shot(1.6, [{'type': 'point', 'start': start, 'target': raw}])
    way = {s: [] for s in 'LR'}
    for f in range(n):
        at(f)
        for s in 'LR':
            way[s].append(acting.fingertip(RIG, s))
    way = {s: [(b - a).length for a, b in zip(p, p[1:])] for s, p in way.items()}
    s = max(way, key=lambda k: sum(way[k]))
    blend = round(rc.ACTION_BLEND * FPS)
    first = round(start * FPS)
    even = sum(way[s][first:first + blend]) / blend
    worst = max(way[s])
    msg = f'largest step {1000 * worst:.0f} mm (frame {way[s].index(worst) + 1}), {worst / even:.2f} times the even share of its way of {blend * even:.2f} m'
    assert worst < 1.8 * even, f'the pointing hand jumps: {msg}, limit 1.8'
    err = acting.pointing_error_deg(RIG, s, tgt)
    assert err < 8, f'the finger points {err:.1f} degrees beside the target'
    return f'{msg}, {err:.1f} degrees from the target'


@test
def one_hand():
    raw, key = target(0.0, 1.0, 0.42)
    n, _ = shot(2.4, [{'type': 'reach', 'start': 0.2, 'target': raw}], heading=lambda t: 0.12 * math.cos(math.pi * max(0.0, min(1.0, t - 1.0))))
    near = []
    for f in range(round(0.7 * FPS), n):
        at(f)
        d = {s: (acting.fingertip(RIG, s) - key).length for s in 'LR'}
        near.append(min(d, key=d.get))
    assert len(set(near)) == 1, f"the hand on the target changes: {''.join(near)}"
    return smooth(n)


@test
def overlapping():
    press = {'type': 'press', 'start': 0.2, 'end': 1.2, 'target': target(0.0, 0.95, 0.42)[0]}
    point = {'type': 'point', 'start': 0.8, 'target': target(-1.4, 2.2, 4.0)[0]}
    alone = [steps(shot(1.4, [a])[0])[0] for a in (press, point)]
    d, bone, f = steps(shot(1.4, [press, point])[0])
    # a hand that goes from one action to the other makes, at most, the way of both at once
    limit = sum(alone)
    msg = f'largest step {1000 * d:.0f} mm ({bone}, frame {f}), {1000 * alone[0]:.0f} and {1000 * alone[1]:.0f} mm alone'
    assert d <= limit, f'the hand jumps from one action to the next: {msg}'
    # a look that starts while the eyes are on the key takes them from there over its own frames, as smoothstep does
    n, _ = shot(1.4, [press, {'type': 'look', 'start': 0.7, 'target': [-3.0, 1.6, 2.0]}])
    turn = turns(n, 'head')
    first = round(0.7 * FPS)
    way = turn[first:first + round(rc.ACTION_BLEND * FPS)]
    assert max(way) < 1.8 * sum(way) / len(way), f'the head jumps to the look: {max(way):.1f} degrees in a frame of {sum(way):.1f}'
    return f'{msg}; the head turns {max(way):.1f} degrees in a frame of {sum(way):.1f}'


def surfaces():
    return drawn_parts(RIG)


def arms_off_body(when, sides='LR'):
    parts = surfaces()
    for s in sides:
        cut = parts[s].overlap(parts['body'])
        assert not cut, f'{when}: arm {s} cuts the trunk, the hips or the thighs: {len(cut)} pairs of triangles'


@test
def hands_clear():
    n, _ = shot(2.0)
    for f in range(0, n, 12):
        at(f)
        arms_off_body(f'frame {f} of the idle')
    RIG.animation_data_clear()
    for speed in (0.6, 1.0):
        for phase in (0.0, 1 / 6, 1 / 3, 1 / 2):
            locomotion.walk_upper(RIG, 0.0, phase, speed)
            arms_off_body(f'phase {phase:.2f} of the walk at {speed} of its speed')
    # and on the way up to a target and at it
    for name, action, frames in (('point', target(-1.4, 2.2, 4.0)[0], range(6, 24)), ('press', target(0.0, 0.815, 0.38)[0], range(6, 30))):
        shot(1.0, [{'type': name, 'start': 0.2, 'target': action}])
        for f in frames:
            at(f)
            arms_off_body(f'frame {f} of the {name}', 'R')
    return f"arms {math.degrees(math.atan(0.12 + RIG.get('hang', 0.0))):.0f} degrees out"


@test
def chest_clear():
    # the middle of the body and to both sides of it, from the height of the belt to that of the eyes, at arm's length and near
    spots = [(0.0, 1.3, 0.55), (0.0, 1.1, 0.4), (0.0, 1.5, 0.5), (-0.1, 1.3, 0.45), (-0.05, 1.5, 0.55), (0.1, 1.3, 0.5), (0.0, 0.95, 0.4)]
    for kind in ('press', 'reach', 'point'):
        for x, y, z in spots:
            spot = (x, y, z + 1.0 if kind == 'point' else z)  # what is pointed at is farther than the stretched arm
            _, log = shot(0.1, [{'type': kind, 'start': -1.0, 'target': target(*spot)[0]}])
            at(1)
            parts = surfaces()
            for s in 'LR':
                cut = {k: len(parts[s].overlap(parts[k])) for k in ('body', 'helmet')}
                assert not any(cut.values()), f'{kind} at {spot}: arm {s} cuts {cut} (pairs of triangles)'
            assert max(log, default=0.0) < 0.001, f'{kind} at {spot}: the finger misses by {1000 * max(log):.1f} mm'
    return f'{len(spots)} places, pressed, reached for and pointed at'


@test
def high_target():
    # from a kneel: its trunk is bowed already
    kneel = {'type': 'kneel', 'start': -2.0}
    shot(0.1, [kneel])
    at(0)
    limit = acting.tip_reach(RIG, 'R', acting.PRESS_FLEX)
    top = acting.shoulder_world(RIG, 'R')
    msg = []
    for forward, up in ((1.0, 0.4), (1.1, 0.35), (1.05, 0.5)):  # in arms' lengths
        shot(0.1, [kneel])
        at(0)
        goal = top + Vector((0.05, -forward * limit, up * limit))
        lean, reach = acting.lean_to_reach(RIG, 'R', goal, limit, 0.0)
        less = acting.lean_to_reach(RIG, 'R', goal, limit, max(0.0, lean - math.radians(5)), max_deg=0.0)[1]
        msg.append(f'{math.degrees(lean):.0f} degrees, the last 5 of them {1000 * (less - reach):.0f} mm')
        assert less > reach + 0.005, f'a target {forward} forward and {up} up: {msg[-1]} nearer'
        shot(0.1, [kneel, {'type': 'press', 'start': -1.0, 'target': [goal.x, goal.z, -goal.y]}])
        at(1)
        parts = surfaces()
        cut = len(parts['R'].overlap(parts['helmet']))
        assert not cut, f'a target {forward} forward and {up} up: the arm cuts the helmet, {cut} pairs of triangles'
    return '; '.join(msg)


@test
def recoil_clear():
    start = 0.2
    n, _ = shot(1.6, [{'type': 'recoil', 'start': start}])
    way = []
    last = None
    for f in range(n):
        at(f)
        tip = {s: acting.fingertip(RIG, s) for s in 'LR'}
        way.append({s: (tip[s] - last[s]).length if last else 0.0 for s in 'LR'})
        last = tip
    msg = []
    first, blend = round(start * FPS) + 1, round(rc.ACTION_BLEND * FPS)
    for s in 'LR':
        up = [w[s] for w in way[first:first + blend]]
        msg.append(f'{s} {1000 * max(up):.0f} mm in a frame, {max(up) * blend / sum(up):.2f} times the even share')
        assert max(up) < 1.8 * sum(up) / blend, f'the arm jumps up: {msg[-1]}, limit 1.8'
    for f in range(first, n, 3):
        at(f)
        parts = surfaces()
        for s in 'LR':
            cut = parts[s].overlap(parts['helmet'])
            assert not cut, f'arm {s} cuts the helmet in frame {f}: {len(cut)} pairs of triangles'
    return ', '.join(msg)


@test
def finger_hinge():
    """A bend that a hand shape makes takes a finger towards the palm, in the plane that the MakeHuman skeleton gives it: the
    normal of that plane is the local Z of the finger's bones (mh.py). The side of the palm is the one towards which the
    finger is curved at rest; that curve is too small (8 to 20 degrees) to give the plane itself."""
    if RIG.animation_data:
        RIG.animation_data_clear()
    digits = [(s, i) for s in 'LR' for i in range(2, 6)]
    plane = {}
    for s, i in digits:
        a, b = [(RIG.data.bones[f'finger{i}-{j}.{s}'].tail_local - RIG.data.bones[f'finger{i}-{j}.{s}'].head_local).normalized() for j in (1, 3)]
        plane[s, i] = (b - a * a.dot(b)).normalized(), RIG.data.bones[f'finger{i}-1.{s}'].matrix_local.to_3x3().col[2].normalized()

    def tips(shape):
        """The end of each finger from its knuckle, in the frame of the bone that carries it."""
        pose.reset(RIG)
        for s in 'LR':
            shape(RIG, s)
        bpy.context.view_layer.update()
        b = RIG.pose.bones
        out = {}
        for s, i in digits:
            hand = b[f'finger{i}-1.{s}'].parent
            m = hand.bone.matrix_local.to_3x3() @ hand.matrix.to_3x3().inverted()
            out[s, i] = m @ (b[f'finger{i}-3.{s}'].tail - b[f'finger{i}-1.{s}'].head)
        return out
    rest, worst = tips(lambda rig, s: None), {}
    for name, shape in (('relaxed', pose.relax_hand), ('grip', pose.grip_hand), ('press', acting.press_hand), ('point', acting.point_hand)):
        for (s, i), tip in tips(shape).items():
            towards, across = plane[s, i]
            way = tip - rest[s, i]
            if way.length < 0.01:
                continue  # the stretched index of a pointing hand
            worst[name] = max(worst.get(name, 0.0), math.degrees(math.asin(min(1.0, abs(way.normalized().dot(across))))))
            assert name == 'point' and i == 2 or way.dot(towards) > 0, f'{name}: finger {i}.{s} bends away from the palm'
    pose.reset(RIG)
    msg = ', '.join(f'{k} {v:.0f}' for k, v in worst.items())
    assert max(worst.values()) < 10, f'the fingers go sideways, degrees out of the plane they bend in: {msg}'
    return f'degrees out of the plane they bend in: {msg}'


@test
def belt_topology():
    belt = next(o for o in bpy.data.objects if o.name.startswith('Belt') and o.parent == RIG)
    shot(0.1)
    if RIG.animation_data:
        RIG.animation_data_clear()
    counts = {}
    for bone in ('spine03', 'spine04', 'spine05', 'pelvis.L', 'pelvis.R', 'upperleg01.L', 'upperleg01.R'):
        for axis in ((1, 0, 0), (0, 1, 0), (0, 0, 1)):
            for deg in (-40, -25, 0, 25, 40):
                pose.reset(RIG)
                pose.rot(RIG, bone, axis, deg)
                bpy.context.view_layer.update()
                ev = belt.evaluated_get(bpy.context.evaluated_depsgraph_get())
                counts.setdefault(len(ev.data.vertices), []).append((bone, axis, deg))
    assert len(counts) == 1, f'the belt has {({k: len(v) for k, v in counts.items()})} vertices (count: poses)'
    return f'{next(iter(counts))} vertices in every pose'


def drawn_hand(s):
    """The evaluated vertices of the drawn hand and the part each belongs to: 0 palm, 1 thumb, 2 to 5 fingers, 6 the heel
    (the wrist and the ball of the thumb, finger1-1 in MakeHuman)."""
    dg = bpy.context.evaluated_depsgraph_get()
    P, D = [], []
    for o in bpy.data.objects:
        if o.type != 'MESH' or o.hide_render or not o.vertex_groups.get(f'finger3-3.{s}'):
            continue
        ev = o.evaluated_get(dg)
        names = {g.index: g.name for g in o.vertex_groups if g.name in RIG.data.bones}
        for v in ev.data.vertices:
            g = max((g for g in v.groups if g.group in names), key=lambda g: g.weight, default=None)
            bone = names[g.group] if g else ''
            if bone.endswith('.' + s) and bone.startswith(('finger', 'metacarpal', 'wrist')):
                P.append(ev.matrix_world @ v.co)
                D.append(6 if bone.startswith(('wrist', 'finger1-1')) else int(bone[6]) if bone.startswith('finger') else 0)
    return np.array(P), np.array(D)


def board_gaps():
    """How far the drawn hand is from the board (mm, below 0 = inside), per digit."""
    ob = next(o for o in bpy.data.objects if o.name.startswith('Tablet') and 'Screen' not in o.name)
    P, D = drawn_hand('L')
    m = np.array(ob.matrix_world.inverted())
    q = np.abs(P @ m[:3, :3].T + m[:3, 3]) - np.array(acting.TABLET_SIZE) / 2
    d = np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(axis=1), 0)
    return ob, {int(k): round(1000 * float(d[D == k].min()), 2) for k in np.unique(D)}


@test
def carry_upright():
    n, _ = shot(2.0, holding='tablet')
    lean = bent = 0.0
    for f in range(0, n, 6):
        at(f)
        ob, gap = board_gaps()
        up = (ob.matrix_world.to_3x3() @ Vector((0, 1, 0))).normalized()  # the board's own top edge is up, not only its line
        lean = max(lean, math.degrees(up.angle(Vector((0, 0, 1)))))
        b = RIG.pose.bones
        fore = b['lowerarm02.L'].tail - b['lowerarm01.L'].head
        bent = max(bent, math.degrees(fore.angle(b['metacarpal3.L'].tail - b['wrist.L'].head)))
        # the fingers and the thumb touch the board; the palm and its heel stay outside it, the palm no further from its top
        # edge than the 28 mm of the fitted Three.js grip (docs/TABLET_GRIP.md, Part 3)
        off = {k: v for k, v in gap.items() if not (0 <= v <= (28 if k == 0 else math.inf) if k in (0, 6) else -0.05 <= v <= 1)}
        assert not off, f'frame {f}: {off} mm of {gap} (0 palm, 1 thumb, 2 to 5 fingers, 6 heel)'
        arms_off_body(f'frame {f}', 'L')
        board = BVHTree.FromPolygons([ob.matrix_world @ v.co for v in ob.data.vertices], [tuple(p.vertices) for p in ob.data.polygons])
        assert not board.overlap(surfaces()['body']), f'frame {f}: the board cuts the thigh'
    assert lean < 5, f'the carried board leans {lean:.1f} degrees'
    # RULA (McAtamney and Corlett 1993) scores a neutral wrist 1, one bent by up to 15 degrees 2 and more than that 3
    assert bent <= 15, f'the wrist of the carrying hand is bent by {bent:.1f} degrees'
    return f'leans at most {lean:.1f} degrees, wrist bent {bent:.1f} degrees, drawn hand to board {gap} mm'


@test
def read_contact():
    n, _ = shot(1.0, holding='tablet', grip='read')
    at(n - 1)
    _, gap = board_gaps()
    off = {k: v for k, v in gap.items() if k in (0, 2, 3, 4, 5) and not -0.05 <= v <= 3}
    assert not off, f'digits off the board (0 palm, 2 to 5 fingers): {off} mm of {gap}'
    assert gap[6] >= -0.05, f'the heel of the hand is {-gap[6]} mm inside the board'
    assert gap[1] > 3, f'the thumb is {gap[1]} mm from the board'
    return f'drawn hand to board {gap} mm'


print(f"FAE_ACTING_SELFTEST {'OK' if all(results) else 'FAILED'} {sum(results)}/{len(results)}", flush=True)
sys.exit(0 if all(results) else 1)
