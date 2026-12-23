/**
 * Gait parameters of the locomotion plan.
 *
 * The first part is moved unchanged in value from the motion engine (src/engines/motion/locomotion.ts, Stage III
 * Part IV, global stage 4, which re-exports it): the calibrated walk and run (Froude number v²/(g·L), step ratio, double support,
 * clearance, roll pitches; Alexander 1989, "Optimization and gaits in the locomotion of vertebrates", Physiol. Rev. 69),
 * the locomotion planning constants and the swing and turn timing of `planFootsteps`. Motion's numbers do not move.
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
  dsExponent: -0.15,
  dsMin: 0.15,
  dsMax: 0.4,
  footUnderHip: 0.408,
  rampScale: 0.7,
  rampMin: 0.5,
  rampMax: 0.9,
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

/** Froude number of speed v for leg length L. */
export function froude(v: number, L: number): number {
  return (v * v) / (G * L);
}

/** Step length (m) at speed v (m/s) for leg length L: the calibrated ratio at the gait's Froude number, Alexander's power law around it. */
export function stepLength(v: number, L: number, gait: PlanWalkParams = PLAN_WALK): number {
  if (v <= 0) return 0;
  return gait.stepRatio * Math.pow(froude(v, L) / gait.froude, gait.stepExponent) * L;
}

/** Share of a step both feet are down at speed v. */
export function doubleSupport(v: number, L: number, gait: PlanWalkParams = PLAN_WALK): number {
  const fr = Math.max(froude(v, L), 1e-6);
  const ds = gait.doubleSupport * Math.pow(fr / gait.froude, gait.dsExponent);
  return Math.min(gait.dsMax, Math.max(gait.dsMin, ds));
}

/** Cadence (steps/s) at speed v. */
export function cadence(v: number, L: number, gait: PlanWalkParams = PLAN_WALK): number {
  if (v <= 0) return 0;
  return v / stepLength(v, L, gait);
}

/** Raised-cosine ramp time (s) of a cruise speed v. */
export function rampTime(v: number, gait: PlanWalkParams = PLAN_WALK): number {
  return Math.min(gait.rampMax, Math.max(gait.rampMin, gait.rampScale * Math.sqrt(Math.max(v, 0))));
}

/** Absolute speed band (m/s): [minSpeed, min(maxSpeed, the Froude limit)]. The reach limit of a character is `speedBand` in plan.ts. */
export function froudeSpeedLimit(L: number, gait: PlanWalkParams = PLAN_WALK): number {
  return Math.min(gait.maxSpeed, Math.sqrt(gait.maxFroude * G * L));
}

/** A leg of the plan is stretched to at most this share of its chain (knee 5 degrees): recorded walkers' supporting knee is 2 to 6. */
export const PLAN_REACH = 0.999;
/**
 * The knee of a walker takes the load after the landing (recorded, 860 legs: 16 to 18 degrees around Froude 0.2, 8.8 at 0.02, 22 at 0.33). The plan
 * bends it 2 degrees further than the median: the pelvis then rises and falls as far as that of walkers. Most at `peak` of the stance, straight
 * again at `end` of it; it begins to give before the landing (`start`), so that the swinging leg is not stretched and stopped.
 */
export const loadingBend = (fr: number): number => 19.5 * Math.pow(Math.max(fr, 0) / 0.2, 0.48);
export const LOADING = { start: -0.12, peak: 0.21, end: 0.7 } as const;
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
/** Clearance of the steps that are no walk (turning, kneeling and sitting down), share of the leg length: that of the clip, not of a walker's low swing. */
export const STEP_CLEARANCE = GAITS.walk.clearance;
/**
 * Speed of the toe joint through a swing: its largest from `up` to `down` (shares of the swing), and `end` of it at the landing. The way it makes is that
 * of the quicker walkers of the recordings: a boot is longer than a foot, and on the median way the knee folds late. A foot slower than the body
 * at its landing (`end` under 0.3) waits ahead of it, and the hips dip for the stretched leg.
 */
export const SWING_SPEED = { up: 0.51, down: 0.64, end: 0.3 } as const;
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
/** The foot has its landing pitch at this share of the swing (recorded 0.9 to 0.95): later, the knee folds late; earlier, it stops half way and bends again before the landing. */
export const PITCH_READY = 0.84;
/** The toes of a swinging foot are back in line over this share of the swing (the motion engine has its own, `TOE_RELEASE`): longer, a long boot hangs from its toe and the knee folds late. */
export const TOE_BACK = 0.3;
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

/** Time a root-turning action takes to face its target (s): `turn` 1.1, the others 0.8 (the runtime's `facing()`). */
export function turnTimeOf(clip: string): number {
  return clip === 'turn' ? 1.1 : 0.8;
}
