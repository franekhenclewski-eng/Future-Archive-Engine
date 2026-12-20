/** Public interface of the quality-control engine. Contract: see manifest.ts. */
export { manifest } from './manifest.js';
export { runChecks, productionBlockers, overallStatus, intentionalUniformWindows, type CheckResult, type CheckStatus, type QcInputs } from './checks.js';
export { makePreviews, writeReport, summarize, contextBlockers, type QcReport, type RunContext } from './report.js';
export {
  validateVideo,
  mp4Atoms,
  halfSize,
  validationSummary,
  validationProblems,
  VIDEO_EXPECTATIONS,
  VIDEO_CHECKS,
  VIDEO_VALIDATION_VERSION,
  AAC_AUDIO,
  type VideoValidation,
  type VideoExpect,
  type VideoExpectation,
  type VideoPresetId,
  type VideoCheck,
  type VideoCheckId,
  type VideoCheckStatus,
  type VideoFacts,
  type ValidateOptions,
  type Mp4Atom,
  type Mp4AtomScan,
  type AudioExpectation,
} from './video.js';
export {
  framingIssues,
  exposureVerdict,
  lumaStats,
  subjectWindow,
  centreClipped,
  pickSubject,
  EXPOSURE_ACCEPTED,
  type ShotExposure,
  type SubjectStats,
  type LightingIntent,
  classifyNarrationLine,
  captionSyncIssues,
  type CharacterViewSample,
  type FramingIssue,
  type LineCheck,
} from './analysis.js';
export {
  compareRenders,
  characterMask,
  matteMask,
  erode,
  setLuminanceRatio,
  regionLuminance,
  PARITY_LIMITS,
  type ParityResult,
  type ParityMetric,
  type RgbImage,
  type RenderSet,
  type ParityCause,
  type ParityDiagnosis,
} from './parity.js';
export { regionMetrics, compareRegions, litShadowMasks, type RegionMetrics, type ImageLike } from './color-metrics.js';
export { fidelity, type Fidelity } from './noise.js';
export {
  analyseShot,
  sharpestTile,
  fireflies,
  grain,
  shimmer,
  highPass,
  silhouetteContrast,
  areaResize,
  gradeNoiseFloor,
  withFloor,
  NOT_AUTOMATED,
  FINDING_CLASSES,
  applyDeclarations,
  type DeclaredEffect,
  type Finding,
  type FindingClass,
  type ShotQcContext,
  type ShotQcResult,
  type ShotQcMetrics,
} from './shot-qc.js';
export { temporalAgainstReference, flickerIndex, type TemporalReferenceMetrics, type FlickerIndex } from './temporal.js';
export { classifyComparison, classifyMetric, limitExcess, parseKnownGaps, summariseVerdicts, PARITY_DRIFT, type KnownParityGap, type MetricVerdict, type ParityCategory } from './parity-verdict.js';
export {
  VISUAL_QC_COVERAGE,
  CARRYOVER_COVERAGE,
  CARRYOVER_REGISTERS,
  CARRYOVER_DIR,
  type CoverageEntry,
  type CoverageLevel,
  type CarryoverEntry,
  type Detector,
  type DetectorSource,
} from './coverage.js';
export {
  cameraContinuity,
  rotationAngleDeg,
  type CameraPose,
  type CameraQuantity,
  type CameraFinding,
  type CameraContinuityOptions,
  type CameraContinuityResult,
  type CameraQcLimits,
  type StepSummary,
} from './camera-continuity.js';
export { alphaStats, alphaShare, readAlpha, type AlphaFrame, type AlphaStats } from './alpha.js';
