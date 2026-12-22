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
import { GRID_DT, PLAN_WALK, contactSchedule, rootAt, stepLength, type CharacterPlan, type Drawer, type V3 } from '../src/engines/character/gait/index.js';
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

/** The largest change of the root's turning rate (°/s) from one frame at 30 fps to the next, and the largest rate, over [t0, t1]. */
function turning(plan: CharacterPlan, t0 = 0, t1 = plan.horizon) {
  const h = (k: number) => rootAt(plan, t0 + k * GRID_DT).heading / DEG;
  const n = Math.floor((t1 - t0) / GRID_DT);
  const rate = Array.from({ length: n }, (_, k) => (h(k + 1) - h(k)) / GRID_DT);
  const frame = Math.round(1 / 30 / GRID_DT);
  return { change: Math.max(...rate.slice(frame).map((r, k) => Math.abs(r - rate[k]))), rate: Math.max(...rate.map(Math.abs)) };
}
/** The owner's brief asks for no visible jump: a turning rate changes by at most this much in one frame at 30 fps (°/s). */
const RATE_STEP = 20;

describe('changing direction', () => {
  // regression: a corner is an arc of constant radius and the heading was its tangent, so the turning rate went from 0 to
  // 55°/s within one frame, in 001 S03 and 003 S01
  it.each([
    ['archive-003-the-third-signature', 'S01'],
    ['archive-001-the-last-signal', 'S03'],
  ])('%s %s: the turning rate has no step at the ends of a corner', (id, shot) => {
    const spec = parseProductionSpec(SPECS.find((s) => s.id === id)!);
    const i = spec.shots.findIndex((s) => s.id === shot);
    const plans = Object.values(planShot(spec, i, { pins: [] }).plans);
    expect(plans).toHaveLength(2);
    for (const p of plans) {
      expect(p.walks[0].path.some((x) => x.kind === 'arc')).toBe(true);
      const r = turning(p);
      expect(r.rate).toBeGreaterThan(50); // it is the same turn
      expect(r.change).toBeLessThan(RATE_STEP);
    }
  });

  const corner = (deg: number, speed: number, legs: [number, number] = [2.5, 2.5]): SyntheticOpts => ({
    actions: [
      {
        clip: 'walk',
        start: 0.5,
        speed,
        path: [
          [0, 0, legs[0]],
          [legs[1] * Math.sin(deg * DEG), 0, legs[0] + legs[1] * Math.cos(deg * DEG)],
        ],
      },
    ],
    horizon: 14,
  });
  it.each<[string, SyntheticOpts]>([
    ['20° at 0.8 m/s', corner(20, 0.8)],
    ['62° at 1.0 m/s', corner(62, 1)],
    ['90° at 1.0 m/s', corner(90, 1)],
    ['90° at the band top', corner(90, 1.4, [3, 3])],
    ['80° between short segments', corner(80, 0.9, [1.2, 1.2])],
    [
      'left and right in one walk',
      {
        actions: [
          {
            clip: 'walk',
            start: 0.5,
            speed: 1,
            path: [
              [0, 0, 2],
              [1.5, 0, 3.5],
              [1.5, 0, 6],
            ],
          },
        ],
        horizon: 14,
      },
    ],
  ])('a corner of %s: the body eases into the turn and out of it, the hips and the feet hold', (_name, opts) => {
    const plan = synthetic(opts);
    const [w] = plan.walks;
    // (a 90° corner is cut by more than 0.25 m, which the validator warns about)
    expect(plan.issues.filter((i) => !['arrival-shift', 'corner-cut'].includes(i.code))).toEqual([]);
    expect(turning(plan).change).toBeLessThan(RATE_STEP);
    // it still ends on the path's last direction, and faces along the path away from the corners
    const [a, b] = opts.actions[0].path!.slice(-2) as V3[];
    expect(rootAt(plan, w.tArrive + 0.5).heading).toBeCloseTo(Math.atan2(b[0] - a[0], b[2] - a[2]), 6);
    expect(rootAt(plan, w.tGo + 0.3).heading).toBeCloseTo(0, 6);
    for (const s of plan.stances)
      for (let t = Math.max(0, s.hs); t <= Math.min(s.to, plan.horizon); t += 1 / 60) expect(Math.abs(rootAt(plan, t).heading - s.footprint.yaw) / DEG).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax);
    expectClean(plan);
  });
});

/** The largest angle (°) between the root heading and a planted footprint. */
function twist(plan: CharacterPlan): number {
  let worst = 0;
  for (const s of plan.stances)
    for (let t = Math.max(0, s.hs); t <= Math.min(s.to, plan.horizon); t += GRID_DT) {
      const a = rootAt(plan, t).heading - s.footprint.yaw;
      worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) / DEG);
    }
  return worst;
}

describe('starting off the heading', () => {
  const start = (deg: number, extra: Partial<SyntheticOpts['actions'][number]> = {}): SyntheticOpts => ({
    rotationY: deg * DEG,
    initialHeading: deg * DEG,
    actions: [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, 3]], ...extra } as SyntheticOpts['actions'][number]],
    horizon: 12,
  });

  // regression: the whole turn was stepped in place first, 0.96 s per 50°, so a walk 90° off its facing left 1.92 s late
  it.each([75, 90, -90, 110])('%s° off: it leaves within 1.2 s, after one pair of turn steps, and its first steps finish the turn', (deg) => {
    const plan = synthetic(start(deg));
    const [w] = plan.walks;
    expect(w.tGo - 0.5).toBeLessThanOrEqual(1.2);
    expect(plan.stances.filter((s) => s.kind === 'turn')).toHaveLength(2);
    const left = Math.abs(rootAt(plan, w.tGo).heading) / DEG;
    expect(left).toBeGreaterThan(Math.abs(deg) - PLAN_WALK.maxTurnInPlace - 1);
    expect(left).toBeLessThanOrEqual(PLAN_WALK.maxTurnStart + 1e-3);
    // the first foot opens toward the turn, and no leg is twisted beyond its limit
    expect(plan.stances.find((s) => s.kind === 'start')!.side).toBe(deg > 0 ? 'R' : 'L');
    expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
    expect(turning(plan).change).toBeLessThan(RATE_STEP);
    expect(rootAt(plan, w.tArrive).heading).toBeCloseTo(0, 4);
    expect(plan.issues.map((i) => i.code).filter((c) => c !== 'arrival-shift')).toEqual([]);
    expectClean(plan);
  });

  it('90° off: the turn does not stop between the turn steps and the walk', () => {
    const plan = synthetic(start(90));
    const [w] = plan.walks;
    const rate = (t: number) => Math.abs(rootAt(plan, t + GRID_DT).heading - rootAt(plan, t).heading) / GRID_DT / DEG;
    for (let t = w.tGo - 0.4; t <= w.tGo + 0.4; t += 0.02) expect(rate(t)).toBeGreaterThan(25);
  });

  it('a larger turn takes one more pair of turn steps per 50°, up to 180°', () => {
    for (const [deg, pairs] of [
      [60, 0],
      [110, 1],
      [150, 2],
      [180, 3],
    ] as const) {
      const plan = synthetic(start(deg));
      expect(plan.stances.filter((s) => s.kind === 'turn').length / 2, `${deg}°`).toBe(pairs);
      expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
      expect(turning(plan).change).toBeLessThan(RATE_STEP);
      expectClean(plan);
    }
  });

  // regression: the last turn step did not push off into the walk (the pelvis dropped instead), so short walks right after
  // a large turn were refused with `reach` at 4.1, 4.9 and 5.9 % of the height, against 2.4 to 3.3 % without the turn
  it.each([
    [1.56, 1.02, 1.16, 116],
    [1.59, 1.2, 1.24, -92],
    [1.65, 1.26, 1.35, -167],
  ])('a walk of %s m tall at %s m/s over %s m after a turn of %s° reaches its footprints like one without the turn', (height, speed, len, deg) => {
    const walk = (off: number) =>
      synthetic({ height, rotationY: off * DEG, initialHeading: off * DEG, actions: [{ clip: 'walk', start: 0.3, speed, path: [[0, 0, len]] } as SyntheticOpts['actions'][number]], horizon: 14 });
    const turned = walk(deg);
    expect(turned.issues.map((i) => i.code)).not.toContain('reach');
    expect(turned.walks[0].reachDrop!).toBeLessThanOrEqual(walk(0).walks[0].reachDrop! + 0.002);
    expect(twist(turned)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
  });
});
