/** Public renderer-process API of the render engine (headless Chromium). Contract: see ../manifest.ts. */
export {
  RuntimeSession,
  renderShot,
  renderShotFrames,
  measureFeet,
  buildPayload,
  payloadHashOf,
  canaryFrame,
  CHROMIUM_ARGS,
  type OverlapCanary,
  type RendererFingerprint,
  type RenderShotFramesResult,
  type RenderShotResult,
} from './render-shot.js';
export { ensureRuntimeBuilt, runtimeBuildCurrent, runtimeSourceHash, runtimeBundleHash } from './runtime-build.js';
export { renderStills, type StillRequest } from './stills.js';
export { measureShotFeet, freshFrames, type FeetSource, type ShotFootContact } from './foot-contact.js';
