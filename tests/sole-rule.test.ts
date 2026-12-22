/**
 * The sole vertices the foot-contact metrics follow are chosen by one rule in two languages: `chooseVertices`
 * (src/engines/render/runtime/feet.ts, Three.js) and `sole_vertices` (src/engines/cycles/blender/contact_probe.py,
 * Blender). On synthetic feet (tilted, pitched, sparse, with blended weights) both must name the same vertices.
 * Needs python3 with numpy; skipped without them.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../src/core/paths.js';
import { chooseVertices } from '../src/engines/render/runtime/feet.js';

const numpy = spawnSync('python3', ['-c', 'import numpy']).status === 0;

describe.runIf(numpy)('the sole vertices of both renderers', () => {
  it('are the same ones for the same foot', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const feet = Array.from({ length: 60 }, () => {
      const heelPivot: [number, number] = [-0.05 - 0.02 * rnd(), 0.01 * rnd()];
      const mtp: [number, number] = [0.12 + 0.03 * rnd(), 0.05];
      const [tilt, pitch] = [(rnd() - 0.5) * 0.06, (rnd() - 0.5) * 0.05];
      const P: Array<[number, number, number]> = [];
      const WF: number[] = [];
      const WT: number[] = [];
      for (let i = 0, n = 60 + Math.floor(rnd() * 700); i < n; i++) {
        const z = -0.075 + rnd() * 0.29;
        const x = (rnd() - 0.5) * 0.1;
        P.push([x, (rnd() < 0.5 ? rnd() * 0.002 : rnd() * 0.09) + tilt * x + pitch * z, z]);
        const total = rnd() < 0.8 ? 1 : 0.4 + 0.6 * rnd();
        const toe = z > mtp[0] + 0.01 ? 1 : z < mtp[0] - 0.01 ? 0 : rnd();
        WT.push(total * toe);
        WF.push(total * (1 - toe));
      }
      return { side: rnd() < 0.5 ? ('L' as const) : ('R' as const), heelPivot, mtp, P, WF, WT };
    });
    const three = feet.map((f) => {
      const rest = f.P.map((p, i) => ({
        mesh: null as never,
        i,
        p,
        segment: f.WT[i] > f.WF[i] ? ('toe' as const) : ('foot' as const),
        rigid: Math.max(f.WF[i], f.WT[i]) >= 0.98,
        w: f.WF[i] + f.WT[i],
      })).filter((v) => v.w >= 0.5);
      const { sole } = chooseVertices(rest, f, f.side);
      // a group that is not there as a whole gives no sample in either renderer
      const whole = (l: Array<{ i: number }>, n: number) => (l.length === n ? l.map((v) => v.i) : []);
      return { heel: whole(sole.heel, 2), foot: whole(sole.foot, 4), toe: whole(sole.toe, 4) };
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-sole-'));
    try {
      fs.writeFileSync(path.join(dir, 'bpy.py'), '');
      fs.writeFileSync(path.join(dir, 'mathutils.py'), 'from unittest.mock import MagicMock\nMatrix = Quaternion = Vector = MagicMock()\n');
      fs.writeFileSync(path.join(dir, 'feet.json'), JSON.stringify(feet));
      const code = `
import json, os, sys
sys.path[:0] = sys.argv[1:3]
import numpy as np
import contact_probe
feet = json.load(open(os.path.join(sys.argv[1], 'feet.json')))
print(json.dumps([contact_probe.sole_vertices(np.array(f['P']), np.array(f['WF']), np.array(f['WT']), f['side'], f['heelPivot'], f['mtp']) for f in feet]))`;
      const r = spawnSync('python3', ['-B', '-c', code, dir, path.join(paths.root, 'src', 'engines', 'cycles', 'blender')], { encoding: 'utf8', maxBuffer: 1 << 26 });
      expect(r.status, r.stderr).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual(three);
      expect(three.filter((f) => f.heel.length && f.foot.length && f.toe.length).length).toBeGreaterThan(50);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
