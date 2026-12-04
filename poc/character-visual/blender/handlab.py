"""
Hand and glove look-dev: one dressed character, five test poses (relaxed, key press, pointing, grip on a handle,
flat palm on a panel), each rendered as a close-up under the same studio light.

  blender -b --factory-startup --python handlab.py -- [--ident researcher-hb04] [--samples 24] [--res 640] [--out tag]

Writes output/poc-character/handlab<tag>/<pose>.png and a contact strip handlab<tag>/strip.png. Prints the
fingertip-to-target contact error of the poses that touch something.
"""
import argparse
import math
import os
import sys
import time

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', '..', '..', 'src', 'engines', 'cycles', 'blender'))  # character library
import materials as M  # noqa: E402
import pose  # noqa: E402
import scenes as S  # noqa: E402


def studio():
    w = bpy.data.worlds.new('Studio')
    w.use_nodes = True
    w.node_tree.nodes['Background'].inputs[0].default_value = (0.03, 0.032, 0.035, 1)
    bpy.context.scene.world = w
    for name, loc, energy, size in (('Key', (1.2, -1.6, 2.4), 260, 1.2), ('Rim', (-1.4, 1.2, 2.0), 160, 0.8), ('Fill', (-1.5, -1.5, 1.0), 40, 2.0)):
        L = bpy.data.objects.new(name, bpy.data.lights.new(name, 'AREA'))
        L.data.energy = energy
        L.data.size = size
        L.location = loc
        q = (Vector((0, 0, 1.1)) - Vector(loc)).to_track_quat('-Z', 'Y')
        L.rotation_euler = q.to_euler()
        bpy.context.collection.objects.link(L)


def prop_box(name, size, loc, mat, rot_z=0.0):
    import costume
    o = costume.rounded_box(name, size, loc, mat, bevel=0.004)
    o.rotation_euler = (0, 0, rot_z)
    return o


def handle(name, loc, radius, length, mat):
    import costume
    o = costume._cyl(name, radius, length, loc, (1, 0, 0), mat, segments=40, bevel=0.001)
    return o


def wrist_world(rig, s):
    bpy.context.view_layer.update()
    return rig.matrix_world @ rig.pose.bones[f'lowerarm02.{s}'].tail


def clear_constraints(rig):
    for p in rig.pose.bones:
        for c in list(p.constraints):
            p.constraints.remove(c)
    for o in list(bpy.data.objects):
        if o.type == 'EMPTY' and o.name.startswith(('Lab', 'Panel', 'Point')):
            bpy.data.objects.remove(o)


def apply_pose(rig, name, props):
    """Pose `rig` for test `name`; returns (camera target, camera offset, contact error or None)."""
    clear_constraints(rig)
    S.stand(rig, 'R', t=0.0, breathe=0.0)
    for o in props.values():
        o.hide_render = True
    sh = S.shoulder_world(rig, 'L')
    L = S.arm_length(rig, 'L')
    err = None
    if name == 'relaxed':
        tgt = wrist_world(rig, 'L')
        return tgt + Vector((0, 0, -0.06)), Vector((0.42, -0.4, 0.1)), None
    if name == 'keypress':
        key = props['keyboard'].location + Vector((0.0, 0.0, props['keyboard'].dimensions.z / 2))
        props['keyboard'].hide_render = False
        t = S.arm_ik(rig, 'L', key + Vector((-0.02, 0.1, 0.1)), (0.05, 0.35, -0.5), 'Lab', pole_angle=S.POLE_TOWARDS)
        S.press_hand(rig, 'L')
        err = S.contact(rig, 'L', t, key, iters=24)
        return key + Vector((0, 0.03, 0.04)), Vector((0.42, -0.3, 0.22)), err
    if name == 'point':
        aim = sh + Vector((0.35, -0.75, 0.25)).normalized() * L * 0.93
        S.arm_ik(rig, 'L', aim, (0.35, 0.15, -0.45), 'Point')
        S.point_hand(rig, 'L')
        return S.fingertip(rig, 'L') + Vector((0, 0.05, -0.02)), Vector((-0.15, -0.55, 0.08)), None
    if name == 'grip':
        # a held prop follows the hand: the arm reaches forward, the fingers close, and the handle is placed in the
        # closed fingers along the knuckle line (the way the tablet and other carried props are attached)
        h = props['handle']
        h.hide_render = False
        S.arm_ik(rig, 'L', sh + Vector((0.12, -0.38, -0.3)), (0.2, 0.35, -0.45), 'Lab', pole_angle=S.POLE_TOWARDS)
        pose.grip_hand(rig, 'L', 1.6)
        bpy.context.view_layer.update()
        pb = rig.pose.bones
        mw = rig.matrix_world
        k2, k5 = mw @ pb['finger2-1.L'].head, mw @ pb['finger5-1.L'].head
        # the inside of the closed fist: between the knuckles and the fingertips of the middle and ring fingers
        h.location = sum((mw @ pb[f'finger{i}-1.L'].head + mw @ pb[f'finger{i}-3.L'].tail for i in (3, 4)), Vector()) / 4
        h.rotation_euler = Vector((0, 0, 1)).rotation_difference((k2 - k5).normalized()).to_euler()
        return h.location, Vector((-0.05, -0.5, 0.1)), None
    if name == 'panel':
        p = props['panel']
        p.hide_render = False
        face = p.location + Vector((0, p.dimensions.y / 2, 0))
        t = S.arm_ik(rig, 'L', face + Vector((0, 0.08, -0.02)), (0.3, 0.25, -0.4), 'Panel', pole_angle=S.POLE_TOWARDS)
        pose.relax_hand(rig, 'L', curl=0.15, thumb=0.25)
        err = S.contact(rig, 'L', t, face + Vector((0, 0.004, 0.0)), iters=24, finger='finger3-3')
        return face + Vector((0, 0, -0.04)), Vector((0.45, 0.25, 0.12)), err
    raise ValueError(name)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument('--ident', default='researcher-hb04')
    ap.add_argument('--samples', type=int, default=24)
    ap.add_argument('--res', type=int, default=640)
    ap.add_argument('--out', default='')
    ap.add_argument('--poses', default='relaxed,keypress,point,grip,panel')
    a = ap.parse_args(argv)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    t0 = time.time()
    rig, suit = S.character('Lab', a.ident)
    S.place(rig, suit, 0, 0, 0)
    studio()
    bpy.context.view_layer.update()
    sh = S.shoulder_world(rig, 'L')
    grey = M.painted('lab-prop', (0.3, 0.31, 0.32), rough=0.5, space='Object')
    props = {
        # props sit within reach: the shoulder-to-wrist chain is ~0.45 m, so wrist targets stay under ~0.4 m
        # (the first layout put both 0.49 m away and the contact solver stalled at 28 / 52 mm)
        'keyboard': prop_box('Keyboard', (0.36, 0.14, 0.025), (sh.x + 0.10, sh.y - 0.30, sh.z - 0.38), grey),
        'handle': handle('Handle', (sh.x + 0.12, sh.y - 0.42, sh.z - 0.28), 0.017, 0.2, M.metal('lab-metal', (0.6, 0.6, 0.62), rough=0.3)),
        'panel': prop_box('Panel', (0.4, 0.03, 0.4), (sh.x + 0.14, sh.y - 0.46, sh.z - 0.05), grey),
    }
    cam = S.camera((0, 0, 0), (0, 0, 1), 50, fstop=8.0, focus=1.0)
    S.render_settings(a.samples, a.res, a.res, False)
    sc = bpy.context.scene
    sc.view_settings.exposure = 0.3
    out = os.path.join(S.OUT, '..', 'handlab' + a.out)
    os.makedirs(out, exist_ok=True)
    print(f'BUILD {time.time() - t0:.1f}s', flush=True)
    files = []
    for name in a.poses.split(','):
        target, off, err = apply_pose(rig, name, props)
        S.aim_cam(cam, target + off, target)
        cam.data.dof.focus_distance = off.length
        if err is not None:
            print(f'CONTACT {name} {err * 1000:.1f} mm', flush=True)
        t1 = time.time()
        sc.render.filepath = os.path.join(out, f'{name}.png')
        bpy.ops.render.render(write_still=True)
        files.append(sc.render.filepath)
        print(f'RENDER {name} {time.time() - t1:.1f}s', flush=True)
    print('FILES ' + ' '.join(files))


if __name__ == '__main__':
    main()
