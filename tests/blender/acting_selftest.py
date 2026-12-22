"""
The acting of a standing character, as render_contract.build_character keys it, on the built operator:
  FAE_MAKEHUMAN_DIR=... blender -b --factory-startup --python-exit-code 1 --python tests/blender/acting_selftest.py
Run by tests/cycles-acting-blender.test.ts when the production Blender and the MakeHuman assets are installed.
FAE_CYCLES_PY_DIR names another adapter to run it on. Prints PASS/FAIL <name> per test; exit 1 on any failure.

The character stands on a constant plan (or turns on the spot), so everything that moves is the acting. Every value is
read from the keyed animation after the build, frame by frame, as a render reads it.

  press_low_key     a key low in front (CF8, CF9): no bone jumps from one frame to the next, the fingertip meets the key
  point_steady      an arm that comes up to point comes up over its frames, and points at the target
  one_hand          a character that turns past straight ahead keeps the hand it started with
  belt_topology     the belt has one vertex count however the waist, the pelvis and the thighs bend it (CF7)
  carry_upright     the board carried in the hanging hand stands upright, held by the drawn hand (V005)
  read_contact      the board read from lies on the drawn palm and fingers, with the thumb free of it (GRIP-READ)
"""
import math
import os
import sys
import traceback

import bpy
import numpy as np
from mathutils import Vector

sys.dont_write_bytecode = True  # no __pycache__ in the adapter directory
REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
sys.path.insert(0, os.environ.get('FAE_CYCLES_PY_DIR') or os.path.join(REPO, 'src/engines/cycles/blender'))
import acting  # noqa: E402
import builder  # noqa: E402
import legs  # noqa: E402
import pose  # noqa: E402
import render_contract as rc  # noqa: E402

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


def shot(seconds, actions=(), heading=lambda t: 0.0, **character):
    """Key a shot of the operator standing at the origin (contract space: y up, facing +z at heading 0)."""
    for o in [o for o in bpy.data.objects if o.name.startswith('Tablet')]:
        bpy.data.objects.remove(o)
    if RIG.animation_data:
        RIG.animation_data_clear()
    leg, foot = MEAS['restLeg'], MEAS['foot']
    frames = []
    for f in range(round(seconds * FPS)):
        h = heading(f / FPS)
        feet = {}
        for s, k in (('L', 1), ('R', -1)):
            x, z = k * leg['hipHalfWidth'] * math.cos(h), -k * leg['hipHalfWidth'] * math.sin(h)
            feet[s] = {'sole': {'origin': [x, 0, z], 'quat': [0, math.sin(h / 2), 0, math.cos(h / 2)]}, 'toe': 0, 'ankleTarget': [x, foot['ankleSole'], z], 'phase': 'stand'}
        frames.append({'f': f, 'root': [0, 0, 0], 'heading': h, 'pelvis': {'offset': [0, leg['hipHeight'] - 0.002, 0], 'yaw': 0, 'list': 0}, 'feet': feet, 'cyclePhase': 0, 'speed': 0, 'walking': False})
    c = {'cast': 'operator', 'characterId': IDENT, 'identityHash': LIB['identityHash'], 'height': LIB['height'], 'cinematic': LIB['cinematic'], 'holding': 'none', 'actions': list(actions),
         'locomotion': {'samplesPerFrame': 1, 'frames': frames, 'geometry': {'leg': {}, 'foot': {}}}, **character}
    rc.WARN.clear()
    log = []
    rc.build_character(c, FPS, log)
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
    worst = 0.0
    for f in range(0, n, 6):
        at(f)
        ob, _ = board_gaps()
        up = (ob.matrix_world.to_3x3() @ Vector((0, 1, 0))).normalized()
        worst = max(worst, math.degrees(math.acos(min(1.0, abs(up.z)))))
    assert worst < 5, f'the carried board leans {worst:.1f} degrees'
    return f'leans at most {worst:.1f} degrees, drawn hand to board {board_gaps()[1]} mm'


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
