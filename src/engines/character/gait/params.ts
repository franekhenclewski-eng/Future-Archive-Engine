/**
 * Gait parameters of the locomotion plan.
 *
 * The first part came unchanged in value from the motion engine (src/engines/motion/locomotion.ts, Stage III Part IV,
 * global stage 4): the calibrated walk and run (Froude number v²/(g·L), step ratio, double support, clearance, roll
 * pitches; Alexander 1989, "Optimization and gaits in the locomotion of vertebrates", Physiol. Rev. 69), the locomotion
 * planning constants and the swing and turn timing of `planFootsteps`. The motion engine re-exports the constants and
 * uses the timing. Since its 0.4.0 it has gaits of its own: this walk landing at 15° and lifting at 45°, a run of its
 * own values, and a `blendGait` that keeps its walk's toe-off while it starts and stops. A change here still changes
 * motion's walk.
 *
 * The second part is new for the plan (locomotion 2.0.0): `PLAN_WALK` (the walk with a 30° walking turn and the speed, step and
 * cadence model of the plan), the step length / double support / cadence of a speed, the speed band and the action
 * blend shared with the runtime.
 */
import { smoothstep } from '../../../core/math.js';

const G = 9.81;
/** motion's clamp (math.ts): kept so the moved `blendGait` is bit-identical */
const clampM = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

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
  const k = clampM(pace, 0, 1);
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

/**
 * Largest ankle dorsiflexion (degrees) a planted foot kept flat in the motion engine up to its 0.3.0. No code reads it
 * since 0.4.0; kept because it is an export.
 */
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

/** Swing time of a step of `gait` for leg length L (s): step time × (1 − double support), as `planFootsteps`. */
export function swingTime(L: number, gait: GaitParams): number {
  const speed = Math.sqrt(gait.froude * G * L);
  const stepLength = gait.stepRatio * L;
  const stepTime = stepLength / speed;
  return stepTime * (1 - gait.doubleSupport);
}

/** Swing of one turn-in-place step (s): a walking step's swing at pace 0, shortened by 10 %, as `planFootsteps`. */
export function turnSwingTime(L: number, gait: GaitParams): number {
  const gw = blendGait(gait, 0);
  return ((gw.stepRatio * L) / Math.sqrt(gw.froude * G * L)) * (1 - gw.doubleSupport) * 0.9;
}

/** Gaps after the first and the second step of a turn-in-place pair (s), as `planFootsteps`. */
export const TURN_PAIR_GAPS: readonly [number, number] = [0.08, 0.12];

/** A turn-in-place pair: the side of the turn opens, the other closes (s). */
export function turnPairTime(L: number, gait: GaitParams): number {
  const s = turnSwingTime(L, gait);
  return s + TURN_PAIR_GAPS[0] + s + TURN_PAIR_GAPS[1];
}

// ---------------------------------------------------------------------------------------------------------------------
// the plan's walk (locomotion 2.0.0)

export interface PlanWalkParams extends GaitParams {
  /** step ratio grows with speed: stepRatio · (Fr / froude)^stepExponent */
  stepExponent: number;
  /**
   * People who walk slowly take longer steps than that law gives: up to this share more, most at the second of these Froude numbers and
   * nothing below the first and above the third.
   */
  slowStep: number;
  slowFroude: [number, number, number];
  /** double support shrinks with speed: clamp(doubleSupport · (Fr / froude)^dsExponent, dsMin, dsMax) */
  dsExponent: number;
  dsMin: number;
  dsMax: number;
  /** fraction of stance at which the root passes over the footprint origin */
  footUnderHip: number;
  /** raised-cosine ramp time of a cruise speed v (s): clamp(rampScale · √v, rampMin, rampMax) */
  rampScale: number;
  rampMin: number;
  rampMax: number;
  /** a walk comes to a stop over at least this many of its steps, a slow one over more (stopStretch) */
  stopSteps: number;
  /** on a path with slow stretches, a first or last speed too short for its start or stop takes the room that it lacks from the one beside it; false: it is left out */
  shortEnds: boolean;
  /** first part of the acceleration ramp, both feet planted (s) */
  weightShift: number;
  /** the lowest cadence of a walk (steps/s), unless its cruise cadence is lower */
  minCadence: number;
  /** shortest first step, share of the leg length */
  firstStepMin: number;
  /** corners sharper than this (degrees) stop the walk: its legs are planned one by one, with turn steps between them */
  cornerStopAbove: number;
  /** the largest part of a start turn (degrees) that the walk's first steps take while they leave; turn steps take the rest */
  maxTurnStart: number;
  /** hip twist kept without stepping (degrees) and the knee of its soft limit */
  standTwistMax: number;
  standTwistKnee: number;
  /**
   * largest angle between the root heading and a planted foot, for each leg, at any time (degrees): inside the hip's
   * axial range (about 45° outward and 35–40° inward). The heading waits for the feet rather than go beyond it.
   */
  hipTwistMax: number;
  /** cadence scale κ allowed to fit an integer number of steps into a walk */
  cadenceScale: [number, number];
  /** walks shorter than this (m) may be repaired with a template: two or three steps and longer ramps */
  templateBelow: number;
  /** toe dorsiflexion limit (degrees, procedural; identities measure theirs) */
  toeLimit: number;
  /** the highest a swing may lift the foot to clear a raised floor, share of the leg length */
  maxClearance: number;
  /** largest pelvis drop for reach inside the speed band, share of the height */
  maxDropFrac: number;
  /** cruise bounds of the arrival solve (× the authored speed) */
  arrivalScale: [number, number];
  /** slowest walk and the band's absolute top (m/s); the top of a character is also reach-limited */
  minSpeed: number;
  maxSpeed: number;
  /** largest Froude number of the band */
  maxFroude: number;
  /** a turn step of a foot moving less than this is a scuff (m) */
  scuffBelow: number;
}

/**
 * The plan's walk. `toeOff`, `heelStrike`, `bob`, `pelvisRotation` and `pelvisList` come with the shared type and move the motion engine's walk only: the
 * plan has laws of the speed for them (below). `heelStrike` is also the pitch at which a heel's pivot is measured (body.ts, HS_DEG in legs.py).
 */
export const PLAN_WALK: PlanWalkParams = {
  ...GAITS.walk,
  clearance: 0.021,
  maxTurnWalking: 30,
  stepExponent: 0.3,
  slowStep: 0.135,
  slowFroude: [0.011, 0.043, 0.1],
  dsExponent: -0.15,
  dsMin: 0.15,
  dsMax: 0.4,
  footUnderHip: 0.408,
  rampScale: 0.7,
  rampMin: 0.5,
  rampMax: 0.9,
  stopSteps: 1.07,
  shortEnds: true,
  weightShift: 0.15,
  minCadence: 1.6,
  firstStepMin: 0.15,
  cornerStopAbove: 90,
  maxTurnStart: 60,
  standTwistMax: 20,
  standTwistKnee: 5,
  hipTwistMax: 35,
  cadenceScale: [0.85, 1.15],
  templateBelow: 1.0,
  toeLimit: 55,
  maxClearance: 0.2,
  maxDropFrac: 0.04,
  arrivalScale: [0.85, 1.15],
  minSpeed: 0.3,
  maxSpeed: 1.8,
  maxFroude: 0.35,
  scuffBelow: 0.15,
};

/**
 * Steps (gait/flight.ts): one print per tread. Going up its tip is `tipGap` before the next riser, going down its heel is
 * `heelGap` in front of the riser behind it, as far as the whole foot is kept from a riser before and after the steps. Speed
 * and landing are design values, chosen so that knee bend, pelvis drop and swing height stay inside the walk's own limits
 * for boots of 285 to 343 mm on treads of 0.27 to 0.3 m: one tread takes `treadTime`.
 *
 * A shin leans far forward over steps: on the way down over the foot that is left behind, on the way up over the foot that
 * lands ahead of the body and over the one that is lifted past the riser. With the foot of a level walk these ankles would
 * bend by up to 50° planted and 55° in the air, more than an ankle bends. So a foot lands on its ball, the heel `landing.pitch`
 * degrees up, and lowers it in `times` a roll; the heel leaves the level early, `pushOff.share` of the stance before the foot
 * does, and rises to `pitch` degrees; going up the toes hang down while the foot is in the air, further over a higher step
 * (`tuck`), and the body is on its way up before the foot lands (`rise`). The planted ankles then bend as far as people's:
 * Lewis et al. 2015, J. Electromyogr. Kinesiol. 25:982 (30 people, steps of 200 by 255 mm, at their own speed): most
 * dorsiflexion of a stance 18.5 ± 3.8° going up and 30.6 ± 7.3° going down (tests/gait-steps.test.ts).
 *
 * A leg that swings down a step is lifted less than one that swings up: 39.2 ± 6.9° of hip flexion against 65.5 ± 9.9° (the same
 * people). It takes what the lower steps need, no more: the foot turns to its landing early in the swing (`turnedBy`), it is lifted
 * no higher and is over its tread no earlier than the edges ask for (`early`), and the hips are ahead of where they are on a level
 * floor (`lead`), so that the foot that is left behind comes past them from below. These are fitted to people who go down steps of
 * 162 by 285 mm (Reznick et al. 2021, Sci. Data 8:282, ten people, 136 strides): the sole 50° toe-down at most (quartiles 47 and
 * 53), as the foot has lifted, 28° at 0.4 of the swing and 16° at 0.6; the hip passes the ankle at 0.21 of the stance, not at
 * the 0.41 of a level walk (`footUnderHip`).
 *
 * A leg that swings up a step is lifted as far as that step asks for: the same people bend the swinging knee by 76° over one step
 * of 120 mm and by 89° up a flight of 162 mm. Their foot hangs down furthest early, 45 to 63° at 0.2 of the swing, is level at
 * 0.65 and lands flat, and its toe has risen by 0.62 of the step at 0.3 and by 0.87 at 0.4, when it has gone 0.24 and 0.39 of the
 * way forward. So the foot rises early (`raisedBy`), turns early (`turnedBy`), waits no longer for the riser than its toes need
 * (`late`), and clears the floor by no more than on one level (tests/gait-steps.test.ts holds thigh and knee to those people).
 */
export const PLAN_STEPS = {
  tipGap: 0.015,
  heelGap: 0.012,
  treadTime: 0.58,
  landing: { up: { pitch: 8, times: 2.1 }, down: { pitch: 12, times: 1 } },
  pushOff: { up: { pitch: 35, share: 0.45 }, down: { pitch: 50, share: 0.68 } },
  /** how far the toes hang down in a swing up: this many degrees per metre that the foot rises over `from` (m), and at most */
  tuck: { from: 0.05, rise: 200, most: 44 },
  /** share of a swing in which the foot turns from the pitch it leaves with to that of its landing */
  turnedBy: { up: 0.86, down: 0.7 },
  /** share of a swing up in which the foot rises to the level of its landing */
  raisedBy: 0.75,
  /** how far the hips are ahead of the walk's root over steps down (share of the leg length) */
  lead: 0.08,
  /** a swing down that is over its place at the share 1 - x bends the leg as much as one that is lifted by x times this height (m) more */
  early: 0.32,
  /** a swing up that sets off over the ground at the share x is held back as much as one that is lifted by x times this height (m) more */
  late: 0.3,
  /** the highest riser (m), the largest angle (degrees) between the walk and the way up, the least share of a sole on its tread */
  maxRiser: 0.2,
  maxSkew: 15,
  minShare: 0.6,
  /** a print before or after the steps may be further from them than its nearest place, up to a step this many times the longest of the flight */
  reach: 1.25,
  /** the body rises around the landing of a foot on a higher tread, and goes down before one lands on a lower tread (steps from its heel strike) */
  rise: [-0.2, 0.8],
  fall: [-0.75, 0.25],
} as const;

/**
 * The run of the plan (gait/run.ts, ADR-050). Speeds as v/√(gL) and cadences as f·√(L/g), so that a tall and a short person
 * run alike; L is the leg of this plan, 0.535 of the height (the leg of the sources, 0.478, is measured lower). Cadence and
 * contact time are fitted to people who run on level ground:
 *   Patoz et al. 2022, Front. Physiol. 13:1044363 (115 runners; 9, 11, 13 km/h): contact 279, 250, 228 ms, duty factor
 *   0.377, 0.347, 0.326, step frequency 0.80, 0.82, 0.84 (× √(g/leg)), so 2.70 steps/s at 2.5 m/s for a height of 1.80 m;
 *   Fukuchi et al. 2017, PeerJ 5:e3298 (28 runners, 2.5 m/s): 2.69 ± 0.15 steps/s; stance 39 % of the cycle in the median
 *   (33 to 42 %, 5th to 95th percentile of 62 legs) by the ground reaction force of its published curves;
 *   Van der Meulen et al. 2024, J. Hum. Kinet. 94:37 (59 runners, 2.30 m/s): duty factor 0.41 (0.36 to 0.47).
 * The foot and the height of the pelvis are fitted to the joint angles of the same curves of Fukuchi et al. (62 legs, 5th,
 * 50th and 95th percentile): knee at the landing 3, 11, 18°, at its most bent in the stance 36, 43, 52°, at the lift-off 8,
 * 15, 23° and in the swing 78, 92, 107°; most dorsiflexion 18, 23, 27°.
 * Between a walk and a run people change at 1.93 ± 0.14 m/s, and back at 1.85 ± 0.10 m/s (PMC3778697): Froude number 0.42.
 */
export const PLAN_RUN = {
  /** cadence: f·√(L/g) = c0 + c1 · v/√(gL) */
  cadence: [0.745, 0.115],
  /** share of the cycle one foot is on the ground: d0 + d1 · v/√(gL), at most `dutyMax` (below 0.5: every step has a flight) */
  duty: [0.518, -0.16],
  dutyMax: 0.45,
  /** the slowest run (Froude number) and the fastest (m/s) */
  minFroude: 0.22,
  maxSpeed: 3.0,
  /** the gait changes where a change of speed passes this Froude number, at least `inside` of the change away from both its ends */
  changeFroude: 0.42,
  changeInside: 0.2,
  /** the last step before the first flight has this share of the walk's double support, and the first flight this share of the run's (and back) */
  lastSupport: 0.3,
  firstFlight: 0.6,
  /** fewest flights of a run, and the walking footprints that must be left after the last one: a run does not end in a standstill */
  minFlights: 2,
  stepsAfter: 2,
  /** seconds over which the cadence goes from the one gait's to the other's, about the change */
  cadenceBlend: 0.6,
  /**
   * Height of the pelvis, mean of a flight's lift-off and landing, over that of a body standing on legs of LEG_REACH (share of
   * the leg length; the legs then take from it what they cannot reach), and how much lower it lands than it leaves the ground, at most: 1 is a flight
   * that only falls, 0 one that lands as high as it left. (`runBob` takes less where the ground would have to pull.)
   */
  rise: 0.0066,
  landingBelow: 0.9,
  /** fraction of stance at which the root passes over the footprint origin */
  footUnderHip: 0.345,
  /** the foot is flat after this share of the stance, and its heel rises after `heelOff` of it (slowly at first) */
  footFlat: 0.22,
  heelOff: 0.4,
  /** the heel of a walking foot that leaves into a running swing begins to rise this share of its stance before it lifts */
  walkHeelOff: 0.45,
  /** heel-off pitch (degrees) at the slowest and the fastest run, and heel-strike pitch */
  toeOff: [20, 55],
  heelStrike: 15,
  /** the swing: lowest point of the foot over the floor in the middle (share of the leg length), and how far the heel is pulled up there, beyond the push-off (degrees) */
  clearance: 0.05,
  tuck: 55,
  /** the foot reaches its speed over the ground in the first of these shares of the swing, and stops in the last */
  swingEase: [0.2, 0.1],
  /**
   * Speed (m/s) at which a running foot leaves the floor, and at which it still goes down when it lands: it does not graze
   * the floor while it moves over it, and the leg is less stretched at both ends of the swing.
   */
  liftSpeed: 1.5,
  landingSpeed: 1.2,
  /** a leg reaches this fraction of its length (a walk: PLAN_REACH): a runner's knee is about 9° from straight just before the foot lands */
  reach: 0.997,
  /** distance of the footprints from the path, share of the walk's */
  track: 0.6,
  /** pelvis sway (share of the leg length), rotation and list (degrees), as GAITS.run */
  sway: GAITS.run.sway,
  pelvisRotation: GAITS.run.pelvisRotation,
  pelvisList: GAITS.run.pelvisList,
  /** largest change of heading per step (degrees): a tighter corner is walked */
  maxTurn: GAITS.run.maxTurnWalking,
  /** the ramps of a walk with a run in it: clamp(rampScale · √v, rampMin, rampMax) (s) */
  rampScale: 0.9,
  rampMax: 1.6,
} as const;

/** Froude number of speed v for leg length L. */
export function froude(v: number, L: number): number {
  return (v * v) / (G * L);
}

/** Froude number for the laws of the recorded walk (below): in a run and in the steps around it, where the recordings end. */
export const walkFroude = (v: number, L: number): number => Math.min(PLAN_WALK.maxFroude, froude(v, L));

/**
 * How much longer the steps of a walk at the steady speed v are than Alexander's law: 1 from Froude 0.1 (0.9 to 1 m/s) on. The power law is
 * calibrated at 1.4 m/s. Of 42 people (Fukuchi, Fukuchi and Duarte 2018) those who walk at 0.51 to 0.75 m/s take steps of 0.459 to 0.535 m,
 * 0.54 to 0.58 of this leg length L in the median, where the law gives 0.46 to 0.51: they walk slowly by stepping less often. Below 0.36 m/s
 * nobody was recorded, and the law is left as it is.
 */
export function slowWalk(v: number, L: number, gait: PlanWalkParams = PLAN_WALK): number {
  const [from, most, to] = gait.slowFroude.map(Math.log);
  const fr = Math.log(froude(Math.max(v, 1e-3), L));
  return 1 + gait.slowStep * smoothstep(from, most, fr) * (1 - smoothstep(most, to, fr));
}

/**
 * Step length (m) at speed v (m/s) for leg length L: the calibrated ratio at the gait's Froude number, Alexander's power law around it, longer
 * in a slow walk. `steady` is the speed the walk is given, where it is slower for a while (it starts or stops); 0: Alexander's law alone.
 */
export function stepLength(v: number, L: number, steady = v, gait: PlanWalkParams = PLAN_WALK): number {
  if (v <= 0) return 0;
  return gait.stepRatio * Math.pow(froude(v, L) / gait.froude, gait.stepExponent) * L * slowWalk(steady, L, gait);
}

/** Share of a step both feet are down at speed v. */
export function doubleSupport(v: number, L: number, gait: PlanWalkParams = PLAN_WALK): number {
  const fr = Math.max(froude(v, L), 1e-6);
  const ds = gait.doubleSupport * Math.pow(fr / gait.froude, gait.dsExponent);
  return Math.min(gait.dsMax, Math.max(gait.dsMin, ds));
}

/** Cadence (steps/s) at speed v, in a walk of the speed `steady`. */
export function cadence(v: number, L: number, steady = v, gait: PlanWalkParams = PLAN_WALK): number {
  if (v <= 0) return 0;
  return v / stepLength(v, L, steady, gait);
}

/**
 * Cadence (steps/s) of a walk at speed v: that of a slow walk (slowWalk) only as far as the walk is given a slow speed (`given`), not where a
 * faster one starts, stops or goes round a corner; its steps are at most `longest` times as long as Alexander's law gives (in a tight arc).
 */
export const cadenceIn = (v: number, L: number, given: number, gait: PlanWalkParams = PLAN_WALK, longest = Infinity): number =>
  cadence(v, L, 0, gait) / Math.min(longest, slowWalk(Math.max(v, given), L, gait));

/** Raised-cosine ramp time (s) of a cruise speed v. */
export function rampTime(v: number, gait: PlanWalkParams = PLAN_WALK): number {
  return Math.min(gait.rampMax, Math.max(gait.rampMin, gait.rampScale * Math.sqrt(Math.max(v, 0))));
}

/**
 * How much longer than its ramp the stop of a walk of the speed v is: it takes at least `stopSteps` of the walk's steps, and more by as much as a
 * slow walk's steps are longer (slowWalk); 1 from 0.8 to 0.95 m/s on, by the length of the legs. The hips pass over the last foot before the
 * closing pair 1.5 steps before they rest (`footUnderHip`), so the step from there to the pair is 1.5 steady steps long, less half the stop. The
 * ramp alone is 0.6 of a step at 0.55 m/s: that last step was up to 1.2 times as long as the steady ones, and the hips sank by up to 6 cm
 * between the two feet.
 */
export function stopStretch(v: number, L: number, gait: PlanWalkParams = PLAN_WALK): number {
  return Math.max(1, (gait.stopSteps * slowWalk(v, L, gait)) / (cadence(v, L, v, gait) * rampTime(v, gait)));
}

/**
 * What a walk gives up when it would be refused otherwise (walks.ts layWalks), one after the other: 0 nothing; 1 what a slow one does otherwise
 * (slowWalk, stopStretch), so its steps go by Alexander's law at every speed and its stop is as quick as its start; 2 also a first or last speed
 * that is too short for its start or stop.
 */
export type GivenUp = 0 | 1 | 2;
export const walkWithout = (gait: PlanWalkParams, less: GivenUp): PlanWalkParams => (less === 0 ? gait : { ...gait, slowStep: 0, stopSteps: 0, shortEnds: gait.shortEnds && less < 2 });

/** Absolute speed band (m/s): [minSpeed, min(maxSpeed, the Froude limit)]. The reach limit of a character is `speedBand` in plan.ts. */
export function froudeSpeedLimit(L: number, gait: PlanWalkParams = PLAN_WALK): number {
  return Math.min(gait.maxSpeed, Math.sqrt(gait.maxFroude * G * L));
}

/** A leg of the plan is stretched to at most this share of its chain (knee 5 degrees): recorded walkers' supporting knee is 2 to 6. */
export const PLAN_REACH = 0.999;
/**
 * The knee of a walker takes the load after the landing (recorded, 860 legs: 16 to 18 degrees around Froude 0.2, 8.8 at 0.02, 22 at 0.33). The plan
 * bends it 2 degrees further than the median: the pelvis then rises and falls as far as that of walkers. Most at `peak` of the stance, straight
 * again at `end` of it; it begins to give before the landing (`start`), so that the swinging leg is not stretched and stopped, and the knee
 * goes over from straightening to bending without a snap.
 */
export const loadingBend = (fr: number): number => 19.5 * Math.pow(Math.max(fr, 0) / 0.2, 0.48);
export const LOADING = { start: -0.15, peak: 0.26, end: 0.66 } as const;
/** The pelvis is turned upward with at most this acceleration (m/s²): recorded 2.9 (Froude 0.07) to 6.5 (0.35). */
export const pelvisRise = (fr: number): number => 4.8 * Math.sqrt(Math.max(fr, 0.07) / 0.2);
/** Standing still, a leg is this share of its chain long (knee 10 degrees). */
export const STAND_REACH = 0.9962;
/** Half width of the Hann average that rounds the top of its arcs (s): the hips turn downward with less than 0.6 g, also where a character steps back from its seat. */
export const PELVIS_ROUND = 0.08;

/**
 * Pitch of the foot of recorded walkers (Fukuchi, Fukuchi and Duarte 2018; 860 legs, 0.36 to 2.3 m/s), degrees, by the Froude
 * number of the moment: at its landing, as the other foot lands, and as it leaves the floor. The push-off is the median. The landing is flatter
 * than the median (21.6 at Froude 0.175), inside the recorded range at every speed: a drawn sole is round where a heel first touches, and
 * its tread moves 2 x 2.155 mm x sin(pitch / 2) while the foot turns down about the plan's heel point; the gate of the Blender path
 * (tests/cycles-locomotion-contract.test.ts) allows it 0.6 mm at Froude 0.2. Above that speed it rises faster, back towards the median.
 */
export const strikePitch = (fr: number): number => 17.3 * Math.pow(Math.max(fr, 0) / 0.2, fr > 0.2 ? 0.42 : 0.31);
/** the least pitch of a heel as the other foot lands (the lower edge of the same recordings: 1.6 at Froude 0.11, 5.5 at 0.18, 7.4 at 0.37) */
export const heelRiseLeast = (fr: number): number => 7.5 * (Math.max(fr, 0) / 0.2) * Math.min(1, Math.max(fr, 0) / 0.18);
export const pushOffPitch = (fr: number): number => 49 * Math.pow(Math.max(fr, 0) / 0.2, 0.28);
/** Clearance of the steps that are no walker's low swing (turning, kneeling and sitting down, to another level, into a run), share of the leg length: that of the clip. */
export const STEP_CLEARANCE = GAITS.walk.clearance;
/**
 * Speed of the toe joint through a swing: its largest from `up` to `down` (shares of the swing), and `end` of it at the landing, a good three
 * quarters of the speed of the walk. Recorded heels are slower still (median 0.25 to 0.5 of it), but a foot that comes to rest before it lands waits ahead
 * of the body: the hips dip for the stretched leg and the knee bends again. A faster one is stopped by the floor in one frame, and the knee with it.
 * The `first` step from standing is half as long and takes as long: the same speed at its landing is twice the share.
 */
export const SWING_SPEED = { up: 0.36, down: 0.6, end: 0.24, first: 0.48 } as const;
/**
 * A swinging foot is lifted over the first millimetre of its way and set down over the last three (m): no part of its turning sole
 * goes 5 mm within 1 mm of the floor (swing drag).
 */
export const LIP = { height: 0.0018, up: 0.001, down: 0.003 } as const;
/**
 * Shape of a swinging foot's clearance over the bump 16u²(1-u)² (foot.ts swingBump): 1 is the bump itself, 3 has 90 % of its height at 0.24
 * of the swing instead of 0.39. It is `up` early, to be over a raised floor, and comes `down` with the bump, so that the leg can straighten.
 */
export const CLEARANCE_POWER = { up: 3, down: 1 } as const;
/**
 * The same for a swing that meets a floor higher than both its footprints: the foot goes up, over and down again. The recorded swing is low
 * and carries the toes early, so it stepped over fewer raised floors than before (0 of 24 places at 80 mm instead of 4). Any `up` of 4 to 8 with
 * `down` 2 to 2.5 steps over the same heights as before; which places of a path are refused moves with the footfall.
 */
export const STEP_OVER_POWER = { up: 4, down: 2.5 } as const;
/** The foot has its landing pitch at this share of the swing (recorded 0.9 to 0.95): later, the knee folds late. */
export const PITCH_READY = 0.86;
/** How early it turns to it (`pitchLeft` in foot.ts): with 2, evenly, the knee of a long boot folds most 1.5 % of the cycle too late; with 4 the knee of a short one is slower than any recorded. */
export const SWING_PITCH = 3;
/** The toes of a swinging foot are back in line over this share of the swing (the motion engine has its own, `TOE_RELEASE`): longer, a long boot hangs from its toe and the knee folds late. */
export const TOE_BACK = 0.27;
/** Share of its rise in which a heel doubles its pitch (recorded 0.06 to 0.24; `least` and `most` are its bounds), and the rate of its turn at the lift, push-offs per swing. */
export const HEEL_HALF = { least: 0.09, usual: 0.16, most: 0.35, turn: 4.7 } as const;
/** The heel begins to rise this share of the stance before the toe leaves the floor. */
export const HEEL_OFF = 0.6;
/** The foot is flat this long after its landing: share of a step, at most (s). */
export const HEEL_ROLL = { ofStep: 0.17, max: 0.18 } as const;
/** Rounding of the lowest point of a swinging foot where the toe hands over to the heel (m). */
export const FOOT_ROUND = 0.03;
/** Forefoot (ankle to toe joint) of the recorded walkers, share of the leg length: a longer one rises its heel by less. */
export const FOREFOOT = 0.153;
/** list and yaw of the pelvis, degrees at Froude 0.2 and the share of the cycle after the foot's landing where its side is highest and furthest ahead */
export const PELVIS_LIST = { deg: 3.1, at: 1 / 6, third: 0.45, exp: 0.45 } as const;
export const PELVIS_YAW = { deg: 5.8, at: 0.12, exp: 0.4 } as const;

// ---------------------------------------------------------------------------------------------------------------------
// actions (shared with the runtime controller, runtime/acting-pelvis.ts)

/** Blend in and out of an action (s). */
export const ACTION_BLEND = 0.4;

/** Weight of an action at time t: smoothstep in over ACTION_BLEND after its start, out over ACTION_BLEND before its end. */
export function actionWeight(a: { start: number; end?: number }, t: number): number {
  if (t < a.start) return 0;
  const inW = smoothstep(a.start, a.start + ACTION_BLEND, t);
  const outW = a.end !== undefined ? 1 - smoothstep(a.end - ACTION_BLEND, a.end, t) : 1;
  return inW * outW;
}

/**
 * Sitting down and getting up take this long each (s), the two blends of a `sit` action; a short sit takes less, down to
 * SIT_BLEND_FAST. Over ACTION_BLEND the hips would have to fall faster than a falling body (0.33 m down to an office
 * chair: 11.9 m/s² at most); so it is 3.0 m/s², and 5.3 m/s² at the fastest.
 */
export const SIT_BLEND = 2 * ACTION_BLEND;
export const SIT_BLEND_FAST = 1.5 * ACTION_BLEND;
/** Halfway down and halfway up the trunk leans this far forward over the feet (rad, the reach lean's units: posture.ts). */
export const SIT_LEAN = 0.4;

/** Clips that turn the root toward their target when standing (the runtime's `facing()`): every clip with a target except these. */
export const NON_TURNING_CLIPS: readonly string[] = ['look', 'look-around', 'walk', 'sit'];

/** How far a head turns to either side at least, in both renderers (rad): gaze.ts and src/engines/cycles/blender/gaze.py. */
export const HEAD_REACH = (70 * Math.PI) / 180;

/** Time a root-turning action takes to face its target (s): `turn` 1.1, the others 0.8 (the runtime's `facing()`). */
export function turnTimeOf(clip: string): number {
  return clip === 'turn' ? 1.1 : 0.8;
}
