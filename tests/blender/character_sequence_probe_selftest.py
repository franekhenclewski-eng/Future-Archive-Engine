"""
The character sequence probe's choice of what to measure (tests/blender/character_sequence_probe.py), on a small
synthetic character in the Blender it runs in, without assets:
  blender -b --factory-startup --python-exit-code 1 --python tests/blender/character_sequence_probe_selftest.py
Run by tests/character-sequence-blender.test.ts when the production Blender is installed. Prints PASS/FAIL <name> per
test; exit 1 on any failure.

The synthetic character is built the way costume.py builds the cinematic identity's parts: a body mesh deformed by the
armature and hidden from the render (the MakeHuman body under the suit), a suit deformed by the armature with a
Subdivision Surface at viewport level 0 and render level 1, a hose (a bevelled curve) and a marking (text) rigidly
parented to a bone, and a mesh that belongs to no character.
"""
import os
import sys
import traceback

import bpy
import numpy as np

sys.dont_write_bytecode = True  # no __pycache__ in the adapter or test directory
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import character_sequence_probe as probe  # noqa: E402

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


def cube(name, size=0.2):
    me = bpy.data.meshes.new(name)
    s = size / 2
    vs = [(x, y, z) for x in (-s, s) for y in (-s, s) for z in (-s, s)]
    fs = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    me.from_pydata(vs, [], fs)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def character():
    """rig with one bone 'b'; returns (rig, objects by name)."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    arm = bpy.data.armatures.new('RigData')
    rig = bpy.data.objects.new('Rig', arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    b = arm.edit_bones.new('b')
    b.head, b.tail = (0, 0, 0), (0, 0, 1)
    bpy.ops.object.mode_set(mode='OBJECT')
    out = {}
    for name, hidden, levels in (('Body', True, None), ('Suit', False, (0, 1))):
        ob = cube(name)
        ob.parent = rig
        g = ob.vertex_groups.new(name='b')
        g.add(list(range(8)), 1.0, 'REPLACE')
        m = ob.modifiers.new('Armature', 'ARMATURE')
        m.object = rig
        if levels:
            s = ob.modifiers.new('smooth', 'SUBSURF')
            s.levels, s.render_levels = levels
        if hidden:
            ob.hide_render = ob.hide_viewport = True
        out[name] = ob
    cu = bpy.data.curves.new('Hose', 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = 0.01
    sp = cu.splines.new('POLY')
    sp.points.add(2)
    for q, p in zip(sp.points, ((0, 0, 0, 1), (0.1, 0, 0.2, 1), (0.2, 0, 0.3, 1))):
        q.co = p
    hose = bpy.data.objects.new('Hose', cu)
    bpy.context.scene.collection.objects.link(hose)
    txt = bpy.data.curves.new('Marking', 'FONT')
    txt.body = 'A1'
    txt.extrude = 0.001
    marking = bpy.data.objects.new('Marking', txt)
    bpy.context.scene.collection.objects.link(marking)
    for ob in (hose, marking):
        ob.parent = rig
        ob.parent_type = 'BONE'
        ob.parent_bone = 'b'
        out[ob.name] = ob
    out['Prop'] = cube('Prop')  # belongs to no character
    bpy.context.view_layer.update()
    return rig, out


@test
def draws_what_the_render_draws():
    rig, _ = character()
    names = [o.name for o in probe.drawn_objects(rig)]
    assert names == ['Hose', 'Marking', 'Suit'], names  # no render-hidden body, no prop; the curve and the text are drawn
    return names


@test
def evaluates_at_the_render_levels():
    rig, objs = character()
    drawn = probe.drawn_objects(rig)
    changed = probe.use_render_settings(drawn)
    assert changed == ['Suit/smooth: levels 0 -> 1'], changed
    _, world, _, _ = probe.evaluate(rig, drawn, probe.frame_set(0))
    counts = {o.name: len(w) for o, w in zip(drawn, world)}
    # a cube subdivided once (8 corners, 12 edge points, 6 face points); the viewport level 0 would leave 8
    assert counts['Suit'] == 26, counts
    assert counts['Hose'] > 0 and counts['Marking'] > 0, counts
    return counts


@test
def the_digest_follows_the_curve_and_the_text():
    rig, objs = character()
    drawn = probe.drawn_objects(rig)
    probe.use_render_settings(drawn)
    d0, w0, _, _ = probe.evaluate(rig, drawn, probe.frame_set(0))
    objs['Hose'].data.splines[0].points[2].co = (0.2, 0, 0.35, 1)
    bpy.context.view_layer.update()
    d1, w1, _, _ = probe.evaluate(rig, drawn, probe.frame_set(0))
    assert d1 != d0, 'moving a hose point leaves the digest unchanged'
    i = [o.name for o in drawn].index('Hose')
    step = float(np.max(np.linalg.norm(w1[i] - w0[i], axis=1)))
    assert step > 0.01, step
    return f'hose step {step * 1000:.1f} mm'


print(f'FAE_PROBE_SELFTEST {"OK" if all(results) else "FAILED"} {sum(results)}/{len(results)}', flush=True)
if not all(results):
    sys.exit(1)
