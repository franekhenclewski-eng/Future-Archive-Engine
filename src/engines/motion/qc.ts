/**
 * Motion QC of the motion engine (Stage III Part IV, global stage 4): deterministic checks over a motion track
 * (`fae.motion.track/1`). Every check measures the poses, objects and claims the track carries; nothing is re-generated
 * and nothing is assumed. Failing frames of one check on one joint or object are grouped into one finding per run of
 * consecutive frames, graded by the run's peak against {@link MOTION_QC_THRESHOLDS}.
 *
 * Checks (finding `check` names):
 * - `track-structure` (error): the track does not fit the skeleton (bone count, empty frames, a frame with the wrong
 *   number of bones), a frame range outside the track, an object with the wrong number of poses, an attachment to an
 *   unknown object or bone. A fatal structure error stops the other checks: nothing else could be trusted.
 * - `foot-slide` (warning/error): a planted foot's loaded contact pivot moves horizontally between consecutive frames.
 * - `foot-drift` (warning/error): a planted foot's loaded contact pivot is away (3-D) from where the plant's lock puts
 *   it; catches a slow creep that never exceeds the per-frame slide threshold, and a foot that lifts while planted.
 * - `foot-slide-unchecked` (info): plant frames that could not be checked (heel-strike frames without a sole model).
 * - `foot-penetration` (warning/error): sole points (or foot joints) below the surface: the plant's `ground` while the
 *   foot is planted, the floor (`opts.floor`, default z = 0) otherwise.
 * - `joint-limit` (warning/error): anatomical limit excess from anatomy.ts `limitViolations` (flexion and abduction).
 * - `pose-pop` (warning): a bone's frame-to-frame local rotation change is a spike against its neighbours.
 * - `root-speed` (error): the pelvis joint (the character's root bone, not the armature origin, which turns about the
 *   hips) moves faster than a person can.
 * - `contact-gap` (error): a `geometric-contact` span whose body part is further from its target than the tolerance.
 * - `contact-unmeasurable` (error): a geometric contact whose target or body part the track does not provide.
 * - `attachment` (error): an attached object's pose differs from `attachedPose(bone, offset)`.
 * - `unsupported-object` (error): an object that is not attached, not simulated and not moving, yet rests on nothing.
 * - `object-moves-by-itself` (error): an object that moves while neither attached nor simulated.
 * - `required-stage` (error) and `optional-stage` (warning): from `stageVerdict`.
 *
 * Approximations (recorded, not hidden):
 * - Feet: with a sole model (balance.ts `footSoles`, from `opts.restGround` or `opts.soles`) the heel pivot is the
 *   mean of the two heel points and the ball pivot the mean of the two ball points, all five sole points are checked
 *   for penetration. Without one, the heel pivot is the ankle joint and the ball pivot the toe-base joint (2–3 cm
 *   above the real contact, so a roll onto the ball reads as up to ~2 mm/frame of slide); heel-strike frames are then
 *   not checked (`foot-slide-unchecked`) and penetration is checked on the ankle and toe-base joints only (a foot
 *   sunk less than the ankle height goes unseen).
 * - The loaded pivot: declared heel-strike frames load the heel, heel-off (`toe`) frames the ball; flat frames and
 *   plants without phases count as not sliding while either pivot stays (a foot that rolls about its heel or ball
 *   does not slide).
 * - Contact positions are skeletal points: a hand is the midpoint of its bone's head (wrist) and the middle finger's
 *   base (the palm centre; the hand bone's midpoint when the rig has no middle finger); a finger is the tail of its
 *   last bone (the fingertip); a foot is its sole points (or ankle and toe-base joints); a toe the tail of its last
 *   bone; any other joint the head of its first bone and the tail of its last. These points lie inside the flesh, so
 *   the gap is measured to the point minus a soft-tissue allowance (`contactSkinMm`, provisional estimates).
 * - Object poses are compared through the corners of the object's box (a cylinder's bounding box): the largest
 *   corner displacement, so a rotation error counts at the object's extremities.
 * - Support: an object rests when its lowest point is within `supportToleranceMm` of the floor or of the `supportTop`
 *   (world height and a rectangle turned with the object; static surfaces) of another object under its centre. A hand holding an
 *   object without an attachment does not support it: a geometric contact holds nothing (docs/motion/INTERACTION.md).
 * - An object counts as simulated while a `physically-simulated` contact span targets it, or for the whole track when
 *   listed in `opts.simulatedObjects`. Objects in `opts.fixedObjects` (set pieces fixed to the world: a wall shelf) are
 *   exempt from the support check, not from the motion check.
 *
 * The foot distances (slide per frame, distance from the lock, depth) are the primitives of the production foot-contact
 * metrics (character/contact-metrics.ts, docs/FOOT_CONTACT.md), so one definition measures both. What differs is stated
 * here: this engine's own thresholds, the `either` pivot rule, and the declared phases of a plant instead of the windows
 * of a locomotion plan.
 *
 * Deterministic: no randomness, no clocks; findings are sorted by a total order.
 */
import { DEG, add, clamp, dist, qAngle, qConj, qMul, qRotate, scale, xApply, xInverse, type V3, type Xform } from './math.js';
import { hasJoint, jointBone, tailPos, worldTransforms, type CanonicalJoint, type Side, type Skeleton } from './skeleton.js';
import { jointAxes, limitViolations, type JointAxes } from './anatomy.js';
import { footSoles, solePoints, type FootSole } from './balance.js';
import { attachedPose, stageVerdict, type FootPlant, type MotionTrack, type ObjectTrack } from './track.js';
import { penetrationOf, plannedError, skateSeries } from '../character/index.js';

export type QcSeverity = 'info' | 'warning' | 'error';

export interface QcFinding {
  check: string;
  severity: QcSeverity;
  reason: string;
  /** first and last frame (inclusive) of the run of failing frames */
  frames: [number, number];
  /** peak measured value of the run, in the unit of the check's threshold */
  value: number;
  /** the threshold the peak was graded against (the error threshold for an error, the warning threshold otherwise) */
  threshold: number;
  /** canonical joint (feet, contacts, limits) or bone name (`pose-pop`) */
  joint?: string;
  object?: string;
  /** `joint-limit` only: the anatomical axis that exceeds its range */
  axis?: 'flex' | 'abd' | 'twist';
}

export interface MotionQcResult {
  /** no error finding */
  ok: boolean;
  findings: QcFinding[];
  /** peak measures (units in the key) of what was measured; keys are present only for what the track has */
  measures: Record<string, number>;
}

/** Thresholds of motion QC. Distances in millimetres, angles in degrees. */
export interface MotionQcThresholds {
  /** planted foot slide: horizontal displacement of the loaded contact pivot between consecutive frames, mm/frame */
  slideWarnMm: number;
  slideErrorMm: number;
  /** planted foot drift: 3-D distance of the loaded contact pivot from where the plant's lock puts it, mm */
  driftWarnMm: number;
  driftErrorMm: number;
  /** depth of the lowest sole point (or foot joint) below the surface, mm */
  penetrationWarnMm: number;
  penetrationErrorMm: number;
  /** anatomical limit excess (anatomy.ts limitViolations), degrees */
  limitWarnDeg: number;
  limitErrorDeg: number;
  /** pose pop: a bone's frame-to-frame local rotation change above `popRatio` × the median of its neighbouring changes … */
  popRatio: number;
  /** … and above this many degrees */
  popMinDeg: number;
  /** neighbouring changes taken on each side of a frame for the median (the frame's own change excluded) */
  popNeighbours: number;
  /** pelvis joint speed, m/s */
  rootSpeedErrorMps: number;
  /** tolerance of a geometric contact whose span gives none, mm */
  contactToleranceMm: number;
  /** soft tissue between a contact's skeletal point and the skin, subtracted from the measured gap, mm */
  contactSkinMm: { hand: number; finger: number; foot: number; other: number };
  /** largest corner deviation of an attached object from attachedPose(bone, offset), mm */
  attachmentErrorMm: number;
  /** an object whose corners move less than this between two frames is not moving, mm */
  objectStillMm: number;
  /** a resting object's lowest point must be within this of a support (floor or a supportTop under its centre), mm */
  supportToleranceMm: number;
}

export const MOTION_QC_THRESHOLDS: Readonly<MotionQcThresholds> = {
  slideWarnMm: 2,
  slideErrorMm: 5,
  driftWarnMm: 10,
  driftErrorMm: 25,
  penetrationWarnMm: 5,
  penetrationErrorMm: 10,
  limitWarnDeg: 2,
  limitErrorDeg: 8,
  popRatio: 3,
  popMinDeg: 12,
  popNeighbours: 2,
  rootSpeedErrorMps: 4,
  contactToleranceMm: 5,
  contactSkinMm: { hand: 15, finger: 6, foot: 0, other: 0 },
  attachmentErrorMm: 1,
  objectStillMm: 0.5,
  supportToleranceMm: 5,
};

/**
 * What each threshold rests on, and whether it is provisional (a starting value not yet calibrated on reference motion).
 * A note that says "compared" was held against plain walking and running of one person from 100STYLE
 * (docs/motion/README.md, "Thresholds against motion capture": the data, the method and the full table). A comparison is
 * not a calibration: where captured motion itself crosses a value, the value would have to be relaxed to fit it, and it
 * was not. So those values stay starting values, now known to be stricter than a capture.
 */
export const MOTION_QC_THRESHOLD_NOTES: Readonly<Record<keyof MotionQcThresholds, { provisional: boolean; note: string }>> = {
  slideWarnMm: {
    provisional: true,
    note: 'starting value: 2 mm/frame (6 cm/s at 30 fps) of a loaded pivot is the first visible skate; compared, captured walking: median 0.2, 21 % of the contact frames above 2',
  },
  slideErrorMm: {
    provisional: true,
    note: 'starting value: 5 mm/frame (15 cm/s at 30 fps) reads as a foot skating; compared, captured walking: 95th percentile 5.9, 8 % of the contact frames above 5',
  },
  driftWarnMm: { provisional: true, note: 'starting value: a planted pivot 1 cm from its lock; compared, captured walking: 95th percentile 13.7 mm, 11 % of the contact frames above 10' },
  driftErrorMm: {
    provisional: true,
    note: 'starting value: 2.5 cm, a visibly moved or lifted planted foot; compared, captured walking: 99th percentile 29.0 mm, 1.2 % of the contact frames above 25',
  },
  penetrationWarnMm: {
    provisional: true,
    note: 'starting value: about the sole thickness a shoe hides; a capture cannot judge it (a real foot does not enter the floor: the depth it shows is its own error)',
  },
  penetrationErrorMm: { provisional: true, note: 'starting value: a foot visibly in the floor; not judged by a capture, as above' },
  limitWarnDeg: { provisional: false, note: 'the anatomy model tolerance (anatomy.ts LIMIT_TOLERANCE_DEG) over the AAOS ranges' },
  limitErrorDeg: {
    provisional: true,
    note: 'starting value: 8° beyond a healthy adult range of motion; compared, captured walking keeps knee and ankle inside the ranges, captured running passes the ankle one by 14.5°',
  },
  popRatio: {
    provisional: true,
    note: 'starting value: a change three times its neighbourhood is a spike, not motion; compared, with popMinDeg it still fires 67 times in 119 s of captured walking, mostly on the toes',
  },
  popMinDeg: {
    provisional: true,
    note: 'starting value: below 12° per frame a spike is too small to read as a pop; compared, the largest change in captured walking is 12.5° at the knee, 12.8° at the ankle and 27.6° at the toes',
  },
  popNeighbours: {
    provisional: true,
    note: 'two changes on each side: a single-frame spike shows as two large changes, so the median of four stays robust; compared with popRatio and popMinDeg, whose captured pops were counted with it',
  },
  rootSpeedErrorMps: {
    provisional: true,
    note: 'starting value: above the engine’s run (Froude 0.6 ≈ 2.3 m/s for a 0.9 m leg) with margin; compared, captured running reaches 2.24 m/s; a sprint is faster',
  },
  contactToleranceMm: { provisional: true, note: 'the default gap of a geometric contact when its span gives no tolerance; the captures hold no reach or touch' },
  contactSkinMm: { provisional: true, note: 'estimates of the flesh between the skeletal point and the skin: palm ≈ 15 mm, fingertip ≈ 6 mm; sole points are on the skin; not measured on people' },
  attachmentErrorMm: { provisional: false, note: 'a kinematic attachment is exact up to floating point; 1 mm leaves room for exported precision' },
  objectStillMm: { provisional: true, note: 'below this a corner displacement is numerical noise, not motion; the captures hold no objects' },
  supportToleranceMm: { provisional: true, note: 'starting value: a resting object within 5 mm of its support; the captures hold no objects' },
};

export const MOTION_QC_PROVISIONAL: readonly (keyof MotionQcThresholds)[] = (Object.keys(MOTION_QC_THRESHOLD_NOTES) as Array<keyof MotionQcThresholds>).filter(
  (k) => MOTION_QC_THRESHOLD_NOTES[k].provisional,
);

export interface MotionQcOptions {
  /** floor the rest skeleton stands on (stance.ts StanceParams.ground; tests/motion-fixture.ts `ground`): enables the sole model */
  restGround?: number;
  /** a sole model to use instead of footSoles(skel, restGround) */
  soles?: Record<Side, FootSole>;
  /** world floor height, metres (default 0): penetration outside plants, objects resting on the ground, `floor`/`ground` contact targets */
  floor?: number;
  thresholds?: Partial<MotionQcThresholds>;
  /** objects fixed to the set (exempt from the support check) */
  fixedObjects?: readonly string[];
  /** objects a solver moves for the whole track */
  simulatedObjects?: readonly string[];
  /** precomputed joint axes (jointAxes(skel)) */
  axes?: Map<CanonicalJoint, JointAxes>;
}

/** Order of checks in the sorted findings. */
export const QC_CHECKS = [
  'track-structure',
  'foot-slide',
  'foot-drift',
  'foot-slide-unchecked',
  'foot-penetration',
  'joint-limit',
  'pose-pop',
  'root-speed',
  'contact-gap',
  'contact-unmeasurable',
  'attachment',
  'unsupported-object',
  'object-moves-by-itself',
  'required-stage',
  'optional-stage',
] as const;

// ---------------------------------------------------------------------------------------------------------------------
// shared geometry (also used by recovery.ts)

/** Heel and ball contact pivots of a foot in its foot bone's frame (see the header for the model without soles). */
export interface FootPivots {
  heel: V3;
  ball: V3;
  /** true when the pivots come from a sole model */
  soles: boolean;
}

export function footPivots(skel: Skeleton, side: Side, soles?: Record<Side, FootSole>): FootPivots {
  const fb = jointBone(skel, `foot.${side}`);
  const sole = soles?.[side];
  if (sole && sole.bones[0] === fb && sole.bones[1] === fb && sole.bones[2] === fb && sole.bones[3] === fb) {
    const l = sole.local;
    return { heel: scale(add(l[0], l[1]), 0.5), ball: scale(add(l[2], l[3]), 0.5), soles: true };
  }
  const ball = hasJoint(skel, `toes.${side}`) ? xApply(xInverse(skel.restWorld[fb]), skel.restWorld[jointBone(skel, `toes.${side}`)].t) : ([0, skel.lengths[fb], 0] as V3);
  return { heel: [0, 0, 0], ball, soles: false };
}

/** Lowest point of a foot: its sole points with a sole model, else its ankle and toe-base joints (the header's approximation). */
export function footLowestZ(skel: Skeleton, world: readonly Xform[], side: Side, soles?: Record<Side, FootSole>): number {
  const fb = jointBone(skel, `foot.${side}`);
  const pts = soles ? solePoints(skel, world, soles[side]) : [world[fb].t, hasJoint(skel, `toes.${side}`) ? world[jointBone(skel, `toes.${side}`)].t : tailPos(skel, world, fb)];
  return Math.min(...pts.map((p) => p[2]));
}

/** Which pivot carries a planted foot at a frame: heel-strike → heel, heel-off → ball, otherwise either. */
export type PivotRule = 'heel' | 'ball' | 'either';

export function pivotRule(plant: FootPlant, f: number): PivotRule {
  const p = plant.phases;
  if (!p) return 'either';
  if (f >= p.heel[0] && f <= p.heel[1]) return 'heel';
  if (f >= p.toe[0] && f <= p.toe[1]) return 'ball';
  return 'either';
}

const rulePivots = (rule: PivotRule, pv: FootPivots): V3[] => (rule === 'heel' ? [pv.heel] : rule === 'ball' ? [pv.ball] : [pv.heel, pv.ball]);

/** A point of this engine's z-up world in the y-up world of the shared metrics. */
const yUp = (p: V3): V3 => [p[0], p[2], -p[1]];

/** Drift of a planted foot (metres): 3-D distance of its loaded pivot from where the lock puts it (the smaller of two for `either`). */
export function plantDrift(foot: Xform, plant: FootPlant, rule: PivotRule, pv: FootPivots): number {
  const pivots = rulePivots(rule, pv);
  const at = (x: Xform) => pivots.map((p) => yUp(xApply(x, p)));
  return Math.min(...plannedError(at(foot), at(plant.lock)));
}

/** Horizontal slide (metres) of a planted foot's loaded pivot between two foot transforms. */
export function plantSlide(prev: Xform, cur: Xform, rule: PivotRule, pv: FootPivots): number {
  return Math.min(...rulePivots(rule, pv).map((p) => skateSeries([yUp(xApply(prev, p)), yUp(xApply(cur, p))])[1]));
}

/** The plant of a side that covers a frame, if any. */
export const plantAt = (plants: readonly FootPlant[], side: Side, f: number): FootPlant | undefined => plants.find((p) => p.side === side && f >= p.frames[0] && f <= p.frames[1]);

type Shape = ObjectTrack['shape'];

/** Half extents of a shape's bounding box in the object frame. */
function halfExtents(shape: Shape): V3 {
  if (shape.kind === 'box') return [shape.size[0] / 2, shape.size[1] / 2, shape.size[2] / 2];
  const r = shape.radius,
    h = shape.length / 2;
  return shape.axis === 'x' ? [h, r, r] : shape.axis === 'y' ? [r, h, r] : [r, r, h];
}

/** Corners of a shape's bounding box (object frame). */
export function shapeCorners(shape: Shape): V3[] {
  const e = halfExtents(shape);
  const out: V3[] = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) out.push([sx * e[0], sy * e[1], sz * e[2]]);
  return out;
}

/** Largest corner displacement (metres) between two poses of a shape. */
export function poseDeviation(shape: Shape, a: Xform, b: Xform): number {
  let d = 0;
  for (const c of shapeCorners(shape)) d = Math.max(d, dist(xApply(a, c), xApply(b, c)));
  return d;
}

/** Signed distance (metres) from a world point to a shape at a pose (negative inside). */
export function shapeSignedDistance(shape: Shape, pose: Xform, p: readonly number[]): number {
  const l = xApply(xInverse(pose), p);
  if (shape.kind === 'box') {
    const q = [Math.abs(l[0]) - shape.size[0] / 2, Math.abs(l[1]) - shape.size[1] / 2, Math.abs(l[2]) - shape.size[2] / 2];
    const outside = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0));
    return outside + Math.min(Math.max(q[0], q[1], q[2]), 0);
  }
  const k = shape.axis === 'x' ? 0 : shape.axis === 'y' ? 1 : 2;
  const axial = Math.abs(l[k]);
  const radial = Math.hypot(...l.filter((_, i) => i !== k));
  const d0 = radial - shape.radius,
    d1 = axial - shape.length / 2;
  return Math.min(Math.max(d0, d1), 0) + Math.hypot(Math.max(d0, 0), Math.max(d1, 0));
}

/** Lowest world z of a shape at a pose. */
export function shapeLowestZ(shape: Shape, pose: Xform): number {
  if (shape.kind === 'box') return Math.min(...shapeCorners(shape).map((c) => xApply(pose, c)[2]));
  const axis: V3 = shape.axis === 'x' ? [1, 0, 0] : shape.axis === 'y' ? [0, 1, 0] : [0, 0, 1];
  const a = qRotate(pose.q, axis);
  const az = clamp(Math.abs(a[2]), 0, 1);
  return pose.t[2] - az * (shape.length / 2) - shape.radius * Math.sqrt(1 - az * az);
}

export type ContactSkin = keyof MotionQcThresholds['contactSkinMm'];

/** Skeletal points that stand for a body part in a contact check, and which soft-tissue allowance applies (header). */
export function contactPoints(skel: Skeleton, world: readonly Xform[], joint: CanonicalJoint, soles?: Record<Side, FootSole>): { points: V3[]; skin: ContactSkin } {
  const bones = skel.joints.get(joint) ?? [];
  const first = bones[0],
    last = bones[bones.length - 1];
  const m = /^(hand|foot|toes|thumb|index|middle|ring|pinky)\.(L|R)$/.exec(joint);
  const kind = m?.[1];
  const side = m?.[2] as Side | undefined;
  if (kind === 'hand') {
    const h = world[first].t;
    const other = hasJoint(skel, `middle.${side!}`) ? world[jointBone(skel, `middle.${side!}`)].t : tailPos(skel, world, first);
    return { points: [scale(add(h, other), 0.5)], skin: 'hand' };
  }
  if (kind === 'foot') {
    const sole = soles?.[side!];
    if (sole) return { points: solePoints(skel, world, sole), skin: 'foot' };
    const pts: V3[] = [world[first].t];
    pts.push(hasJoint(skel, `toes.${side!}`) ? world[jointBone(skel, `toes.${side!}`)].t : tailPos(skel, world, first));
    return { points: pts, skin: 'other' };
  }
  if (kind === 'toes') return { points: [tailPos(skel, world, last)], skin: 'other' };
  if (kind) return { points: [tailPos(skel, world, last)], skin: 'finger' };
  return { points: [world[first].t, tailPos(skel, world, last)], skin: 'other' };
}

/**
 * Gap (mm, ≥ 0) of a geometric contact at a frame: the nearest of the body part's skeletal points to the target's
 * surface (`null`: the floor plane), minus the part's soft-tissue allowance.
 */
export function contactGapMm(
  skel: Skeleton,
  world: readonly Xform[],
  joint: CanonicalJoint,
  target: { shape: Shape; pose: Xform } | null,
  floor: number,
  skinMm: MotionQcThresholds['contactSkinMm'],
  soles?: Record<Side, FootSole>,
): number {
  const { points, skin } = contactPoints(skel, world, joint, soles);
  let g = Infinity;
  for (const p of points) g = Math.min(g, (target ? shapeSignedDistance(target.shape, target.pose, p) : p[2] - floor) * 1000 - skinMm[skin]);
  return Math.max(0, g);
}

// ---------------------------------------------------------------------------------------------------------------------
// grouping

interface Run {
  a: number;
  b: number;
  peak: number;
  peakFrame: number;
}

/** Runs of consecutive frames whose value exceeds `limit` (NaN: not checked, ends a run). */
function failingRuns(values: ArrayLike<number>, limit: number): Run[] {
  const out: Run[] = [];
  let cur: Run | null = null;
  for (let f = 0; f < values.length; f++) {
    const v = values[f];
    if (v > limit) {
      if (cur) {
        cur.b = f;
        if (v > cur.peak) {
          cur.peak = v;
          cur.peakFrame = f;
        }
      } else cur = { a: f, b: f, peak: v, peakFrame: f };
    } else if (cur) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

/** Findings for the runs of a per-frame measure: warning above `warn`, error when the run's peak is above `error`. */
function graded(
  values: ArrayLike<number>,
  warn: number | undefined,
  error: number | undefined,
  make: (r: Run, severity: QcSeverity, threshold: number) => Omit<QcFinding, 'severity' | 'frames' | 'value' | 'threshold'>,
): QcFinding[] {
  const limit = warn ?? error!;
  return failingRuns(values, limit).map((r) => {
    const severity: QcSeverity = error !== undefined && r.peak > error ? 'error' : warn !== undefined ? 'warning' : 'error';
    const threshold = severity === 'error' && error !== undefined ? error : limit;
    return { ...make(r, severity, threshold), severity, frames: [r.a, r.b], value: r4(r.peak), threshold };
  });
}

const fr = (r: Run): string => (r.a === r.b ? `frame ${r.a}` : `frames ${r.a}–${r.b}`);

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Total order of findings: check, first frame, last frame, joint, object, axis, reason. */
export function compareFindings(x: QcFinding, y: QcFinding): number {
  const ci = (c: string): number => {
    const i = (QC_CHECKS as readonly string[]).indexOf(c);
    return i < 0 ? QC_CHECKS.length : i;
  };
  const s = (a?: string, b?: string): number => ((a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0);
  return (
    ci(x.check) - ci(y.check) ||
    s(x.check, y.check) ||
    x.frames[0] - y.frames[0] ||
    x.frames[1] - y.frames[1] ||
    s(x.joint, y.joint) ||
    s(x.object, y.object) ||
    s(x.axis, y.axis) ||
    s(x.reason, y.reason)
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// motion QC

/** Run every motion QC check on a track. Never throws on a malformed track: it reports it (`track-structure`). */
export function motionQc(skel: Skeleton, track: MotionTrack, opts: MotionQcOptions = {}): MotionQcResult {
  const th: MotionQcThresholds = { ...MOTION_QC_THRESHOLDS, ...opts.thresholds };
  const findings: QcFinding[] = [];
  const measures: Record<string, number> = {};
  const n = track.frames.length;
  const last = n - 1;
  const floor = opts.floor ?? 0;
  measures.frames = n;
  const structure = (reason: string, frames: [number, number] = [0, Math.max(0, last)], extra: Partial<QcFinding> = {}): void => {
    findings.push({ check: 'track-structure', severity: 'error', reason, frames, value: 1, threshold: 0, ...extra });
  };
  const finish = (): MotionQcResult => {
    findings.sort(compareFindings);
    for (const s of ['error', 'warning', 'info'] as const) measures[`findings.${s}`] = findings.filter((f) => f.severity === s).length;
    return { ok: !findings.some((f) => f.severity === 'error'), findings, measures };
  };

  // structure: fatal problems stop the checks
  if (!skel.validation.ok) structure('the skeleton is not valid (skeleton.ts validation): motion is never judged on an unvalidated rig');
  if (track.skeleton.bones !== skel.bones.length) structure(`the track is for a skeleton of ${track.skeleton.bones} bones; this skeleton has ${skel.bones.length}`);
  if (n === 0) structure('the track has no frames');
  if (!(track.fps > 0)) structure(`frame rate ${track.fps} is not positive`);
  const badFrame = track.frames.findIndex((p) => p.local.length !== skel.bones.length);
  if (badFrame >= 0) structure(`frame ${badFrame} has ${track.frames[badFrame].local.length} bone rotations; the skeleton has ${skel.bones.length}`, [badFrame, badFrame]);
  if (findings.length) return finish();

  /** a declared range clipped to the track; out-of-track parts are reported */
  const within = (r: readonly [number, number], what: string, extra: Partial<QcFinding> = {}): [number, number] | null => {
    if (!(Number.isInteger(r[0]) && Number.isInteger(r[1])) || r[0] > r[1]) {
      structure(`${what}: frame range ${r[0]}–${r[1]} is not a valid range`, [0, last], extra);
      return null;
    }
    if (r[0] < 0 || r[1] > last) structure(`${what}: frame range ${r[0]}–${r[1]} reaches outside the track (0–${last})`, [clamp(r[0], 0, last), clamp(r[1], 0, last)], extra);
    const a = Math.max(0, r[0]),
      b = Math.min(last, r[1]);
    return a <= b ? [a, b] : null;
  };

  const axes = opts.axes ?? jointAxes(skel);
  const worlds = track.frames.map((p) => worldTransforms(skel, p));
  const soles = opts.soles ?? (opts.restGround !== undefined ? footSoles(skel, opts.restGround) : undefined);
  measures['feet.soleModel'] = soles ? 1 : 0;

  // feet: slide, drift, penetration
  let maxSlide = 0,
    maxDrift = 0,
    maxPen = 0;
  for (const side of ['L', 'R'] as const) {
    const fb = jointBone(skel, `foot.${side}`);
    const joint = `foot.${side}`;
    const pv = footPivots(skel, side, soles);
    const slide = new Float64Array(n).fill(NaN);
    const drift = new Float64Array(n).fill(NaN);
    const unchecked = new Float64Array(n).fill(NaN);
    const plants = track.plants.filter((p) => p.side === side);
    for (const plant of plants) {
      const r = within(plant.frames, `plant of foot.${side}`, { joint });
      if (!r) continue;
      for (let f = r[0]; f <= r[1]; f++) {
        const rule = pivotRule(plant, f);
        if (rule === 'heel' && !pv.soles) {
          unchecked[f] = 1;
          continue;
        }
        const d = plantDrift(worlds[f][fb], plant, rule, pv) * 1000;
        drift[f] = d;
        maxDrift = Math.max(maxDrift, d);
        if (f > r[0]) {
          const s = plantSlide(worlds[f - 1][fb], worlds[f][fb], rule, pv) * 1000;
          slide[f] = s;
          maxSlide = Math.max(maxSlide, s);
        }
      }
    }
    findings.push(
      ...graded(slide, th.slideWarnMm, th.slideErrorMm, (r) => ({
        check: 'foot-slide',
        joint,
        reason: `planted foot.${side} slides up to ${r.peak.toFixed(1)} mm/frame (frame ${r.peakFrame}) over ${fr(r)}: its loaded contact pivot moves while it carries weight`,
      })),
      ...graded(drift, th.driftWarnMm, th.driftErrorMm, (r) => ({
        check: 'foot-drift',
        joint,
        reason: `planted foot.${side} is up to ${r.peak.toFixed(1)} mm (frame ${r.peakFrame}) from its lock over ${fr(r)}`,
      })),
    );
    for (const r of failingRuns(unchecked, 0))
      findings.push({
        check: 'foot-slide-unchecked',
        severity: 'info',
        joint,
        frames: [r.a, r.b],
        value: r.b - r.a + 1,
        threshold: 0,
        reason: `heel-strike frames of foot.${side} (${fr(r)}) not checked for slide: no sole model (pass restGround), the ankle is not on the heel pivot`,
      });
    const pen = new Float64Array(n);
    for (let f = 0; f < n; f++) {
      const plant = plantAt(plants, side, f);
      const surface = plant ? plant.ground : floor;
      const depth = penetrationOf([footLowestZ(skel, worlds[f], side, soles)], [surface])[0] * 1000;
      pen[f] = depth;
      maxPen = Math.max(maxPen, depth);
    }
    findings.push(
      ...graded(pen, th.penetrationWarnMm, th.penetrationErrorMm, (r) => ({
        check: 'foot-penetration',
        joint,
        reason: `foot.${side} ${soles ? 'sole' : 'joints (no sole model)'} ${r.peak.toFixed(1)} mm below the surface (frame ${r.peakFrame}) over ${fr(r)}`,
      })),
    );
  }
  if (track.plants.length) {
    measures['footSlide.maxMmPerFrame'] = r4(maxSlide);
    measures['footDrift.maxMm'] = r4(maxDrift);
  }
  measures['footPenetration.maxMm'] = r4(maxPen);

  // joint limits
  const limitVals = new Map<string, { joint: CanonicalJoint; axis: 'flex' | 'abd' | 'twist'; values: Float64Array; signed: Float64Array; lo: Float64Array; hi: Float64Array }>();
  let maxExcess = 0;
  for (let f = 0; f < n; f++) {
    for (const v of limitViolations(skel, track.frames[f], axes, th.limitWarnDeg, worlds[f])) {
      const key = `${v.joint}|${v.axis}`;
      let e = limitVals.get(key);
      if (!e) {
        e = { joint: v.joint, axis: v.axis, values: new Float64Array(n), signed: new Float64Array(n), lo: new Float64Array(n), hi: new Float64Array(n) };
        limitVals.set(key, e);
      }
      e.values[f] = v.excess;
      e.signed[f] = v.value;
      // the effective range (shoulder and hip adduction open with flexion) of this frame
      e.lo[f] = v.range[0];
      e.hi[f] = v.range[1];
      maxExcess = Math.max(maxExcess, v.excess);
    }
  }
  measures['jointLimit.maxExcessDeg'] = r4(maxExcess);
  for (const e of limitVals.values())
    findings.push(
      ...graded(e.values, th.limitWarnDeg, th.limitErrorDeg, (r) => ({
        check: 'joint-limit',
        joint: e.joint,
        axis: e.axis,
        reason: `${e.joint} ${e.axis === 'flex' ? 'flexion' : e.axis === 'abd' ? 'abduction' : 'twist'} ${e.signed[r.peakFrame].toFixed(1)}° is ${r.peak.toFixed(1)}° outside ${e.lo[r.peakFrame].toFixed(0)}–${e.hi[r.peakFrame].toFixed(0)}° (frame ${r.peakFrame}) over ${fr(r)}`,
      })),
    );

  // pose pops: per bone, frame-to-frame change of the local rotation against the median of its neighbouring changes
  let maxChange = 0;
  if (n >= 2) {
    const k = Math.max(1, Math.round(th.popNeighbours));
    for (let b = 0; b < skel.bones.length; b++) {
      const change = new Float64Array(n);
      let peak = 0;
      for (let f = 1; f < n; f++) {
        change[f] = qAngle(qMul(qConj(track.frames[f - 1].local[b]), track.frames[f].local[b])) / DEG;
        peak = Math.max(peak, change[f]);
      }
      maxChange = Math.max(maxChange, peak);
      if (peak <= th.popMinDeg) continue;
      const pop = new Float64Array(n);
      const limitAt = new Float64Array(n);
      for (let f = 1; f < n; f++) {
        if (change[f] <= th.popMinDeg) continue;
        const nb: number[] = [];
        for (let g = f - k; g <= f + k; g++) if (g !== f && g >= 1 && g < n) nb.push(change[g]);
        const lim = Math.max(th.popMinDeg, th.popRatio * median(nb));
        limitAt[f] = lim;
        if (change[f] > lim) pop[f] = change[f];
      }
      for (const r of failingRuns(pop, 0))
        findings.push({
          check: 'pose-pop',
          severity: 'warning',
          joint: skel.bones[b],
          frames: [r.a, r.b],
          value: r4(r.peak),
          threshold: r4(limitAt[r.peakFrame]),
          reason: `bone ${skel.bones[b]} turns ${r.peak.toFixed(1)}° in one frame (frame ${r.peakFrame}; neighbourhood allows ${limitAt[r.peakFrame].toFixed(1)}°) over ${fr(r)}: a pop`,
        });
    }
  }
  measures['pose.maxBoneChangeDeg'] = r4(maxChange);

  // root speed (pelvis joint)
  const pb = jointBone(skel, 'pelvis');
  const speed = new Float64Array(n);
  for (let f = 1; f < n; f++) speed[f] = dist(worlds[f][pb].t, worlds[f - 1][pb].t) * track.fps;
  measures['root.maxSpeedMps'] = r4(Math.max(0, ...speed));
  findings.push(
    ...graded(speed, undefined, th.rootSpeedErrorMps, (r) => ({
      check: 'root-speed',
      joint: 'pelvis',
      reason: `the pelvis moves at ${r.peak.toFixed(2)} m/s (frame ${r.peakFrame}) over ${fr(r)}`,
    })),
  );

  // objects
  const objects = new Map<string, ObjectTrack>();
  for (const o of track.objects) {
    if (o.poses.length !== n) structure(`object ${o.id} has ${o.poses.length} poses for ${n} frames`, [0, last], { object: o.id });
    else objects.set(o.id, o);
  }

  // geometric contacts
  let maxGap = -Infinity;
  for (const c of track.contacts) {
    if (c.kind !== 'geometric-contact') continue;
    const r = within(c.frames, `contact ${c.id}`, { joint: c.joint, object: c.target });
    if (!r) continue;
    const obj = objects.get(c.target);
    const plane = !obj && (c.target === 'floor' || c.target === 'ground');
    const unmeasurable = !hasJoint(skel, c.joint) ? `the skeleton does not map ${c.joint}` : !obj && !plane ? `target ${c.target} is not an object of the track (nor floor/ground)` : null;
    if (unmeasurable) {
      findings.push({
        check: 'contact-unmeasurable',
        severity: 'error',
        joint: c.joint,
        object: c.target,
        frames: r,
        value: 1,
        threshold: 0,
        reason: `geometric contact ${c.id} cannot be measured: ${unmeasurable}`,
      });
      continue;
    }
    const tol = c.tolerance !== undefined ? c.tolerance * 1000 : th.contactToleranceMm;
    const gap = new Float64Array(n).fill(NaN);
    for (let f = r[0]; f <= r[1]; f++) {
      gap[f] = contactGapMm(skel, worlds[f], c.joint, plane ? null : { shape: obj!.shape, pose: obj!.poses[f] }, floor, th.contactSkinMm, soles);
      maxGap = Math.max(maxGap, gap[f]);
    }
    findings.push(
      ...graded(gap, undefined, tol, (rr) => ({
        check: 'contact-gap',
        joint: c.joint,
        object: c.target,
        reason: `geometric contact ${c.id}: ${c.joint} is ${rr.peak.toFixed(1)} mm from ${c.target} (frame ${rr.peakFrame}; tolerance ${tol.toFixed(1)} mm) over ${fr(rr)}`,
      })),
    );
  }
  if (maxGap > -Infinity) measures['contact.maxGapMm'] = r4(maxGap);

  // attachments
  let maxDev = -Infinity;
  const attachedFrames = new Map<string, Uint8Array>();
  for (const at of track.attachments) {
    const obj = objects.get(at.object);
    if (!obj) {
      if (!track.objects.some((o) => o.id === at.object)) structure(`attachment to unknown object ${at.object}`, [0, last], { object: at.object, joint: at.joint });
      continue;
    }
    if (!(Number.isInteger(at.bone) && at.bone >= 0 && at.bone < skel.bones.length)) {
      structure(`attachment of ${at.object} to bone index ${at.bone}, outside the skeleton`, [0, last], { object: at.object, joint: at.joint });
      continue;
    }
    const r = within(at.frames, `attachment of ${at.object}`, { object: at.object, joint: at.joint });
    if (!r) continue;
    let marks = attachedFrames.get(at.object);
    if (!marks) attachedFrames.set(at.object, (marks = new Uint8Array(n)));
    const dev = new Float64Array(n).fill(NaN);
    for (let f = r[0]; f <= r[1]; f++) {
      marks[f] = 1;
      dev[f] = poseDeviation(obj.shape, attachedPose(worlds[f][at.bone], at.offset), obj.poses[f]) * 1000;
      maxDev = Math.max(maxDev, dev[f]);
    }
    findings.push(
      ...graded(dev, undefined, th.attachmentErrorMm, (rr) => ({
        check: 'attachment',
        joint: at.joint,
        object: at.object,
        reason: `${at.object} attached to ${skel.bones[at.bone]} is ${rr.peak.toFixed(2)} mm from where the attachment puts it (frame ${rr.peakFrame}) over ${fr(rr)}`,
      })),
    );
  }
  if (maxDev > -Infinity) measures['attachment.maxDeviationMm'] = r4(maxDev);

  // object support and self-motion
  const simulated = new Map<string, Uint8Array>();
  for (const c of track.contacts) {
    if (c.kind !== 'physically-simulated' || !objects.has(c.target)) continue;
    const r = within(c.frames, `contact ${c.id}`, { joint: c.joint, object: c.target });
    if (!r) continue;
    let marks = simulated.get(c.target);
    if (!marks) simulated.set(c.target, (marks = new Uint8Array(n)));
    for (let f = r[0]; f <= r[1]; f++) marks[f] = 1;
  }
  const supports = [...objects.values()].filter((o) => o.supportTop);
  let unsupportedFrames = 0,
    selfMovingFrames = 0;
  for (const o of objects.values()) {
    const attached = attachedFrames.get(o.id);
    const sim = simulated.get(o.id);
    const allSim = opts.simulatedObjects?.includes(o.id) ?? false;
    const fixed = opts.fixedObjects?.includes(o.id) ?? false;
    const moves = new Float64Array(n).fill(NaN);
    const unsupported = new Float64Array(n).fill(NaN);
    for (let f = 0; f < n; f++) {
      if (attached?.[f] || sim?.[f] || allSim) continue;
      const step = f > 0 ? poseDeviation(o.shape, o.poses[f - 1], o.poses[f]) * 1000 : 0;
      if (f > 0) moves[f] = step;
      if (step > th.objectStillMm) {
        selfMovingFrames++;
        continue;
      }
      if (fixed) continue;
      const low = shapeLowestZ(o.shape, o.poses[f]);
      let gap = Math.abs(low - floor);
      const c = o.poses[f].t;
      for (const s of supports) {
        if (s === o) continue;
        const top = s.supportTop!;
        // the top is turned with the object: along and across its own x axis
        const x = qRotate(s.poses[f].q, [1, 0, 0]);
        const yaw = Math.atan2(x[1], x[0]),
          dx = c[0] - top.centre[0],
          dy = c[1] - top.centre[1];
        const along = Math.cos(yaw) * dx + Math.sin(yaw) * dy,
          across = Math.cos(yaw) * dy - Math.sin(yaw) * dx;
        if (Math.abs(along) <= top.halfSize[0] && Math.abs(across) <= top.halfSize[1]) gap = Math.min(gap, Math.abs(low - top.height));
      }
      unsupported[f] = gap * 1000;
      if (gap * 1000 > th.supportToleranceMm) unsupportedFrames++;
    }
    findings.push(
      ...graded(moves, undefined, th.objectStillMm, (r) => ({
        check: 'object-moves-by-itself',
        object: o.id,
        reason: `${o.id} moves up to ${r.peak.toFixed(1)} mm/frame (frame ${r.peakFrame}) over ${fr(r)} while neither attached nor simulated`,
      })),
      ...graded(unsupported, undefined, th.supportToleranceMm, (r) => ({
        check: 'unsupported-object',
        object: o.id,
        reason: `${o.id} rests on nothing over ${fr(r)}: not attached, not simulated, not moving, and its lowest point is ${r.peak.toFixed(1)} mm from the nearest support (frame ${r.peakFrame})`,
      })),
    );
  }
  if (objects.size) {
    measures['objects.unsupportedFrames'] = unsupportedFrames;
    measures['objects.selfMovingFrames'] = selfMovingFrames;
  }

  // stages
  const verdict = stageVerdict(track.stages);
  const failedRequired = track.stages.filter((s) => s.required && s.status !== 'done');
  const optionalWarn = track.stages.filter((s) => !s.required && (s.status === 'failed' || s.status === 'not-run'));
  const stageFrames = (s: (typeof track.stages)[number]): [number, number] => (s.frames ? [clamp(s.frames[0], 0, last), clamp(s.frames[1], 0, last)] : [0, last]);
  failedRequired.forEach((s, i) =>
    findings.push({
      check: 'required-stage',
      severity: 'error',
      frames: stageFrames(s),
      value: 1,
      threshold: 0,
      reason: `required stage ${verdict.failedRequired[i]}${s.frames ? '' : ' (no frames: the whole track)'}`,
    }),
  );
  optionalWarn.forEach((s, i) =>
    findings.push({
      check: 'optional-stage',
      severity: 'warning',
      frames: stageFrames(s),
      value: 1,
      threshold: 0,
      reason: `optional stage ${verdict.warnings[i]}${s.frames ? '' : ' (no frames: the whole track)'}`,
    }),
  );
  if (track.stages.length) {
    measures['stages.failedRequired'] = failedRequired.length;
    measures['stages.optionalWarnings'] = optionalWarn.length;
  }

  return finish();
}

/** A finding's frames as text ("frame 4", "frames 4–9"). */
export const findingFrames = (f: QcFinding): string => (f.frames[0] === f.frames[1] ? `frame ${f.frames[0]}` : `frames ${f.frames[0]}–${f.frames[1]}`);
