/**
 * Foot-contact metrics: the six owner metrics of P0 foot sliding (docs/FOOT_CONTACT.md), measured on
 * per-frame samples of the drawn body against the contact windows of the plan (or of the legacy schedule for a pinned
 * production) — never against the model being measured.
 *
 * | metric                | limit | definition |
 * | stance drift          | 5 mm  | 3-D distance of an active contact point from where it was at its window's first frame |
 * | ground penetration    | 2 mm  | depth below the floor of the lowest drawn point of a foot, over all frames |
 * | unintended stance lift| 3 mm  | height above the floor of an active contact point (the 'all' rule: every listed point) |
 * | IK foot-contact error | 5 mm  | 3-D distance of an active point from its planned position (n/a without leg IK: legacy) |
 * | discontinuities       | 0     | a jump of > 1 mm (or 0.5°) that survives bisection to 0.1 ms; without resampling, a frame step that differs from the planned step by > 2 mm |
 * | unexplained lock loss | 0     | a stance frame > 3 mm above or > 2 mm below the floor, > 2 mm horizontal per frame, or > 5 mm from plan, without a reason code on its own foot and window |
 *
 * Pure (no three, no file access). Motion QC calls the primitives with its own thresholds.
 */
import type { ContactPoint, ContactSchedule, ContactWindow, Drawer, FootPhase, ReasonCode, Side, V3 } from './gait/types.js';

export const FOOT_CONTACT_LIMITS = { driftMm: 5, penetrationMm: 2, liftMm: 3, ikErrorMm: 5, discontinuities: 0, unexplainedLockLoss: 0 } as const;

/** Thresholds of the lock-loss and discontinuity rules (mm, degrees, seconds). */
export const LOCK_LOSS = { aboveMm: 3, belowMm: 2, slideMm: 2, planMm: 5 } as const;
export const DISCONTINUITY = { jumpMm: 1, jumpDeg: 0.5, bisectTo: 1e-4, frameStepMm: 2 } as const;

export interface FootSampleSide {
  /** bone-attached reference points (heel = the foot's heelPivot) */
  heel: V3;
  ball: V3;
  tip: V3;
  ankle: V3;
  /** null: legacy model 1 (no leg IK) */
  ankleTarget: V3 | null;
  miss: number | null;
  regionMin: { heel: V3; ball: V3; toe: V3 };
  meshMin: V3;
  joints: { hip: V3; knee: V3; ankle: V3; toe: V3 };
  plan: { phase: FootPhase; contact: ContactPoint[]; reason?: ReasonCode } & Partial<Record<ContactPoint, V3>>;
}

export interface FootContactSample {
  frame: number;
  t: number;
  cast: string;
  drawer: Drawer;
  backend: 'threejs' | 'cycles';
  locomotion: '2.0.0' | '1.0.0';
  root: V3;
  heading: number;
  feet: Record<Side, FootSampleSide>;
}

export interface Distribution {
  max: number;
  p50: number;
  p95: number;
  p99: number;
  n: number;
  violations: number;
  worst?: { cast: string; side: Side; frame: number; t: number; point: string };
}

export interface LockLossFrame {
  cast: string;
  side: Side;
  frame: number;
  t: number;
  point: ContactPoint;
  kind: 'lift' | 'sink' | 'slide' | 'plan';
  valueMm: number;
  window: number;
  reason?: ReasonCode;
}

export interface Discontinuity {
  cast: string;
  side?: Side;
  channel: string;
  t0: number;
  t1: number;
  jump: number;
  unit: 'mm' | 'deg';
}

export interface FrameRow {
  cast: string;
  side: Side;
  frame: number;
  t: number;
  phase: FootPhase | 'none';
  driftMm: number;
  liftMm: number;
  penetrationMm: number;
  ikErrorMm: number | null;
}

export interface ContactReport {
  limits: typeof FOOT_CONTACT_LIMITS;
  drift: Distribution;
  skate: Distribution;
  penetration: Distribution;
  lift: Distribution;
  tilt: Distribution;
  ikError: Distribution;
  ankleError: Distribution;
  landingSkate: Distribution;
  discontinuities: Discontinuity[];
  lockLoss: { unexplained: LockLossFrame[]; explained: LockLossFrame[] };
  freshMismatchMm: number;
  rows: FrameRow[];
  pass: boolean;
}

/** What the shot record keeps (ShotState.footContact): small; the full report is a file. */
export interface FootContactSummary {
  version: string;
  backend: 'threejs' | 'cycles';
  locomotion: '2.0.0' | '1.0.0';
  pass: boolean;
  maxMm: { drift: number; penetration: number; lift: number; ikError: number };
  discontinuities: number;
  unexplainedLockLoss: number;
  freshMismatchMm: number;
  report: string;
}

export const CONTACT_METRICS_VERSION = '2.0.0';

// ---------------------------------------------------------------------------------------------------------------------
// primitives (shared with motion/qc.ts)

const d3 = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 3-D distance of each point from the first one (m). */
export function driftFromEntry(points: readonly V3[]): number[] {
  return points.map((p) => (points.length ? d3(p, points[0]) : 0));
}

/** Horizontal displacement of each point since the previous one (m); the first is 0. */
export function skateSeries(points: readonly V3[]): number[] {
  return points.map((p, i) => (i === 0 ? 0 : Math.hypot(p[0] - points[i - 1][0], p[2] - points[i - 1][2])));
}

/** Depth below the floor (m, > 0 = below) of each lowest point. */
export function penetrationOf(minY: readonly number[], floor: readonly number[]): number[] {
  return minY.map((y, i) => floor[i] - y);
}

/** 3-D distance of each achieved point from its planned point (m). */
export function plannedError(achieved: readonly V3[], planned: readonly V3[]): number[] {
  return achieved.map((p, i) => d3(p, planned[i]));
}

// ---------------------------------------------------------------------------------------------------------------------

interface Val {
  v: number;
  cast: string;
  side: Side;
  frame: number;
  t: number;
  point: string;
}

/** Nearest-rank percentile of sorted values. */
function pct(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

export function distribution(vals: readonly Val[], limit: number | null): Distribution {
  if (!vals.length) return { max: 0, p50: 0, p95: 0, p99: 0, n: 0, violations: 0 };
  const sorted = vals.map((x) => x.v).sort((a, b) => a - b);
  let worst = vals[0];
  for (const x of vals) if (x.v > worst.v) worst = x;
  return {
    max: worst.v,
    p50: pct(sorted, 0.5),
    p95: pct(sorted, 0.95),
    p99: pct(sorted, 0.99),
    n: vals.length,
    violations: limit === null ? 0 : vals.filter((x) => x.v > limit + 1e-9).length,
    worst: { cast: worst.cast, side: worst.side, frame: worst.frame, t: worst.t, point: worst.point },
  };
}

const POINTS: readonly ContactPoint[] = ['heel', 'ball', 'tip'];

/** Knee flexion (degrees) from the joint positions. */
function kneeAngle(j: FootSampleSide['joints']): number {
  const a: V3 = [j.hip[0] - j.knee[0], j.hip[1] - j.knee[1], j.hip[2] - j.knee[2]];
  const b: V3 = [j.ankle[0] - j.knee[0], j.ankle[1] - j.knee[1], j.ankle[2] - j.knee[2]];
  const c = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.max(1e-12, Math.hypot(...a) * Math.hypot(...b));
  return 180 - (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
}

type Channel = { name: string; unit: 'mm' | 'deg'; get: (s: FootSampleSide) => V3 | number };
const CHANNELS: readonly Channel[] = [
  { name: 'ankle', unit: 'mm', get: (s) => s.ankle },
  { name: 'heel', unit: 'mm', get: (s) => s.heel },
  { name: 'ball', unit: 'mm', get: (s) => s.ball },
  { name: 'tip', unit: 'mm', get: (s) => s.tip },
  { name: 'knee', unit: 'mm', get: (s) => s.joints.knee },
  { name: 'knee-angle', unit: 'deg', get: (s) => kneeAngle(s.joints) },
];

function delta(a: V3 | number, b: V3 | number, unit: 'mm' | 'deg'): number {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b);
  return d3(a as V3, b as V3) * (unit === 'mm' ? 1000 : 1);
}

/** Narrow [t0, t1] (where the channel changes by more than `limit`) down to `bisectTo`; the jump that survives, or null. */
function bisectJump(at: (t: number) => V3 | number, t0: number, t1: number, unit: 'mm' | 'deg', limit: number): { t0: number; t1: number; jump: number } | null {
  let a = t0;
  let b = t1;
  let va = at(a);
  let vb = at(b);
  if (delta(va, vb, unit) <= limit) return null;
  while (b - a > DISCONTINUITY.bisectTo) {
    const m = (a + b) / 2;
    const vm = at(m);
    if (delta(va, vm, unit) >= delta(vm, vb, unit)) {
      b = m;
      vb = vm;
    } else {
      a = m;
      va = vm;
    }
  }
  const jump = delta(va, vb, unit);
  return jump > limit ? { t0: a, t1: b, jump } : null;
}

export interface MeasureInput {
  samples: FootContactSample[];
  fresh?: FootContactSample[];
  schedules: Record<string, ContactSchedule>;
  floor: (x: number, z: number) => number;
  fps: number;
  /** re-sample the drawn body at any time (Three.js host): discontinuities are confirmed by bisection */
  resample?: (t: number) => FootContactSample[];
}

/** Windows of a side whose span contains t (stance windows: active points). */
function windowAt(ws: readonly ContactWindow[], side: Side, t: number): { w: ContactWindow; i: number } | null {
  let found: { w: ContactWindow; i: number } | null = null;
  ws.forEach((w, i) => {
    if (w.side === side && w.active.length && t >= w.t0 - 1e-9 && t <= w.t1 + 1e-9) found = { w, i };
  });
  return found;
}

export function measureFootContact(input: MeasureInput): ContactReport {
  const drift: Val[] = [];
  const skate: Val[] = [];
  const pen: Val[] = [];
  const lift: Val[] = [];
  const tilt: Val[] = [];
  const ik: Val[] = [];
  const ankleErr: Val[] = [];
  const landing: Val[] = [];
  const disc: Discontinuity[] = [];
  const unexplained: LockLossFrame[] = [];
  const explained: LockLossFrame[] = [];
  const rows: FrameRow[] = [];
  const byCast = new Map<string, FootContactSample[]>();
  for (const s of input.samples) byCast.set(s.cast, [...(byCast.get(s.cast) ?? []), s]);
  for (const [cast, list] of byCast) {
    const frames = [...list].sort((a, b) => a.frame - b.frame);
    const ws = input.schedules[cast]?.windows ?? [];
    for (const side of ['L', 'R'] as const) {
      // per window: entry positions and previous-frame positions of the active points
      const entry = new Map<string, V3>();
      const prev = new Map<string, V3>();
      for (const s of frames) {
        const f = s.feet[side];
        const at = windowAt(ws, side, s.t);
        const row: FrameRow = { cast, side, frame: s.frame, t: s.t, phase: f.plan.phase ?? 'none', driftMm: 0, liftMm: 0, penetrationMm: 0, ikErrorMm: null };
        // penetration: the lowest drawn point of the foot, every frame
        const lows = [f.regionMin.heel, f.regionMin.ball, f.regionMin.toe, f.meshMin];
        let depth = -Infinity;
        for (const p of lows) depth = Math.max(depth, (input.floor(p[0], p[2]) - p[1]) * 1000);
        pen.push({ v: Math.max(0, depth), cast, side, frame: s.frame, t: s.t, point: 'foot' });
        row.penetrationMm = Math.max(0, depth);
        if (f.ankleTarget) ankleErr.push({ v: d3(f.ankle, f.ankleTarget) * 1000, cast, side, frame: s.frame, t: s.t, point: 'ankle' });
        if (at) {
          const { w, i } = at;
          const reason = w.reason ?? f.plan.reason;
          for (const pt of w.active) {
            const key = `${i}:${pt}`;
            const p = f[pt];
            if (!entry.has(key)) {
              entry.set(key, p);
              if (w.kind === 'HS-FF' && pt === 'heel') landing.push({ v: 0, cast, side, frame: s.frame, t: s.t, point: pt });
            }
            const e = entry.get(key)!;
            const dr = d3(p, e) * 1000;
            drift.push({ v: dr, cast, side, frame: s.frame, t: s.t, point: pt });
            row.driftMm = Math.max(row.driftMm, dr);
            const above = (p[1] - input.floor(p[0], p[2])) * 1000;
            lift.push({ v: Math.max(0, above), cast, side, frame: s.frame, t: s.t, point: pt });
            row.liftMm = Math.max(row.liftMm, Math.max(0, above));
            const pv = prev.get(key);
            const sk = pv ? Math.hypot(p[0] - pv[0], p[2] - pv[2]) * 1000 : 0;
            skate.push({ v: sk, cast, side, frame: s.frame, t: s.t, point: pt });
            const planned = f.plan[pt];
            const err = f.ankleTarget && planned ? d3(p, planned) * 1000 : null;
            if (err !== null) {
              ik.push({ v: err, cast, side, frame: s.frame, t: s.t, point: pt });
              row.ikErrorMm = Math.max(row.ikErrorMm ?? 0, err);
            }
            const losses: Array<[LockLossFrame['kind'], number]> = [];
            if (above > LOCK_LOSS.aboveMm) losses.push(['lift', above]);
            if (-above > LOCK_LOSS.belowMm) losses.push(['sink', -above]);
            if (sk > LOCK_LOSS.slideMm) losses.push(['slide', sk]);
            if (err !== null && err > LOCK_LOSS.planMm) losses.push(['plan', err]);
            for (const [kind, valueMm] of losses) {
              const lf: LockLossFrame = { cast, side, frame: s.frame, t: s.t, point: pt, kind, valueMm, window: i, ...(reason ? { reason } : {}) };
              (reason ? explained : unexplained).push(lf);
            }
            prev.set(key, p);
          }
          if (w.active.includes('heel') && w.active.includes('ball') && w.kind !== 'HS-FF')
            tilt.push({ v: Math.abs(f.heel[1] - f.ball[1]) * 1000, cast, side, frame: s.frame, t: s.t, point: 'heel-ball' });
        }
        rows.push(row);
      }
      // the second frame of each landing: horizontal heel speed right after heel strike (mm per frame)
      for (const l of landing.filter((x) => x.cast === cast && x.side === side && x.v === 0)) {
        const k = frames.findIndex((s) => s.frame === l.frame);
        if (k >= 0 && k + 1 < frames.length) l.v = Math.hypot(frames[k + 1].feet[side].heel[0] - frames[k].feet[side].heel[0], frames[k + 1].feet[side].heel[2] - frames[k].feet[side].heel[2]) * 1000;
      }
      // discontinuities
      for (const ch of CHANNELS) {
        const limit = ch.unit === 'mm' ? DISCONTINUITY.jumpMm : DISCONTINUITY.jumpDeg;
        for (let k = 1; k < frames.length; k++) {
          const a = frames[k - 1];
          const b = frames[k];
          if (b.frame !== a.frame + 1) continue;
          const step = delta(ch.get(a.feet[side]), ch.get(b.feet[side]), ch.unit);
          if (input.resample) {
            // a candidate when the step differs from its neighbours' (second difference), confirmed by bisection
            const before = k >= 2 && frames[k - 2].frame === a.frame - 1 ? delta(ch.get(frames[k - 2].feet[side]), ch.get(a.feet[side]), ch.unit) : step;
            const after = k + 1 < frames.length && frames[k + 1].frame === b.frame + 1 ? delta(ch.get(b.feet[side]), ch.get(frames[k + 1].feet[side]), ch.unit) : step;
            if (Math.abs(step - (before + after) / 2) <= limit) continue;
            const at = (t: number) => {
              const r = input.resample!(t).find((x) => x.cast === cast)!;
              return ch.get(r.feet[side]);
            };
            const j = bisectJump(at, a.t, b.t, ch.unit, limit);
            if (j) disc.push({ cast, side, channel: `${ch.name}.${side}`, t0: j.t0, t1: j.t1, jump: j.jump, unit: ch.unit });
          } else if (ch.name === 'ankle') {
            const ta = a.feet[side].ankleTarget;
            const tb = b.feet[side].ankleTarget;
            if (!ta || !tb) continue;
            const mismatch = Math.abs(step - d3(ta, tb) * 1000);
            if (mismatch > DISCONTINUITY.frameStepMm) disc.push({ cast, side, channel: `${ch.name}.${side}`, t0: a.t, t1: b.t, jump: mismatch, unit: 'mm' });
          }
        }
      }
    }
  }
  let freshMismatchMm = 0;
  if (input.fresh) {
    const key = (s: FootContactSample) => `${s.cast}:${s.frame}`;
    const seq = new Map(input.samples.map((s) => [key(s), s]));
    for (const f of input.fresh) {
      const s = seq.get(key(f));
      if (!s) continue;
      for (const side of ['L', 'R'] as const) for (const p of ['ankle', ...POINTS] as const) freshMismatchMm = Math.max(freshMismatchMm, d3(s.feet[side][p], f.feet[side][p]) * 1000);
    }
  }
  const L = FOOT_CONTACT_LIMITS;
  const report: ContactReport = {
    limits: L,
    drift: distribution(drift, L.driftMm),
    skate: distribution(skate, null),
    penetration: distribution(pen, L.penetrationMm),
    lift: distribution(lift, L.liftMm),
    tilt: distribution(tilt, null),
    ikError: distribution(ik, L.ikErrorMm),
    ankleError: distribution(ankleErr, null),
    landingSkate: distribution(landing, null),
    discontinuities: disc,
    lockLoss: { unexplained, explained },
    freshMismatchMm,
    rows,
    pass: false,
  };
  report.pass =
    report.drift.violations === 0 &&
    report.penetration.violations === 0 &&
    report.lift.violations === 0 &&
    report.ikError.violations === 0 &&
    disc.length <= L.discontinuities &&
    unexplained.length <= L.unexplainedLockLoss &&
    freshMismatchMm === 0;
  return report;
}

export function summarize(r: ContactReport, meta: { backend: 'threejs' | 'cycles'; locomotion: '2.0.0' | '1.0.0'; report: string }): FootContactSummary {
  return {
    version: CONTACT_METRICS_VERSION,
    backend: meta.backend,
    locomotion: meta.locomotion,
    pass: r.pass,
    maxMm: { drift: r.drift.max, penetration: r.penetration.max, lift: r.lift.max, ikError: r.ikError.max },
    discontinuities: r.discontinuities.length,
    unexplainedLockLoss: r.lockLoss.unexplained.length,
    freshMismatchMm: r.freshMismatchMm,
    report: meta.report,
  };
}
