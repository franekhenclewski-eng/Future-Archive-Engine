"""
The character sequence probe's choice of what to measure (tests/blender/character_sequence_probe.py), on a small
synthetic character in the Blender it runs in, without assets:
  blender -b --factory-startup --python-exit-code 1 --python tests/blender/character_sequence_probe_selftest.py
Run by tests/character-sequence-blender.test.ts when the production Blender is installed. Prints PASS/FAIL <name> per
test; exit 1 on any failure.

The synthetic character is built the way costume.py builds the cinematic identity's parts: a body mesh deformed by the
armature and hidden from the render (the MakeHuman body under the suit), a suit deformed by the armature with a
Subdivision Surface at viewport level 0 and render level 1, a hose (a bevelled curve) and a marking (text) rigidly
parented to a bone, and a mesh that belongs to no character. For the steps, the bone turns between two frames, with a
guard far beyond its tail (a longer lever than any bone point), a suit whose shape key pulls one corner away from the
bone, a pouch under a hinge that turns on its own (secondary.hinge_parts), and a suit with weights on a wrong bone.
"""
import math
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


def turning(pull=0.0, swing=0.0):
    """The character with its bone turning 10 degrees about X from frame 0 to frame 1; `pull`: metres that the suit's
    shape key moves one corner by at frame 1; `swing`: degrees the pouch's hinge turns against the bone. The statistics
    of the in-order pass over both frames."""
    rig, objs = character()
    guard = cube('Guard')
    guard.parent, guard.parent_type, guard.parent_bone = rig, 'BONE', 'b'
    guard.location = (0, 2, 0)  # three metres from the bone's head
    hinge = bpy.data.objects.new('PouchHinge', None)
    bpy.context.scene.collection.objects.link(hinge)
    hinge.parent, hinge.parent_type, hinge.parent_bone = rig, 'BONE', 'b'
    pouch = cube('Pouch')
    pouch.parent = hinge
    pouch.location = (0, 0, -0.1)
    suit = objs['Suit']
    suit.shape_key_add(name='Basis')
    key = suit.shape_key_add(name='pull')
    key.data[7].co = key.data[7].co + key.data[7].co.normalized() * pull
    pb = rig.pose.bones['b']
    pb.rotation_mode = 'XYZ'
    for f, k in ((1, 0.0), (2, 1.0)):
        pb.rotation_euler = (math.radians(10) * k, 0, 0)
        pb.keyframe_insert('rotation_euler', frame=f)
        hinge.delta_rotation_euler = (math.radians(swing) * k, 0, 0)
        hinge.keyframe_insert('delta_rotation_euler', frame=f)
        key.value = k
        key.keyframe_insert('value', frame=f)
    bpy.context.scene.frame_set(1)
    probe.use_render_settings(probe.drawn_objects(rig))
    stats = {'c': probe.new_stats()}
    probe.pass_in_order([('c', rig)], [0, 1], stats)
    return {k: v[0] if v else None for k, v in stats['c'].items()}


@test
def a_long_lever_is_carried():
    s = turning()
    # the guard moves three times as far as the bone's tail, exactly as its bone turns it: no vertex strays
    assert s['vertexAt'][0] == 'Guard' and s['vertexStep'] > 2.5 * s['boneStep'], s
    assert abs(s['vertexCarried'] - s['vertexStep']) < 1e-5, s
    assert s['strayStep'] == 0 and s['strayAt'] is None, s
    assert s['boneAt'] == 'b tail' and s['swingDeg'] < 1e-3, s
    return f"guard {s['vertexStep'] * 1000:.1f} mm, bone {s['boneStep'] * 1000:.1f} mm"


@test
def a_stretched_vertex_strays():
    s = turning(pull=0.6)
    assert s['strayAt'][0] == 'Suit' and s['strayStep'] > 0.2 and s['strayCarried'] < 0.1, s
    # the guard still makes the largest step of all: a rule that looked at that vertex alone would miss the suit
    assert s['vertexAt'][0] == 'Guard' and s['vertexStep'] > s['strayStep'], s
    return f"suit {s['strayStep'] * 1000:.1f} mm, its bone gives {s['strayCarried'] * 1000:.1f} mm"


def weighted(turns, weight, at=0.5):
    """Three bones in a chain, a, b and c, of which `turns` turns 10 degrees; a small suit `at` metres up the chain has
    `weight` of its skin weight on that bone and the rest on the first. The statistics of the step between the two frames."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    arm = bpy.data.armatures.new('RigData')
    rig = bpy.data.objects.new('Rig', arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    last = None
    for i, name in enumerate('abc'):
        b = arm.edit_bones.new(name)
        b.head, b.tail, b.parent = (0, 0, i), (0, 0, i + 1), last
        last = b
    bpy.ops.object.mode_set(mode='OBJECT')
    suit = cube('Suit')
    suit.location = (0, 0, at)
    suit.parent = rig
    for name, w in (('a', 1 - weight), (turns, weight)):
        if w > 0:
            suit.vertex_groups.new(name=name).add(list(range(8)), w, 'REPLACE')
    suit.modifiers.new('Armature', 'ARMATURE').object = rig
    boot = cube('Boot')  # rightly on the first bone, so that it is one of those that carry clothes
    boot.parent = rig
    boot.location = (0, 0, 0.2)
    boot.vertex_groups.new(name='a').add(list(range(8)), 1.0, 'REPLACE')
    boot.modifiers.new('Armature', 'ARMATURE').object = rig
    pb = rig.pose.bones[turns]
    pb.rotation_mode = 'XYZ'
    for f, deg in ((1, 0), (2, 10)):
        pb.rotation_euler = (math.radians(deg), 0, 0)
        pb.keyframe_insert('rotation_euler', frame=f)
    bpy.context.scene.frame_set(1)
    stats = {'c': probe.new_stats()}
    probe.pass_in_order([('c', rig)], [0, 1], stats)
    return {k: v[0] if v else None for k, v in stats['c'].items()}


@test
def a_weight_on_a_wrong_bone_strays():
    out = []
    for weight in (0.4, 0.6, 1.0):
        s = weighted('c', weight)
        # the suit follows a bone it does not lie at, by less than that bone turns it: the bone it lies at stands still
        assert s['strayAt'] is not None and s['strayAt'][0] == 'Suit', (weight, s)
        assert s['strayStep'] > 0.09 and s['strayCarried'] < 1e-6, (weight, s)
        out.append(f"{weight:.0%}: {s['strayStep'] * 1000:.1f} mm")
    return ', '.join(out)


@test
def skin_at_a_joint_is_carried():
    out = []
    for weight in (0.3, 0.7):
        # above the joint of the first two bones, weighted to both: it moves further than the one that stands still gives it
        s = weighted('b', weight, at=1.3)
        assert s['vertexStep'] > 0.02 and s['strayStep'] == 0, (weight, s)
        out.append(f"{weight:.0%}: {s['vertexStep'] * 1000:.1f} mm, carried {s['vertexCarried'] * 1000:.1f} mm")
    return ', '.join(out)


@test
def a_swinging_part_is_measured_by_its_hinge():
    s = turning(swing=4)
    assert abs(s['swingDeg'] - 4) < 0.01 and s['strayStep'] == 0, s
    limit = probe.swing_limit_deg(30)
    assert 4.1 < limit < 4.3, limit  # 5 degrees at 4 Hz: 125.7 degrees per second
    return f"{s['swingDeg']:.2f} deg of at most {limit:.2f}"


print(f'FAE_PROBE_SELFTEST {"OK" if all(results) else "FAILED"} {sum(results)}/{len(results)}', flush=True)
if not all(results):
    sys.exit(1)
