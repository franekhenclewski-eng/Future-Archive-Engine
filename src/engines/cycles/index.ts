/**
 * Public interface of the Cycles render backend (experimental, behind a feature flag). Contract: see manifest.ts.
 *
 *  - cyclesBlockers(spec, shot): why a shot cannot use this backend (validator and runner);
 *  - buildSceneContract(...): scene.json + set.glb for one shot, from the Three.js runtime;
 *  - renderShotCycles(...): render one shot in Blender into the same intermediate MP4 the Three.js backend makes;
 *  - findBlender / detectHardware / chooseDevice: locate Blender, list CPU/GPU devices, pick one;
 *  - profileFor / renderSize: render profiles from config/render.json.
 */
export { manifest } from './manifest.js';
export { cyclesBlockers, buildSceneContract, resolveCharacters, UnsupportedShotError, SUPPORTED_ACTIONS, SUPPORTED_HOLDING } from './contract.js';
export { findBlender, detectHardware, chooseDevice, runBlender, parseBlenderVersion, versionAtLeast, GPU_PREFERENCE, PY_DIR, type BlenderInstall, type HardwareReport } from './blender.js';
export { profileFor, renderSize, type RunQuality } from './profiles.js';
export { renderShotCycles, cyclesSourceHash, type CyclesShotResult } from './render-shot.js';
