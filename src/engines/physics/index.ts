/**
 * Public interface of the physics engine (Stage III Part I). Opt-in: no production stage calls it. Contract and
 * versions: manifest.ts; documentation: docs/physics/README.md.
 */
export { manifest } from './manifest.js';
export * from './units.js';
export {
  PHYSICS_CONTRACT,
  LAYERS,
  parseWorld,
  PhysicsWorldSpecSchema,
  type PhysicsWorldInput,
  type PhysicsWorldSpec,
  type BodySpec,
  type JointSpec,
  type ClothSpec,
  type SimulationResult,
  type Sample,
  type BodySample,
  type ContactPairSummary,
  type ContactEvent,
} from './contracts.js';
export { PHYSICAL_MATERIALS_VERSION, RIGID_MATERIALS, CLOTH_MATERIALS, SOFT_MATERIALS, VISUAL_TO_PHYSICAL, physicalFor, materialIssues } from './materials.js';
export { planSteps, stepsPerFrame, samplePath, type StepPlan } from './time.js';
export { canonicalJson, inputFingerprint, stateHash, type SolverIdentity } from './fingerprint.js';
export { unsupported, approximations, type SolverAdapter, type SolverInstance, type SolverCapabilities } from './solver.js';
export { rapierAdapter, loadRapier, RAPIER_CAPABILITIES } from './adapters/rapier.js';
export { simulate, maxStrain, type SimulateOptions, type SimulationRun } from './simulate.js';
export { simulateCached, physicsDir, cacheEnabled, PHYSICS_OUTPUT, type CachedRun } from './cache.js';
export { physicalQc, qcSummary, jointMetrics, QC_THRESHOLDS, type QcCheck, type QcOptions, type QcStatus } from './qc.js';
export { SCENARIOS, runScenario, type Scenario, type ScenarioReport, type Measurement } from './scenarios.js';
export { readBodySkeleton, type BodySkeleton } from './skeleton.js';
export {
  BODY_DENSITY,
  LIMB_DENSITY,
  DE_LEVA_MASS,
  DE_LEVA_COM,
  HINGE_LIMITS,
  buildProxies,
  ragdollWorld,
  sampleCom,
  convexHull,
  polygonMargin,
  capsuleRadiusForMass,
  type CharacterProxies,
  type BodyMeasurements,
  type Segment,
  type RagdollOptions,
} from './character.js';
export { linePlot, resultPlots, contactTable, type Series } from './diagnostics.js';
export { loadCharacter, characterPhysicsRun, type CharacterPhysicsReport, type RagdollReport } from './character-run.js';
