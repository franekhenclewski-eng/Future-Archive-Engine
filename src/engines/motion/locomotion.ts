/**
 * Locomotion of the motion engine (Stage III Part IV §6–§7, global stage 4): a footstep planner (start, walk or run,
 * turn on the way, turn in place, stop with the feet side by side) and a procedural gait that realises the footsteps
 * with root motion, a foot roll (heel off about the ball, heel strike, lowering about the heel), leg IK to the planted
 * feet, pelvis sway, bob, rotation and list, trunk counter-rotation and arm swing.
 *
 * Everything scales with the body: step length and speed from the leg length (dimensionless speed, Froude number
 * v² / (g·L): ~0.15–0.25 for a comfortable walk, ~0.5–1 for a run; Alexander 1989, "Optimization and gaits in the
 * locomotion of vertebrates", Physiol. Rev. 69), clearance and sway from the leg length. No position is hard-coded:
 * the planner takes the start feet and a goal stance.
 *
 * Every foot plant is recorded with its phases (flat, heel-off about the ball, heel strike / lowering about the
 * heel), so motion QC can check sliding on the contact point that is actually loaded.
 */
import { DEG, add, clamp, dot, lerp3, normalize, qAxisAngle, qConj, qHeading, qMul, qRotate, qSlerp, scale, smootherstep, smoothstep, sub, wrapAngle, type Q, type V3, type Xform } from './math.js';
import { hasJoint, jointBone, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';
import { addJoint, jointAxes, limitsFor, measureJoint, type JointAxes } from './anatomy.js';
import { solveTwoBone, rotateRootAbout, hipAxis, setBoneWorldRotation, kneePole } from './ik.js';
import { footOffsets, footTransform, leftOf, rotateAbout, type FootPlacement, type StanceParams } from './stance.js';
import type { FootSole } from './balance.js';

const G = 9.81;

// The gait parameters, the locomotion planning constants and the swing / turn timing live in the character engine's
// locomotion plan (character/gait/params.ts, reached through the engine's public entry), moved there unchanged in
// value; motion re-exports the names it exported before.
import { gaitParams } from '../character/index.js';
export type GaitKind = gaitParams.GaitKind;
export type GaitParams = gaitParams.GaitParams;
export const { MAX_STANCE_DORSIFLEXION, LEG_REACH, SWING_REACH_SOFTNESS, PELVIS_DROP_WINDOW, ROLL_WINDOW, TOE_RELEASE, EXTRA_ROLL_ITERATIONS } = gaitParams;
const { TURN_PAIR_GAPS, swingTime, turnSwingTime } = gaitParams;

/**
 * The gaits of this engine. Its walk is the shared one with a higher heel at the lift: 42 people walking at their own
 * pace leave the ground with the foot 34–72° down at the toes, the shared walk at 22°, which made the heel come down
 * again before the lift and the knee straighten under it. Its run is its own: the shared run steps 1.25 leg lengths,
 * 115–130 steps a minute at 2.2–2.4 m/s; its stance is long, its feet leave the ground nearly flat and its flight is
 * short. These values keep cadence, flight, landing place and pelvis range inside what 31 runners do at 2.5 m/s, and
 * hip, knee and stance knee not above any of them. Walkers: Fukuchi, Fukuchi and Duarte (2018), PeerJ 6:e4640; runners:
 * the same authors (2017), PeerJ 5:e3298; both with their data sets (docs/motion/README.md, "Locomotion", "The run").
 */
export const GAITS: Record<gaitParams.GaitKind, GaitParams> = {
  walk: { ...gaitParams.GAITS.walk, toeOff: 35 },
  run: { ...gaitParams.GAITS.run, stepRatio: 0.92, doubleSupport: -0.35, toeOff: 50, heelStrike: 20, bob: 0.085 },
};
/** The parameters of a step at `pace` (Footstep.pace): a run starts and stops through the shared walk, a walk is itself throughout. */
export const blendGait = (gait: GaitParams, pace: number): GaitParams => (gait.kind === 'walk' ? gait : gaitParams.blendGait(gait, pace));
/** The share of its stance a run covers before the pelvis is over the foot (the same runners: 0.25–0.35, median 0.31). */
export const RUN_LANDING_AHEAD = 0.31;
/** Dorsiflexion (degrees) of a planted ankle past which a runner's heel rises (the same runners reach 18–29). */
export const RUN_STANCE_DORSIFLEXION = 20;

/**
 * How much longer than ROLL_WINDOW the heel of a gait takes to rise to its toe-off pitch: the higher heel of this
 * engine's walk rises over the second half of the stance, as people's does, no faster a frame than the shared 22° did.
 */
export const HEEL_RISE = { walk: 1.5, run: 1 } as const;
/**
 * A planted foot whose next step leaves at an angle to it turns about its ball as the heel rises, toward that step, by
 * at most this much (degrees). The whole turn is reached with a heel rise of STANCE_PIVOT_PITCH degrees, or with the
 * scheduled one if that is less.
 */
export const MAX_STANCE_PIVOT = 45;
export const STANCE_PIVOT_PITCH = 22;
/** solves at most this many times to put the loaded pivot of a planted foot back where the clamped ankle moved it from */
export const PIVOT_HOLD_ITERATIONS = 8;
/** Neither hip joint rises or falls faster than this (m/s) in the plan of a walk and of a run. */
export const HIP_VERTICAL_SPEED = { walk: 0.35, run: 1.2 } as const;
/** That speed is the mean over this time (s), one frame of a 30 fps track, so a plan is the same at any frame rate. */
export const HIP_SPEED_WINDOW = 1 / 30;

/** Pace of the plan at time t, linear between the middles of consecutive steps' swings (continuous in t). */
export function paceAt(plan: FootstepPlan, t: number): number {
  const s = plan.steps;
  if (!s.length) return 1;
  const mid = (x: Footstep): number => (x.lift + x.land) / 2;
  if (t <= mid(s[0])) return s[0].pace;
  for (let i = 1; i < s.length; i++)
    if (t <= mid(s[i])) {
      const a = mid(s[i - 1]),
        b = mid(s[i]);
      return b > a ? s[i - 1].pace + ((s[i].pace - s[i - 1].pace) * (t - a)) / (b - a) : s[i].pace;
    }
  return s[s.length - 1].pace;
}

export interface Footstep {
  index: number;
  side: Side;
  kind: 'start' | 'step' | 'stop' | 'turn';
  from: FootPlacement;
  to: FootPlacement;
  /** seconds */
  lift: number;
  land: number;
  /** how far this step is into the plan's gait: 1 = the gait itself, 0 = a walk (a run starts and stops through walking steps) */
  pace: number;
}

export interface FootstepPlan {
  gait: GaitParams;
  speed: number;
  stepLength: number;
  stepTime: number;
  start: Record<Side, FootPlacement>;
  end: Record<Side, FootPlacement>;
  steps: Footstep[];
  /** time the last foot is down and the body has settled, seconds */
  duration: number;
}

const placementAt = (centre: [number, number], heading: number, side: Side, half: number): FootPlacement => {
  const l = leftOf(heading);
  const k = side === 'L' ? 1 : -1;
  return { x: centre[0] + l[0] * half * k, y: centre[1] + l[1] * half * k, heading };
};

/**
 * Plan footsteps from two planted feet to a stance at `goal` (the point between the feet) with `goalHeading`:
 * turn in place first if the path turns away by more than the gait's in-place limit, walk with the heading easing
 * toward the path and then the goal heading, end with the trailing foot brought beside the leading one, and turn in
 * place at the goal if the final heading still differs.
 */
export function planFootsteps(sp: StanceParams, start: Record<Side, FootPlacement>, goal: { x: number; y: number; heading: number }, gait: GaitParams = GAITS.walk, t0 = 0): FootstepPlan {
  const L = sp.legLength;
  const speed = Math.sqrt(gait.froude * G * L);
  const stepLength = gait.stepRatio * L;
  const stepTime = stepLength / speed;
  const swing = swingTime(L, gait);
  const ds = stepTime * gait.doubleSupport;
  const half = sp.stanceHalfWidth;
  const feet = { L: { ...start.L }, R: { ...start.R } };
  const steps: Footstep[] = [];
  let t = t0 + Math.max(0.3, stepTime * 0.6); // weight shift before the first lift
  const centre = (): [number, number] => [(feet.L.x + feet.R.x) / 2, (feet.L.y + feet.R.y) / 2];
  const heading = (): number => feet.L.heading + wrapAngle(feet.R.heading - feet.L.heading) / 2;
  const push = (side: Side, to: FootPlacement, kind: Footstep['kind'], sw = swing, gap = Math.max(ds, 0.06), pace = 1) => {
    steps.push({ index: steps.length, side, kind, from: { ...feet[side] }, to, lift: t, land: t + sw, pace });
    feet[side] = to;
    t += sw + gap;
  };
  const turnSwing = turnSwingTime(L, gait);
  const turnInPlace = (target: number) => {
    let h = heading();
    const total = wrapAngle(target - h);
    if (Math.abs(total) < 8 * DEG) return;
    const n = Math.ceil(Math.abs(total) / (gait.maxTurnInPlace * DEG));
    const c = centre();
    for (let i = 1; i <= n; i++) {
      h = heading() + total / n;
      // the foot on the side of the turn opens first, the other closes
      const first: Side = total > 0 ? 'L' : 'R';
      const second: Side = first === 'L' ? 'R' : 'L';
      push(first, placementAt(c, h, first, half), 'turn', turnSwing, TURN_PAIR_GAPS[0], 0);
      push(second, placementAt(c, h, second, half), 'turn', turnSwing, TURN_PAIR_GAPS[1], 0);
    }
  };
  const gx = goal.x,
    gy = goal.y;
  const c0 = centre();
  const dist = Math.hypot(gx - c0[0], gy - c0[1]);
  if (dist > 0.12) {
    const pathHeading = Math.atan2(gx - c0[0], -(gy - c0[1]));
    if (Math.abs(wrapAngle(pathHeading - heading())) > gait.maxTurnInPlace * DEG) turnInPlace(pathHeading);
    const cs = centre();
    const D = Math.hypot(gx - cs[0], gy - cs[1]);
    const dir: [number, number] = [(gx - cs[0]) / D, (gy - cs[1]) / D];
    const along = Math.atan2(dir[0], -dir[1]);
    // landings of the walking steps up to D, then the closing step. A walk spaces them equally; a run ramps up from
    // and back down to walking steps (pace 0.35, 0.7, then 1), since it cannot start or stop at full speed.
    const ramped = gait.kind !== 'walk';
    const paceOf = (k: number, n: number): number => (ramped ? Math.min(1, 0.35 * k, 0.35 * (n + 1 - k)) : 1);
    const lenOf = (pace: number): number => blendGait(gait, pace).stepRatio * L;
    let n = 1;
    const total = (m: number): number => Array.from({ length: m }, (_, i) => lenOf(paceOf(i + 1, m))).reduce((a, b) => a + b, 0);
    while (total(n) < D - 1e-9) n++;
    // n steps cover D; spread the remainder over them in proportion to their lengths
    const fit = D / total(n);
    const landAt: number[] = [];
    for (let k = 1, u = 0; k <= n; k++) landAt.push((u += lenOf(paceOf(k, n)) * fit));
    // lead with the foot on the outside of the coming turn so the first stride opens toward it; default left
    let side: Side = wrapAngle(goal.heading - along) < -10 * DEG ? 'R' : 'L';
    let h = heading();
    for (let k = 1; k <= n; k++) {
      // ease the heading toward the path, and over the last two steps toward the goal heading
      const want = k >= n - 1 ? goal.heading : along;
      h += clamp(wrapAngle(want - h), -gait.maxTurnWalking * DEG, gait.maxTurnWalking * DEG);
      const u = landAt[k - 1];
      const c: [number, number] = [cs[0] + dir[0] * u, cs[1] + dir[1] * u];
      const kind: Footstep['kind'] = k === 1 ? 'start' : 'step';
      const pace = paceOf(k, n);
      const gk = blendGait(gait, pace);
      const tk = (gk.stepRatio * L) / Math.sqrt(gk.froude * G * L);
      const swk = tk * (1 - gk.doubleSupport),
        dsk = tk * gk.doubleSupport;
      // the first step is half a stride's travel for the foot (it starts beside the other)
      push(side, placementAt(c, h, side, half), kind, k === 1 ? swk * 0.85 : swk, k === n ? Math.max(dsk, 0.1) : dsk, pace);
      side = side === 'L' ? 'R' : 'L';
    }
    // closing step: the trailing foot beside the leading one
    const gw = blendGait(gait, 0);
    const tw = (gw.stepRatio * L) / Math.sqrt(gw.froude * G * L);
    push(side, placementAt([gx, gy], heading(), side, half), 'stop', tw * (1 - gw.doubleSupport) * 0.85, 0.25, 0);
  }
  turnInPlace(goal.heading);
  // settle
  const end = { L: { ...feet.L }, R: { ...feet.R } };
  return { gait, speed, stepLength, stepTime, start: { L: { ...start.L }, R: { ...start.R } }, end, steps, duration: t + 0.2 };
}

// ---------------------------------------------------------------------------------------------------------------------
// gait synthesis

export type PlantPhase = 'flat' | 'heel-off' | 'heel-strike';

export interface FootState {
  /** world transform of the foot bone */
  xform: Xform;
  /** on the ground and which contact carries it (null in swing) */
  phase: PlantPhase | null;
  /** placement it stands on or travels to */
  placement: FootPlacement;
  /** the step it is swinging in, if any */
  step: number | null;
  /** planted before a step or just landed: its roll so far */
  heelOff?: HeelOff;
}

/**
 * The roll of a planted foot: about its ball line by `pitch` as the heel rises, turning about the vertical through the
 * ball with it; about its heel line by a negative `pitch` as it lands.
 */
export interface HeelOff {
  /** the foot flat on its placement */
  flat: Xform;
  /** radians: the scheduled pitch at this time and at the lift (at the landing), and the turn that goes with the pitch at the lift */
  pitch: number;
  full: number;
  turn: number;
}

/** Ball and heel points of a sole in the foot bone frame (from footSoles): mean of the two ball points, of the two heel points. */
/** Roll pivots of a foot in the foot bone's frame: heel and ball centres and the heel / ball lines (inner to outer). */
export interface SolePivots {
  heel: V3;
  ball: V3;
  heelLine: V3;
  ballLine: V3;
}

export function solePivots(sole: FootSole): SolePivots {
  // heel and ball points are in the foot bone's frame (footSoles)
  const l = sole.local;
  return { heel: scale(add(l[0], l[1]), 0.5), ball: scale(add(l[2], l[3]), 0.5), heelLine: normalize(sub(l[1], l[0])), ballLine: normalize(sub(l[3], l[2])) };
}

/**
 * World roll axis of a foot about its ball (or heel) line, signed so that a positive angle lifts the heel (lowers the
 * toes) like a rotation about `leftOf(heading)`. Rolling about the line through both sole points (not the placement's
 * lateral axis) keeps both points on the ground even when the foot is turned out in its rest pose.
 */
export function rollAxis(x: Xform, line: V3, heading: number): V3 {
  const a = qRotate(x.q, line);
  return dot(a, leftOf(heading)) < 0 ? scale(a, -1) : a;
}

const SIDES: readonly Side[] = ['L', 'R'];
const UP: V3 = [0, 0, 1];

/** How far (radians) a foot has turned on its ball at a heel rise of `pitch` radians. */
const turnAt = (h: HeelOff, pitch: number): number => (h.turn !== 0 && h.full > 0 ? h.turn * Math.min(1, pitch / Math.min(h.full, STANCE_PIVOT_PITCH * DEG)) : 0);

/** A foot with its heel raised by `pitch` (radians) about the ball line and turned with it. The ball stays. */
export function heelOffTransform(h: HeelOff, pivots: SolePivots, heading: number, pitch: number): Xform {
  const ball = apply(h.flat, pivots.ball);
  const x = rotateAbout(h.flat, ball, rollAxis(h.flat, pivots.ballLine, heading), pitch);
  const turn = turnAt(h, pitch);
  return turn !== 0 ? rotateAbout(x, ball, UP, turn) : x;
}

/** A landing foot on its heel: pitched toes-up by `-pitch` (radians) about the heel line. The heel stays. */
function heelStrikeTransform(h: HeelOff, pivots: SolePivots, heading: number, pitch: number): Xform {
  return rotateAbout(h.flat, apply(h.flat, pivots.heel), rollAxis(h.flat, pivots.heelLine, heading), pitch);
}

/**
 * How far a foot turns on its ball before a step (radians): from its heading to the step's direction, at most
 * MAX_STANCE_PIVOT. None for a turn in place, for a step backward and for the first step of a walk: the body has not
 * passed over that foot.
 */
function stancePivot(s: Footstep): number {
  const dx = s.to.x - s.from.x,
    dy = s.to.y - s.from.y;
  if (s.kind === 'turn' || s.kind === 'start' || Math.hypot(dx, dy) < 1e-6) return 0;
  const a = wrapAngle(Math.atan2(dx, -dy) - s.from.heading);
  return Math.abs(a) < Math.PI / 2 ? clamp(a, -MAX_STANCE_PIVOT * DEG, MAX_STANCE_PIVOT * DEG) : 0;
}

const apply = (x: Xform, p: V3): V3 => {
  const [w, qx, qy, qz] = x.q;
  // v' = q v q*
  const tx = 2 * (qy * p[2] - qz * p[1]),
    ty = 2 * (qz * p[0] - qx * p[2]),
    tz = 2 * (qx * p[1] - qy * p[0]);
  return [p[0] + w * tx + (qy * tz - qz * ty) + x.t[0], p[1] + w * ty + (qz * tx - qx * tz) + x.t[1], p[2] + w * tz + (qx * ty - qy * tx) + x.t[2]];
};

/**
 * Foot state at time t: planted flat between steps; before a lift the heel rises about the ball over the preceding
 * double support; in swing it travels on a lifted arc from the heel-off transform to a heel-strike transform (toes up
 * about the heel); after landing it lowers about the heel.
 */
export function footStateAt(plan: FootstepPlan, side: Side, t: number, offsets: Record<Side, Xform>, pivots: Record<Side, SolePivots>, floor: number, sp: StanceParams): FootState {
  const steps = plan.steps.filter((s) => s.side === side);
  let placement = plan.start[side];
  const roll = Math.min(ROLL_WINDOW.max, plan.stepTime * ROLL_WINDOW.ofStep);
  const rise = roll * HEEL_RISE[plan.gait.kind];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    const g = blendGait(plan.gait, s.pace);
    const big = s.kind !== 'turn';
    // a stance shorter than two rolls (e.g. the first walking step right after turning in place) is shared between
    // the previous landing's roll and this heel-off: each gets half, and its pitch shrinks with its window, so the
    // heel never has to rise (or come down) faster than a full roll would make it
    const rollOff = Math.min(rise, i > 0 ? (s.lift - steps[i - 1].land) / 2 : s.lift);
    const rollOn = Math.min(roll, i + 1 < steps.length ? (steps[i + 1].lift - s.land) / 2 : Infinity);
    const offPitch = big && rollOff > 0 ? g.toeOff * DEG * (s.kind === 'start' ? 0.6 : 1) * Math.min(1, rollOff / rise) : 0;
    const onPitch = big && rollOn > 0 ? g.heelStrike * DEG * (s.kind === 'stop' ? 0.5 : 1) * Math.min(1, rollOn / roll) : 0;
    const fromX = footTransform(offsets[side], s.from, floor);
    const toX = footTransform(offsets[side], s.to, floor);
    const heelOf = (x: Xform) => apply(x, pivots[side].heel);
    const heelAxis = rollAxis(toX, pivots[side].heelLine, s.to.heading);
    const heelOff = (pitch: number): HeelOff => ({ flat: fromX, pitch, full: offPitch, turn: stancePivot(s) });
    const offX = heelOffTransform(heelOff(offPitch), pivots[side], s.from.heading, offPitch);
    const onX = rotateAbout(toX, heelOf(toX), heelAxis, -onPitch);
    if (t < s.lift - rollOff) {
      return { xform: footTransform(offsets[side], placement, floor), phase: 'flat', placement, step: null, heelOff: heelOff(0) };
    }
    if (t < s.lift) {
      const h = heelOff(offPitch * smootherstep((t - (s.lift - rollOff)) / rollOff));
      return { xform: heelOffTransform(h, pivots[side], s.from.heading, h.pitch), phase: offPitch > 0 ? 'heel-off' : 'flat', placement: s.from, step: null, heelOff: h };
    }
    if (t < s.land) {
      const u = (t - s.lift) / (s.land - s.lift);
      // smoothstep: the foot's top speed is 1.5 times its mean. People's is 1.41 (95 % of 160 captured swings under 1.53,
      // docs/motion/README.md); smootherstep reaches 1.875 and threw the knee straight at the end of the swing
      const e = smoothstep(u);
      const pos = lerp3(offX.t, onX.t, e);
      const clear = g.clearance * sp.legLength * (s.kind === 'turn' ? 0.6 : 1);
      // the clearance peaks early (at 0.37 of the swing), as the ankle does (0.2), so the foot does not drop late
      pos[2] += clear * Math.sin(Math.PI * u ** 0.7) ** 1.5;
      return { xform: { q: qSlerp(offX.q, onX.q, e), t: pos }, phase: null, placement: s.to, step: s.index };
    }
    if (t < s.land + rollOn) {
      const u = smootherstep((t - s.land) / rollOn);
      const pitch = -onPitch * (1 - u);
      return {
        xform: rotateAbout(toX, heelOf(toX), heelAxis, pitch),
        phase: onPitch > 0 ? 'heel-strike' : 'flat',
        placement: s.to,
        step: null,
        heelOff: { flat: toX, pitch, full: -onPitch, turn: 0 },
      };
    }
    placement = s.to;
  }
  return { xform: footTransform(offsets[side], placement, floor), phase: 'flat', placement, step: null };
}

export interface RootSample {
  t: number;
  /** pelvis ground point and heading */
  x: number;
  y: number;
  heading: number;
  /** height offset from the stance height (bob), metres; lateral sway, metres (positive: to the left) */
  bob: number;
  sway: number;
  /** step phase 0–1 of the swinging foot, and which foot swings (null in double support; the later step in a flight) */
  swing: { side: Side; u: number } | null;
  /**
   * list of the pelvis as a share of the gait's (positive: the left hip lower): it drops on the swinging side and is
   * level at both ends of a swing. In a flight both feet swing and both count, so the pelvis does not jump at a lift
   */
  list: number;
}

/** Catmull–Rom through key points with clamped ends (zero velocity at the first and last key). */
function catmull(keys: Array<{ t: number; v: number[] }>, t: number): number[] {
  if (t <= keys[0].t) return keys[0].v;
  const n = keys.length;
  if (t >= keys[n - 1].t) return keys[n - 1].v;
  let i = 0;
  while (keys[i + 1].t < t) i++;
  const k0 = keys[Math.max(0, i - 1)],
    k1 = keys[i],
    k2 = keys[i + 1],
    k3 = keys[Math.min(n - 1, i + 2)];
  const h = k2.t - k1.t;
  const s = (t - k1.t) / h;
  const tan = (a: typeof k0, b: typeof k0, isEnd: boolean) => (isEnd ? a.v.map(() => 0) : a.v.map((_, j) => ((b.v[j] - a.v[j]) / (b.t - a.t)) * h));
  const m1 = i === 0 ? k1.v.map(() => 0) : tan(k0, k2, false);
  const m2 = i + 1 === n - 1 ? k2.v.map(() => 0) : tan(k1, k3, false);
  void tan;
  const s2 = s * s,
    s3 = s2 * s;
  return k1.v.map((_, j) => (2 * s3 - 3 * s2 + 1) * k1.v[j] + (s3 - 2 * s2 + s) * m1[j] + (-2 * s3 + 3 * s2) * k2.v[j] + (s3 - s2) * m2[j]);
}

/**
 * Root (pelvis) trajectory: a clamped spline through the midpoints between the feet at each landing (and the
 * start), so the body travels at the gait's speed and starts and stops with zero velocity; sway toward the stance
 * foot in single support; bob lowest in double support.
 */
export function rootTrajectory(plan: FootstepPlan, sp: StanceParams): (t: number) => RootSample {
  const keys: Array<{ t: number; v: number[] }> = [];
  const feet = { L: plan.start.L, R: plan.start.R };
  const mid = () => {
    const h = feet.L.heading + wrapAngle(feet.R.heading - feet.L.heading) / 2;
    return [(feet.L.x + feet.R.x) / 2, (feet.L.y + feet.R.y) / 2, h];
  };
  keys.push({ t: 0, v: mid() });
  if (plan.steps.length) keys.push({ t: plan.steps[0].lift - Math.min(0.25, plan.stepTime * 0.4), v: mid() });
  for (const s of plan.steps) {
    feet[s.side] = s.to;
    const m = mid();
    // unwrap the heading against the previous key
    m[2] = keys[keys.length - 1].v[2] + wrapAngle(m[2] - keys[keys.length - 1].v[2]);
    // a walker's hips are midway between the feet as a foot lands: over 42 people 0.38–0.58 of the way from ankle to
    // ankle lies ahead of them, median 0.48 (docs/motion/README.md, "Locomotion"). A run lands each foot only a little
    // ahead of the pelvis (RUN_LANDING_AHEAD)
    const next = plan.steps[s.index + 1];
    if (next && next.lift < s.land) {
      // the pelvis covers (1 + doubleSupport) of a step in stance; the feet's midpoint is half a step behind the foot
      const gk = blendGait(plan.gait, s.pace);
      const ahead = (0.5 - RUN_LANDING_AHEAD * (1 + gk.doubleSupport)) * gk.stepRatio * sp.legLength;
      m[0] += Math.sin(s.to.heading) * ahead;
      m[1] -= Math.cos(s.to.heading) * ahead;
    }
    keys.push({ t: s.land, v: m });
  }
  keys.push({ t: plan.duration, v: keys[keys.length - 1].v });
  // keys must be increasing in time
  for (let i = 1; i < keys.length; i++) if (keys[i].t <= keys[i - 1].t) keys[i].t = keys[i - 1].t + 1e-3;
  const runPace = (s: Footstep): number => (plan.gait.kind === 'run' ? s.pace : 0);
  // the middle of the stance after each landing, and how far a run sinks there (zero for a walk)
  const dips = plan.steps.map((s) => {
    const next = plan.steps.find((q) => q.index > s.index && q.side === s.side);
    return { t: next ? (s.land + next.lift) / 2 : s.land + plan.stepTime / 2, depth: runPace(s) * blendGait(plan.gait, s.pace).bob * sp.legLength };
  });
  return (t: number): RootSample => {
    const [x, y, heading] = catmull(keys, t);
    let sway = 0,
      bob = 0,
      list = 0;
    let swing: RootSample['swing'] = null;
    for (const s of plan.steps) {
      const g = blendGait(plan.gait, s.pace);
      if (t >= s.lift && t <= s.land) {
        const u = (t - s.lift) / (s.land - s.lift);
        swing = { side: s.side, u };
        list += (s.side === 'L' ? 1 : -1) * Math.sin(Math.PI * u);
      }
      // sway toward the stance foot, ramping in over the preceding double support and out over the following one
      const ramp = Math.min(0.15, Math.max(Math.abs(s.land - s.lift) * Math.abs(g.doubleSupport), 0.08));
      const a = s.lift - ramp,
        b = s.land + ramp;
      if (t > a && t < b) {
        const u = (t - a) / (b - a);
        const k = s.side === 'L' ? -1 : 1; // the stance foot is the other one
        const amp = g.sway * sp.legLength * (s.kind === 'turn' ? 0.6 : 1);
        sway += k * amp * Math.sin(Math.PI * u) ** 2;
        // bob: high at mid swing (single support over a straight leg), back down toward the strikes (where the leg
        // reach lowers the pelvis further, see synthesizeLocomotion); a run is lowest at mid stance instead (below)
        const bamp = g.bob * sp.legLength * (s.kind === 'turn' || s.kind === 'stop' ? 0.4 : s.kind === 'start' ? 0.7 : 1);
        bob += 0.5 * (1 - runPace(s)) * bamp * Math.sin(Math.PI * u) ** 2;
      }
    }
    // a run sinks into every stance and is highest between two of them: each dip ends halfway to its neighbours, so
    // consecutive dips follow one another instead of adding up to a constant
    for (let i = 0; i < dips.length; i++) {
      const d = dips[i];
      const [near, far] = t < d.t ? [dips[i - 1], dips[i + 1]] : [dips[i + 1], dips[i - 1]];
      const u = Math.abs(t - d.t) / (near || far ? Math.abs((near ?? far).t - d.t) : plan.stepTime);
      if (u < 0.5) bob -= d.depth * Math.cos(Math.PI * u) ** 2;
    }
    return { t, x, y, heading, bob, sway, swing, list };
  };
}

export interface LocomotionFrame {
  t: number;
  pose: MotionPose;
  feet: Record<Side, FootState>;
  root: RootSample;
  /** leg IK shortfall per foot (the leg could not reach its foot), metres */
  shortfall: Record<Side, number>;
}

export interface LocomotionOptions {
  fps?: number;
  floor?: number;
  /** a pose to layer the gait on (arms, hands); defaults to the neutral stance's upper body */
  base: MotionPose;
  /** joints whose motion a caller drives (e.g. the arm carrying an object): no arm swing for them */
  holdArms?: Side[];
  /** pelvis height lowering applied on top of the stance height, metres (a crouched walk) */
  lower?: number;
}

/**
 * Realise a footstep plan as per-frame poses. The base pose's pelvis height (above the floor) is the stance height;
 * the pelvis follows the root trajectory with sway, bob, rotation and list; each leg solves to its foot's transform
 * (the pelvis is lowered where a leg cannot reach, and the shortfall is reported); the trunk counter-rotates and the
 * arms swing opposite to the legs.
 */
export function synthesizeLocomotion(skel: Skeleton, sp: StanceParams, plan: FootstepPlan, soles: Record<Side, FootSole>, opts: LocomotionOptions): LocomotionFrame[] {
  const fps = opts.fps ?? 30;
  const floor = opts.floor ?? 0;
  const axes = jointAxes(skel);
  const offsets = footOffsets(skel, sp.ground);
  const pivots = { L: solePivots(soles.L), R: solePivots(soles.R) };
  const maxStanceFlex = plan.gait.kind === 'run' ? RUN_STANCE_DORSIFLEXION : MAX_STANCE_DORSIFLEXION;
  const root = rootTrajectory(plan, sp);
  const wb = worldTransforms(skel, opts.base);
  const baseHip = hipAxis(skel, wb).centre;
  // the base pose's pelvis relative to its own hip centre ground point and heading
  const baseLateral = hipAxis(skel, wb).lateral;
  const baseHeading = Math.atan2(baseLateral[1], baseLateral[0]);
  const toesBone = { L: hasJoint(skel, 'toes.L') ? jointBone(skel, 'toes.L') : -1, R: hasJoint(skel, 'toes.R') ? jointBone(skel, 'toes.R') : -1 };
  const frames: LocomotionFrame[] = [];
  const n = Math.round(plan.duration * fps);
  // the knee keeps a little bend: a leg reaches at most this fraction of its hip → knee → ankle length
  const reachOf = (s: Side, w: readonly Xform[]): number => (segLen(skel, w, `thigh.${s}`, `shin.${s}`) + segLen(skel, w, `shin.${s}`, `foot.${s}`)) * LEG_REACH;
  const softK = SWING_REACH_SOFTNESS * sp.legLength;
  // pass 1: the pelvis placed on the root trajectory (sway, bob, rotation, list) and the scheduled feet, and how far
  // the pelvis would have to come down for each leg to reach its foot
  const place = (t: number) => {
    const g = blendGait(plan.gait, paceAt(plan, t));
    const r = root(t);
    const pose: MotionPose = { root: { q: [...opts.base.root.q], t: [...opts.base.root.t] }, local: opts.base.local.map((q) => [...q] as typeof q) };
    // place: move the base pose's hip-centre ground point to the root sample, turn it to the heading
    pose.root = { q: pose.root.q, t: sub(pose.root.t, [baseHip[0], baseHip[1], 0]) };
    rotateRootAbout(pose, [0, 0, 0], qHeading(wrapAngle(r.heading - baseHeading)));
    const left = leftOf(r.heading);
    pose.root = { q: pose.root.q, t: add(pose.root.t, [r.x + left[0] * r.sway, r.y + left[1] * r.sway, r.bob - (opts.lower ?? 0)]) };
    const feet = { L: footStateAt(plan, 'L', t, offsets, pivots, floor, sp), R: footStateAt(plan, 'R', t, offsets, pivots, floor, sp) };
    // continuous gait phase: how far the left foot is ahead of the right along the heading, in step lengths (−1…1);
    // it drives the pelvis rotation, the trunk counter-rotation and the arm swing, and is 0 when the feet are together
    const fwd = qForward(r.heading);
    const sep = clamp(((feet.L.xform.t[0] - feet.R.xform.t[0]) * fwd[0] + (feet.L.xform.t[1] - feet.R.xform.t[1]) * fwd[1]) / plan.stepLength, -1.2, 1.2);
    const hc = hipAxis(skel, worldTransforms(skel, pose)).centre;
    // left foot ahead → left hip forward: a turn to the right
    rotateRootAbout(pose, hc, qHeading(-g.pelvisRotation * DEG * sep));
    if (r.list !== 0) rotateRootAbout(pose, hc, qAxisAngle(fwd, -g.pelvisList * DEG * r.list));
    // a swinging foot counts only as it comes down to land (weight rising over the last 40 % of the swing), so the
    // pelvis does not sink to chase a foot in the air; whatever is left out of reach shortens the swing instead
    const wH = worldTransforms(skel, pose);
    let need = 0;
    for (const s of ['L', 'R'] as const) {
      const st = feet[s].step !== null ? plan.steps[feet[s].step!] : null;
      const weight = st ? smootherstep(((t - st.lift) / (st.land - st.lift) - 0.6) / 0.4) : 1;
      const hip = wH[jointBone(skel, `thigh.${s}`)].t;
      const a = feet[s].xform.t;
      const maxReach = reachOf(s, wH);
      const horiz = Math.hypot(hip[0] - a[0], hip[1] - a[1]);
      if (horiz < maxReach) need = Math.max(need, weight * Math.max(0, hip[2] - a[2] - Math.sqrt(maxReach * maxReach - horiz * horiz)));
    }
    return { t, g, r, pose, feet, fwd, sep, need, hipZ: SIDES.map((s) => wH[jointBone(skel, `thigh.${s}`)].t[2]) };
  };
  const placed = Array.from({ length: n + 1 }, (_, f) => place(f / fps));
  // the pelvis comes down early and smoothly: the need's running maximum over ±W, averaged with a Hann window of the
  // same half-width, is never below the need at any frame and changes by at most about max(need)/W per frame — a
  // landing foot that needs the pelvis 4 cm lower no longer pulls it down in one frame (a knee pop on the other leg)
  const W = Math.max(1, Math.round(PELVIS_DROP_WINDOW * fps));
  const dilated = placed.map((_, f) => Math.max(...placed.slice(Math.max(0, f - W), Math.min(n, f + W) + 1).map((p) => p.need)));
  const hann = Array.from({ length: 2 * W + 1 }, (_, i) => 0.5 * (1 + Math.cos((Math.PI * (i - W)) / (W + 1))));
  const drops = dilated.map((_, f) => {
    let sum = 0,
      wsum = 0;
    for (let i = -W; i <= W; i++) {
      const k = hann[i + W];
      sum += k * dilated[clamp(f + i, 0, n)];
      wsum += k;
    }
    return sum / wsum;
  });
  // the bob, the drop and the list together must not throw the hips up and down: see calmHips
  const lag = Math.max(1, Math.round(fps * HIP_SPEED_WINDOW));
  const calm = calmHips(
    placed.map((p, f) => p.hipZ.map((z) => z - drops[f])),
    (HIP_VERTICAL_SPEED[plan.gait.kind] * lag) / fps,
    Math.max(1, Math.round((plan.stepTime * fps) / 2)),
    lag,
  );
  /** The pelvis brought down by what is planned for time t (between two frames: in proportion). */
  const lower = (pose: MotionPose, t: number): void => {
    const f = Math.min(n, Math.floor(t * fps + 1e-9)),
      u = clamp(t * fps - f, 0, 1),
      drop = (drops[f] + calm[f]) * (1 - u) + (u > 0 ? (drops[Math.min(n, f + 1)] + calm[Math.min(n, f + 1)]) * u : 0);
    if (drop > 0) pose.root = { q: pose.root.q, t: [pose.root.t[0], pose.root.t[1], pose.root.t[2] - drop] };
  };
  // the knee tracks over the foot, so it turns with the foot
  const solve = (pose: MotionPose, s: Side, x: Xform, position = x.t) => solveTwoBone(skel, pose, 'leg', s, { position, orientation: x.q, pole: kneePole(skel, s, x, axes) }, axes);
  // a planted foot whose ankle would pass its stance dorsiflexion rolls onto its ball instead (heel off): the
  // extra pitch is a continuous function of the leg's geometry, so the heel rises smoothly as the body passes.
  // Only the flexion the foot asks for counts: the eversion of a body passing obliquely grows with the roll
  const stand = (pose: MotionPose, s: Side, planted: FootState) => {
    let foot = planted,
      res = solve(pose, s, foot.xform),
      extra = 0;
    const ankle = axes.get(`foot.${s}`)!;
    const h: HeelOff = foot.heelOff ?? { flat: foot.xform, pitch: 0, full: 0, turn: 0 };
    // a foot that lands on its heel may use the ankle's whole range; the stance's own limit comes in as it comes flat
    const onHeel = foot.phase === 'heel-strike' && h.full !== 0 ? h.pitch / h.full : 0;
    const most = maxStanceFlex + (limitsFor(ankle).flex[1] - maxStanceFlex) * onHeel;
    for (let k = 0; k < EXTRA_ROLL_ITERATIONS; k++) {
      const over = ankleFlexFor(skel, pose, ankle, foot.xform.q) - most;
      if (over <= 0.05) break;
      extra += over;
      const pitch = h.pitch + extra * DEG;
      // a landing foot still on its heel comes down sooner; past flat it rolls onto the ball
      foot =
        pitch < 0
          ? { ...foot, xform: heelStrikeTransform(h, pivots[s], foot.placement.heading, pitch) }
          : { ...foot, xform: heelOffTransform(h, pivots[s], foot.placement.heading, pitch), phase: 'heel-off' };
      res = solve(pose, s, foot.xform);
    }
    // an ankle at a limit leaves the foot turned about the ankle, which would swing the loaded pivot off its place:
    // move the ankle instead, so the heel of a landing foot and the ball of any other planted foot stay
    if (res.orientationError > 0) {
      const pivot = foot.phase === 'heel-strike' ? pivots[s].heel : pivots[s].ball;
      const at = apply(foot.xform, pivot);
      let position = foot.xform.t;
      for (let k = 0; k < PIVOT_HOLD_ITERATIONS; k++) {
        const off = sub(at, apply(worldTransforms(skel, pose)[jointBone(skel, `foot.${s}`)], pivot));
        if (Math.hypot(off[0], off[1], off[2]) < 1e-5) break;
        position = add(position, off);
        res = solve(pose, s, foot.xform, position);
      }
    }
    return { foot, res, extra };
  };
  // where the planted foot of each step really is as it lifts and as it lands: the schedule, or beside it by what the
  // ankle's limits make of it. The swing leaves from the one and arrives at the other (below), so the foot does not
  // jump between its schedule and its place on the ground
  const planted = (t: number, s: Side): { scheduled: Xform; real: Xform } => {
    const { pose, feet } = place(t);
    lower(pose, t);
    stand(pose, s, feet[s]);
    return { scheduled: feet[s].xform, real: worldTransforms(skel, pose)[jointBone(skel, `foot.${s}`)] };
  };
  const ends = plan.steps.map((step) => ({ off: planted(step.lift - 1e-6, step.side), on: planted(step.land, step.side) }));
  const moved = (x: Xform, { scheduled, real }: { scheduled: Xform; real: Xform }, share: number): Xform =>
    share > 0 ? { q: qMul(qSlerp([1, 0, 0, 0], qMul(real.q, qConj(scheduled.q)), share), x.q), t: add(x.t, scale(sub(real.t, scheduled.t), share)) } : x;
  for (let f = 0; f <= n; f++) {
    const { t, g, r, pose, feet, sep } = placed[f];
    lower(pose, t);
    for (const s of ['L', 'R'] as const) {
      const st = feet[s].step !== null ? plan.steps[feet[s].step!] : null;
      if (!st) continue;
      const u = (t - st.lift) / (st.land - st.lift);
      const { off, on } = ends[st.index];
      feet[s] = { ...feet[s], xform: moved(moved(feet[s].xform, off, 1 - smootherstep(u / 0.3)), on, smoothstep(u)) };
      const w = worldTransforms(skel, pose);
      const hip = w[jointBone(skel, `thigh.${s}`)].t;
      const d = sub(feet[s].xform.t, hip);
      const l = Math.hypot(d[0], d[1], d[2]);
      const maxReach = reachOf(s, w);
      // out of reach: the foot is pulled in along the hip → foot line, eased over the last `softK` of the reach so the
      // knee straightens smoothly instead of stopping dead on the limit. A planted foot is never pulled in, so the
      // easing comes in after the lift and is gone at the landing
      const soft = softK * smootherstep(Math.min(u, 1 - u) / 0.25);
      const over = l - (maxReach - soft);
      const lim = over <= 0 ? l : maxReach - (soft > 1e-9 ? soft * Math.exp(-over / soft) : 0);
      if (lim < l) feet[s] = { ...feet[s], xform: { q: feet[s].xform.q, t: add(hip, scale(d, lim / l)) } };
    }
    // trunk counter-rotation and arm swing (each arm forward when the opposite foot is ahead)
    addJoint(skel, pose, axes.get('spine')!, { twist: 1.2 * g.pelvisRotation * sep });
    for (const s of ['L', 'R'] as const) {
      if (opts.holdArms?.includes(s)) continue;
      const fwdArm = (s === 'R' ? 1 : -1) * sep;
      addJoint(skel, pose, axes.get(`upperarm.${s}`)!, { flex: g.armSwing * fwdArm });
      addJoint(skel, pose, axes.get(`forearm.${s}`)!, { flex: (g.elbow[1] - g.elbow[0]) * clamp(fwdArm, 0, 1) });
    }
    const shortfall = { L: 0, R: 0 } as Record<Side, number>;
    for (const s of ['L', 'R'] as const) {
      const step = feet[s].step !== null ? plan.steps[feet[s].step!] : null;
      const u = step ? (t - step.lift) / (step.land - step.lift) : 1;
      let res,
        extra = 0;
      if (step) res = solve(pose, s, feet[s].xform);
      else ({ foot: feet[s], res, extra } = stand(pose, s, feet[s]));
      shortfall[s] = res.shortfall;
      // toes stay flat on the ground while the heel is up (the toe joint extends) and turn with the foot
      if (toesBone[s] < 0) continue;
      if (feet[s].phase === 'heel-off' || (step && u < TOE_RELEASE)) {
        const flat = footTransform(offsets[s], step ? step.from : feet[s].placement, floor);
        const turn = step ? stancePivot(step) : feet[s].heelOff ? turnAt(feet[s].heelOff!, feet[s].heelOff!.pitch + extra * DEG) : 0;
        const flatToes = qMul(turn !== 0 ? qMul(qHeading(turn), flat.q) : flat.q, skel.restLocal[toesBone[s]].q);
        const w = worldTransforms(skel, pose);
        const onFloor = toesOnFloor(flatToes, w[toesBone[s]].t, soles[s].local[4], floor);
        // in early swing the toes leave the ground: from flat back to the foot's own rest bend
        const q = step ? toesOnFloor(qSlerp(onFloor, w[toesBone[s]].q, smootherstep(u / TOE_RELEASE)), w[toesBone[s]].t, soles[s].local[4], floor) : onFloor;
        setBoneWorldRotation(skel, pose, w, toesBone[s], q);
      }
    }
    frames.push({ t, pose, feet, root: r, shortfall });
  }
  return frames;
}

/** Flat toes turned up by just as much as keeps their tip out of the floor: the toe joint comes down as the foot tilts over its ball. */
function toesOnFloor(q: Q, joint: V3, tip: V3, floor: number): Q {
  const r = qRotate(q, tip);
  const up = floor - joint[2];
  if (r[2] >= up) return q;
  const len = Math.hypot(r[0], r[1], r[2]);
  const angle = Math.asin(clamp(up / len, -1, 1)) - Math.asin(clamp(r[2] / len, -1, 1));
  return qMul(qAxisAngle(normalize([r[1], -r[0], 0]), angle), q);
}

/** Dorsiflexion (degrees) of the ankle that gives the foot a world rotation, before any limit. */
function ankleFlexFor(skel: Skeleton, pose: MotionPose, ankle: JointAxes, q: Q): number {
  const w = worldTransforms(skel, pose);
  w[ankle.bones[0]] = { q, t: w[ankle.bones[0]].t };
  return measureJoint(skel, w, ankle).flex;
}

/**
 * How much lower (metres, per frame) the hips have to be planned so that neither joint moves more than `maxRise` in
 * `lag` frames. The rise of the hips above their low envelope (the running minimum over ±half a step, averaged over half of
 * that, so it is never above them) is scaled by one factor for the whole plan, the largest that keeps the limit: the
 * curve keeps its shape, where a slope limit would cut corners into it, and both ends of the plan stay where they are.
 * What the envelope itself does is not limited: a plan stands at both ends, and its envelope follows whole steps.
 */
export function calmHips(hipZ: ReadonlyArray<readonly number[]>, maxRise: number, halfStep: number, lag = 1): number[] {
  const n = hipZ.length - 1;
  const mid = hipZ.map((z) => z.reduce((sum, v) => sum + v, 0) / z.length);
  const half = (f: number): number => Math.min(halfStep, f, n - f);
  const low = mid.map((_, f) => Math.min(...mid.slice(f - half(f), f + half(f) + 1)));
  const base = low.map((_, f) => {
    const w = Math.floor(half(f) / 2);
    let sum = 0,
      wsum = 0;
    for (let i = -w; i <= w; i++) {
      const k = 1 + Math.cos((Math.PI * i) / (w + 1));
      sum += k * low[f + i];
      wsum += k;
    }
    return sum / wsum;
  });
  let k = 1;
  for (let f = lag; f <= n; f++) {
    const rise = mid[f] - base[f] - (mid[f - lag] - base[f - lag]);
    for (let i = 0; i < hipZ[f].length; i++) {
      const rest = hipZ[f][i] - hipZ[f - lag][i] - rise;
      if (Math.abs(rest + rise) > maxRise && rise !== 0) k = Math.min(k, Math.max(0, ((rise > 0 ? maxRise : -maxRise) - rest) / rise));
    }
  }
  return mid.map((z, f) => (1 - k) * (z - base[f]));
}

const qForward = (h: number): V3 => [Math.sin(h), -Math.cos(h), 0];

function segLen(skel: Skeleton, w: readonly Xform[], a: CanonicalJoint, b: CanonicalJoint): number {
  const p = w[jointBone(skel, a)].t,
    q = w[jointBone(skel, b)].t;
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
