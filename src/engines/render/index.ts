/**
 * Public interface of the render engine — the Node-side contract: asset catalog (shared with the validator)
 * and quality profiles. The renderer process API (Chromium, Playwright) is in ./host/index.ts so that importing
 * the catalog never loads a browser driver. Contract: see manifest.ts.
 */
export { manifest } from './manifest.js';
export {
  environments,
  props,
  resolveAnchor,
  resolveTarget,
  fixedPoint,
  POST_CONTROLS,
  type EnvironmentEntry,
  type PropEntry,
  type FootstepSurface,
  type TargetResolution,
  type TargetContext,
} from './library/catalog.js';
export { LAB_CONSOLE, LAB_LAYOUT_VERSION, labSurfaces, type Surface } from './library/layouts/lab-interior.js';
export { FLOORS, floorAt, inShape, movedBy, objectAt, objectsIn, type SetFloor, type SetObject, type Shape, type FloorHere } from './library/floors.js';
export {
  QUALITY,
  QUALITY_ORDER,
  QUALITY_VERSIONS,
  DELIVERY_QUALITIES,
  WORKER_MEMORY_MB,
  isQualityName,
  ladderIssues,
  qualityLadderIssues,
  assertDeliveryProfile,
  profileHash,
  type QualityName,
} from './profiles.js';
export type { QualityProfile, LightingExperiment } from './runtime/context.js';
