/**
 * The reference interaction scenario of the motion engine (Stage III Part IV §15, global stage 4): a character walks to
 * a table, stops and plants its feet, reaches for a cup, adapts its hand, grips, lifts, carries the cup to another
 * surface, places it, releases it and returns to neutral. The result is one fixed-rate motion track
 * (`fae.motion.track/1`).
 *
 * Nothing is positioned by hand. The stand points come from the surfaces and the skeleton (standPointFor: facing the
 * nearest edge, toes clear of it, the working shoulder in line with the target, at a reach distance from the arm's
 * lengths). The grip comes from the grasp solver and the arm (interaction.ts chooseGrasp), with the supporting table
 * as an obstacle. The carry pose comes from the arm's lengths and keeps the cup at the grip's orientation. The place
 * spot is the target surface's top point nearest the cup's start, unless the spec names one. Every stage is recorded
 * with what it measured. A stage that cannot be done is marked failed with the reason, and the sequence fails. A
 * missing grip, an unrealised wrist or an unsupported placement is never reported as done.
 *
 * Kinematic only. The cup moves because a constrained attachment ties it to the hand bone from the hold to the end
 * of the lowering. Before that it rests on the first table and after that on the second. Contacts are declared as what
 * they are (track.ts ContactKind): fingers that touch the cup are geometric contacts (measured), the hold is a
 * constrained attachment, and nothing is physically simulated.
 */
import { jointAxes, limitViolations } from './anatomy.js';
import { footSoles, supportState, type FootSole } from './balance.js';
import { crossfade } from './blend.js';
import { armDepth, bodyDepth, cylinderObstacle, holdArmIn, standingDepth, type Depth, type HeldArm, type HeldIn, type Obstacle } from './clearance.js';
import {
  GRASP_POLES,
  ORIENTATION_TOLERANCE_DEG,
  backedOff,
  chooseGrasp,
  applyBodyReach,
  attachmentOffset,
  handObstaclePenetration,
  kneeBendFor,
  kneeBentPose,
  preGraspSlide,
  type BodyReachParams,
  type GraspChoice,
  type KneeBend,
} from './interaction.js';
import {
  adductOutOfSupport,
  clearOfObject,
  closeOnObject,
  FINGERS,
  measureHand,
  openHandLocals,
  placeHand,
  rigHand,
  solutionLocals,
  blendHand,
  physicalEstimate,
  type Finger,
  type RigHand,
} from './grasp.js';
import { synthesizeLocomotion, planFootsteps, GAITS, type FootstepPlan, type LocomotionFrame, type PlantPhase } from './locomotion.js';
import { MOTION_CUP, AXIALLY_SYMMETRIC, nearestTopPoint, restingOn, surfaceLocal, surfacePoint, surfaceSdf, surfaceTrack, supportCheck, uprightPose, type Surface } from './objects.js';
import { add, clamp, DEG, dist, facing, headingOf, lerp3, normalize, qAngle, qConj, qMul, qRotate, qSlerp, scale, smootherstep, xApply, xInverse, xMul, type Q, type V3, type Xform } from './math.js';
import { MOTION_QC_THRESHOLDS, contactGapMm, motionQc, type MotionQcResult } from './qc.js';
import { recoverTrack, type RecoveryResult } from './recovery.js';
import { clonePose, jointBone, skeletonFingerprint, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';
import { footOffsets, footTransform, leftOf, neutralStance, stanceParams, type StanceParams } from './stance.js';
import { characterSystem } from '../character/index.js';
import { MOTION_TRACK_SCHEMA, stageVerdict, type Attachment, type ContactSpan, type FootPlant, type MotionTrack, type ObjectTrack, type StageRecord } from './track.js';

export const MOTION_SCENARIO_VERSION = '1.2.0';
/**
 * Generator id of a cup track whose grasp the 1.0.0 rules choose and whose open hand needs no change. Up to 1.1.0 such
 * a track was bit-identical to what generator 1.0.0 built and kept its id; 1.2.0 changes every walk (planted feet hold
 * their pivot, the hips rise and fall more slowly, the toe tips stay above the floor), so both ids carry its number.
 */
export const CUP_SCENARIO_GENERATOR = `motion.scenario.cup@${MOTION_SCENARIO_VERSION}`;
/**
 * Generator id of a cup track that needed a rule 1.0.0 did not have. Of 1.1.0: the interaction 1.1.0 grasp choice (a
 * knee bend, the stricter acceptance changing the grip); grasp 1.1.0, fingers of the open hand brought out of the
 * table; a grip with a grasp strategy the character engine added after its grasp engine 1.0.0, which motion-cup 1.1.0
 * lists; an approach arc raised because the fingers would enter the table on the 1.0.0 one; a knee bend at the place.
 * Of 1.2.0: the cup comes up at the end of the walk to a surface that is higher than the carry (`carryRaise`); the hand
 * comes up before it goes forward to the table (`approachEarly`) or sweeps back round a surface (`recoverAround`); the
 * body stands aside for it (`standAside`). Every stage since 1.1.0 measures the digits as capsules (fingertips included)
 * where 1.0.0 sampled their bone heads, so a fingertip the heads missed counts against the stage's 1 mm limit.
 */
export const CUP_SCENARIO_GENERATOR_1_1 = `${CUP_SCENARIO_GENERATOR}+adapted`;

/** Durations of the scenario's stages, seconds (the walks take as long as their footstep plans). */
export interface CupTiming {
  settle: number;
  approach: number;
  preGrasp: number;
  contact: number;
  closure: number;
  hold: number;
  lift: number;
  settlePlace: number;
  transfer: number;
  lower: number;
  release: number;
  recover: number;
  neutral: number;
}

export const CUP_TIMING: Readonly<CupTiming> = {
  settle: 0.4,
  approach: 1.0,
  preGrasp: 0.25,
  contact: 0.5,
  closure: 0.4,
  hold: 0.25,
  lift: 0.9,
  settlePlace: 0.3,
  transfer: 0.9,
  lower: 0.6,
  release: 0.4,
  recover: 1.8,
  neutral: 0.6,
};

/** Fractions of the arm that set the derived poses (see the header): documented constants, not positions. */
export const CUP_SCENARIO_RATIOS = {
  /** horizontal shoulder → palm-centre distance of a comfortable one-handed reach, × (upper arm + forearm + palm / 2) */
  reach: 0.6,
  /** toes clear of a surface's edge: foot length (ankle to toe joint) + this, metres. It covers the toes of a foot that turns for
   * the next walk: with 0.1 the bare ones of e2e-01 were 1.7 mm in the desk of `moved` */
  toeClearance: 0.105,
  /** the working shoulder is put this fraction of the shoulder half-width further out than the target's line */
  shoulderInline: 1,
  /** 1.2.0: where the standing hand would hang into the other surface or a leg stand in it, steps aside along the edge (away
   * from the hand's side) tried for the place's stand point, metres, least first */
  standAside: [0.05, 0.1, 0.15, 0.2, 0.25, 0.3],
  /** 1.2.0: the free arm where it would swing or hang into a surface: held in front of the body (clearance.ts HeldArm),
   * the forearm level before the belly, higher before the chest, or level with the elbow in front of the body: the first two leave
   * the elbow under the shoulder, and beside a counter of 1.1 m that is over its edge. `forearm` is the clearance of the lines of
   * the arm as a share of the forearm: on the rig exports the skin stands at most 0.19 to 0.21 of it away from the line */
  freeArm: {
    poses: [
      { flex: 15, abd: 0, twist: 35, elbow: 95 },
      { flex: 25, abd: 0, twist: 35, elbow: 125 },
      { flex: 40, abd: -10, twist: 20, elbow: 95 },
    ],
    clear: { digits: 0.01, forearm: 0.21 },
    ease: 0.8,
  },
  /** carry: wrist forward of the shoulder × forearm and below it × upper arm (candidates, nearest the first wins) */
  carryForward: [0.85, 0.7, 1.0],
  carryDrop: [0.85, 0.7, 1.0],
  /** pre-grasp back-off along the palm normal and the lift of the approach arc above the straight line, metres */
  backOff: 0.08,
  approachArc: 0.06,
  /** 1.1.0: higher approach arcs tried, least first, when the fingers would enter the table on the `approachArc` one */
  approachArcs: [0.08, 0.1, 0.12],
  /** 1.2.0: a higher arc has its middle at this share of the way (the `approachArc` one at 0.5), so the hand comes up before
   * it goes forward: with the middle half way a hand close to the edge met it on every arc */
  approachEarly: 0.25,
  /** the cup is lifted this far above the table before it is carried, metres */
  liftHeight: 0.12,
  /** the cup hovers this far above its rest pose before it is lowered, metres */
  hover: 0.05,
  /** 1.2.0: a cup that would walk into the surface it is carried to (one higher than the carry), or past it by less than
   * `carryClear` metres, is raised to `hover` above it while walking, within `carryRaise` seconds, up before it is `hover`
   * near */
  carryRaise: 0.8,
  carryClear: 0.01,
  /** the recovery's way points as shares of its time: hand off the object, back above the standing pose, down in it; from a
   * raised cup (1.2.0) the way down is longer and takes the larger share. The elbow opens from 144° to 12° on that way: in
   * the 0.17 s it used to have for it, it turned up to 38.5° in one frame */
  recoverAt: [0.17, 0.53, 0.92],
  recoverRaisedAt: [0.15, 0.5, 0.93],
  /** 1.2.0: the elbow direction as the hand comes back to the body from a raised cup (out, back and up in the chest's frame, as
   * GRASP_POLES): below the hand. In the grip's own direction the elbow went behind the body at the height of the shoulder,
   * which passed its range by 46.5° (e2e-03 over a counter of 1.1 m) */
  recoverElbow: [0.5, 0.5, -1],
  /** 1.2.0: how far the way back rises before it comes in to the body, metres (the control point of the curve above the
   * backed-off wrist; the curve rises by half of it), least first: from a stand aside the cup stands between the hand and the
   * body, and the fingers have to pass over it */
  recoverOver: [0, 0.08, 0.15, 0.2],
  /** 1.2.0: the hand backs off no further from the shoulder than this share of the arm: from a stand aside the full
   * back-off lies beyond it, and the arm snapped straight (the elbow 23° in one frame) */
  backOffReach: 0.95,
  /** 1.2.0: a hand that would come down into a surface on its way to the standing pose, or an arm that would pass its range
   * there, sweeps down beside that way instead: from a place `back` from the edge (where the hand hangs close to it) and
   * `out` to the hand's side (metres, least first) and `above` the higher surface (as tried: the low ones are for a body
   * whose arm cannot reach the others), on a curve that leaves it going down and is at the standing pose's height, but for
   * `bend` of the drop, before it comes in. `at` are the shares of the stage's time as in `recoverAt` */
  recoverAround: { back: [0, 0.02, 0.04, 0.06], out: [0.1, 0.15, 0.2], above: [0.13, 0.16, 0.1, 0.05], bend: 0.3, at: [0.15, 0.52, 0.95] },
  /** 1.2.0: the elbow directions of the raised cup: out to the side, so the forearm stays level and the wrist keeps the
   * cup upright at chest height (with the grip's own direction the forearm rises steeply and the wrist meets its limit), and
   * how much further forward than in the carry it is held, metres. The first pair, least forward first, whose wrist is
   * within `raisedWithin` degrees and millimetres on the walk, at the hover and at the rest wins, else the nearest to it:
   * at shoulder height a cup close to the body bends the wrist sideways past its range */
  raisedElbows: [GRASP_POLES[1], [1, 0, 0], [1, -0.3, 0]],
  raisedForward: [0, 0.05, 0.1, 0.15, 0.2],
  raisedWithin: 1,
  /** the place spot stays this far inside the target surface's edges, metres */
  placeMargin: 0.1,
  /** turns of the round cup about its axis tried when setting it down, radians (the carried yaw first) */
  placeYawOffsets: [0, 0.26, -0.26, 0.52, -0.52],
  /** 1.1.0: knee bends the grasp choice tries when no standing grip is acceptable, as pelvis drops × the standing
   * pelvis height above the floor, least first (interaction.ts kneeBendFor sets how far the pelvis moves back) */
  kneeBends: [0.05, 0.1, 0.15, 0.2],
} as const;

export interface CupScenarioSpec {
  id: string;
  fps?: number;
  /** world floor height, metres (default 0) */
  floor?: number;
  /** where the character starts (the point between its feet) and its heading */
  start: { x: number; y: number; heading: number };
  /** the surface the cup stands on, the footprint point (world x, y) where it stands and its yaw */
  pickFrom: Surface;
  cupAt: [number, number];
  cupYaw?: number;
  /** the surface it is carried to and, optionally, where on it (default: the top point nearest the cup's start) */
  placeOn: Surface;
  placeAt?: [number, number];
  /** the working hand (default R) */
  hand?: Side;
  timing?: Partial<CupTiming>;
  /** run motion QC recovery on the finished track (default true) */
  recover?: boolean;
}

export interface StandPoint {
  x: number;
  y: number;
  heading: number;
  /** which edge of the surface it faces, its distance from the target and the feet's distance from it */
  edge: 'x+' | 'x-' | 'y+' | 'y-';
  depth: number;
  clearance: number;
}

/**
 * Where to stand to work at a point of a surface with one hand: facing the surface across the edge nearest the
 * point, the point between the feet `clearance` from that edge, shifted sideways so the working shoulder is in line
 * with the point (the body to the left of it for the right hand). Ties between edges go to the first of x+, x−, y+, y−.
 */
export function standPointFor(s: Surface, target: readonly [number, number], side: Side, shoulderOffset: number, clearance: number): StandPoint {
  const [lx, ly] = surfaceLocal(s, [target[0], target[1], 0]);
  const hx = s.size[0] / 2,
    hy = s.size[1] / 2;
  const edges = [
    { edge: 'x+' as const, d: hx - lx, n: [1, 0], p: [hx, ly] as [number, number] },
    { edge: 'x-' as const, d: hx + lx, n: [-1, 0], p: [-hx, ly] as [number, number] },
    { edge: 'y+' as const, d: hy - ly, n: [0, 1], p: [lx, hy] as [number, number] },
    { edge: 'y-' as const, d: hy + ly, n: [0, -1], p: [lx, -hy] as [number, number] },
  ];
  let best = edges[0];
  for (const e of edges) if (e.d < best.d - 1e-12) best = e;
  const c = Math.cos(s.yaw),
    si = Math.sin(s.yaw);
  const nW: V3 = [c * best.n[0] - si * best.n[1], si * best.n[0] + c * best.n[1], 0];
  const edgeW = surfacePoint(s, best.p);
  const heading = headingOf([-nW[0], -nW[1], 0]);
  const l = leftOf(heading);
  const k = side === 'R' ? 1 : -1;
  return {
    x: edgeW[0] + nW[0] * clearance + l[0] * shoulderOffset * k,
    y: edgeW[1] + nW[1] * clearance + l[1] * shoulderOffset * k,
    heading,
    edge: best.edge,
    depth: best.d,
    clearance,
  };
}

export interface CupScenarioResult {
  track: MotionTrack;
  /** the track after motion QC recovery (the same object as `track` when recovery is off or changed nothing) */
  recovered: MotionTrack;
  verdict: ReturnType<typeof stageVerdict>;
  qc: MotionQcResult;
  /** QC of the recovered track and the recovery's actions (null when recovery is off) */
  recovery: RecoveryResult | null;
  derived: {
    standPick: StandPoint;
    standPlace: StandPoint;
    placeAt: [number, number];
    carryWristInRoot: Xform | null;
    grasp: GraspChoice['tried'];
    /** why the knee-bend levels were not tried although no standing grip was acceptable (1.1.0; kept out of the
     * track so a record the 1.0.0 rules made stays as it was) */
    kneeBendsSkipped?: string;
  };
  /** frame ranges of every stage (also in the track's stage records), for diagnostics */
  timeline: Array<{ name: string; frames: [number, number] }>;
}

const FINGER_JOINT: Record<Finger, CanonicalJoint> = { thumb: 'thumb.R', index: 'index.R', middle: 'middle.R', ring: 'ring.R', little: 'pinky.R' } as Record<Finger, CanonicalJoint>;
const fingerJoint = (d: Finger, side: Side): CanonicalJoint => FINGER_JOINT[d].replace('.R', `.${side}`) as CanonicalJoint;

const rootFrame = (x: number, y: number, heading: number, floor: number): Xform => ({ q: [Math.cos(heading / 2), 0, 0, Math.sin(heading / 2)], t: [x, y, floor] });

/** Bones of a side's arm: the upper arm and everything below it. */
function armBones(skel: Skeleton, side: Side): number[] {
  const top = jointBone(skel, `upperarm.${side}`);
  const out: number[] = [];
  for (let b = 0; b < skel.parents.length; b++) {
    let p = b;
    while (p >= 0 && p !== top) p = skel.parents[p];
    if (p === top) out.push(b);
  }
  return out;
}

/** The deepest part of an arm in an obstacle: a digit, or the line of the palm, the forearm or the upper arm. */
function deepestOf(skel: Skeleton, world: readonly Xform[], hand: RigHand, obstacles: readonly Obstacle[]): Depth {
  const { digits, lines } = armDepth(skel, world, hand, obstacles);
  return digits.m > lines.m ? digits : lines;
}

const localsOf = (pose: MotionPose, bones: readonly number[]): Map<number, Q> => new Map(bones.map((b) => [b, [...pose.local[b]] as Q]));

/**
 * Wrist path along a raised arc: position on a quadratic curve lifted `arc` above the chord, its middle point over the
 * share `middle` of the way, rotation by slerp done by 70 %.
 */
function arcWrist(a: Xform, b: Xform, arc: number, u: number, middle = 0.5): Xform {
  const s = smootherstep(clamp(u, 0, 1));
  const half = lerp3(a.t, b.t, 0.5);
  const over = lerp3(a.t, b.t, middle);
  const ctrl: V3 = [over[0], over[1], half[2] + 2 * arc];
  const p = add(add(scale(a.t, (1 - s) * (1 - s)), scale(ctrl, 2 * s * (1 - s))), scale(b.t, s * s));
  return { q: qSlerp(a.q, b.q, smootherstep(clamp(u / 0.7, 0, 1))), t: p };
}

const lineWrist = (a: Xform, b: Xform, u: number): Xform => {
  const s = smootherstep(clamp(u, 0, 1));
  return { q: qSlerp(a.q, b.q, s), t: lerp3(a.t, b.t, s) };
};

const ramp = (u: number, a: number, b: number): number => smootherstep(clamp((u - a) / (b - a), 0, 1));

/** The lowest world point of an upright cylinder object's rim at a pose (its base circle, 8 samples). */
function cylinderBase(pose: Xform, radius: number, halfHeight: number): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * 2 * Math.PI;
    out.push(xApply(pose, [Math.cos(a) * radius, -halfHeight, Math.sin(a) * radius]));
  }
  return out;
}

/**
 * Build the reference scenario for a skeleton (validated; `ground` is the rest skeleton's floor, stance.ts). Throws
 * only on a skeleton the motion engine cannot drive at all (a missing arm or hand); every other failure is a failed
 * stage in the result.
 */
export function cupScenario(skel: Skeleton, ground: number, spec: CupScenarioSpec): CupScenarioResult {
  const fps = spec.fps ?? 30;
  const floor = spec.floor ?? 0;
  const side: Side = spec.hand ?? 'R';
  const T: CupTiming = { ...CUP_TIMING, ...spec.timing };
  const R = CUP_SCENARIO_RATIOS;
  const axes = jointAxes(skel);
  const sp: StanceParams = stanceParams(skel, ground);
  const soles: Record<Side, FootSole> = footSoles(skel, ground);
  const offsets = footOffsets(skel, sp.ground);
  const hand: RigHand = rigHand(skel, side, axes);
  const free: Side = side === 'R' ? 'L' : 'R';
  const hands = { [side]: hand, [free]: rigHand(skel, free, axes) } as Record<Side, RigHand>;
  const cup = MOTION_CUP;
  if (cup.shape.kind !== 'cylinder') throw new Error('motion scenario: the cup must be a cylinder');
  const radius = cup.shape.radius,
    halfH = cup.shape.length / 2;
  const n = (s: number): number => Math.max(1, Math.round(s * fps));
  const stages: StageRecord[] = [];
  const timeline: CupScenarioResult['timeline'] = [];
  const frames: MotionPose[] = [];
  const footPhase: Array<Record<Side, PlantPhase | null>> = [];
  const cupPoses: Xform[] = [];
  const notes: string[] = [
    'kinematic: the cup follows the hand bone through a constrained attachment from the hold to the end of the lowering; nothing is simulated',
    'grip forces are a static friction estimate (grasp.ts GRIP_ESTIMATES: μ 0.5, safety 1.5; cup mass 0.3 kg, estimate)',
    `stand points, carry pose and place spot are derived (CUP_SCENARIO_RATIOS); timing CUP_TIMING (seconds) at ${fps} fps`,
  ];
  const stage = (name: string, required: boolean, a: number, b: number, status: StageRecord['status'], reason: string, measures?: StageRecord['measures']) => {
    stages.push({ name, required, status, frames: b >= a ? [a, b] : null, reason, measures });
    if (b >= a) timeline.push({ name, frames: [a, b] });
  };
  const push = (pose: MotionPose, phase: Record<Side, PlantPhase | null>, cupPose: Xform) => {
    frames.push(pose);
    footPhase.push(phase);
    cupPoses.push(cupPose);
  };
  const planted = { L: 'flat', R: 'flat' } as Record<Side, PlantPhase | null>;
  // the track needed a rule that 1.0.0 did not have (CUP_SCENARIO_GENERATOR_1_1)
  let extended = false;

  // ---- derived geometry ----
  const rest0 = neutralStance(skel, sp, spec.start, floor);
  const w0 = worldTransforms(skel, rest0.pose);
  const sh0 = w0[jointBone(skel, `upperarm.${side}`)].t;
  const el0 = w0[jointBone(skel, `forearm.${side}`)].t;
  const upperArm = dist(sh0, el0),
    forearm = dist(el0, w0[hand.wrist].t);
  const shoulderHalf = Math.abs(sh0[0] - w0[jointBone(skel, `upperarm.${side === 'R' ? 'L' : 'R'}`)].t[0]) / 2 || Math.hypot(sh0[0] - spec.start.x, sh0[1] - spec.start.y);
  const reachD = R.reach * (upperArm + forearm + hand.model.palmLength / 2);
  const minClear = sp.footLength + R.toeClearance;
  const cupStart = uprightPose([spec.cupAt[0], spec.cupAt[1], spec.pickFrom.height + halfH], spec.cupYaw ?? 0);
  const clearFor = (s: Surface, xy: readonly [number, number]): number => {
    const d0 = standPointFor(s, xy, side, shoulderHalf * R.shoulderInline, 0).depth;
    return Math.max(minClear, reachD - d0);
  };
  const standPick = standPointFor(spec.pickFrom, spec.cupAt, side, shoulderHalf * R.shoulderInline, clearFor(spec.pickFrom, spec.cupAt));
  const placeAt: [number, number] = spec.placeAt ?? nearestTopPoint(spec.placeOn, cupStart.t, R.placeMargin);
  let standPlace = standPointFor(spec.placeOn, placeAt, side, shoulderHalf * R.shoulderInline, clearFor(spec.placeOn, placeAt));
  // every stage keeps the hand out of both surfaces: the other one may stand right beside the one it works at
  const surfaces = [spec.pickFrom, spec.placeOn].map((s) => (p: V3) => surfaceSdf(s, p, floor));

  // how far aside of its stand point the body stands at the place (1.2.0; set after the first walk), metres
  let standAside = 0;

  // ---- walk to the table ----
  const plan1: FootstepPlan = planFootsteps(sp, rest0.feet, standPick, GAITS.walk);
  const walk1: LocomotionFrame[] = synthesizeLocomotion(skel, sp, plan1, soles, { fps, floor, base: rest0.pose });
  let f0 = frames.length;
  for (const lf of walk1) push(lf.pose, { L: lf.feet.L.phase, R: lf.feet.R.phase }, cupStart);
  const short1 = Math.max(...walk1.map((lf) => Math.max(lf.shortfall.L, lf.shortfall.R)));
  stage('walk-to-table', true, f0, frames.length - 1, 'done', `${plan1.steps.length} steps, ${plan1.duration.toFixed(2)} s`, {
    steps: plan1.steps.length,
    speedMps: +plan1.speed.toFixed(3),
    maxLegShortfallMm: +(short1 * 1000).toFixed(1),
  });
  const stand1 = clonePose(walk1[walk1.length - 1].pose);
  const anchors1 = { L: footTransform(offsets.L, plan1.end.L, floor), R: footTransform(offsets.R, plan1.end.R, floor) };
  const relaxed = localsOf(
    stand1,
    FINGERS.flatMap((d) => hand.digits[d]),
  );

  // 1.2.0: beside another surface the standing hand may hang into it, and no way back leads there, or a leg stand or walk in
  // it: stand aside then, the least that leaves the hand and, on the whole way there, both legs free. A stand point that
  // leaves them free is kept, as is one that no step aside mends. The walk itself is measured: a foot turns on its ball
  // before it lifts, and its heel was in the table beside a place where the sole was not
  const standingMm = (stand: StandPoint): number => {
    const plan = planFootsteps(sp, plan1.end, stand, GAITS.walk);
    const way = synthesizeLocomotion(skel, sp, plan, soles, { fps, floor, base: stand1 }).map((lf) => worldTransforms(skel, lf.pose));
    const { end } = plan;
    const { pose } = neutralStance(skel, sp, { x: (end.L.x + end.R.x) / 2, y: (end.L.y + end.R.y) / 2, heading: stand.heading }, floor);
    return Math.max(handObstaclePenetration(skel, worldTransforms(skel, pose), hand, surfaces), ...way.map((w) => standingDepth(skel, w, soles, surfaces).m)) * 1000;
  };
  if (standingMm(standPlace) > 1) {
    const l = scale(leftOf(standPlace.heading), side === 'R' ? 1 : -1);
    const aside = R.standAside.find((m) => standingMm({ ...standPlace, x: standPlace.x + l[0] * m, y: standPlace.y + l[1] * m }) <= 1);
    if (aside) {
      standAside = aside;
      extended = true;
      standPlace = { ...standPlace, x: standPlace.x + l[0] * aside, y: standPlace.y + l[1] * aside };
    }
  }

  // ---- stop and plant ----
  f0 = frames.length;
  for (let i = 0; i < n(T.settle); i++) push(clonePose(stand1), planted, cupStart);
  {
    const ws = worldTransforms(skel, stand1);
    const drift = Math.max(...(['L', 'R'] as const).map((s) => dist(ws[jointBone(skel, `foot.${s}`)].t, anchors1[s].t)));
    stage('stop-and-plant', true, f0, frames.length - 1, drift <= 0.005 ? 'done' : 'failed', `feet ${(drift * 1000).toFixed(1)} mm from their plan anchors`, {
      footAnchorMm: +(drift * 1000).toFixed(2),
    });
  }

  // ---- grasp choice (static: the hand on the cup with the arm, the table an obstacle) ----
  const pelvisHeight = worldTransforms(skel, stand1)[jointBone(skel, 'pelvis')].t[2] - floor;
  const choice = chooseGrasp(skel, stand1, hand, cup, cupStart, `carry-${side}`, `body-${side}`, {
    heading: standPick.heading,
    anchors: anchors1,
    axesMap: axes,
    obstacles: surfaces,
    lifts: [0, 0.015],
    yawsDeg: AXIALLY_SYMMETRIC.has(cup.id) ? [0, -20, 20] : [0],
    // 1.1.0: the open hand's slide onto the grip and the balance at the grip are part of the choice, and a body that
    // cannot take the cup standing bends its knees
    preGrasp: { backOff: R.backOff },
    balance: { soles, floor },
    kneeBends: R.kneeBends.map((f) => +(f * pelvisHeight).toFixed(4)),
  });
  const best = choice.best;
  const graspOk = !!best && best.acceptable;
  const bend = choice.kneeBend;
  // a strategy the character engine added after its grasp engine 1.0.0 carries its own version (large-diameter)
  const strategyVersion = graspOk ? characterSystem.grasp.GRASP_STRATEGIES[best!.hand.strategy]?.version : undefined;
  if (choice.rules !== '1.0.0' || strategyVersion) extended = true;
  // the knee bend of the place (1.1.0; set at the place)
  let placeBend: KneeBend | null = null;
  // fingers of the open hand brought out of the table (1.1.0; set at the reach)
  let adducted: Record<Finger, { adducted: number; penetration: number }> | null = null;
  let adductedFingers: Finger[] = [];
  // the approach arc raised to keep the fingers out of the table (1.1.0; set at the approach): mm of each arc
  let approachRaised: { lowArcMm: number; lowIntoSurfaceMm: number; arcMm: number } | null = null;
  // how far the carried cup comes up for a surface higher than the carry, and how deep it would have come into it (below 0:
  // how near past it; 1.2.0, set before the second walk), metres
  let carryRaise = 0,
    carryInto = 0;
  // the way back of the emptied hand led over the cup or around a surface (1.2.0; set at the recovery): what the straight way
  // did, and which way it is
  let ledBack: { straight: string; straightIntoSurfaceMm: number; straightIntoCupMm: number; straightPastRangeDeg: number; riseMm: number; backMm: number; outMm: number; aboveMm: number } | null =
    null;
  stage(
    'grasp-choice',
    true,
    frames.length,
    frames.length - 1,
    graspOk ? 'done' : 'failed',
    graspOk
      ? `${best!.hand.strategy}, tilt ${best!.tiltDeg}°, yaw ${best!.yawDeg}°, lift ${(best!.lift * 1000).toFixed(0)} mm${bend ? `, knees bent: pelvis ${(bend.drop * 1000).toFixed(0)} mm lower and ${(bend.back * 1000).toFixed(0)} mm back` : ''} (${choice.tried.length} variants tried)`
      : `no acceptable grasp among ${choice.tried.length} variants${best ? `; best: ${best.placement.orientationErrorDeg.toFixed(1)}° wrist error, ${(best.obstaclePenetration * 1000).toFixed(1)} mm into the table${best.checks && !best.checks.ok ? `; ${best.checks.reasons.join('; ')}` : ''}` : ''}`,
    best
      ? {
          strategy: best.hand.strategy,
          tiltDeg: best.tiltDeg,
          yawDeg: best.yawDeg,
          liftMm: best.lift * 1000,
          orientationErrorDeg: +best.placement.orientationErrorDeg.toFixed(2),
          positionErrorMm: +(best.placement.positionError * 1000).toFixed(2),
          obstacleMm: +(best.obstaclePenetration * 1000).toFixed(2),
          holds: best.physical.holds,
          requiredGripN: +best.physical.requiredGripN.toFixed(2),
          // 1.1.0 measures only where the 1.0.0 rules would not have made this choice (a 1.0.0 record stays as it was)
          ...(extended
            ? {
                rules: choice.rules,
                ...(strategyVersion ? { strategyVersion } : {}),
                ...(bend ? { kneeBendMm: +(bend.drop * 1000).toFixed(1), pelvisBackMm: +(bend.back * 1000).toFixed(1), ankleDeg: +bend.ankleDeg.toFixed(1) } : {}),
                ...(best.checks?.comMarginMm !== undefined ? { comMarginMm: +best.checks.comMarginMm.toFixed(1) } : {}),
                ...(best.checks?.preGrasp ? { preGraspIntoSurfaceMm: +best.checks.preGrasp.obstacleMm.toFixed(2) } : {}),
              }
            : {}),
        }
      : undefined,
  );

  const finish = (carryWristInRoot: Xform | null): CupScenarioResult => {
    keepBodyOut();
    const track = buildTrack();
    const qc = motionQc(skel, track, { restGround: ground, floor, fixedObjects: [spec.pickFrom.id, spec.placeOn.id], axes });
    const recovery = spec.recover === false ? null : recoverTrack(skel, track, qc, { restGround: ground, floor, fixedObjects: [spec.pickFrom.id, spec.placeOn.id], axes });
    return {
      track,
      recovered: recovery?.track ?? track,
      verdict: stageVerdict(stages),
      qc,
      recovery,
      derived: {
        standPick,
        standPlace,
        placeAt,
        carryWristInRoot,
        grasp: choice.tried,
        ...(choice.kneeBendsSkipped ? { kneeBendsSkipped: choice.kneeBendsSkipped } : {}),
      },
      timeline,
    };
  };
  const notRun = (names: string[], why: string) => {
    for (const s of names) stage(s, true, frames.length, frames.length - 1, 'not-run', why);
  };
  const LATER = ['approach', 'pre-grasp', 'contact', 'closure', 'hold', 'lift', 'carry-walk', 'stop-at-surface', 'place-transfer', 'place-lower', 'release', 'recover', 'neutral'];
  let attachStart = -1,
    attachEnd = -1;
  let offset: Xform | null = null;
  let contactsDigits: Finger[] = [];
  let digitSpan: [number, number] = [0, -1];
  // 1.2.0: the free arm is held in where it would enter a surface or the cup, and every stage measures the whole body
  // against both: up to then only the working hand was, and the free one hung 196 mm deep in a high counter beside the table.
  // The working arm is measured against the cup on its way there here, and on its way back by the recovery; the stages
  // between them measure the grip
  let heldIn: HeldIn | null = null;
  /** the largest turn (degrees) of a shoulder, an elbow or a wrist in the 1/30 s that end at a frame of a stage */
  const armTurn = ([a, b]: [number, number]): number => {
    const back = Math.max(1, Math.round(fps / 30));
    let most = 0;
    for (const s of ['L', 'R'] as const)
      for (const j of ['upperarm', 'forearm', 'hand'] as const) {
        const bone = jointBone(skel, `${j}.${s}`);
        for (let f = Math.max(back, a); f <= b; f++) most = Math.max(most, qAngle(qMul(qConj(frames[f - back].local[bone]), frames[f].local[bone])) / DEG);
      }
    return most;
  };
  const holdFree: HeldArm = { ...R.freeArm, clear: { digits: R.freeArm.clear.digits, lines: R.freeArm.clear.forearm * forearm } };
  const keepBodyOut = () => {
    const cupAt = cupPoses.map((p) => cylinderObstacle(p, radius, halfH));
    heldIn = holdArmIn(skel, frames, fps, hands[free], (f) => [...surfaces, cupAt[f]], holdFree, axes);
    if (heldIn) {
      frames.splice(0, frames.length, ...heldIn.frames);
      extended = true;
    }
    const gripFrom = stages.find((s) => s.name === 'contact')?.frames?.[0] ?? frames.length;
    const world = frames.map((p) => worldTransforms(skel, p));
    const depth = world.map((w, f) => {
      const body = bodyDepth(skel, w, hands, soles, surfaces);
      const arms = f < gripFrom ? [hands[free], hand] : [hands[free]];
      const inCup = arms.map((h) => deepestOf(skel, w, h, [cupAt[f]])).reduce((a, b) => (b.m > a.m ? b : a));
      return inCup.m > body.m ? { ...inCup, obstacle: surfaces.length } : body;
    });
    for (const s of stages) {
      if (!s.frames) continue;
      const worst = depth.slice(s.frames[0], s.frames[1] + 1).reduce((a, b) => (b.m > a.m ? b : a));
      const mm = worst.m * 1000;
      s.measures = { ...s.measures, bodyIntoSurfaceMm: +Math.max(0, mm).toFixed(2), armTurnDeg: +armTurn(s.frames).toFixed(1) };
      if (mm <= 1) continue;
      s.measures.deepest = worst.part;
      const into = `the ${worst.part} is ${mm.toFixed(1)} mm inside ${[spec.pickFrom.id, spec.placeOn.id, 'the cup'][worst.obstacle]}`;
      s.reason = s.status === 'done' ? into : `${s.reason}; ${into}`;
      s.status = 'failed';
    }
  };
  const buildTrack = (): MotionTrack => {
    const plants = derivePlants(skel, frames, footPhase, floor);
    const objects: ObjectTrack[] = [
      { id: cup.id, shape: { kind: 'cylinder', radius, length: cup.shape.kind === 'cylinder' ? cup.shape.length : 0, axis: 'y' }, mass: cup.mass, poses: cupPoses },
      surfaceTrack(spec.pickFrom, frames.length, floor),
      surfaceTrack(spec.placeOn, frames.length, floor),
    ];
    const attachments: Attachment[] =
      offset && attachEnd >= attachStart && attachStart >= 0 ? [{ object: cup.id, bone: hand.wrist, joint: `hand.${side}` as CanonicalJoint, frames: [attachStart, attachEnd], offset }] : [];
    const contacts: ContactSpan[] = [];
    if (attachments.length) contacts.push({ id: 'hold', kind: 'constrained-attachment', joint: `hand.${side}` as CanonicalJoint, target: cup.id, frames: [attachStart, attachEnd] });
    if (digitSpan[1] >= digitSpan[0])
      for (const d of contactsDigits)
        contacts.push({ id: `grip-${d}`, kind: 'geometric-contact', joint: fingerJoint(d, side), target: cup.id, frames: digitSpan, tolerance: MOTION_QC_THRESHOLDS.contactToleranceMm / 1000 });
    return {
      schema: MOTION_TRACK_SCHEMA,
      generator: extended ? CUP_SCENARIO_GENERATOR_1_1 : CUP_SCENARIO_GENERATOR,
      skeleton: { fingerprint: skeletonFingerprint(skel), bones: skel.parents.length },
      fps,
      frames,
      stages,
      plants,
      contacts,
      objects,
      attachments,
      notes: extended ? [...notes, ...extensionNotes()] : notes,
    };
  };
  // what the rules after 1.0.0 did, in the track's notes (absent from a track the 1.0.0 rules made)
  const extensionNotes = (): string[] => [
    `grasp choice ${choice.rules === '1.0.0' ? 'as in 1.0.0' : '1.1.0: the open hand must slide onto the grip clear of the table and the centre of mass must stay over the feet'}${bend && graspOk ? `; no standing grip was acceptable, so the knees bend (pelvis ${(bend.drop * 1000).toFixed(0)} mm lower, ${(bend.back * 1000).toFixed(0)} mm back, ankles at ${bend.ankleDeg.toFixed(1)}° within their limit) and straighten during the lift` : ''}`,
    ...(strategyVersion ? [`grasp strategy ${best!.hand.strategy} ${strategyVersion} of the character engine (added after its grasp engine 1.0.0, listed by ${cup.id} ${cup.version})`] : []),
    ...(placeBend
      ? [
          `place 1.1.0: the standing arm cannot reach the rest pose within ${ORIENTATION_TOLERANCE_DEG}° with room to open the hand, so the knees bend (pelvis ${(placeBend.drop * 1000).toFixed(0)} mm lower, ${(placeBend.back * 1000).toFixed(0)} mm back, ankles at ${placeBend.ankleDeg.toFixed(1)}°) while the cup is set down and straighten during the recovery`,
        ]
      : []),
    ...(adducted && adductedFingers.length
      ? [`open hand: ${adductedFingers.map((d) => `${d} ${adducted![d].adducted}°`).join(', ')} toward the middle finger, so the spread fingers stay out of the table`]
      : []),
    ...(approachRaised
      ? [
          `approach 1.2.0: on the ${approachRaised.lowArcMm.toFixed(0)} mm arc the fingers went ${approachRaised.lowIntoSurfaceMm.toFixed(1)} mm into the table, so the hand rises on a ${approachRaised.arcMm.toFixed(0)} mm arc, up before it goes forward`,
        ]
      : []),
    ...(heldIn
      ? [
          `free arm 1.2.0: held in front of the body (elbow ${R.freeArm.poses[heldIn.pose].elbow}°, up to ${(heldIn.most * 100).toFixed(0)} % of the way) in ${heldIn.changed} frames, where it would have come nearer than ${holdFree.clear.digits * 1000} mm (fingers) or ${(holdFree.clear.lines * 1000).toFixed(0)} mm (the line of the arm) to a surface or the cup`,
        ]
      : []),
    ...(standAside > 0 ? [`place 1.2.0: at its stand point the standing hand or a leg would be in a surface, so the body stands ${(standAside * 1000).toFixed(0)} mm aside`] : []),
    ...(carryRaise > 0
      ? [
          `carry 1.2.0: at the height of the carry the cup would come ${carryInto > 0 ? `${(carryInto * 1000).toFixed(1)} mm into` : `within ${(-carryInto * 1000).toFixed(1)} mm of`} ${spec.placeOn.id} (${spec.placeOn.height.toFixed(2)} m high), so the hand comes up ${(carryRaise * 1000).toFixed(0)} mm at the end of the walk, the elbow out to the side${raisedForward > 0 ? `, and ${(raisedForward * 1000).toFixed(0)} mm further forward` : ''}`,
        ]
      : []),
    ...(ledBack
      ? [
          `recover 1.2.0: on the way straight back and down to the standing pose the ${ledBack.straight}, so the hand ${[
            ...(ledBack.riseMm ? [`rises before it comes in to the body (by half of ${ledBack.riseMm.toFixed(0)} mm)`] : []),
            ...(ledBack.outMm
              ? [
                  `sweeps down ${ledBack.outMm.toFixed(0)} mm further out${ledBack.backMm ? ` and ${ledBack.backMm.toFixed(0)} mm further back` : ''}, from ${ledBack.aboveMm.toFixed(0)} mm above the higher surface`,
                ]
              : []),
          ].join(' and ')}`,
        ]
      : []),
  ];
  if (!graspOk || !best) {
    notRun(LATER, 'no acceptable grasp');
    return finish(null);
  }

  // ---- reach: approach, pre-grasp, contact (arm IK blended in from the standing arm, body reach blended in) ----
  const grip = best;
  const bodyPick: BodyReachParams | null = grip.body;
  const poleLocal = grip.poleLocal;
  const graspWrist = grip.wrist;
  const preWrist = backedOff(graspWrist, hand, R.backOff);
  const startWrist = worldTransforms(skel, stand1)[hand.wrist];
  // the finger shapes: open (the solution's thumb, fingers open) and closed on the cup (measured at the grasp pose)
  const atGrasp = clonePose(stand1);
  if (bodyPick) applyBodyReach(skel, atGrasp, bodyPick, 1, anchors1, axes);
  placeHand(skel, atGrasp, hand, graspWrist, { heading: standPick.heading, axesMap: axes, poleLocal, reachFraction: 99 });
  blendHand(atGrasp, openHandLocals(skel, hand), solutionLocals(skel, atGrasp, hand, grip.hand, 'open'), 1);
  const preShape = localsOf(atGrasp, [...relaxed.keys()]);
  // the pre-grasp (and release) shape: the open shape with any digit that would be inside the cup at the grip opened
  // out of it, so the hand can slide on along the palm normal and off it again
  const opened = clearOfObject(skel, atGrasp, hand, grip.object.shape, cupStart, 0.005);
  const openL = localsOf(atGrasp, [...relaxed.keys()]);
  // 1.1.0: fingers of that shape that would enter the table anywhere on the slide onto the grip are brought toward the
  // middle finger (a hand that stays clear is left exactly as it was)
  const slide = preGraspSlide(skel, stand1, hand, bodyPick, anchors1, graspWrist, { heading: standPick.heading, poleLocal, axesMap: axes, backOff: R.backOff });
  for (const p of slide.poses) for (const [b, q] of openL) p.local[b] = [...q] as Q;
  const moved = adductOutOfSupport(skel, slide.poses, hand, surfaces);
  adducted = moved;
  adductedFingers = FINGERS.filter((d) => moved[d].adducted > 0);
  if (adductedFingers.length) {
    extended = true;
    for (const b of openL.keys()) openL.set(b, [...slide.poses[0].local[b]] as Q);
  }
  for (const [b, q] of preShape) atGrasp.local[b] = [...q] as Q;
  const closed = closeOnObject(skel, atGrasp, hand, grip.object.shape, cupStart);
  const closedL = localsOf(atGrasp, [...relaxed.keys()]);
  // the elbow direction of the arm frames: the grip's, out to the side by `w` for a raised cup (1.2.0), and how much
  // further forward than in the carry that cup is held
  let elbowLocal: V3 = poleLocal,
    raisedElbow: V3 = GRASP_POLES[1],
    raisedForward = 0;
  const raiseElbow = (w: number, from: V3 = poleLocal) => {
    elbowLocal = w > 0 ? lerp3(normalize(from), normalize(raisedElbow), w) : from;
  };
  let maxWristErrDeg = 0,
    maxWristErrMm = 0,
    maxObstacleMm = 0;
  const armFrame = (
    base: MotionPose,
    body: BodyReachParams | null,
    wBody: number,
    anchors: Record<Side, Xform>,
    heading: number,
    wrist: Xform | null,
    wArm: number,
    fingers: { a: Map<number, Q>; b: Map<number, Q>; w: number },
    obstacles: ReadonlyArray<(p: V3) => number>,
  ): MotionPose => {
    const p = clonePose(base);
    if (body && wBody > 0) applyBodyReach(skel, p, body, wBody, anchors, axes);
    let out = p;
    if (wrist && wArm > 0) {
      const ik = clonePose(p);
      const r = placeHand(skel, ik, hand, wrist, { heading, axesMap: axes, poleLocal: elbowLocal, reachFraction: 99 });
      if (wArm >= 1) {
        maxWristErrDeg = Math.max(maxWristErrDeg, r.orientationErrorDeg);
        maxWristErrMm = Math.max(maxWristErrMm, r.positionError * 1000);
      }
      out = wArm >= 1 ? ik : crossfade(p, ik, wArm);
    }
    blendHand(out, fingers.a, fingers.b, fingers.w);
    // the digits as capsules of their model radius, head to tail (fingertips included), as the grasp choice measures
    // them (1.1.0; 1.0.0 sampled the bone heads only and missed a fingertip at a table edge)
    maxObstacleMm = Math.max(maxObstacleMm, handObstaclePenetration(skel, worldTransforms(skel, out), hand, obstacles) * 1000);
    return out;
  };
  const resetErr = () => {
    maxWristErrDeg = 0;
    maxWristErrMm = 0;
    maxObstacleMm = 0;
  };
  const errMeasures = () => ({ wristErrorDeg: +maxWristErrDeg.toFixed(2), wristErrorMm: +maxWristErrMm.toFixed(2), handIntoSurfaceMm: +Math.max(0, maxObstacleMm).toFixed(2) });

  // approach: from the standing arm along a raised arc to the pre-grasp; fingers relaxed → open
  f0 = frames.length;
  const nA = n(T.approach);
  const approachOver = (arc: number, middle = 0.5) => {
    resetErr();
    const poses: MotionPose[] = [];
    for (let i = 0; i < nA; i++) {
      const u = (i + 1) / nA;
      poses.push(
        armFrame(
          stand1,
          bodyPick,
          ramp(u, 0, 1),
          anchors1,
          standPick.heading,
          arcWrist(startWrist, preWrist, arc, u, middle),
          ramp(u, 0, 0.5),
          { a: relaxed, b: openL, w: ramp(u, 0.2, 0.9) },
          surfaces,
        ),
      );
    }
    return { arc, poses, obstacleMm: maxObstacleMm, wristDeg: maxWristErrDeg, wristMm: maxWristErrMm };
  };
  let approach = approachOver(R.approachArc);
  // 1.1.0: fingers that would enter the table on the way (a fingertip over its front edge) take a higher arc, the
  // least that keeps them out; a hand that stays out keeps the 1.0.0 arc exactly
  const lowArc = approach;
  for (const arc of R.approachArcs) {
    if (approach.obstacleMm <= 1) break;
    const higher = approachOver(arc, R.approachEarly);
    if (higher.obstacleMm < approach.obstacleMm) approach = higher;
  }
  [maxObstacleMm, maxWristErrDeg, maxWristErrMm] = [approach.obstacleMm, approach.wristDeg, approach.wristMm];
  if (approach !== lowArc) {
    approachRaised = { lowArcMm: lowArc.arc * 1000, lowIntoSurfaceMm: lowArc.obstacleMm, arcMm: approach.arc * 1000 };
    extended = true;
  }
  for (const p of approach.poses) push(p, planted, cupStart);
  const approachOk = maxObstacleMm <= 1;
  stage(
    'approach',
    true,
    f0,
    frames.length - 1,
    approachOk ? 'done' : 'failed',
    approachOk
      ? `hand along a raised arc to the pre-grasp, fingers opening${approachRaised ? ` (arc raised to ${approachRaised.arcMm.toFixed(0)} mm: on the ${approachRaised.lowArcMm.toFixed(0)} mm arc the fingers went ${approachRaised.lowIntoSurfaceMm.toFixed(1)} mm into the table)` : ''}`
      : `the hand enters the table by ${maxObstacleMm.toFixed(1)} mm on the way`,
    { ...errMeasures(), ...(approachRaised ? { approachArcMm: +approachRaised.arcMm.toFixed(0), lowArcIntoSurfaceMm: +approachRaised.lowIntoSurfaceMm.toFixed(2) } : {}) },
  );
  // pre-grasp: hold the open hand backed off along the palm normal
  resetErr();
  f0 = frames.length;
  for (let i = 0; i < n(T.preGrasp); i++) push(armFrame(stand1, bodyPick, 1, anchors1, standPick.heading, preWrist, 1, { a: openL, b: openL, w: 1 }, surfaces), planted, cupStart);
  stage(
    'pre-grasp',
    true,
    f0,
    frames.length - 1,
    maxWristErrDeg <= 5 && maxWristErrMm <= 2 ? 'done' : 'failed',
    `open hand ${(R.backOff * 1000).toFixed(0)} mm back along the palm normal`,
    errMeasures(),
  );
  // contact: along the palm normal onto the grasp placement
  resetErr();
  f0 = frames.length;
  const nC = n(T.contact);
  let pen = 0;
  for (let i = 0; i < nC; i++) {
    const p = armFrame(stand1, bodyPick, 1, anchors1, standPick.heading, lineWrist(preWrist, graspWrist, (i + 1) / nC), 1, { a: openL, b: openL, w: 1 }, surfaces);
    pen = Math.max(pen, ...Object.values(measureHand(skel, worldTransforms(skel, p), hand, grip.object.shape, cupStart)).map((c) => c.penetration));
    push(p, planted, cupStart);
  }
  {
    const ok = maxWristErrDeg <= 5 && maxWristErrMm <= 2 && pen <= 0.003 && maxObstacleMm <= 1;
    stage(
      'contact',
      true,
      f0,
      frames.length - 1,
      ok ? 'done' : 'failed',
      ok
        ? 'open hand slid along the palm normal onto the grasp placement'
        : `wrist ${maxWristErrDeg.toFixed(1)}° / ${maxWristErrMm.toFixed(1)} mm off, up to ${(pen * 1000).toFixed(1)} mm into the cup`,
      {
        ...errMeasures(),
        cupPenetrationMm: +(pen * 1000).toFixed(2),
        digitsOpenedDeg: FINGERS.map((d) => `${d}:${opened[d].opened}`).join(','),
        ...(adductedFingers.length ? { digitsAdductedDeg: adductedFingers.map((d) => `${d}:${moved[d].adducted}`).join(',') } : {}),
      },
    );
  }
  // closure: open → closed on the cup (the closing measured at the grasp pose)
  resetErr();
  f0 = frames.length;
  const nCl = n(T.closure);
  for (let i = 0; i < nCl; i++) push(armFrame(stand1, bodyPick, 1, anchors1, standPick.heading, graspWrist, 1, { a: openL, b: closedL, w: smootherstep((i + 1) / nCl) }, surfaces), planted, cupStart);
  const gripFrame = frames.length - 1;
  const wGrip = worldTransforms(skel, frames[gripFrame]);
  const contactsNow = measureHand(skel, wGrip, hand, grip.object.shape, cupStart);
  const phys = physicalEstimate(contactsNow, cup.mass, [0, 0, 1]);
  contactsDigits = FINGERS.filter(
    (d) =>
      contactGapMm(skel, wGrip, fingerJoint(d, side), { shape: { kind: 'cylinder', radius, length: 2 * halfH, axis: 'y' }, pose: cupStart }, floor, MOTION_QC_THRESHOLDS.contactSkinMm) <=
      MOTION_QC_THRESHOLDS.contactToleranceMm,
  );
  {
    const pen = Math.max(...Object.values(contactsNow).map((c) => c.penetration));
    const ok = phys.holds && pen <= 0.003 && maxObstacleMm <= 1;
    stage(
      'closure',
      true,
      f0,
      frames.length - 1,
      ok ? 'done' : 'failed',
      ok
        ? `${closed.touching.length} digits touching (${closed.touching.join(', ')}); ${phys.reason}`
        : `${phys.holds ? '' : phys.reason}${pen > 0.003 ? ` ${(pen * 1000).toFixed(1)} mm into the cup` : ''}${maxObstacleMm > 1 ? ` fingers ${maxObstacleMm.toFixed(1)} mm into the table` : ''}`.trim(),
      {
        ...errMeasures(),
        touching: closed.touching.join(','),
        tipContactsWithinTolerance: contactsDigits.join(','),
        cupPenetrationMm: +(pen * 1000).toFixed(2),
        requiredGripN: +phys.requiredGripN.toFixed(2),
        holds: phys.holds,
      },
    );
    if (!ok) {
      notRun(LATER.slice(4), 'closure failed');
      return finish(null);
    }
  }
  // hold: the cup is attached to the hand bone at the grip
  offset = attachmentOffset(wGrip[hand.wrist], cupStart);
  attachStart = frames.length;
  f0 = frames.length;
  for (let i = 0; i < n(T.hold); i++) push(clonePose(frames[gripFrame]), planted, cupStart);
  stage('hold', true, f0, frames.length - 1, 'done', 'constrained attachment of the cup to the hand bone at the grip', { offsetMm: +(Math.hypot(...offset.t) * 1000).toFixed(1) });
  digitSpan = [gripFrame, -1];

  // ---- lift and carry pose ----
  const wStand = worldTransforms(skel, stand1);
  const shStand = wStand[jointBone(skel, `upperarm.${side}`)].t;
  const fwd = [Math.sin(standPick.heading), -Math.cos(standPick.heading), 0];
  // carry candidates: the wrist keeps the grip orientation (the cup stays upright); the first realised one wins
  let carryWrist: Xform | null = null;
  let carryErr = Infinity;
  for (const kf of R.carryForward)
    for (const kd of R.carryDrop) {
      const target: Xform = { q: graspWrist.q, t: add(shStand, add(scale(fwd, kf * forearm), [0, 0, -kd * upperArm])) };
      const trial = clonePose(stand1);
      const r = placeHand(skel, trial, hand, target, { heading: standPick.heading, axesMap: axes, poleLocal, reachFraction: 99 });
      const e = r.orientationErrorDeg + r.positionError * 1000;
      if (e < carryErr - 1e-9 && (carryErr > 2 || e <= 2)) {
        carryErr = e;
        carryWrist = target;
      }
      if (carryErr <= 2) break;
    }
  const carryInRoot = xMul(xInverse(rootFrame(standPick.x, standPick.y, standPick.heading, floor)), carryWrist!);
  resetErr();
  f0 = frames.length;
  const nL = n(T.lift);
  const liftTop: Xform = { q: graspWrist.q, t: add(graspWrist.t, [0, 0, R.liftHeight]) };
  let minLiftClear = Infinity;
  for (let i = 0; i < nL; i++) {
    const u = (i + 1) / nL;
    const target = u < 0.4 ? lineWrist(graspWrist, liftTop, u / 0.4) : arcWrist(liftTop, carryWrist!, 0, (u - 0.4) / 0.6);
    const p = armFrame(stand1, bodyPick, 1 - ramp(u, 0.2, 1), anchors1, standPick.heading, target, 1, { a: closedL, b: closedL, w: 1 }, surfaces);
    const cp = xMul(worldTransforms(skel, p)[hand.wrist], offset);
    for (const q of cylinderBase(cp, radius, halfH)) if (u > 0.3) minLiftClear = Math.min(minLiftClear, surfaceSdf(spec.pickFrom, q, floor));
    push(p, planted, cp);
  }
  {
    const ok = maxWristErrDeg <= 5 && maxWristErrMm <= 2 && maxObstacleMm <= 1;
    stage(
      'lift',
      true,
      f0,
      frames.length - 1,
      ok ? 'done' : 'failed',
      ok
        ? `cup lifted ${(R.liftHeight * 1000).toFixed(0)} mm and brought to the carry pose`
        : `wrist ${maxWristErrDeg.toFixed(1)}° / ${maxWristErrMm.toFixed(1)} mm off (the cup tilts with it), hand ${maxObstacleMm.toFixed(1)} mm into a surface`,
      { ...errMeasures(), cupClearanceMm: +(minLiftClear * 1000).toFixed(1), carryErrorScore: +carryErr.toFixed(2) },
    );
  }
  const carryStand = clonePose(frames[frames.length - 1]);

  // ---- walk to the other surface carrying the cup ----
  const plan2 = planFootsteps(sp, plan1.end, standPlace, GAITS.walk);
  const walk2 = synthesizeLocomotion(skel, sp, plan2, soles, { fps, floor, base: carryStand, holdArms: [side] });
  resetErr();
  f0 = frames.length;
  let maxTilt = 0,
    minCarryClear = Infinity;
  const upOf = (x: Xform) => qRotate(x.q, [0, 1, 0]);
  // the carried hand rides with the chest (the shoulder bobs, sways and comes down with the pelvis, and a target fixed
  // to the ground point would make the arm chase it to its wrist limits) but keeps the cup upright, turning only with
  // the walking heading
  const chestBone = jointBone(skel, 'spine');
  const carryInChest = xApply(xInverse(worldTransforms(skel, carryStand)[chestBone]), carryWrist!.t);
  const carryYawQ = qMul(qConj(rootFrame(0, 0, standPick.heading, 0).q), carryWrist!.q);
  const carryAt = (lf: LocomotionFrame): Xform => ({ q: qMul(rootFrame(0, 0, lf.root.heading, 0).q, carryYawQ), t: xApply(worldTransforms(skel, lf.pose)[chestBone], carryInChest) });
  // 1.2.0: a surface as high as the carry or higher stands in the cup's way, so the cup comes up before it gets there
  const clearOfPlace = (cp: Xform): number => Math.min(...cylinderBase(cp, radius, halfH).map((q) => surfaceSdf(spec.placeOn, q, floor)));
  const carried = walk2.map((lf) => xMul(carryAt(lf), offset));
  const leastClear = Math.min(...carried.map(clearOfPlace));
  if (leastClear < R.carryClear) {
    carryInto = -leastClear;
    carryRaise = spec.placeOn.height + R.hover - (carried[carried.length - 1].t[2] - halfH);
    extended = true;
  }
  /** when the cup held `forward` metres further forward starts to come up: it is up before it comes within a hover of the place */
  const raiseFrom = (forward: number): number => {
    const near = walk2.find((lf, i) => clearOfPlace({ q: carried[i].q, t: add(carried[i].t, scale(facing(lf.root.heading), forward)) }) < R.hover);
    return Math.max(0, (near ?? walk2[walk2.length - 1]).t - R.carryRaise);
  };
  /** the wrist in a frame of the walk with a cup that starts to come up at `from`; the elbow turns out with it */
  const raisedAt = (lf: LocomotionFrame, from: number, forward: number): Xform => {
    const at = carryAt(lf),
      up = ramp(lf.t, from, from + R.carryRaise);
    raiseElbow(up);
    return { q: at.q, t: add(at.t, add([0, 0, carryRaise * up], scale(facing(lf.root.heading), forward * up))) };
  };
  if (carryRaise > 0) {
    // the elbow and the way forward of the raised cup: tried on ten frames a second of the walk and on the body as it will
    // stand at the place
    const { pose, feet } = neutralStance(skel, sp, standPlace, floor);
    const anchors = { L: footTransform(offsets.L, feet.L, floor), R: footTransform(offsets.R, feet.R, floor) };
    const rest = xMul(restingOn(spec.placeOn, placeAt, halfH, headingOf(qRotate(carried[carried.length - 1].q, [0, 0, 1]))), xInverse(offset));
    const off = (r: ReturnType<typeof placeHand>): number => Math.max(r.orientationErrorDeg, r.positionError * 1000);
    const pairs = R.raisedForward.flatMap((forward) => (R.raisedElbows as readonly V3[]).map((pole) => ({ forward, pole })));
    let best = { ...pairs[0], off: Infinity };
    for (const { forward, pole } of pairs) {
      raisedElbow = pole;
      const from = raiseFrom(forward);
      const tried = walk2.filter((lf, i) => lf.t >= from && (walk2.length - 1 - i) % Math.max(1, Math.round(fps / 10)) === 0);
      const worst = Math.max(
        ...tried.map((lf) => {
          const at = raisedAt(lf, from, forward);
          return off(placeHand(skel, clonePose(lf.pose), hand, at, { heading: lf.root.heading, axesMap: axes, poleLocal: elbowLocal, reachFraction: 99 }));
        }),
        ...[R.hover, 0].map((up) => off(placeHand(skel, clonePose(pose), hand, { q: rest.q, t: add(rest.t, [0, 0, up]) }, { heading: standPlace.heading, anchors, axesMap: axes, poleLocal: pole }))),
      );
      if (worst < best.off - 1e-9) best = { forward, pole, off: worst };
      if (worst <= R.raisedWithin) break;
    }
    [raisedElbow, raisedForward] = [best.pole, best.forward];
    raiseElbow(0);
  }
  const from2 = carryRaise > 0 ? raiseFrom(raisedForward) : 0;
  for (const lf of walk2.slice(1)) {
    const target = carryRaise > 0 ? raisedAt(lf, from2, raisedForward) : carryAt(lf);
    const p = clonePose(lf.pose);
    const r = placeHand(skel, p, hand, target, { heading: lf.root.heading, axesMap: axes, poleLocal: elbowLocal, reachFraction: 99 });
    maxWristErrDeg = Math.max(maxWristErrDeg, r.orientationErrorDeg);
    maxWristErrMm = Math.max(maxWristErrMm, r.positionError * 1000);
    blendHand(p, closedL, closedL, 1);
    const w = worldTransforms(skel, p);
    maxObstacleMm = Math.max(maxObstacleMm, handObstaclePenetration(skel, w, hand, surfaces) * 1000);
    const cp = xMul(w[hand.wrist], offset);
    maxTilt = Math.max(maxTilt, Math.acos(clamp(upOf(cp)[2], -1, 1)) / DEG);
    minCarryClear = Math.min(minCarryClear, clearOfPlace(cp));
    push(p, { L: lf.feet.L.phase, R: lf.feet.R.phase }, cp);
  }
  {
    // 1.2.0: neither the cup nor the hand may walk into a surface (the transfer alone noticed it, one stage late)
    const ok = maxWristErrDeg <= 5 && maxWristErrMm <= 2 && maxTilt <= 10 && minCarryClear > 0 && maxObstacleMm <= 1;
    const into = [...(minCarryClear <= 0 ? [`the cup ${(-minCarryClear * 1000).toFixed(1)} mm`] : []), ...(maxObstacleMm > 1 ? [`the hand ${maxObstacleMm.toFixed(1)} mm`] : [])].join(' and ');
    const reason = `${plan2.steps.length} steps carrying the cup; max tilt ${maxTilt.toFixed(1)}°${into ? `; ${into} into a surface` : ''}`;
    stage('carry-walk', true, f0, frames.length - 1, ok ? 'done' : 'failed', reason, {
      ...errMeasures(),
      steps: plan2.steps.length,
      cupTiltMaxDeg: +maxTilt.toFixed(2),
      cupClearanceMm: +(minCarryClear * 1000).toFixed(1),
      ...(carryRaise > 0 ? { carryRaiseMm: +(carryRaise * 1000).toFixed(1), carryForwardMm: raisedForward * 1000 } : {}),
    });
  }
  const stand2 = clonePose(frames[frames.length - 1]);
  const anchors2 = { L: footTransform(offsets.L, plan2.end.L, floor), R: footTransform(offsets.R, plan2.end.R, floor) };
  f0 = frames.length;
  for (let i = 0; i < n(T.settlePlace); i++) push(clonePose(stand2), planted, cupPoses[cupPoses.length - 1]);
  stage('stop-at-surface', true, f0, frames.length - 1, 'done', 'feet planted at the place stand point');

  // ---- place: transfer to a hover above the rest pose, lower until it rests ----
  const cupCarried = cupPoses[cupPoses.length - 1];
  // the cup is round: it may be set down turned about its axis, so its rest yaw is the one (of the carried yaw and a
  // few turns either side) whose rest and hover wrists the arm reaches best. 1.2.0: the wrist half way there counts as well:
  // of two turns that suit both ends alike, one bent the wrist by 5.7° on the way (e2e-01, `moved`), past its 5°
  const carriedYaw = headingOf(qRotate(cupCarried.q, [0, 0, 1]));
  const fromWrist = worldTransforms(skel, stand2)[hand.wrist];
  const wayThere = (hover: Xform, body: BodyReachParams | null, u: number): MotionPose =>
    armFrame(stand2, body, ramp(u, 0, 1), anchors2, standPlace.heading, arcWrist(fromWrist, hover, 0.02, u), 1, { a: closedL, b: closedL, w: 1 }, surfaces);
  type RestChoice = {
    score: number;
    cupRest: Xform;
    restWrist: Xform;
    hoverWrist: Xform;
    body: BodyReachParams | null;
    yawOffset: number;
    oriDeg: number;
    posM: number;
    openMm: number;
    comMargin: number;
  };
  const restChoice = (bend: KneeBend | null): RestChoice => {
    const start = bend ? kneeBentPose(skel, stand2, bend, anchors2, axes) : stand2;
    let best: RestChoice | null = null;
    for (const yawOffset of R.placeYawOffsets) {
      const cr = restingOn(spec.placeOn, placeAt, halfH, carriedYaw + yawOffset);
      const rw = xMul(cr, xInverse(offset));
      const hw: Xform = { q: rw.q, t: add(rw.t, [0, 0, R.hover]) };
      let score = 0,
        oriDeg = 0,
        posM = 0,
        openMm = 0,
        comMargin = Infinity;
      let body: BodyReachParams | null = null;
      for (const w of [rw, hw]) {
        const trial = clonePose(start);
        const r = placeHand(skel, trial, hand, w, { heading: standPlace.heading, anchors: anchors2, axesMap: axes, poleLocal: elbowLocal });
        if (w === rw && r.body) body = { side, hinge: r.body.hinge, spine: r.body.spine };
        if (w === rw && bend) {
          body = { side, hinge: r.body?.hinge ?? 0, spine: r.body ? r.body.spine : { flex: 0, twist: 0, abd: 0 }, kneeBend: bend };
          comMargin = supportState(skel, worldTransforms(skel, trial), soles, floor).margin;
        }
        score = Math.max(score, r.orientationErrorDeg + r.positionError * 1000);
        oriDeg = Math.max(oriDeg, r.orientationErrorDeg);
        posM = Math.max(posM, r.positionError);
        if (w === rw) {
          blendHand(trial, openL, openL, 1);
          openMm = handObstaclePenetration(skel, worldTransforms(skel, trial), hand, surfaces) * 1000;
        }
      }
      resetErr();
      wayThere(hw, body, 0.5);
      score = Math.max(score, maxWristErrDeg + maxWristErrMm);
      // the carried yaw wins unless a turn is better by more than a degree
      if (!best || score < best.score - (best.yawOffset === 0 ? 1 : 1e-9)) best = { score, cupRest: cr, restWrist: rw, hoverWrist: hw, body, yawOffset, oriDeg, posM, openMm, comMargin };
    }
    return best!;
  };
  let bestRest: RestChoice | null = restChoice(null);
  // 1.1.0: a rest pose the arm cannot reach standing (wrist beyond its tolerance) is reached with bent knees, at the
  // same levels as the grasp choice, the least that reaches it with the centre of mass over the feet; 1.2.0: and where
  // the hand can open, for a wrist a little off its place may lead an opening finger into the surface
  const reached = (c: RestChoice): boolean => c.oriDeg <= ORIENTATION_TOLERANCE_DEG && c.posM <= 0.002 && c.openMm <= 1;
  if (!reached(bestRest)) {
    const pelvis2 = worldTransforms(skel, stand2)[jointBone(skel, 'pelvis')].t[2] - floor;
    for (const f of R.kneeBends) {
      const bend = kneeBendFor(skel, stand2, anchors2, standPlace.heading, +(f * pelvis2).toFixed(4), axes);
      const c = restChoice(bend);
      if (reached(c) && c.comMargin >= 0) {
        bestRest = c;
        placeBend = bend;
        extended = true;
        break;
      }
    }
  }
  const { hoverWrist } = bestRest!;
  let { restWrist } = bestRest!;
  const bodyPlace: BodyReachParams | null = bestRest!.body;
  // 1.2.0: a wrist a little off its place tilts the cup, and the rim went up to 1.3 mm into the top: it is set down on its
  // rim, the wrist higher by as much
  for (let i = 0; i < 3; i++) {
    const p = armFrame(stand2, bodyPlace, 1, anchors2, standPlace.heading, restWrist, 1, { a: closedL, b: closedL, w: 1 }, surfaces);
    const { gap } = supportCheck(spec.placeOn, xMul(worldTransforms(skel, p)[hand.wrist], offset), radius, halfH);
    if (gap > -1e-5) break;
    restWrist = { q: restWrist.q, t: add(restWrist.t, [0, 0, -gap]) };
  }
  resetErr();
  f0 = frames.length;
  const nT = n(T.transfer);
  let minPlaceClear = Infinity;
  for (let i = 0; i < nT; i++) {
    const p = wayThere(hoverWrist, bodyPlace, (i + 1) / nT);
    const cp = xMul(worldTransforms(skel, p)[hand.wrist], offset);
    for (const q of cylinderBase(cp, radius, halfH)) minPlaceClear = Math.min(minPlaceClear, surfaceSdf(spec.placeOn, q, floor));
    push(p, planted, cp);
  }
  stage(
    'place-transfer',
    true,
    f0,
    frames.length - 1,
    maxWristErrDeg <= 5 && maxWristErrMm <= 2 && minPlaceClear > 0 && maxObstacleMm <= 1 ? 'done' : 'failed',
    `cup brought ${(R.hover * 1000).toFixed(0)} mm above its rest pose; base clearance ≥ ${(minPlaceClear * 1000).toFixed(1)} mm`,
    {
      ...errMeasures(),
      cupClearanceMm: +(minPlaceClear * 1000).toFixed(1),
      cupTurnDeg: +(bestRest!.yawOffset / DEG).toFixed(1),
      ...(placeBend ? { kneeBendMm: +(placeBend.drop * 1000).toFixed(1), pelvisBackMm: +(placeBend.back * 1000).toFixed(1), comMarginMm: +(bestRest!.comMargin * 1000).toFixed(1) } : {}),
    },
  );
  resetErr();
  f0 = frames.length;
  const nLo = n(T.lower);
  for (let i = 0; i < nLo; i++) {
    const u = (i + 1) / nLo;
    const p = armFrame(stand2, bodyPlace, 1, anchors2, standPlace.heading, lineWrist(hoverWrist, restWrist, u), 1, { a: closedL, b: closedL, w: 1 }, surfaces);
    push(p, planted, xMul(worldTransforms(skel, p)[hand.wrist], offset));
  }
  attachEnd = frames.length - 1;
  digitSpan = [digitSpan[0], attachEnd];
  const placed = cupPoses[cupPoses.length - 1];
  const support = supportCheck(spec.placeOn, placed, radius, halfH, MOTION_QC_THRESHOLDS.supportToleranceMm / 1000);
  stage('place-lower', true, f0, frames.length - 1, support.supported && support.gap >= -0.001 && maxObstacleMm <= 1 ? 'done' : 'failed', support.reason, {
    ...errMeasures(),
    gapMm: +(support.gap * 1000).toFixed(2),
    tiltDeg: +support.tiltDeg.toFixed(2),
    edgeMarginMm: +(support.edgeMargin * 1000).toFixed(1),
  });

  // ---- release: fingers open; the cup stays where it was set down ----
  const lastPlace = frames[frames.length - 1];
  const restActual = worldTransforms(skel, lastPlace)[hand.wrist];
  resetErr();
  f0 = frames.length;
  const nR = n(T.release);
  let penR = 0;
  for (let i = 0; i < nR; i++) {
    const p = armFrame(stand2, bodyPlace, 1, anchors2, standPlace.heading, restActual, 1, { a: closedL, b: openL, w: smootherstep((i + 1) / nR) }, surfaces);
    penR = Math.max(penR, ...Object.values(measureHand(skel, worldTransforms(skel, p), hand, grip.object.shape, placed)).map((c) => c.penetration));
    push(p, planted, placed);
  }
  {
    const pen = penR;
    stage('release', true, f0, frames.length - 1, pen <= 0.003 && maxObstacleMm <= 1 ? 'done' : 'failed', 'fingers open; the cup is detached and rests on the surface', {
      ...errMeasures(),
      cupPenetrationMm: +(pen * 1000).toFixed(2),
    });
  }

  // ---- recover and return to neutral ----
  const neutral2 = clonePose(stand2);
  for (const b of armBones(skel, side)) neutral2.local[b] = [...stand1.local[b]] as Q;
  const released = worldTransforms(skel, frames[frames.length - 1]);
  const releasedWrist = released[hand.wrist];
  const backWrist = backedOff(releasedWrist, hand, R.backOff);
  const backUp = add(backWrist.t, [0, 0, R.hover]);
  const shoulderNow = released[jointBone(skel, `upperarm.${side}`)].t;
  const inReach = (R.backOffReach * (upperArm + forearm)) / dist(shoulderNow, backUp);
  const upWrist: Xform = { q: backWrist.q, t: inReach < 1 ? lerp3(shoulderNow, backUp, inReach) : backUp };
  // back off and up, straight back to above the standing arm's wrist at the height of the carry, then straight down to it;
  // the arm blends into the standing pose only once the wrist is there, so the blend never swings the hand forward into the
  // surface. The cup stands in front of the shoulder: by way of the carry position, which is there too, the fingers of the
  // hand that had just backed off to the side of it swept through it again, 4 to 42 mm deep
  const neutralWrist = worldTransforms(skel, neutral2)[hand.wrist];
  const over = Math.max(neutralWrist.t[2], xMul(rootFrame(standPlace.x, standPlace.y, standPlace.heading, floor), carryInRoot).t[2] + carryRaise);
  const halfTurned = qSlerp(upWrist.q, neutralWrist.q, 0.5);
  const outward = scale(leftOf(standPlace.heading), side === 'R' ? -1 : 1);
  const top = Math.max(spec.pickFrom.height, spec.placeOn.height);
  // an opened hand may still be in the cup it lets go of (3 mm at most, `release`): it goes no deeper on the way back
  const standing = [cylinderObstacle(placed, radius, halfH)];
  const intoCupMm = (w: readonly Xform[]): number => deepestOf(skel, w, hand, standing).m * 1000;
  const cupLimitMm = Math.max(1, intoCupMm(released));
  const nRe = n(T.recover);
  const curve = (a: V3, b: V3, c: V3, v: number): V3 => lerp3(lerp3(a, b, v), lerp3(b, c, v), v);
  /** straight down to the standing pose, or down beside that way: `back` and `out` to the hand's side from `high` over the
   * surfaces; `rise`: over the cup on the way there */
  const wayBack = (beside: { back: number; out: number; high: number } | null, rise: number) => {
    resetErr();
    const [off, overAt, downAt] = beside ? R.recoverAround.at : carryRaise > 0 ? R.recoverRaisedAt : R.recoverAt;
    const from: V3 = beside
      ? add([neutralWrist.t[0], neutralWrist.t[1], top + beside.high], add(scale(outward, beside.out), scale(facing(standPlace.heading), -beside.back)))
      : [neutralWrist.t[0], neutralWrist.t[1], over];
    const overWrist: Xform = { q: halfTurned, t: from };
    // quadratic Bézier curves: the hand goes up first where it has to pass over the cup; beside the straight way down, the
    // middle point lies below `from`, so it goes down first and comes in last
    const above: V3 = [upWrist.t[0], upWrist.t[1], Math.max(upWrist.t[2], from[2]) + rise];
    const low: V3 = [from[0], from[1], neutralWrist.t[2] + R.recoverAround.bend * (from[2] - neutralWrist.t[2])];
    const sweep = (u: number): Xform => {
      const v = smootherstep(clamp(u, 0, 1));
      return { q: qSlerp(halfTurned, neutralWrist.q, Math.min(1, 1.5 * v)), t: curve(from, low, neutralWrist.t, v) };
    };
    const inward = (u: number): Xform => {
      const v = smootherstep(clamp(u, 0, 1));
      return { q: qSlerp(upWrist.q, halfTurned, v), t: curve(upWrist.t, above, from, v) };
    };
    let pastRangeDeg = 0,
      cupMm = 0;
    const poses: MotionPose[] = [];
    for (let i = 0; i < nRe; i++) {
      const u = (i + 1) / nRe;
      if (carryRaise > 0) raiseElbow(1 - ramp(u, off, overAt), [...R.recoverElbow]);
      const w = (u - overAt) / (downAt - overAt);
      const wrist =
        u < off
          ? arcWrist(releasedWrist, upWrist, 0.01, u / off)
          : u < overAt
            ? rise
              ? inward((u - off) / (overAt - off))
              : lineWrist(upWrist, overWrist, (u - off) / (overAt - off))
            : beside
              ? sweep(w)
              : lineWrist(overWrist, neutralWrist, w);
      const p = armFrame(neutral2, bodyPlace, 1 - ramp(u, 0.2, 0.6), anchors2, standPlace.heading, wrist, 1 - ramp(u, 0.8, 1), { a: openL, b: relaxed, w: ramp(u, 0.25, 0.9) }, surfaces);
      for (const v of limitViolations(skel, p, axes)) if (/^(shoulder|upperarm|forearm|hand)\./.test(v.joint)) pastRangeDeg = Math.max(pastRangeDeg, v.excess);
      cupMm = Math.max(cupMm, intoCupMm(worldTransforms(skel, p)));
      poses.push(p);
    }
    const why =
      maxObstacleMm > 1
        ? `hand enters a surface by ${maxObstacleMm.toFixed(1)} mm`
        : cupMm > cupLimitMm
          ? `hand goes ${cupMm.toFixed(1)} mm into the cup`
          : pastRangeDeg > 0
            ? `arm passes its range by ${pastRangeDeg.toFixed(1)}°`
            : null;
    return { beside, rise, poses, obstacleMm: maxObstacleMm, wristDeg: maxWristErrDeg, wristMm: maxWristErrMm, pastRangeDeg, cupMm, why };
  };
  // 1.2.0: a hand that would pass through the cup rises over it, and one that would come down into a surface, or an arm that
  // would pass its range on the way (over a high counter), is led around: the least way round that keeps all three, and the
  // least rise on it. Any other keeps the straight way exactly. Where the standing hand itself is in a surface, no way leads there
  const neutralMm = handObstaclePenetration(skel, worldTransforms(skel, neutral2), hand, surfaces) * 1000;
  const straightDown = wayBack(null, 0);
  let way = straightDown;
  const beside = R.recoverAround.back.flatMap((back) => R.recoverAround.out.flatMap((out) => R.recoverAround.above.map((high) => ({ back, out, high }))));
  if (way.why && neutralMm <= 1)
    search: for (const b of [null, ...beside])
      for (const rise of R.recoverOver) {
        const next = b || rise ? wayBack(b, rise) : straightDown;
        if (!next.why) {
          way = next;
          break search;
        }
        if (next.cupMm <= cupLimitMm) break; // a rise helps against the cup only
      }
  [maxObstacleMm, maxWristErrDeg, maxWristErrMm] = [way.obstacleMm, way.wristDeg, way.wristMm];
  if (way !== straightDown) {
    ledBack = {
      straight: straightDown.why!,
      straightIntoSurfaceMm: +straightDown.obstacleMm.toFixed(2),
      straightIntoCupMm: +straightDown.cupMm.toFixed(2),
      straightPastRangeDeg: straightDown.pastRangeDeg,
      riseMm: way.rise * 1000,
      backMm: (way.beside?.back ?? 0) * 1000,
      outMm: (way.beside?.out ?? 0) * 1000,
      aboveMm: (way.beside?.high ?? 0) * 1000,
    };
    extended = true;
  }
  f0 = frames.length;
  for (const p of way.poses) push(p, planted, placed);
  stage(
    'recover',
    true,
    f0,
    frames.length - 1,
    way.why ? 'failed' : 'done',
    !way.why
      ? `hand backed off ${inReach < 1 ? 'as far as the arm reaches' : `${(R.backOff * 1000).toFixed(0)} mm`} and raised, arm returned to its standing pose${ledBack?.riseMm ? ' over the cup' : ''}${ledBack?.outMm ? ` around a surface, ${ledBack.outMm.toFixed(0)} mm out` : ''}`
      : neutralMm > 1
        ? `the standing hand itself is ${neutralMm.toFixed(1)} mm inside a surface: no way back leads there`
        : `the ${way.why} on the way straight down to the standing pose, and no way around keeps the hand out and the arm within its range`,
    {
      ...errMeasures(),
      handIntoCupMm: +way.cupMm.toFixed(2),
      ...(ledBack
        ? {
            straightIntoSurfaceMm: ledBack.straightIntoSurfaceMm,
            straightIntoCupMm: ledBack.straightIntoCupMm,
            straightPastRangeDeg: ledBack.straightPastRangeDeg,
            riseMm: ledBack.riseMm,
            aroundBackMm: ledBack.backMm,
            aroundOutMm: ledBack.outMm,
            aroundAboveMm: ledBack.aboveMm,
          }
        : {}),
    },
  );
  f0 = frames.length;
  for (let i = 0; i < n(T.neutral); i++) push(clonePose(neutral2), planted, placed);
  {
    const a = worldTransforms(skel, frames[frames.length - 1]);
    const b = worldTransforms(skel, neutral2);
    const dev = Math.max(...a.map((x, i) => dist(x.t, b[i].t)));
    stage('neutral', true, f0, frames.length - 1, dev <= 1e-6 ? 'done' : 'failed', `standing pose (${(dev * 1000).toFixed(3)} mm from the neutral reference)`, {
      deviationMm: +(dev * 1000).toFixed(4),
    });
  }
  return finish(carryInRoot);
}

/**
 * Foot plants from per-frame contact phases: every maximal run of frames where a foot is on the ground is a plant,
 * locked at the foot's transform on the run's first flat frame (its first frame when it never lies flat), with the
 * heel-strike, flat and heel-off frames as its phases.
 */
export function derivePlants(skel: Skeleton, frames: readonly MotionPose[], phases: ReadonlyArray<Record<Side, PlantPhase | null>>, floor: number): FootPlant[] {
  const out: FootPlant[] = [];
  for (const s of ['L', 'R'] as const) {
    const fb = jointBone(skel, `foot.${s}`);
    let a = -1;
    const close = (b: number) => {
      const idx = Array.from({ length: b - a + 1 }, (_, i) => a + i);
      const of = (k: PlantPhase) => idx.filter((f) => phases[f][s] === k);
      const flat = of('flat'),
        heel = of('heel-strike'),
        toe = of('heel-off');
      const lockFrame = flat[0] ?? a;
      const span = (xs: number[]): [number, number] => (xs.length ? [xs[0], xs[xs.length - 1]] : [a, a - 1]);
      out.push({ side: s, frames: [a, b], lock: worldTransforms(skel, frames[lockFrame])[fb], ground: floor, phases: { heel: span(heel), flat: span(flat), toe: span(toe) } });
    };
    for (let f = 0; f < frames.length; f++) {
      const on = phases[f][s] !== null;
      if (on && a < 0) a = f;
      if (!on && a >= 0) {
        close(f - 1);
        a = -1;
      }
    }
    if (a >= 0) close(frames.length - 1);
  }
  return out.sort((x, y) => x.frames[0] - y.frames[0] || (x.side < y.side ? -1 : 1));
}

/** The default reference scene: two tables at right angles, a cup near the first table's edge (derived positions only). */
export function referenceCupSpec(id = 'cup-reference'): CupScenarioSpec {
  const tableA: Surface = { id: 'table-a', kind: 'table', centre: [0, -1.6], size: [1.2, 0.7], height: 0.74, yaw: 0 };
  const tableB: Surface = { id: 'counter-b', kind: 'counter', centre: [1.5, -0.4], size: [0.6, 1.0], height: 0.9, yaw: 0 };
  return { id, start: { x: -0.6, y: 0.4, heading: 0 }, pickFrom: tableA, cupAt: surfacePoint(tableA, [0.1, 0.22]), cupYaw: 0.3, placeOn: tableB };
}
