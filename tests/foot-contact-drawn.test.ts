/**
 * The foot-contact metrics against the picture: the procedural drawer's own boots pass, and the same body with a boot
 * that floats, slides, tilts or is missing fails, although its skeleton stays exactly on the plan. Every run samples
 * the drawn rig with the code the browser runs (render/runtime/feet.ts).
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { footSamplesOf } from '../src/engines/render/runtime/feet.js';
import type { ContactReport } from '../src/engines/character/contact-metrics.js';
import { contactSchedule } from '../src/engines/character/gait/index.js';
import { buildShot, type HarnessCharacter } from './helpers/character-harness.js';
import { moveBoot, runRuntime, type DrawnDefect } from './helpers/runtime-foot-samples.js';

const walker = (): HarnessCharacter[] => [
  { character: 'operator-hale', placement: { cast: 'c', at: [0, 0, -0.6], actions: [{ clip: 'walk', start: 0.3, speed: 1, path: [[0, 0, 0.9]] }] } as HarnessCharacter['placement'] },
];
const run = (defect?: DrawnDefect): ContactReport => runRuntime(walker(), { until: 3, defect }).report;
const both =
  (m: THREE.Matrix4): DrawnDefect =>
  (rig) =>
    (['L', 'R'] as const).forEach((s) => moveBoot(rig, s, m));

describe('the drawn boots of the procedural rig', () => {
  it('pass on a walk with a start and a stop, with every quantity measured', () => {
    const r = run();
    expect(r.unmeasured).toEqual([]);
    expect(r.drift.max).toBeLessThan(0.01);
    expect(r.lift.max).toBeLessThan(0.01);
    expect(r.penetration.max).toBeLessThan(2);
    expect(r.pass).toBe(true);
  });

  it('raised 30 mm over the skeleton: a 30 mm lift', () => {
    const r = run(both(new THREE.Matrix4().makeTranslation(0, 0.03, 0)));
    expect(r.lift.max).toBeCloseTo(30, 0);
    expect(r.lift.worst?.point).toMatch(/drawn/);
    expect(r.ikError.max).toBeLessThan(0.01);
    expect(r.pass).toBe(false);
  });

  it('sliding 100 mm/s under a standing skeleton: drift and unexplained lock loss', () => {
    const r = run((rig, t) => moveBoot(rig, 'L', new THREE.Matrix4().makeTranslation(0.1 * t, 0, 0)));
    expect(r.drift.max).toBeGreaterThan(50);
    expect(r.drift.worst?.side).toBe('L');
    expect(r.lockLoss.unexplained.some((l) => l.kind === 'slide' && l.side === 'L')).toBe(true);
    expect(r.ikError.max).toBeLessThan(0.01);
    expect(r.pass).toBe(false);
  });

  it('tilted 4 degrees about its inner edge: the outer edge is lifted, nothing sinks', () => {
    const r = run((rig) => {
      const at = rig.joints.ankleL.getWorldPosition(new THREE.Vector3());
      // the inner edge of the left sole is on the −x side of a character that looks along +z
      const inner = new THREE.Vector3(at.x - 0.06, 0, at.z);
      moveBoot(
        rig,
        'L',
        new THREE.Matrix4()
          .makeTranslation(inner)
          .multiply(new THREE.Matrix4().makeRotationZ((4 * Math.PI) / 180))
          .multiply(new THREE.Matrix4().makeTranslation(inner.negate())),
      );
    });
    expect(r.tilt.max).toBeGreaterThan(3);
    expect(r.lift.max).toBeGreaterThan(3);
    expect(r.pass).toBe(false);
  });

  it('a boot or a toe box that jumps off its bone in the middle of a swing: a discontinuity, the skeleton stays smooth', () => {
    const swing = contactSchedule(runRuntime(walker(), { until: 3 }).plans.c).windows.find((w) => w.side === 'R' && w.kind === 'swing')!;
    const m = (swing.t0 + swing.t1) / 2;
    const jump = (v: [number, number, number], from: 'ankle' | 'toe'): DrawnDefect => {
      const home = new WeakMap<THREE.Object3D, THREE.Vector3>();
      return (rig, t) =>
        rig.joints[`${from}R`].traverse((o) => {
          if (!(o as THREE.Mesh).isMesh) return;
          if (!home.has(o)) home.set(o, o.position.clone());
          o.position.copy(home.get(o)!).add(t >= m && t < swing.t1 ? new THREE.Vector3(...v) : new THREE.Vector3());
          o.updateMatrixWorld(true);
        });
    };
    const found = (r: ContactReport) => [...new Set(r.discontinuities.map((d) => d.channel))].sort();
    for (const v of [
      [0.006, 0, 0],
      [0, 0.006, 0],
      [0, 0, 0.006],
    ] as Array<[number, number, number]>) {
      const r = run(jump(v, 'ankle'));
      expect(found(r), `boot ${v}`).toEqual(['boot.R', 'toe-box.R']);
      expect(r.discontinuities[0].t0, `boot ${v}`).toBeLessThanOrEqual(m);
      expect(r.pass, `boot ${v}`).toBe(false);
      expect(found(run(jump(v, 'toe'))), `toe box ${v}`).toEqual(['toe-box.R']);
    }
  });

  it('removed, one foot missing, hidden, only the toe box missing: not measured, never a pass', () => {
    const drop =
      (sides: Array<'L' | 'R'>, joint: 'ankle' | 'toe', how: 'remove' | 'hide'): DrawnDefect =>
      (rig) => {
        for (const s of sides) {
          const meshes: THREE.Object3D[] = [];
          rig.joints[`${joint}${s}`].traverse((o) => void ((o as THREE.Mesh).isMesh && meshes.push(o)));
          for (const m of meshes) how === 'remove' ? m.removeFromParent() : (m.visible = false);
        }
      };
    const missing = (r: ContactReport) => r.unmeasured.filter((u) => u.includes('no drawn vertices')).map((u) => u.replace(/ in frames.*/, ''));
    const none = (side: string) => ['heel', 'ball', 'toe'].map((p) => `c.${side}: no drawn vertices of the ${p}`);
    const removed = run(drop(['L', 'R'], 'ankle', 'remove'));
    expect(missing(removed)).toEqual([...none('L'), ...none('R')]);
    expect(removed.pass).toBe(false);
    const one = run(drop(['R'], 'ankle', 'remove'));
    expect(missing(one)).toEqual(none('R'));
    expect(one.pass).toBe(false);
    const hidden = run(drop(['R'], 'ankle', 'hide'));
    expect(missing(hidden)).toEqual(none('R'));
    expect(hidden.pass).toBe(false);
    const toe = run(drop(['L'], 'toe', 'remove'));
    expect(missing(toe).join()).toContain('c.L: no drawn vertices of the toe');
    expect(toe.pass).toBe(false);
  });

  it('samples the same vertices in every frame, medial and lateral on their own sides', () => {
    const shot = buildShot(walker(), { until: 3 } as never);
    const at = (t: number) => (shot.step(t), footSamplesOf(shot.rigs, 0, t)[0]);
    const s = at(0);
    for (const side of ['L', 'R'] as const) {
      const f = s.feet[side];
      expect([f.sole!.heel.length, f.sole!.foot.length, f.sole!.toe.length]).toEqual([2, 4, 4]);
      // the character looks along +z: its left is +x, so the medial edge of the left foot has the smaller x
      const lateral = side === 'L' ? 1 : -1;
      expect((f.edges!.lateral[0] - f.edges!.medial[0]) * lateral).toBeGreaterThan(0.05);
      for (const p of [...f.sole!.heel, ...f.sole!.foot, ...f.sole!.toe]) expect(Math.abs(p[1])).toBeLessThan(1e-4);
    }
    const again = buildShot(walker(), { until: 3 } as never);
    again.step(1.4);
    const [a, b] = [at(1.4), footSamplesOf(again.rigs, 0, 1.4)[0]];
    // chosen in another frame of another rig: the same vertices
    expect(b.feet.L.sole!.toe.map((p, i) => Math.hypot(p[0] - a.feet.L.sole!.toe[i][0], p[1] - a.feet.L.sole!.toe[i][1], p[2] - a.feet.L.sole!.toe[i][2]) < 1e-9)).toEqual([true, true, true, true]);
  });
});
