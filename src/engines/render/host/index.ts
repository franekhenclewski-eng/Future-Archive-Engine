/** Public renderer-process API of the render engine (headless Chromium). Contract: see ../manifest.ts. */
export { RuntimeSession, renderShot, buildPayload, CHROMIUM_ARGS, type RenderShotResult } from './render-shot.js';
export { ensureRuntimeBuilt, runtimeBuildCurrent, runtimeSourceHash, runtimeBundleHash } from './runtime-build.js';
export { renderStills, type StillRequest } from './stills.js';
