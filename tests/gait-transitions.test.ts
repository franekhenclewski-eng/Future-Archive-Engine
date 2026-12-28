/**
 * The transitions of the locomotion plan (owner's brief, section 4 E): starting, stopping, changing speed, turning,
 * changing direction, and the steps that acting needs. Each is one planned, continuous motion: the root's speed and the
 * heading's rate have no steps, every planted foot is fixed, and the six contact metrics hold.
 */
import fs from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { prng } from '../src/core/math.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { measureFootContact } from '../src/engines/character/contact-metrics.js';
import { DEG } from '../src/engines/character/gait/frame.js';
import { makeProfile, sAt, vAt } from '../src/engines/character/gait/profile.js';
import { MAX_DORSIFLEXION, supportMargin } from '../src/engines/character/gait/acting.js';
import { GRID_DT, PLAN_WALK, contactSchedule, rootAt, sampleAt, stepLength, type CharacterPlan, type Drawer, type V3 } from '../src/engines/character/gait/index.js';
import { footOutline, footPointsOf } from '../src/engines/character/gait/foot.js';
import { hipJoints, kneeOf } from '../src/engines/character/gait/pelvis.js';
import { facing } from '../src/engines/character/gait/standing.js';
import { pointKey, type PlanInput } from '../src/engines/character/gait/types.js';
import { characters } from '../src/engines/character/characters.js';
import { planShot } from '../src/engines/character/locomotion-shot.js';
import { measuredLegFor } from '../src/engines/character/measurements.js';
import { actingEnvelope } from '../src/engines/character/runtime/acting-pelvis.js';
import { solveLeg } from '../src/engines/character/runtime/legs.js';
import { STEP_HEEL_SPEED, heelRiseSpeeds, planSample, planSamples, synthetic, unmeasuredBody, type SyntheticOpts } from './helpers/gait-fixtures.js';

const DRAWERS: Drawer[] = ['procedural', 'identity'];

/** The six owner metrics on the plan's own foot. */
const contactOf = (plan: CharacterPlan, d: Drawer) =>
  measureFootContact({
    samples: planSamples(plan, 60, d),
    schedules: { [plan.cast]: contactSchedule(plan) },
    floor: () => 0,
    fps: 60,
    resample: (t) => [planSample(plan, t, -1, d)],
  });

/** They are zero in both drawers. `mm`: how flat the drawn sole itself is; `roll`: how far it slides (mm) where the plan rolls the foot over it. */
function expectClean(plan: CharacterPlan, mm = 1e-3, roll = 1e-3) {
  for (const d of DRAWERS) {
    const r = contactOf(plan, d);
    expect({ drift: r.drift.max < roll, lift: r.lift.max < mm, penetration: r.penetration.max < mm, ik: r.ikError.max < 1e-3 }, d).toEqual({
      drift: true,
      lift: true,
      penetration: true,
      ik: true,
    });
    expect(r.discontinuities, `${d} discontinuities`).toEqual([]);
    expect(r.lockLoss.unexplained, `${d} unexplained lock loss`).toEqual([]);
    expect(r.unmeasured).toEqual(unmeasuredBody(plan, d));
    expect(r.pass).toBe(!r.unmeasured.length);
  }
}

/** Every spec in the repository. */
const SPECS = ['projects', 'testbeds']
  .flatMap((d) => fs.readdirSync(d).map((n) => `${d}/${n}/project.json`))
  .filter((f) => fs.existsSync(f))
  .map((f) => JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, any>);
const plansOf = (spec: ProductionSpec) => spec.shots.flatMap((s, i) => (s.characters.some((c) => c.actions.some((a) => a.clip === 'walk')) ? Object.values(planShot(spec, i).plans) : []));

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

  it('between speeds, gaits and corners in any order the ramps never overlap, the walk covers its path, and no stretch is slower than it has to be', () => {
    const rnd = prng(4302);
    const u = (a: number, b: number) => a + (b - a) * rnd();
    const bad: string[] = [];
    for (let i = 0; i < 1200; i++) {
      const D = u(3, 8);
      // the speeds, a run from 1.4 m/s on (every third one repeats the speed before it in the other gait) and one or two corners
      const speeds = Array.from({ length: 1 + Math.floor(3 * rnd()) }, () => u(0.5, 3));
      const levels = speeds.map((v, k) => ({ s: k === 0 ? 0 : u(0.3, D - 0.3), v, run: v > 1.4 })).sort((a, b) => a.s - b.s);
      if (i % 3 === 0 && levels.length > 1) Object.assign(levels[1], { v: levels[0].v, run: !levels[0].run });
      const zones = Array.from({ length: 1 + Math.floor(2 * rnd()) }, () => u(0.1, D - 0.6)).map((s0) => ({ s0, s1: s0 + u(0.1, 0.5), v: u(0.5, 1.5) }));
      const p = makeProfile(0.5, D, levels[0].v, 0.9, PLAN_WALK, 1, levels.slice(1), zones, levels[0].run);
      const text = `${i}: ${JSON.stringify({ D, levels, zones })}`;
      const ramps = [{ t: p.tGo, T: p.Ta, to: p.vp }, ...(p.ramps ?? []), { t: p.tRest - p.Td, T: p.Td, to: Infinity }];
      ramps.slice(1).forEach((r, k) => {
        if (ramps[k].t + ramps[k].T > r.t + 1e-6) bad.push(`${text}: ramp ${k + 1} begins ${(ramps[k].t + ramps[k].T - r.t).toFixed(3)} s inside the one before it`);
      });
      let last = 0;
      for (let t = p.tGo; t < p.tRest; t += 0.02) {
        const s = sAt(p, t);
        if (s < last - 1e-9 || s > last + 0.02 * 3.1) bad.push(`${text}: from ${last.toFixed(3)} to ${s.toFixed(3)} m at ${t.toFixed(2)} s`);
        last = s;
      }
      if (Math.abs(sAt(p, p.tRest) - D) > 1e-6) bad.push(`${text}: ends at ${sAt(p, p.tRest).toFixed(3)} m`);
      const slowest = Math.min(...levels.map((l) => l.v), ...zones.map((z) => z.v));
      const least = Math.min(...ramps.map((r) => r.to));
      if (least < 0.9 * slowest) bad.push(`${text}: ${least.toFixed(2)} m/s`);
    }
    expect(bad).toEqual([]);
  });

  it('a profile without further levels is the profile of one speed, bit for bit', () => {
    for (const [D, v] of [
      [0.4, 0.9],
      [3, 0.8],
      [9, 1.35],
    ]) {
      const one = makeProfile(0.37, D, v, 0.94);
      const none = makeProfile(0.37, D, v, 0.94, PLAN_WALK, 1, []);
      expect(none).toEqual(one);
      expect('ramps' in one).toBe(false);
      for (let t = 0; t < 12; t += 0.013) expect([sAt(none, t), vAt(none, t)]).toEqual([sAt(one, t), vAt(one, t)]);
    }
  });

  it('every committed spec: a pace that repeats at every point what already holds there leaves each plan byte-identical', () => {
    interface Entry {
      from: number;
      speed: number;
      gait?: 'run';
    }
    let walks = 0;
    let runs = 0;
    for (const raw of SPECS) {
      const same = JSON.parse(JSON.stringify(raw));
      for (const shot of same.shots)
        for (const c of shot.characters ?? [])
          for (const a of c.actions ?? [])
            if (a.clip === 'walk' && a.path?.length) {
              // the speed and the gait of the walk, until an entry of its own changes them
              const own: Entry[] = a.pace ?? [];
              const holds = (i: number): Entry => own.filter((p) => p.from <= i).at(-1) ?? { from: i, speed: a.speed ?? 1, ...(a.gait ? { gait: a.gait } : {}) };
              a.pace = a.path.map((_: unknown, i: number) => ({ ...holds(i), from: i }));
              walks++;
              if (a.pace.some((p: Entry) => p.gait)) runs++;
            }
      expect(plansOf(parseProductionSpec(same)).map((p) => JSON.stringify(p))).toEqual(plansOf(parseProductionSpec(raw)).map((p) => JSON.stringify(p)));
    }
    expect(walks).toBeGreaterThanOrEqual(9);
    expect(runs).toBeGreaterThanOrEqual(2);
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
/** The same while an action holds the feet: the authored turn is over within its blend (0.4 s), so the hips start and stop faster. */
const RATE_STEP_ACTING = 32;

describe('changing direction', () => {
  // regression: a corner is an arc of constant radius and the heading was its tangent, so the turning rate went from 0 to
  // 55°/s within one frame, in 001 S03 and 003 S01
  it.each([
    ['archive-003-the-third-signature', 'S01'],
    ['archive-001-the-last-signal', 'S03'],
  ])('%s %s: the turning rate has no step at the ends of a corner', (id, shot) => {
    const spec = parseProductionSpec(SPECS.find((s) => s.id === id)!);
    const i = spec.shots.findIndex((s) => s.id === shot);
    const plans = Object.values(planShot(spec, i).plans);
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

  // the short steps of a slow walk turn less: the most they take at once, and with one pair of turn steps first (docs/FOOT_CONTACT.md, "Turns")
  it.each([
    [0.4, 36, 86],
    [0.5, 40, 91],
    [0.6, 47, 98],
    [0.65, 55, 108],
    [0.7, 60, 110],
  ])('at %d m/s a walk %d° off leaves at once, one 6° further after a pair of turn steps, as up to %d°, and one 8° beyond that after two', (speed, atOnce, onePair) => {
    const pairs = (deg: number) => {
      const plan = synthetic(start(deg, { speed }));
      expect(twist(plan), `${deg}°`).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
      expect(turning(plan).change, `${deg}°`).toBeLessThan(RATE_STEP);
      return [plan.stances.filter((s) => s.kind === 'turn').length / 2, plan.walks[0].tGo - 0.5 < 0.05];
    };
    expect(pairs(atOnce)).toEqual([0, true]);
    expect(pairs(atOnce + 6)).toEqual([1, false]);
    expect(pairs(onePair)).toEqual([1, false]);
    expect(pairs(onePair + 8)).toEqual([2, false]);
  });

  it('90° off: the turn does not stop between the turn steps and the walk', () => {
    const plan = synthetic(start(90));
    const [w] = plan.walks;
    const rate = (t: number) => Math.abs(rootAt(plan, t + GRID_DT).heading - rootAt(plan, t).heading) / GRID_DT / DEG;
    for (let t = w.tGo - 0.4; t <= w.tGo + 0.4; t += 0.02) expect(rate(t)).toBeGreaterThan(25);
  });

  // regression: the closing feet of a walk open toward the coming turn, so the hips are behind them when it begins and the
  // first step would open a leg too far; the turn took two pairs of steps more
  it.each([
    [90, 0.5, 0.3],
    [90, 1, 0.6],
    [135, 0.5, 0],
    [135, 1, 0],
    // regression: hips that turned at 90°/s or more as the turn steps took over were stopped within 0.1 s and set off again (37 to
    // 41°/s in one frame)
    [60, 0.6, 0],
    [90, 0.6, 0],
    [135, 0.65, 0],
    [135, 1.2, 0.3],
    // regression: the hips turned across the feet at the full rate of the authored turn (200°/s) before the turn steps were found
    // to be needed (87°/s in one frame)
    [60, 0.4, 0.3],
    [60, 1, 0.3],
    // regression: the closing steps turned as far as they can, and the hips caught up with the rest of a turn without turn steps within
    // 0.4 s whatever it was (35 and 40°/s in one frame)
    [45, 0.8, 0.3],
    [50, 0.8, 0.3],
  ])('a turn to %d° right after a walk at %d m/s (%d s): the hips begin it, the feet follow', (deg, speed, after) => {
    const target = (z: number) => [2 * Math.sin(deg * DEG), 1.5, z + 2 * Math.cos(deg * DEG)];
    const steps = (p: CharacterPlan) => p.stances.filter((x) => x.kind === 'turn').length;
    const still = synthetic({ actions: [{ clip: 'stare', start: 0.5, target: target(0) }] as SyntheticOpts['actions'], horizon: 12 });
    const plan = synthetic({
      actions: [
        { clip: 'walk', start: 0.5, speed, path: [[0, 0, 1.2]] },
        { clip: 'stare', start: 0.5 + 1.2 / speed + after, target: target(1.2) },
      ] as SyntheticOpts['actions'],
      horizon: 14,
    });
    expect(steps(plan)).toBeLessThanOrEqual(steps(still) + 2);
    expect(turning(plan).change).toBeLessThan(RATE_STEP_ACTING);
    expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
    expectClean(plan);
  });

  // regression: the same after a longer walk, where the turn begins with the closing feet down (35 to 44°/s in one frame)
  it.each([
    [40, 0.6, 2, 0.3],
    [45, 1, 2, 0.5],
    [50, 0.8, 3, 0.3],
    [-50, 1.2, 3, 0.5],
  ])('the hips alone turn evenly to %d° after a walk at %d m/s over %d m (%d s)', (deg, speed, length, after) => {
    const plan = synthetic({
      actions: [
        { clip: 'walk', start: 0.5, speed, path: [[0, 0, length]] },
        { clip: 'stare', start: 0.5 + length / speed + after, target: [2 * Math.sin(deg * DEG), 1.5, length + 2 * Math.cos(deg * DEG)] },
      ] as SyntheticOpts['actions'],
      horizon: length / speed + 5,
    });
    expect(plan.stances.filter((x) => x.kind === 'turn')).toEqual([]);
    expect(turning(plan).change).toBeLessThan(RATE_STEP_ACTING);
    // and they get there
    expect(rootAt(plan, plan.horizon).heading / DEG).toBeCloseTo(deg, 3);
    expectClean(plan);
  });

  /** A walk straight on (m/s, m), then a look to `deg` that begins `after` its nominal arrival and ends `lasts` later. */
  const glance = (deg: number, speed: number, length: number, after: number, lasts: number) => {
    const from = 0.4 + length / speed + after;
    const target = [2 * Math.sin(deg * DEG), 1.3, length + 2 * Math.cos(deg * DEG)];
    return synthetic({
      actions: [
        { clip: 'walk', start: 0.4, speed, path: [[0, 0, length]] },
        { clip: 'stare', start: from, end: from + lasts, target },
      ] as SyntheticOpts['actions'],
      horizon: from + lasts + 6,
    });
  };

  /** The heading (°) after such a look: how far it goes past rest, and how far it turns out again on the way there. */
  const homeward = (plan: CharacterPlan): [number, number] => {
    let low = Infinity;
    let again = 0;
    for (let t = plan.horizon - 6.35; t <= plan.horizon; t += 1 / 60) {
      const h = rootAt(plan, t).heading / DEG;
      low = Math.min(low, h);
      again = Math.max(again, h - low);
    }
    return [low, again];
  };

  // regression: the turn steps back were planned from the time the feet move, not from the time the hips do: hips that came back
  // fast swung 6 to 11° past rest while both feet still stood, and the shot was refused with a hip twist of 41°
  it.each([
    [150, 1, 2, 0.8, 3],
    [90, 0.8, 1.5, 0.6, 1.2],
    [45, 0.6, 3, 0.6, 1.2],
  ])('the feet step back from %d° (%d m/s, %d m, %d s, held for %d s): the hips never swing past rest', (deg, speed, length, after, lasts) => {
    const plan = glance(deg, speed, length, after, lasts);
    expect(plan.issues.map((i) => i.code)).not.toContain('hip-twist');
    expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
    // (nor do they turn back toward the target once they have set off)
    const [past, again] = homeward(plan);
    expect(past).toBeGreaterThan(-0.01);
    expect(again).toBeLessThan(0.5);
    expect(turning(plan).change).toBeLessThan(RATE_STEP_ACTING);
    expectClean(plan);
  });

  // regression: hips that held a turn beyond 25° took it back within the 0.4 s in which the action fades out, or waited for it to be over and
  // then hurried after it (42 to 92°/s in one frame)
  it.each([
    [60, 1, 1.5, 0, 2],
    [90, 0.8, 1.5, 0.3, 1.2],
    [180, 0.6, 3, 0.6, 3],
    [60, 0.6, 3, 0, 1.5],
    [90, 1.3, 1.5, 0.6, 2.5],
  ])('a look to %d° soon after a walk (%d m/s, %d m, %d s) that ends after %d s: the hips turn there and back evenly', (deg, speed, length, after, lasts) => {
    const plan = glance(deg, speed, length, after, lasts);
    expect(turning(plan).change).toBeLessThan(RATE_STEP_ACTING);
    expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
    expect(rootAt(plan, plan.horizon).heading / DEG).toBeCloseTo(0, 3);
    expectClean(plan);
  });

  // regression: an action too short for its turn steps was not turned to at all: the feet, opened by the closing steps of the walk, went back to
  // straight at once, because that is where the heading would be at the end of the steps
  it.each([
    [90, 0.6, 3, 0.3, 2],
    [120, 0.8, 1.5, 0.6, 2],
    // (the way back leaves the range of the opened feet too, which made the hips give up the whole turn)
    [90, 0.6, 3, 0.3, 1.5],
    [180, 1, 3, 0.3, 2.5],
  ])('a look to %d° after a walk (%d m/s, %d m, %d s) that ends after %d s, too soon for turn steps: the hips turn as far as they reach', (deg, speed, length, after, lasts) => {
    const plan = glance(deg, speed, length, after, lasts);
    let most = 0;
    for (let t = 0; t < plan.horizon; t += 1 / 60) most = Math.max(most, rootAt(plan, t).heading / DEG);
    expect(most).toBeGreaterThan(50);
    const [past, again] = homeward(plan);
    expect(past).toBeGreaterThan(-0.5);
    expect(again).toBeLessThan(0.5);
    expect(turning(plan).change).toBeLessThan(RATE_STEP_ACTING);
    expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
    expectClean(plan);
  });

  /** A walk straight on (m/s as drawn, m), then one look after the other, each `[°, start, end]`. */
  const looks = (body: Partial<SyntheticOpts>, speed: number, length: number, seen: Array<[number, number, number]>) =>
    synthetic({
      ...body,
      actions: [
        { clip: 'walk', start: 0.4, speed: speed / (body.figure?.gait ?? 1), path: [[0, 0, length]] },
        ...seen.map(([deg, start, end]) => ({ clip: 'stare', start, end, target: [2 * Math.sin(deg * DEG), 1.3, length + 2 * Math.cos(deg * DEG)] })),
      ] as SyntheticOpts['actions'],
      horizon: (seen.at(-1)?.[2] ?? 0.4 + length / speed) + 8,
    });

  // regression: a second look the same way before the feet had stepped back from the first. The hips were left turning fast at a moment when
  // nothing could stop them within 35° of the feet, and then stood 65° off for the rest of the shot: the side of the feet was read from where
  // the heading was, not from where it went
  it.each<[string, Partial<SyntheticOpts>, number, number, Array<[number, number, number]>]>([
    [
      'operator-ops11',
      { figure: characters['operator-ops11'] },
      1.01,
      1.77,
      [
        [-125, 2.04, 4.26],
        [-116, 5.09, 7.1],
      ],
    ],
    [
      'researcher-hb04',
      { figure: characters['researcher-hb04'] },
      1.11,
      1.78,
      [
        [-103, 1.96, 4.73],
        [-88, 4.96, 6.35],
      ],
    ],
    [
      'operator-ops11, faster',
      { figure: characters['operator-ops11'] },
      1.26,
      2.81,
      [
        [-117, 2.53, 5.31],
        [-115, 5.68, 7.27],
      ],
    ],
    [
      'kaito-reyes, three looks',
      { figure: characters['kaito-reyes'] },
      0.73,
      1.49,
      [
        [137, 2.44, 4.75],
        [120, 5.05, 7.12],
        [143, 7.58, 8.91],
      ],
    ],
    [
      '1.79 m tall',
      { height: 1.79 },
      0.59,
      2.13,
      [
        [140, 3.91, 6.33],
        [148, 6.57, 8.12],
      ],
    ],
    [
      '1.92 m tall',
      { height: 1.92 },
      0.89,
      1.51,
      [
        [150, 2.16, 4.48],
        [141, 4.85, 6.79],
      ],
    ],
  ])('looks in a row after a walk: %s turns to each of them and comes back', (_, body, speed, length, seen) => {
    const plan = looks(body, speed, length, seen);
    expect(plan.issues.map((i) => i.code)).not.toContain('hip-twist');
    expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
    for (const [deg, start, end] of seen) {
      let most = 0;
      for (let t = start; t < end; t += 1 / 60) most = Math.max(most, (rootAt(plan, t).heading / DEG) * Math.sign(deg));
      expect(most, `the look at ${start} s`).toBeGreaterThan(20);
    }
    expect(rootAt(plan, plan.horizon).heading / DEG).toBeCloseTo(0, 3);
    expect(turning(plan).change).toBeLessThan(RATE_STEP_ACTING);
    // (the drawn sole of a measured boot is not quite flat: the looks add nothing to what the walk alone has)
    const alone = contactOf(looks(body, speed, length, []), 'identity');
    expect(alone.drift.max).toBeLessThan(0.75);
    expectClean(plan, Math.max(alone.lift.max, alone.penetration.max) + 1e-3, alone.drift.max + 1e-3);
  });

  // regression: the side of a turn was kept by the angle that it began with, so it changed by a whole turn, in one instant, once the looks
  // under it had turned back by more than half of one
  it.each<[string, Array<[number, number, number]>]>([
    [
      'three',
      [
        [-156, 0.3, 1.4],
        [169, 1.27, 2.46],
        [-143, 2.18, 4.28],
      ],
    ],
    [
      'four',
      [
        [-98, 0.3, 1.15],
        [164, 1.08, 3.3],
        [-41, 3.02, 6.31],
        [161, 6.61, 7.25],
      ],
    ],
    [
      'four, short ones',
      [
        [-59, 0.22, 1.56],
        [-173, 1.49, 2.52],
        [65, 2.4, 3.84],
        [-54, 4.01, 4.73],
      ],
    ],
  ])('the heading that %s looks in a row ask for has no jump', (_, seen) => {
    const actions = seen.map(([deg, start, end]) => ({ clip: 'stare' as const, start, end, target: [2 * Math.sin(deg * DEG), 1.3, 2 * Math.cos(deg * DEG)] as V3 }));
    const targets = Object.fromEntries(actions.map((a) => [pointKey(a.target), { kind: 'static', position: a.target }]));
    const asked = facing(
      { targets, others: {}, placement: { actions } } as unknown as PlanInput,
      actions,
      () => 0,
      -1,
      0,
      () => [0, 0, 0],
    );
    for (const h of [asked, asked.ahead![0].to]) {
      let most = 0;
      for (let t = 0; t < 10; t += GRID_DT) most = Math.max(most, Math.abs(h(t + GRID_DT) - h(t)) / DEG);
      // (a look of 180° that ends in 0.4 s passes 3° in a grid instant)
      expect(most).toBeLessThan(6);
      expect(h(10)).toBeCloseTo(0, 9);
    }
  });

  // regression: the body missed the first of two looks to opposite sides, and one that lasts to the end of the shot
  it('a look to the other side before the first one is over: the body turns to the first and is back evenly', () => {
    const plan = looks({ height: 1.85 }, 1.017, 1.216, [
      [-106.6, 2.33, 3.78],
      [47.8, 3.48, 4.48],
    ]);
    let far = 0;
    for (let t = 2.33; t < 3.78; t += 1 / 60) far = Math.min(far, rootAt(plan, t).heading / DEG);
    expect(far).toBeLessThan(-40);
    expect(rootAt(plan, plan.horizon).heading / DEG).toBeCloseTo(0, 3);
    expect(turning(plan).change).toBeLessThan(RATE_STEP_ACTING);
    expectClean(plan);
  });
  it('looks in a row where the last one stays: the body ends facing it', () => {
    const seen = [
      [133, 0.42, 1.2],
      [-173, 1.33, 2.72],
      [-110, 2.7, 5.32],
      [85, 5.06],
    ];
    const plan = synthetic({
      height: 1.79,
      actions: seen.map(([deg, start, end]) => ({ clip: 'stare', start, end, target: [2 * Math.sin(deg * DEG), 1.3, 2 * Math.cos(deg * DEG)] })) as SyntheticOpts['actions'],
      horizon: 14,
    });
    expect(Math.sin(rootAt(plan, 14).heading - 85 * DEG)).toBeCloseTo(0, 6);
    expect(Math.cos(rootAt(plan, 14).heading - 85 * DEG)).toBeCloseTo(1, 6);
    expect(turning(plan).change).toBeLessThan(RATE_STEP_ACTING);
    expectClean(plan);
  });

  // the hips have to rest as the feet set off: they do not begin a way back that the walk would cut short, only to turn out again with it
  it('a look that ends as a walk the same way begins: the body waits for the walk instead of turning back first', () => {
    const plan = synthetic({
      height: 1.56,
      actions: [
        { clip: 'stare', start: 0.52, end: 2.2, target: [2 * Math.sin(-47 * DEG), 1.3, 2 * Math.cos(-47 * DEG)] },
        { clip: 'walk', start: 2.05, speed: 0.42, path: [[1.86 * Math.sin(-147 * DEG), 0, 1.86 * Math.cos(-147 * DEG)]] },
      ] as SyntheticOpts['actions'],
      horizon: 10,
    });
    let far = 0;
    let back = 0;
    for (let t = 0; t < 5; t += 1 / 60) {
      const h = rootAt(plan, t).heading / DEG;
      far = Math.min(far, h);
      back = Math.max(back, h - far);
    }
    expect(back).toBeLessThan(0.5);
    expect(turning(plan).change).toBeLessThan(RATE_STEP);
    expectClean(plan);
  });

  // regression: the turn toward the target of an action waits for the end of the walk. Where the action was all but over by then, the body
  // still set out on the turn, reached up to 34° as late as 0.2 s after the action had ended, and came back
  it.each([
    [135, 0.6, 3, 0],
    [135, 1, 3, 0],
    [60, 1, 3, 0.2],
    [-120, 1.3, 3, 0],
    [150, 1.3, 3, 0.2],
    [135, 0.6, 3, 0.4],
  ])('an action toward %d° that ends with the walk (%d m/s, %d m, %d s before its arrival): the body does not turn for it afterwards', (deg, speed, length, before) => {
    const arrival = 0.3 + length / speed + 0.25;
    const plan = synthetic({
      actions: [
        { clip: 'walk', start: 0.3, speed, path: [[0, 0, length]] },
        { clip: 'point', start: arrival - before - 1.6, end: arrival - before, target: [2 * Math.sin(deg * DEG), 1.4, length + 2 * Math.cos(deg * DEG)] },
      ] as SyntheticOpts['actions'],
      horizon: arrival + 4,
    });
    let after = 0;
    for (let t = arrival - before; t < plan.horizon; t += 1 / 60) after = Math.max(after, Math.abs(rootAt(plan, t).heading / DEG));
    expect(after).toBeLessThan(1);
    expectClean(plan);
  });

  // (but a short one that hardly has to wait turns the body, and most of all before it is over)
  it.each([
    [120, 1.3, 0.8, 0.7],
    [60, 1.3, 0.8, 0.7],
    [60, 0.6, 1.1, 0.9],
  ])('an action toward %d° that begins as the walk (%d m/s) ends, %d s long, %d s before its arrival: the body turns to it in time', (deg, speed, lasts, before) => {
    const start = looks({ height: 1.75 }, speed, 1.5, []).walks[0].tArrive - before;
    const plan = looks({ height: 1.75 }, speed, 1.5, [[deg, start, start + lasts]]);
    let most = 0;
    let at = 0;
    for (let t = start; t < plan.horizon; t += 1 / 60) {
      const h = rootAt(plan, t).heading / DEG;
      if (h > most) [most, at] = [h, t];
    }
    expect(most).toBeGreaterThan(25);
    expect(at).toBeLessThan(start + lasts);
    expectClean(plan);
  });

  // regression: the same stop of fast hips (above) where the feet cannot follow, 32 to 42°/s in one frame
  it.each([
    [60, 0.6, 0],
    [135, 0.6, 0],
    [60, 1.2, 0.3],
    [135, 1.2, 0.3],
  ])('a kneel toward %d° right after a walk at %d m/s (%d s): the hips come to rest evenly', (deg, speed, after) => {
    const target = [2 * Math.sin(deg * DEG), 1.5, 1.2 + 2 * Math.cos(deg * DEG)];
    const plan = synthetic({
      actions: [
        { clip: 'walk', start: 0.5, speed, path: [[0, 0, 1.2]] },
        { clip: 'kneel', start: 0.5 + 1.2 / speed + after, target },
      ] as SyntheticOpts['actions'],
      horizon: 14,
    });
    expect(turning(plan).change).toBeLessThan(RATE_STEP_ACTING);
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

/** The hip centre of a drawer at t, and the footprints of the feet on the floor. */
function stanceAt(plan: CharacterPlan, t: number, d: Drawer) {
  const s = sampleAt(plan, t, d);
  const hips: V3 = [0, 1, 2].map((i) => s.root[i] + s.pelvis.offset[i]) as V3;
  return { s, hips, prints: (['L', 'R'] as const).flatMap((k) => (s.feet[k].stance === null ? [] : [plan.stances[s.feet[k].stance!].footprint])) };
}

/** How far (m) the hip centre is inside the support of the planted feet at t (< 0: outside). */
const margin = (plan: CharacterPlan, t: number, d: Drawer): number => {
  const { hips, prints } = stanceAt(plan, t, d);
  return supportMargin(prints, plan.drawers[d].foot, hips);
};

describe('a body that moves off its feet', () => {
  const planOf = (id: string, shot: string) => {
    const spec = parseProductionSpec(SPECS.find((s) => s.id === id)!);
    const i = spec.shots.findIndex((s) => s.id === shot);
    return { shot: spec.shots[i], plans: Object.values(planShot(spec, i).plans) };
  };

  // regression: a recoil carries the hips 0.2 of the height back while both feet stood still, 276 to 294 mm behind the heels
  it.each([
    ['archive-001-the-last-signal', 'S09'],
    ['archive-002-the-unsent-reply', 'S08'],
    ['archive-003-the-third-signature', 'S08'],
  ])('%s %s: 0.35 s after each recoil the hips are over the feet again, and stay there', (id, shot) => {
    const { shot: s, plans } = planOf(id, shot);
    expect(plans).toHaveLength(2);
    for (const p of plans) {
      const recoil = s.characters.find((c) => c.cast === p.cast)!.actions.find((a) => a.clip === 'recoil')!;
      for (const d of DRAWERS) for (let t = recoil.start + 0.35; t < s.duration; t += 1 / 60) expect(margin(p, t, d), `${p.cast} ${d} ${t.toFixed(2)}s`).toBeGreaterThan(0.015);
      const steps = p.stances.filter((x) => x.kind === 'balance');
      expect(steps.map((x) => [x.side, x.reason])).toEqual([['R', 'authored-step']]);
      expect(steps[0].hs).toBeLessThan(recoil.start + 0.35);
      expect(p.issues).toEqual([]);
      expectClean(p);
    }
  });

  it('a startle that stays over the heels takes no step (ARCHIVE 002 S07)', () => {
    const { plans } = planOf('archive-002-the-unsent-reply', 'S07');
    expect(plans.flatMap((p) => p.stances.map((s) => s.kind))).toEqual(plans.flatMap(() => ['stand', 'stand']));
  });

  const acted = (actions: SyntheticOpts['actions'], extra: Partial<SyntheticOpts> = {}): SyntheticOpts => {
    const horizon = extra.horizon ?? 8;
    return { actions, horizon, acting: actingEnvelope(actions, horizon, extra.height ?? 1.75, 0.3), ...extra };
  };

  it('the foot returns when the body comes forward again', () => {
    const plan = synthetic(acted([{ clip: 'recoil', start: 1, end: 4 }]));
    expect(plan.issues).toEqual([]);
    const [out, back, ...more] = plan.stances.filter((s) => s.kind === 'balance');
    expect(more).toEqual([]);
    expect(out.footprint.origin[2]).toBeLessThan(-0.35);
    expect(back.footprint.origin[2]).toBeCloseTo(0, 6);
    expect(back.hs).toBeLessThan(4.5);
    for (const t of [0.5, 1.35, 2, 3.5, 5]) expect(margin(plan, t, 'procedural'), `${t}s`).toBeGreaterThan(0.015);
    expect(plan.stances.filter((s) => s.side === 'L')).toHaveLength(1); // the other foot never moves
    expectClean(plan);
  });

  it.each([60, -96, 134])('a recoil with a turn of %s°: the turn steps keep one foot back under the hips', (deg) => {
    const plan = synthetic(acted([{ clip: 'recoil', start: 0.6, target: [2 * Math.sin(deg * DEG), 1.5, 2 * Math.cos(deg * DEG)] }]));
    expect(rootAt(plan, 7).heading / DEG).toBeCloseTo(deg, 3);
    for (const d of DRAWERS) for (const t of [0.95, 7]) expect(margin(plan, t, d), `${d} ${t}s`).toBeGreaterThan(0.015);
    expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
    expect(turning(plan).change).toBeLessThan(RATE_STEP);
    expectClean(plan);
  });

  // regression: the feet were held only once the body had come 2 % forward, so the heading set out at 64°/s for the 33 ms
  // before that; and a hold began a slow turn that the next action cut short
  it.each([
    ['-75°', -75, 2.8, 3.1],
    ['60°', 60, 2.4, 2.7],
    ['-110°', -110, 2.8, 3.1],
  ])('a recoil towards a target %s off and a second one: the heading turns back without a jump', (_, off, end, next) => {
    const target = [2 * Math.sin(off * DEG), 1.5, 2 * Math.cos(off * DEG)];
    const actions = [
      { clip: 'recoil', start: 0.4, end, target },
      { clip: 'recoil', start: next, end: next + 1.8 },
    ] as SyntheticOpts['actions'];
    const plan = synthetic({ actions, horizon: 9, acting: actingEnvelope(actions, 9, 1.75, 0.3) });
    expect(turning(plan).change).toBeLessThan(RATE_STEP_ACTING);
    expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
    expectClean(plan);
  });

  // regression: a foot that lifted in the instant it had landed was given a push-off of no time: its heel jumped 85 mm
  it('a walk that begins while the balance step still lands lifts that foot without a jump', () => {
    for (let start = 1.1; start < 1.25; start += 0.01) {
      const plan = synthetic(acted([{ clip: 'recoil', start, end: 3.3 }, { clip: 'walk', start: 1.35, speed: 1, path: [[0.6, 0, 2.5]] } as SyntheticOpts['actions'][number]]));
      for (const d of DRAWERS)
        for (const s of plan.stances)
          for (const t of [s.ho, s.to]) {
            const [a, b] = [t - 1e-6, t + 1e-6].map((x) => sampleAt(plan, x, d).feet[s.side].ankleTarget);
            expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 1000, `recoil at ${start.toFixed(2)}, ${s.kind}.${s.side} ${t.toFixed(3)}s`).toBeLessThan(0.1);
          }
    }
  });

  // regression: the push-off did not know that the recoil holds the hips 0.35 m back, and the heel had 60 ms to rise as far as it
  // asked (51°): 154 mm in one frame of 25 fps
  it('no heel snaps off the floor before a turn step that begins during a recoil, on either body', () => {
    const steps = new Set<string>();
    for (const off of [-150, -110, -75, 75, 110, 150])
      for (let start = 1.9; start < 2.6; start += 0.1) {
        const actions = [
          { clip: 'turn', start: 0.3, target: [2 * Math.sin(off * DEG), 1.5, 2 * Math.cos(off * DEG)] },
          { clip: 'recoil', start, end: start + 1.7 },
          { clip: 'point', start: start + 2.2, end: start + 4.7, target: [0, 1.5, 2] },
        ] as SyntheticOpts['actions'];
        const plan = synthetic({ actions, horizon: 9, acting: actingEnvelope(actions, 9, 1.75, 0.3) });
        for (const d of DRAWERS)
          for (const r of heelRiseSpeeds(plan, d)) {
            steps.add(r.step);
            expect(r.speed, `${off}°, recoil at ${start.toFixed(1)}s, ${d} ${r.step} at ${r.at.toFixed(2)}s`).toBeLessThan(STEP_HEEL_SPEED);
          }
      }
    expect([...steps]).toEqual(expect.arrayContaining(['turn->balance.R', 'balance->turn.R']));
  });

  // the push-off that brings a hip nearer to its foot is capped by the time the heel has to rise (highestHeel): without the
  // cap the heel of the balance foot rose at 4.7 m/s here, and no other test noticed
  it('the heel that rises for the reach of the leg does not snap off the floor either', () => {
    const actions = [
      { clip: 'walk', start: 0.655, speed: 1, path: [[-1.2724, 0, 1.45106]] },
      { clip: 'recoil', start: 2.4544, end: 3.6607 },
      { clip: 'turn', start: 4.1584, target: [0.60286, 1.5, -1.90698] },
      { clip: 'turn', start: 5.1994, target: [1.45508, 1.5, 1.37213] },
    ] as SyntheticOpts['actions'];
    const plan = synthetic({ actions, horizon: 14, acting: actingEnvelope(actions, 14, 1.75, 0.3) });
    for (const d of DRAWERS) for (const r of heelRiseSpeeds(plan, d)) if (/->(balance|turn)/.test(r.step)) expect(r.speed, `${d} ${r.step} at ${r.at.toFixed(2)}s`).toBeLessThan(STEP_HEEL_SPEED);
  });

  // regression: the clips of the hands and the head are those of a standing body, and took the hips along
  it.each(['press', 'reach', 'type', 'point', 'look', 'look-around', 'examine', 'startle'] as const)('a crouching character stays down while it does something else: %s', (clip) => {
    const crouch = { clip: 'crouch-inspect', start: 0.2, end: 3.2 } as SyntheticOpts['actions'][number];
    const alone = synthetic(acted([crouch]));
    const both = synthetic(acted([crouch, { clip, start: 1.2, end: 2.6, target: [0, 0.5, 0.55] } as SyntheticOpts['actions'][number]]));
    for (const d of DRAWERS) for (let t = 0.6; t < 2.8; t += 0.1) expect(sampleAt(both, t, d).pelvis.offset[1], `${d} ${t.toFixed(1)}s`).toBeCloseTo(sampleAt(alone, t, d).pelvis.offset[1], 3);
  });

  // regression: the body turned to its target about the root, and pulled the knee it rests on up to 15 mm over the floor
  it.each([
    ['ahead', 0.05, 0.55],
    ['to the left', 0.4, 0.4],
    ['to the right', -0.4, 0.4],
    ['far to the right', -0.6, -0.1],
  ])('a kneeling character keeps its knee where it is while a hand reaches %s', (_, x, z) => {
    const actions = [
      { clip: 'kneel', start: 0.3, end: 4 },
      { clip: 'press', start: 1.2, end: 2.8, target: [x, 0.6, z] },
    ] as SyntheticOpts['actions'];
    const plan = synthetic({ ...acted(actions), horizon: 7 });
    for (const d of DRAWERS) {
      const knees: V3[] = [];
      for (let t = 0.75; t <= 3.55; t += 0.05) knees.push(planSample(plan, t, 0, d).feet.R.joints.knee);
      expect(Math.max(...knees.map((k) => Math.hypot(k[0] - knees[0][0], k[1] - knees[0][1], k[2] - knees[0][2]) * 1000)), `${d}, mm`).toBeLessThan(0.5);
    }
    expectClean(plan);
  });

  it('a walk out of a recoil begins with the foot that stands behind', () => {
    for (const side of [1, -1]) {
      const plan = synthetic(acted([{ clip: 'recoil', start: 0.5, end: 2.2 }, { clip: 'walk', start: 2.1, speed: 1, path: [[0.8 * side, 0, 2.5]] } as SyntheticOpts['actions'][number]]));
      expect(plan.stances.find((s) => s.kind === 'start')!.side).toBe('R');
      expect(plan.issues.map((i) => i.code).filter((c) => c !== 'arrival-shift')).toEqual([]);
      expectClean(plan);
    }
  });

  it('without floor behind the character it is reported, never silent, and the feet stay', () => {
    const plan = synthetic(acted([{ clip: 'recoil', start: 1 }], { floor: (_x, z) => ({ y: z < -0.3 ? null : 0, level: 'floor', single: true }) }));
    expect(plan.issues.map((i) => i.code)).toEqual(['no-balance']);
    expect(plan.stances).toHaveLength(2);
  });
});

/** The knee joint of a drawer's leg at t, as both renderers solve it, and the dorsiflexion of its ankle (°). */
function legAt(plan: CharacterPlan, t: number, d: Drawer, side: 'L' | 'R') {
  const { s, hips } = stanceAt(plan, t, d);
  const g = plan.drawers[d];
  const foot = s.feet[side];
  const [x, y, z, w] = foot.sole.quat;
  const f: V3 = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
  const yaw = Math.atan2(f[0], f[2]);
  const knee = kneeOf(hipJoints(hips, s.heading, s.pelvis.yaw, s.pelvis.list, g.leg.hipHalfWidth)[side], foot.ankleTarget, yaw, g.leg.thigh, g.leg.shin);
  const u = [0, 1, 2].map((i) => knee[i] - foot.ankleTarget[i]);
  const pitch = Math.atan2(f[1], Math.hypot(f[0], f[2])) / DEG;
  return { knee, pitch, bend: Math.atan2(u[0] * Math.sin(yaw) + u[2] * Math.cos(yaw), u[1]) / DEG + pitch, foot };
}

describe('a swinging foot', () => {
  // regression: the clearance lifted the origin of the sole, not the foot: with the heel up it was spent on the toe that
  // hangs below, and the lowest point stayed 0.1 to 0.4 mm over the floor for the whole step
  it('its lowest point is as high as the clearance bump says, in every step of every kind, on both drawers', () => {
    const cases: Record<string, SyntheticOpts['actions']> = {
      kneel: [{ clip: 'kneel', start: 0.5, end: 4 }],
      recoil: [{ clip: 'recoil', start: 0.5, end: 3 }],
      'a turn and a walk': [{ clip: 'walk', start: 0.7, speed: 1.3, path: [[2.57, 0, -1.55]] }],
      'a slow walk round a corner': [
        {
          clip: 'walk',
          start: 0.2,
          speed: 0.6,
          path: [
            [0, 0, 1.6],
            [1.6, 0, 1.6],
          ],
        },
      ],
    };
    const kinds = new Set<string>();
    for (const [name, actions] of Object.entries(cases)) {
      const p = synthetic({ actions, horizon: 7, acting: actingEnvelope(actions, 7, 1.75, 0.3) });
      // (notes about the walk's timing and path, not about its feet)
      expect(p.issues.filter((i) => !['arrival-shift', 'corner-cut'].includes(i.code))).toEqual([]);
      for (const d of DRAWERS)
        for (const st of p.stances) {
          const nx = st.next === null ? null : p.stances[st.next];
          if (!nx || nx.hs > 7) continue;
          kinds.add(nx.kind);
          for (let t = st.to + GRID_DT; t < nx.hs - 1e-6; t += GRID_DT) {
            const pose = sampleAt(p, t, d).feet[st.side];
            if (pose.phase !== 'swing') continue;
            const u = (t - st.to) / (nx.hs - st.to);
            const low = Math.min(...footOutline(pose, p.drawers[d].foot).map((v) => v[1]));
            expect(low - nx.swing!.clearance * 16 * u ** 2 * (1 - u) ** 2, `${name}, ${d}, onto ${nx.kind} ${st.side} at ${t.toFixed(3)} s`).toBeGreaterThan(-1e-9);
          }
        }
    }
    expect([...kinds].sort()).toEqual(expect.arrayContaining(['balance', 'closing', 'kneel', 'turn', 'walk']));
  });
});

describe('kneeling and crouching', () => {
  // the measured legs and feet of the identities (measurements.json), and the procedural body
  const bodies = ['procedural', 'researcher-hb04', 'operator-ops11', 'security-sec02'];
  const plan = (body: string, actions: SyntheticOpts['actions'], horizon = 6): CharacterPlan => {
    const def = characters[body];
    const height = def?.height ?? 1.75;
    const identity = def && measuredLegFor(def)!;
    return synthetic({ actions, height, horizon, identity, acting: actingEnvelope(actions, horizon, height, 0.3) });
  };
  /**
   * How far (mm) the drawn sole of a standing body is off the floor by itself (measurements.json): ball and tip stand up to
   * 0.2 mm over the heel, and the right boot of the operator and of the security officer 0.29 and 0.41 mm over the left one.
   */
  const soleOf = (p: CharacterPlan) => 0.25 + 1000 * Math.max(...DRAWERS.flatMap((d) => Object.values(p.drawers[d].foot.sole!).flatMap((s) => [...s.heel, ...s.foot, ...s.toe].map((v) => v[1]))));
  const KNEEL: SyntheticOpts['actions'] = [{ clip: 'kneel', start: 0.5, end: 4 }];
  const CROUCH: SyntheticOpts['actions'] = [{ clip: 'crouch-inspect', start: 0.5, end: 4 }];

  // regression: both soles stayed flat and side by side, the knee joint 0.28 m over the floor and both ankles bent by 62°
  it.each(bodies)('%s kneels: the rear foot steps back onto its toes, its knee rests on the floor, the front foot stays flat', (body) => {
    const p = plan(body, KNEEL);
    expect(p.issues).toEqual([]);
    expect(p.stances.map((s) => `${s.kind} ${s.side}${s.contact === 'toes' ? ' toes' : ''}`)).toEqual(['stand L', 'stand R', 'kneel R toes', 'balance R']);
    expect(p.stances[2].reason).toBe('kneel-transition');
    for (const d of DRAWERS) {
      const floorKnee = p.drawers[d].leg.knee;
      for (let t = 1; t <= 3.5; t += 0.05) {
        const rear = legAt(p, t, d, 'R');
        const front = legAt(p, t, d, 'L');
        expect(Math.abs(rear.knee[1] - floorKnee), `${d} knee ${t.toFixed(2)}s`).toBeLessThan(0.005);
        expect(rear.pitch).toBeLessThan(-45);
        expect(rear.foot.toe / DEG).toBeCloseTo(-rear.pitch, 3);
        expect(front.pitch).toBeCloseTo(0, 6);
        expect(front.bend).toBeLessThan(MAX_DORSIFLEXION);
      }
      // on the way down and up the knee never goes through the floor
      for (let t = 0; t <= 6; t += GRID_DT) expect(legAt(p, t, d, 'R').knee[1], `${d} ${t.toFixed(2)}s`).toBeGreaterThan(floorKnee - 0.002);
    }
    expectClean(p, soleOf(p));
  });

  // regression: the heels rose as far as the ankles needed 0.4 s into the crouch; the body turned on, to 20° over the feet
  // that hold, and bent the ankle on the far side by 37.4 to 37.9°
  it.each(bodies)('%s crouches with a target at the side: no ankle bends beyond its limit while the body turns', (body) => {
    for (const x of [-1.5, 1.5])
      for (const end of [4, undefined]) {
        const p = plan(body, [{ clip: 'crouch-inspect', start: 0.5, end, target: [x, 0.1, 0.3] }]);
        let most = 0;
        for (const d of DRAWERS) for (const side of ['L', 'R'] as const) for (let t = 0; t <= 6; t += 1 / 60) most = Math.max(most, legAt(p, t, d, side).bend);
        expect(most, `target at ${x}, end ${end}`).toBeLessThanOrEqual(MAX_DORSIFLEXION);
        // no higher than the ankles need: the heel raise is one for both drawers
        expect(most, `target at ${x}, end ${end}`).toBeGreaterThan(MAX_DORSIFLEXION - 1);
      }
  });

  it.each(bodies)('%s crouches: both heels rise so that no ankle bends beyond its limit, and come down again', (body) => {
    const p = plan(body, CROUCH);
    expect(p.issues).toEqual([]);
    expect(p.stances).toHaveLength(2);
    for (const d of DRAWERS)
      for (const side of ['L', 'R'] as const) {
        for (let t = 0; t <= 6; t += 1 / 60) expect(legAt(p, t, d, side).bend, `${d} ${side} ${t.toFixed(2)}s`).toBeLessThan(MAX_DORSIFLEXION + 1);
        expect(legAt(p, 2, d, side).pitch).toBeLessThan(-10);
        expect(legAt(p, 0.5, d, side).pitch).toBeCloseTo(0, 6);
        expect(legAt(p, 4.01, d, side).pitch).toBeCloseTo(0, 6);
      }
    // the schedule lists the points that hold: the heel is off the floor on purpose while it is up
    const raised = contactSchedule(p).windows.filter((w) => w.t0 <= 2 && w.t1 > 2);
    expect(raised.map((w) => w.active)).toEqual([
      ['ball', 'tip'],
      ['ball', 'tip'],
    ]);
    expectClean(p, soleOf(p));
  });

  // regression: at the instant a heel begins to rise the plan still said heel and ball while its own schedule said ball and tip.
  // A frame on that instant (a crouch that starts on a whole second) had no planned tip, and the check refused the shot
  it.each(bodies)('%s steps up to a thing in two steps and crouches: the plan and its schedule agree on the points that hold, at every boundary', (body) => {
    const p = plan(body, [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, 0.5]] } as SyntheticOpts['actions'][number], { clip: 'crouch-inspect', start: 4, end: 6 }], 9);
    // a foot that made the first step of the walk crouches: flat, it holds by the heel and the ball only
    expect(p.stances.filter((s) => s.raise).map((s) => s.kind)).toEqual(['start', 'closing']);
    const windows = contactSchedule(p).windows;
    for (const d of DRAWERS)
      for (const w of windows)
        for (const t of [w.t0, w.t1]) {
          // where two windows meet the later one counts, and a contact before a swing
          const held = windows.filter((x) => x.side === w.side && t >= x.t0 && t <= x.t1 && x.active.length).at(-1);
          if (held) expect(Object.keys(sampleAt(p, t, d).feet[w.side].planned).sort(), `${d} ${w.side} ${t}s ${held.kind}`).toEqual([...held.active].sort());
        }
    // a frame falls on the instant: 4 s at 24, 25, 30 and 60 fps
    for (const d of DRAWERS)
      for (const fps of [24, 25, 30, 60]) {
        const r = measureFootContact({ samples: planSamples(p, fps, d), schedules: { [p.cast]: contactSchedule(p) }, floor: () => 0, fps, resample: (t) => [planSample(p, t, -1, d)] });
        expect(r.unmeasured, `${d} ${fps} fps`).toEqual(unmeasuredBody(p, d));
        expect(r.pass, `${d} ${fps} fps`).toBe(!r.unmeasured.length);
      }
  });

  // regression: the heel of a foot that stands on its toes until it lifts was down again at the instant it lifts: the foot lay
  // flat for that instant (heel 0.21 m lower), and in the picture when a frame fell on it
  it.each(bodies)('%s: no foot is elsewhere at the instant a phase begins or ends than just before and just after it', (body) => {
    const cases: Record<string, SyntheticOpts['actions']> = {
      'kneel, walk': [{ clip: 'kneel', start: 0.5, end: 4 }, { clip: 'walk', start: 4.4, speed: 1.1, path: [[1, 0, 1.5]] } as SyntheticOpts['actions'][number]],
      'recoil, kneel': [
        { clip: 'recoil', start: 0.4, end: 1.3 },
        { clip: 'kneel', start: 1, end: 3.6 },
        { clip: 'turn', start: 6, target: [2, 1.5, -1] },
      ],
      'walk, crouch': [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, 0.5]] } as SyntheticOpts['actions'][number], { clip: 'crouch-inspect', start: 4, end: 6 }],
    };
    const checked = new Set<string>();
    for (const [name, actions] of Object.entries(cases)) {
      const p = plan(body, actions, 9);
      for (const d of DRAWERS)
        for (const st of p.stances)
          for (const [at, t] of Object.entries({
            hs: st.hs,
            ff: st.ff,
            ho: st.ho,
            to: st.to,
            ...Object.fromEntries(
              (st.raise ?? []).flatMap((r) => [
                ['t0', r.t0],
                ['t1', r.t1],
                ['t2', r.t2],
                ['t3', r.t3],
              ]),
            ),
          })) {
            if (t < 1e-3 || t > 9 - 1e-3) continue;
            checked.add(`${st.contact === 'toes' ? 'toes' : st.kind} ${at}`);
            const points = (x: number) => {
              const f = footPointsOf(sampleAt(p, x, d).feet[st.side], p.drawers[d].foot);
              return [f.heel, f.ball, f.tip, f.ankle];
            };
            const [before, there, after] = [t - 1e-6, t, t + 1e-6].map(points);
            const off = Math.max(...there.flatMap((v, k) => [before, after].map((o) => 1000 * Math.hypot(v[0] - o[k][0], v[1] - o[k][1], v[2] - o[k][2]))));
            expect(off, `${name}, ${d}, ${st.side} ${st.kind} ${at} ${t} s (mm)`).toBeLessThan(0.01);
          }
    }
    expect([...checked]).toEqual(expect.arrayContaining(['toes t3', 'toes to', 'walk ho', 'closing t0', 'closing t3', 'balance to', 'turn ho']));
  });

  // the heel still came up as the knee touched the floor and took it along: 4 to 10 mm in these plans, up to 1.3 mm with the acting of a shot
  it('the knee stays where it comes down, from its first moment on the floor, whatever the figure did before', () => {
    const rnd = prng(4301);
    const slid: string[] = [];
    for (let i = 0; i < 24; i++) {
      const [speed, wait, height, deg] = [0.5 + 0.8 * rnd(), 0.6 * rnd(), 1.55 + 0.4 * rnd(), 120 * rnd() - 60];
      const before = (
        [
          [],
          [{ clip: 'walk', start: 0.4, speed, path: [[0, 0, 1.5]] }],
          [{ clip: 'recoil', start: 0.5, end: 1.6 }],
          [{ clip: 'stare', start: 0.5, end: 2.5, target: [1.4 - speed, 1.3, 1.5] }],
        ] as unknown as SyntheticOpts['actions'][]
      )[i % 4];
      const z = i % 4 === 1 ? 1.5 : 0;
      const start = (i % 4 === 1 ? 1.1 + 1.5 / speed : 2.5) + wait;
      const p = synthetic({
        height,
        actions: [...before, { clip: 'kneel', start, end: start + 2.6, target: [1.5 * Math.sin(deg * DEG), 0.6, z + 1.5 * Math.cos(deg * DEG)] }] as SyntheticOpts['actions'],
        horizon: start + 5,
      });
      expect(p.issues.filter((x) => !['turn-slow', 'arrival-shift'].includes(x.code))).toEqual([]);
      for (const d of DRAWERS) {
        const knee = (t: number) => planSample(p, t, 0, d).feet.R.joints.knee;
        const rest = knee(start + 1.6);
        let most = 0;
        for (let t = start + 0.3; t < start + 1.6; t += 1 / 960) {
          const k = knee(t);
          if (k[1] - rest[1] <= 0.0005) most = Math.max(most, Math.hypot(k[0] - rest[0], k[2] - rest[2]) * 1000);
          else if (t > start + 1) most = Infinity;
        }
        if (most > 1) slid.push(`${d}, ${before[0]?.clip ?? 'nothing'} before a kneel at ${start.toFixed(3)} s: ${most.toFixed(1)} mm`);
      }
    }
    expect(slid).toEqual([]);
  });

  it('a kneel or crouch that overlaps a walk is reported', () => {
    const walk = (start: number) => ({ clip: 'walk', start, speed: 1, path: [[0, 0, 2]] }) as SyntheticOpts['actions'][number];
    for (const clip of ['kneel', 'crouch-inspect'] as const) {
      expect(synthetic({ actions: [walk(0.5), { clip, start: 1.5, end: 6 }], horizon: 9 }).issues.map((i) => i.code)).toContain('acting-walk');
      expect(synthetic({ actions: [{ clip, start: 0.5, end: 4 }, walk(3)], horizon: 9 }).issues.map((i) => i.code)).toContain('acting-walk');
      expect(synthetic({ actions: [walk(0.5), { clip, start: 4, end: 6 }, walk(6.2)], horizon: 11 }).issues.map((i) => i.code)).not.toContain('acting-walk');
    }
  });

  it('the plan bends the knee where the renderers bend it (runtime/legs.ts)', () => {
    const p = plan(bodies[0], KNEEL);
    const g = p.drawers.procedural;
    for (const t of [0.3, 0.8, 0.95, 2, 3.8, 5])
      for (const side of ['L', 'R'] as const) {
        const { s, hips } = stanceAt(p, t, 'procedural');
        const at = hipJoints(hips, s.heading, s.pelvis.yaw, s.pelvis.list, g.leg.hipHalfWidth)[side];
        const j = { hip: new THREE.Object3D(), knee: new THREE.Object3D(), ankle: new THREE.Object3D(), toe: new THREE.Object3D() };
        const root = new THREE.Object3D();
        root.add(j.hip);
        j.hip.add(j.knee);
        j.knee.add(j.ankle);
        j.ankle.add(j.toe);
        j.hip.position.set(...at);
        j.knee.position.set(0, -g.leg.thigh, 0);
        j.ankle.position.set(0, -g.leg.shin, 0);
        solveLeg(j, g.leg.thigh, g.leg.shin, { ankleTarget: s.feet[side].ankleTarget, quat: s.feet[side].sole.quat, toe: s.feet[side].toe });
        const drawn = j.knee.getWorldPosition(new THREE.Vector3());
        const { knee } = legAt(p, t, 'procedural', side);
        expect(drawn.distanceTo(new THREE.Vector3(...knee)), `${side} ${t}s`).toBeLessThan(1e-6);
      }
  });
});

describe('one motion', () => {
  it('walk, stop, kneel, rise, walk, recoil, turn: speed, heading, hips and feet are continuous from the first frame to the last', () => {
    const actions = [
      { clip: 'walk', start: 0.4, speed: 1, path: [[0, 0, 2]] },
      { clip: 'kneel', start: 3.6, end: 6 },
      { clip: 'walk', start: 6.2, speed: 1.1, path: [[1.6, 0, 3]] },
      { clip: 'recoil', start: 10.5, end: 12.5 },
      { clip: 'turn', start: 13.2, target: [1.6, 1.5, 0] },
    ] as SyntheticOpts['actions'];
    const horizon = 17;
    const plan = synthetic({ actions, horizon, acting: actingEnvelope(actions, horizon, 1.75, 0.3) });
    expect(plan.issues.map((i) => i.code).filter((c) => !['arrival-shift', 'turn-slow'].includes(c))).toEqual([]);
    expect(new Set(plan.stances.map((s) => s.kind))).toEqual(new Set(['stand', 'start', 'walk', 'closing', 'kneel', 'balance', 'turn']));
    // each walk leaves from rest and comes to rest on a raised cosine: no step in the root's speed anywhere
    const root = (t: number) => rootAt(plan, t).position;
    const speed = (t: number) => Math.hypot(root(t + GRID_DT)[0] - root(t)[0], root(t + GRID_DT)[2] - root(t)[2]) / GRID_DT;
    let v = 0;
    for (let t = 0; t < horizon - 0.01; t += GRID_DT) {
      const next = speed(t);
      expect(Math.abs(next - v), `root speed at ${t.toFixed(2)}s`).toBeLessThan(0.03);
      v = next;
    }
    for (const w of plan.walks) expect(speed(w.tArrive + GRID_DT)).toBeLessThan(1e-3);
    expect(turning(plan).change).toBeLessThan(RATE_STEP);
    expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
    // the hips and the ankles: no change of velocity between two grid instants that a joint could not make
    for (const d of DRAWERS) {
      const track = (t: number) => {
        const { s, hips } = stanceAt(plan, t, d);
        return [hips, s.feet.L.ankleTarget, s.feet.R.ankleTarget];
      };
      let a = track(0);
      let b = track(GRID_DT);
      for (let k = 2; k * GRID_DT < horizon; k++) {
        const c = track(k * GRID_DT);
        c.forEach((p, i) => {
          const change = Math.hypot(...[0, 1, 2].map((x) => p[x] - 2 * b[i][x] + a[i][x])) / GRID_DT;
          expect(change, `${d} ${['hips', 'left ankle', 'right ankle'][i]} at ${(k * GRID_DT).toFixed(2)}s`).toBeLessThan(i === 0 ? 0.2 : 1.2);
        });
        a = b;
        b = c;
      }
    }
    expectClean(plan);
  });
});
