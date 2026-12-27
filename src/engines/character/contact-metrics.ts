/**
 * Foot-contact metrics: the six owner metrics of P0 foot sliding (docs/FOOT_CONTACT.md), and the drag of a swinging foot,
 * which none of the six sees. They are measured on per-frame samples of the drawn body against the contact windows of the
 * plan, never against the model being measured. "Drawn" is meant literally: a contact point is measured at the point
 * fixed to the bone *and* at drawn sole vertices
 * (FootSampleSide.sole), so a boot that floats, slides or tilts on a correct skeleton fails, and a foot without drawn
 * vertices is not measured, which fails too. Where a boot has to be drawn is known from the plan alone: its pose of the
 * foot carries the sole vertices of the undeformed boot (FootGeometry.sole). A boot that stands still beside its leg has
 * no drift, no lift and no jump, and only that comparison sees it.
 *
 * | metric                | limit | definition |
 * | stance drift          | 5 mm  | 3-D distance of an active contact point, and of each drawn sole vertex it puts on the floor, from where it was when it first became active in this stance: the entry lasts over HS-FF, FF-HO, HO-TO and stand windows until a swing (or a gap) breaks the contact |
 * | ground penetration    | 2 mm  | largest depth of any drawn point of a foot below the floor under that point (not only of the lowest point: floors have levels), over all frames |
 * | unintended stance lift| 3 mm  | height above the floor of an active contact point and of the drawn sole vertices it puts on the floor (the 'all' rule: every listed point and vertex, so also one raised edge of a tilted sole) |
 * | IK foot-contact error | 5 mm  | 3-D distance of an active point, and of the drawn sole vertices it puts on the floor, from where the plan has them; in every frame, of a swinging foot too, also of the ankle, the knee and every drawn sole vertex |
 * | discontinuities       | 0     | root, pelvis, heading, ankles, contact points and leg joints: a jump of > 1 mm (or 0.5°) that survives bisection to 0.1 ms; without resampling, a frame step that differs from the planned step by > 2 mm |
 * | swing drag            | 5 mm  | horizontal travel of a swinging foot with its lowest drawn point < 1 mm over the floor, per swing: from each frame to the next one when it is that low in both, of the sole or bone point nearest to the lowest one (the limit is the one of the drift: a foot that slides on the floor slides, whatever the plan calls it) |
 * | unexplained lock loss | 0     | a stance frame > 3 mm above or > 2 mm below the floor, > 2 mm horizontal per frame, or > 5 mm from plan, without a reason code on its own foot and window that can explain this kind of loss (EXPLAINS) |
 *
 * In a flight of a run (PlannedRun.flights) no point is active: drift, lift and lock loss say nothing there, and only the depth and
 * the distance from the plan are measured. So that this never hides a schedule that misses a stance, the times without any stance
 * have to be the planned flights, and in each of them no foot is drawn on the floor and the pelvis falls as a free body
 * (`flights`, FLIGHT_FALL).
 *
 * On a tread that is shorter than the sole (ContactWindow.onTread) the vertices that the plan has over the edge are not on the
 * floor: they have no lift and no drift. Their place, their depth and their distance from the plan are measured as ever.
 *
 * A knee that the plan has on the floor (a kneel) is a contact too: its drift, its lift and its depth are those of the knee joint
 * against the height at which the knee guard of the body rests on the floor (LegGeometry.knee).
 *
 * A pass needs measurements: whatever could not be measured (no samples, a cast member or a foot without a schedule,
 * frames outside it or not sampled, a schedule of another locomotion, values that are not finite, a foot without
 * drawn vertices, a foot outside the set's floor, no IK data on a planned body, a planned body whose schedule has no plan
 * or whose record has no sole, a reference that does not cover the samples) is listed in `unmeasured` and fails. So is a leg
 * that is not the measured one or does not hang from the hip of the plan (KNEE_DEG, LEG_MM): the pops of a knee are found
 * against the bones and the direction that the knee itself shows, and those of a leg that is wrong in every frame say nothing.
 *
 * Pure (no three, no file access). Motion QC calls the primitives with its own thresholds.
 */
import { add3, qMulXyzw, qPitch, qRotate, soleYaw, wrap } from './gait/frame.js';
import { footOutline, footPointsOf } from './gait/foot.js';
import { hipJoints, kneeOf } from './gait/pelvis.js';
import { sampleAt } from './gait/plan.js';
import type { CharacterPlan, ContactPoint, ContactSchedule, ContactWindow, Drawer, FootGeometry, FootPhase, PlanSample, ReasonCode, Side, SolePoints, V3 } from './gait/types.js';

export const FOOT_CONTACT_LIMITS = { driftMm: 5, penetrationMm: 2, liftMm: 3, ikErrorMm: 5, discontinuities: 0, unexplainedLockLoss: 0 } as const;

/** Thresholds of the lock-loss and discontinuity rules (mm, degrees, seconds). */
export const LOCK_LOSS = { aboveMm: 3, belowMm: 2, slideMm: 2, planMm: 5 } as const;
/** A swinging foot whose lowest drawn point is lower than this over the floor is on it: its travel there is swing drag (mm). */
export const DRAG_CLEARANCE_MM = 1;
export const DISCONTINUITY = { jumpMm: 1, jumpDeg: 0.5, bisectTo: 1e-4, frameStepMm: 2 } as const;

/**
 * The fall of the pelvis in a flight (m/s²) and the share by which it may differ from that, in the plan and where the
 * backend draws any time asked for; at the frames of every backend the drawn hips keep their distance from the pelvis of the
 * plan, within `planMm`.
 */
export const FLIGHT_FALL = { g: 9.81, share: 0.05, planMm: 1 } as const;
/** A foot is off the floor (DRAG_CLEARANCE_MM) in a flight, but for this time at both its ends (s). */
const FLIGHT_EDGE = 0.01;

/** Largest distance between the drawn ankle and its IK target while the active points are on plan (mm, design D14). */
export const FOOT_GEOMETRY_MM = 2;

/**
 * How far a drawn leg may be from the leg of the plan: the direction of the knee from its foot in degrees (the plan bends it
 * over the foot, gait/pelvis.ts kneeOf, and both renderers do), and the length of the thigh and the shin and the place of the
 * hip (mm, the limit of the IK error). A healthy knee stays within 1 degree and a healthy bone and hip within 0.1 mm, in walks,
 * turns, kneels, crouches, sits and recoils of every measured body.
 */
export const KNEE_DEG = 5;
export const LEG_MM = 5;
/** A knee that the plan has this near to its rest on the floor (mm) kneels: the knee guard of the body is on the floor then. */
export const KNEE_DOWN_MM = 0.5;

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
};

/** Drawn sole vertices of one foot: the same vertices in every sample, so their paths show whether the picture of the boot stays where it stands. */
export type { SolePoints };

export interface FootSampleSide {
  /** bone-attached reference points (heel = the foot's heelPivot on the foot bone, ball and tip on the toe bone) */
  heel: V3;
  ball: V3;
  tip: V3;
  ankle: V3;
  /** null: the drawn leg has no target, so nothing says that it follows the plan (the foot is not measured) */
  ankleTarget: V3 | null;
  miss: number | null;
  /** lowest drawn vertex of the rear and the front half of the foot segment and of the toe segment; null: none is drawn */
  regionMin: { heel: V3 | null; ball: V3 | null; toe: V3 | null };
  /** lowest drawn vertex of the foot; null: none is drawn */
  meshMin: V3 | null;
  /** null or an empty group: nothing is drawn there, so the foot is not measured */
  sole: SolePoints | null;
  /**
   * Drawn foot points to test against the floor under each of them (the foot's vertices, or their lower outline). The
   * lowest point of a foot is not the deepest one where the floor has levels: without the outline only the lowest
   * points and the three contact points are tested.
   */
  outline?: V3[];
  /** drawn medial and lateral edge of the sole at the ball line: the roll of the foot about its long axis (tilt) */
  edges: { medial: V3; lateral: V3 } | null;
  joints: { hip: V3; knee: V3; ankle: V3; toe: V3 };
  plan: { phase: FootPhase; contact: ContactPoint[]; reason?: ReasonCode } & Partial<Record<ContactPoint, V3>>;
}

export interface FootContactSample {
  frame: number;
  t: number;
  cast: string;
  drawer: Drawer;
  backend: 'threejs' | 'cycles';
  /** the locomotion that drew it; another one than the schedule's is not measured */
  locomotion: string;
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

/**
 * A planned flight in which the pelvis does not fall as a free body (value: its acceleration, m/s²), the drawn hips leave the
 * pelvis of the plan (value: by how much, mm), or a foot is drawn on the floor (value: its height, mm).
 */
export interface FlightFault {
  cast: string;
  t0: number;
  t1: number;
  kind: 'fall' | 'off-plan' | 'grounded';
  value: number;
}

export interface FrameRow {
  cast: string;
  side: Side;
  frame: number;
  t: number;
  phase: FootPhase | 'none';
  driftMm: number;
  /** swing drag of this swing up to this frame */
  dragMm: number;
  liftMm: number;
  penetrationMm: number;
  ikErrorMm: number | null;
}

export interface ContactReport {
  limits: typeof FOOT_CONTACT_LIMITS;
  drift: Distribution;
  /** swing drag: one value per swing, at the last frame of the swing that adds to it */
  drag: Distribution;
  skate: Distribution;
  penetration: Distribution;
  lift: Distribution;
  /** roll of the sole about its long axis during flat stance: height difference of its edges (companion: each edge is
   *  also a sole vertex, whose height counts as lift) */
  tilt: Distribution;
  /** difference of the heights of heel and ball above the floor under them during flat stance (pitch about the lateral axis; companion, not gating) */
  pitch: Distribution;
  ikError: Distribution;
  ankleError: Distribution;
  landingSkate: Distribution;
  discontinuities: Discontinuity[];
  lockLoss: { unexplained: LockLossFrame[]; explained: LockLossFrame[] };
  /** the flights of the runs in the sampled time, and what is wrong with them */
  flights: { planned: number; faults: FlightFault[] };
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
  locomotion: string;
  pass: boolean;
  maxMm: { drift: number; penetration: number; lift: number; ikError: number; drag: number };
  discontinuities: number;
  unexplainedLockLoss: number;
  /** present with a run: its flights, and how many faults they have (0 to pass) */
  flights?: { planned: number; faults: number };
  freshMismatchMm: number;
  /** present when something could not be measured (the shot then does not pass) */
  unmeasured?: string[];
  /** present when a drawn foot does not have the geometry its plan was made for (no pass criterion) */
  warnings?: ContactWarning[];
  report: string;
}

/**
 * Version of what the metrics mean: raised whenever a stored record could pass or fail differently when measured again
 * (QC accepts a record of the current version only).
 * 2.1.0: whole stances (drift over the sub-phases), depth of every foot point under the floor below it, every channel of
 * the discontinuity rule against the plan's own steps, and `unmeasured`.
 * 2.2.0: lift, drift and slide also of drawn sole vertices; a foot without drawn vertices, a foot outside the set's
 * floor and a cast member without a fresh evaluation are `unmeasured`.
 * 2.3.0: swing drag, and the drawn boot against its bones. Up to 2.2.0 a swinging foot was tested for depth only: one whose
 * toe slid 0.6 m along the floor passed, and so did a boot that jumped off its bone in mid-swing.
 * 2.4.0: the IK error also of the drawn sole and of the ankle, in every frame, against the plan of the schedule; a leg that
 * is not the measured one is `unmeasured`. Up to 2.3.0 a boot drawn 200 mm beside its leg in every frame passed.
 * 2.5.0: a foot on a tread that is shorter than its sole: the drawn sole vertices that the plan has over the tread are on it,
 * those that it has over the edge are not. Up to 2.4.0 every one of them had to be on the floor below it.
 * 2.5.0: the knee is the plan's in both renderers. Up to 2.4.0 it could also point where the knee of the measured body stands
 * at rest, 6 to 18 degrees beside the foot, as Blender drew it. `pitch` is read over the floor under the heel and the ball.
 * 2.6.0: the flights of a run. Up to 2.5.0 a time without a stance of either foot was no finding: a schedule that lost one
 * passed, because nothing is active in the air.
 * 2.7.0: a knee that the plan has on the floor is a contact with the limits of a foot, and the IK error is also that of the
 * knee in every frame. Up to 2.6.0 a kneeling knee could slide over the floor, and hover over it or sink into it as far as its
 * 5 degrees allowed: 15 mm and 40 mm did.
 * 2.8.0: a knee points the way of the hinge of its heel (soleYaw), as both renderers draw it. Up to 2.7.0 it had to follow the long
 * axis of the sole, which turns off the way of the walk as the heel rises off ground that is tilted sideways: a knee that swung out
 * with it by 13 degrees passed, and one that keeps its way did not. On level ground both are the same.
 */
export const CONTACT_METRICS_VERSION = '2.8.0';

// ---------------------------------------------------------------------------------------------------------------------
// primitives (shared with motion/qc.ts)

const d3 = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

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

/**
 * The yaw of the long axis of a drawn foot (rad). Not from ankle to toe joint: that line stands nearly upright at heel-off, and
 * the toe joint is beside the foot's axis. A knee points where the foot does, in both renderers (`soleYaw` of gait/frame.ts); on
 * ground that is tilted sideways this axis leaves that way as the heel rises, so a knee is judged by the planned one (`kneeOff`).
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

/** `kneeTurn` of the planned foot; 0 without a plan, or where its leg says nothing. */
const plannedTurn = (want: FootSampleSide | undefined): number => (want && kneeTurn(want)) || 0;

/** How far a drawn knee points beside the planned one (rad), each against its own foot. */
const kneeOff = (f: FootSampleSide, want: FootSampleSide | undefined): number => wrap(kneeTurn(f) - plannedTurn(want));

/** How far the front of a knee is over the floor (mm) when its joint is at `p` and rests at `rest` metres over it; null: no floor there. */
function kneeOver(p: V3, rest: number, floor: MeasureInput['floor']): number | null {
  const y = floor(p[0], p[2]);
  return y === null ? null : (p[1] - y - rest) * 1000;
}

/** Three distances as a vector whose change is never longer than the movement behind it (each changes by that much at most). */
const apart = (...m: V3): V3 => [m[0] / Math.sqrt(3), m[1] / Math.sqrt(3), m[2] / Math.sqrt(3)];
/** `fixed`: the value does not change in any planned motion; null: nothing is drawn there (which is `unmeasured`). */
type Channel = { name: string; unit: 'mm' | 'deg'; side: boolean; fixed?: true; get: (s: FootContactSample, side: Side) => V3 | number | null };
/**
 * Every channel of the discontinuity rule; positions in metres, angles and directions in degrees. The last two are the
 * drawn boot against the bones that carry it, as three distances that span space: the other channels are points of the
 * skeleton, and a stance has its lift and its drift, but a boot that leaves its bone in a swing changes none of them.
 */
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
  {
    name: 'boot',
    unit: 'mm',
    side: true,
    fixed: true,
    get: (s, d) => {
      const { sole, ankle, heel } = s.feet[d];
      return sole?.heel.length && sole.foot.length ? apart(d3(sole.foot[0], ankle), d3(sole.foot[2], ankle), d3(sole.heel[0], heel)) : null;
    },
  },
  {
    name: 'toe-box',
    unit: 'mm',
    side: true,
    fixed: true,
    get: (s, d) => {
      const { sole, joints, ball } = s.feet[d];
      return sole?.toe.length ? apart(d3(sole.toe[0], joints.toe), d3(sole.toe[2], joints.toe), d3(sole.toe[0], ball)) : null;
    },
  },
];

/** Change from a to b (mm or degrees), as a vector for positions and directions. */
function change(a: V3 | number, b: V3 | number, unit: 'mm' | 'deg'): V3;
function change(a: V3 | number | null, b: V3 | number | null, unit: 'mm' | 'deg'): V3 | null;
function change(a: V3 | number | null, b: V3 | number | null, unit: 'mm' | 'deg'): V3 | null {
  if (a === null || b === null) return null;
  if (typeof a === 'number' || typeof b === 'number') return [(b as number) - (a as number), 0, 0];
  const k = unit === 'mm' ? 1000 : 1;
  return [(b[0] - a[0]) * k, (b[1] - a[1]) * k, (b[2] - a[2]) * k];
}
const size = (v: V3): number => Math.hypot(v[0], v[1], v[2]);

/** Narrow [t0, t1] (where the channel changes by more than `limit`) down to `bisectTo`; the jump that survives, or null. */
function bisectJump(at: (t: number) => V3 | number | null, t0: number, t1: number, unit: 'mm' | 'deg', limit: number): { t0: number; t1: number; jump: number } | null {
  let a = t0;
  let b = t1;
  let va = at(a);
  let vb = at(b);
  if (va === null || vb === null) return null;
  if (size(change(va, vb, unit)) <= limit) return null;
  while (b - a > DISCONTINUITY.bisectTo) {
    const m = (a + b) / 2;
    const vm = at(m);
    if (vm === null) return null;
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
  /** height of the set's floor under (x, z); null: the set has no floor there (nothing to measure against) */
  floor: (x: number, z: number) => number | null;
  fps: number;
  /** number of frames of the shot: frames 0 … frames − 1 have to be sampled (without it only gaps between samples show) */
  frames?: number;
  /**
   * Re-sample the drawn body at any time (Three.js host): discontinuities are confirmed by bisection. null: no sample of
   * that time (the host has not drawn it yet); the bisection stops there and is reported as not resolved.
   */
  resample?: (t: number) => FootContactSample[] | null;
  /**
   * The planned samples of the same frames (plannedSample), for a schedule that does not carry its plan. The drawn boots are
   * compared with the plan of the schedule, and with these when it has none; without either they are `unmeasured`. A backend that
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
  const pose = sampleAt(plan, t, drawer);
  const s = plannedSteps(plan, pose, frame, drawer, backend);
  for (const side of ['L', 'R'] as const) s.feet[side].outline = footOutline(pose.feet[side], plan.drawers[drawer].foot);
  return s;
}

/** The sole of a foot whose boot nobody measured: both edges (x = ± half width) at the pivot, the ball line and the tip. */
function plate(g: FootGeometry, side: Side): SolePoints {
  const inner = side === 'L' ? -g.halfWidth : g.halfWidth;
  const both = ([z, y]: [number, number]): V3[] => [
    [inner, y, z],
    [-inner, y, z],
  ];
  return { heel: both(g.heelPivot), foot: [...both(g.heelPivot), ...both(g.ball)], toe: [...both(g.ball), ...both(g.tip)] };
}

/** plannedSample without the outlines of the feet: all that a drawn frame and its step are compared with. */
function plannedSteps(plan: CharacterPlan, s: PlanSample, frame: number, drawer: Drawer, backend: 'threejs' | 'cycles'): FootContactSample {
  const geo = plan.drawers[drawer];
  const centre: V3 = [s.root[0] + s.pelvis.offset[0], s.root[1] + s.pelvis.offset[1], s.root[2] + s.pelvis.offset[2]];
  const hips = hipJoints(centre, s.heading, s.pelvis.yaw, s.pelvis.list, geo.leg.hipHalfWidth);
  const feet = {} as FootContactSample['feet'];
  for (const side of ['L', 'R'] as const) {
    const f = s.feet[side];
    const p = footPointsOf(f, geo.foot);
    const g = geo.foot;
    const qt = qMulXyzw(f.sole.quat, qPitch(f.toe));
    const onFoot = ([x, y, z]: V3): V3 => add3(f.sole.origin, qRotate(f.sole.quat, [x, y, z]));
    const onToe = ([x, y, z]: V3): V3 => add3(p.mtp, qRotate(qt, [x, y - g.mtp[1], z - g.mtp[0]]));
    const rest = g.sole?.[side] ?? plate(g, side);
    const sole = { heel: rest.heel.map(onFoot), foot: rest.foot.map(onFoot), toe: rest.toe.map(onToe) };
    const joints = { hip: hips[side], knee: hips[side], ankle: f.ankleTarget, toe: p.mtp };
    // where both renderers bend it (runtime/legs.ts, legs.py)
    joints.knee = kneeOf(joints.hip, joints.ankle, soleYaw(f.sole.quat), geo.leg.thigh, geo.leg.shin);
    feet[side] = {
      heel: p.heel,
      ball: p.ball,
      tip: p.tip,
      ankle: f.ankleTarget,
      ankleTarget: f.ankleTarget,
      miss: 0,
      regionMin: { heel: p.footLow, ball: p.toeLow, toe: p.toeLow },
      meshMin: p.footLow[1] < p.toeLow[1] ? p.footLow : p.toeLow,
      sole,
      edges: { medial: sole.toe[0], lateral: sole.toe[1] },
      joints,
      plan: { phase: f.phase, contact: f.contact, ...(f.reason ? { reason: f.reason } : {}), ...f.planned },
    };
  }
  return { frame, t: s.t, cast: plan.cast, drawer, backend, locomotion: plan.version, root: s.root, heading: s.heading, feet };
}

const drawnPlans = new WeakMap<CharacterPlan, Map<string, FootContactSample>>();
/** What the plan has at the time of a sample. The Three.js host measures one shot in many rounds: each time once. */
function plannedAt(plan: CharacterPlan, s: FootContactSample): FootContactSample {
  let of = drawnPlans.get(plan);
  if (!of) drawnPlans.set(plan, (of = new Map()));
  const key = `${s.drawer}:${s.t}`;
  let found = of.get(key);
  if (!found) of.set(key, (found = plannedSteps(plan, sampleAt(plan, s.t, s.drawer), s.frame, s.drawer, s.backend)));
  return found;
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
  const drawn = [f.regionMin.heel, f.regionMin.ball, f.regionMin.toe, f.meshMin].filter((p): p is V3 => !!p);
  return [...drawn, f.heel, f.ball, f.tip, ...(f.sole ? [...f.sole.heel, ...f.sole.foot, ...f.sole.toe] : []), ...(f.outline ?? [])];
}

/** The points of a foot that are the same material points in every sample, in a fixed order: on the bones and on the drawn sole. */
const materialPoints = (f: FootSampleSide): V3[] => [f.heel, f.ball, f.tip, ...(f.sole ? [...f.sole.heel, ...f.sole.foot, ...f.sole.toe] : [])];

/** Horizontal travel (mm) from sample `a` to `b` of the foot where it is lowest at `b`: of the material point nearest to `low`. */
function travelAt(a: FootSampleSide, b: FootSampleSide, low: V3): number {
  let was = materialPoints(a);
  let now = materialPoints(b);
  // (a sole that is not drawn in one of the two frames, which is `unmeasured`: the points on the bones)
  if (was.length !== now.length) [was, now] = [was.slice(0, 3), now.slice(0, 3)];
  const k = now.reduce((best, p, i) => (d3(p, low) < d3(now[best], low) ? i : best), 0);
  return Math.hypot(now[k][0] - was[k][0], now[k][2] - was[k][2]) * 1000;
}

/** Times in [from, to] in which neither foot has a stance window. */
function airborne(ws: readonly ContactWindow[], from: number, to: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let end = from;
  for (const w of ws.filter((x) => x.active.length).sort((a, b) => a.t0 - b.t0)) {
    if (w.t0 > end + 1e-6 && w.t0 <= to) out.push([end, w.t0]);
    end = Math.max(end, w.t1);
  }
  if (to > end + 1e-6) out.push([end, to]);
  return out;
}

/** Acceleration of the pelvis in a flight (m/s²) from its height at three times of it; null: not drawn there yet. */
function fallOf([t0, t1]: readonly [number, number], heightAt: (t: number) => number | null): number | null {
  const h = 0.35 * (t1 - t0);
  const y = [-1, 0, 1].map((k) => heightAt((t0 + t1) / 2 + k * h));
  return y.some((v) => v === null) ? null : (y[0]! - 2 * y[1]! + y[2]!) / (h * h);
}

/** The parts of a foot that no drawn vertex shows, or not the vertices that the plan has there (`boot`). */
function undrawn(f: FootSampleSide, boot?: SolePoints | null): string[] {
  const out: string[] = [];
  if (!f.regionMin.heel || !f.sole?.heel.length || !f.sole.foot.length) out.push('heel');
  if (!f.regionMin.ball || !f.edges) out.push('ball');
  if (!f.regionMin.toe || !f.sole?.toe.length) out.push('toe');
  if (boot && !out.length && (['heel', 'foot', 'toe'] as const).some((g) => f.sole![g].length !== boot[g].length)) out.push('sole of the measured boot');
  return out;
}

/** Every drawn sole vertex of a foot, by its group and its place in it. */
const soleVertices = (f: FootSampleSide): Array<[keyof SolePoints, number]> => (['heel', 'foot', 'toe'] as const).flatMap((g) => (f.sole?.[g] ?? []).map((_, i): [keyof SolePoints, number] => [g, i]));

/** The drawn sole vertices that active point `pt` puts on the floor in window `w`, each under a name that stays its own. */
function soleOf(f: FootSampleSide, w: ContactWindow, pt: ContactPoint): Array<[string, V3, keyof SolePoints, number]> {
  if (!f.sole) return [];
  const named = (group: keyof SolePoints) => f.sole![group].map((p, i): [string, V3, keyof SolePoints, number] => [`${group}:${i}`, p, group, i]);
  if (pt === 'heel') return isFlat(w) ? [...named('heel'), ...named('foot')] : named('heel');
  return pt === 'ball' || !w.active.includes('ball') ? named('toe') : [];
}

/** The whole foot stands: heel and ball down, after the heel roll. */
const isFlat = (w: ContactWindow): boolean => w.active.includes('heel') && w.active.includes('ball') && w.kind !== 'HS-FF';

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
  const drag: Val[] = [];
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
  const flights: ContactReport['flights'] = { planned: 0, faults: [] };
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
  const resampled = new Map<number, FootContactSample[] | null>();
  const unresolved = new Set<number>();
  const resample = (t: number, cast: string): FootContactSample | null => {
    let all = resampled.get(t);
    if (all === undefined) resampled.set(t, (all = input.resample!(t)));
    if (!all) {
      unresolved.add(t);
      return null;
    }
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
      } else if (schedule?.plan && !other) for (const s of frames) refs.set(`${cast}:${s.frame}`, plannedAt(schedule.plan, s));
      if (frames.some((s) => !refs.has(`${cast}:${s.frame}`))) predicted = true;
    }
    // where the plan has the foot of a sample: the plan of the schedule itself, never what the measured body says of it
    const planned = other ? undefined : schedule?.plan;
    const wanted = (s: FootContactSample): FootContactSample | undefined => (planned ? plannedAt(planned, s) : refs.get(`${cast}:${s.frame}`));
    if (schedule && !other) {
      if (!planned && !input.reference) unmeasured.push(`${cast}: the schedule carries no plan to compare the drawn boots with`);
      const bodies = planned ? [...new Set(frames.map((s) => s.drawer))].filter((d) => !planned.drawers[d].foot.sole) : [];
      for (const d of bodies) unmeasured.push(`${cast}: the ${d} body was measured without its sole (npm run fae -- characters measure)`);
    }
    const broken = frames.filter((s) => !finite(s.root) || !Number.isFinite(s.heading)).map((s) => s.frame);
    if (broken.length) unmeasured.push(`${cast}: root or heading is not finite in frames ${frameList(broken)}`);
    // the plan is read at the time of the sample: a picture of another time would agree with it
    const elsewhen = frames.filter((s) => !(Math.abs(s.t - s.frame / input.fps) < 1e-6)).map((s) => s.frame);
    if (elsewhen.length) unmeasured.push(`${cast}: drawn at another time than that of the frame in frames ${frameList(elsewhen)}`);

    // the times without a stance are the planned flights, and no others
    const seen: [number, number] = [frames[0].t, frames[frames.length - 1].t];
    const planFlights = (planned?.walks ?? []).flatMap((w) => w.run?.flights ?? []).filter(([t0, t1]) => t1 > seen[0] && t0 < seen[1]);
    /** the lowest drawn foot point over the floor per frame (mm) */
    const clear = new Map<number, number>();
    if (schedule && broken.length === 0) {
      flights.planned += planFlights.length;
      const air = airborne(schedule.windows, ...seen);
      const lost = air.filter(([a, b]) => !planFlights.some(([t0, t1]) => a >= t0 - 1e-6 && b <= t1 + 1e-6));
      if (lost.length)
        unmeasured.push(
          `${cast}: no foot has a stance in ${lost
            .slice(0, 3)
            .map(([a, b]) => `${a.toFixed(2)}–${b.toFixed(2)} s`)
            .join(', ')}, and the plan has no flight there`,
        );
      const stood = planFlights.filter(([t0, t1]) => !air.some(([a, b]) => a <= Math.max(t0, seen[0]) + 1e-6 && b >= Math.min(t1, seen[1]) - 1e-6));
      if (stood.length)
        unmeasured.push(
          `${cast}: a foot has a stance during the flight at ${stood
            .slice(0, 3)
            .map(([a]) => `${a.toFixed(2)} s`)
            .join(', ')}`,
        );
    }

    for (const side of ['L', 'R'] as const) {
      const ws = sideWindows(schedule?.windows ?? [], side);
      if (schedule && !ws.some((x) => x.w.active.length)) unmeasured.push(`${cast}.${side}: no stance window in the schedule`);
      // per unbroken contact: the entry and previous-frame positions of the points
      let contact = -1;
      let entry = new Map<string, V3>();
      let prev = new Map<string, V3>();
      let prevMiss = 0;
      // the last frame with the foot on the floor or just over it, and the drag of the swing since its last contact
      let near: { frame: number; f: FootSampleSide; stance: boolean } | null = null;
      let swing: Val | null = null;
      // where the kneeling knee came to rest
      let rests: V3 | null = null;
      const missingParts = new Map<string, number[]>();
      const offFloor: number[] = [];
      const uncovered: number[] = [];
      const infinite: number[] = [];
      const noPlan: number[] = [];
      const geometry: Array<{ frame: number; t: number; v: number }> = [];
      const knees: Array<{ frame: number; out: number }> = [];
      const bones: Array<{ frame: number; mm: number; name: string }> = [];
      const hips: Array<{ frame: number; mm: number }> = [];
      for (const s of frames) {
        const f = s.feet[side];
        const row: FrameRow = { cast, side, frame: s.frame, t: s.t, phase: f.plan.phase ?? 'none', driftMm: 0, dragMm: 0, liftMm: 0, penetrationMm: 0, ikErrorMm: null };
        rows.push(row);
        const points = bodyPoints(f);
        if (![...points, f.ankle, f.joints.hip, f.joints.knee, f.joints.ankle, f.joints.toe, ...(f.ankleTarget ? [f.ankleTarget] : [])].every(finite)) {
          infinite.push(s.frame);
          continue;
        }
        const want = wanted(s)?.feet[side];
        const boot = planned && !planned.drawers[s.drawer].foot.sole ? null : want?.sole;
        for (const part of undrawn(f, boot)) (missingParts.get(part) ?? missingParts.set(part, []).get(part)!).push(s.frame);
        // penetration: the foot point that is deepest under the floor below it, every frame
        const heights = points.map((p) => input.floor(p[0], p[2]));
        if (heights.includes(null)) {
          offFloor.push(s.frame);
          continue;
        }
        let depth = -Infinity;
        let low = points[0];
        points.forEach((p, k) => {
          const d = (heights[k]! - p[1]) * 1000;
          if (d > depth) ((depth = d), (low = p));
        });
        if (!Number.isFinite(depth)) {
          infinite.push(s.frame);
          continue;
        }
        clear.set(s.frame, Math.min(clear.get(s.frame) ?? Infinity, -depth));
        pen.push({ v: Math.max(0, depth), cast, side, frame: s.frame, t: s.t, point: 'foot' });
        row.penetrationMm = Math.max(0, depth);
        const ankleMm = f.ankleTarget ? d3(f.ankle, f.ankleTarget) * 1000 : null;
        if (ankleMm !== null) ankleErr.push({ v: ankleMm, cast, side, frame: s.frame, t: s.t, point: 'ankle' });
        // a planned body has a target in every frame, also of a swinging foot: without one its steps are not checked
        else noPlan.push(s.frame);
        const offSole = (group: keyof SolePoints, i: number): number => (boot?.[group][i] ? d3(f.sole![group][i], boot[group][i]) * 1000 : 0);
        if (want) {
          // the whole boot and the ankle in it, in a stance and in a swing
          const worst = { v: d3(f.ankle, want.ankle) * 1000, cast, side, frame: s.frame, t: s.t, point: 'ankle' };
          for (const [group, i] of soleVertices(f)) if (offSole(group, i) > worst.v) Object.assign(worst, { v: offSole(group, i), point: `drawn ${group}:${i}` });
          const kneeMm = d3(f.joints.knee, want.joints.knee) * 1000;
          if (kneeMm > worst.v) Object.assign(worst, { v: kneeMm, point: 'knee' });
          ik.push(worst);
          row.ikErrorMm = worst.v;
        }
        const leg = planned?.drawers[s.drawer].leg;
        if (leg) {
          const out = kneeOff(f, want) * RAD * (side === 'L' ? 1 : -1);
          if (Math.abs(out) > KNEE_DEG) knees.push({ frame: s.frame, out });
          for (const [name, mm] of [
            ['thigh', (d3(f.joints.hip, f.joints.knee) - leg.thigh) * 1000],
            ['shin', (d3(f.joints.knee, f.joints.ankle) - leg.shin) * 1000],
          ] as const)
            if (Math.abs(mm) > LEG_MM) bones.push({ frame: s.frame, mm, name });
        }
        if (want) {
          const mm = d3(f.joints.hip, want.joints.hip) * 1000;
          if (mm > LEG_MM) hips.push({ frame: s.frame, mm });
        }
        // a knee that the plan has on the floor is a contact like a foot: it neither slides nor hovers nor sinks
        const over = leg && want ? kneeOver(want.joints.knee, leg.knee, input.floor) : null;
        if (leg && over !== null && over <= KNEE_DOWN_MM) {
          const h = kneeOver(f.joints.knee, leg.knee, input.floor);
          if (h === null) offFloor.push(s.frame);
          else {
            rests ??= f.joints.knee;
            const [d, up, down] = [d3(f.joints.knee, rests) * 1000, Math.max(0, h), Math.max(0, -h)];
            const of = { cast, side, frame: s.frame, t: s.t, point: 'knee' };
            drift.push({ v: d, ...of });
            lift.push({ v: up, ...of });
            pen.push({ v: down, ...of });
            Object.assign(row, { driftMm: d, liftMm: up, penetrationMm: Math.max(row.penetrationMm, down) });
          }
        } else rests = null;
        const missMm = Math.abs(f.miss ?? 0) * 1000;
        const at = windowAt(ws, s.t);
        if (schedule && !at) uncovered.push(s.frame);
        // drag: the steps of a swing, its first and last one included, that begin and end on the floor
        const stance = !at || at.w.active.length > 0;
        if (!stance && !swing) drag.push((swing = { v: 0, cast, side, frame: s.frame, t: s.t, point: 'foot' }));
        if (swing && depth > -DRAG_CLEARANCE_MM && near?.frame === s.frame - 1 && !(near.stance && stance)) {
          const step = travelAt(near.f, f, low);
          if (step > 0) Object.assign(swing, { v: swing.v + step, frame: s.frame, t: s.t });
        }
        if (swing) row.dragMm = swing.v;
        if (stance) swing = null;
        near = depth > -DRAG_CLEARANCE_MM ? { frame: s.frame, f, stance } : null;
        if (at && at.w.active.length) {
          const { w, i } = at;
          if (at.contact !== contact) {
            contact = at.contact;
            entry = new Map();
            prev = new Map();
          }
          const now = new Map<string, V3>();
          let onPlan = true;
          // on a tread: whether the plan has a sole vertex over it, and the height of the tread also just outside its edge
          const tread = w.onTread && w.footprint ? w.footprint.origin[1] : null;
          const overTread = (p: V3 | undefined): boolean => {
            const y = p ? input.floor(p[0], p[2]) : null;
            return y !== null && Math.abs(y - tread!) <= 1e-3;
          };
          for (const pt of w.active) {
            const p = f[pt];
            if (!entry.has(pt) && w.kind === 'HS-FF' && pt === 'heel') landing.push({ v: 0, cast, side, frame: s.frame, t: s.t, point: pt });
            // the point on the bone and the drawn sole vertices it puts on the floor: the worst of them counts
            let dr = 0;
            let sk = 0;
            let above = -Infinity;
            let below = -Infinity;
            const at = { drift: pt as string, lift: pt as string, skate: pt as string };
            const drawn = soleOf(f, w, pt).filter(([, , group, i]) => tread === null || !want?.sole || overTread(want.sole[group][i]));
            for (const [name, q] of [[pt, p] as [string, V3], ...drawn]) {
              const who = name === pt ? pt : `${pt} (drawn ${name})`;
              if (!entry.has(name)) entry.set(name, q);
              const d = d3(q, entry.get(name)!) * 1000;
              if (d > dr) ((dr = d), (at.drift = who));
              const h = (q[1] - (tread !== null && overTread(f.plan[pt]) ? tread : input.floor(q[0], q[2])!)) * 1000;
              if (h > above) ((above = h), (at.lift = who));
              below = Math.max(below, -h);
              const pv = prev.get(name);
              const step = pv ? Math.hypot(q[0] - pv[0], q[2] - pv[2]) * 1000 : 0;
              if (step > sk) ((sk = step), (at.skate = who));
              now.set(name, q);
            }
            drift.push({ v: dr, cast, side, frame: s.frame, t: s.t, point: at.drift });
            row.driftMm = Math.max(row.driftMm, dr);
            lift.push({ v: Math.max(0, above), cast, side, frame: s.frame, t: s.t, point: at.lift });
            row.liftMm = Math.max(row.liftMm, Math.max(0, above));
            skate.push({ v: sk, cast, side, frame: s.frame, t: s.t, point: at.skate });
            // from the plan of the schedule and from the one the drawn body says it follows
            const target = f.plan[pt];
            let err = f.ankleTarget && finite(target) ? Math.max(d3(p, target!), want ? d3(p, want[pt]) : 0) * 1000 : null;
            if (err !== null) {
              if (err > FOOT_GEOMETRY_MM) onPlan = false;
              let point: string = pt;
              for (const [name, , group, i] of soleOf(f, w, pt)) if (offSole(group, i) > err) ((err = offSole(group, i)), (point = `${pt} (drawn ${name})`));
              ik.push({ v: err, cast, side, frame: s.frame, t: s.t, point });
              row.ikErrorMm = Math.max(row.ikErrorMm ?? 0, err);
            } else {
              onPlan = false;
              if (noPlan[noPlan.length - 1] !== s.frame) noPlan.push(s.frame);
            }
            const losses: Array<[LockLossFrame['kind'], number, number]> = [];
            if (above > LOCK_LOSS.aboveMm) losses.push(['lift', above, LOCK_LOSS.aboveMm]);
            if (below > LOCK_LOSS.belowMm) losses.push(['sink', below, LOCK_LOSS.belowMm]);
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
          }
          prev = now;
          if (onPlan && ankleMm !== null && ankleMm > FOOT_GEOMETRY_MM) geometry.push({ frame: s.frame, t: s.t, v: ankleMm });
          if (isFlat(w)) {
            const above = (p: V3) => p[1] - input.floor(p[0], p[2])!;
            pitch.push({ v: Math.abs(above(f.heel) - above(f.ball)) * 1000, cast, side, frame: s.frame, t: s.t, point: 'heel-ball' });
            if (f.edges) {
              tilt.push({ v: Math.abs(above(f.edges.medial) - above(f.edges.lateral)) * 1000, cast, side, frame: s.frame, t: s.t, point: 'medial-lateral' });
            }
          }
        } else prev = new Map();
        prevMiss = missMm;
      }
      if (uncovered.length) unmeasured.push(`${cast}.${side}: frames outside the contact schedule: ${frameList(uncovered)}`);
      for (const [part, at] of missingParts) unmeasured.push(`${cast}.${side}: no drawn vertices of the ${part} in frames ${frameList(at)}`);
      if (offFloor.length) unmeasured.push(`${cast}.${side}: outside the set's floor in frames ${frameList(offFloor)}`);
      if (infinite.length) unmeasured.push(`${cast}.${side}: values that are not finite in frames ${frameList(infinite)}`);
      if (knees.length) {
        const { out } = knees.reduce((a, b) => (Math.abs(b.out) > Math.abs(a.out) ? b : a));
        unmeasured.push(`${cast}.${side}: not the knee of the plan (${out.toFixed(0)}° outwards of the foot) in frames ${frameList(knees.map((k) => k.frame))}`);
      }
      for (const name of ['thigh', 'shin']) {
        const own = bones.filter((b) => b.name === name);
        if (!own.length) continue;
        const { mm } = own.reduce((a, b) => (Math.abs(b.mm) > Math.abs(a.mm) ? b : a));
        unmeasured.push(`${cast}.${side}: not the ${name} of the measured leg (${mm > 0 ? '+' : '−'}${Math.abs(mm).toFixed(1)} mm) in frames ${frameList(own.map((b) => b.frame))}`);
      }
      if (hips.length) unmeasured.push(`${cast}.${side}: not the hip of the plan (${Math.max(...hips.map((h) => h.mm)).toFixed(1)} mm off) in frames ${frameList(hips.map((h) => h.frame))}`);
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
    for (const [t0, t1] of planFlights) {
      const low = Math.min(...frames.filter((s) => s.t > t0 + FLIGHT_EDGE && s.t < t1 - FLIGHT_EDGE).map((s) => clear.get(s.frame) ?? Infinity));
      if (low <= DRAG_CLEARANCE_MM) flights.faults.push({ cast, t0, t1, kind: 'grounded', value: low });
      const ofPlan = (t: number) => {
        const s = sampleAt(planned!, t, frames[0].drawer);
        return s.root[1] + s.pelvis.offset[1];
      };
      // (the mean of the drawn hips: the pelvis)
      const hips = (s: FootContactSample) => (s.feet.L.joints.hip[1] + s.feet.R.joints.hip[1]) / 2;
      const off = frames.filter((s) => s.t >= t0 && s.t <= t1).map((s) => (hips(s) - ofPlan(s.t)) * 1000);
      const spread = Math.max(...off) - Math.min(...off);
      if (off.length > 1 && !(spread <= FLIGHT_FALL.planMm)) flights.faults.push({ cast, t0, t1, kind: 'off-plan', value: spread });
      if (t0 < seen[0] || t1 > seen[1]) continue;
      const drawn = (t: number) => {
        const s = resample(t, cast);
        return s && hips(s);
      };
      const falls = [fallOf([t0, t1], ofPlan), ...(input.resample ? [fallOf([t0, t1], drawn)] : [])].filter((a): a is number => a !== null);
      const fall = falls.find((a) => !(Math.abs(a + FLIGHT_FALL.g) <= FLIGHT_FALL.share * FLIGHT_FALL.g));
      if (fall !== undefined) flights.faults.push({ cast, t0, t1, kind: 'fall', value: fall });
    }
    if (!unmeasured.some((u) => u.startsWith(cast) && u.includes('not finite'))) disc.push(...discontinuitiesOf(cast, frames, refs, input.resample ? resample : null));
  }

  if (unresolved.size)
    unmeasured.push(
      `a discontinuity was not resolved: no sample at ${[...unresolved]
        .slice(0, 3)
        .map((t) => `${t.toFixed(4)} s`)
        .join(', ')}${unresolved.size > 3 ? ` and ${unresolved.size - 3} more times` : ''}`,
    );

  let freshMismatchMm = 0;
  if (input.fresh) {
    const key = (s: FootContactSample) => `${s.cast}:${s.frame}`;
    const seq = new Map(input.samples.map((s) => [key(s), s]));
    const compared = new Set<string>();
    const other = new Set<string>();
    for (const f of input.fresh) {
      const s = seq.get(key(f));
      if (!s) continue;
      compared.add(f.cast);
      for (const side of ['L', 'R'] as const) {
        const [a, b] = [s.feet[side], f.feet[side]];
        const [va, vb] = [a, b].map((x) => [x.ankle, ...POINTS.map((p) => x[p]), ...(x.sole ? [...x.sole.heel, ...x.sole.foot, ...x.sole.toe] : [])]);
        if (va.length !== vb.length) other.add(f.cast);
        else va.forEach((p, k) => (freshMismatchMm = Math.max(freshMismatchMm, d3(p, vb[k]) * 1000)));
      }
    }
    for (const cast of other) unmeasured.push(`${cast}: the fresh evaluation has other drawn sole vertices`);
    for (const cast of byCast.keys()) if (!compared.has(cast)) unmeasured.push(`${cast}: no fresh evaluation of a sampled frame`);
  }
  const L = FOOT_CONTACT_LIMITS;
  const report: ContactReport = {
    limits: L,
    drift: distribution(drift, L.driftMm),
    drag: distribution(drag, L.driftMm),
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
    flights,
    freshMismatchMm,
    unmeasured,
    warnings,
    discontinuityCheck: input.resample
      ? { method: 'bisection', channels: CHANNELS.map((c) => c.name) }
      : predicted || !byCast.size
        ? { method: 'frame-steps', channels: ['root', 'heading', 'pelvis', 'ankle', 'hip', 'knee', 'boot', 'toe-box'] }
        : { method: 'plan-steps', channels: CHANNELS.filter((c) => c.unit === 'mm' || c.name === 'heading').map((c) => c.name) },
    rows,
    pass: false,
  };
  report.pass =
    unmeasured.length === 0 &&
    report.drift.violations === 0 &&
    report.drag.violations === 0 &&
    report.penetration.violations === 0 &&
    report.lift.violations === 0 &&
    report.ikError.violations === 0 &&
    disc.length <= L.discontinuities &&
    unexplained.length <= L.unexplainedLockLoss &&
    flights.faults.length === 0 &&
    freshMismatchMm === 0;
  return report;
}

/** The discontinuities of one cast member (frames sorted, all values finite). */
function discontinuitiesOf(
  cast: string,
  frames: readonly FootContactSample[],
  refs: ReadonlyMap<string, FootContactSample>,
  resample: ((t: number, cast: string) => FootContactSample | null) | null,
): Discontinuity[] {
  const out: Discontinuity[] = [];
  const adjacent = (k: number) => k >= 1 && k < frames.length && frames[k].frame === frames[k - 1].frame + 1;
  const ref = (k: number) => refs.get(`${cast}:${frames[k].frame}`);
  // the knee that the drawn hip and ankle allow: bone lengths are constant, so a knee off this point has popped (that the
  // bones and the direction are those of the measured leg is measureFootContact's to say)
  const bones = {} as Record<Side, { thigh: number; shin: number }>;
  for (const d of ['L', 'R'] as const)
    bones[d] = { thigh: median(frames.map((s) => d3(s.feet[d].joints.hip, s.feet[d].joints.knee))), shin: median(frames.map((s) => d3(s.feet[d].joints.knee, s.feet[d].joints.ankle))) };
  // and the way it points from its foot is taken as it is drawn (measureFootContact says whether it is the plan's)
  const outwards = {} as Record<Side, number>;
  for (const d of ['L', 'R'] as const) outwards[d] = median(frames.map((s) => kneeOff(s.feet[d], refs.get(`${cast}:${s.frame}`)?.feet[d])).filter(Number.isFinite));
  const allowedKnee = (s: FootContactSample, d: Side): V3 => {
    const j = s.feet[d].joints;
    const yaw = footYaw(s.feet[d]) + plannedTurn(refs.get(`${cast}:${s.frame}`)?.feet[d]) + outwards[d];
    return kneeOf(j.hip, j.ankle, yaw, bones[d].thigh, bones[d].shin);
  };

  for (const ch of CHANNELS) {
    for (const side of ch.side ? (['L', 'R'] as const) : ([null] as const)) {
      const d = side ?? 'L';
      const name = side ? `${ch.name}.${side}` : ch.name;
      const add = (t0: number, t1: number, jump: number) => out.push({ cast, ...(side ? { side } : {}), channel: name, t0, t1, jump, unit: ch.unit });
      const steps: (V3 | null)[] = frames.map((_, k) => (adjacent(k) ? change(ch.get(frames[k - 1], d), ch.get(frames[k], d), ch.unit) : null));
      const planned = (k: number): V3 | null => {
        if (ch.fixed) return [0, 0, 0];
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
          const at = (t: number) => {
            const s = resample(t, cast);
            return s && ch.get(s, d);
          };
          const j = bisectJump(at, frames[k - 1].t, frames[k].t, ch.unit, limit);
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

export function summarize(r: ContactReport, meta: { backend: 'threejs' | 'cycles'; locomotion: string; report: string }): FootContactSummary {
  return {
    version: CONTACT_METRICS_VERSION,
    backend: meta.backend,
    locomotion: meta.locomotion,
    pass: r.pass,
    maxMm: { drift: r.drift.max, penetration: r.penetration.max, lift: r.lift.max, ikError: r.ikError.max, drag: r.drag.max },
    discontinuities: r.discontinuities.length,
    unexplainedLockLoss: r.lockLoss.unexplained.length,
    ...(r.flights.planned ? { flights: { planned: r.flights.planned, faults: r.flights.faults.length } } : {}),
    freshMismatchMm: r.freshMismatchMm,
    ...(r.unmeasured.length ? { unmeasured: r.unmeasured } : {}),
    ...(r.warnings.length ? { warnings: r.warnings } : {}),
    report: meta.report,
  };
}
