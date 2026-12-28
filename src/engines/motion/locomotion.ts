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
import {
  DEG,
  add,
  clamp,
  dist,
  dot,
  lerp3,
  normalize,
  qAxisAngle,
  qConj,
  qHeading,
  qMul,
  qRotate,
  qSlerp,
  scale,
  smootherstep,
  smoothstep,
  sub,
  wrapAngle,
  type Q,
  type V3,
  type Xform,
} from './math.js';
import { clonePose, hasJoint, jointBone, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';
import { addJoint, jointAxes, limitsFor, measureJoint, type JointAxes } from './anatomy.js';
import { solveTwoBone, rotateRootAbout, hipAxis, setBoneWorldRotation, kneePole } from './ik.js';
import { STANDING_KNEE, footOffsets, footTransform, leftOf, legSpan, rotateAbout, type FootPlacement, type StanceParams } from './stance.js';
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
 * pace leave the ground with the foot 34–72° (median 56) down at the toes, the shared walk at 22°, which made the heel
 * come down again before the lift and the knee straighten under it. Its toes are a degree higher at the landing than the
 * shared 14° (theirs 12.8–29.2°, median 22.9), because its foot goes flat sooner. Its run is its own: the shared run
 * steps 1.25 leg lengths, 115–130 steps a minute at 2.2–2.4 m/s; its stance is long, its feet leave the ground nearly
 * flat and its flight is short. These values keep cadence, flight, landing place and pelvis range inside what 31 runners
 * do at 2.5 m/s, and hip, knee and stance knee not above any of them. Walkers: Fukuchi, Fukuchi and Duarte (2018), PeerJ
 * 6:e4640; runners: the same authors (2017), PeerJ 5:e3298; both with their data sets (docs/motion/README.md,
 * "Locomotion", "The run").
 */
export const GAITS: Record<gaitParams.GaitKind, GaitParams> = {
  walk: { ...gaitParams.GAITS.walk, heelStrike: 15, toeOff: 45 },
  run: { ...gaitParams.GAITS.run, stepRatio: 0.92, doubleSupport: -0.35, toeOff: 50, heelStrike: 20, bob: 0.09 },
};
/** The parameters of a step at `pace` (Footstep.pace): a run starts and stops through the shared walk, a walk is itself throughout. */
export const blendGait = (gait: GaitParams, pace: number): GaitParams => (gait.kind === 'walk' ? gait : gaitParams.blendGait(gait, pace));
/** The share of its stance a run covers before the pelvis is over the foot (the same runners: 0.25–0.35, median 0.31). */
export const RUN_LANDING_AHEAD = 0.31;
/**
 * Between two stances of a run the hips rise above their standing height by this share of what they sink into a stance
 * (`bob`), or into the shallower of two. Without it they changed less in a frame than those of the calmest of the same
 * runners (27.1 mm in 1/30 s).
 */
export const RUN_FLIGHT_RISE = 0.35;
/** Dorsiflexion (degrees) of a planted ankle past which a runner's heel rises (the same runners reach 18–29). */
export const RUN_STANCE_DORSIFLEXION = 20;
/**
 * A run whose way leaves the body's heading by more than this (degrees) starts with a turn in place, as a walk does from
 * WALK_LEGS.turnFirst on: its standing foot is pushed off further, so the inner edge of its sole (e2e-03) goes deeper into
 * the floor the further off the way is. It is 4.3 mm in on a run straight ahead; from 23° on it was up to 5.1 mm, at 46° 5.7.
 */
export const RUN_TURN_FIRST = 20;
/** The heel of a runner begins to rise this much (degrees) before that, so that it does not leave the ground at once at full speed. */
export const RUN_HEEL_SOFTNESS = 5;
/**
 * A runner's foot rolls over its flat position gently: within about this much (degrees) of flat it turns more slowly. The
 * foot came flat and its heel rose within one sample, which stopped the tip of the toes at once (2.6 mm at 240 frames/s).
 */
export const RUN_FLAT_SOFTNESS = 1;

/**
 * How much longer than ROLL_WINDOW the heel of a gait takes to rise to its toe-off pitch: the higher heel of this
 * engine's walk rises over the second half of the stance, as people's does, no faster a frame than the shared 22° did.
 */
export const HEEL_RISE = { walk: 1.7, run: 1 } as const;
/**
 * How the legs of a walk carry the body, against 42 people walking at their own pace (docs/motion/README.md,
 * "Locomotion"): lengths as shares of the leg, times as shares of a step. The planted leg is as straight as in standing
 * (stance.ts STANDING_KNEE) and straightens on after the middle of its step; the hips are as high as that lets them be.
 */
export const WALK_LEGS = {
  /** a way that leaves the body's heading by more than this (degrees) starts with a turn in place (a run: RUN_TURN_FIRST):
   * the ankle of the foot the body passes sideways over is at the end of its range from here on, and one edge of the sole
   * goes under the floor (e2e-03, 7 mm at 49°) */
  turnFirst: 41,
  /** the farthest a step sets its foot across the one it stands on, share of the leg. Beyond 0.2 the body is further to the
   * side of the landed foot than its ankle leans: the foot came down on one edge and settled by 1 to 4 mm as the body came
   * over it */
  across: 0.16,
  /** the shortest step of the 42 walkers: a shorter one (after a turn in place) lifts and lands with less pitch in proportion */
  shortestStep: 0.664,
  /** the heel rises with this power of the time, so it is low as the other foot lands (theirs 4–20° up) and rises on through the lift */
  heelRisePower: 3,
  /** a heel still rising at the lift goes on rising, slower with this power of the rest of the swing: its highest comes at 1/(1 + n) of it */
  heelFollowing: 4,
  /** a straight standing leg rolls onto its ball from this dorsiflexion (degrees) on, a bent one only from `dorsiflexion`
   * on (theirs reach 14, 95 % of them at most 18.9): at one limit for both, the hips coming down before a long step folded
   * the knee over a heel that rose with it, 32° deep and out again within two frames. At 18° the heel still rose and came
   * down again by 2 mm on the longest steps */
  rollFrom: 12,
  dorsiflexion: 18.9,
  /** the foot is flat this share of a step after its landing, half way at 0.09 as theirs (which has 8 % of its pitch left at
   * 0.2): a slower one shortens the leg under the advancing hips, and the knee folds up to 14.9° in a frame (theirs 12.2°);
   * at 0.2 it still popped as the longest steps of a short leg landed */
  footFlat: 0.18,
  /** the front knee gives after the landing: the hips are lowest `at` this time after it, `drop` lower (theirs 0.08–0.18) */
  loading: { at: 0.14, drop: 0.007 },
  /** knee (degrees) of the planted leg from `by` this time after its landing on (their least 2.5, at most 18): it
   * straightens `from` there, so the leg is longest past its foot and the hips are highest at 0.59–0.71 of the step, as theirs */
  straightening: { knee: 5, from: 0.35, by: 0.7 },
  /** how far the hips are behind the place where both legs let them be equally high as a foot lands, share of the step */
  behind: 0.012,
  /** the hips rise this fast at most from one walking step to the next, share of √(g · leg) (HIP_VERTICAL_SPEED at the ends) */
  rise: 0.033,
  /** a foot that swings out of reach comes back to its landing place with this acceleration at most, m/s² (of a run too) */
  landing: 3,
  /** SWING_REACH_SOFTNESS of a walk: the knee stops straightening at the end of a swing over a longer way */
  swingSoftness: 0.04,
  /** TOE_RELEASE of a walk: toes bent by its higher heel straighten over a longer share of the swing, as slowly as before */
  toeRelease: 0.65,
} as const;
/** Samples a second of the plan of the hips' height, whatever the frame rate of the track. */
export const HIP_PLAN_RATE = 120;
/**
 * A planted foot whose next step leaves at an angle to it turns about its ball as the heel rises, toward that step, by
 * at most this much (degrees). The whole turn is reached with a heel rise of STANCE_PIVOT_PITCH degrees, or with the
 * scheduled one if that is less. A walking foot that turns later than that tips onto the outer edge of its sole first: at
 * 33° a single longest step 41° off the heading (two steps now) put that edge of e2e-03 5.6 mm under the floor. The heel
 * of a run rises twice as fast, so it turns over more of the rise: at 26° the heel jumped 3.4 mm between two samples of
 * 1/240 s.
 */
export const MAX_STANCE_PIVOT = 45;
export const STANCE_PIVOT_PITCH = { walk: 26, run: 33 } as const;
/** solves at most this many times to put the loaded pivot of a planted foot back where the clamped ankle moved it from */
export const PIVOT_HOLD_ITERATIONS = 8;
/**
 * Neither hip joint falls or rises faster than this (m/s) in the plan of a walk and of a run. A walk needs its rise at the
 * ends: at 0.19 the hips are not up again as the closing foot of a walk of the longest steps lands, on a knee bent 15.6°
 * (e2e-02), at the end of the walkers' range; at 0.25 it is 13.2°.
 */
export const HIP_VERTICAL_SPEED = { walk: { fall: 0.35, rise: 0.25 }, run: { fall: 1.2, rise: 1.2 } } as const;
/** The time (s) the plan of the hips takes to go from falling to rising at those speeds. */
export const HIP_TURN = PELVIS_DROP_WINDOW;
/**
 * How sharply (m/s²) the hips turn from rising to falling at most. Those of the runners (RUN_LANDING_AHEAD), as a smooth
 * wave of their height and cadence, turn at 8–22; without a bound the hips of a run lost up to 0.9 m/s of their speed at once.
 */
export const HIP_CREST = 20;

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
    if ((['L', 'R'] as const).every((s) => Math.abs(wrapAngle(target - feet[s].heading)) < 8 * DEG)) return;
    const n = Math.max(1, Math.ceil(Math.abs(total) / (gait.maxTurnInPlace * DEG)));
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
    if (Math.abs(wrapAngle(pathHeading - heading())) > (gait.kind === 'walk' ? WALK_LEGS.turnFirst : RUN_TURN_FIRST) * DEG) turnInPlace(pathHeading);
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
    // lead with the foot on the outside of the coming turn so the first stride opens toward it; default left
    const lead: Side = wrapAngle(goal.heading - along) < -10 * DEG ? 'R' : 'L';
    // the last two steps turn to the goal's heading, or the last three where that gets there; what is left is turned in place
    const last = Math.ceil(Math.abs(wrapAngle(goal.heading - along)) / (gait.maxTurnWalking * DEG) - 1e-9) === 3 ? 3 : 2;
    /** Where m steps set the feet down: they cover D, the remainder spread over them in proportion to their lengths. */
    const landings = (m: number): Array<{ side: Side; to: FootPlacement; pace: number }> => {
      const fit = D / total(m);
      let h = heading(),
        u = 0;
      return Array.from({ length: m }, (_, i) => {
        // ease the heading toward the path, and over the last steps toward the goal heading
        const want = i >= m - last ? goal.heading : along;
        h += clamp(wrapAngle(want - h), -gait.maxTurnWalking * DEG, gait.maxTurnWalking * DEG);
        const side: Side = (i % 2 === 0) === (lead === 'L') ? 'L' : 'R',
          pace = paceOf(i + 1, m);
        u += lenOf(pace) * fit;
        return { side, to: placementAt([cs[0] + dir[0] * u, cs[1] + dir[1] * u], h, side, half), pace };
      });
    };
    // feet turned out of the path are apart along it too: a walk takes one step more where one of its steps would be longer
    // than the longest of the gait (at 40° it was 0.87 of the leg instead of 0.72, the hips came down further for it, and
    // the closing foot landed on a knee of 24°), or would cross the other foot by more than WALK_LEGS.across
    const tooFar = (m: number): boolean => {
      let from = feet[lead === 'L' ? 'R' : 'L'];
      return landings(m).some(({ side, to }) => {
        const [dx, dy] = [to.x - from.x, to.y - from.y];
        const [lx, ly] = leftOf(to.heading);
        from = to;
        return dx * dir[0] + dy * dir[1] > stepLength + 1e-9 || (dx * lx + dy * ly) * (side === 'L' ? -1 : 1) > WALK_LEGS.across * L;
      });
    };
    while (!ramped && D / n > stepLength / 2 && tooFar(n)) n++;
    landings(n).forEach(({ side, to, pace }, i) => {
      const gk = blendGait(gait, pace);
      const tk = (gk.stepRatio * L) / Math.sqrt(gk.froude * G * L);
      const swk = tk * (1 - gk.doubleSupport),
        dsk = tk * gk.doubleSupport;
      // the first step is half a stride's travel for the foot (it starts beside the other)
      push(side, to, i === 0 ? 'start' : 'step', i === 0 ? swk * 0.85 : swk, i === n - 1 ? Math.max(dsk, 0.1) : dsk, pace);
    });
    // closing step: the trailing foot beside the leading one
    const gw = blendGait(gait, 0);
    const tw = (gw.stepRatio * L) / Math.sqrt(gw.froude * G * L);
    // it turns to the goal's heading, not to the middle between the feet it closes: that left the body up to 8° off its goal
    const { side: front, to } = steps[steps.length - 1];
    const facing = to.heading + clamp(wrapAngle(goal.heading - to.heading), -gait.maxTurnWalking * DEG, gait.maxTurnWalking * DEG);
    const side: Side = front === 'L' ? 'R' : 'L';
    push(side, placementAt([gx, gy], facing, side, half), 'stop', tw * (1 - gw.doubleSupport) * 0.85, 0.25, 0);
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
  /** radians: the pitch by which the whole turn is made */
  turned: number;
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

/** How far (radians) a foot has turned on its ball at a heel rise of `pitch` radians. The turn begins and ends gently: in
 * proportion to the pitch it stopped dead, from 447° a second to none between two samples of 1/240 s. */
const turnAt = (h: HeelOff, pitch: number): number => (h.turn !== 0 && h.turned > 0 ? h.turn * smoothstep(pitch / h.turned) : 0);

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
  const window = Math.min(ROLL_WINDOW.max, plan.stepTime * ROLL_WINDOW.ofStep);
  const roll = plan.gait.kind === 'walk' ? WALK_LEGS.footFlat * plan.stepTime : window;
  const rise = window * HEEL_RISE[plan.gait.kind];
  const walks = plan.gait.kind === 'walk';
  // a foot rolls less at both ends of a step shorter than the walkers' (a start or a closing step is half a stride)
  const farOf = (s: Footstep): number => (walks ? Math.min(1, Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y) / (WALK_LEGS.shortestStep * sp.legLength * (s.kind === 'step' ? 2 : 1))) : 1);
  /** the heel before a step rises over the time `rollOff`, to `offPitch` at the lift; the foot turns on its ball by `turn`, at a pitch of `turned` */
  const pushOff = (i: number): { rollOff: number; offPitch: number; turn: number; turned: number } => {
    const s = steps[i];
    // a stance shorter than two rolls (e.g. the first walking step right after turning in place) is shared between
    // the previous landing's roll and this heel-off: each gets half, and its pitch shrinks with its window, so the
    // heel never has to rise (or come down) faster than a full roll would make it. The heel of a walk shrinks with the
    // square of it, so it rises more slowly the shorter its window: on a straight leg a heel that comes up at the full
    // pace folds the knee 16° in 1/30 s. The heel of a foot that starts a walk out of a turn in place rises over at most
    // twice the time since the other foot landed: it was 6° up as that foot landed, on a knee bent past any walker's
    const before = plan.steps[s.index - 1];
    const sinceTurn = s.kind === 'start' && before?.kind === 'turn' ? 2 * (s.lift - before.land) : Infinity;
    const rollOff = Math.min(rise, i > 0 ? (s.lift - steps[i - 1].land) / 2 : s.lift, sinceTurn);
    const offPitch = s.kind !== 'turn' && rollOff > 0 ? blendGait(plan.gait, s.pace).toeOff * DEG * farOf(s) * (s.kind === 'start' ? 0.6 : 1) * Math.min(1, rollOff / rise) ** (walks ? 2 : 1) : 0;
    return { rollOff, offPitch, turn: stancePivot(s), turned: Math.min(offPitch, STANCE_PIVOT_PITCH[plan.gait.kind] * DEG) };
  };
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    const g = blendGait(plan.gait, s.pace);
    const { rollOff, offPitch, turn, turned } = pushOff(i);
    const rollOn = s.kind !== 'turn' ? Math.min(roll, i + 1 < steps.length ? (steps[i + 1].lift - s.land) / 2 : Infinity) : 0;
    const onPitch = rollOn > 0 ? g.heelStrike * DEG * farOf(s) * (s.kind === 'stop' ? 0.4 : 1) * Math.min(1, rollOn / roll) : 0;
    const fromX = footTransform(offsets[side], s.from, floor);
    const toX = footTransform(offsets[side], s.to, floor);
    const heelOf = (x: Xform) => apply(x, pivots[side].heel);
    const heelAxis = rollAxis(toX, pivots[side].heelLine, s.to.heading);
    const heelOff = (pitch: number): HeelOff => ({ flat: fromX, pitch, full: offPitch, turn, turned });
    const offX = heelOffTransform(heelOff(offPitch), pivots[side], s.from.heading, offPitch);
    const onX = rotateAbout(toX, heelOf(toX), heelAxis, -onPitch);
    if (t < s.lift - rollOff) {
      return { xform: footTransform(offsets[side], placement, floor), phase: 'flat', placement, step: null, heelOff: heelOff(0) };
    }
    if (t < s.lift) {
      const u = (t - (s.lift - rollOff)) / rollOff;
      const h = heelOff(offPitch * (plan.gait.kind === 'walk' ? u ** WALK_LEGS.heelRisePower : smootherstep(u)));
      return { xform: heelOffTransform(h, pivots[side], s.from.heading, h.pitch), phase: offPitch > 0 ? 'heel-off' : 'flat', placement: s.from, step: null, heelOff: h };
    }
    if (t < s.land) {
      const u = (t - s.lift) / (s.land - s.lift);
      // smoothstep: the foot's top speed is 1.5 times its mean. People's is 1.41 (95 % of 160 captured swings under 1.53,
      // docs/motion/README.md); smootherstep reaches 1.875 and threw the knee straight at the end of the swing
      const e = smoothstep(u);
      const pos = lerp3(offX.t, onX.t, e);
      const clear = g.clearance * sp.legLength * (s.kind === 'turn' ? 0.6 : 1);
      // the clearance peaks early (at 0.37 of the swing), as the ankle does (0.2), so the foot does not drop late. A foot
      // that leaves the ground flat leaves it more slowly: its knee is still nearly straight. So does every foot of a
      // walk, whose heel goes on rising by itself (below), and most of all a foot that turns in place, which also hangs
      // from a leg bent least: its knee opened and closed again within three frames
      const risen = offPitch / (g.toeOff * DEG);
      pos[2] += clear * Math.sin(Math.PI * u ** (1 - 0.3 * risen)) ** (s.kind === 'turn' ? 4 : plan.gait.kind === 'walk' ? 2 : 2 - 0.5 * risen);
      const x = { q: qSlerp(offX.q, onX.q, e), t: pos };
      // the heel of a walking foot is still rising as it lifts: it goes on turning about its ball and comes to rest
      const more = plan.gait.kind === 'walk' && rollOff > 0 ? ((offPitch * WALK_LEGS.heelRisePower) / rollOff) * (s.land - s.lift) * u * (1 - u) ** WALK_LEGS.heelFollowing : 0;
      return { xform: more > 0 ? rotateAbout(x, apply(x, pivots[side].ball), rollAxis(x, pivots[side].ballLine, s.from.heading), more) : x, phase: null, placement: s.to, step: s.index };
    }
    if (t < s.land + rollOn) {
      const u = (plan.gait.kind === 'walk' ? smoothstep : smootherstep)((t - s.land) / rollOn);
      const pitch = -onPitch * (1 - u);
      // the heel of a runner may be up before this roll is over (runStances): the foot turns on its ball from there on, not at
      // once when the roll ends (the heel jumped 31 mm)
      const next = i + 1 < steps.length ? pushOff(i + 1) : { turn: 0, turned: 0 };
      return {
        xform: rotateAbout(toX, heelOf(toX), heelAxis, pitch),
        phase: onPitch > 0 ? 'heel-strike' : 'flat',
        placement: s.to,
        step: null,
        heelOff: { flat: toX, pitch, full: -onPitch, turn: next.turn, turned: next.turned },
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
 * start), moved by `shift` (metres, per step), so the body travels at the gait's speed and starts and stops with zero
 * velocity; sway toward the stance foot in single support; bob lowest in double support.
 */
export function rootTrajectory(plan: FootstepPlan, sp: StanceParams, shift: ReadonlyArray<readonly [number, number]> = []): (t: number) => RootSample {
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
    const next = plan.steps[s.index + 1];
    if (shift[s.index]) {
      m[0] += shift[s.index][0];
      m[1] += shift[s.index][1];
    }
    // a run lands each foot only a little ahead of the pelvis (RUN_LANDING_AHEAD)
    if (plan.gait.kind === 'run' && next && next.lift < s.land) {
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
  // the middle of the stance after each landing, and how far a run sinks there (zero for a walk). A foot that turns on the
  // spot next has stopped, like one that takes no step any more: with the middle of its long stance the last two dips of a
  // run that ends with a turn fell on one moment, and the hips came up 16 mm between two samples
  const dips = plan.steps.map((s) => {
    const next = plan.steps.find((q) => q.index > s.index && q.side === s.side);
    return { t: next && next.kind !== 'turn' ? (s.land + next.lift) / 2 : s.land + plan.stepTime / 2, depth: runPace(s) * blendGait(plan.gait, s.pace).bob * sp.legLength };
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
    // consecutive dips follow one another instead of adding up to a constant. Both end at the same height there, the rise of
    // the shallower one: each at that of its own depth the hips jumped 8 mm where the pace changes
    for (let i = 0; i < dips.length; i++) {
      const d = dips[i];
      const [near, far] = t < d.t ? [dips[i - 1], dips[i + 1]] : [dips[i + 1], dips[i - 1]];
      const u = Math.abs(t - d.t) / (near || far ? Math.abs((near ?? far).t - d.t) : plan.stepTime);
      const crest = RUN_FLIGHT_RISE * Math.min(d.depth, near?.depth ?? 0);
      if (u < 0.5) bob += crest * Math.sin(Math.PI * u) ** 2 - d.depth * Math.cos(Math.PI * u) ** 2;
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
  const maxStanceFlex = plan.gait.kind === 'run' ? RUN_STANCE_DORSIFLEXION : WALK_LEGS.dorsiflexion;
  let root = rootTrajectory(plan, sp);
  const wb = worldTransforms(skel, opts.base);
  const baseHip = hipAxis(skel, wb).centre;
  // the base pose's pelvis relative to its own hip centre ground point and heading
  const baseLateral = hipAxis(skel, wb).lateral;
  const baseHeading = Math.atan2(baseLateral[1], baseLateral[0]);
  const toesBone = { L: hasJoint(skel, 'toes.L') ? jointBone(skel, 'toes.L') : -1, R: hasJoint(skel, 'toes.R') ? jointBone(skel, 'toes.R') : -1 };
  const frames: LocomotionFrame[] = [];
  const n = Math.round(plan.duration * fps);
  // how far a leg reaches: a walk stands on soft knees (STANDING_KNEE), a run on more bent ones (LEG_REACH), into which
  // the body goes before the first foot lifts and out of which it comes after the last one has landed
  const firstLift = plan.steps[0]?.lift ?? 0,
    lastLand = plan.steps[plan.steps.length - 1]?.land ?? 0;
  const reachOf = (s: Side, w: readonly Xform[], t: number, knee: number = STANDING_KNEE): number => {
    const thigh = segLen(skel, w, `thigh.${s}`, `shin.${s}`),
      shank = segLen(skel, w, `shin.${s}`, `foot.${s}`);
    const standing = legSpan(thigh, shank, knee);
    if (plan.gait.kind === 'walk') return standing;
    const k = smoothstep(t / firstLift) * smoothstep((plan.duration - t) / (plan.duration - lastLand));
    return standing + ((thigh + shank) * LEG_REACH - standing) * k;
  };
  /** the knee (degrees) of a leg that carries a walk at time t (WALK_LEGS.straightening), from one walking step to the next */
  const plantedKnee = (s: Side, t: number): number => {
    const on = plan.steps.filter((q) => q.side === s && q.land <= t).pop();
    const next = on && plan.steps[on.index + 1];
    if (plan.gait.kind !== 'walk' || !next || on.kind === 'turn' || on.kind === 'stop' || next.kind === 'turn') return STANDING_KNEE;
    const { knee, from, by } = WALK_LEGS.straightening;
    return STANDING_KNEE + (knee - STANDING_KNEE) * smoothstep(((t - on.land) / (next.land - on.land) - from) / (by - from));
  };
  // the knee tracks over the foot, so it turns with the foot
  const solve = (pose: MotionPose, s: Side, x: Xform, position = x.t) => solveTwoBone(skel, pose, 'leg', s, { position, orientation: x.q, pole: kneePole(skel, s, x, axes) }, axes);
  /** how far a solved leg leaves the loaded pivot of its foot (the heel of a landing foot, else the ball) off its place */
  const slip = (pose: MotionPose, s: Side, foot: FootState): V3 => {
    const pivot = foot.phase === 'heel-strike' ? pivots[s].heel : pivots[s].ball;
    return sub(apply(foot.xform, pivot), apply(worldTransforms(skel, pose)[jointBone(skel, `foot.${s}`)], pivot));
  };
  const isSmall = (d: V3): boolean => Math.hypot(d[0], d[1], d[2]) < 1e-5;
  const softK = (plan.gait.kind === 'walk' ? WALK_LEGS.swingSoftness : SWING_REACH_SOFTNESS) * sp.legLength;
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
    // how far the hips have to come down for each leg to reach its foot. A swinging foot counts only near its landing:
    // the pelvis does not sink to chase a foot in the air, which is pulled in instead
    const wH = worldTransforms(skel, pose);
    let need = 0;
    for (const s of SIDES) {
      const hip = wH[jointBone(skel, `thigh.${s}`)].t;
      const reach = reachOf(s, wH, t, feet[s].step === null ? plantedKnee(s, t) : STANDING_KNEE);
      const drop = (a: V3): number => hip[2] - a[2] - Math.sqrt(Math.max(0, reach * reach - (hip[0] - a[0]) ** 2 - (hip[1] - a[1]) ** 2));
      const st = feet[s].step !== null ? plan.steps[feet[s].step!] : null;
      let ankleAt = feet[s].xform.t;
      if (plan.gait.kind === 'walk' && !st) {
        // the leg as straight as it stands, with the hips above an ankle at `a`
        const straight = (a: V3) => {
          const p = clonePose(pose);
          p.root.t = sub(p.root.t, [0, 0, drop(a)]);
          return { p, res: solve(p, s, feet[s].xform, a) };
        };
        let leg = straight(ankleAt);
        // the heel of a walk is up as far as a straight leg needs it: without this the hips, planned for a flat foot,
        // are too low once the ankle's limit lifts the heel, and the knee folds. The schedule takes over from that need as
        // a smooth maximum of the two (of the fourth order): at a plain one the heel rose six times as fast from one
        // sample to the next, and the knee of the standing leg folded 13.5° in the frame after 0.3°
        const h = feet[s].heelOff;
        if (h && h.pitch >= 0 && h.full > 0) {
          const roll = (pitch: number): void => {
            feet[s] = { ...feet[s], xform: heelOffTransform(h, pivots[s], feet[s].placement.heading, pitch), phase: 'heel-off', heelOff: { ...h, pitch } };
            leg = straight((ankleAt = feet[s].xform.t));
          };
          if (h.pitch > 0) roll(0);
          let needed = 0;
          for (let k = 0; k < EXTRA_ROLL_ITERATIONS; k++) {
            const over = ankleFlexFor(skel, leg.p, axes.get(`foot.${s}`)!, feet[s].xform.q) - WALK_LEGS.rollFrom;
            if (over <= 0.05) break;
            roll((needed += over * DEG));
          }
          if (h.pitch > 0) roll(Math.sqrt(Math.sqrt(needed ** 4 + h.pitch ** 4)));
        }
        // an ankle at a limit is moved to keep the pivot of the foot in its place (`stand`): the leg has to reach that far
        for (let k = 0; k < PIVOT_HOLD_ITERATIONS && leg.res.orientationError > 0; k++) {
          const off = slip(leg.p, s, feet[s]);
          if (isSmall(off)) break;
          leg = straight((ankleAt = add(ankleAt, off)));
        }
      }
      need = Math.max(need, drop(ankleAt) - (st ? WALK_LEGS.landing * (st.land - t) ** 2 : 0));
    }
    return { t, g, r, pose, feet, fwd, sep, need, hipZ: SIDES.map((s) => wH[jointBone(skel, `thigh.${s}`)].t[2]) };
  };
  // the hips of a walk as a foot lands: between the feet where both legs let them be equally high, so neither knee is
  // bent for the other leg's sake, or a little behind it (WALK_LEGS.behind)
  if (plan.gait.kind === 'walk')
    root = rootTrajectory(
      plan,
      sp,
      plan.steps.map((step) => {
        if (step.kind === 'turn' || step.kind === 'stop') return [0, 0];
        const { pose, feet } = place(step.land);
        const w = worldTransforms(skel, pose);
        const rear: Side = step.side === 'L' ? 'R' : 'L';
        const d = sub(feet[step.side].xform.t, feet[rear].xform.t),
          l = Math.hypot(d[0], d[1]);
        const legs = [step.side, rear].map((s) => ({ h: sub(w[jointBone(skel, `thigh.${s}`)].t, feet[s].xform.t), reach: reachOf(s, w, step.land, plantedKnee(s, step.land)) }));
        // the height the leg leaves the hips with the hips moved by x towards the front foot
        const room = ({ h, reach }: (typeof legs)[number], x: number): number => Math.sqrt(Math.max(0, reach * reach - (h[0] + (d[0] / l) * x) ** 2 - (h[1] + (d[1] / l) * x) ** 2)) - h[2];
        let lo = -l / 2,
          hi = l / 2;
        for (let k = 0; k < 30; k++) {
          const x = (lo + hi) / 2;
          if (room(legs[1], x) > room(legs[0], x)) lo = x;
          else hi = x;
        }
        if (step.kind === 'step') lo -= WALK_LEGS.behind * l;
        return [(d[0] / l) * lo, (d[1] / l) * lo];
      }),
    );
  const placed = Array.from({ length: n + 1 }, (_, f) => place(f / fps));
  // the height of the hips over the whole plan: as high as the legs let them be, never faster than HIP_VERTICAL_SPEED,
  // turning from falling to rising within HIP_TURN (hipHeights). It has its own grid and the lifts and landings
  // themselves, so it is the same at every frame rate
  const planned = Array.from({ length: Math.ceil(plan.duration * HIP_PLAN_RATE) + 1 }, (_, i) => place(i / HIP_PLAN_RATE));
  const midZ = (p: { hipZ: number[] }): number => (p.hipZ[0] + p.hipZ[1]) / 2;
  const middle = planned.map(midZ);
  // what the list moves one hip joint against the middle of the two counts towards the joint's speed
  const listing = Math.max(...planned.slice(1).map((p, i) => Math.abs(p.hipZ[0] - middle[i + 1] - planned[i].hipZ[0] + middle[i])));
  const speed = HIP_VERTICAL_SPEED[plan.gait.kind];
  const lowest = WALK_LEGS.loading.at * plan.stepTime * HIP_PLAN_RATE;
  // a leg stretches fast at the end of its stance: hips that let it pass its reach between two samples of the grid had
  // the lifted foot pulled back in at once
  const lifts = plan.steps.map((q) => place(q.lift - 1e-6)).map((p) => ({ at: p.t * HIP_PLAN_RATE, top: midZ(p) - p.need }));
  const landings = plan.steps
    .map((q) => ({ p: place(q.land), walking: plan.gait.kind === 'walk' && q.kind !== 'turn' }))
    .map(({ p, walking }) => ({ at: p.t * HIP_PLAN_RATE, top: midZ(p) - p.need, ...(walking ? { lowest, drop: WALK_LEGS.loading.drop * sp.legLength } : {}) }));
  // from one walking step to the next the hips rise no faster than people's, so they crest where theirs do; at the ends
  // of a walk they have further to go
  const rise = speed.rise / HIP_PLAN_RATE - listing,
    calm = Math.min(rise, (WALK_LEGS.rise * Math.sqrt(G * sp.legLength)) / HIP_PLAN_RATE);
  const walkingOn = (at: number): boolean => {
    const on = plan.steps.filter((q) => q.land * HIP_PLAN_RATE <= at + 1e-9).pop(),
      next = on && plan.steps[on.index + 1];
    return plan.gait.kind === 'walk' && next?.kind === 'step' && on!.kind !== 'turn' && at <= ((on!.land + next.land) / 2) * HIP_PLAN_RATE;
  };
  const height = hipHeights(
    [...planned.map((p, i) => ({ at: i, top: middle[i] - p.need })), ...lifts, ...landings].map((c) => (walkingOn(c.at) ? { ...c, rise: calm } : c)),
    planned.length,
    { fall: speed.fall / HIP_PLAN_RATE - listing, rise },
    HIP_TURN * HIP_PLAN_RATE,
    HIP_CREST / HIP_PLAN_RATE ** 2,
  );
  /** The pelvis brought down by what is planned for time t (between two samples of the plan: in proportion). */
  const lower = (pose: MotionPose, t: number): void => {
    const last = height.length - 1,
      i = Math.min(last, Math.floor(t * HIP_PLAN_RATE + 1e-9)),
      j = Math.min(last, i + 1),
      u = clamp(t * HIP_PLAN_RATE - i, 0, 1),
      drop = (middle[i] - height[i]) * (1 - u) + (middle[j] - height[j]) * u;
    if (drop > 0) pose.root = { q: pose.root.q, t: [pose.root.t[0], pose.root.t[1], pose.root.t[2] - drop] };
  };
  // a planted foot whose ankle would pass its stance dorsiflexion rolls onto its ball instead (heel off): the
  // extra pitch is a continuous function of the leg's geometry, so the heel rises smoothly as the body passes.
  // Only the flexion the foot asks for counts: the eversion of a body passing obliquely grows with the roll
  const roll = (pose: MotionPose, s: Side, planted: FootState, below = 0, from = planted.heelOff?.pitch ?? 0) => {
    let foot = planted;
    const ankle = axes.get(`foot.${s}`)!;
    const h: HeelOff = foot.heelOff ?? { flat: foot.xform, pitch: 0, full: 0, turn: 0, turned: 0 };
    // a landing foot still on its heel comes down sooner; past flat it rolls onto the ball
    const to = (pitch: number) => {
      foot =
        pitch < 0
          ? { ...planted, xform: heelStrikeTransform(h, pivots[s], foot.placement.heading, pitch) }
          : { ...planted, xform: heelOffTransform(h, pivots[s], foot.placement.heading, pitch), phase: 'heel-off' };
      return solve(pose, s, foot.xform);
    };
    let res = from === h.pitch ? solve(pose, s, foot.xform) : to(from),
      extra = 0;
    // a foot that lands on its heel may use the ankle's whole range; the stance's own limit comes in as it comes flat
    const onHeel = planted.phase === 'heel-strike' && h.full !== 0 ? h.pitch / h.full : 0;
    const most = maxStanceFlex + (limitsFor(ankle).flex[1] - maxStanceFlex) * onHeel - below;
    for (let k = 0; k < EXTRA_ROLL_ITERATIONS; k++) {
      const over = ankleFlexFor(skel, pose, ankle, foot.xform.q) - most;
      if (over <= 0.05) break;
      extra += over;
      res = to(from + extra * DEG);
    }
    return { foot, res, extra: (from - h.pitch) / DEG + extra };
  };
  // the heel of a runner rises as the ankle needs it, and then with the schedule. What the ankle needs falls again as the
  // hips come up after a landing, before the schedule has taken over, and the heel came down up to 27 mm and rose again
  // within a tenth of a second: once up it stays up until the foot lifts, and it leaves the ground gently
  const runStances = SIDES.flatMap((side) => {
    if (plan.gait.kind !== 'run') return [];
    const own = plan.steps.filter((q) => q.side === side);
    return [...own, null].map((next, i) => {
      const from = i > 0 ? own[i - 1].land : 0,
        to = next ? next.lift : plan.duration;
      const many = Math.max(1, Math.ceil((to - from) * HIP_PLAN_RATE));
      let up = -Infinity;
      const pitch = Array.from({ length: many + 1 }, (_, k) => {
        const t = from + ((to - from) * k) / many - (next && k === many ? 1e-6 : 0);
        const { pose, feet } = place(t);
        lower(pose, t);
        const h = feet[side].heelOff ?? { pitch: 0 };
        const need = roll(pose, side, feet[side], RUN_HEEL_SOFTNESS, Math.min(0, h.pitch)).extra * DEG;
        const eased = need > 0 ? (need * need) / (need + RUN_HEEL_SOFTNESS * DEG) : 0;
        up = Math.max(up, h.pitch < 0 ? h.pitch + eased : eased);
        return up <= 0 ? Math.max(up, h.pitch) : Math.sqrt(Math.sqrt(up ** 4 + Math.max(0, h.pitch) ** 4));
      });
      return { side, from, to, pitch };
    });
  });
  const stand = (pose: MotionPose, s: Side, planted: FootState, t: number) => {
    const stance = runStances.find((q) => q.side === s && t >= q.from - 1e-9 && t <= q.to + 1e-9);
    let from: number | undefined;
    if (stance) {
      const last = stance.pitch.length - 1,
        x = clamp(((t - stance.from) / (stance.to - stance.from)) * last, 0, last),
        i = Math.min(last - 1, Math.floor(x));
      const pitch = stance.pitch[i] + (stance.pitch[i + 1] - stance.pitch[i]) * (x - i);
      from = pitch ** 3 / (pitch ** 2 + (RUN_FLAT_SOFTNESS * DEG) ** 2);
    }
    const rolled = roll(pose, s, planted, 0, from);
    const { foot, extra } = rolled;
    let { res } = rolled;
    // an ankle at a limit leaves the foot turned about the ankle, which would swing the loaded pivot off its place:
    // move the ankle instead, so the heel of a landing foot and the ball of any other planted foot stay
    if (res.orientationError > 0) {
      let position = foot.xform.t;
      for (let k = 0; k < PIVOT_HOLD_ITERATIONS; k++) {
        const off = slip(pose, s, foot);
        if (isSmall(off)) break;
        position = add(position, off);
        res = solve(pose, s, foot.xform, position);
      }
    }
    return { foot, res, extra };
  };
  // where the planted foot of each step really is as it lifts and as it lands: the schedule, or beside it by what the
  // ankle's limits make of it, and how much longer than the leg of a swing its leg then is. The swing leaves from the one
  // and arrives at the other (below), so the foot does not jump between its schedule and its place on the ground
  const planted = (t: number, s: Side): { scheduled: Xform; real: Xform; longer: number } => {
    const { pose, feet } = place(t);
    lower(pose, t);
    stand(pose, s, feet[s], t);
    const w = worldTransforms(skel, pose);
    const real = w[jointBone(skel, `foot.${s}`)];
    return { scheduled: footStateAt(plan, s, t, offsets, pivots, floor, sp).xform, real, longer: Math.max(0, dist(real.t, w[jointBone(skel, `thigh.${s}`)].t) - reachOf(s, w, t)) };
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
      const [leaving, arriving] = [1 - smootherstep(u / 0.3), smoothstep(u)];
      feet[s] = { ...feet[s], xform: moved(moved(feet[s].xform, off, leaving), on, arriving) };
      const w = worldTransforms(skel, pose);
      const hip = w[jointBone(skel, `thigh.${s}`)].t;
      const d = sub(feet[s].xform.t, hip);
      const l = Math.hypot(d[0], d[1], d[2]);
      const maxReach = reachOf(s, w, t) + off.longer * leaving + on.longer * arriving;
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
      else ({ foot: feet[s], res, extra } = stand(pose, s, feet[s], t));
      shortfall[s] = res.shortfall;
      // toes stay flat on the ground while the heel is up (the toe joint extends) and turn with the foot
      const release = plan.gait.kind === 'walk' ? WALK_LEGS.toeRelease : TOE_RELEASE;
      if (toesBone[s] < 0) continue;
      if (feet[s].phase === 'heel-off' || (step && u < release)) {
        const flat = footTransform(offsets[s], step ? step.from : feet[s].placement, floor);
        const turn = step ? stancePivot(step) : feet[s].heelOff ? turnAt(feet[s].heelOff!, feet[s].heelOff!.pitch + extra * DEG) : 0;
        const flatToes = qMul(turn !== 0 ? qMul(qHeading(turn), flat.q) : flat.q, skel.restLocal[toesBone[s]].q);
        const w = worldTransforms(skel, pose);
        // the tip rises with the ball. The foot of a walk goes on turning over its ball after the lift, which brings the toe
        // joint down, and the tip would scrape along the floor (41–108 mm of it); the bent toes of a runner would push theirs
        // over it until they are flat, and it jumped after the ball then (3.5 mm between two samples of 1/240 s)
        const risen = step ? Math.max(0, apply(w[jointBone(skel, `foot.${s}`)], pivots[s].ball)[2] - floor) : 0;
        const onFloor = toesOnFloor(flatToes, w[toesBone[s]].t, soles[s].local[4], floor + risen);
        // in early swing the toes leave the ground: from flat back to the foot's own rest bend
        const q = step ? toesOnFloor(qSlerp(onFloor, w[toesBone[s]].q, smootherstep(u / release)), w[toesBone[s]].t, soles[s].local[4], floor) : onFloor;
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

/** A height (at sample `at`, which may lie between two) the hips must not pass; after a landing they go on down by `drop` for `lowest` samples. */
export interface HipCeiling {
  at: number;
  top: number;
  lowest?: number;
  drop?: number;
  /** the fastest rise after it, a sample, where it is not that of the whole curve */
  rise?: number;
}

/**
 * The highest curve of `n` samples that passes no ceiling, falls and rises by at most `fall` and `rise` a sample and
 * needs `turn` samples to go from falling at `fall` to rising as fast: the lower envelope of the ceilings, each with a
 * parabola that ends in two straight lines hung on it. Ceilings that change by no more than fall/turn a sample are met
 * as they are; a steeper stretch of them, s a sample, is passed up to s²·turn/(4·fall) lower, inside the limits or not.
 * Over a crest it bends by at most `crest` a sample per sample: of all curves below that envelope that do, the highest (with
 * a parabola of that bend added it is the lower convex hull of the envelope with the same parabola added).
 */
export function hipHeights(ceilings: readonly HipCeiling[], n: number, { fall, rise }: { fall: number; rise: number }, turn: number, crest: number): number[] {
  const over = (d: number, { lowest = 0, drop = 0, rise: up = rise }: HipCeiling): number => {
    const bend = lowest > 0 ? drop / lowest ** 2 : fall / turn;
    const v = d < lowest ? fall : up;
    const x = Math.abs(d - lowest),
      e = Math.min(v / (2 * bend), x);
    return bend * e * e + v * (x - e) - drop;
  };
  const under = Array.from({ length: n }, (_, i) => Math.min(...ceilings.map((c) => c.top + over(i - c.at, c))));
  const bent = under.map((v, i) => v + (crest * i * i) / 2);
  const hull: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let k = hull.length; k > 1; k = hull.length) {
      const [a, b] = [hull[k - 2], hull[k - 1]];
      if ((bent[b] - bent[a]) * (i - a) <= (bent[i] - bent[a]) * (b - a)) break;
      hull.pop();
    }
    hull.push(i);
  }
  let k = 0;
  return under.map((v, i) => {
    if (i > hull[k]) k++;
    const [a, b] = [hull[k - 1], hull[k]];
    return i === b ? v : bent[a] + ((bent[b] - bent[a]) * (i - a)) / (b - a) - (crest * i * i) / 2;
  });
}

const qForward = (h: number): V3 => [Math.sin(h), -Math.cos(h), 0];

function segLen(skel: Skeleton, w: readonly Xform[], a: CanonicalJoint, b: CanonicalJoint): number {
  const p = w[jointBone(skel, a)].t,
    q = w[jointBone(skel, b)].t;
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
