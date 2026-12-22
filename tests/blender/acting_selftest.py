"""
The acting of a standing character, as render_contract.build_character keys it, on the built operator:
  FAE_MAKEHUMAN_DIR=... blender -b --factory-startup --python-exit-code 1 --python tests/blender/acting_selftest.py
Run by tests/cycles-acting-blender.test.ts when the production Blender and the MakeHuman assets are installed.
FAE_CYCLES_PY_DIR names another adapter to run it on. Prints PASS/FAIL <name> per test; exit 1 on any failure.

The character stands on a constant plan (or turns on the spot), so everything that moves is the acting. Every value is
read from the keyed animation after the build, frame by frame, as a render reads it.

  belt_topology     the belt has one vertex count however the waist, the pelvis and the thighs bend it (CF7)
"""
import math
import os
import sys
import traceback

import bpy
from mathutils import Vector

sys.dont_write_bytecode = True  # no __pycache__ in the adapter directory
REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
sys.path.insert(0, os.environ.get('FAE_CYCLES_PY_DIR') or os.path.join(REPO, 'src/engines/cycles/blender'))
import builder  # noqa: E402
import legs  # noqa: E402
import pose  # noqa: E402
import render_contract as rc  # noqa: E402

IDENT, FPS = 'operator-ops11', 30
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


print(f"FAE_ACTING_SELFTEST {'OK' if all(results) else 'FAILED'} {sum(results)}/{len(results)}", flush=True)
sys.exit(0 if all(results) else 1)
