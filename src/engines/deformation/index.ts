/**
 * Public interface of the deformation engine (Stage III Part III, global stage 4). Opt-in: no production stage calls
 * it, and its run modes default to disabled (modes.ts). Contract and versions: manifest.ts; documentation:
 * docs/engines/deformation.md and docs/deformation/.
 */
export { manifest } from './manifest.js';
export { DEFORMATION_MODES, DEFORMATION_MODE_ENV, PRODUCTION_STAGES_USE_DEFORMATION, resolveDeformationMode, type DeformationMode, type ResolvedDeformationMode } from './modes.js';
export {
  DEFORMATION_CONTRACT,
  DEFORMATION_OUTPUT_SCHEMA,
  DEFORMATION_FRAME,
  CorrectiveSpecSchema,
  DeformationConfigSchema,
  DeformationOutputSchema,
  TEMPORAL_MODES,
  type CorrectiveSpec,
  type CorrectiveDiagnostics,
  type DeformationConfig,
  type DeformationConfigInput,
  type DeformationOutput,
  type PoseDeformation,
} from './contracts.js';
export {
  SKINNING_MODES,
  boneDualQuaternions,
  deformMatrices,
  skin,
  skinDualQuaternion,
  skinHybrid,
  skinLinear,
  vertexRotations,
  type BoneDualQuaternions,
  type SkinRig,
  type SkinWeights,
  type SkinningMode,
} from './skinning.js';
export { BODY_PARTS, meshTopology, partOfBone, type BodyPart, type MeshTopology } from './topology.js';
export { selfIntersectingPairs, trianglesIntersect } from './tri-intersect.js';
export {
  C10_REGIONS,
  CONTACT_KINDS,
  c10Topology,
  contactKind,
  diagnoseC10Pose,
  measureC10Pose,
  regionOf,
  type C10PoseDiagnosis,
  type C10PoseMeasure,
  type C10Topology,
  type ContactKind,
} from './c10-mirror.js';
export { RIG_EXPORT_SCHEMA, readRigExport, type ExportedBody, type ExportedPose, type RigExport } from './rig-export.js';
export { localBases, poseFromBases, restBases, basisRotation, quatLog, quatExp, setBasisRotation } from './fk.js';
export { fitRbf, evalRbf, rbfActivations, nearestCenterDistance, cholesky, type RbfModel, type RbfOptions } from './rbf.js';
export { SKINNING_VERSION, bodyIdentity, configFingerprint, poseFingerprint, topologyHash, hashNumbers, hashInts, type BodyIdentity } from './fingerprint.js';
export { TENSION_RELAX_ID, TENSION_RELAX_VERSION, DEFAULT_TENSION_RELAX, tensionRelax, vertexStrain, type TensionRelaxOptions, type TensionRelaxResult } from './correctives/tension-relax.js';
export { CONTACT_ID, CONTACT_VERSION, DEFAULT_CONTACT, resolveContacts, type ContactOptions, type ContactResult, type ContactStep } from './correctives/contact.js';
export { TENSION_RELAX2_VERSION, DEFAULT_TENSION_RELAX2, tensionRelax2, neighbourhoodLimits, type TensionRelax2Options, type TensionRelax2Result } from './correctives/tension-relax2.js';
export { CONTACT2_VERSION, CONTACT21_VERSION, DEFAULT_CONTACT2, resolveContacts2, trianglePenetrationDepth, type Contact2Options, type Contact2Result } from './correctives/contact2.js';
export {
  CONTACT3_SEGMENTS,
  CONTACT3_VERSION,
  DEFAULT_CONTACT3,
  prepareContact3,
  resolveContacts3,
  type Contact3Body,
  type Contact3Options,
  type Contact3Prepared,
  type Contact3Result,
  type Contact3Segment,
  type Contact3TraceEvent,
} from './correctives/contact3.js';
export { TENSION_RELAX3_VERSION, DEFAULT_TENSION_RELAX3, tensionRelax3, type TensionRelax3Options } from './correctives/tension-relax3.js';
export { tensionRelaxCore } from './correctives/tension-relax2.js';
export {
  CONTACT4_VERSION,
  CONTACT41_VERSION,
  CONTACT41_MAX_NORMAL_SWEEPS,
  DEFAULT_CONTACT4,
  DEFAULT_CONTACT41,
  closestPointOnTriangle,
  contact4NormalSweeps,
  contact4Segment,
  prepareContact4,
  resolveContacts4,
  surfaceField,
  type Contact4Body,
  type Contact4Options,
  type Contact41Options,
  type Contact4Prepared,
  type Contact4Result,
  type SurfaceField,
} from './correctives/contact4.js';
export {
  POSE_SPACE_ID,
  POSE_SPACE_VERSION,
  POSE_SPACE_SCHEMA,
  DEFAULT_POSE_SPACE_TRAINING,
  evaluatePoseSpace,
  poseFeatures,
  poseSpaceModelFromJson,
  poseSpaceModelToJson,
  trainPoseSpace,
  type PoseSpaceModel,
  type PoseSpaceRegion,
  type PoseSpaceRegionSpec,
  type PoseSpaceTrainOptions,
  type TrainingSample,
} from './correctives/pose-space.js';
export {
  CORRECTIVES,
  CORRECTIVE_VERSIONS,
  DEFAULT_CORRECTIVES,
  deformPose,
  deformationConfig,
  faceRotations,
  hybridAlpha,
  prepareBody,
  assertSupported,
  resolvedOptions,
  correctiveSpecFromArg,
  skinPose,
  type CorrectiveContext,
  type DeformationBody,
  type PreparedBody,
} from './deform.js';
export { bodyFromExport, modelFingerprints, runDeformation, runFingerprint, type DeformationRun } from './run.js';
/** Benchmarks and measurements run by the CLI (src/cli/deformation.ts); not used by any production path. */
export { benchSkinning, interpolatePose, jointBench, jointBenchStacks, jumpProbe, perfScaling, psdExperiment, seededRandom, subdivideBody, temporalSequence, trainingGrid } from './experiments.js';
/** The correction as a function of time: what a consumer that deforms a moving body calls (Part VI, ADR-051 and ADR-052). */
export { PATH_ENVELOPE, TEMPORAL_BLEND_VERSION, blendFrames, trackDeformer, type PoseTrack, type TrackDeformation, type TrackDeformer, type TrackKey } from './temporal-blend.js';
export { contactDepth, windingAt, type ContactDepth } from './contact-depth.js';
/** Temporal probes (Part V, H1): track continuity, bisection, sub-step path and gain; read-only measurements. */
export {
  TEMPORAL_PROBE_VERSION,
  H1_CRITERION,
  bisectStep,
  correctionAt,
  correctionGain,
  deformTrack,
  h1Step,
  h1StepVerdict,
  maxVertexDelta,
  partMask,
  regionCorrection,
  subStepPath,
  summariseSteps,
  trackCorrectionAt,
  vertexDistance,
  type BisectReport,
  type BisectRow,
  type CorrectionSample,
  type GainReport,
  type H1StepVerdict,
  type OutputContactFrame,
  type PairFrame,
  type ProbeFrame,
  type SubStepReport,
  type TrackOptions,
  type TrackReport,
  type TrackStep,
  type TrackSummary,
} from './temporal-probe.js';
export {
  MAKEHUMAN_BONE_PATTERN,
  MEASURED_BODY_RANGE,
  MEASURED_RANGE_SLACK,
  bodyMeasures,
  bodySupport,
  hierarchyProblems,
  isMakeHumanBone,
  unsupportedReason,
  type BodyMeasures,
  type BodySupport,
} from './support.js';
export {
  DEFAULT_JOINT_VOLUME,
  JOINT_REGIONS,
  JOINT_VOLUME_ID,
  JOINT_VOLUME_VERSION,
  JOINT_VOLUME11_VERSION,
  fadeFromHead,
  jointPatchData,
  jointVolume,
  vertexNormals,
  volumeAbout,
  type JointPatchData,
  type JointRegion,
  type JointVolumeOptions,
  type JointVolumeResult,
} from './correctives/joint-volume.js';
