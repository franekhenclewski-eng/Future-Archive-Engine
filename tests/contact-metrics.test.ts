/**
 * The six owner metrics (contact-metrics.ts) on hand-made trajectories with known drift, penetration, lift, IK error,
 * discontinuities and lock loss: each limit is tested just inside and just outside.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec } from '../src/core/schema.js';
import {
  FOOT_CONTACT_LIMITS,
  distribution,
  measureFootContact,
  penetrationOf,
  plannedError,
  plannedSample,
  skateSeries,
  summarize,
  type FootContactSample,
  type FootSampleSide,
} from '../src/engines/character/contact-metrics.js';
import { kneeOf } from '../src/engines/character/gait/pelvis.js';
import { contactSchedule } from '../src/engines/character/gait/index.js';
import type { CharacterPlan, ContactPoint, ContactSchedule, ContactWindow, Side, V3 } from '../src/engines/character/gait/types.js';
import { planShot } from '../src/engines/character/locomotion-shot.js';
import { synthetic } from './helpers/gait-fixtures.js';

const FPS = 30;
const flat = () => 0;
const X = { L: 0.1, R: -0.1 };

/** A foot standing flat at its footprint (heel, ball, tip on the floor), legs straight above it. */
function standing(side: Side, over: Partial<FootSampleSide> = {}): FootSampleSide {
  const x = X[side];
  const heel: V3 = [x, 0, -0.05];
  const ball: V3 = [x, 0, 0.17];
  const tip: V3 = [x, 0, 0.23];
  const ankle: V3 = [x, 0.08, 0];
  // the drawn sole: 7 cm wide, its vertices at the pivot, the corners of the foot segment and those of the toe segment
  const medial = side === 'L' ? -0.035 : 0.035;
  const edge = (z: number): V3[] => [
    [x + medial, 0, z],
    [x - medial, 0, z],
  ];
  const toe = [...edge(0.17), ...edge(0.23)];
  return {
    heel,
    ball,
    tip,
    ankle,
    ankleTarget: ankle,
    miss: 0,
    regionMin: { heel, ball, toe: tip },
    meshMin: [x, 0, 0.1],
    sole: { heel: edge(-0.05), foot: [...edge(-0.05), ...edge(0.16)], toe },
    edges: { medial: toe[0], lateral: toe[1] },
    joints: { hip: [x, 0.93, 0], knee: [x, 0.5, 0.02], ankle, toe: [x, 0.017, 0.17] },
    plan: { phase: 'stand', contact: ['heel', 'ball', 'tip'], heel, ball, tip },
    ...over,
  };
}

type Edit = (side: Side, t: number, f: FootSampleSide) => FootSampleSide;

function samples(frames: number, edit: Edit = (_s, _t, f) => f, cast = 'c'): FootContactSample[] {
  const out: FootContactSample[] = [];
  for (let k = 0; k <= frames; k++) {
    const t = k / FPS;
    out.push({
      frame: k,
      t,
      cast,
      drawer: 'procedural',
      backend: 'threejs',
      locomotion: '2.0.0',
      root: [0, 0, 0],
      heading: 0,
      feet: { L: edit('L', t, standing('L')), R: edit('R', t, standing('R')) },
    });
  }
  return out;
}

function win(side: Side, t0: number, t1: number, kind: ContactWindow['kind'], reason?: ContactWindow['reason']): ContactWindow {
  const active: ContactPoint[] = { 'HS-FF': ['heel'], 'FF-HO': ['heel', 'ball'], stand: ['heel', 'ball', 'tip'], 'HO-TO': ['ball', 'tip'], swing: [] }[kind] as ContactPoint[];
  return {
    side,
    t0,
    t1,
    stance: kind === 'swing' ? null : 0,
    kind,
    active,
    footprint: kind === 'swing' ? null : { side, origin: [X[side], 0, 0], yaw: 0, level: 'floor' },
    ...(reason ? { reason } : {}),
  };
}

const standAll = (t1 = 1): ContactSchedule => ({ cast: 'c', version: '2.0.0', windows: [win('L', 0, t1, 'stand'), win('R', 0, t1, 'stand')] });
const measure = (s: FootContactSample[], sched = standAll(), extra: Partial<Parameters<typeof measureFootContact>[0]> = {}) =>
  measureFootContact({ samples: s, schedules: { c: sched }, floor: flat, fps: FPS, ...extra });
/** The same for samples that are their own plan: a schedule made by hand has none to compare the drawn boots with. */
const measureOwn = (s: FootContactSample[], sched = standAll(), extra: Partial<Parameters<typeof measureFootContact>[0]> = {}) => measure(s, sched, { reference: s, ...extra });
const shift = (p: V3, d: V3): V3 => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
/** Move the whole drawn foot (plan unchanged). */
function moved(f: FootSampleSide, d: V3): FootSampleSide {
  return {
    ...f,
    heel: shift(f.heel, d),
    ball: shift(f.ball, d),
    tip: shift(f.tip, d),
    ankle: shift(f.ankle, d),
    joints: { ...f.joints, toe: shift(f.joints.toe, d) },
    ...movedMesh(f, d),
  };
}
/** Move what is drawn of a foot, the skeleton staying where it is. */
function movedMesh(f: FootSampleSide, d: V3): Pick<FootSampleSide, 'regionMin' | 'meshMin' | 'sole' | 'edges'> {
  const by = (p: V3 | null) => p && shift(p, d);
  const sole = f.sole && { heel: f.sole.heel.map((p) => shift(p, d)), foot: f.sole.foot.map((p) => shift(p, d)), toe: f.sole.toe.map((p) => shift(p, d)) };
  return {
    regionMin: { heel: by(f.regionMin.heel), ball: by(f.regionMin.ball), toe: by(f.regionMin.toe) },
    meshMin: by(f.meshMin),
    sole,
    edges: f.edges && { medial: shift(f.edges.medial, d), lateral: shift(f.edges.lateral, d) },
  };
}

describe('primitives', () => {
  it('skateSeries, penetrationOf and plannedError', () => {
    expect(
      skateSeries([
        [0, 0, 0],
        [0.003, 0.5, 0.004],
        [0.003, 0, 0.004],
      ]),
    ).toEqual([0, 0.005, 0]);
    expect(penetrationOf([-0.002, 0.001], [0, 0])).toEqual([0.002, -0.001]);
    expect(plannedError([[0, 0.003, 0.004]], [[0, 0, 0]])).toEqual([0.005]);
  });

  it('distribution: nearest-rank percentiles, violations and the worst sample', () => {
    const vals = Array.from({ length: 100 }, (_, k) => ({ v: k + 1, cast: 'c', side: 'L' as Side, frame: k, t: k / 30, point: 'heel' }));
    const d = distribution(vals, 95);
    expect([d.max, d.p50, d.p95, d.p99, d.n, d.violations]).toEqual([100, 50, 95, 99, 100, 5]);
    expect(d.worst).toMatchObject({ frame: 99, point: 'heel' });
    expect(distribution([], 1)).toEqual({ max: 0, p50: 0, p95: 0, p99: 0, n: 0, violations: 0 });
  });
});

describe('the six metrics', () => {
  it('a still stance passes with every metric at 0', () => {
    const r = measureOwn(samples(30));
    expect([r.drift.max, r.penetration.max, r.lift.max, r.ikError.max]).toEqual([0, 0, 0, 0]);
    expect(r.discontinuities).toEqual([]);
    expect(r.lockLoss.unexplained).toEqual([]);
    expect(r.pass).toBe(true);
  });

  it('stance drift: 4.9 mm passes, 5.1 mm fails (3-D, from the window entry)', () => {
    // a slow creep (no per-frame slide) in x and y together; the plan creeps along so only drift sees it
    const creep =
      (mm: number): Edit =>
      (side, t, f) => {
        if (side !== 'L') return f;
        const d: V3 = [(mm / 1000) * t * 0.6, 0, (mm / 1000) * t * 0.8];
        const m = moved(f, d);
        return { ...m, ankleTarget: m.ankle, plan: { ...f.plan, heel: m.heel, ball: m.ball, tip: m.tip } };
      };
    const ok = measure(samples(30, creep(4.9)));
    expect(ok.drift.max).toBeCloseTo(4.9, 6);
    expect(ok.drift.violations).toBe(0);
    const bad = measure(samples(30, creep(5.1)));
    expect(bad.drift.max).toBeCloseTo(5.1, 6);
    expect(bad.drift.violations).toBeGreaterThan(0);
    expect(bad.drift.worst).toMatchObject({ side: 'L', frame: 30 });
    expect(bad.pass).toBe(false);
  });

  it('penetration counts every frame, swing included: a swing foot 2.1 mm under the floor fails, 1.9 mm passes', () => {
    const sched: ContactSchedule = { cast: 'c', version: '2.0.0', windows: [win('L', 0, 0.3, 'stand'), win('L', 0.3, 0.7, 'swing'), win('L', 0.7, 1, 'stand'), win('R', 0, 1, 'stand')] };
    const dip =
      (mm: number): Edit =>
      (side, t, f) => {
        if (side !== 'L' || t <= 0.3 || t >= 0.7) return f;
        const m = moved(f, [0, 0.03, 0]);
        return { ...m, meshMin: [m.meshMin![0], -mm / 1000, m.meshMin![2]], plan: { phase: 'swing', contact: [] } };
      };
    expect(measure(samples(30, dip(1.9)), sched).penetration.violations).toBe(0);
    const bad = measure(samples(30, dip(2.1)), sched);
    expect(bad.penetration.max).toBeCloseTo(2.1, 6);
    expect(bad.penetration.violations).toBeGreaterThan(0);
    expect(bad.pass).toBe(false);
  });

  it('lift: the heel rising in HO→TO is the plan (heel not active); the heel 3.5 mm up in FF→HO is a lift', () => {
    const sched: ContactSchedule = { cast: 'c', version: '2.0.0', windows: [win('L', 0, 0.5, 'FF-HO'), win('L', 0.5, 1, 'HO-TO'), win('R', 0, 1, 'stand')] };
    const rise =
      (from: number, mm: number): Edit =>
      (side, t, f) =>
        side === 'L' && t >= from ? { ...f, heel: shift(f.heel, [0, mm / 1000, 0]) } : f;
    const heelRise = measure(samples(30, rise(0.5, 40)), sched);
    expect(heelRise.lift.max).toBe(0);
    const bad = measure(samples(30, rise(0.2, 3.5)), sched);
    expect(bad.lift.max).toBeCloseTo(3.5, 6);
    expect(bad.lift.violations).toBeGreaterThan(0);
    expect(bad.lockLoss.unexplained.some((l) => l.kind === 'lift' && l.point === 'heel')).toBe(true);
  });

  it("the 'all' rule: standing, a tip 3.1 mm up is a lift even with heel and ball down", () => {
    const r = measure(samples(30, (side, _t, f) => (side === 'R' ? { ...f, tip: shift(f.tip, [0, 0.0031, 0]) } : f)));
    expect(r.lift.max).toBeCloseTo(3.1, 6);
    expect(r.lift.worst).toMatchObject({ side: 'R', point: 'tip' });
    expect(r.pass).toBe(false);
  });

  it('IK foot-contact error is 3-D: a heel 5.1 mm above its planned point (straight up) fails', () => {
    const r = measure(samples(30, (side, _t, f) => (side === 'L' ? { ...f, plan: { ...f.plan, heel: shift(f.heel, [0, -0.0051, 0]) } } : f)));
    expect(r.ikError.max).toBeCloseTo(5.1, 6);
    expect(r.ikError.violations).toBeGreaterThan(0);
    const ok = measure(samples(30, (side, _t, f) => (side === 'L' ? { ...f, plan: { ...f.plan, heel: shift(f.heel, [0.003, -0.0039, 0]) } } : f)));
    expect(ok.ikError.max).toBeCloseTo(4.92, 2);
    expect(ok.ikError.violations).toBe(0);
  });

  it('a legacy schedule (no leg IK: ankleTarget null) reports no IK error', () => {
    const r = measure(samples(30, (_s, _t, f) => ({ ...f, ankleTarget: null })));
    expect(r.ikError.n).toBe(0);
    expect(r.ankleError.n).toBe(0);
  });
});

describe('discontinuities', () => {
  // the left foot swings forward at 3 m/s; at 0.5 s it jumps 1.2 mm (a step of the drawn body, not the plan)
  const swingSched: ContactSchedule = { cast: 'c', version: '2.0.0', windows: [win('L', 0, 1, 'swing'), win('R', 0, 1, 'stand')] };
  const drawn = (t: number, jumpMm: number, side: Side): FootSampleSide => {
    const f = standing(side);
    if (side !== 'L') return f;
    const z = 3 * t + (t >= 0.5 ? jumpMm / 1000 : 0);
    return { ...moved(f, [0, 0.05, z]), plan: { phase: 'swing', contact: [] } };
  };
  const make = (jumpMm: number) => {
    const s = samples(30, (side, t) => drawn(t, jumpMm, side));
    const resample = (t: number): FootContactSample[] => [{ ...s[0], frame: -1, t, feet: { L: drawn(t, jumpMm, 'L'), R: drawn(t, jumpMm, 'R') } }];
    return measure(s, swingSched, { resample });
  };

  it('a 1.2 mm jump inside a 3 m/s swing is found by bisection; the fast swing alone is not a discontinuity', () => {
    expect(make(0).discontinuities).toEqual([]);
    const r = make(1.2);
    const ankle = r.discontinuities.find((d) => d.channel === 'ankle.L')!;
    expect(ankle).toBeDefined();
    expect(ankle.t1 - ankle.t0).toBeLessThanOrEqual(1e-4);
    expect(ankle.t0).toBeLessThan(0.5);
    expect(ankle.t1).toBeGreaterThanOrEqual(0.5);
    expect(ankle.jump).toBeGreaterThan(1.1);
    expect(r.pass).toBe(false);
  });

  it('a 6° knee step is a discontinuity', () => {
    const kneeAt = (t: number, side: Side): FootSampleSide => {
      const f = standing(side);
      if (side !== 'R' || t < 0.5) return f;
      // rotate the knee forward about the hip by enough to bend the knee 6° more
      const a = (6 * Math.PI) / 180 / 2;
      const h = f.joints.hip;
      const l = h[1] - f.joints.knee[1];
      return { ...f, joints: { ...f.joints, knee: [h[0], h[1] - l * Math.cos(a), h[2] + l * Math.sin(a) + 0.02] } };
    };
    const s = samples(30, (side, t) => kneeAt(t, side));
    const resample = (t: number): FootContactSample[] => [{ ...s[0], frame: -1, t, feet: { L: kneeAt(t, 'L'), R: kneeAt(t, 'R') } }];
    const r = measure(s, standAll(), { resample });
    expect(r.discontinuities.map((d) => d.channel)).toContain('knee-angle.R');
  });

  it('without resampling: a frame step that differs from the planned step by > 2 mm', () => {
    const s = samples(30, (side, t, f) => (side === 'L' && t >= 0.5 ? { ...moved(f, [0, 0, 0.0025]), ankleTarget: f.ankleTarget } : f));
    const r = measureFootContact({ samples: s, schedules: { c: { ...standAll(), windows: [win('L', 0, 1, 'swing'), win('R', 0, 1, 'stand')] } }, floor: flat, fps: FPS });
    expect(r.discontinuities.map((d) => d.channel)).toEqual(['ankle.L']);
  });
});

describe('lock loss, fresh mismatch, rows and the summary', () => {
  it('a stance slide is unexplained lock loss without a reason code, explained with one', () => {
    const slide: Edit = (side, t, f) => (side === 'L' && t >= 0.5 ? moved(f, [0, 0, 0.004 * Math.round((t - 0.5) * FPS)]) : f);
    const bare = measure(samples(20, slide));
    expect(bare.lockLoss.unexplained.some((l) => l.kind === 'slide' && l.side === 'L')).toBe(true);
    expect(bare.lockLoss.explained).toEqual([]);
    const sched: ContactSchedule = { cast: 'c', version: '2.0.0', windows: [win('L', 0, 1, 'stand', 'turn-step'), win('R', 0, 1, 'stand')] };
    const why = measure(samples(20, slide), sched);
    const left = (kind: string) => why.lockLoss.unexplained.filter((l) => l.side === 'L' && l.kind === kind);
    expect(left('slide')).toEqual([]);
    expect(why.lockLoss.explained.length).toBeGreaterThan(0);
    expect(why.lockLoss.explained.every((l) => l.reason === 'turn-step' && l.kind === 'slide')).toBe(true);
    // the plan contains the step: being off the plan is not explained by it (K7)
    expect(left('plan').length).toBeGreaterThan(0);
  });

  it('a reason explains only the kinds of loss it can cause, and only from the schedule (K7)', () => {
    const reasoned = (reason?: ContactWindow['reason']): ContactSchedule => ({ cast: 'c', version: '2.0.0', windows: [win('L', 0, 1, 'stand', reason), win('R', 0, 1, 'stand')] });
    // a foot 80 mm under the floor and off its plan, in a turn step's window
    const sunk = measure(
      samples(20, (side, _t, f) => (side === 'L' ? moved(f, [0, -0.08, 0]) : f)),
      reasoned('turn-step'),
    );
    expect(sunk.lockLoss.explained).toEqual([]);
    expect(new Set(sunk.lockLoss.unexplained.map((l) => l.kind))).toEqual(new Set(['sink', 'plan']));
    // a 3 mm-per-frame slide in a window without a reason; the measured body claims one
    const claim =
      (reason: ContactWindow['reason'], miss: number): Edit =>
      (side, t, f) => {
        if (side !== 'L') return f;
        const m = moved(f, [0, 0, 0.003 * Math.min(1, Math.round(t * FPS))]);
        return { ...m, miss, plan: { ...f.plan, reason } };
      };
    const claimed = measure(samples(20, claim('turn-step', 0)));
    expect(claimed.lockLoss.explained).toEqual([]);
    expect(claimed.lockLoss.unexplained.some((l) => l.kind === 'slide')).toBe(true);
    expect(claimed.pass).toBe(false);
    // a leg that cannot reach explains a loss of the size of its miss, not a larger one
    expect(measure(samples(20, claim('out-of-reach', 0))).lockLoss.explained).toEqual([]);
    const missed = measure(samples(20, claim('out-of-reach', 0.003)));
    expect(missed.lockLoss.unexplained).toEqual([]);
    expect(missed.lockLoss.explained.some((l) => l.kind === 'slide' && l.reason === 'out-of-reach')).toBe(true);
  });

  it('freshMismatchMm compares sequential and fresh evaluation of the same frames', () => {
    const seq = samples(10);
    const fresh = samples(10, (side, t, f) => (side === 'R' && Math.abs(t - 0.2) < 1e-9 ? moved(f, [0.0007, 0, 0]) : f)).filter((s) => s.frame % 2 === 0);
    const r = measure(seq, standAll(), { fresh });
    expect(r.freshMismatchMm).toBeCloseTo(0.7, 6);
    expect(r.pass).toBe(false);
  });

  it('rows: one per cast, side and frame, with the frame maxima', () => {
    const r = measure(samples(10, (side, _t, f) => (side === 'L' ? { ...f, tip: shift(f.tip, [0, 0.001, 0]) } : f)));
    expect(r.rows).toHaveLength(2 * 11);
    const row = r.rows.find((x) => x.side === 'L' && x.frame === 4)!;
    expect(row).toMatchObject({ cast: 'c', phase: 'stand', penetrationMm: 0 });
    expect(row.liftMm).toBeCloseTo(1, 6);
    expect(row.ikErrorMm).toBeCloseTo(1, 6);
  });

  it('summarize keeps the maxima, counts and the report path', () => {
    const r = measureOwn(samples(10));
    const s = summarize(r, { backend: 'cycles', locomotion: '2.0.0', report: 'qc/foot-contact/S01.json' });
    expect(s).toEqual({
      version: '2.7.0',
      backend: 'cycles',
      locomotion: '2.0.0',
      pass: true,
      maxMm: { drift: 0, penetration: 0, lift: 0, ikError: 0, drag: 0 },
      discontinuities: 0,
      unexplainedLockLoss: 0,
      freshMismatchMm: 0,
      report: 'qc/foot-contact/S01.json',
    });
    expect(r.limits).toEqual(FOOT_CONTACT_LIMITS);
  });
});

describe('swing drag: a swinging foot on the floor', () => {
  // the left foot swings 0.3 m forward from 0.2 to 0.8 s, `up(u)` over the floor (m), and stands before and after
  const T = [0.2, 0.8] as const;
  const sched: ContactSchedule = {
    cast: 'c',
    version: '2.0.0',
    windows: [win('L', 0, T[0], 'stand'), win('L', ...T, 'swing'), { ...win('L', T[1], 1, 'stand'), stance: 1 }, win('R', 0, 1, 'stand')],
  };
  const swung = (up: (u: number) => number, stride = 0.3) =>
    samples(30, (side, t, f) => {
      if (side === 'R') return f;
      const u = Math.min(1, Math.max(0, (t - T[0]) / (T[1] - T[0])));
      const d: V3 = [0, up(u), stride * u ** 3 * (u * (6 * u - 15) + 10)];
      const m = moved(f, d);
      return { ...m, ankleTarget: m.ankle, plan: { ...f.plan, ...(u > 0 && u < 1 ? { phase: 'swing', contact: [] } : { heel: m.heel, ball: m.ball, tip: m.tip }) } };
    });
  const drag = (up: (u: number) => number, stride?: number) => measureOwn(swung(up, stride), sched);

  // regression: metrics 2.2.0 passed this foot (docs/FOOT_CONTACT.md; a kneel dragged its toe 0.6 m along the floor)
  it('a foot that slides 300 mm to its next footprint fails, although no stance and no depth is wrong', () => {
    const r = drag(() => 0);
    expect({ drift: r.drift.max, penetration: r.penetration.max, lift: r.lift.max, ik: r.ikError.max }).toEqual({ drift: 0, penetration: 0, lift: 0, ik: 0 });
    expect(r.lockLoss.unexplained).toEqual([]);
    expect(r.discontinuities).toEqual([]);
    expect(r.unmeasured).toEqual([]);
    expect(r.drag.max).toBeCloseTo(300, 6);
    expect(r.drag).toMatchObject({ n: 1, violations: 1, worst: { cast: 'c', side: 'L' } });
    expect(r.pass).toBe(false);
    expect(summarize(r, { backend: 'threejs', locomotion: '2.0.0', report: 'r' })).toMatchObject({ pass: false, maxMm: { drag: r.drag.max } });
    // the rows show where: the drag grows along the swing and is over in the next stance
    const rows = r.rows.filter((x) => x.side === 'L').map((x) => x.dragMm);
    expect(rows[6]).toBe(0);
    expect(rows[15]).toBeCloseTo(150, 6);
    expect(rows[24]).toBeCloseTo(300, 6);
    expect(rows[25]).toBe(0);
  });

  it('only while it is less than 1 mm over the floor under it: 0.99 mm is a drag, 1.01 mm and a foot that is lifted are not', () => {
    const over = (mm: number) => (u: number) => (u > 0 && u < 1 ? mm / 1000 : 0);
    expect(drag(over(0.99)).drag.max).toBeCloseTo(300, 6);
    expect(drag(over(1.01)).drag.max).toBe(0);
    expect(drag(over(1.01)).pass).toBe(true);
    const lifted = drag((u) => 0.033 * 16 * u ** 2 * (1 - u) ** 2);
    expect(lifted.drag.max).toBeLessThan(1);
    expect(lifted.pass).toBe(true);
    // the floor is the one under the foot: 300 mm over a floor that rises with it is on it
    const slope = measure(
      swung((u) => 0.1 * u ** 3 * (u * (6 * u - 15) + 10)),
      sched,
      { floor: (x, z) => (x > 0 ? Math.max(0, z) / 3 : 0) },
    );
    expect(slope.drag.max).toBeGreaterThan(100);
  });

  it('its limit is the one of the drift: 4.9 mm passes, 5.1 mm fails', () => {
    expect(drag(() => 0, 0.0049).pass).toBe(true);
    const r = drag(() => 0, 0.0051);
    expect(r.drag.violations).toBe(1);
    expect(r.pass).toBe(false);
  });

  it('each swing counts for itself, and a foot that touches with its drawn sole alone drags too', () => {
    const two: ContactSchedule = {
      ...sched,
      windows: [win('L', 0, T[0], 'stand'), win('L', 0.2, 0.5, 'swing'), win('L', 0.5, 0.5, 'stand'), win('L', 0.5, T[1], 'swing'), win('L', T[1], 1, 'stand'), win('R', 0, 1, 'stand')],
    };
    const r = measure(
      swung(() => 0),
      two,
    );
    expect(r.drag.n).toBe(2);
    expect(r.drag.max).toBeCloseTo(150, 6);
    // the bones 20 mm up, the drawn boot on the floor: what is drawn drags
    const low = swung(() => 0).map((s) => {
      const f = s.feet.L;
      if (f.plan.phase !== 'swing') return s;
      const up = (p: V3): V3 => shift(p, [0, 0.02, 0]);
      return { ...s, feet: { ...s.feet, L: { ...f, heel: up(f.heel), ball: up(f.ball), tip: up(f.tip) } } };
    });
    expect(measure(low, sched).drag.max).toBeCloseTo(300, 6);
  });
});

describe('the drawn boot, not only the skeleton under it (H2)', () => {
  /** The left boot moves on a skeleton that stays exactly on its plan. */
  const boot = (d: (t: number) => V3, sched = standAll()) =>
    measure(
      samples(30, (side, t, f) => (side === 'L' ? { ...f, ...movedMesh(f, d(t)) } : f)),
      sched,
      { reference: samples(30) },
    );

  it('a boot raised 30 mm over a planted skeleton is a 30 mm lift; 2.9 mm passes, 3.1 mm fails', () => {
    const up = boot(() => [0, 0.03, 0]);
    expect(up.lift.max).toBeCloseTo(30, 6);
    expect(up.lift.worst).toMatchObject({ side: 'L', point: 'heel (drawn heel:0)' });
    expect(up.ikError.max).toBeCloseTo(30, 6);
    expect(up.lockLoss.unexplained.some((l) => l.kind === 'lift' && l.point === 'ball')).toBe(true);
    expect(up.pass).toBe(false);
    expect(boot(() => [0, 0.0029, 0]).pass).toBe(true);
    expect(boot(() => [0, 0.0031, 0]).lift.violations).toBeGreaterThan(0);
  });

  it('a boot sliding 100 mm/s over a planted skeleton is drift and lock loss', () => {
    const r = boot((t) => [0.1 * t, 0, 0]);
    expect(r.drift.max).toBeCloseTo(100, 6);
    expect(r.lockLoss.unexplained.some((l) => l.kind === 'slide' && l.side === 'L')).toBe(true);
    expect(r.ikError.max).toBeCloseTo(100, 6);
    expect(r.pass).toBe(false);
  });

  it('a boot standing on one edge is a lift: the medial edge down, the lateral edge up', () => {
    const tilted: Edit = (side, _t, f) => {
      if (side !== 'L') return f;
      const roll = (p: V3): V3 => [p[0], p[1] + (p[0] - (X.L - 0.035)) * 0.1, p[2]];
      return { ...f, sole: { heel: f.sole!.heel.map(roll), foot: f.sole!.foot.map(roll), toe: f.sole!.toe.map(roll) }, edges: { medial: roll(f.edges!.medial), lateral: roll(f.edges!.lateral) } };
    };
    const r = measure(samples(30, tilted));
    expect(r.tilt.max).toBeCloseTo(7, 6);
    expect(r.lift.max).toBeCloseTo(7, 6);
    expect(r.penetration.max).toBe(0);
    expect(r.pass).toBe(false);
  });

  it('the foot segment may rise in heel-off and the toes may not; the sole behind the pivot may rise in the heel roll', () => {
    const windows = [win('L', 0, 0.3, 'HS-FF'), win('L', 0.3, 0.6, 'FF-HO'), win('L', 0.6, 1, 'HO-TO'), win('R', 0, 1, 'stand')];
    const up = (p: V3): V3 => shift(p, [0, 0.02, 0]);
    const walking =
      (toe: boolean): Edit =>
      (side, t, f) => {
        if (side !== 'L' || (t >= 0.3 && t < 0.6)) return f;
        const s = f.sole!;
        // heel roll: everything but the pivot is up; heel-off: everything but the toe segment
        return { ...f, sole: t < 0.3 ? { heel: s.heel, foot: s.foot.map(up), toe: s.toe.map(up) } : { heel: s.heel.map(up), foot: s.foot.map(up), toe: toe ? s.toe.map(up) : s.toe } };
      };
    const sched = { cast: 'c', version: '2.0.0' as const, windows };
    expect(measure(samples(30, walking(false)), sched).lift.max).toBe(0);
    const bad = measure(samples(30, walking(true)), sched);
    expect(bad.lift.worst).toMatchObject({ point: 'ball (drawn toe:0)' });
    expect(bad.lift.max).toBeCloseTo(20, 6);
  });

  it('a foot without drawn vertices is not measured and does not pass, whatever its skeleton does', () => {
    const none: Partial<FootSampleSide> = { regionMin: { heel: null, ball: null, toe: null }, meshMin: null, sole: null, edges: null };
    const one = measure(
      samples(30, (side, _t, f) => (side === 'R' ? { ...f, ...none } : f)),
      standAll(),
      { reference: samples(30) },
    );
    expect(one.unmeasured).toEqual([
      'c.R: no drawn vertices of the heel in frames 0–30 (31 frames)',
      'c.R: no drawn vertices of the ball in frames 0–30 (31 frames)',
      'c.R: no drawn vertices of the toe in frames 0–30 (31 frames)',
    ]);
    expect(one.pass).toBe(false);
    // only the toe box is missing, and only for two frames of a swing
    const swing = { ...standAll(), windows: [win('L', 0, 1, 'stand'), win('R', 0, 1, 'swing')] };
    const toe = measure(
      samples(30, (side, t, f) => (side === 'R' && (t === 10 / FPS || t === 11 / FPS) ? { ...f, sole: { ...f.sole!, toe: [] } } : f)),
      swing,
    );
    expect(toe.unmeasured).toContain('c.R: no drawn vertices of the toe in frames 10–11 (2 frames)');
    // a backend that does not send the vertices at all (an older sample file)
    const old = samples(30).map((s) => JSON.parse(JSON.stringify({ ...s, feet: { L: { ...s.feet.L, sole: undefined, edges: undefined }, R: s.feet.R } })) as FootContactSample);
    expect(measure(old).unmeasured.some((u) => /^c\.L: no drawn vertices/.test(u))).toBe(true);
  });

  it("a foot outside the set's floor is not measured (H4): no height there, not height 0", () => {
    const r = measure(samples(30), standAll(), { floor: (x) => (x > 0 ? 0 : null) });
    expect(r.unmeasured).toContain("c.R: outside the set's floor in frames 0–30 (31 frames)");
    expect(r.unmeasured.some((u) => u.startsWith('c.L'))).toBe(false);
    expect(r.pass).toBe(false);
  });

  it('every cast member needs a fresh evaluation, and the fresh boot is compared too', () => {
    const two = [...samples(10), ...samples(10, undefined, 'd')];
    const schedules = { c: standAll(), d: { ...standAll(), cast: 'd' } };
    const of = (fresh: FootContactSample[]) => measureFootContact({ samples: two, fresh, schedules, floor: flat, fps: FPS, reference: two });
    expect(of(two).pass).toBe(true);
    expect(of(samples(10)).unmeasured).toEqual(['d: no fresh evaluation of a sampled frame']);
    const moves = of([...samples(10, (side, _t, f) => (side === 'L' ? { ...f, ...movedMesh(f, [0.0004, 0, 0]) } : f)), ...samples(10, undefined, 'd')]);
    expect(moves.freshMismatchMm).toBeCloseTo(0.4, 6);
    expect(moves.pass).toBe(false);
  });
});

describe('no bypass: whole stances, whole feet, every channel, nothing unmeasured', () => {
  it('drift keeps its entry over the sub-phases of a stance: +4 mm to −4 mm over HS-FF and FF-HO is 8 mm (K3)', () => {
    const windows = [win('L', 0, 0.5, 'HS-FF'), win('L', 0.5, 1, 'FF-HO'), win('R', 0, 1, 'stand')];
    const slide: Edit = (side, t, f) => {
      if (side !== 'L') return f;
      const m = moved(f, [0, 0, 0.004 - 0.008 * t]);
      return { ...m, plan: { ...f.plan, phase: t < 0.5 ? 'HS' : 'FF' } };
    };
    const r = measure(samples(30, slide), { cast: 'c', version: '2.0.0', windows });
    expect(r.ikError.max).toBeCloseTo(4, 6); // within its limit: only drift sees this slide
    expect(r.drift.max).toBeCloseTo(8, 6);
    expect(r.drift.worst).toMatchObject({ point: 'heel', side: 'L', frame: 30 });
    expect(r.pass).toBe(false);
  });

  it('the frame at a sub-phase boundary still has a previous frame: a 3 mm slide there is a lock loss (K3)', () => {
    const windows = [win('L', 0, 0.49, 'FF-HO'), win('L', 0.49, 1, 'HO-TO'), win('R', 0, 1, 'stand')];
    const r = measure(
      samples(30, (side, t, f) => (side === 'L' && t >= 0.49 ? moved(f, [0.003, 0, 0]) : f)),
      { cast: 'c', version: '2.0.0', windows },
    );
    expect(r.lockLoss.unexplained.filter((l) => l.kind === 'slide').map((l) => [l.point, l.frame])).toEqual([['ball', 15]]);
  });

  it('a swing ends the stance: the next landing has its own entry', () => {
    const windows = [win('L', 0, 0.3, 'stand'), win('L', 0.3, 0.7, 'swing'), win('L', 0.7, 1, 'stand'), win('R', 0, 1, 'stand')];
    const r = measure(
      samples(30, (side, t, f) => {
        if (side !== 'L' || t <= 0.3) return f;
        const m = moved(f, [0, t < 0.7 ? 0.03 : 0, 0.5]);
        return {
          ...m,
          ankleTarget: m.ankle,
          joints: { ...f.joints, hip: shift(f.joints.hip, [0, 0, 0.5]), knee: shift(f.joints.knee, [0, 0, 0.5]), ankle: m.ankle },
          plan: { ...f.plan, heel: m.heel, ball: m.ball, tip: m.tip },
        };
      }),
      { cast: 'c', version: '2.0.0', windows },
    );
    expect(r.drift.max).toBe(0);
  });

  it('penetration is the depth of the deepest point under the floor below it, not of the lowest point (K2)', () => {
    // a platform 0.12 m high from z = 0.2: the tip stands in it, the lowest points of the foot do not
    const step = (_x: number, z: number) => (z >= 0.2 ? 0.12 : 0);
    const low: Edit = (_s, _t, f) => ({ ...f, regionMin: { heel: f.heel, ball: f.ball, toe: f.ball }, meshMin: f.ball });
    const r = measureFootContact({ samples: samples(10, low), schedules: { c: standAll() }, floor: step, fps: FPS });
    expect(r.penetration.max).toBeCloseTo(120, 6);
    // the drawn outline is tested too: a sole edge 5 mm in a kerb beside the foot
    const kerb = (x: number) => (x > 0.14 ? 0.005 : 0);
    const edge: Edit = (side, _t, f) => (side === 'L' ? { ...f, outline: [[0.145, 0, 0.1]] } : f);
    expect(measureFootContact({ samples: samples(10, edge), schedules: { c: standAll() }, floor: kerb, fps: FPS }).penetration.max).toBeCloseTo(5, 6);
    expect(measureFootContact({ samples: samples(10), schedules: { c: standAll() }, floor: kerb, fps: FPS }).penetration.max).toBe(0);
  });

  it('the planned foot has points across its whole sole: a 16 mm post under it is found wherever it stands (K2)', () => {
    // regression: three rows of points 47 mm apart: a post between two rows was not in any of them
    const plan = synthetic({ actions: [] });
    const { origin } = plan.stances[0].footprint;
    const drawn = [plannedSample(plan, 0, 0, 'procedural')];
    for (const x of [-0.04, -0.03, -0.016, 0.006, 0.02, 0.03])
      for (const z of [-0.05, 0.03, 0.11, 0.2]) {
        const post = (a: number, b: number) => (a > origin[0] + x && a < origin[0] + x + 0.016 && b > origin[2] + z && b < origin[2] + z + 0.016 ? 0.02 : 0);
        expect(measureFootContact({ samples: drawn, schedules: { c: contactSchedule(plan) }, floor: post, fps: FPS }).penetration.max, `post at ${x}, ${z}`).toBeCloseTo(20, 0);
      }
  });

  it('without resampling (Cycles) a knee pop, a pelvis jump and a root jump are discontinuities (K4)', () => {
    const at = (edit: (s: FootContactSample) => FootContactSample) => measure(samples(40).map((s) => (s.frame >= 21 ? edit(s) : s)));
    const feet = (s: FootContactSample, e: (f: FootSampleSide) => FootSampleSide) => ({ ...s, feet: { L: e(s.feet.L), R: e(s.feet.R) } });
    const pop = at((s) => ({ ...s, feet: { ...s.feet, L: { ...s.feet.L, joints: { ...s.feet.L.joints, knee: [0.13, 0.5, 0.02] } } } }));
    expect(pop.discontinuities.map((d) => d.channel)).toEqual(['knee.L']);
    expect(pop.discontinuities[0].jump).toBeCloseTo(30, 0);
    expect(pop.pass).toBe(false);
    expect(at((s) => ({ ...s, root: [0.05, 0, 0] })).discontinuities).toMatchObject([{ channel: 'root', unit: 'mm' }]);
    const hips = at((s) => feet(s, (f) => ({ ...f, joints: { ...f.joints, hip: shift(f.joints.hip, [0, -0.02, 0]) } })));
    expect(hips.discontinuities.map((d) => d.channel)).toEqual(expect.arrayContaining(['pelvis', 'hip.L', 'hip.R']));
    // one frame off and back is caught as well
    const blip = measure(samples(40).map((s) => (s.frame === 21 ? { ...s, root: [0.05, 0, 0] } : s)));
    expect(blip.discontinuities.map((d) => d.channel)).toContain('root');
  });

  it('without resampling a knee that points outwards bends without a finding, and its pop is one', () => {
    // a cinematic body: at rest its knees point about 10° outwards; the left leg swings, 0.25 m up and down in 0.4 s
    const swinging = { ...standAll(), windows: [win('L', 0, 2, 'swing'), win('R', 0, 2, 'stand')] };
    const outwards = (deg: number, pop = 0): FootContactSample[] =>
      samples(40, (side, t, f) => {
        const lift: V3 = [0, side === 'L' ? 0.125 * (1 - Math.cos((2 * Math.PI * t) / 0.4)) : 0, 0];
        const m = moved(f, lift);
        const yaw = ((side === 'L' ? 1 : -1) * (deg + (side === 'L' && t > 0.7 ? pop : 0)) * Math.PI) / 180;
        return {
          ...m,
          ankleTarget: m.ankle,
          joints: { ...m.joints, hip: f.joints.hip, knee: kneeOf(f.joints.hip, m.ankle, yaw, 0.43, 0.43), ankle: m.ankle },
          plan: { ...f.plan, heel: m.heel, ball: m.ball, tip: m.tip },
        };
      });
    const found = (s: FootContactSample[]) => measure(s, swinging).discontinuities.map((d) => `${d.channel} ${Math.round(d.t1 * FPS)}`);
    expect(found(outwards(0))).toEqual([]);
    expect(found(outwards(10))).toEqual([]);
    expect(found(outwards(10, 3))).toEqual(['knee.L 22']);
  });

  it('with the plan as reference every position is compared with the planned step (K4)', () => {
    const plan = samples(40);
    const swinging = { ...standAll(), windows: [win('L', 0, 2, 'swing'), win('R', 0, 2, 'stand')] };
    // the foot of a swinging leg pitches by 5 mm at the tip in one frame: ankle and knee are on plan
    const drawn = plan.map((s) => (s.frame >= 21 ? { ...s, feet: { ...s.feet, L: { ...s.feet.L, tip: shift(s.feet.L.tip, [0, 0.005, 0]) } } } : s));
    expect(measure(drawn, swinging).discontinuities).toEqual([]);
    expect(measure(drawn, swinging).discontinuityCheck).toEqual({ method: 'frame-steps', channels: ['root', 'heading', 'pelvis', 'ankle', 'hip', 'knee', 'boot', 'toe-box'] });
    const r = measure(drawn, swinging, { reference: plan });
    expect(r.discontinuities.map((d) => d.channel)).toEqual(['tip.L']);
    expect(r.discontinuityCheck.method).toBe('plan-steps');
  });

  it('with resampling a root jump is found in the root channel (K4)', () => {
    const root = (t: number): V3 => [0, 0, t + (t >= 0.51 ? 0.05 : 0)];
    const s = samples(30).map((x) => ({ ...x, root: root(x.t) }));
    const r = measure(s, standAll(), { resample: (t) => [{ ...s[0], frame: -1, t, root: root(t) }] });
    expect(r.discontinuities.map((d) => d.channel)).toEqual(['root']);
    expect(r.discontinuities[0].t0).toBeLessThan(0.51);
    expect(r.discontinuities[0].jump).toBeCloseTo(50, 0);
  });

  it('what is not measured does not pass: no samples, no schedule, frames outside it, no IK data, values that are not finite (K6)', () => {
    const still = samples(30);
    expect(measureOwn(still).unmeasured).toEqual([]);
    const cases: Array<[string, ReturnType<typeof measure>, RegExp]> = [
      ['no samples', measure([]), /no samples/],
      [
        'a cast member that is scheduled but not sampled',
        measureFootContact({ samples: still, schedules: { c: standAll(), d: { ...standAll(), cast: 'd' } }, floor: flat, fps: FPS }),
        /^d: scheduled/,
      ],
      ['no schedule of the cast member', measureFootContact({ samples: still, schedules: {}, floor: flat, fps: FPS }), /^c: no contact schedule/],
      ['an empty schedule', measure(still, { cast: 'c', version: '2.0.0', windows: [] }), /c\.L: no stance window/],
      ['no window of one foot', measure(still, { cast: 'c', version: '2.0.0', windows: [win('L', 0, 1, 'stand')] }), /c\.R: no stance window/],
      ['frames of another time', measureOwn(still.map((s) => ({ ...s, t: Math.max(0, s.t - 1 / FPS) }))), /^c: drawn at another time than that of the frame in frames 1–30 \(30 frames\)$/],
      [
        'other sole vertices than the plan follows',
        measure(samples(30, (side, _t, f) => (side === 'L' ? { ...f, sole: { ...f.sole!, heel: f.sole!.heel.slice(0, 1) } } : f)), standAll(), { reference: still }), // prettier-ignore
        /^c\.L: no drawn vertices of the sole of the measured boot in frames 0–30/,
      ],
      ['frames past the schedule', measure(still, standAll(0.5)), /c\.L: frames outside the contact schedule: 16–30 \(15 frames\)/],
      ['a planned body without IK targets', measure(samples(30, (_s, _t, f) => ({ ...f, ankleTarget: null }))), /no IK target or planned point/],
      ['a frame that was not sampled', measure(still.filter((s) => s.frame !== 7)), /no samples of frames 7 /],
      ['a schedule without the plan, and no planned samples', measure(still), /^c: the schedule carries no plan to compare the drawn boots with$/],
      ['a floor without a height', measureFootContact({ samples: still, schedules: { c: standAll() }, floor: () => NaN, fps: FPS }), /not finite/],
      ['a joint that is not finite', measure(samples(30, (side, _t, f) => (side === 'R' ? { ...f, joints: { ...f.joints, knee: [NaN, 0, 0] } } : f))), /c\.R: values that are not finite/],
    ];
    for (const [what, r, message] of cases) {
      expect(r.pass, what).toBe(false);
      expect(
        r.unmeasured.some((u) => message.test(u)),
        `${what}: ${r.unmeasured.join(' | ')}`,
      ).toBe(true);
      expect(summarize(r, { backend: 'threejs', locomotion: '2.0.0', report: 'x.json' }).unmeasured, what).toEqual(r.unmeasured);
    }
    // the legacy body has no leg IK: only its IK error is n/a
    const legacy = still.map((s) => ({ ...s, locomotion: '1.0.0' as const, feet: { L: { ...s.feet.L, ankleTarget: null }, R: { ...s.feet.R, ankleTarget: null } } }));
    expect(measure(legacy, { ...standAll(), version: '1.0.0' }).unmeasured).toEqual([]);
  });

  it('a swinging foot without an IK target, frames cut off the ends and a schedule of another locomotion model do not pass (K6)', () => {
    const swinging = { ...standAll(), windows: [win('L', 0, 1, 'stand'), win('R', 0, 0.3, 'stand'), win('R', 0.3, 0.7, 'swing'), win('R', 0.7, 1, 'stand')] };
    // the ankle target is missing only while the foot swings, where its steps would be compared with it
    const swing = measure(
      samples(30, (side, t, f) => (side === 'R' && t > 0.3 && t < 0.7 ? { ...f, ankleTarget: null } : f)),
      swinging,
      { reference: samples(30) },
    );
    expect(swing.unmeasured).toEqual(['c.R: no IK target or planned point in frames 10–20 (11 frames)']);
    expect(swing.pass).toBe(false);

    const still = samples(30);
    expect(measureOwn(still, standAll(), { frames: 31 }).unmeasured).toEqual([]);
    expect(measureOwn(still.slice(3), standAll(), { frames: 31 }).unmeasured).toEqual(['c: no samples of frames 0–2 (3 frames)']);
    expect(measureOwn(still.slice(0, -2), standAll(), { frames: 31 }).unmeasured).toEqual(['c: no samples of frames 29–30 (2 frames)']);

    const legacy = still.map((s) => ({ ...s, locomotion: '1.0.0' as const, feet: { L: { ...s.feet.L, ankleTarget: null }, R: { ...s.feet.R, ankleTarget: null } } }));
    const other = measure(legacy);
    expect(other.unmeasured).toEqual(['c: drawn with locomotion 1.0.0, scheduled with 2.0.0']);
    expect(other.pass).toBe(false);
  });

  it('a reference that does not cover the samples switches no check off: the jump is found and the frames are listed (K6)', () => {
    const plan = samples(40);
    const jumped = plan.map((s) => (s.frame >= 21 ? { ...s, root: [0.05, 0, 0] as V3 } : s));
    for (const [what, reference] of [
      ['the first 15 frames', plan.slice(0, 15)],
      ['two frames', plan.slice(0, 2)],
      ['none', []],
      ['another cast member', plan.map((s) => ({ ...s, cast: 'd' }))],
    ] as const) {
      const r = measure(jumped, standAll(2), { reference: [...reference] });
      expect(
        r.discontinuities.map((d) => d.channel),
        what,
      ).toEqual(['root']);
      expect(r.unmeasured, what).toMatchObject([expect.stringMatching(/^c: no reference sample of frames /)]);
      expect(r.discontinuityCheck.method, what).toBe('frame-steps');
    }
    expect(measure(jumped, standAll(2), { reference: plan }).unmeasured).toEqual([]);
  });

  it('a backend that cannot resample passes the exact plan: the schedule carries the planned steps (recoil, hard corner)', () => {
    // the neighbour rule reported the planned recoil of archive-001 S09, 002 S08 and 003 S08 (2.0–2.8 mm off) as a jump
    const plans: CharacterPlan[] = [];
    for (const [dir, id] of [
      ['archive-001-the-last-signal', 'S09'],
      ['archive-002-the-unsent-reply', 'S08'],
    ]) {
      const spec = parseProductionSpec(JSON.parse(fs.readFileSync(`projects/${dir}/project.json`, 'utf8')));
      const i = spec.shots.findIndex((s) => s.id === id);
      plans.push(...Object.values(planShot(spec, i, { pins: [] }).plans));
    }
    expect(plans).toHaveLength(4);
    plans.push(
      synthetic({
        actions: [
          {
            clip: 'walk',
            start: 0.5,
            speed: 1.42,
            path: [
              [0, 0, 3],
              [2.1, 0, 5.1],
            ],
          },
        ],
      }),
    );
    for (const plan of plans) {
      const drawn = Array.from({ length: Math.floor(plan.horizon * FPS) }, (_, k) => plannedSample(plan, k / FPS, k, 'identity', 'cycles'));
      // what the Cycles backend calls: samples and schedules, nothing else
      const input = { samples: drawn, schedules: { [plan.cast]: contactSchedule(plan) }, floor: flat, fps: FPS };
      const r = measureFootContact(input);
      expect(r.discontinuities, plan.cast).toEqual([]);
      // (the sole of a body that nobody measured is not known, which is said)
      const { sole } = plan.drawers.identity.foot;
      expect(r.unmeasured, plan.cast).toEqual(sole ? [] : [`${plan.cast}: the identity body was measured without its sole (npm run fae -- characters measure)`]);
      expect(r.ikError.max, plan.cast).toBeLessThan(1e-9);
      expect(r.discontinuityCheck, plan.cast).toEqual({ method: 'plan-steps', channels: ['root', 'heading', 'pelvis', 'ankle', 'heel', 'ball', 'tip', 'hip', 'knee', 'boot', 'toe-box'] });
      // a drawn boot 5 mm off its bone for a while, over a skeleton that stays on the plan
      const boot = (s: FootContactSample): FootContactSample => ({
        ...s,
        feet: {
          ...s.feet,
          L: { ...s.feet.L, sole: { ...s.feet.L.sole!, heel: s.feet.L.sole!.heel.map((p) => shift(p, [0, 0.005, 0])), foot: s.feet.L.sole!.foot.map((p) => shift(p, [0, 0.005, 0])) } },
        },
      });
      const loose = measureFootContact({ ...input, samples: drawn.map((s) => (s.t >= 1 && s.t < 1.2 ? boot(s) : s)) });
      expect(new Set(loose.discontinuities.map((d) => d.channel)), plan.cast).toEqual(new Set(['boot.L']));
      expect(loose.discontinuities.length, plan.cast).toBe(2);
      // and a jump of 3 mm in the middle of the recoil is found
      const off = drawn.map((s) => (s.t >= 2.05 ? { ...s, root: shift(s.root, [0, 0, 0.003]) } : s));
      expect(
        measureFootContact({ ...input, samples: off }).discontinuities.map((d) => d.channel),
        plan.cast,
      ).toEqual(['root']);
    }
  });

  it('an ankle off its target while the sole is on plan: a foot-geometry-mismatch warning, and over 5 mm an IK error (K5)', () => {
    const ankle = (mm: number) =>
      measure(
        samples(30, (side, t, f) => (side === 'L' ? { ...f, ankle: shift(f.ankle, [0, 0, (t < 0.5 ? mm : mm - 1) / 1000]) } : f)),
        standAll(),
        { reference: samples(30) },
      );
    const r = ankle(4.9);
    expect(r.warnings).toMatchObject([{ code: 'foot-geometry-mismatch', cast: 'c', side: 'L', frame: 0, frames: 31 }]);
    expect(r.warnings[0].valueMm).toBeCloseTo(4.9, 6);
    expect(r.ikError.max).toBeCloseTo(4.9, 6);
    expect(r.pass).toBe(true);
    // regression: metrics 2.3.0 passed a sole that stands right under an ankle that is 10 mm off
    const off = ankle(10);
    expect(off.ikError).toMatchObject({ violations: 31, worst: { side: 'L', point: 'ankle' } });
    expect(off.pass).toBe(false);
    // regression: the shot record lost it, so nobody saw it outside the report file
    expect(summarize(r, { backend: 'cycles', locomotion: '2.0.0', report: 'x.json' })).toMatchObject({ pass: true, warnings: r.warnings });
    expect(measure(samples(30, (_s, _t, f) => ({ ...f, ankle: shift(f.ankle, [0, 0, 0.0019]) }))).warnings).toEqual([]);
  });

  // regression: metrics 2.5.0 passed a kneeling knee that hovered 9.6 mm over the floor in Blender, and one that slid 15 mm over it
  it('a kneeling knee is a contact: it neither slides nor hovers nor sinks, and any knee is where the plan has it', () => {
    const plan = synthetic({ actions: [{ clip: 'kneel', start: 0.4, end: 3 }], horizon: 5 });
    const drawn = Array.from({ length: Math.floor(plan.horizon * FPS) }, (_, k) => plannedSample(plan, k / FPS, k, 'identity', 'cycles'));
    // the drawn knee of one side by so much (m) in the frames from t0 on
    const by = (side: Side, d: V3, t0 = 0) =>
      measureFootContact({
        samples: drawn.map((s) => (s.t >= t0 ? { ...s, feet: { ...s.feet, [side]: { ...s.feet[side], joints: { ...s.feet[side].joints, knee: shift(s.feet[side].joints.knee, d) } } } } : s)),
        schedules: { [plan.cast]: contactSchedule(plan) },
        floor: flat,
        fps: FPS,
      });
    expect(by('R', [0, 0, 0])).toMatchObject({ drift: { violations: 0 }, lift: { violations: 0 }, penetration: { violations: 0 }, ikError: { violations: 0 } });
    expect(by('R', [0, 0.0029, 0]).lift.violations).toBe(0);
    expect(by('R', [0, 0.0031, 0]).lift.worst).toMatchObject({ side: 'R', point: 'knee' });
    expect(by('R', [0, 0.0031, 0]).lift.violations).toBeGreaterThan(30);
    expect(by('R', [0, -0.0021, 0]).penetration.worst).toMatchObject({ side: 'R', point: 'knee' });
    expect(by('R', [0, 0, 0.0051], 2).drift.worst).toMatchObject({ side: 'R', point: 'knee' });
    // the other knee stands: it has no floor to rest on, and is wrong only where the plan does not have it
    expect(by('L', [0, 0.0049, 0])).toMatchObject({ lift: { violations: 0 }, ikError: { violations: 0 } });
    expect(by('L', [0, 0.0051, 0]).ikError).toMatchObject({ violations: drawn.length, worst: { side: 'L', point: 'knee' } });
  });

  it('tilt is the roll of the sole (medial and lateral edge); heel against ball is pitch (K12)', () => {
    const edges =
      (roll: number): Edit =>
      (side, _t, f) => ({ ...f, heel: shift(f.heel, [0, 0.003, 0]), edges: { medial: [0, 0, 0.17], lateral: [side === 'L' ? 0.15 : -0.15, roll, 0.17] } });
    const flatFoot = measure(samples(10, edges(0)));
    expect([flatFoot.tilt.max, flatFoot.tilt.n]).toEqual([0, 22]);
    expect(flatFoot.pitch.max).toBeCloseTo(3, 6);
    expect(measure(samples(10, edges(0.0025))).tilt.max).toBeCloseTo(2.5, 6);
    // no drawn edges: nothing to measure, and the foot is reported as not measured
    const none = measureOwn(samples(10, (_s, _t, f) => ({ ...f, edges: null })));
    expect(none.tilt.n).toBe(0);
    expect(none.unmeasured).toEqual(['c.L: no drawn vertices of the ball in frames 0–10 (11 frames)', 'c.R: no drawn vertices of the ball in frames 0–10 (11 frames)']);
  });
});
