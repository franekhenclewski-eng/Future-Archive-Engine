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
import { DEG, add, clamp, dot, lerp3, normalize, qAxisAngle, qHeading, qMul, qRotate, qSlerp, scale, smootherstep, sub, wrapAngle, type V3, type Xform } from './math.js';
import { hasJoint, jointBone, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';
import { addJoint, jointAxes, measureJoint } from './anatomy.js';
import { solveTwoBone, rotateRootAbout, hipAxis, setBoneWorldRotation, kneePole } from './ik.js';
import { footOffsets, footTransform, leftOf, rotateAbout, type FootPlacement, type StanceParams } from './stance.js';
import type { FootSole } from './balance.js';

const G = 9.81;

export type GaitKind = 'walk' | 'run';

export interface GaitParams {
  kind: GaitKind;
  /** Froude number of the speed */
  froude: number;
  /** step length (heel strike to the other foot's heel strike) as a share of the leg length */
  stepRatio: number;
  /** share of a step both feet are on the ground (walk) or neither (run: negative) */
  doubleSupport: number;
  /** swing clearance of the foot, share of the leg length */
  clearance: number;
  /** heel-off and heel-strike pitch, degrees */
  toeOff: number;
  heelStrike: number;
  /** pelvis bob (vertical, peak to peak) and sway (lateral), share of the leg length */
  bob: number;
  sway: number;
  /** pelvis rotation about the vertical and list (drop on the swing side), degrees */
  pelvisRotation: number;
  pelvisList: number;
  /** arm swing at the shoulder (flexion, ±), elbow flexion range, degrees */
  armSwing: number;
  elbow: [number, number];
  /** largest heading change per walking step and per turn-in-place step, degrees */
  maxTurnWalking: number;
  maxTurnInPlace: number;
}

export const GAITS: Record<GaitKind, GaitParams> = {
  walk: {
    kind: 'walk',
    froude: 0.2,
    stepRatio: 0.72,
    doubleSupport: 0.22,
    clearance: 0.035,
    toeOff: 22,
    heelStrike: 14,
    bob: 0.03,
    sway: 0.028,
    pelvisRotation: 5,
    pelvisList: 3,
    armSwing: 14,
    elbow: [10, 30],
    maxTurnWalking: 20,
    maxTurnInPlace: 50,
  },
  run: {
    kind: 'run',
    froude: 0.6,
    stepRatio: 1.25,
    doubleSupport: -0.25,
    clearance: 0.1,
    toeOff: 30,
    heelStrike: 8,
    bob: 0.06,
    sway: 0.015,
    pelvisRotation: 8,
    pelvisList: 3,
    armSwing: 30,
    elbow: [70, 95],
    maxTurnWalking: 12,
    maxTurnInPlace: 50,
  },
};

/** The numeric gait parameters blended between a walk (pace 0) and `gait` (pace 1). */
export function blendGait(gait: GaitParams, pace: number): GaitParams {
  const w = GAITS.walk;
  if (pace >= 1 || gait === w) return gait;
  const k = clamp(pace, 0, 1);
  const mix = (a: number, b: number): number => a + (b - a) * k;
  return {
    ...gait,
    froude: mix(w.froude, gait.froude),
    stepRatio: mix(w.stepRatio, gait.stepRatio),
    doubleSupport: mix(w.doubleSupport, gait.doubleSupport),
    clearance: mix(w.clearance, gait.clearance),
    toeOff: mix(w.toeOff, gait.toeOff),
    heelStrike: mix(w.heelStrike, gait.heelStrike),
    bob: mix(w.bob, gait.bob),
    sway: mix(w.sway, gait.sway),
    pelvisRotation: mix(w.pelvisRotation, gait.pelvisRotation),
    pelvisList: mix(w.pelvisList, gait.pelvisList),
    armSwing: mix(w.armSwing, gait.armSwing),
    elbow: [mix(w.elbow[0], gait.elbow[0]), mix(w.elbow[1], gait.elbow[1])],
  };
}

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
  const swing = stepTime * (1 - gait.doubleSupport);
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
  const turnSwing = (() => {
    const gw = blendGait(gait, 0);
    return ((gw.stepRatio * L) / Math.sqrt(gw.froude * G * L)) * (1 - gw.doubleSupport) * 0.9;
  })();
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
      push(first, placementAt(c, h, first, half), 'turn', turnSwing, 0.08, 0);
      push(second, placementAt(c, h, second, half), 'turn', turnSwing, 0.12, 0);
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

/** Largest ankle dorsiflexion (degrees) a planted foot keeps flat; beyond it the heel rises about the ball. */
export const MAX_STANCE_DORSIFLEXION = 15;
/** a leg reaches at most this fraction of its hip → knee → ankle length, so the knee keeps a little bend */
export const LEG_REACH = 0.985;
/** a swinging foot beyond reach is pulled in with an exponential ease over the last this fraction of leg length */
export const SWING_REACH_SOFTNESS = 0.015;
/** the pelvis drop for reach is planned over ±this many seconds (running maximum, then a Hann average) */
export const PELVIS_DROP_WINDOW = 0.1;
/** the heel-off and heel-strike rolls take this long: at most `max` seconds, at most `ofStep` of the step time */
export const ROLL_WINDOW = { max: 0.18, ofStep: 0.35 } as const;
/** the toes leave the ground over this share of the swing, from flat back to the foot's own rest bend */
export const TOE_RELEASE = 0.5;
/** rolls onto the ball beyond the schedule when a planted ankle would pass its stance dorsiflexion */
export const EXTRA_ROLL_ITERATIONS = 4;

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
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    const g = blendGait(plan.gait, s.pace);
    const big = s.kind !== 'turn';
    // a stance shorter than two rolls (e.g. the first walking step right after turning in place) is shared between
    // the previous landing's roll and this heel-off: each gets half, and its pitch shrinks with its window, so the
    // heel never has to rise (or come down) faster than a full roll would make it
    const rollOff = Math.min(roll, i > 0 ? (s.lift - steps[i - 1].land) / 2 : s.lift);
    const rollOn = Math.min(roll, i + 1 < steps.length ? (steps[i + 1].lift - s.land) / 2 : Infinity);
    const offPitch = big && rollOff > 0 ? g.toeOff * DEG * (s.kind === 'start' ? 0.6 : 1) * Math.min(1, rollOff / roll) : 0;
    const onPitch = big && rollOn > 0 ? g.heelStrike * DEG * (s.kind === 'stop' ? 0.5 : 1) * Math.min(1, rollOn / roll) : 0;
    const fromX = footTransform(offsets[side], s.from, floor);
    const toX = footTransform(offsets[side], s.to, floor);
    const ballOf = (x: Xform) => apply(x, pivots[side].ball);
    const heelOf = (x: Xform) => apply(x, pivots[side].heel);
    const ballAxis = rollAxis(fromX, pivots[side].ballLine, s.from.heading);
    const heelAxis = rollAxis(toX, pivots[side].heelLine, s.to.heading);
    const offX = rotateAbout(fromX, ballOf(fromX), ballAxis, offPitch);
    const onX = rotateAbout(toX, heelOf(toX), heelAxis, -onPitch);
    if (t < s.lift - rollOff) {
      return { xform: footTransform(offsets[side], placement, floor), phase: 'flat', placement, step: null };
    }
    if (t < s.lift) {
      const u = smootherstep((t - (s.lift - rollOff)) / rollOff);
      return { xform: rotateAbout(fromX, ballOf(fromX), ballAxis, offPitch * u), phase: offPitch > 0 ? 'heel-off' : 'flat', placement: s.from, step: null };
    }
    if (t < s.land) {
      const u = (t - s.lift) / (s.land - s.lift);
      const e = smootherstep(u);
      const pos = lerp3(offX.t, onX.t, e);
      const clear = g.clearance * sp.legLength * (s.kind === 'turn' ? 0.6 : 1);
      pos[2] += clear * Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 1.5;
      return { xform: { q: qSlerp(offX.q, onX.q, e), t: pos }, phase: null, placement: s.to, step: s.index };
    }
    if (t < s.land + rollOn) {
      const u = smootherstep((t - s.land) / rollOn);
      return { xform: rotateAbout(toX, heelOf(toX), heelAxis, -onPitch * (1 - u)), phase: onPitch > 0 ? 'heel-strike' : 'flat', placement: s.to, step: null };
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
  /** step phase 0–1 of the swinging foot, and which foot swings (null in double support) */
  swing: { side: Side; u: number } | null;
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
 * Root (pelvis) trajectory: a clamped spline through the midpoints between the feet after each landing (and the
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
    // a run lands each foot only a little ahead of the pelvis (half the distance covered in stance), not half a step
    const next = plan.steps[s.index + 1];
    const gap = next ? next.lift - s.land : 0;
    if (gap < 0) {
      // the pelvis covers (1 + doubleSupport) of a step in stance; the foot lands half of that ahead of it
      const gk = blendGait(plan.gait, s.pace);
      const ahead = Math.max(0, (-gk.doubleSupport * gk.stepRatio * sp.legLength) / 2);
      m[0] += Math.sin(s.to.heading) * ahead;
      m[1] -= Math.cos(s.to.heading) * ahead;
    }
    keys.push({ t: s.land + Math.max(0, gap) / 2, v: m });
  }
  keys.push({ t: plan.duration, v: keys[keys.length - 1].v });
  // keys must be increasing in time
  for (let i = 1; i < keys.length; i++) if (keys[i].t <= keys[i - 1].t) keys[i].t = keys[i - 1].t + 1e-3;
  return (t: number): RootSample => {
    const [x, y, heading] = catmull(keys, t);
    let sway = 0,
      bob = 0;
    let swing: RootSample['swing'] = null;
    for (const s of plan.steps) {
      const g = blendGait(plan.gait, s.pace);
      if (t >= s.lift && t <= s.land) swing = { side: s.side, u: (t - s.lift) / (s.land - s.lift) };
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
        // reach lowers the pelvis further, see synthesizeLocomotion); a run is lowest at mid stance instead
        const bamp = g.bob * sp.legLength * (s.kind === 'turn' || s.kind === 'stop' ? 0.4 : s.kind === 'start' ? 0.7 : 1);
        // a walk is high at mid swing, a run low (the stance leg flexes): blended with the pace
        bob += (0.5 - 1.5 * (g.kind === 'walk' ? 0 : s.pace)) * bamp * Math.sin(Math.PI * u) ** 2;
      }
    }
    return { t, x, y, heading, bob, sway, swing };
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
  const root = rootTrajectory(plan, sp);
  const wb = worldTransforms(skel, opts.base);
  const baseHip = hipAxis(skel, wb).centre;
  // the base pose's pelvis relative to its own hip centre ground point and heading
  const baseLateral = hipAxis(skel, wb).lateral;
  const baseHeading = Math.atan2(baseLateral[1], baseLateral[0]);
  const toesBone = { L: hasJoint(skel, 'toes.L') ? jointBone(skel, 'toes.L') : -1, R: hasJoint(skel, 'toes.R') ? jointBone(skel, 'toes.R') : -1 };
  const frames: LocomotionFrame[] = [];
  // extra heel roll (degrees) the last stance frame of each foot needed beyond the schedule, carried into its swing
  const lastExtra = { L: 0, R: 0 } as Record<Side, number>;
  const n = Math.round(plan.duration * fps);
  // the knee keeps a little bend: a leg reaches at most this fraction of its hip → knee → ankle length
  const reachOf = (s: Side, w: readonly Xform[]): number => (segLen(skel, w, `thigh.${s}`, `shin.${s}`) + segLen(skel, w, `shin.${s}`, `foot.${s}`)) * LEG_REACH;
  const softK = SWING_REACH_SOFTNESS * sp.legLength;
  // pass 1: the pelvis placed on the root trajectory (sway, bob, rotation, list) and the scheduled feet, and how far
  // the pelvis would have to come down for each leg to reach its foot
  const placed = Array.from({ length: n + 1 }, (_, f) => {
    const t = f / fps;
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
    if (r.swing) {
      // list: the pelvis drops on the swinging side in single support
      const k = r.swing.side === 'L' ? 1 : -1;
      rotateRootAbout(pose, hc, qAxisAngle(fwd, -k * g.pelvisList * DEG * Math.sin(Math.PI * r.swing.u)));
    }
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
    return { t, g, r, pose, feet, fwd, sep, need };
  });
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
  for (let f = 0; f <= n; f++) {
    const { t, g, r, pose, feet, sep } = placed[f];
    const drop = drops[f];
    if (drop > 0) pose.root = { q: pose.root.q, t: [pose.root.t[0], pose.root.t[1], pose.root.t[2] - drop] };
    for (const s of ['L', 'R'] as const) {
      if (feet[s].step === null) continue;
      const w = worldTransforms(skel, pose);
      const hip = w[jointBone(skel, `thigh.${s}`)].t;
      const d = sub(feet[s].xform.t, hip);
      const l = Math.hypot(d[0], d[1], d[2]);
      const maxReach = reachOf(s, w);
      // out of reach: the foot is pulled in along the hip → foot line, eased over the last `softK` of the reach so the
      // knee straightens smoothly instead of stopping dead on the limit
      const lim = l > maxReach - softK ? maxReach - softK + softK * (1 - Math.exp(-(l - (maxReach - softK)) / softK)) : l;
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
      // early swing continues from the stance's last extra roll, fading it out
      if (step && lastExtra[s] > 0) {
        const fade = 1 - smootherstep(u / 0.3);
        if (fade > 0)
          feet[s] = { ...feet[s], xform: rotateAbout(feet[s].xform, apply(feet[s].xform, pivots[s].ball), rollAxis(feet[s].xform, pivots[s].ballLine, step.from.heading), lastExtra[s] * fade * DEG) };
      }
      // the knee tracks over the foot, so it turns with the foot through the swing
      const target = { position: feet[s].xform.t, orientation: feet[s].xform.q, pole: kneePole(skel, s, feet[s].xform, axes) };
      let res = solveTwoBone(skel, pose, 'leg', s, target, axes);
      // a planted foot whose ankle would pass its stance dorsiflexion rolls onto its ball instead (heel off): the
      // extra pitch is a continuous function of the leg's geometry, so the heel rises smoothly as the body passes
      if (feet[s].phase === 'flat' || feet[s].phase === 'heel-off') {
        // the solve clamps the ankle at its limit and reports the rest as orientation error: both count
        lastExtra[s] = 0;
        for (let k = 0; k < EXTRA_ROLL_ITERATIONS; k++) {
          const over = measureJoint(skel, worldTransforms(skel, pose), axes.get(`foot.${s}`)!).flex - MAX_STANCE_DORSIFLEXION + res.orientationError;
          if (over <= 0.05) break;
          lastExtra[s] += over;
          const ball = apply(feet[s].xform, pivots[s].ball);
          const rolled = rotateAbout(feet[s].xform, ball, rollAxis(feet[s].xform, pivots[s].ballLine, feet[s].placement.heading), over * DEG);
          feet[s] = { ...feet[s], xform: rolled, phase: 'heel-off' };
          res = solveTwoBone(skel, pose, 'leg', s, { ...target, position: rolled.t, orientation: rolled.q }, axes);
        }
      }
      shortfall[s] = res.shortfall;
      // toes stay flat on the ground while the heel is up (the toe joint extends)
      if (toesBone[s] >= 0 && (feet[s].phase === 'heel-off' || (step && u < TOE_RELEASE))) {
        const flat = footTransform(offsets[s], step ? step.from : feet[s].placement, floor);
        const flatToes = qMul(flat.q, skel.restLocal[toesBone[s]].q);
        const w = worldTransforms(skel, pose);
        // in early swing the toes leave the ground: from flat back to the foot's own rest bend
        const q = step ? qSlerp(flatToes, w[toesBone[s]].q, smootherstep(u / TOE_RELEASE)) : flatToes;
        setBoneWorldRotation(skel, pose, w, toesBone[s], q);
      }
    }
    frames.push({ t, pose, feet, root: r, shortfall });
  }
  return frames;
}

const qForward = (h: number): V3 => [Math.sin(h), -Math.cos(h), 0];

function segLen(skel: Skeleton, w: readonly Xform[], a: CanonicalJoint, b: CanonicalJoint): number {
  const p = w[jointBone(skel, a)].t,
    q = w[jointBone(skel, b)].t;
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
