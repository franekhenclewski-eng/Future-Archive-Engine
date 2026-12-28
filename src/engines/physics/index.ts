/**
 * Public interface of the physics engine (Stage III Parts I–II, global stage 4). Opt-in: no production stage calls it.
 * Contract and versions: manifest.ts; documentation: docs/physics/README.md.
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
export { unsupported, approximations, refusalsOf, type SolverAdapter, type SolverInstance, type SolverCapabilities } from './solver.js';
export { rapierAdapter, loadRapier, RAPIER_CAPABILITIES } from './adapters/rapier.js';
export {
  joltAdapter,
  loadJolt,
  joltRefusals,
  joltApproximations,
  JOLT_CAPABILITIES,
  JOLT_PACKAGE,
  JOLT_VERSION,
  JOLT_BUILD,
  JOLT_MAX_BODIES,
  JOLT_MAX_CONTACT_CONSTRAINTS,
  JOLT_MIN_RESTITUTION_SPEED,
  JOLT_PENETRATION_SLOP,
} from './adapters/jolt.js';
export { SOLVERS, DEFAULT_SOLVER, solverAdapter, type SolverId } from './solvers.js';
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

// ── Part II: garment–body contact, layers, equipment attachment, foot anchoring (docs/physics/README.md) ──────────
export * from './garment/contracts.js';
export { MeshBvh, closestOnTriangle, crossingTriangles, meshEdges, triNormal, vertexNormals, type TriMesh, type Nearest } from './garment/mesh.js';
export { BodySurface, type SurfaceHit } from './garment/body-surface.js';
export { bodyRegions, regionOfBone, sideOfBone, regionName, sideName, regionLabel, regionDistances, JOINT_RADIUS, type BodyRegionMap, type Side } from './garment/regions.js';
export { GARMENT_MATERIALS_VERSION, GARMENT_MATERIALS, FABRIC_TO_GARMENT, STAGE2_LAYER_MATERIAL, garmentMaterial, garmentMaterialIssues, type GarmentMaterial } from './garment/materials.js';
export { resolveLayers, type LayeredGarment, type LayerPlan } from './garment/layers.js';
export { bindMesh, applyBinding, type MeshBinding } from './garment/render-binding.js';
export {
  GARMENT_FIT_VERSION,
  DEFAULT_FIT_OPTIONS,
  GarmentFit,
  type FitBody,
  type FitCollider,
  type FitGarment,
  type FitGarmentStats,
  type FitInput,
  type FitMotion,
  type FitOptions,
  type FitPose,
  type FitResult,
  type FitStats,
} from './garment/fit.js';
export { type GarmentCover, type ProjectionOptions, type ProjectionStats } from './garment/project.js';
export { DRESSED_SCHEMA, parseDressed, readDressed, toMesh, bodyMesh, itemMesh, type DressedPoses, type DressedItem } from './garment/dressed.js';
export { measurePose, c5Checks, C5_FRACTION_LIMIT, type C5Check, type ItemContact, type PokeResult, type PoseContact, type PoseOverride } from './garment/measure.js';
export { buildDressedSystem, dressedRelations, solveDressedPose, type DressedSolveOptions, type DressedSystem, type PoseSolve } from './garment/dressed-solve.js';
export {
  EQUIPMENT_VERSION,
  attachmentDynamics,
  attachmentWorld,
  dressedParts,
  fitCollider,
  partContact,
  rotateWithPart,
  seatPart,
  type AttachmentDynamics,
  type EquipmentPart,
  type FrameMotion,
  type PartContact,
  type SeatOptions,
  type SeatResult,
  type SurfaceLayer,
} from './garment/equipment.js';
export { GARMENT_MODE_ENV, PRODUCTION_STAGES_USE_GARMENT_PHYSICS, resolveGarmentMode, type ModeRequest, type ResolvedMode } from './garment/modes.js';
export { garmentFingerprint, systemFingerprint, hashNumbers, physicalMaterial, type GarmentFingerprintInput } from './garment/fingerprint.js';
export { garmentQc, garmentQcSummary, GARMENT_QC_THRESHOLDS, type GarmentQcCheck, type GarmentQcOptions, type GarmentQcStatus } from './garment/qc.js';
export { toRenderer, type PositionsByItem, type RendererGeometry, type RendererTarget } from './garment/convert.js';
export { GARMENT_RUN_VERSION, garmentDir, posedParts, runDressed, runSummary, solvePoseWithParts, type GarmentResult, type GarmentRun, type GarmentRunOptions, type PoseRun } from './garment/run.js';
export {
  FOOT_CONTACT_VERSION,
  classifyFeet,
  footReport,
  footTracksFromResult,
  plantedIntervals,
  standingTrack,
  withFootAnchors,
  type Foot,
  type FootBodies,
  type FootReport,
  type FootTrackSample,
  type FootTracks,
  type PlantInterval,
} from './foot-contact.js';
export { withSurfacePart, blendedSequence, type SurfacePartSpec } from './garment/surface-part.js';
export { runBenchCase, type BenchCase, type BenchInput, type BenchReport } from './garment/bench.js';
export {
  DIAG_COLOURS,
  contactMarkers,
  dressedLayers,
  frameOf,
  rasterLayers,
  sideBySide,
  sliceSvg,
  sliceZ,
  type DiagFrame,
  type DiagImage,
  type DiagLayer,
  type DiagMarker,
  type DiagView,
} from './garment/diagnostics.js';
export { LOADED_FEET, footAnchorComparison, footChecks, footPlots, footStepCase, loadedFeetWorld, type FootCheck, type FootComparison, type FootRunRow } from './foot-run.js';
export { SYNTHETIC, syntheticDressed, type SyntheticOptions } from './garment/synthetic.js';
