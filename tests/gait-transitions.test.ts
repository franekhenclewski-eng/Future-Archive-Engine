/**
 * The transitions of the locomotion plan (owner's brief, section 4 E): starting, stopping, changing speed, turning,
 * changing direction, and the steps that acting needs. Each is one planned, continuous motion: the root's speed and the
 * heading's rate have no steps, every planted foot is fixed, and the six contact metrics hold.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { measureFootContact } from '../src/engines/character/contact-metrics.js';
import { DEG } from '../src/engines/character/gait/frame.js';
import { makeProfile, sAt, vAt } from '../src/engines/character/gait/profile.js';
import { GRID_DT, PLAN_WALK, contactSchedule, rootAt, stepLength, type CharacterPlan, type Drawer } from '../src/engines/character/gait/index.js';
import { planShot } from '../src/engines/character/locomotion-shot.js';
import { planSample, planSamples, synthetic, type SyntheticOpts } from './helpers/gait-fixtures.js';

const DRAWERS: Drawer[] = ['procedural', 'identity'];

/** The six owner metrics on the plan's own foot, both drawers. */
function expectClean(plan: CharacterPlan) {
  for (const d of DRAWERS) {
    const r = measureFootContact({
      samples: planSamples(plan, 60, d),
      schedules: { [plan.cast]: contactSchedule(plan) },
      floor: () => 0,
      fps: 60,
      resample: (t) => [planSample(plan, t, -1, d)],
    });
    expect({ drift: r.drift.max < 1e-3, lift: r.lift.max < 1e-3, penetration: r.penetration.max < 1e-3, ik: r.ikError.max < 1e-3 }, d).toEqual({
      drift: true,
      lift: true,
      penetration: true,
      ik: true,
    });
    expect(r.discontinuities, `${d} discontinuities`).toEqual([]);
    expect(r.lockLoss.unexplained, `${d} unexplained lock loss`).toEqual([]);
    expect(r.pass).toBe(true);
  }
}

/** Every spec in the repository, with its shots planned as if nothing were pinned to legacy. */
const SPECS = ['projects', 'testbeds']
  .flatMap((d) => fs.readdirSync(d).map((n) => `${d}/${n}/project.json`))
  .filter((f) => fs.existsSync(f))
  .map((f) => JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, any>);
const plansOf = (spec: ProductionSpec) =>
  spec.shots.flatMap((s, i) => (s.characters.some((c) => c.actions.some((a) => a.clip === 'walk')) ? Object.values(planShot(spec, i, { pins: [] }).plans) : []));

describe('changing the walking speed', () => {
  const paced = (pace: Array<{ from: number; speed: number }>, extra: Partial<SyntheticOpts> = {}): SyntheticOpts => ({
    actions: [
      {
        clip: 'walk',
        start: 0.5,
        speed: 0.8,
        path: [
          [0, 0, 2.5],
          [0, 0, 6.5],
          [0, 0, 9],
        ],
        ...(pace.length ? { pace } : {}),
      } as SyntheticOpts['actions'][number],
    ],
    horizon: 16,
    ...extra,
  });
  const FAST_IN_THE_MIDDLE = paced([
    { from: 0, speed: 1.3 },
    { from: 1, speed: 0.8 },
  ]);

  it('0.8, 1.3, 0.8 m/s in one action: one walk without a stop, each change on a ramp around its path point', () => {
    const plan = synthetic(FAST_IN_THE_MIDDLE);
    expect(plan.issues).toEqual([]);
    expect(plan.walks).toHaveLength(1);
    const [w] = plan.walks;
    const scale = w.cruise / 0.8;
    expect(scale).toBeGreaterThanOrEqual(PLAN_WALK.arrivalScale[0]);
    expect(scale).toBeLessThanOrEqual(PLAN_WALK.arrivalScale[1]);
    // the arrival is that of the three speeds: 2.5 m and 2.5 m at 0.8, 4 m at 1.3
    expect(w.tArrive).toBeCloseTo(0.5 + 5 / 0.8 + 4 / 1.3 + 0.25, 6);
    const at = (z: number) => {
      let t = w.tGo;
      while (rootAt(plan, t).position[2] < z) t += GRID_DT;
      return t;
    };
    expect(rootAt(plan, at(1.2)).speed).toBeCloseTo(0.8 * scale, 6);
    expect(rootAt(plan, at(4.5)).speed).toBeCloseTo(1.3 * scale, 6);
    expect(rootAt(plan, at(7.6)).speed).toBeCloseTo(0.8 * scale, 6);
    // it never slows below its slowest speed between the start and the stop
    for (let t = w.tGo + w.accel; t <= w.tArrive - w.decel; t += GRID_DT) expect(rootAt(plan, t).speed).toBeGreaterThan(0.8 * scale - 1e-9);
    // half of each ramp's length lies on either side of its path point
    for (const [i, z] of [2.5, 6.5].entries()) {
      const r = w.ramps![i];
      expect(r.s + (((r.from + r.to) / 2) * r.T) / 2).toBeCloseTo(z, 9);
    }
    expectClean(plan);
  });

  it('position, speed and acceleration are continuous, and the position is the integral of the speed', () => {
    const plan = synthetic(FAST_IN_THE_MIDDLE);
    const [w] = plan.walks;
    let s = 0;
    let prev = 0;
    let a0 = 0;
    // the steepest ramp: the start, π/2 · v / T; its acceleration grows at most at π²/2 · v / T²
    const jerk = Math.max(...[...w.ramps!.map((r) => Math.abs(r.to - r.from) / r.T ** 2), w.cruise / w.accel ** 2, w.cruise / w.decel ** 2]) * (Math.PI ** 2 / 2);
    for (let t = w.tGo + GRID_DT; t < w.tArrive; t += GRID_DT) {
      const { position, speed } = rootAt(plan, t);
      s += ((prev + speed) / 2) * GRID_DT;
      expect(Math.abs(position[2] - s)).toBeLessThan(1e-4);
      const a = (speed - prev) / GRID_DT;
      if (t > w.tGo + 2 * GRID_DT) expect(Math.abs(a - a0)).toBeLessThanOrEqual(jerk * GRID_DT * 1.01 + 1e-9);
      prev = speed;
      a0 = a;
    }
  });

  it('the steps are longer where the walk is faster', () => {
    const plan = synthetic(FAST_IN_THE_MIDDLE);
    const z = plan.stances
      .filter((s) => s.kind === 'walk')
      .map((s) => s.footprint.origin[2])
      .sort((a, b) => a - b);
    const steps = (lo: number, hi: number) => z.slice(1).flatMap((v, i) => (z[i] > lo && v < hi ? [v - z[i]] : []));
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    const L = plan.body.legLength;
    const ratio = mean(steps(3.3, 6)) / mean(steps(0.4, 2.2));
    expect(ratio).toBeCloseTo(stepLength(1.3, L) / stepLength(0.8, L), 1);
  });

  it('through a corner: the fillet is that of the faster side', () => {
    const corner = (pace?: Array<{ from: number; speed: number }>) =>
      synthetic({
        actions: [
          {
            clip: 'walk',
            start: 0.5,
            speed: 0.7,
            path: [
              [0, 0, 3],
              [2, 0, 5],
            ],
            ...(pace ? { pace } : {}),
          } as SyntheticOpts['actions'][number],
        ],
        horizon: 14,
      });
    const radius = (p: CharacterPlan) => p.walks[0].path.flatMap((x) => (x.kind === 'arc' ? [x.radius] : []))[0];
    const slow = corner();
    const quick = corner([{ from: 0, speed: 1.2 }]);
    const [w] = quick.walks;
    expect(quick.issues.filter((i) => i.code !== 'arrival-shift')).toEqual([]);
    expect(radius(quick)).toBeCloseTo(stepLength((w.cruise * 1.2) / 0.7, quick.body.legLength) / (PLAN_WALK.maxTurnWalking * DEG), 9);
    expect(radius(quick)).toBeGreaterThan(radius(slow));
    expectClean(quick);
  });

  it('a stop at a sharp corner starts again at the speed that begins there', () => {
    const plan = synthetic({
      actions: [
        {
          clip: 'walk',
          start: 0.5,
          speed: 0.8,
          path: [
            [0, 0, 3],
            [3, 0, 2.2],
          ],
          pace: [{ from: 0, speed: 1.2 }],
        } as SyntheticOpts['actions'][number],
      ],
      horizon: 16,
    });
    expect(plan.walks.map((w) => [w.speed, w.ramps])).toEqual([
      [0.8, undefined],
      [1.2, undefined],
    ]);
    expectClean(plan);
  });

  it('a change without room for its ramp is reported, never silent', () => {
    const short = (z: number) =>
      synthetic({
        actions: [
          {
            clip: 'walk',
            start: 0.5,
            speed: 0.8,
            path: [
              [0, 0, z],
              [0, 0, z + 0.4],
            ],
            pace: [{ from: 0, speed: 1.3 }],
          } as SyntheticOpts['actions'][number],
        ],
      });
    const none = short(0.4);
    expect(none.issues.map((i) => i.code)).toContain('pace-room');
    expect(none.walks[0].ramps).toBeUndefined();
    const moved = short(2);
    expect(moved.issues.map((i) => i.code)).toContain('pace-shift');
    expect(moved.issues.find((i) => i.code === 'pace-shift')!.detail).toMatch(/^walk at 0\.5s changes its speed up to 0\.\d\d m away from the path point it is given at$/);
    expect(moved.walks[0].ramps).toHaveLength(1);
    expectClean(moved);
  });

  it('a profile without further levels is the profile of one speed, bit for bit', () => {
    for (const [D, v] of [
      [0.4, 0.9],
      [3, 0.8],
      [9, 1.35],
    ]) {
      const one = makeProfile(0.37, D, v);
      const none = makeProfile(0.37, D, v, PLAN_WALK, 1, []);
      expect(none).toEqual(one);
      expect('ramps' in one).toBe(false);
      for (let t = 0; t < 12; t += 0.013) expect([sAt(none, t), vAt(none, t)]).toEqual([sAt(one, t), vAt(one, t)]);
    }
  });

  it('every committed spec: a pace that repeats the speed of its walk leaves each plan byte-identical', () => {
    let walks = 0;
    for (const raw of SPECS) {
      const same = JSON.parse(JSON.stringify(raw));
      for (const shot of same.shots)
        for (const c of shot.characters ?? [])
          for (const a of c.actions ?? [])
            if (a.clip === 'walk' && a.path?.length) {
              a.pace = a.path.map((_: unknown, i: number) => ({ from: i, speed: a.speed ?? 1 }));
              walks++;
            }
      expect(plansOf(parseProductionSpec(same)).map((p) => JSON.stringify(p))).toEqual(plansOf(parseProductionSpec(raw)).map((p) => JSON.stringify(p)));
    }
    expect(walks).toBeGreaterThanOrEqual(9);
  });
});
