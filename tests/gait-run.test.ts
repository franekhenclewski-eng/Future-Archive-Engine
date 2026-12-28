/**
 * The run of the plan (gait/run.ts): which steps run, their flights, the pelvis that falls and springs, the change from a walk
 * and back, what is refused, and the six owner metrics with a flight in them (contact-metrics.ts, `flights`). The numbers of the
 * running stride are held to the published data that PLAN_RUN (gait/params.ts) names.
 */
import { describe, expect, it } from 'vitest';
import { prng } from '../src/core/math.js';
import type { CharacterPlacement } from '../src/core/schema.js';
import { measureFootContact, summarize, type ContactReport, type FootContactSample } from '../src/engines/character/contact-metrics.js';
import { footContactIssues } from '../src/engines/character/contact-text.js';
import { characters } from '../src/engines/character/characters.js';
import { DEG } from '../src/engines/character/gait/frame.js';
import { hipJoints } from '../src/engines/character/gait/pelvis.js';
import { gaitChanges, runBob, runLimits, runStep } from '../src/engines/character/gait/run.js';
import {
  GRID_DT,
  PLAN_RUN,
  PLAN_WALK,
  contactSchedule,
  footstepEvents,
  rootAt,
  sampleAt,
  type CharacterPlan,
  type ContactSchedule,
  type Drawer,
  type FloorSampler,
  type Stance,
  type V3,
} from '../src/engines/character/gait/index.js';
import { floorSampler } from '../src/engines/character/locomotion-shot.js';
import { planSample, planSamples, synthetic, unmeasuredBody } from './helpers/gait-fixtures.js';

type Action = CharacterPlacement['actions'][number];
const DRAWERS: Drawer[] = ['procedural', 'identity'];
const HEIGHTS = [1.6, 1.75, 1.9];
const run = (path: Array<[number, number, number]>, speed = 2.5, extra: Partial<Action> = {}): Action => ({ clip: 'walk', start: 0.5, speed, path, gait: 'run', ...extra });
const plan = (actions: Action[], height = 1.75, floor?: FloorSampler): CharacterPlan => synthetic({ actions, height, horizon: 16, ...(floor ? { floor } : {}) });
/** 1.4 m/s, a run at 2.5 m/s and 1.4 m/s again, in one action, then a stop */
const there = (height = 1.75): CharacterPlan =>
  plan([{ clip: 'walk', start: 0.5, speed: 1.4, path: [[0, 0, 5], [0, 0, 14], [0, 0, 19]], pace: [{ from: 0, speed: 2.5, gait: 'run' }, { from: 1, speed: 1.4 }] }], height); // prettier-ignore

/** The stances of the walk itself, in the order of their landings. */
const steps = (p: CharacterPlan): Stance[] => p.stances.filter((s) => s.hs > p.walks[0].tGo && s.hs <= p.walks[0].tArrive);
/** Seconds from the moment the other foot leaves the floor to the landing of `s` (> 0: a flight). */
const airBefore = (p: CharacterPlan, k: number): number => steps(p)[k].hs - (k > 0 ? steps(p)[k - 1].to : -Infinity);

function measured(
  p: CharacterPlan,
  d: Drawer,
  edit: { schedule?: (s: ContactSchedule) => ContactSchedule; samples?: (s: FootContactSample[]) => FootContactSample[]; resample?: false } = {},
): ContactReport {
  const schedule = contactSchedule(p);
  const samples = planSamples(p, 60, d, p.walks[p.walks.length - 1].tArrive + 0.6);
  return measureFootContact({
    samples: edit.samples ? edit.samples(samples) : samples,
    schedules: { [p.cast]: edit.schedule ? edit.schedule(schedule) : schedule },
    floor: () => 0,
    fps: 60,
    ...(edit.resample === false ? {} : { resample: (t: number) => (edit.samples ? edit.samples([planSample(p, t, -1, d)]) : [planSample(p, t, -1, d)]) }),
  });
}

function expectClean(p: CharacterPlan): void {
  for (const d of DRAWERS) {
    const r = measured(p, d);
    const mm = { drift: r.drift.max, lift: r.lift.max, penetration: r.penetration.max, ikError: r.ikError.max, drag: r.drag.max };
    for (const [name, v] of Object.entries(mm)) expect(v, `${d} ${name}`).toBeLessThan(name === 'drag' ? 2.5 : 1e-3);
    expect(r.discontinuities, `${d} discontinuities`).toEqual([]);
    expect(r.lockLoss.unexplained, `${d} unexplained lock loss`).toEqual([]);
    expect(r.flights.faults, `${d} flights`).toEqual([]);
    expect(r.unmeasured).toEqual(unmeasuredBody(p, d));
  }
}

/** Height of the pelvis (m) at t. */
function pelvisY(p: CharacterPlan, t: number, d: Drawer = 'procedural'): number {
  const s = sampleAt(p, t, d);
  return s.root[1] + s.pelvis.offset[1];
}

/** Knee bend (degrees, 0 straight) of `side` at t. */
function knee(p: CharacterPlan, side: 'L' | 'R', t: number): number {
  const s = sampleAt(p, t, 'procedural');
  const { leg } = p.drawers.procedural;
  const at = s.root.map((v, i) => v + s.pelvis.offset[i]) as [number, number, number];
  const hip = hipJoints(at, s.heading, s.pelvis.yaw, s.pelvis.list, leg.hipHalfWidth)[side];
  const a = s.feet[side].ankleTarget;
  const D = Math.min(leg.thigh + leg.shin, Math.hypot(hip[0] - a[0], hip[1] - a[1], hip[2] - a[2]));
  return 180 - Math.acos((leg.thigh ** 2 + leg.shin ** 2 - D ** 2) / (2 * leg.thigh * leg.shin)) / DEG;
}

describe('the steps of a run', () => {
  it.each(HEIGHTS)('starts and stops with walking steps, and every step between them has a flight (height %f m)', (height) => {
    const p = plan([run([[0, 0, 14]])], height);
    expect(p.issues).toEqual([]);
    const s = steps(p);
    const kinds = s.map((x) => x.kind).join(' ');
    expect(kinds).toMatch(/^start( walk)*( run){8,}( walk)+ closing closing$/);
    s.forEach((x, k) => {
      if (k === 0) return;
      const air = airBefore(p, k);
      // a flight before every running step, both feet down before every other one: never neither
      if (x.kind === 'run') expect(air).toBeGreaterThan(0.02);
      else expect(air).toBeLessThan(-0.01);
    });
    // the planned flights are those, and nothing else
    const flights = p.walks[0].run!.flights;
    expect(flights).toEqual(s.flatMap((x, k) => (x.kind === 'run' ? [[expect.closeTo(s[k - 1].to, 9), expect.closeTo(x.hs, 9)]] : [])));
    // at rest one does not take off: the first step and the last two are walked
    expect(p.walks[0].run!.changes.map((c) => c.to)).toEqual(['run', 'walk']);
  });

  it('changes its gait at the speed at which people do, where a walk speeds up to a run and slows down again', () => {
    const p = there();
    expect(p.issues).toEqual([]);
    const s = steps(p);
    const first = s.findIndex((x) => x.kind === 'run');
    const last = s.length - 1 - [...s].reverse().findIndex((x) => x.kind === 'run');
    // 1.93 ± 0.14 m/s into the run and 1.85 ± 0.10 m/s out of it (PMC3778697), within a step of it
    const speeds = [rootAt(p, s[first - 1].to).speed, rootAt(p, s[last].to).speed];
    for (const v of speeds) (expect(v).toBeGreaterThan(1.55), expect(v).toBeLessThan(2.35));
    expect(s.slice(0, first).every((x) => x.kind !== 'run') && s.slice(first, last + 1).every((x) => x.kind === 'run')).toBe(true);
    // the overlap shrinks before the first flight, and that flight is shorter than the others
    expect(-airBefore(p, first - 1)).toBeLessThan(0.5 * -airBefore(p, first - 2));
    expect(airBefore(p, first)).toBeLessThan(0.75 * airBefore(p, first + 2));
    expect(rootAt(p, 6).speed).toBeCloseTo(2.5, 6);
    expect(rootAt(p, p.walks[0].tArrive).speed).toBeCloseTo(0, 9);
  });

  // regression: the run began at the landing nearest to the change, up to half a step before the body had the speed of a run; a slow walk
  // then stood on its last walking foot for up to 0.74 s, with the hips up to 55 mm lower than anywhere in the run
  it('goes from a slow walk into a run without a lunge: the hips are at most 1 cm lower over the last walking step than in the run', () => {
    const rnd = prng(6602);
    const lunges = Array.from({ length: 24 }, (_, i) => {
      const [v, fast, l] = [0.35 + 0.85 * rnd(), 1.9 + rnd(), 1.2 + 1.2 * rnd()];
      const p = plan([{ clip: 'walk', start: 0.3, speed: v, path: [[0, 0, l], [0, 0, l + 5], [0, 0, l + 7]], pace: [{ from: 0, speed: fast, gait: 'run' }, { from: 1, speed: 1 }] }], HEIGHTS[i % 3]); // prettier-ignore
      expect(p.walks[0].run!.flights.length).toBeGreaterThanOrEqual(PLAN_RUN.minFlights);
      const s = steps(p);
      const hips = (x: Stance) => {
        let y = Infinity;
        for (let t = x.hs; t < x.to; t += GRID_DT) y = Math.min(y, sampleAt(p, t, 'procedural').pelvis.offset[1]);
        return y;
      };
      const first = s.findIndex((x) => x.kind === 'run');
      const deeper = 1000 * (Math.min(...s.filter((x) => x.kind === 'run').map(hips)) - hips(s[first - 1]));
      return { says: `${v.toFixed(2)} m/s, ${l.toFixed(2)} m, then ${fast.toFixed(2)} m/s: ${deeper.toFixed(0)} mm lower`, deeper };
    });
    expect(lunges.filter((x) => x.deeper > 10).map((x) => x.says)).toEqual([]);
  });

  // regression: with only just room for its flights the run began before the body had its speed, although one step more would have made the room: the hips
  // went 158 to 192 mm down over the last walking step, up to 96 mm lower than in the run
  it('takes one step more where a run has only just room after a slow walk, and stays as high as in the run', () => {
    const scenes: Array<[string, number, V3[], number, number]> = [
      ['jonah-okafor', 0.55, [[0, 0, 1.7], [0, 0, 3.7], [0, 0, 5.3]], 2.1, 1], // prettier-ignore
      ['teodor-vance', 0.37, [[0, 0, 1.804], [0, 0, 3.421], [0, 0, 5.321]], 2.31, 0.6], // prettier-ignore
      ['jonah-okafor', 0.45, [[0, 0, 2.3], [-1.256, 0, 3.321], [-2.671, 0, 4.472]], 2.17, 1.09], // prettier-ignore
    ];
    for (const [who, speed, path, fast, back] of scenes) {
      const walk: Action = { clip: 'walk', start: 0.3, speed, path, pace: [{ from: 0, speed: fast, gait: 'run' }, { from: 1, speed: back }] }; // prettier-ignore
      const p = synthetic({ figure: characters[who], actions: [walk], horizon: 16 });
      const low = (x: Stance) => {
        let y = Infinity;
        for (let t = x.hs; t < x.to; t += GRID_DT) y = Math.min(y, sampleAt(p, t, 'procedural').pelvis.offset[1]);
        return 1000 * y;
      };
      const s = steps(p);
      const first = s.findIndex((x) => x.kind === 'run');
      const stands = 1000 * sampleAt(p, 0, 'procedural').pelvis.offset[1];
      expect(p.issues.filter((i) => i.code !== 'pace-lost')).toEqual([]);
      expect(p.walks[0].run!.flights.length).toBe(PLAN_RUN.minFlights);
      expect(Math.min(...s.slice(first).map(low)) - low(s[first - 1]), who).toBeLessThan(25);
      expect(stands - Math.min(...s.map(low)), who).toBeLessThan(110);
    }
  });

  // regression: where one of the other numbers of steps had no start blend slow enough for the trailing foot, the whole start was given up, although the first
  // one held: the walk turned in place for another 0.94 s and arrived that much later
  it('a run with only just room that begins off its heading starts and arrives as with its first number of steps', () => {
    const scenes: Array<[who: string, off: number, walk: Partial<Action>, startTurn: number, arrives: number]> = [
      ['mira-solberg', 93.08, { speed: 0.485, path: [[0, 0, 1.251], [0, 0, 3.204], [0, 0, 4.029]], pace: [{ from: 0, speed: 2.144, gait: 'run' }, { from: 1, speed: 1.046 }] }, 0.944, 5.65], // prettier-ignore
      ['researcher-hb04', 44.15, { speed: 0.474, path: [[0, 0, 1.974], [0, 0, 3.844]], pace: [{ from: 0, speed: 2.276, gait: 'run' }] }, 0, 5.312], // prettier-ignore
      // (another number of steps with less drop holds here, but its first steps would turn the hips 38° over a planted foot)
      ['kaito-reyes', -55, { speed: 0.614, end: 8.77, path: [[0, 0, 2.008], [0.395, 0, 3.862], [0.603, 0, 4.837]], pace: [{ from: 0, speed: 2.216, gait: 'run' }, { from: 1, speed: 1.025 }] }, 0, 6.187], // prettier-ignore
    ];
    for (const [who, off, walk, startTurn, arrives] of scenes) {
      const p = synthetic({ figure: characters[who], actions: [{ clip: 'walk', start: 0.5, ...walk } as Action], horizon: 14, rotationY: off * DEG });
      expect(p.walks[0].startTurn, who).toBeCloseTo(startTurn, 2);
      expect(p.walks[0].tArrive, who).toBeCloseTo(arrives, 2);
      expect(
        p.issues.filter((x) => x.code === 'hip-twist').map((x) => x.detail),
        who,
      ).toEqual([]);
    }
  });

  // regression: a walk and a run that a corner held to one speed had a ramp between them that began inside the one before it, and the body jumped up
  // to 23 cm in a frame; a first stretch too short for its start was slowed down until it fitted, with all that followed: 0.02 m/s for 24 s
  it('at a corner between a walk and a run the body neither jumps nor creeps, however short the walk before or after it is', () => {
    const rnd = prng(4301);
    const walks: Array<{ path: Array<[number, number, number]>; from: number; pace: Array<{ from: number; speed: number; gait?: 'run' }>; gait?: 'run' }> = [
      { from: 2.5, gait: 'run', path: [[0, 0, 4.2], [1.768, 0, 5.968]], pace: [{ from: 0, speed: 1.1 }] },
      { from: 1.1, path: [[0, 0, 1.2], [0, 0, 3.2], [1.25, 0, 5.365]], pace: [{ from: 0, speed: 2.2, gait: 'run' }, { from: 1, speed: 1.1 }] },
      { from: 0.8, path: [[0, 0, 1.06], [1.5, 0, 3.658], [2.25, 0, 4.957]], pace: [{ from: 0, speed: 2.2, gait: 'run' }, { from: 1, speed: 1.1 }] },
      { from: 0.6, path: [[0, 0, 0.52], [1.5, 0, 3.118], [2.25, 0, 4.417]], pace: [{ from: 0, speed: 1.3 }] },
    ]; // prettier-ignore
    // first stretches from 0.4 to 1.6 m, corners of 30° to 75° at the first change or at the last one
    for (let i = 0; i < 32; i++) {
      const turn = [30, 45, 60, 75][i % 4] * DEG;
      const at = i % 8 < 4 ? 0 : 1;
      let [x, z, h] = [0, 0, 0];
      const path = [0.4 + (1.2 * i) / 31, 2 + 2 * rnd(), 0.6 + 2 * rnd()].map((l, k): [number, number, number] => {
        x += Math.sin(h) * l;
        z += Math.cos(h) * l;
        if (k === at) h += turn;
        return [x, 0, z];
      });
      walks.push({ from: 0.6 + 0.8 * rnd(), path, pace: [{ from: 0, speed: 2 + 0.6 * rnd(), gait: 'run' }, { from: 1, speed: 0.6 + 0.8 * rnd() }] }); // prettier-ignore
    }
    const bad = walks.flatMap(({ from, path, pace, gait }, i) => {
      const p = plan([{ clip: 'walk', start: 0.3, speed: from, path, pace, ...(gait ? { gait } : {}) }]);
      const speeds = [from, ...pace.map((x) => x.speed)];
      const [w] = p.walks;
      // what the corner alone asks for: the same way at the slowest of the speeds
      const alone = plan([{ clip: 'walk', start: 0.3, speed: Math.min(...speeds), path }]).walks[0];
      const corner = Math.min(alone.peak, ...(alone.ramps ?? []).map((r) => r.to));
      let [most, least] = [0, Infinity];
      let last = rootAt(p, 0).position;
      for (let t = GRID_DT; t < w.tArrive + 0.2; t += GRID_DT) {
        const { position } = rootAt(p, t);
        const v = Math.hypot(position[0] - last[0], position[2] - last[2]) / GRID_DT;
        last = position;
        most = Math.max(most, v);
        if (t > w.tGo + w.accel + GRID_DT && t < w.tArrive - w.decel) least = Math.min(least, v);
      }
      const says = `${i}: ${speeds.map((v) => v.toFixed(2)).join(', ')} m/s over ${path.map((q) => `${q[0].toFixed(2)} ${q[2].toFixed(2)}`).join(', ')}`;
      return [
        ...(most <= 1.2 * Math.max(...speeds) ? [] : [`${says}: ${((most * GRID_DT) * 1000).toFixed(0)} mm in 1/240 s`]),
        ...(least >= Math.min(0.5 * Math.min(...speeds), 0.95 * corner) ? [] : [`${says}: slows down to ${least.toFixed(2)} m/s, ${corner.toFixed(2)} for the corner`]),
      ]; // prettier-ignore
    });
    expect(bad).toEqual([]);
  });

  it('goes from the one gait to the other over the steps around the change, and is a run in every flight', () => {
    const p = there();
    const pace = (t: number) => sampleAt(p, t, 'procedural').pace ?? 0;
    let before = 0;
    let largest = 0;
    for (let i = 0; i < p.horizon / GRID_DT; i++) {
      const v = pace(i * GRID_DT);
      largest = Math.max(largest, Math.abs(v - before));
      before = v;
    }
    expect(largest).toBeLessThan(0.02);
    expect(pace(1)).toBe(0);
    for (const [t0, t1] of p.walks[0].run!.flights) for (const t of [t0 + 1e-4, (t0 + t1) / 2, t1 - 1e-4]) expect([pace(t), sampleAt(p, t, 'procedural').flight]).toEqual([1, true]);
    // a sample that does not run has neither field
    for (const t of [0, 1.5, p.walks[0].tArrive + 0.5]) for (const k of ['pace', 'flight']) expect(sampleAt(p, t, 'procedural')).not.toHaveProperty(k);
  });

  it('is a walk to the byte without `gait`, and with "walk"', () => {
    const walk = (gait?: 'walk') => plan([{ clip: 'walk', start: 0.5, speed: 1.3, path: [[0, 0, 5], [0, 0, 9]], pace: [{ from: 0, speed: 0.9, ...(gait ? { gait } : {}) }], ...(gait ? { gait } : {}) }]); // prettier-ignore
    expect(JSON.stringify(walk('walk'))).toBe(JSON.stringify(walk()));
    expect(walk().walks[0]).not.toHaveProperty('run');
  });

  it('says in its footsteps which ones run', () => {
    const p = there();
    const s = p.stances;
    const events = footstepEvents(p);
    expect(events.filter((e) => e.gait === 'run').length).toBe(p.walks[0].run!.flights.length);
    for (const e of events) expect(e.gait === 'run').toBe(s[e.stance].kind === 'run');
  });
});

describe('the pelvis of a run', () => {
  it.each([[1.8], [2.5], [3.0]])('falls as a free body in every flight, and springs without a jump of its speed (%f m/s)', (v) => {
    for (const height of HEIGHTS) {
      const p = plan([run([[0, 0, 6 * v]], v)], height);
      for (const d of DRAWERS) {
        const y = Array.from({ length: Math.floor(p.walks[0].tArrive / GRID_DT) }, (_, i) => pelvisY(p, i * GRID_DT, d));
        const speed = y.slice(1).map((x, i) => (x - y[i]) / GRID_DT);
        for (const [t0, t1] of p.walks[0].run!.flights) {
          // (the mean of the flight, from its speeds one grid step inside both ends)
          const [a, b] = [Math.ceil(t0 / GRID_DT) + 1, Math.floor(t1 / GRID_DT) - 2];
          expect((speed[b] - speed[a]) / ((b - a) * GRID_DT) / -9.81).toBeCloseTo(1, 1);
          expect(Math.abs((speed[b] - speed[a]) / ((b - a) * GRID_DT) + 9.81)).toBeLessThan(0.05 * 9.81);
        }
        // the ground only pushes (never pulls the body down), and with less than about three times the weight: the peaks of the
        // recorded runs are 20 to 26 N/kg at 2.5 m/s and 19 to 30 N/kg at 3.5 m/s
        const push = speed.slice(1).map((x, i) => (x - speed[i]) / GRID_DT + 9.81);
        expect(Math.max(...push)).toBeLessThan(30);
        expect(Math.min(...push)).toBeGreaterThan(-0.06 * 9.81);
      }
    }
  });

  it('is lowest in the first half of a stance and lands lower than it left the ground', () => {
    const p = plan([run([[0, 0, 14]])]);
    const s = steps(p).filter((x) => x.kind === 'run');
    const m = s[Math.floor(s.length / 2)];
    const y = Array.from({ length: 101 }, (_, i) => pelvisY(p, m.hs + ((m.to - m.hs) * i) / 100));
    const low = y.indexOf(Math.min(...y));
    expect(low).toBeGreaterThan(30);
    expect(low).toBeLessThan(55);
    expect(y[100]).toBeGreaterThan(y[0] + 0.01);
  });

  it('of the contacts alone is a parabola in a flight and has the same height and speed at both its ends as the stances beside it', () => {
    const beats = [0, 1, 2, 3].map((k) => ({ down: 0.37 * k, up: 0.37 * k + 0.285 }));
    const f = runBob(beats);
    const e = 1e-5;
    for (const b of beats.slice(1, 3))
      for (const t of [b.down, b.up]) {
        expect(Math.abs(f(t + e) - f(t - e))).toBeLessThan(1e-4);
        expect(Math.abs((f(t + 2 * e) - f(t + e)) / e - (f(t - e) - f(t - 2 * e)) / e)).toBeLessThan(2e-3);
      }
    const [t0, t1] = [beats[1].up, beats[2].down];
    const h = (t1 - t0) / 4;
    expect((f(t0 + h) - 2 * f(t0 + 2 * h) + f(t0 + 3 * h)) / h ** 2).toBeCloseTo(-9.81, 6);
  });
});

describe('a running stride at 2.5 m/s beside the published ones', () => {
  it.each(HEIGHTS)('has their cadence, contact time and knee (height %f m)', (height) => {
    const p = plan([run([[0, 0, 14]])], height);
    const s = steps(p).filter((x) => x.kind === 'run');
    const k = Math.floor(s.length / 2);
    const [a, b] = [s[k], s[k + 2]];
    expect(rootAt(p, a.hs).speed).toBeCloseTo(2.5, 6);
    const cycle = b.hs - a.hs;
    // Fukuchi et al. 2017: 2.69 ± 0.15 steps/s (two standard deviations), stance 33 to 42 % of the cycle
    expect(2 / cycle).toBeGreaterThan(2.39);
    expect(2 / cycle).toBeLessThan(2.99);
    expect((a.to - a.hs) / cycle).toBeGreaterThan(0.33);
    expect((a.to - a.hs) / cycle).toBeLessThan(0.42);
    // Patoz et al. 2022: 279 ± 24 ms at 2.5 m/s
    expect(a.to - a.hs).toBeGreaterThan(0.231);
    expect(a.to - a.hs).toBeLessThan(0.327);
    // the knee inside the range of the 62 recorded legs (their 5th to 95th percentile: 3 to 18, 36 to 52, 8 to 23, 78 to 107 degrees)
    const over = (t0: number, t1: number) => Array.from({ length: 60 }, (_, i) => knee(p, a.side, t0 + ((t1 - t0) * i) / 59));
    const [land, stance, off, swing] = [knee(p, a.side, a.hs), Math.max(...over(a.hs, a.hs + 0.7 * (a.to - a.hs))), knee(p, a.side, a.to), Math.max(...over(a.to, b.hs))];
    expect(land).toBeLessThan(21.7);
    expect(stance).toBeGreaterThan(30.3);
    expect(stance).toBeLessThan(59.9);
    expect(off).toBeLessThan(24.4);
    expect(swing).toBeGreaterThan(77.9);
    expect(swing).toBeLessThan(107.5);
  });
});

describe('where a run fits', () => {
  it('refuses a path without room for two flights between walking steps, and says so', () => {
    const p = plan([run([[0, 0, 1.6]])]);
    expect(p.issues.map((i) => i.code)).toContain('run-room');
    expect(p.issues.find((i) => i.code === 'run-room')!.detail).toMatch(/^walk at 0\.5s \(1\.60 m\) has no room for its run/);
    expect(plan([run([[0, 0, 4]])]).issues.filter((i) => i.code === 'run-room')).toEqual([]);
  });

  it('refuses a run over steps and on open ground, and walks there', () => {
    const stairs: FloorSampler = (_x, z) => {
      const n = z < 3 ? 0 : Math.min(2, Math.floor((z - 3) / 0.3) + 1);
      return { y: n * 0.17, level: `level ${n}`, single: true };
    };
    const hill: FloorSampler = (_x, z) => ({ y: Math.max(0, z - 3) * 0.05, level: 'ground', single: true, ...(z > 3 ? { slope: [0, 0.05] as [number, number] } : {}) });
    for (const [floor, end, what] of [
      [stairs, 0.34, 'steps'],
      [hill, 0.25, 'open ground that is not level'],
    ] as const) {
      const p = plan([run([[0, end, 8]])], 1.75, floor);
      expect(p.issues.filter((i) => i.code === 'run-ground').map((i) => i.detail)).toEqual([`walk at 0.5s runs over ${what}: a run needs a level floor`]);
      expect(p.stances.some((s) => s.kind === 'run')).toBe(false);
    }
  });

  // regression: open ground has a slope at every point, also where it is [0, 0], and every run on it was refused
  it('runs on the level pad of the station, and not off it into the dunes', () => {
    const floor = floorSampler('station-exterior', 7001);
    expect(floor(0, -4.5).slope).toEqual([0, 0]);
    const over = (to: V3) => {
      const at: V3 = [-3, 0, -4.5];
      const heading = Math.atan2(to[0] - at[0], to[2] - at[2]);
      return synthetic({ at, actions: [run([to], 2.4)], horizon: 16, floor, rotationY: heading, initialHeading: heading });
    };
    const onPad = over([4, 0, -4.5]);
    expect(onPad.issues).toEqual([]);
    expect(onPad.stances.some((s) => s.kind === 'run')).toBe(true);
    const off = over([-3, 0, 14]);
    expect(floor(-3, 14).slope).not.toEqual([0, 0]);
    expect(off.issues.filter((i) => i.code === 'run-ground').map((i) => i.detail)).toEqual(['walk at 0.5s runs over open ground that is not level: a run needs a level floor']);
    expect(off.stances.some((s) => s.kind === 'run')).toBe(false);
  });

  it('refuses a speed outside the band of its gait', () => {
    const { min, max } = runLimits(plan([run([[0, 0, 14]])]).body.legLength);
    expect([min, max]).toEqual([expect.closeTo(1.42, 1), 3]);
    const codes = (a: Action) => plan([a]).issues.filter((i) => i.code === 'speed-band').map((i) => i.detail); // prettier-ignore
    expect(codes(run([[0, 0, 14]], 3.4))).toEqual([expect.stringMatching(/3\.40 m\/s is outside the running band \[1\.4\d, 3\.00\] m\/s/)]);
    expect(codes(run([[0, 0, 14]], 1.0))).toEqual([expect.stringMatching(/1\.00 m\/s is outside the running band/)]);
    expect(codes({ ...run([[0, 0, 14]]), gait: undefined })).toEqual([expect.stringMatching(/2\.50 m\/s is outside the walking band/)]);
  });

  it('runs round a wide corner and turns no more than PLAN_RUN.maxTurn per step', () => {
    const p = plan([run([[0, 0, 8], [4, 0, 16]])]); // prettier-ignore
    expect(p.issues).toEqual([]);
    const s = steps(p).filter((x) => x.kind === 'run');
    const turns = s.slice(1).map((x, i) => Math.abs(x.footprint.yaw - s[i].footprint.yaw) / DEG);
    expect(Math.max(...turns)).toBeGreaterThan(5);
    expect(Math.max(...turns)).toBeLessThan(PLAN_RUN.maxTurn * 1.15);
    expectClean(p);
  });

  it('changes at the walking top speed for a run slower than the change, with a longer step than a walk of its cadence', () => {
    const p = plan([run([[0, 0, 11]], 1.6)]);
    expect(p.issues).toEqual([]);
    expect(p.walks[0].run!.flights.length).toBeGreaterThan(6);
    const [c] = gaitChanges({ ...straightProfile(1.6) }, p.body.legLength);
    // (inside the ramp of the start, not at its end)
    expect(rootAtProfile(c.t)).toBeLessThan(1.6 * (1 - PLAN_RUN.changeInside) + 1e-9);
    expect(runStep(1.6, p.body.legLength)).toBeLessThan(PLAN_WALK.stepRatio * 1.35 * p.body.legLength);
  });
});

const straightProfile = (v: number) => ({ tGo: 0, D: 10, vp: v, Ta: 1, Td: 1, Tc: 5, tRest: 10 / v + 1, runs: [true] }) as unknown as Parameters<typeof gaitChanges>[0];
const rootAtProfile = (t: number): number => (1.6 / 2) * (1 - Math.cos(Math.PI * Math.min(1, t)));

describe("the owner's metrics with a flight in the stride", () => {
  it.each(HEIGHTS)('are clean over a walk, a run and a walk (height %f m)', (height) => {
    const p = there(height);
    expect(p.issues).toEqual([]);
    expectClean(p);
    expect(measured(p, 'procedural').flights.planned).toBe(p.walks[0].run!.flights.length);
  });

  it.each([[1.8], [3.0]])('are clean at %f m/s, for a short and a tall runner', (v) => {
    for (const height of [1.6, 1.9]) expectClean(plan([run([[0, 0, 6 * v]], v)], height));
  });

  it('finds a stance that the schedule lost: a time without a foot on the floor has to be a planned flight', () => {
    // in a walk: one stance of the schedule says it is a swing. Up to 2.5.0 this passed: nothing is active in the air
    const p = plan([{ clip: 'walk', start: 0.5, speed: 1.3, path: [[0, 0, 7]] }]);
    const k = p.stances.findIndex((s) => s.kind === 'walk' && s.hs > 3);
    const lost = (s: ContactSchedule): ContactSchedule => ({ ...s, windows: s.windows.map((w) => (w.stance === k ? { ...w, kind: 'swing', active: [], stance: null, footprint: null } : w)) });
    const r = measured(p, 'procedural', { schedule: lost });
    expect(r.unmeasured.filter((u) => !unmeasuredBody(p, 'procedural').includes(u))).toEqual([
      expect.stringMatching(/^c: no foot has a stance in \d\.\d\d–\d\.\d\d s, and the plan has no flight there$/),
    ]);
    expect(r.pass).toBe(false);
    // and in a run: the flights of the plan are the only ones
    const q = there();
    const walked = (s: ContactSchedule): ContactSchedule => ({ ...s, plan: { ...s.plan!, walks: s.plan!.walks.map(({ run: _, ...w }) => w) } });
    expect(measured(q, 'procedural', { schedule: walked }).unmeasured).toContainEqual(expect.stringContaining('no foot has a stance in'));
    // a flight of the plan in which the schedule has a stance is no flight either
    const [t0, t1] = q.walks[0].run!.flights[2];
    const held = (s: ContactSchedule): ContactSchedule => ({ ...s, windows: s.windows.map((w) => (w.active.length && Math.abs(w.t1 - t0) < 1e-6 ? { ...w, t1 } : w)) });
    expect(measured(q, 'procedural', { schedule: held }).unmeasured).toContainEqual(expect.stringContaining(`a foot has a stance during the flight at ${t0.toFixed(2)} s`));
  });

  it('finds a body that hangs in the air or stands during a flight', () => {
    const p = there();
    const inAir = (t: number) => p.walks[0].run!.flights.some(([t0, t1]) => t > t0 && t < t1);
    const [t0] = p.walks[0].run!.flights[3];
    // the pelvis goes on in a straight line through the flights, as a root without a bounce does
    const still = (list: FootContactSample[]) =>
      list.map((s) => {
        if (!inAir(s.t)) return s;
        const feet = structuredClone(s.feet);
        for (const side of ['L', 'R'] as const) feet[side].joints.hip = [feet[side].joints.hip[0], pelvisY(p, t0), feet[side].joints.hip[2]];
        return { ...s, feet };
      });
    const r = measured(p, 'procedural', { samples: still });
    expect(r.flights.faults.map((f) => f.kind)).toContain('fall');
    // where the backend draws only the frames (Blender), the hips leave the pelvis of the plan
    expect(measured(p, 'procedural', { samples: still, resample: false }).flights.faults.map((f) => f.kind)).toContain('off-plan');
    expect(footContactIssues(summarize(r, { backend: 'threejs', locomotion: '2.0.0', report: '' })).join(' ')).toMatch(/\d+ of \d+ flights of a run/);
    // both feet drawn on the floor in the middle of a flight
    const down = (list: FootContactSample[]) =>
      list.map((s) => {
        if (!inAir(s.t)) return s;
        const feet = structuredClone(s.feet);
        for (const side of ['L', 'R'] as const) feet[side].meshMin = [s.feet[side].ankle[0], 0, s.feet[side].ankle[2]];
        return { ...s, feet };
      });
    expect(measured(p, 'procedural', { samples: down, resample: false }).flights.faults.map((f) => f.kind)).toContain('grounded');
  });
});
