/**
 * The planned walk stands up: the knees, the feet, the pelvis and the timing of steady steps inside the range of recorded walkers
 * (helpers/recorded-walkers.ts), and the laws that carry it (gait/params.ts, foot.ts, `leastDrop` in pelvis.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../src/core/paths.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { castCharacter } from '../src/engines/character/cast.js';
import { characters, type CharacterDef } from '../src/engines/character/characters.js';
import { heelRise, pitchLeft, swingShare } from '../src/engines/character/gait/foot.js';
import { DEG } from '../src/engines/character/gait/frame.js';
import { GRID_DT, sampleAt, type CharacterPlan, type Drawer, type V3 } from '../src/engines/character/gait/index.js';
import { SWING_SPEED } from '../src/engines/character/gait/params.js';
import { leastDrop } from '../src/engines/character/gait/pelvis.js';
import { measuredLegFor } from '../src/engines/character/measurements.js';
import { actingEnvelope } from '../src/engines/character/runtime/acting-pelvis.js';
import { straight, synthetic, type SyntheticOpts } from './helpers/gait-fixtures.js';
import { RECORDED_STANDING, RECORDED_WALKS, plannedLeg, steadySteps, type Recorded, type WalkMeasure, type WalkStep } from './helpers/recorded-walkers.js';

const DRAWERS: Drawer[] = ['procedural', 'identity'];
const operator = characters['operator-ops11'];
/** the synthetic body, its identity drawer on the measured legs and boots of the operator */
const BODY: Partial<SyntheticOpts> = { height: operator.height, identity: measuredLegFor(operator)! };

/** The walk that goes at a recorded speed between its start and its stop: its length, the speed a spec writes, the end of the shot. */
const WALKS: Record<number, [number, number, number]> = { 0.3: [3, 0.29, 13], 0.63: [3.9, 0.585, 11], 0.75: [6, 0.72, 12], 1: [7, 0.94, 11], 1.4: [7, 1.255, 9], 1.75: [7, 1.52, 8] };

/** The figures of the library, and the bodies generated for the two members of a cast: each on every leg that a renderer draws it on. */
const generated = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds/testbed-generated-body/project.json'), 'utf8')));
const FIGURES: Array<[string, CharacterDef, Drawer[]]> = [
  ...Object.values(characters).map((c): [string, CharacterDef, Drawer[]] => [c.id, c, c.cinematic ? DRAWERS : ['procedural']]),
  ...generated.cast.filter((m) => m.body).map((m): [string, CharacterDef, Drawer[]] => [`${m.character}, generated body`, castCharacter(generated, m.id)!, ['identity']]),
];

const range = (a: number, b: number, n = 40): number[] => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);
const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

/** What the recordings measure, of one step of the plan. */
function measured(plan: CharacterPlan, { side, at, length }: WalkStep, d: Drawer): Record<WalkMeasure, number> {
  const knee = (t: number) => plannedLeg(plan, t, side, d).knee;
  const pitch = (t: number) => plannedLeg(plan, t, side, d).pitch;
  const swing = range(at.lift, at.next).map(knee);
  const hips = range(at.land, at.next, 400)
    .map((t) => sampleAt(plan, t, d))
    .map((s) => s.root[1] + s.pelvis.offset[1]);
  // as the recorded cycles: 101 points from one landing to the next, differences on both sides of a point and at the ends on the one inside; on
  // the floor up to 60 % of the cycle
  const cycle = range(at.land, at.next, 100).map(knee);
  const part = (at.next - at.land) / 100;
  const rate = cycle.map((_, i) => {
    const [a, b] = [Math.max(0, i - 1), Math.min(100, i + 1)];
    return Math.abs(cycle[b] - cycle[a]) / ((b - a) * part);
  });
  /** the largest change of the knee's turn between two frames, wherever the frames fall */
  const turn = (fps: number) => Math.max(...range(at.land, at.next, 400).map((t) => Math.abs(knee(t - 1 / fps) - 2 * knee(t) + knee(t + 1 / fps))));
  const half = hips.slice(0, 201);
  return {
    land: knee(at.land),
    load: Math.max(...range(at.land, at.land + 0.3 * (at.next - at.land)).map(knee)),
    middle: knee((at.alone + at.other) / 2),
    least: Math.min(...range(at.alone, at.other).map(knee)),
    other: knee(at.other),
    lift: knee(at.lift),
    swing: Math.max(...swing),
    strike: pitch(at.land),
    heel: -pitch(at.other),
    off: -pitch(at.lift),
    swingAt: (100 * (at.lift - at.land + (swing.indexOf(Math.max(...swing)) / 40) * (at.next - at.lift))) / (at.next - at.land),
    top: half.indexOf(Math.max(...half)) / 4,
    rise: (Math.max(...hips) - Math.min(...hips)) * 1000,
    rate: Math.max(...rate),
    floorRate: Math.max(...rate.slice(0, 60)),
    turn60: turn(60),
    turn30: turn(30),
    step: length,
    cadence: 60 / (at.other - at.land),
    double: (at.lift - at.other) / (at.other - at.land),
  };
}

/** What of the steady steps of a plan no recorded walker did at that speed. */
function outside(plan: CharacterPlan, values: Partial<Record<WalkMeasure, Recorded>>, d: Drawer): string[] {
  const steps = steadySteps(plan);
  const got = steps.map((s) => measured(plan, s, d));
  const beyond = (Object.entries(values) as Array<[WalkMeasure, Recorded]>).flatMap(([k, r]) => {
    const v = median(got.map((g) => g[k]));
    return v >= r[0] && v <= r[4] ? [] : [`${k} ${v.toFixed(2)}, recorded ${r[0]} to ${r[4]}`];
  });
  // from its largest bend on the knee straightens in one go: it does not stop half way and bend again
  const again = steps.flatMap(({ side, at }) => {
    const swing = range(at.lift, at.next).map((t) => plannedLeg(plan, t, side, d).knee);
    const after = swing.slice(swing.indexOf(Math.max(...swing)));
    const bend = Math.max(...after.map((v, i) => v - Math.min(...after.slice(0, i + 1))));
    return bend < 0.5 ? [] : [`${side} bends again by ${bend.toFixed(2)} before it lands at ${at.next.toFixed(2)} s`];
  });
  return [...(steps.length > 1 ? [] : ['no steady steps']), ...beyond, ...again];
}

describe('steady steps lie inside the range of recorded walkers', () => {
  for (const { speed, values } of RECORDED_WALKS) {
    const [metres, written, horizon] = WALKS[speed];
    const plan = straight(metres, written, 0, { ...BODY, horizon });
    for (const d of DRAWERS)
      it(`${speed} m/s, ${d}`, () => {
        expect(Math.abs(plan.walks[0].cruise - speed)).toBeLessThan(0.02);
        expect(steadySteps(plan).length).toBeGreaterThan(2);
        expect(outside(plan, values, d)).toEqual([]);
      });
  }

  // the synthetic body is one of many: a longer boot, shorter legs or a wider hip move every number of the table
  it.each(FIGURES)('%s at every recorded speed', (_, figure, drawers) => {
    if (drawers.includes('identity')) expect(measuredLegFor(figure)).not.toBeNull();
    const off = RECORDED_WALKS.flatMap(({ speed, values }) => {
      const [metres, written, horizon] = WALKS[speed];
      const plan = straight(metres, written, 0, { figure, horizon });
      expect(Math.abs(plan.walks[0].cruise - speed)).toBeLessThan(0.02);
      return drawers.flatMap((d) => outside(plan, values, d).map((x) => `${speed} m/s, ${d}: ${x}`));
    });
    expect(off).toEqual([]);
  });

  it('both knees of every landing from the start over a corner to the stop, too', () => {
    // nobody recorded starts and corners: the range is that of people who walk straight on at 1 m/s
    const { land, other } = RECORDED_WALKS.find((w) => w.speed === 1)!.values;
    const path: V3[] = [
      [0, 0, 2.2],
      [1.8, 0, 2.2],
    ];
    const plan = synthetic({ actions: [{ clip: 'walk', start: 0.5, speed: 1, path }], horizon: 9, ...BODY });
    const steps = plan.stances.filter((s) => s.kind === 'start' || s.kind === 'walk' || s.kind === 'closing').sort((a, b) => a.hs - b.hs);
    expect(steps.length).toBeGreaterThan(6);
    for (const d of DRAWERS)
      for (const s of steps.filter((x) => x.hs > 0)) {
        expect(plannedLeg(plan, s.hs, s.side, d).knee, `front knee at ${s.hs.toFixed(2)} s, ${d}`).toBeLessThan(land![4]);
        expect(plannedLeg(plan, s.hs, s.side === 'L' ? 'R' : 'L', d).knee, `rear knee at ${s.hs.toFixed(2)} s, ${d}`).toBeLessThan(other![4]);
      }
  });

  it('no foot leaves the floor further on its toes than they bend', () => {
    // the measured boot with the shortest forefoot, at its fastest walk
    const security = characters['security-sec02'];
    const plan = straight(7, 1.55, 0, { height: security.height, identity: measuredLegFor(security)! });
    for (const s of plan.stances.filter((x) => x.next !== null))
      for (const d of DRAWERS) expect(-plannedLeg(plan, s.to - 1e-4, s.side, d).pitch, `${s.kind} at ${s.to.toFixed(2)} s, ${d}`).toBeLessThan(plan.drawers[d].foot.toeLimit / DEG + 0.01);
  });

  /** How a straight walk stops: its last whole step against the steady ones, how far the hips sink (mm), and how fast they move (m/s). */
  const stop = (plan: CharacterPlan) => {
    const prints = plan.stances.filter((s) => s.kind === 'walk' || s.kind === 'start' || s.kind === 'closing').sort((a, b) => a.hs - b.hs);
    const steps = prints.slice(1).map((s, k) => s.footprint.origin[2] - prints[k].footprint.origin[2]);
    const hips = (t: number) => ((s) => s.root[1] + s.pelvis.offset[1])(sampleAt(plan, t, 'procedural'));
    const down = range(prints[prints.length - 2].hs - 0.5, plan.walks[0].tArrive + 0.2);
    return {
      prints: prints.length,
      last: steps[steps.length - 2] / median(steps.slice(0, -2)),
      first: steps[0] / steps[1],
      // (against the longest one before it, where the walk changes its speed)
      longest: steps[steps.length - 2] / Math.max(...steps.slice(0, -2)),
      dip: (hips(0) - Math.min(...down.map(hips))) * 1000,
      speed: Math.max(...down.map((t) => Math.abs(hips(t + 0.01) - hips(t - 0.01)) / 0.02)),
    };
  };

  // regression: a slow walk took longer steps than its stop has room for. The step into the closing pair was up to 1.19 times as long as the
  // steady ones, the hips sank by up to 60 mm between the two feet, at up to 0.33 m/s
  it.each([0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75])('a walk at %d m/s does not end in a lunge', (speed) => {
    const bodies: Array<Partial<SyntheticOpts>> = [
      { height: 1.6 },
      { height: 1.75 },
      { height: 1.9 },
      { figure: operator },
      { figure: characters['teodor-vance'] },
      { figure: characters['researcher-hb04'] },
    ];
    for (const [i, body] of bodies.entries())
      for (const metres of [1.5, 1.75, 2.5, 3.25, 4, 5.75]) {
        const end = stop(straight(metres, speed, 0.3, { ...body, horizon: metres / speed + 6 }));
        const which = `${metres} m, body ${i}, ${end.prints} prints`;
        // (a walk of three steps has no steady one, and they are as long as its length makes them)
        const few = end.prints < 5;
        if (!few) expect(end.last, `last step, ${which}`).toBeLessThan(1.025);
        expect(end.dip, `dip (mm), ${which}`).toBeLessThan(few ? 46 : 33);
        expect(end.speed, `speed of the hips, ${which}`).toBeLessThan(few ? 0.26 : 0.175);
      }
  });

  // the lengths where the whole number of steps makes them longest: the largest values of 1 to 4.4 m, every 0.05 m, for 12 bodies
  it.each<[string, number, number, Partial<SyntheticOpts>]>([
    ['operator-hale', 0.65, 2.25, { figure: characters['operator-hale'] }],
    ['1.6 m tall', 0.7, 2.1, { height: 1.6 }],
    ['ilse-maren', 0.75, 2.3, { figure: characters['ilse-maren'] }],
    ['1.6 m tall', 0.75, 2.15, { height: 1.6 }],
    ['ana-petrov', 0.8, 2.3, { figure: characters['ana-petrov'] }],
    ['1.6 m tall', 0.8, 2.25, { height: 1.6 }],
  ])('the hardest stops of five footprints: %s at %d m/s over %d m', (_, speed, metres, body) => {
    const end = stop(straight(metres, speed / (body.figure?.gait ?? 1), 0.3, { ...body, horizon: metres / speed + 6 }));
    expect(end.prints).toBe(5);
    expect(end.last).toBeLessThan(speed < 0.7 ? 1 : 1.045);
    expect(end.dip).toBeLessThan(speed < 0.7 ? 30 : 45);
    expect(end.speed).toBeLessThan(speed < 0.7 ? 0.175 : 0.26);
  });

  // regression: a walk that gets faster on its way kept the slow cadence of its first speed up to its stop, which is timed for the last one: the
  // last step was up to 1.17 times as long as the ones before it, and the hips sank by 53 to 69 mm in it, at 0.33 to 0.42 m/s
  it.each<[string, number, number, number, number, Partial<SyntheticOpts>]>([
    ['1.84 m tall', 0.55, 0.9, 2, 1.4, { height: 1.84 }],
    ['1.84 m tall', 0.55, 0.9, 2, 2, { height: 1.84 }],
    ['1.84 m tall', 0.45, 0.8, 2, 2, { height: 1.84 }],
    ['1.84 m tall', 0.65, 0.8, 2, 1, { height: 1.84 }],
    ['1.6 m tall', 0.55, 0.8, 2, 1, { height: 1.6 }],
    ['1.84 m tall', 0.55, 1, 2, 2, { height: 1.84 }],
    ['operator-ops11', 0.55, 0.88, 1.4, 2, { figure: operator }],
    ['operator-ops11', 0.5, 0.88, 1.4, 2, { figure: operator }],
  ])('a walk that gets faster does not end in a lunge either: %s at %d, then %d m/s (%d m, %d m)', (_, slow, fast, first, then, body) => {
    const path: V3[] = [
      [0, 0, first],
      [0, 0, first + then],
    ];
    const plan = synthetic({ ...body, actions: [{ clip: 'walk', start: 0.3, speed: slow, path, pace: [{ from: 0, speed: fast }] }], horizon: first / slow + then / fast + 6 });
    const end = stop(plan);
    expect(end.longest).toBeLessThan(1.045);
    expect(end.dip).toBeLessThan(45);
    expect(end.speed).toBeLessThan(0.26);
  });

  // regression: nor does one that gets slower begin with the long steps of its last speed (1.14 and 1.17 times the next one)
  it.each([
    [1.4, 0.55, 1.4],
    [1.4, 0.65, 2],
  ])('a walk that gets slower starts as a walk of its first speed: %d, then %d m/s over %d m', (fast, slow, then) => {
    const path: V3[] = [
      [0, 0, 2],
      [0, 0, 2 + then],
    ];
    const plan = synthetic({ height: 1.84, actions: [{ clip: 'walk', start: 0.3, speed: fast, path, pace: [{ from: 0, speed: slow }] }], horizon: 2 / fast + then / slow + 6 });
    expect(stop(plan).first).toBeLessThan(1.035);
  });

  it('a standing knee is close to straight', () => {
    const plan = synthetic({ actions: [], horizon: 3, ...BODY });
    for (const d of DRAWERS)
      for (const side of ['L', 'R'] as const) {
        const { knee } = plannedLeg(plan, 1.5, side, d);
        // not locked, and in the middle 90 % of standing people
        expect(knee, `${d} ${side}`).toBeGreaterThan(5);
        expect(knee, `${d} ${side}`).toBeLessThan(RECORDED_STANDING[3]);
      }
  });
});

describe('a straight leg is not thrown forward', () => {
  const to = (deg: number): V3 => [2 * Math.sin(deg * DEG), 1.5, 2 * Math.cos(deg * DEG)];
  // the largest change of a knee's turn from one frame to the next (degrees, 30 fps); those of recorded walkers change by up to 24 (turn30)
  for (const [name, action, most] of [
    ['a turn', { clip: 'turn', start: 0.5, end: 4, target: to(90) }, 8],
    ['a turn about', { clip: 'turn', start: 0.5, end: 4, target: to(-150) }, 8],
    ['a kneel', { clip: 'kneel', start: 0.5, end: 3 }, 12],
    ['a crouch', { clip: 'crouch-inspect', start: 0.5, end: 3 }, 9],
    ['a recoil', { clip: 'recoil', start: 0.5, end: 3 }, 23],
  ] as Array<[string, NonNullable<SyntheticOpts['actions']>[number], number]>)
    it(`${name}: at most ${most} degrees`, () => {
      const horizon = 6;
      const plan = synthetic({ ...BODY, actions: [action], horizon, acting: actingEnvelope([action], horizon, operator.height, 0.3) });
      expect(plan.issues.filter((x) => x.code !== 'turn-slow')).toEqual([]);
      for (const d of DRAWERS)
        for (const side of ['L', 'R'] as const) {
          const knee = (t: number) => plannedLeg(plan, t, side, d).knee;
          const at = range(1 / 30, horizon - 1, (horizon - 1) * 120);
          const change = at.map((t) => Math.abs(knee(t + 1 / 30) - 2 * knee(t) + knee(t - 1 / 30)));
          const worst = Math.max(...change);
          expect(worst, `${d} ${side} at ${at[change.indexOf(worst)].toFixed(2)}s`).toBeLessThan(most);
        }
    });
});

it('a kneel and a crouch put the hips where they were before the legs stood straight', () => {
  // the acting of the arms and of the gaze was fitted to these postures; hung from the straighter legs, both were 13 mm higher (operator, 1.79 m)
  for (const [clip, height] of [
    ['kneel', { procedural: 0.4938, identity: 0.5082 }],
    ['crouch-inspect', { procedural: 0.5028, identity: 0.539 }],
  ] as Array<['kneel' | 'crouch-inspect', Record<Drawer, number>]>) {
    const actions: SyntheticOpts['actions'] = [{ clip, start: 0.5, end: 3 }];
    const plan = synthetic({ ...BODY, actions, horizon: 5, acting: actingEnvelope(actions, 5, operator.height, 0.3) });
    for (const d of DRAWERS) {
      const hips = sampleAt(plan, 2, d).pelvis.offset[1];
      expect(Math.abs(hips - height[d]), `${clip}, ${d}: the hips ${hips} m high`).toBeLessThan(0.002);
    }
  }
});

describe('the laws of the walk', () => {
  it('the least drop covers the excess and turns upward no faster than allowed', () => {
    // two legs that ask for a lower pelvis for a moment, one of them suddenly
    const rise = 4;
    const excess = range(0, 2, Math.round(2 / GRID_DT)).map((t) => (t > 0.6 && t < 0.7 ? 0.03 : 0.05 - 0.4 * Math.abs(t - 1.3)));
    const drop = leastDrop(
      excess,
      excess.map(() => rise),
    );
    drop.forEach((y, i) => {
      expect(y).toBeGreaterThanOrEqual(Math.max(0, excess[i]) - 1e-9);
      // the drop bends downward (the pelvis turns upward) by at most `rise`
      if (i > 0 && i < drop.length - 1) expect((2 * y - drop[i - 1] - drop[i + 1]) / GRID_DT ** 2).toBeLessThan(rise + 0.05);
    });
    expect(Math.max(...drop)).toBeLessThan(0.06);
  });

  it('a pelvis that rises fast into the reach of its legs is turned level no harder than 0.6 g', () => {
    // a clip that lifts the pelvis at 0.4 m/s (the end of a recoil) until the legs hold it back
    const excess = range(0, 2, Math.round(2 / GRID_DT)).map((t) => Math.min(0.06, 0.4 * (t - 1)));
    const drop = leastDrop(
      excess,
      excess.map(() => 4),
    );
    drop.forEach((y, i) => {
      expect(y).toBeGreaterThanOrEqual(Math.max(0, excess[i]) - 1e-9);
      if (i > 0 && i < drop.length - 1) expect((drop[i - 1] - 2 * y + drop[i + 1]) / GRID_DT ** 2).toBeLessThan(0.6 * 9.81);
    });
    expect(drop[0]).toBeLessThan(1e-3);
  });

  it('the toe joint, the heel and the turning foot go all their way, never back', () => {
    for (const f of [
      (u: number) => swingShare(u),
      (u: number) => swingShare(u, SWING_SPEED.first),
      (u: number) => 1 - pitchLeft(u),
      (u: number) => heelRise(u, 0.09),
      (u: number) => heelRise(u, 0.35),
    ]) {
      expect(f(0)).toBeCloseTo(0, 9);
      expect(f(1)).toBeCloseTo(1, 9);
      const way = range(0, 1).map(f);
      way.slice(1).forEach((x, i) => expect(x).toBeGreaterThanOrEqual(way[i]));
    }
  });
});
