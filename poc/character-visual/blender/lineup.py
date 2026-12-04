"""
Character line-up: the three identities side by side in a neutral studio (front three-quarter and back views),
used to judge costume, helmet variants and continuity, and as the visual-regression reference for the characters.

  blender -b --factory-startup --python lineup.py -- [--samples 24] [--res 0.5] [--view front|back] [--out tag]
  FAE_CHAR_ITER=1 ... reproduces the first PoC iteration for comparison.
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
import costume  # noqa: E402
import handlab  # noqa: E402
import materials as M  # noqa: E402
import scenes as S  # noqa: E402

IDENTS = ('security-sec02', 'researcher-hb04', 'operator-ops11')


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument('--samples', type=int, default=24)
    ap.add_argument('--res', type=float, default=0.5)
    ap.add_argument('--view', default='front')
    ap.add_argument('--out', default='')
    ap.add_argument('--t', type=float, default=0.0)
    a = ap.parse_args(argv)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    t0 = time.time()
    bpy.ops.mesh.primitive_plane_add(size=30)
    bpy.context.object.data.materials.append(M.plain('studio-floor', (0.09, 0.095, 0.1), rough=0.6))
    handlab.studio()
    rigs = []
    for k, ident in enumerate(IDENTS):
        rig, suit = S.character(f'C{k}', ident)
        S.place(rig, suit, (k - 1) * 0.85, 0.0, -12 + 12 * k)
        if costume.ITER >= 2:
            S.idle2(rig, a.t + 1.7 * k, look_yaw=0)
        else:
            S.stand(rig, 'R', t=a.t + 1.7 * k)
        S.ground_all(rig)
        rigs.append(rig)
    if a.view == 'back':
        S.camera((1.2, 5.2, 1.3), (0.0, 0.0, 0.95), 75, fstop=11, focus=5.2)
    else:
        S.camera((1.4, -5.0, 1.25), (0.0, 0.0, 0.95), 75, fstop=11, focus=5.2)
    sc = bpy.context.scene
    S.render_settings(a.samples, int(1920 * a.res), int(1080 * a.res), False)
    sc.view_settings.exposure = -1.0
    out = os.path.join(S.OUT, '..', 'lineup' + a.out)
    os.makedirs(out, exist_ok=True)
    sc.render.filepath = os.path.join(out, f'{a.view}_iter{costume.ITER}.png')
    print(f'BUILD {time.time() - t0:.1f}s', flush=True)
    t1 = time.time()
    bpy.ops.render.render(write_still=True)
    print(f'RENDER {time.time() - t1:.1f}s {sc.render.filepath}', flush=True)


if __name__ == '__main__':
    main()
