/**
 * Public interface of the Cycles render backend (experimental, behind a feature flag). Contract: see manifest.ts.
 *
 *  - cyclesBlockers(spec, shot): why a shot cannot use this backend (validator and runner);
 *  - buildSceneContract(...): scene.json + set.glb for one shot, from the Three.js runtime;
 *  - renderShotCycles(...): render one shot in Blender into the same intermediate MP4 the Three.js backend makes;
 *  - measureKeptCyclesFeet(...): the foot contact of a finished shot, from the samples its report kept;
 *  - bakeShotFeet(...): the foot contact of a shot from the characters Blender builds and keys, without a picture;
 *  - findBlender / detectHardware / chooseDevice: locate Blender, list CPU/GPU devices, pick one;
 *  - profileFor / renderSize: render profiles from config/render.json;
 *  - ensureIdentityAsset / identityAsset: the builder's skinned model + reference measurements per identity.
 */
export { manifest } from './manifest.js';
export { cyclesBlockers, buildSceneContract, resolveCharacters, UnsupportedShotError, SUPPORTED_ACTIONS, SUPPORTED_HOLDING } from './contract.js';
export { loadBlenderEnv, blenderForRole, BLENDER_ROLES, BlenderEnvConfig, type BlenderRole } from './blender-env.js';
export { findBlender, detectHardware, chooseDevice, runBlender, parseBlenderVersion, versionAtLeast, GPU_PREFERENCE, PY_DIR, type BlenderInstall, type HardwareReport } from './blender.js';
export { profileFor, renderSize, cyclesLadderIssues, type RunQuality } from './profiles.js';
export { renderShotCycles, measureKeptCyclesFeet, footContactWarning, FOOT_WARNING, type CyclesShotResult } from './render-shot.js';
export { bakeContract, bakeShotFeet } from './bake.js';
export { CYCLES_ENTRY, cyclesSourceFiles, cyclesSourceHash, cyclesAssetPinsHash, cyclesAdapterFacts, GRADE_SOURCES, gradeSourceHash, contractForReuse, cyclesReuseKey } from './fingerprint.js';
export {
  ensureIdentityAsset,
  staleIdentityAssets,
  pruneSuperseded,
  identityAsset,
  identityAssetReady,
  identitySourceHash,
  identityAssetName,
  IDENTITY_ASSET_ROOT,
  IDENTITY_SOURCES,
  type IdentityAsset,
} from './identity-assets.js';
