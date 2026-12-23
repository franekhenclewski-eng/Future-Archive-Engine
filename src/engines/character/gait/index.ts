/**
 * Locomotion 2.0.0: the contact-space locomotion plan (docs/FOOT_CONTACT.md). Pure: no
 * three, no DOM, no node:*, no catalog (tests/gait-purity.test.ts).
 */
export * from './types.js';
export {
  GAITS,
  PLAN_RUN,
  PLAN_WALK,
  ACTION_BLEND,
  NON_TURNING_CLIPS,
  actionWeight,
  blendGait,
  cadence,
  doubleSupport,
  froude,
  froudeSpeedLimit,
  rampTime,
  stepLength,
  swingTime,
  turnPairTime,
  turnSwingTime,
  turnTimeOf,
  type GaitKind,
  type GaitParams,
  type PlanWalkParams,
} from './params.js';
export { gaitBody, identityGeometry, proceduralGeometry, scaleFoot, lowestAt, type MeasuredLeg, type ProceduralBody } from './body.js';
export { envelopeLow, footOutline, footPointsOf, footPoseAt, plannedPoints, stanceIndexAt } from './foot.js';
export { chooseVertices, RIGID, type ChosenVertices, type RestVertex } from './sole.js';
export { hipJoints, buildReach } from './pelvis.js';
export { contactSchedule, footstepEvents, planCharacter, planShotCharacters, reachReport, rootAt, sampleAt, speedBand } from './plan.js';
export { PLAN_DEFAULT_WALK_SPEED } from './walks.js';
export { paceAt, runCadence, runLimits, runSupport } from './run.js';
export { GRID_DT, fwd, leftOf, qRotate, soleQuat, gridAt } from './frame.js';
