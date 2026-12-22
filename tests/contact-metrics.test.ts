/**
 * The six owner metrics (contact-metrics.ts) on hand-made trajectories with known drift, penetration, lift, IK error,
 * discontinuities and lock loss: each limit is tested just inside and just outside.
 */
import { describe, expect, it } from 'vitest';
import {
  FOOT_CONTACT_LIMITS,
  distribution,
  driftFromEntry,
  measureFootContact,
  penetrationOf,
  plannedError,
  skateSeries,
  summarize,
  type FootContactSample,
  type FootSampleSide,
} from '../src/engines/character/contact-metrics.js';
import type { ContactPoint, ContactSchedule, ContactWindow, Side, V3 } from '../src/engines/character/gait/types.js';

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
  return {
    heel,
    ball,
    tip,
    ankle,
    ankleTarget: ankle,
    miss: 0,
    regionMin: { heel, ball, toe: tip },
    meshMin: [x, 0, 0.1],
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
const shift = (p: V3, d: V3): V3 => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
/** Move the whole drawn foot (plan unchanged). */
function moved(f: FootSampleSide, d: V3): FootSampleSide {
  return {
    ...f,
    heel: shift(f.heel, d),
    ball: shift(f.ball, d),
    tip: shift(f.tip, d),
    ankle: shift(f.ankle, d),
    regionMin: { heel: shift(f.regionMin.heel, d), ball: shift(f.regionMin.ball, d), toe: shift(f.regionMin.toe, d) },
    meshMin: shift(f.meshMin, d),
  };
}

describe('primitives', () => {
  it('driftFromEntry, skateSeries, penetrationOf and plannedError', () => {
    expect(
      driftFromEntry([
        [0, 0, 0],
        [0.003, 0, 0.004],
        [0, 0, 0],
      ]),
    ).toEqual([0, 0.005, 0]);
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
    const r = measure(samples(30));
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
        return { ...m, meshMin: [m.meshMin[0], -mm / 1000, m.meshMin[2]], plan: { phase: 'swing', contact: [] } };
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
    expect(why.lockLoss.unexplained.filter((l) => l.side === 'L')).toEqual([]);
    expect(why.lockLoss.explained.every((l) => l.reason === 'turn-step')).toBe(true);
    expect(why.lockLoss.explained.length).toBeGreaterThan(0);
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
    const r = measure(samples(10));
    const s = summarize(r, { backend: 'cycles', locomotion: '2.0.0', report: 'qc/foot-contact/S01.json' });
    expect(s).toEqual({
      version: '2.0.0',
      backend: 'cycles',
      locomotion: '2.0.0',
      pass: true,
      maxMm: { drift: 0, penetration: 0, lift: 0, ikError: 0 },
      discontinuities: 0,
      unexplainedLockLoss: 0,
      freshMismatchMm: 0,
      report: 'qc/foot-contact/S01.json',
    });
    expect(r.limits).toEqual(FOOT_CONTACT_LIMITS);
  });
});
