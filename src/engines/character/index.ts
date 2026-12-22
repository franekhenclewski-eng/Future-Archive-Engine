/**
 * Public interface of the character engine (Node side). The in-browser rig (./runtime) is part of the render
 * runtime bundle and is imported by it directly. Contract: see manifest.ts.
 */
export { manifest } from './manifest.js';
export { characters, OUTFIT_BASES, HEADGEAR, GEAR, type CharacterDef, type Outfit } from './characters.js';
export { evaluateLocomotion, footstepTimes, legacyContactSchedule, legacyHeadingAt, STEP_LENGTH, DEFAULT_WALK_SPEED } from './locomotion.js';
/** Locomotion 2.0.0: the contact-space plan (pure) and the plans of a shot (docs/FOOT_CONTACT.md). */
export { planShot, planInputs, floorSampler, type ShotPlans, type PlanShotOptions } from './locomotion-shot.js';
/** The gait parameters and timing of the plan (motion's planFootsteps re-exports them). */
export * as gaitParams from './gait/params.js';
export { planShotCharacters, sampleAt, rootAt, footstepEvents, contactSchedule, speedBand, type CharacterPlan, type PlanSample } from './gait/index.js';
/** The measured leg and foot a drawer gives the plan, the plan's foot reference points (Cycles draws and measures them) and the outline of a planned foot. */
export { footOutline, footPointsOf, type MeasuredLeg } from './gait/index.js';
/** The foot-contact metrics: the owner's limits, the summary a shot record carries, the primitives motion QC shares. */
export {
  CONTACT_METRICS_VERSION,
  FOOT_CONTACT_LIMITS,
  measureFootContact as measureContact,
  driftFromEntry,
  penetrationOf,
  plannedError,
  skateSeries,
  summarize as summarizeContact,
  type ContactReport,
  type FootContactSample,
  type FootContactSummary,
} from './contact-metrics.js';
/** A measurement in words: its values with their limits, and why it does not pass (film check and Cycles warning). */
export { CONTACT_VALUES, contactValueText, footContactIssues, type ContactValue } from './contact-text.js';
export type { ContactSchedule, ContactWindow } from './gait/types.js';
/** Reference measurements of the cinematic identities (measurements.json) and the leg chain staging reads from them. */
export {
  MEASUREMENTS_FILE,
  MeasurementsFile,
  ReferenceMeasurements,
  bodyMeasurementsFile,
  cinematicFootSource,
  legChainFor,
  loadMeasurements,
  referenceMeasurements,
  staleMeasurements,
} from './measurements.js';
export { IDENTITY_SOURCES, identityAssetBase, identityAssetName, identitySourceHash } from './identity-build.js';
export { identityHash, stableJson, cinematicIdentities, cinematicIdentitiesJson, IDENTITIES_FILE, type CinematicIdentityRecord } from './identity.js';
export { seatedLegs, seatedShoulder, HIP_ABOVE_SEAT, REACH_LEAN, reachLean, reachLeanFactor, TORSO_PITCH_PER_LEAN, leanedShoulderOffset, type LegChain, type SeatedLegs } from './posture.js';
export { measureFootContact, type FootSample, type FootContactResult } from './foot-contact.js';
export { DIGITS, boxSdf, digitContact, gripContacts, gripVerdict, nearestFace, type Digit, type DigitContact, type GripContacts, type GripSample, type BoardFace } from './grip-measure.js';
export { TABLET_GRIPS, LEGACY_TABLET_GRIP, tabletGrip, type TabletGrip, type GripContract } from './interaction.js';
/**
 * Internal Stage 2 (global stage 3) universal character system (renderer-independent). A production reaches it through
 * cast.ts, look-approval.ts and src/pipeline/body-generation.ts for a cast member with `body` or `appearance`, and
 * through the character-detail engine when FAE_CHARACTER_DETAIL=validation (docs/engines/character.md).
 * docs/character-system/.
 */
export * as characterSystem from './system/index.js';
export { castAppearanceIssues, lookApprovalKey, loadLookApprovals, readAppearanceFile, LOOK_APPROVALS_FILE, PRODUCTION_RENDERERS_DRAW_APPEARANCE, type LookApprovals } from './look-approval.js';
export { castCharacter, castBodyIssues, generatedBodyRef, generatedBodyDir, withGeneratedBody, GENERATED_HEIGHT_TOLERANCE, type GeneratedBodyRef } from './cast.js';
/** Character production contract, one record per cast member (docs/production/CHARACTER_PIPELINE.md, ADR-045). */
export {
  CHARACTER_PRODUCTION_SCHEMA,
  PRODUCTION_RIG_BONES,
  LIMITATIONS,
  rigIssues,
  rigRequirementHash,
  characterContractKey,
  characterContract,
  type CharacterProductionContract,
  type CharacterRefusal,
  type ContractInputs,
  type ContractState,
  type LimitationId,
  type RigIssue,
  type Substitution,
  type UpstreamRef,
} from './production-contract.js';
/** Appearance comparison view/light contract (types only: the viewer itself runs in the browser). */
export type { ViewSpec as AppearanceViewSpec, LightSpec as AppearanceLightSpec } from './runtime/appearance-view.js';
