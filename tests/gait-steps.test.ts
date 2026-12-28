/**
 * Walks over steps (gait/flight.ts): a print on every tread of the drawn stairs, a swing that clears the edges, a pelvis
 * that climbs, and what is refused. The plans are measured with the six owner metrics on the floor table of the sets, which
 * tests/floor-parity.test.ts holds to the drawn stairs.
 */
import { describe, expect, it } from 'vitest';
import { measureFootContact, plannedSample, type ContactReport } from '../src/engines/character/contact-metrics.js';
import { MAX_DORSIFLEXION } from '../src/engines/character/gait/acting.js';
import { DEG, qRotate } from '../src/engines/character/gait/frame.js';
import { PLAN_STEPS, PLAN_WALK } from '../src/engines/character/gait/params.js';
import { hipJoints, kneeOf } from '../src/engines/character/gait/pelvis.js';
import { contactSchedule, footOutline, rootAt, sampleAt, type CharacterPlan, type Drawer, type FloorSampler, type Side, type V3 } from '../src/engines/character/gait/index.js';
import { characters, type CharacterDef } from '../src/engines/character/characters.js';
import { floorSampler } from '../src/engines/character/locomotion-shot.js';
import { FLOORS } from '../src/engines/render/library/floors.js';
import { planSample, planSamples, straight, synthetic, unmeasuredBody } from './helpers/gait-fixtures.js';

const DRAWERS: Drawer[] = ['procedural', 'identity'];
const FPS = 30;

function metrics(plan: CharacterPlan, d: Drawer, floor: FloorSampler): ContactReport {
  return measureFootContact({
    samples: planSamples(plan, FPS, d, plan.walks[plan.walks.length - 1].tArrive + 0.6),
    schedules: { [plan.cast]: contactSchedule(plan) },
    floor: (x, z) => floor(x, z).y,
    fps: FPS,
    resample: (t) => [planSample(plan, t, -1, d)],
  });
}

/**
 * The owner's limits hold on the plan's own feet with a wide margin (the renderers add their own part to it). The first
 * millimetre of a swing counts as drag: up to 0.9 mm of travel on a level floor, 2 mm over steps (limit 5 mm).
 */
function expectClean(plan: CharacterPlan, floor: FloorSampler, drawers: Drawer[] = DRAWERS): void {
  for (const d of drawers) {
    const r = metrics(plan, d, floor);
    const mm = { drift: r.drift.max, lift: r.lift.max, penetration: r.penetration.max, ikError: r.ikError.max, drag: r.drag.max };
    for (const [name, v] of Object.entries(mm)) expect(v, `${d} ${name}`).toBeLessThan({ penetration: 0.5, drag: 2.5 }[name] ?? 1e-3);
    expect(r.discontinuities, `${d} discontinuities`).toEqual([]);
    expect(r.lockLoss.unexplained, `${d} unexplained lock loss`).toEqual([]);
    expect(r.unmeasured).toEqual(unmeasuredBody(plan, d));
  }
}

/** What is wrong with a plan: every issue but a later arrival. */
const wrong = (plan: CharacterPlan) => plan.issues.filter((i) => i.code !== 'arrival-shift').map((i) => `${i.code}: ${i.detail}`);

/** One walk from `at` through `path`, on the floor of a set or on `floor`. */
function walk(at: V3, path: V3[], floor: FloorSampler, o: { height?: number; speed?: number; heading?: number; figure?: CharacterDef } = {}): CharacterPlan {
  const heading = o.heading ?? Math.atan2(path[0][0] - at[0], path[0][2] - at[2]);
  const body = o.figure ? { figure: o.figure } : { height: o.height ?? 1.75 };
  return synthetic({ at, ...body, actions: [{ clip: 'walk', start: 0, speed: (o.speed ?? 1) / (o.figure?.gait ?? 1), path }], floor, rotationY: heading, initialHeading: heading, horizon: 24 });
}

/** Steps along z: `n` risers of `dy`, the first at z = 0, `run` m apart. */
const flightOf =
  (n: number, dy: number, run: number): FloorSampler =>
  (_x, z) => {
    const y = z < 0 ? 0 : Math.min(n, Math.floor(z / run) + 1) * dy;
    return { y, level: `level ${y.toFixed(2)}`, single: true };
  };

const SETS: Array<[name: string, env: string, at: V3, path: V3[], risers: number]> = [
  ['off the platform of the laboratory (LX-12)', 'lab-interior', [0, 0.12, -1.5], [[0, 0, 1.2]], 1],
  ['onto the platform of the laboratory', 'lab-interior', [0, 0, 1.2], [[0, 0.12, -1.6]], 1],
  ['onto the tank plinth', 'biotech-lab', [0, 0, -4], [[0, 0.12, -6.4]], 1],
  ['down one tier of the control centre', 'control-center', [7.2, 0.7, 1.5], [[7.2, 0.35, -2.5]], 2],
  ['down both tiers of the control centre', 'control-center', [7.2, 0.7, 1.5], [[7.2, 0, -5.5]], 4],
  ['up both tiers of the control centre', 'control-center', [-7.2, 0, -5.6], [[-7.2, 0.7, 1.4]], 4],
  ['up to the telescope', 'observatory', [0, 0, 4.6], [[0, 0.6, 1.62]], 3],
  ['down from the telescope', 'observatory', [0, 0.6, 1.62], [[0, 0, 4.6]], 3],
  ['up the stairs of the research platform', 'research-platform', [-1.4, 0, -0.6], [[-1.4, 3.17, -7.45]], 18],
  ['down the stairs of the research platform', 'research-platform', [-1.4, 3.17, -7.45], [[-1.4, 0, -0.2]], 18],
];

describe('walks over the steps of the sets', () => {
  it.each(SETS)('%s: one print on every tread, inside the limits', { timeout: 120_000 }, (_name, env, at, path, risers) => {
    const floor = floorSampler(env);
    for (const height of risers > 4 ? [1.75] : [1.6, 1.75, 1.9]) {
      const plan = walk(at, path, floor, { height });
      expect(wrong(plan), `${height} m`).toEqual([]);
      const [w] = plan.walks;
      const to = path[path.length - 1];
      // one climb per riser, up to the level the path ends on
      expect(w.climb!.length).toBe(risers);
      expect(rootAt(plan, w.tArrive).position[1]).toBeCloseTo(to[1], 6);
      expect(w.climb!.reduce((s, c) => s + c.dy, 0)).toBeCloseTo(to[1] - at[1], 9);
      // one foot on every tread between the first level and the last (a landing takes more)
      const prints = plan.stances.map((s) => s.footprint);
      for (const { name, treads } of FLOORS[env].stairs ?? [])
        for (const [i, { y }] of treads.slice(0, -1).entries())
          if (y > Math.min(at[1], to[1]) && y < Math.max(at[1], to[1])) {
            const on = prints.filter((f) => f.level === `${name}, tread ${i + 1}`);
            expect(on).toHaveLength(1);
            expect(on[0].origin[1]).toBeCloseTo(y, 6);
          }
      // the legs reach it without crouching, and the walk keeps its cadence
      expect(Math.max(...DRAWERS.map((d) => plan.reach[d].maxDropFrac))).toBeLessThanOrEqual(PLAN_WALK.maxDropFrac + 1e-9);
      expect(w.cadenceScale).toBeGreaterThanOrEqual(PLAN_WALK.cadenceScale[0]);
      expect(w.cadenceScale).toBeLessThanOrEqual(PLAN_WALK.cadenceScale[1]);
      // (both drawers of these bodies are one geometry: one of them is measured at the other heights)
      expectClean(plan, floor, height === 1.75 && risers <= 4 ? DRAWERS : ['procedural']);
    }
  });

  it('a boot hangs over the edge of a tread that is shorter than it, and only what the tread holds bears', () => {
    const plan = walk([0, 0, 4.6], [[0, 0.6, 1.62]], floorSampler('observatory'));
    const onTreads = plan.stances.filter((s) => s.footprint.origin[1] > 0.1 && s.footprint.origin[1] < 0.5);
    expect(onTreads).toHaveLength(2);
    // going up the heel hangs back over the edge: the ball and the tip stand
    for (const s of onTreads) expect(s.support).toEqual({ heel: false, ball: true, tip: true });
    const windows = contactSchedule(plan).windows.filter((w) => w.onTread);
    expect(windows.length).toBeGreaterThan(0);
    for (const w of windows) expect(w.active).toEqual(['ball', 'tip']);
    // going down the tip hangs forward: the foot lands on its ball, then the heel comes down
    const down = walk([0, 0.6, 1.62], [[0, 0, 4.6]], floorSampler('observatory'));
    const landed = down.stances.filter((s) => s.footprint.origin[1] > 0.1 && s.footprint.origin[1] < 0.5);
    for (const s of landed) {
      expect(s.support!.ball).toBe(true);
      expect(s.raise![0].pitch).toBeCloseTo(PLAN_STEPS.landing.down.pitch * DEG, 9);
      const touch = sampleAt(down, s.hs + 1e-6, 'procedural').feet[s.side];
      expect(touch.contact).not.toContain('heel');
      const [onTread, off] = [s.raise![0].t3, s.ho];
      expect(off - onTread).toBeGreaterThan(0.05);
      const flat = sampleAt(down, (onTread + off) / 2, 'procedural').feet[s.side];
      expect(flat.contact).toContain('heel');
    }
  });

  /** A leg at t as both renderers solve it (degrees): how far the ankle is bent up, the shin against the sole; the knee, 0 straight; the thigh from the vertical. */
  const legOf = (plan: CharacterPlan, t: number, side: Side, d: Drawer = 'procedural'): { ankle: number; knee: number; thigh: number } => {
    const s = sampleAt(plan, t, d);
    const { leg } = plan.drawers[d];
    const [root, o] = [s.root, s.pelvis.offset];
    const hip = hipJoints([root[0] + o[0], root[1] + o[1], root[2] + o[2]], s.heading, s.pelvis.yaw, s.pelvis.list, leg.hipHalfWidth)[side];
    const { ankleTarget: a, sole } = s.feet[side];
    const ahead = qRotate(sole.quat, [0, 0, 1]);
    const up = qRotate(sole.quat, [0, 1, 0]);
    const yaw = Math.atan2(ahead[0], ahead[2]);
    const knee = kneeOf(hip, a, yaw, leg.thigh, leg.shin);
    const along = (from: V3, to: V3, v: V3) => (to[0] - from[0]) * v[0] + (to[1] - from[1]) * v[1] + (to[2] - from[2]) * v[2];
    const [forward, down]: V3[] = [
      [Math.sin(yaw), 0, Math.cos(yaw)],
      [0, -1, 0],
    ];
    const lean = (from: V3, to: V3) => Math.atan2(along(from, to, forward), along(from, to, down)) / DEG;
    return { ankle: Math.atan2(along(a, knee, ahead), along(a, knee, up)) / DEG, knee: lean(hip, knee) - lean(knee, a), thigh: lean(hip, knee) };
  };

  /** How far the ankles bend (degrees) of the legs that leave a level or have come to it: on the ground, and in the air to another one. */
  const bent = (plan: CharacterPlan, d: Drawer = 'procedural'): { planted: number; air: number } => {
    const got = { planted: 0, air: 0 };
    for (const [i, s] of plan.stances.entries()) {
      const next = s.next === null ? null : plan.stances[s.next];
      const before = plan.stances.find((x) => x.next === i);
      const leaves = next !== null && Math.abs(next.footprint.origin[1] - s.footprint.origin[1]) > 0.01;
      const landed = before !== undefined && Math.abs(before.footprint.origin[1] - s.footprint.origin[1]) > 0.01;
      if (leaves || landed) for (let t = Math.max(0, s.hs); t < Math.min(s.to, plan.walks[0].tArrive); t += 1 / 60) got.planted = Math.max(got.planted, legOf(plan, t, s.side, d).ankle);
      if (leaves) for (let t = s.to; t < next.hs; t += 1 / 60) got.air = Math.max(got.air, legOf(plan, t, s.side, d).ankle);
    }
    return got;
  };

  // regression: with the foot of a level walk the planted ankle bent by 34 to 39 degrees going up and 45 to 50 going down,
  // the one in the air by up to 55
  it('no ankle over steps bends further than people bend it', { timeout: 120_000 }, () => {
    // Lewis et al. 2015, J. Electromyogr. Kinesiol. 25:982: most dorsiflexion of a stance on steps of 200 by 255 mm, 30 people:
    // 18.5 ± 3.8 degrees going up, 30.6 ± 7.3 going down. Two standard deviations, and never more than this gait's own limit
    const most = { up: 18.5 + 2 * 3.8, down: Math.min(30.6 + 2 * 7.3, MAX_DORSIFLEXION) };
    for (const [name, env, at, path] of SETS.filter(([, , , , risers]) => risers <= 4))
      for (const height of [1.6, 1.75, 1.9]) {
        const plan = walk(at, path, floorSampler(env), { height });
        const way = path[0][1] > at[1] ? 'up' : 'down';
        const got = bent(plan);
        expect(got.planted, `${name}, ${height} m, planted`).toBeLessThan(most[way]);
        expect(got.air, `${name}, ${height} m, in the air`).toBeLessThan(most[way]);
      }
  });

  /** How far the legs that swing to another level are lifted (degrees): all of them, or those that leave the level the walk starts on (`first`) or not (`later`). */
  const lifted = (plan: CharacterPlan, which: 'all' | 'first' | 'later' = 'all', d: Drawer = 'procedural'): { thigh: number; knee: number } => {
    const got = { thigh: 0, knee: 0 };
    const level = plan.stances[0].footprint.origin[1];
    for (const s of plan.stances) {
      const next = s.next === null ? null : plan.stances[s.next];
      if (!next || Math.abs(next.footprint.origin[1] - s.footprint.origin[1]) < 0.01) continue;
      const first = !plan.stances.some((x) => x.hs < next.hs && Math.abs(x.footprint.origin[1] - level) > 0.01);
      if (which !== 'all' && first !== (which === 'first')) continue;
      for (let t = s.to; t < next.hs; t += 1 / 100) {
        const leg = legOf(plan, t, s.side, d);
        for (const k of ['thigh', 'knee'] as const) got[k] = Math.max(got[k], leg[k]);
      }
    }
    return got;
  };

  // regression: the foot kept its push-off pitch until the middle of the swing, with the toes hanging down further, and was over
  // its tread long before the hips: the thigh rose to 56 to 69 degrees and the knee bent by up to 110, a march down the steps
  it('a leg that swings down a step is lifted less than one that swings up, and no further than people lift it', { timeout: 120_000 }, () => {
    // Lewis et al. 2015 (the same people and steps): most flexion of the swinging hip 39.2 ± 6.9 degrees going down and 65.5 ± 9.9
    // going up, of the knee 93.7 ± 6.1 and 96.7 ± 14.2. Two standard deviations. (Of the thigh against the vertical, going down
    // steps of 162 mm: 22 to 41 degrees, median 31, 136 strides of ten people, Reznick et al. 2021, Sci. Data 8:282.)
    const most = { thigh: 39.2 + 2 * 6.9, knee: 93.7 + 2 * 6.1 };
    for (const [down, up] of [
      ['off the platform of the laboratory (LX-12)', 'onto the platform of the laboratory'],
      ['down both tiers of the control centre', 'up both tiers of the control centre'],
      ['down from the telescope', 'up to the telescope'],
    ])
      for (const height of [1.6, 1.75, 1.9]) {
        const [d, u] = [down, up].map((set) => {
          const [, env, at, path] = SETS.find(([name]) => name === set)!;
          return lifted(walk(at, path, floorSampler(env), { height }));
        });
        for (const k of ['thigh', 'knee'] as const) expect(d[k], `${down}, ${height} m, ${k}`).toBeLessThan(most[k]);
        expect(d.thigh, `${down}, ${height} m: thigh, against going up`).toBeLessThan(u.thigh);
      }
  });

  /**
   * Reznick et al. 2021, Sci. Data 8:282: ten people go up stairs. Most of a swing (degrees), onto the first step from the level floor and
   * further up: the thigh, hip flexion less the tilt of the pelvis, and the knee. Mean of the people and standard deviation.
   */
  const CLIMBED = [
    { riser: 0.097, tread: 0.315, first: { thigh: [45.3, 3.8], knee: [74.9, 5.1] }, later: { thigh: [42.5, 3.3], knee: [78.5, 5.9] } },
    { riser: 0.12, tread: 0.305, first: { thigh: [48.3, 4.0], knee: [76.3, 5.8] }, later: { thigh: [45.6, 4.0], knee: [81.7, 7.0] } },
    { riser: 0.146, tread: 0.295, first: { thigh: [52.1, 4.0], knee: [77.6, 7.6] }, later: { thigh: [48.9, 3.4], knee: [85.9, 7.1] } },
    { riser: 0.162, tread: 0.285, first: { thigh: [54.0, 5.3], knee: [80.1, 8.0] }, later: { thigh: [51.0, 4.1], knee: [88.7, 7.3] } },
  ];

  // regression: a leg that swings up was lifted alike whatever the step: the foot landed 24 degrees toe-down, rose no faster than it
  // went forward, and its toes hung down 40 degrees more in mid swing; the knee bent by 92 to 98 degrees over one step of 97 or 120 mm
  it('a leg that swings up a step is lifted as far as the step asks for, no further than people lift it', { timeout: 120_000 }, () => {
    /** Two standard deviations over the mean, of thigh and knee. */
    const most = (of: Record<'thigh' | 'knee', number[]>) => ({ thigh: of.thigh[0] + 2 * of.thigh[1], knee: of.knee[0] + 2 * of.knee[1] });
    const within = (got: Record<'thigh' | 'knee', number>, top: Record<'thigh' | 'knee', number>, name: string) => {
      for (const k of ['thigh', 'knee'] as const) expect(got[k], `${name}, ${k}`).toBeLessThan(top[k]);
    };
    for (const { riser, tread, first, later } of CLIMBED)
      for (const height of [1.6, 1.75, 1.9]) {
        const plan = walk([0, 0, -2.2], [[0, 4 * riser, 4 * tread + 2]], flightOf(4, riser, tread), { height });
        expect(wrong(plan)).toEqual([]);
        within(lifted(plan, 'first'), most(first), `flight of ${riser * 1000} mm, ${height} m, first step`);
        within(lifted(plan, 'later'), most(later), `flight of ${riser * 1000} mm, ${height} m`);
      }
    // the steps of the sets: one of 120 mm, four of 175 (against 162 mm), three of 200 mm (Lewis et al. 2015, above)
    for (const [set, top] of [
      ['onto the platform of the laboratory', most(CLIMBED[1].first)],
      ['onto the tank plinth', most(CLIMBED[1].first)],
      ['up both tiers of the control centre', most(CLIMBED[3].later)],
      ['up to the telescope', most({ thigh: [65.5, 9.9], knee: [96.7, 14.2] })],
    ] as const) {
      const [, env, at, path] = SETS.find(([name]) => name === set)!;
      for (const height of [1.6, 1.75, 1.9]) within(lifted(walk(at, path, floorSampler(env), { height })), top, `${set}, ${height} m`);
    }
  });

  /**
   * The tests above are walks of 1 m/s of three heights that start at one place. At other speeds, for the figures of the library and from
   * other places a leg is lifted and an ankle bends further: the largest values that were found (degrees; the second table of
   * docs/FOOT_CONTACT.md, "Steps"), and the walks that have them.
   */
  const LARGEST: Record<string, { thigh: number; knee: number; air: number; planted: number }> = {
    'lab-interior down': { thigh: 50, knee: 85, air: 34, planted: 31 },
    'control-center down': { thigh: 54, knee: 99, air: 37, planted: 33 },
    'observatory down': { thigh: 55, knee: 103, air: 37, planted: 36 },
    'lab-interior up': { thigh: 55, knee: 87, air: 27, planted: 21 },
    'control-center up': { thigh: 63, knee: 104, air: 26, planted: 31 },
    'observatory up': { thigh: 65, knee: 108, air: 30, planted: 29 },
  };
  it.each<[env: string, way: 'up' | 'down', of: 'thigh' | 'knee' | 'air' | 'planted', who: string | number, speed: number, at: V3, to: V3]>([
    ['lab-interior', 'down', 'thigh', 'mira-solberg', 1.45, [0, 0.12, -1.56], [0, 0, 1.3]],
    ['lab-interior', 'down', 'planted', 'mira-solberg', 1.45, [0, 0.12, -1.56], [0, 0, 1.3]],
    ['lab-interior', 'down', 'knee', 1.55, 1.442, [0, 0.12, -1.604], [0, 0, 0.841]],
    ['lab-interior', 'down', 'air', 1.6, 0.6, [0, 0.12, -1.5], [0, 0, 1.2]],
    ['control-center', 'down', 'thigh', 'ana-petrov', 1.375, [7.2, 0.7, 1.109], [7.2, 0.35, -2.508]],
    ['control-center', 'down', 'knee', 'researcher-hb04', 0.54, [7.2, 0.7, 0.476], [7.2, 0.35, -2.108]],
    ['control-center', 'down', 'air', 'security-sec02', 1, [7.2, 0.7, 1.5], [7.2, 0, -5.5]],
    ['observatory', 'down', 'thigh', 'researcher-hb04', 1.469, [0, 0.6, 1.507], [0, 0, 3.531]],
    ['observatory', 'down', 'thigh', 'researcher-hb04', 0.58, [0, 0.6, 1.396], [0, 0, 3.767]],
    ['observatory', 'down', 'air', 1.55, 0.502, [0, 0.6, 1.539], [0, 0, 4.45]],
    ['observatory', 'down', 'planted', 'operator-ops11', 0.512, [0, 0.6, 1.321], [0, 0, 3.44]],
    ['lab-interior', 'up', 'thigh', 'kaito-reyes', 0.728, [0, 0, 1.37], [0, 0.12, -1.354]],
    ['control-center', 'up', 'thigh', 'researcher-hb04', 0.65, [-7.2, 0, -5.6], [-7.2, 0.7, 1.4]],
    ['control-center', 'up', 'planted', 'kaito-reyes', 1.446, [7.2, 0, -5.223], [7.2, 0.35, -2.251]],
    ['observatory', 'up', 'knee', 1.55, 0.991, [0, 0, 3.523], [0, 0.6, 1.579]],
    ['observatory', 'up', 'planted', 'researcher-hb04', 0.983, [0, 0, 3.604], [0, 0.6, 1.503]],
  ])('%s, %s: the largest %s (%s at %d m/s) is the documented one', { timeout: 60_000 }, (env, way, of, who, speed, at, to) => {
    const figure = Object.values(characters).find((c) => c.id === who);
    if (typeof who === 'string') expect(figure).toBeDefined();
    const plan = walk(at, [to], floorSampler(env), { speed, ...(typeof who === 'number' ? { height: who } : { figure }) });
    expect(wrong(plan)).toEqual([]);
    const all = DRAWERS.map((d) => ({ ...lifted(plan, 'all', d), ...bent(plan, d) }));
    const most = LARGEST[`${env} ${way}`];
    for (const k of ['thigh', 'knee', 'air', 'planted'] as const) expect(Math.max(...all.map((a) => a[k])), k).toBeLessThan(most[k] + 0.5);
    // the document does not say more than there is either
    expect(Math.max(...all.map((a) => a[of]))).toBeGreaterThan(most[of] - 1.5);
    // people: the mean and two standard deviations of Lewis et al. 2015 for the ankle and the knee
    if (way === 'down') for (const a of all) expect([a.air < 45.2, a.planted < 45.2, a.knee < 105.9]).toEqual([true, true, true]);
  });

  it('the feet clear every edge by more than the drawn feet differ from the plan, 240 times a second', () => {
    const floor = floorSampler('control-center');
    for (const [at, to] of [
      [
        [7.2, 0.7, 1.5],
        [7.2, 0, -5.5],
      ],
      [
        [-7.2, 0, -5.6],
        [-7.2, 0.7, 1.4],
      ],
    ] as Array<[V3, V3]>) {
      const plan = walk(at, [to], floor);
      const w = plan.walks[0];
      let deepest = -Infinity;
      for (const d of DRAWERS)
        for (let t = 0; t <= w.tArrive + 0.5; t += 1 / 240)
          for (const f of Object.values(sampleAt(plan, t, d).feet)) for (const p of footOutline(f, plan.drawers[d].foot)) deepest = Math.max(deepest, floor(p[0], p[2]).y! - p[1]);
      expect(deepest).toBeLessThan(5e-4);
      // over an edge the foot moves later on the way up, and lands from above on the way down
      const over = plan.stances.filter((s) => s.swing && (s.swing.xzFrom !== undefined || s.swing.xzTo !== undefined));
      expect(over.length).toBeGreaterThan(0);
      for (const s of over) expect(to[1] > at[1] ? s.swing!.xzFrom : s.swing!.xzTo).toBeDefined();
    }
  });

  it('the pelvis climbs without a jump in height or speed, and never faster than the steps', () => {
    const plan = walk([-7.2, 0, -5.6], [[-7.2, 0.7, 1.4]], floorSampler('control-center'));
    const w = plan.walks[0];
    const y = Array.from({ length: Math.floor(w.tArrive * 240) }, (_, i) => rootAt(plan, i / 240).position[1]);
    const v = y.slice(1).map((q, i) => (q - y[i]) * 240);
    expect(Math.min(...v)).toBeGreaterThanOrEqual(-1e-9);
    // a step up of 175 mm in a tread's time, with the shape of a smoother step (at most 1.875 times its mean speed)
    expect(Math.max(...v)).toBeLessThan((0.175 / 0.45) * 1.875);
    const a = v.slice(1).map((q, i) => (q - v[i]) * 240);
    expect(Math.max(...a.map(Math.abs))).toBeLessThan(12);
  });

  it('a level walk has none of it: no climb, no timing of its swings, every sole whole', () => {
    const plan = straight(4, 1);
    expect(plan.walks[0].climb).toBeUndefined();
    for (const s of plan.stances) {
      expect(s.support).toBeUndefined();
      if (s.swing) expect([s.swing.xzFrom, s.swing.xzTo]).toEqual([undefined, undefined]);
    }
    expect(contactSchedule(plan).windows.some((w) => w.onTread)).toBe(false);
  });
});

describe('steps that are refused, each with its reason', () => {
  const up = flightOf(3, 0.17, 0.3);
  const said = (plan: CharacterPlan) => plan.issues.filter((i) => i.code === 'stairs').map((i) => i.detail);

  it('a riser higher than a step', () => {
    expect(said(walk([0, 0, -2], [[0, 0.35, 2]], flightOf(1, 0.35, 1)))).toEqual(['walk at 0s has a riser of 350 mm in its way (a step is at most 200 mm)']);
    expect(wrong(walk([0, 0, -2], [[0, 0.2, 2]], flightOf(1, 0.2, 1)))).toEqual([]);
  });

  it('treads that hold too little of the sole', () => {
    expect(said(walk([0, 0, -2], [[0, 0.51, 2]], flightOf(3, 0.17, 0.14)))[0]).toMatch(/^walk at 0s has a tread of 140 mm in its way: it holds \d+ % of the sole \(at least 60 %, and its ball\)$/);
  });

  it('steps crossed at an angle, or walked along', () => {
    // 20 degrees off straight up
    const at20: V3 = [2 * Math.tan(20 * DEG), 0.51, 2];
    expect(said(walk([-2 * Math.tan(20 * DEG), 0, -2], [at20], up))).toEqual(['walk at 0s crosses the steps at 20° from straight up or down (at most 15°)']);
    expect(wrong(walk([-2 * Math.tan(10 * DEG), 0, -2], [[2 * Math.tan(10 * DEG), 0.51, 2]], up))).toEqual([]);
    // along the edge of a step, one foot on it: it is not a flight, and the footprints say so
    expect(wrong(walk([-2, 0, 0.02], [[2, 0, 0.02]], (x, z) => up(x, z))).length).toBeGreaterThan(0);
  });

  // regression: the same words as for a walk along the steps, which says nothing of what to change
  it('a walk partly beside a flight: the width of the steps, and what the feet need', () => {
    const floor = floorSampler('control-center'); // steps 0.9 m wide with their side beams, x 6.75 to 7.65
    const across = /^walk at 0s leaves the width of the steps it goes over: they are 0\.87 m wide, and both feet have to stay on them \(0\.29 m\)$/;
    const said1 = (from: V3, to: V3) => said(walk(from, [to], floor));
    // off the flight at its side, on the way up and down; and one foot beside it all the way
    expect(said1([6.4, 0, -5], [7, 0.35, -2.4])).toEqual([expect.stringMatching(across)]);
    expect(said1([7, 0.35, -2.4], [6.4, 0, -5])).toEqual([expect.stringMatching(across)]);
    expect(said1([6.8, 0, -5], [6.8, 0.35, -2.4])).toEqual([expect.stringMatching(across)]);
    expect(said1([7.2, 0, -5], [7.2, 0.35, -2.4])).toEqual([]);
    // steps without sides: along them, one foot over an edge that the other never meets
    expect(said(walk([-0.6, 0, -0.35], [[0.6, 0, 0.35]], up)).join()).not.toMatch(/leaves the width/);
  });

  it('a walk that starts, ends or turns on the steps', () => {
    expect(said(walk([0, 0.17, 0.15], [[0, 0.51, 3]], up))).toEqual(['walk at 0s starts on the steps, or too close to them for a whole foot']);
    expect(said(walk([0, 0, -2], [[0, 0.34, 0.35]], up))).toEqual(['walk at 0s ends or turns on the steps, or too close to them for a whole foot']);
    // further on that tread the riser behind it is under the toes
    expect(wrong(walk([0, 0, -2], [[0, 0.34, 0.45]], up))[0]).toMatch(/^uneven-floor: footprint L at \(0\.10, 0\.45\) is partly inside a floor 170 mm higher/);
    const turn: V3[] = [
      [0, 0.34, 0.45],
      [2, 0.34, 0.45],
    ];
    expect(wrong(walk([0, 0, -2], turn, up)).join()).toMatch(/is partly inside a floor 170 mm higher|turns on the steps/);
  });

  it('steps up and down again without a place to stand', () => {
    const ridge: FloorSampler = (_x, z) => ({ y: z > 0 && z < 0.3 ? 0.15 : 0, level: 'ridge', single: true });
    expect(said(walk([0, 0, -2], [[0, 0, 2]], ridge))).toEqual(['walk at 0s goes up and down again over steps that leave no room to stand between them']);
  });
});

describe('the metrics on a tread that is shorter than the sole', () => {
  const floor = floorSampler('observatory');
  const plan = walk([0, 0, 4.6], [[0, 0.6, 1.62]], floor);
  const st = plan.stances.find((s) => Math.abs(s.footprint.origin[1] - 0.2) < 1e-6)!;
  const t = Math.round(((st.ff + st.ho) / 2) * FPS) / FPS;
  /** the frame in the middle of the stance on the first tread, its foot moved by (dy, dz) */
  const moved = (dy: number, dz = 0) => {
    const s = plannedSample(plan, t, Math.round(t * FPS), 'procedural');
    const f = s.feet[st.side];
    const by = (p: V3): V3 => [p[0], p[1] + dy, p[2] + dz];
    for (const k of ['heel', 'ball', 'tip', 'ankle', 'meshMin'] as const) f[k] = by(f[k]!);
    for (const k of ['heel', 'ball', 'toe'] as const) f.regionMin[k] = by(f.regionMin[k]!);
    f.sole = { heel: f.sole!.heel.map(by), foot: f.sole!.foot.map(by), toe: f.sole!.toe.map(by) };
    f.outline = f.outline!.map(by);
    return measureFootContact({ samples: [s], schedules: { [plan.cast]: contactSchedule(plan) }, floor: (x, z) => floor(x, z).y, fps: FPS });
  };

  it('the toes that hang over the edge on the way down are not lifted', () => {
    // regression (metrics 2.4.0): they were compared with the floor 200 mm below them
    const down = walk([0, 0.6, 1.62], [[0, 0, 4.6]], floor);
    const r = measureFootContact({
      samples: planSamples(down, FPS, 'procedural'),
      schedules: { [down.cast]: contactSchedule(down) },
      floor: (x, z) => floor(x, z).y,
      fps: FPS,
    });
    expect(r.lift.max).toBeLessThan(1e-3);
    expect(r.lockLoss.unexplained).toEqual([]);
    expect(moved(0).lift.max).toBeLessThan(1e-3);
    expect(moved(0).lockLoss.unexplained).toEqual([]);
  });

  it('a boot over its tread, in it or off its place is found as on any floor', () => {
    expect(moved(0.004).lift.max).toBeCloseTo(4, 3);
    expect(moved(0.004).lockLoss.unexplained.map((l) => l.kind)).toContain('lift');
    expect(moved(-0.003).penetration.max).toBeCloseTo(3, 3);
    expect(moved(0, 0.008).ikError.max).toBeCloseTo(8, 3);
  });
});
