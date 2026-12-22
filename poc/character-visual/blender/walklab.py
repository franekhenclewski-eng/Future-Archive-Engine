"""
Locomotion review: the footstep-planned walk (idle -> start -> cruise -> turn -> stop -> idle) on a gridded floor,
seen from four tracking cameras at once (front, side, rear, three-quarter), rendered with Workbench so a whole
take renders in minutes. The grid makes foot sliding visible by eye; the metrics are printed as WALK lines.

  EGL_PLATFORM=surfaceless blender -b --factory-startup --python walklab.py -- [--res 360] [--every 1] [--out tag]

Writes output/poc-character/walklab<tag>/<view>_####.png; ffmpeg assembles walk_quad.mp4 (see 06-iteration-2.md).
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
import locomotion_v1 as LO  # noqa: E402
import materials as M  # noqa: E402
import pose  # noqa: E402
import scenes as S  # noqa: E402

PATH = [(0.0, 0.0), (0.0, -2.5), (0.0, -5.0), (0.6, -7.0), (2.0, -8.6), (3.6, -9.6)]


def floor_grid():
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, -5, 0))
    fl = bpy.context.object
    fl.data.materials.append(M.plain('floor-light', (0.55, 0.56, 0.57), rough=0.8))
    mat = M.plain('grid-dark', (0.08, 0.08, 0.09), rough=0.8)
    for i in range(-20, 21):
        for horiz in (0, 1):
            bpy.ops.mesh.primitive_cube_add(size=1, location=(i * 0.5, -5, 0.0005) if not horiz else (0, -5 + i * 0.5, 0.0005))
            ln = bpy.context.object
            ln.scale = (0.008, 20, 0.001) if not horiz else (20, 0.008, 0.001)
            ln.data.materials.append(mat)


def tracker(rig, n_frames):
    """An empty that follows the rig's ground position (not its rotation) so cameras keep a fixed world view."""
    e = pose.empty('Track', (0, 0, 0))
    for fr in range(1, n_frames + 1):
        bpy.context.scene.frame_set(fr)
        e.location = (rig.location.x, rig.location.y, 0)
        e.keyframe_insert('location', frame=fr)
    return e


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument('--res', type=int, default=360)
    ap.add_argument('--every', type=int, default=1)
    ap.add_argument('--out', default='')
    ap.add_argument('--ident', default='researcher-hb04')
    ap.add_argument('--views', default='front,side,rear,threeq')
    ap.add_argument('--dry', action='store_true')
    ap.add_argument('--frames', default='', help='comma list of frames to render instead of the whole take')
    a = ap.parse_args(argv)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    t0 = time.time()
    floor_grid()
    rig, suit = S.character('Walker', a.ident)
    S.ground_all(rig)
    path = LO.Path(PATH)
    gait = LO.Gait(prop_arm='L')
    tablet = S.tablet_prop(rig, 'L')
    P, m = LO.animate(rig, path, gait, S.FPS)
    print(f"WALK steps {m['steps']} frames {m['frames']} drift {m['drift_mm']:.1f} mm reach(contact) {m['reach_contact_mm']:.1f} mm "
          f"reach(swing) {m['reach_swing_mm']:.1f} mm float {m['float_mm']:.1f} mm", flush=True)
    print('REACHBAD', m.get('reach_bad', [])[:40], flush=True)
    print('STEPS', [(round(t, 2), f, round(sl, 2)) for t, f, sl in P['steps']], flush=True)
    sc = bpy.context.scene
    n = m['frames']
    tr = tracker(rig, n)
    views = {'front': (0.0, -4.2, 1.2), 'side': (4.2, 0.0, 1.1), 'rear': (0.0, 4.2, 1.3), 'threeq': (-3.0, -3.0, 1.4)}
    sc.render.engine = 'BLENDER_WORKBENCH'
    sh = sc.display.shading
    sh.light = 'STUDIO'
    sh.color_type = 'MATERIAL'
    sh.show_shadows = True
    sh.show_cavity = False
    sc.display.render_aa = 'FXAA'
    sc.render.resolution_x = a.res
    sc.render.resolution_y = int(a.res * 16 / 9)
    sc.view_settings.view_transform = 'Standard'
    out = os.path.join(S.OUT, '..', 'walklab' + a.out)
    os.makedirs(out, exist_ok=True)
    print(f'BUILD {time.time() - t0:.1f}s', flush=True)
    if a.dry:
        return
    cams = {}
    for name in a.views.split(','):
        off = Vector(views[name])
        cam = bpy.data.objects.new('Cam' + name, bpy.data.cameras.new('Cam' + name))
        sc.collection.objects.link(cam)
        cam.parent = tr
        cam.location = off
        q = (Vector((0, 0, 0.95)) - off).to_track_quat('-Z', 'Y')
        cam.rotation_euler = q.to_euler()
        cam.data.sensor_fit = 'VERTICAL'
        cam.data.sensor_height = 36
        cam.data.lens = 30
        cams[name] = cam
    t1 = time.time()
    count = 0
    frames = [int(x) for x in a.frames.split(',')] if a.frames else range(1, n + 1, a.every)
    for fr in frames:
        sc.frame_set(fr)
        for name, cam in cams.items():
            sc.camera = cam
            sc.render.filepath = os.path.join(out, f'{name}_{fr:04d}.png')
            bpy.ops.render.render(write_still=True)
            count += 1
    print(f'RENDER {time.time() - t1:.1f}s for {count} images = {(time.time() - t1) / max(1, count):.2f}s/image', flush=True)


if __name__ == '__main__':
    main()
