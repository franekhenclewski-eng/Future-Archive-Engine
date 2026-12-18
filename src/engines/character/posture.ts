/**
 * Postures other than standing, as plain geometry shared by every backend and the validator (no THREE): the
 * Three.js rig (clips.sitClip), the Blender acting library (acting.sit, the same formulas in Python) and staging
 * (where the shoulder is when a character sits) compute the same leg angles from the same numbers.
 *
 * Sitting (`sit` action, target = the seat point: its height is the sitting surface):
 *   - the hip joint sits HIP_ABOVE_SEAT·H above the sitting surface (soft tissue + pelvis, MakeHuman CC0 body:
 *     0.085 m at 1.79 m);
 *   - the thigh goes forward from the hip, pitched down by θ so that a vertical shin puts the foot on the floor;
 *   - if the seat is too low or too high for that (θ outside [−0.35, 0.6] rad), θ is clamped and the shin tilts
 *     forward (β) instead; a seat so high that the foot cannot reach the floor (dangling) or so low that the shin
 *     tilts past 0.9 rad (a squat) is reported;
 *   - the torso stays upright (a forward lean for typing comes from the action, not the posture).
 * The character's `at` is the point on the floor under the seat (the pelvis is above it); the feet land
 * `footForward` metres in front of it.
 */

/** Hip joint above the sitting surface, as a fraction of height. */
export const HIP_ABOVE_SEAT = 0.048;
const PITCH_MIN = -0.35;
const PITCH_MAX = 0.6;
/** Shin tilt beyond which the pose is a squat, not sitting (rad). */
const TILT_MAX = 0.9;

export interface LegChain {
  /** standing hip joint height above the floor (m) */
  hipHeight: number;
  thigh: number;
  shin: number;
  /** ankle joint above the floor with the foot flat (m) */
  ankleHeight: number;
}

export interface SeatedLegs {
  /** hip joint height when seated (m) */
  hipY: number;
  /** thigh pitch below horizontal (rad; + = knee lower than the hip) */
  thighPitch: number;
  /** forward rotation of the thigh from hanging straight down (rad) */
  hipFlex: number;
  /** forward tilt of the shin from vertical (rad; + = foot ahead of the knee) */
  shinTilt: number;
  /** knee bend = hipFlex − shinTilt (rad) */
  kneeFlex: number;
  /** horizontal distance hip → ankle (m) */
  footForward: number;
  /** null, or why the pose cannot put the feet on the floor */
  problem: string | null;
}

export function seatedLegs(leg: LegChain, seatHeight: number, height: number): SeatedLegs {
  const hipY = seatHeight + HIP_ABOVE_SEAT * height;
  const drop = hipY - leg.ankleHeight; // vertical distance the thigh + shin must cover
  let pitch = Math.asin(Math.max(-1, Math.min(1, (drop - leg.shin) / leg.thigh)));
  let problem: string | null = null;
  if (!(pitch >= PITCH_MIN && pitch <= PITCH_MAX)) pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, Number.isFinite(pitch) ? pitch : PITCH_MAX));
  const kneeY = hipY - leg.thigh * Math.sin(pitch);
  const shinDrop = kneeY - leg.ankleHeight;
  let tilt = 0;
  if (shinDrop > leg.shin + 1e-6) problem = `seat ${seatHeight.toFixed(2)} m is too high: the feet would hang ${((shinDrop - leg.shin) * 100).toFixed(0)} cm above the floor`;
  else {
    // a seat so far below the floor point that the knee is more than a shin under the ankle: the same squat (−1)
    tilt = Math.acos(Math.max(-1, Math.min(1, shinDrop / leg.shin)));
    if (tilt > TILT_MAX) problem = `seat ${seatHeight.toFixed(2)} m is too low to sit on with the feet on the floor (a squat)`;
  }
  const hipFlex = Math.PI / 2 - pitch;
  return {
    hipY,
    thighPitch: pitch,
    hipFlex,
    shinTilt: tilt,
    kneeFlex: hipFlex - tilt,
    footForward: leg.thigh * Math.cos(pitch) + leg.shin * Math.sin(tilt),
    problem,
  };
}

/**
 * Shoulder height of a seated character (m): the standing hip-to-shoulder span on top of the seated hip, torso
 * upright. `lean` (rad, forward) lowers the shoulder and moves it forward.
 */
export function seatedShoulder(standingShoulderHeight: number, standingHipHeight: number, seatHeight: number, height: number, lean = 0) {
  const span = standingShoulderHeight - standingHipHeight;
  return { y: seatHeight + HIP_ABOVE_SEAT * height + span * Math.cos(lean), forward: span * Math.sin(lean) };
}

/**
 * Reach lean: the forward lean (rad, before the posture factor) a character takes towards a target `distance` m away
 * horizontally — none within 0.42·H, growing to REACH_LEAN.max over the next 0.25·H. Shared by the Three.js rig
 * (character.ts), the Blender acting library (acting.reach_lean, same golden values) and the reach validator.
 */
export const REACH_LEAN = { start: 0.42, range: 0.25, max: 0.32 } as const;

/** 0..1: how far into the lean range a target `distance` m away horizontally is. */
export function reachLeanFactor(distance: number, height: number): number {
  return Math.min(1, Math.max(0, (distance - REACH_LEAN.start * height) / (REACH_LEAN.range * height)));
}

export function reachLean(distance: number, height: number): number {
  return reachLeanFactor(distance, height) * REACH_LEAN.max;
}

/**
 * Effective torso pitch about the hip per unit of reach lean, for estimating where the shoulders go
 * (leanedShoulderOffset). The rigs split the lean over several joints (standing: spine 0.6 + chest 0.25 + hip
 * flexion 0.35; seated: spine 0.95 + chest 0.25), so the shoulders move less than a rigid torso pitched by the sum
 * about the hip. Standing, measured at full lean (0.32 rad, operator-ops11, hip-shoulder span 0.473 m): shoulders
 * 0.108 m forward in Three.js (shared model, FAE.poses) and 0.115 m in Blender (tests.py test_reach_lean), i.e. an
 * effective pitch of 0.72–0.77 × lean; 0.75 is used. Seated: not measured, the sum of the split (1.2) is kept.
 */
export const TORSO_PITCH_PER_LEAN = { standing: 0.75, seated: 1.2 } as const;

/** Shoulder offset (m) of a torso pitched `pitch` rad forward about the hip: forward and down, from the hip-shoulder span. */
export function leanedShoulderOffset(span: number, pitch: number): { forward: number; down: number } {
  return { forward: span * Math.sin(pitch), down: span * (1 - Math.cos(pitch)) };
}
