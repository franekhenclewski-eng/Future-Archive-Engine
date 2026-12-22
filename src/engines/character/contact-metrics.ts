/**
 * Foot-contact metrics: the six owner metrics of P0 foot sliding (docs/FOOT_CONTACT.md), measured on
 * per-frame samples of the drawn body against the contact windows of the plan (or of the legacy schedule for a pinned
 * production) — never against the model being measured.
 *
 * | metric                | limit | definition |
 * | stance drift          | 5 mm  | 3-D distance of an active contact point from where it was when it first became active in this stance: the entry lasts over HS-FF, FF-HO, HO-TO and stand windows until a swing (or a gap) breaks the contact |
 * | ground penetration    | 2 mm  | largest depth of any drawn point of a foot below the floor under that point (not only of the lowest point: floors have levels), over all frames |
 * | unintended stance lift| 3 mm  | height above the floor of an active contact point (the 'all' rule: every listed point) |
 * | IK foot-contact error | 5 mm  | 3-D distance of an active point from its planned position (n/a without leg IK: legacy) |
 * | discontinuities       | 0     | root, pelvis, heading, ankles, contact points and leg joints: a jump of > 1 mm (or 0.5°) that survives bisection to 0.1 ms; without resampling, a frame step that differs from the planned step by > 2 mm |
 * | unexplained lock loss | 0     | a stance frame > 3 mm above or > 2 mm below the floor, > 2 mm horizontal per frame, or > 5 mm from plan, without a reason code on its own foot and window that can explain this kind of loss (EXPLAINS) |
 *
 * A pass needs measurements: whatever could not be measured (no samples, a cast member or a foot without a schedule,
 * frames outside it or not sampled, a schedule of another locomotion model, values that are not finite, no IK data on a
 * planned body, a reference that does not cover the samples) is listed in `unmeasured` and fails.
 *
 * Pure (no three, no file access). Motion QC calls the primitives with its own thresholds.
 */
import { fwd, wrap } from './gait/frame.js';
import { footOutline, footPointsOf } from './gait/foot.js';
import { hipJoints } from './gait/pelvis.js';
import { sampleAt } from './gait/plan.js';
import type { CharacterPlan, ContactPoint, ContactSchedule, ContactWindow, Drawer, FootPhase, ReasonCode, Side, V3 } from './gait/types.js';

export const FOOT_CONTACT_LIMITS = { driftMm: 5, penetrationMm: 2, liftMm: 3, ikErrorMm: 5, discontinuities: 0, unexplainedLockLoss: 0 } as const;

/** Thresholds of the lock-loss and discontinuity rules (mm, degrees, seconds). */
export const LOCK_LOSS = { aboveMm: 3, belowMm: 2, slideMm: 2, planMm: 5 } as const;
export const DISCONTINUITY = { jumpMm: 1, jumpDeg: 0.5, bisectTo: 1e-4, frameStepMm: 2 } as const;

/** Largest distance between the drawn ankle and its IK target while the active points are on plan (mm, design D14). */
export const FOOT_GEOMETRY_MM = 2;

/**
 * The kinds of lock loss each reason code can explain. A stepping foot lifts and moves; it is never under the floor, and
 * the plan already contains the step, so no code explains a sink, and only a leg that cannot reach explains being off
 * plan (and then only up to the miss that the solver reported).
 */
export const EXPLAINS: Record<ReasonCode, ReadonlySet<'lift' | 'sink' | 'slide' | 'plan'>> = {
  'out-of-reach': new Set(['lift', 'slide', 'plan'] as const),
  'turn-step': new Set(['lift', 'slide'] as const),
  'authored-step': new Set(['lift', 'slide'] as const),
  'kneel-transition': new Set(['lift', 'slide'] as const),
  settle: new Set(['lift', 'slide'] as const),
  'start-step': new Set(['lift', 'slide'] as const),
};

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
  /**
   * Drawn foot points to test against the floor under each of them (the foot's vertices, or their lower outline). The
   * lowest point of a foot is not the deepest one where the floor has levels: without the outline only the lowest
   * points and the three contact points are tested.
   */
  outline?: V3[];
  /** medial and lateral edge of the sole at the ball line: the roll of the foot about its long axis (tilt) */
  edges?: { medial: V3; lateral: V3 };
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

/** A finding that does not gate: the drawn foot does not have the geometry that the plan was made for (design D14). */
export interface ContactWarning {
  code: 'foot-geometry-mismatch';
  cast: string;
  side: Side;
  /** worst frame, its value (mm) and how many frames are over the tolerance */
  frame: number;
  t: number;
  valueMm: number;
  frames: number;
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
  /** roll of the sole about its long axis during flat stance: height difference of its edges (n = 0 without `edges`) */
  tilt: Distribution;
  /** height difference of heel and ball during flat stance (pitch about the lateral axis; companion, not gating) */
  pitch: Distribution;
  ikError: Distribution;
  ankleError: Distribution;
  landingSkate: Distribution;
  discontinuities: Discontinuity[];
  lockLoss: { unexplained: LockLossFrame[]; explained: LockLossFrame[] };
  freshMismatchMm: number;
  /** what could not be measured; anything here fails the report */
  unmeasured: string[];
  warnings: ContactWarning[];
  /** how discontinuities were looked for, and in which channels */
  discontinuityCheck: { method: 'bisection' | 'plan-steps' | 'frame-steps'; channels: string[] };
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
  /** present when something could not be measured (the shot then does not pass) */
  unmeasured?: string[];
  report: string;
}

/**
 * Version of what the metrics mean: raised whenever a stored record could pass or fail differently when measured again
 * (QC accepts a record of the current version only).
 * 2.1.0: whole stances (drift over the sub-phases), depth of every foot point under the floor below it, every channel of
 * the discontinuity rule against the plan's own steps, and `unmeasured`.
 */
export const CONTACT_METRICS_VERSION = '2.1.0';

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

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mid = (a: V3, b: V3): V3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const RAD = 180 / Math.PI;

/** Angle (degrees) between two directions. */
function angleOf(a: V3, b: V3): number {
  const c = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.max(1e-12, Math.hypot(...a) * Math.hypot(...b));
  return Math.acos(Math.max(-1, Math.min(1, c))) * RAD;
}

/** A direction as a vector whose small changes measure degrees. */
function direction(a: V3, b: V3): V3 {
  const v = sub(b, a);
  const k = RAD / Math.max(1e-12, Math.hypot(...v));
  return [v[0] * k, v[1] * k, v[2] * k];
}

/** Two-bone knee position for a hip, an ankle and the knee's forward direction (horizontal heading). */
export function kneeOf(hip: V3, ankle: V3, thigh: number, shin: number, heading: number): V3 {
  const v = sub(ankle, hip);
  const d = Math.max(1e-9, Math.hypot(...v));
  const u: V3 = [v[0] / d, v[1] / d, v[2] / d];
  const f = fwd(heading);
  const k = f[0] * u[0] + f[2] * u[2];
  let n: V3 = [f[0] - k * u[0], -k * u[1], f[2] - k * u[2]];
  const nl = Math.max(1e-9, Math.hypot(...n));
  n = [n[0] / nl, n[1] / nl, n[2] / nl];
  const a = (thigh * thigh - shin * shin + d * d) / (2 * d);
  const b = Math.sqrt(Math.max(0, thigh * thigh - a * a));
  return [hip[0] + u[0] * a + n[0] * b, hip[1] + u[1] * a + n[1] * b, hip[2] + u[2] * a + n[2] * b];
}

/**
 * The yaw of a foot along its sole (rad). A knee points where the sole does, in both renderers (runtime/legs.ts, legs.py).
 * Not from ankle to toe joint: that line stands nearly upright at heel-off, and the toe joint is beside the foot's axis.
 */
const footYaw = (f: Pick<FootSampleSide, 'heel' | 'ball'>): number => Math.atan2(f.ball[0] - f.heel[0], f.ball[2] - f.heel[2]);

/** The horizontal direction of a knee from that of its foot (rad), the inverse of `kneeOf`; NaN for a straight or a level leg. */
function kneeTurn(f: FootSampleSide): number {
  const j = f.joints;
  const v = sub(j.ankle, j.hip);
  const d = Math.hypot(...v);
  const u: V3 = [v[0] / d, v[1] / d, v[2] / d];
  const w = sub(j.knee, j.hip);
  const k = w[0] * u[0] + w[1] * u[1] + w[2] * u[2];
  const n: V3 = [w[0] - k * u[0], w[1] - k * u[1], w[2] - k * u[2]];
  if (Math.hypot(...n) < 0.005 || Math.abs(u[1]) < 0.1) return NaN;
  const back = n[1] / u[1];
  return wrap(Math.atan2(n[0] - back * u[0], n[2] - back * u[2]) - footYaw(f));
}

type Channel = { name: string; unit: 'mm' | 'deg'; side: boolean; get: (s: FootContactSample, side: Side) => V3 | number };
/** Every channel of the discontinuity rule; positions in metres, angles and directions in degrees. */
const CHANNELS: readonly Channel[] = [
  { name: 'root', unit: 'mm', side: false, get: (s) => s.root },
  { name: 'heading', unit: 'deg', side: false, get: (s) => [Math.sin(s.heading) * RAD, 0, Math.cos(s.heading) * RAD] },
  { name: 'pelvis', unit: 'mm', side: false, get: (s) => mid(s.feet.L.joints.hip, s.feet.R.joints.hip) },
  { name: 'ankle', unit: 'mm', side: true, get: (s, d) => s.feet[d].ankle },
  { name: 'heel', unit: 'mm', side: true, get: (s, d) => s.feet[d].heel },
  { name: 'ball', unit: 'mm', side: true, get: (s, d) => s.feet[d].ball },
  { name: 'tip', unit: 'mm', side: true, get: (s, d) => s.feet[d].tip },
  { name: 'hip', unit: 'mm', side: true, get: (s, d) => s.feet[d].joints.hip },
  { name: 'knee', unit: 'mm', side: true, get: (s, d) => s.feet[d].joints.knee },
  { name: 'hip-angle', unit: 'deg', side: true, get: (s, d) => direction(s.feet[d].joints.hip, s.feet[d].joints.knee) },
  { name: 'knee-angle', unit: 'deg', side: true, get: (s, d) => angleOf(sub(s.feet[d].joints.knee, s.feet[d].joints.hip), sub(s.feet[d].joints.ankle, s.feet[d].joints.knee)) },
  { name: 'ankle-angle', unit: 'deg', side: true, get: (s, d) => angleOf(sub(s.feet[d].joints.ankle, s.feet[d].joints.knee), sub(s.feet[d].joints.toe, s.feet[d].joints.ankle)) },
  { name: 'toe-angle', unit: 'deg', side: true, get: (s, d) => angleOf(sub(s.feet[d].joints.toe, s.feet[d].joints.ankle), sub(s.feet[d].tip, s.feet[d].joints.toe)) },
];

/** Change from a to b (mm or degrees), as a vector for positions and directions. */
function change(a: V3 | number, b: V3 | number, unit: 'mm' | 'deg'): V3 {
  if (typeof a === 'number' || typeof b === 'number') return [(b as number) - (a as number), 0, 0];
  const k = unit === 'mm' ? 1000 : 1;
  return [(b[0] - a[0]) * k, (b[1] - a[1]) * k, (b[2] - a[2]) * k];
}
const size = (v: V3): number => Math.hypot(v[0], v[1], v[2]);

/** Narrow [t0, t1] (where the channel changes by more than `limit`) down to `bisectTo`; the jump that survives, or null. */
function bisectJump(at: (t: number) => V3 | number, t0: number, t1: number, unit: 'mm' | 'deg', limit: number): { t0: number; t1: number; jump: number } | null {
  let a = t0;
  let b = t1;
  let va = at(a);
  let vb = at(b);
  if (size(change(va, vb, unit)) <= limit) return null;
  while (b - a > DISCONTINUITY.bisectTo) {
    const m = (a + b) / 2;
    const vm = at(m);
    if (size(change(va, vm, unit)) >= size(change(vm, vb, unit))) {
      b = m;
      vb = vm;
    } else {
      a = m;
      va = vm;
    }
  }
  const jump = size(change(va, vb, unit));
  return jump > limit ? { t0: a, t1: b, jump } : null;
}

/**
 * How far step k is from the step that its neighbours predict: the polynomial through the (up to four) nearest steps,
 * evaluated at k. Smooth motion predicts itself, also where it accelerates hard; a jump of J mm at k leaves J. At the
 * first and last step the prediction is an extrapolation: the best order counts, less the difference between the two
 * highest orders (what the extrapolation cannot tell). The plan's own steps have neither limit: MeasureInput.reference.
 */
function unevenness(steps: readonly (V3 | null)[], k: number): number | null {
  const s = steps[k];
  if (!s) return null;
  const near: number[] = [];
  const open = { [-1]: true, 1: true };
  for (let o = 1; o <= 4 && near.length < 4; o++)
    for (const dir of [-1, 1] as const) {
      if (open[dir] && near.length < 4 && steps[k + dir * o]) near.push(dir * o);
      else open[dir] = false;
    }
  if (!near.length) return null;
  const off = (from: readonly number[]) => {
    const e: V3 = [...s];
    for (const o of from) {
      let w = 1;
      for (const q of from) if (q !== o) w *= q / (q - o);
      for (let i = 0; i < 3; i++) e[i] -= w * steps[k + o]![i];
    }
    return e;
  };
  if (near.includes(-1) && near.includes(1)) return size(off(near));
  const orders = near.map((_, m) => off(near.slice(0, m + 1)));
  const unsure = orders.length > 1 ? size(sub(orders[orders.length - 1], orders[orders.length - 2])) : 0;
  return Math.max(0, Math.min(...orders.map(size)) - unsure);
}

export interface MeasureInput {
  samples: FootContactSample[];
  fresh?: FootContactSample[];
  schedules: Record<string, ContactSchedule>;
  floor: (x: number, z: number) => number;
  fps: number;
  /** number of frames of the shot: frames 0 … frames − 1 have to be sampled (without it only gaps between samples show) */
  frames?: number;
  /** re-sample the drawn body at any time (Three.js host): discontinuities are confirmed by bisection */
  resample?: (t: number) => FootContactSample[];
  /**
   * The planned samples of the same frames (plannedSample), for a schedule that does not carry its plan. A backend that
   * cannot resample (Cycles) compares every channel's frame step with the planned step: contactSchedule(plan) carries
   * the plan, so the steps are read from it. A frame without a planned sample falls back to weaker rules: the ankle is
   * compared with its IK target, the knee with the knee that the drawn hip and ankle allow, and the root, heading,
   * pelvis and hips with the step that their neighbour steps predict, which a planned recoil or a hard corner does not
   * follow to 2 mm; the pitch of a swinging foot is then not checked (see `discontinuityCheck`).
   */
  reference?: FootContactSample[];
}

/** The plan drawn exactly: one sample of the plan at time t (the legs by two-bone IK), for `MeasureInput.reference` and tests. */
export function plannedSample(plan: CharacterPlan, t: number, frame: number, drawer: Drawer, backend: 'threejs' | 'cycles' = 'threejs'): FootContactSample {
  const s = sampleAt(plan, t, drawer);
  const geo = plan.drawers[drawer];
  const centre: V3 = [s.root[0] + s.pelvis.offset[0], s.root[1] + s.pelvis.offset[1], s.root[2] + s.pelvis.offset[2]];
  const hips = hipJoints(centre, s.heading, s.pelvis.yaw, s.pelvis.list, geo.leg.hipHalfWidth);
  const feet = {} as FootContactSample['feet'];
  for (const side of ['L', 'R'] as const) {
    const f = s.feet[side];
    const p = footPointsOf(f, geo.foot);
    const joints = { hip: hips[side], knee: hips[side], ankle: f.ankleTarget, toe: p.mtp };
    joints.knee = kneeOf(joints.hip, joints.ankle, geo.leg.thigh, geo.leg.shin, footYaw(p));
    feet[side] = {
      heel: p.heel,
      ball: p.ball,
      tip: p.tip,
      ankle: f.ankleTarget,
      ankleTarget: f.ankleTarget,
      miss: 0,
      regionMin: { heel: p.footLow, ball: p.toeLow, toe: p.toeLow },
      meshMin: p.footLow[1] < p.toeLow[1] ? p.footLow : p.toeLow,
      outline: footOutline(f, geo.foot),
      joints,
      plan: { phase: f.phase, contact: f.contact, ...(f.reason ? { reason: f.reason } : {}), ...f.planned },
    };
  }
  return { frame, t, cast: plan.cast, drawer, backend, locomotion: '2.0.0', root: s.root, heading: s.heading, feet };
}

/** A side's window at t (the later one at a shared boundary; within 1e-9 s of one when t falls in none). */
function windowAt(ws: readonly SideWindow[], t: number): SideWindow | null {
  let found: SideWindow | null = null;
  for (const x of ws) if (t >= x.w.t0 && t <= x.w.t1 && (x.w.active.length || !found)) found = x;
  if (!found) for (const x of ws) if (t >= x.w.t0 - 1e-9 && t <= x.w.t1 + 1e-9 && (x.w.active.length || !found)) found = x;
  return found;
}

interface SideWindow {
  w: ContactWindow;
  /** index in the schedule */
  i: number;
  /** the unbroken contact this window belongs to: consecutive stance windows with no swing or gap between them */
  contact: number;
}

function sideWindows(ws: readonly ContactWindow[], side: Side): SideWindow[] {
  const mine = ws.map((w, i) => ({ w, i, contact: -1 })).filter((x) => x.w.side === side);
  const stance = mine.filter((x) => x.w.active.length).sort((a, b) => a.w.t0 - b.w.t0 || a.w.t1 - b.w.t1);
  let end = -Infinity;
  let contact = -1;
  for (const x of stance) {
    if (x.w.t0 > end + 1e-6) contact++;
    x.contact = contact;
    end = Math.max(end, x.w.t1);
  }
  return mine;
}

/** Points of a foot whose depth is tested: everything the sample has (the floor may differ under each of them). */
function bodyPoints(f: FootSampleSide): V3[] {
  return [f.regionMin.heel, f.regionMin.ball, f.regionMin.toe, f.meshMin, f.heel, f.ball, f.tip, ...(f.outline ?? [])];
}

const finite = (p: V3 | null | undefined): boolean => !!p && p.every(Number.isFinite);

/** "4, 7–9 (5 frames)" */
function frameList(frames: readonly number[]): string {
  const runs: string[] = [];
  for (let k = 0; k < frames.length;) {
    let e = k;
    while (e + 1 < frames.length && frames[e + 1] === frames[e] + 1) e++;
    runs.push(e > k ? `${frames[k]}–${frames[e]}` : `${frames[k]}`);
    k = e + 1;
  }
  return `${runs.slice(0, 4).join(', ')}${runs.length > 4 ? ', …' : ''} (${frames.length} frame${frames.length === 1 ? '' : 's'})`;
}

const median = (v: readonly number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;

export function measureFootContact(input: MeasureInput): ContactReport {
  const drift: Val[] = [];
  const skate: Val[] = [];
  const pen: Val[] = [];
  const lift: Val[] = [];
  const tilt: Val[] = [];
  const pitch: Val[] = [];
  const ik: Val[] = [];
  const ankleErr: Val[] = [];
  const landing: Val[] = [];
  const disc: Discontinuity[] = [];
  const unexplained: LockLossFrame[] = [];
  const explained: LockLossFrame[] = [];
  const rows: FrameRow[] = [];
  const unmeasured: string[] = [];
  const warnings: ContactWarning[] = [];
  const byCast = new Map<string, FootContactSample[]>();
  for (const s of input.samples) {
    const list = byCast.get(s.cast);
    if (list) list.push(s);
    else byCast.set(s.cast, [s]);
  }
  if (!input.samples.length) unmeasured.push('no samples');
  for (const cast of Object.keys(input.schedules)) if (!byCast.has(cast)) unmeasured.push(`${cast}: scheduled, but not in the samples`);

  const refs = new Map((input.reference ?? []).map((s) => [`${s.cast}:${s.frame}`, s]));
  // the rule that was used: the weakest one of any frame step
  let predicted = false;
  // one evaluation per time: the channels and both feet bisect through the same midpoints
  const resampled = new Map<number, FootContactSample[]>();
  const resample = (t: number, cast: string): FootContactSample => {
    let all = resampled.get(t);
    if (!all) resampled.set(t, (all = input.resample!(t)));
    const s = all.find((x) => x.cast === cast);
    if (!s) throw new Error(`foot contact: resample(${t}) has no sample of ${cast}`);
    return s;
  };

  for (const [cast, list] of byCast) {
    const frames = [...list].sort((a, b) => a.frame - b.frame);
    const missing: number[] = [];
    if (input.frames !== undefined) for (let f = 0; f < Math.min(input.frames, frames[0].frame); f++) missing.push(f);
    for (let k = 1; k < frames.length; k++) for (let f = frames[k - 1].frame + 1; f < frames[k].frame; f++) missing.push(f);
    if (input.frames !== undefined) for (let f = Math.max(0, frames[frames.length - 1].frame + 1); f < input.frames; f++) missing.push(f);
    if (missing.length) unmeasured.push(`${cast}: no samples of frames ${frameList(missing)}`);
    const schedule = input.schedules[cast];
    if (!schedule) unmeasured.push(`${cast}: no contact schedule`);
    const other = frames.find((s) => schedule && s.locomotion !== schedule.version);
    if (other) unmeasured.push(`${cast}: drawn with locomotion ${other.locomotion}, scheduled with ${schedule.version}`);
    if (!input.resample) {
      if (input.reference) {
        const without = frames.filter((s) => !refs.has(`${cast}:${s.frame}`)).map((s) => s.frame);
        if (without.length) unmeasured.push(`${cast}: no reference sample of frames ${frameList(without)}`);
      } else if (schedule?.plan && !other) for (const s of frames) refs.set(`${cast}:${s.frame}`, plannedSample(schedule.plan, s.t, s.frame, s.drawer, s.backend));
      if (frames.some((s) => !refs.has(`${cast}:${s.frame}`))) predicted = true;
    }
    const broken = frames.filter((s) => !finite(s.root) || !Number.isFinite(s.heading)).map((s) => s.frame);
    if (broken.length) unmeasured.push(`${cast}: root or heading is not finite in frames ${frameList(broken)}`);

    for (const side of ['L', 'R'] as const) {
      const ws = sideWindows(schedule?.windows ?? [], side);
      if (schedule && !ws.some((x) => x.w.active.length)) unmeasured.push(`${cast}.${side}: no stance window in the schedule`);
      // per unbroken contact: the entry and previous-frame positions of the points
      let contact = -1;
      let entry = new Map<ContactPoint, V3>();
      let prev = new Map<ContactPoint, V3>();
      let prevMiss = 0;
      const uncovered: number[] = [];
      const infinite: number[] = [];
      const noPlan: number[] = [];
      const geometry: Array<{ frame: number; t: number; v: number }> = [];
      for (const s of frames) {
        const f = s.feet[side];
        const row: FrameRow = { cast, side, frame: s.frame, t: s.t, phase: f.plan.phase ?? 'none', driftMm: 0, liftMm: 0, penetrationMm: 0, ikErrorMm: null };
        rows.push(row);
        const points = bodyPoints(f);
        if (![...points, f.ankle, f.joints.hip, f.joints.knee, f.joints.ankle, f.joints.toe, ...(f.ankleTarget ? [f.ankleTarget] : [])].every(finite)) {
          infinite.push(s.frame);
          continue;
        }
        // penetration: the foot point that is deepest under the floor below it, every frame
        let depth = -Infinity;
        for (const p of points) depth = Math.max(depth, (input.floor(p[0], p[2]) - p[1]) * 1000);
        if (!Number.isFinite(depth)) {
          infinite.push(s.frame);
          continue;
        }
        pen.push({ v: Math.max(0, depth), cast, side, frame: s.frame, t: s.t, point: 'foot' });
        row.penetrationMm = Math.max(0, depth);
        const ankleMm = f.ankleTarget ? d3(f.ankle, f.ankleTarget) * 1000 : null;
        if (ankleMm !== null) ankleErr.push({ v: ankleMm, cast, side, frame: s.frame, t: s.t, point: 'ankle' });
        // a planned body has a target in every frame, also of a swinging foot: without one its steps are not checked
        else if (s.locomotion !== '1.0.0') noPlan.push(s.frame);
        const missMm = Math.abs(f.miss ?? 0) * 1000;
        const at = windowAt(ws, s.t);
        if (schedule && !at) uncovered.push(s.frame);
        if (at && at.w.active.length) {
          const { w, i } = at;
          if (at.contact !== contact) {
            contact = at.contact;
            entry = new Map();
            prev = new Map();
          }
          const now = new Map<ContactPoint, V3>();
          let onPlan = true;
          for (const pt of w.active) {
            const p = f[pt];
            if (!entry.has(pt)) {
              entry.set(pt, p);
              if (w.kind === 'HS-FF' && pt === 'heel') landing.push({ v: 0, cast, side, frame: s.frame, t: s.t, point: pt });
            }
            const dr = d3(p, entry.get(pt)!) * 1000;
            drift.push({ v: dr, cast, side, frame: s.frame, t: s.t, point: pt });
            row.driftMm = Math.max(row.driftMm, dr);
            const above = (p[1] - input.floor(p[0], p[2])) * 1000;
            lift.push({ v: Math.max(0, above), cast, side, frame: s.frame, t: s.t, point: pt });
            row.liftMm = Math.max(row.liftMm, Math.max(0, above));
            const pv = prev.get(pt);
            const sk = pv ? Math.hypot(p[0] - pv[0], p[2] - pv[2]) * 1000 : 0;
            skate.push({ v: sk, cast, side, frame: s.frame, t: s.t, point: pt });
            const planned = f.plan[pt];
            const err = f.ankleTarget && finite(planned) ? d3(p, planned!) * 1000 : null;
            if (err !== null) {
              ik.push({ v: err, cast, side, frame: s.frame, t: s.t, point: pt });
              row.ikErrorMm = Math.max(row.ikErrorMm ?? 0, err);
              if (err > FOOT_GEOMETRY_MM) onPlan = false;
            } else {
              onPlan = false;
              if (s.locomotion !== '1.0.0' && noPlan[noPlan.length - 1] !== s.frame) noPlan.push(s.frame);
            }
            const losses: Array<[LockLossFrame['kind'], number, number]> = [];
            if (above > LOCK_LOSS.aboveMm) losses.push(['lift', above, LOCK_LOSS.aboveMm]);
            if (-above > LOCK_LOSS.belowMm) losses.push(['sink', -above, LOCK_LOSS.belowMm]);
            if (sk > LOCK_LOSS.slideMm) losses.push(['slide', sk, LOCK_LOSS.slideMm]);
            if (err !== null && err > LOCK_LOSS.planMm) losses.push(['plan', err, LOCK_LOSS.planMm]);
            for (const [kind, valueMm, allowed] of losses) {
              // the plan's reason is on the window; the solver's is on the sample, and only as large as its miss
              const reach = Math.max(missMm, kind === 'slide' ? missMm + prevMiss : 0);
              const reason: ReasonCode | null =
                w.reason && w.reason !== 'out-of-reach' && EXPLAINS[w.reason].has(kind)
                  ? w.reason
                  : (f.plan.reason === 'out-of-reach' || w.reason === 'out-of-reach') && EXPLAINS['out-of-reach'].has(kind) && reach >= valueMm - allowed && reach > 0
                    ? 'out-of-reach'
                    : null;
              const lf: LockLossFrame = { cast, side, frame: s.frame, t: s.t, point: pt, kind, valueMm, window: i, ...(reason ? { reason } : {}) };
              (reason ? explained : unexplained).push(lf);
            }
            now.set(pt, p);
          }
          prev = now;
          if (onPlan && ankleMm !== null && ankleMm > FOOT_GEOMETRY_MM) geometry.push({ frame: s.frame, t: s.t, v: ankleMm });
          if (w.active.includes('heel') && w.active.includes('ball') && w.kind !== 'HS-FF') {
            pitch.push({ v: Math.abs(f.heel[1] - f.ball[1]) * 1000, cast, side, frame: s.frame, t: s.t, point: 'heel-ball' });
            if (f.edges) {
              const above = (p: V3) => p[1] - input.floor(p[0], p[2]);
              tilt.push({ v: Math.abs(above(f.edges.medial) - above(f.edges.lateral)) * 1000, cast, side, frame: s.frame, t: s.t, point: 'medial-lateral' });
            }
          }
        } else prev = new Map();
        prevMiss = missMm;
      }
      if (uncovered.length) unmeasured.push(`${cast}.${side}: frames outside the contact schedule: ${frameList(uncovered)}`);
      if (infinite.length) unmeasured.push(`${cast}.${side}: values that are not finite in frames ${frameList(infinite)}`);
      if (noPlan.length) unmeasured.push(`${cast}.${side}: no IK target or planned point in frames ${frameList(noPlan)}`);
      if (ws.some((x) => x.w.active.length) && !drift.some((v) => v.cast === cast && v.side === side)) unmeasured.push(`${cast}.${side}: no sampled frame in contact`);
      if (geometry.length) {
        const worst = geometry.reduce((a, b) => (b.v > a.v ? b : a));
        warnings.push({ code: 'foot-geometry-mismatch', cast, side, frame: worst.frame, t: worst.t, valueMm: worst.v, frames: geometry.length });
      }
      // the second frame of each landing: horizontal heel speed right after heel strike (mm per frame)
      for (const l of landing.filter((x) => x.cast === cast && x.side === side && x.v === 0)) {
        const k = frames.findIndex((s) => s.frame === l.frame);
        if (k >= 0 && k + 1 < frames.length) l.v = Math.hypot(frames[k + 1].feet[side].heel[0] - frames[k].feet[side].heel[0], frames[k + 1].feet[side].heel[2] - frames[k].feet[side].heel[2]) * 1000;
      }
    }
    if (!unmeasured.some((u) => u.startsWith(cast) && u.includes('not finite'))) disc.push(...discontinuitiesOf(cast, frames, refs, input.resample ? resample : null));
  }

  let freshMismatchMm = 0;
  if (input.fresh) {
    const key = (s: FootContactSample) => `${s.cast}:${s.frame}`;
    const seq = new Map(input.samples.map((s) => [key(s), s]));
    let compared = 0;
    for (const f of input.fresh) {
      const s = seq.get(key(f));
      if (!s) continue;
      compared++;
      for (const side of ['L', 'R'] as const) for (const p of ['ankle', ...POINTS] as const) freshMismatchMm = Math.max(freshMismatchMm, d3(s.feet[side][p], f.feet[side][p]) * 1000);
    }
    if (!compared) unmeasured.push('fresh evaluation: no frame in common with the samples');
  }
  const L = FOOT_CONTACT_LIMITS;
  const report: ContactReport = {
    limits: L,
    drift: distribution(drift, L.driftMm),
    skate: distribution(skate, null),
    penetration: distribution(pen, L.penetrationMm),
    lift: distribution(lift, L.liftMm),
    tilt: distribution(tilt, null),
    pitch: distribution(pitch, null),
    ikError: distribution(ik, L.ikErrorMm),
    ankleError: distribution(ankleErr, null),
    landingSkate: distribution(landing, null),
    discontinuities: disc,
    lockLoss: { unexplained, explained },
    freshMismatchMm,
    unmeasured,
    warnings,
    discontinuityCheck: input.resample
      ? { method: 'bisection', channels: CHANNELS.map((c) => c.name) }
      : predicted || !byCast.size
        ? { method: 'frame-steps', channels: ['root', 'heading', 'pelvis', 'ankle', 'hip', 'knee'] }
        : { method: 'plan-steps', channels: CHANNELS.filter((c) => c.unit === 'mm' || c.name === 'heading').map((c) => c.name) },
    rows,
    pass: false,
  };
  report.pass =
    unmeasured.length === 0 &&
    report.drift.violations === 0 &&
    report.penetration.violations === 0 &&
    report.lift.violations === 0 &&
    report.ikError.violations === 0 &&
    disc.length <= L.discontinuities &&
    unexplained.length <= L.unexplainedLockLoss &&
    freshMismatchMm === 0;
  return report;
}

/** The discontinuities of one cast member (frames sorted, all values finite). */
function discontinuitiesOf(
  cast: string,
  frames: readonly FootContactSample[],
  refs: ReadonlyMap<string, FootContactSample>,
  resample: ((t: number, cast: string) => FootContactSample) | null,
): Discontinuity[] {
  const out: Discontinuity[] = [];
  const adjacent = (k: number) => k >= 1 && k < frames.length && frames[k].frame === frames[k - 1].frame + 1;
  const ref = (k: number) => refs.get(`${cast}:${frames[k].frame}`);
  // the knee that the drawn hip and ankle allow: bone lengths are constant, so a knee off this point has popped
  const bones = {} as Record<Side, { thigh: number; shin: number }>;
  for (const d of ['L', 'R'] as const)
    bones[d] = { thigh: median(frames.map((s) => d3(s.feet[d].joints.hip, s.feet[d].joints.knee))), shin: median(frames.map((s) => d3(s.feet[d].joints.knee, s.feet[d].joints.ankle))) };
  // and the way it points from its foot is the body's own (about 10° outwards on a cinematic body)
  const outwards = {} as Record<Side, number>;
  for (const d of ['L', 'R'] as const) outwards[d] = median(frames.map((s) => kneeTurn(s.feet[d])).filter(Number.isFinite));
  const allowedKnee = (s: FootContactSample, d: Side): V3 => {
    const j = s.feet[d].joints;
    return kneeOf(j.hip, j.ankle, bones[d].thigh, bones[d].shin, footYaw(s.feet[d]) + outwards[d]);
  };

  for (const ch of CHANNELS) {
    for (const side of ch.side ? (['L', 'R'] as const) : ([null] as const)) {
      const d = side ?? 'L';
      const name = side ? `${ch.name}.${side}` : ch.name;
      const add = (t0: number, t1: number, jump: number) => out.push({ cast, ...(side ? { side } : {}), channel: name, t0, t1, jump, unit: ch.unit });
      const steps: (V3 | null)[] = frames.map((_, k) => (adjacent(k) ? change(ch.get(frames[k - 1], d), ch.get(frames[k], d), ch.unit) : null));
      const planned = (k: number): V3 | null => {
        const a = ref(k - 1);
        const b = ref(k);
        return a && b ? change(ch.get(a, d), ch.get(b, d), ch.unit) : null;
      };
      if (resample) {
        const limit = ch.unit === 'mm' ? DISCONTINUITY.jumpMm : DISCONTINUITY.jumpDeg;
        for (let k = 1; k < frames.length; k++) {
          const step = steps[k];
          if (!step || size(step) <= limit) continue;
          // a candidate when the step is not the planned one (or not like both of its neighbours), confirmed by bisection
          const p = planned(k);
          const odd = p ? size(sub(step, p)) : steps[k - 1] && steps[k + 1] ? unevenness(steps, k)! : Infinity;
          if (odd <= limit) continue;
          const j = bisectJump((t) => ch.get(resample(t, cast), d), frames[k - 1].t, frames[k].t, ch.unit, limit);
          if (j) add(j.t0, j.t1, j.jump);
        }
        continue;
      }
      if (ch.unit === 'deg' && ch.name !== 'heading') continue; // the joint positions carry the leg angles
      const limit = ch.unit === 'mm' ? DISCONTINUITY.frameStepMm : DISCONTINUITY.jumpDeg * 2;
      let known: (V3 | null)[] = [];
      if (ch.name !== 'knee') {
        const expected = (k: number): V3 | null => {
          const p = planned(k);
          if (p || ch.name !== 'ankle') return p;
          const ta = frames[k - 1].feet[d].ankleTarget;
          const tb = frames[k].feet[d].ankleTarget;
          return ta && tb ? change(ta, tb, 'mm') : null;
        };
        known = frames.map((_, k) => (steps[k] ? expected(k) : null));
        for (let k = 1; k < frames.length; k++) {
          if (!steps[k] || !known[k]) continue;
          const off = size(sub(steps[k]!, known[k]!));
          if (off > limit) add(frames[k - 1].t, frames[k].t, off);
        }
        if (!['root', 'heading', 'pelvis', 'hip'].includes(ch.name)) continue;
      }
      // no planned step: a jump is a step unlike its neighbours (the knee: a step of its offset from the allowed point)
      const series =
        ch.name === 'knee'
          ? frames.map((s, k) => (adjacent(k) ? sub(change(allowedKnee(s, d), s.feet[d].joints.knee, 'mm'), change(allowedKnee(frames[k - 1], d), frames[k - 1].feet[d].joints.knee, 'mm')) : null))
          : steps;
      const odd = frames.map((_, k) => (series[k] && !known[k] && size(series[k]!) > limit ? unevenness(series, k) : null));
      for (let k = 1; k < frames.length; k++) {
        const o = odd[k];
        if (o !== null && o > limit && o >= (odd[k - 1] ?? 0) && o > (odd[k + 1] ?? 0)) add(frames[k - 1].t, frames[k].t, o);
      }
    }
  }
  return out;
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
    ...(r.unmeasured.length ? { unmeasured: r.unmeasured } : {}),
    report: meta.report,
  };
}
