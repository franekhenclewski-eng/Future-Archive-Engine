"""
anim_compat (src/engines/cycles/blender/anim_compat.py) on the Blender it runs in, without assets:
  blender -b --factory-startup --python-exit-code 1 --python tests/blender/anim_compat.py
Run by tests/cycles-blender5.test.ts when the production Blender is installed; any Blender from 4.4 (slotted actions)
can run it. Prints PASS/FAIL <name> per test; exit 1 on any failure.
"""
import os
import sys
import traceback

import bpy

sys.dont_write_bytecode = True  # no __pycache__ in the adapter directory
REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
sys.path.insert(0, os.path.join(REPO, 'src/engines/cycles/blender'))
import anim_compat  # noqa: E402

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


def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def obj(name):
    o = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(o)
    return o


@test
def keyed_object_curves_are_live():
    """What render_contract.py does with a character: key an object, then set LINEAR on every F-curve it has."""
    fresh()
    o = obj('Walker')
    o.location = (0, 0, 0)
    o.keyframe_insert('location', frame=1)
    o.location = (10, 0, 0)
    o.keyframe_insert('location', frame=11)
    fcs = anim_compat.animation_fcurves(o)
    assert sorted((f.data_path, f.array_index) for f in fcs) == [('location', 0), ('location', 1), ('location', 2)], fcs
    sc = bpy.context.scene
    sc.frame_set(3)
    eased = o.location.x
    for fc in fcs:
        for kp in fc.keyframe_points:
            kp.interpolation = 'LINEAR'
    sc.frame_set(1)
    sc.frame_set(3)
    assert abs(o.location.x - 2.0) < 1e-5, f'x at frame 3 is {o.location.x:.4f} after LINEAR (eased {eased:.4f})'
    layered = getattr(o.animation_data.action, 'is_action_layered', False)
    return (f'Blender {bpy.app.version_string} ({"slotted" if layered else "legacy"} action): {len(fcs)} curves; '
            f'frame 3 x {eased:.3f} (Bezier) -> {o.location.x:.3f} (linear)')


@test
def scene_exposure_curve():
    """What parity._neutral does: find the keyed exposure of the scene and mute it."""
    fresh()
    sc = bpy.context.scene
    sc.view_settings.exposure = 0.3
    sc.view_settings.keyframe_insert('exposure', frame=1)
    fcs = [fc for fc in anim_compat.animation_fcurves(sc) if fc.data_path == 'view_settings.exposure']
    assert len(fcs) == 1, fcs
    fcs[0].mute = True
    sc.view_settings.exposure = 1.0
    sc.frame_set(1)
    assert abs(sc.view_settings.exposure - 1.0) < 1e-6, 'muted curve still drives the exposure'
    fcs[0].mute = False
    sc.frame_set(1)
    assert abs(sc.view_settings.exposure - 0.3) < 1e-6, 'unmuted curve does not drive the exposure'
    return 'muted and restored'


@test
def only_the_assigned_slot():
    """One action, two slots: each object gets the curves of its own slot; no slot given means every slot."""
    fresh()
    a, b = obj('A'), obj('B')
    a.keyframe_insert('location', frame=1)
    act = a.animation_data.action
    b.animation_data_create()
    b.animation_data.action = act
    if hasattr(b.animation_data, 'action_slot'):  # Blender 4.4+: a slot of its own for B
        slot = act.slots.new(id_type='OBJECT', name='B')
        b.animation_data.action_slot = slot
        b.keyframe_insert('scale', frame=1)
        got_a = sorted({f.data_path for f in anim_compat.animation_fcurves(a)})
        got_b = sorted({f.data_path for f in anim_compat.animation_fcurves(b)})
        every = sorted({f.data_path for f in anim_compat.action_fcurves(act)})
        assert got_a == ['location'] and got_b == ['scale'] and every == ['location', 'scale'], (got_a, got_b, every)
        return f'A {got_a}, B {got_b}, action {every}'
    return 'no slots in this Blender (legacy actions): nothing to separate'


@test
def empty_and_missing():
    fresh()
    o = obj('Still')
    assert anim_compat.animation_fcurves(o) == []
    o.animation_data_create()
    assert anim_compat.animation_fcurves(o) == []
    assert anim_compat.action_fcurves(None) == []
    assert anim_compat.action_fcurves(bpy.data.actions.new('Empty')) == []
    return 'no animation data, no action, an empty action: []'


class _Without:
    """A real action with some attributes hidden: what a Blender that dropped them would hand the helper."""

    def __init__(self, action, *hidden):
        self._action, self._hidden = action, hidden

    def __getattr__(self, name):
        if name in self._hidden:
            raise AttributeError(name)
        return getattr(self._action, name)


@test
def without_the_layered_flag():
    """A Blender without Action.is_action_layered must still find the curves of a keyed slotted action (not a silent
    [], which would leave a walk eased and the parity `neutral` pass under the keyed exposure)."""
    fresh()
    o = obj('Walker')
    o.keyframe_insert('location', frame=1)
    act = o.animation_data.action
    if not hasattr(act, 'layers'):
        return 'no slotted actions in this Blender: nothing to hide'
    got = anim_compat.action_fcurves(_Without(act, 'is_action_layered', 'fcurves'), o.animation_data.action_slot)
    assert sorted((f.data_path, f.array_index) for f in got) == [('location', 0), ('location', 1), ('location', 2)], got
    return f'{len(got)} curves with the layered flag and the legacy curve list hidden'


ok = all(results) and len(results) == 5
print(f'FAE_ANIM_COMPAT {"OK" if ok else "FAILED"} {sum(results)}/{len(results)}', flush=True)
sys.exit(0 if ok else 1)
