/**
 * Public interface of the motion engine (Stage III Part IV, global stage 4). Validation only: no production stage calls
 * it, and its run modes default to disabled (modes.ts). Contract and versions: manifest.ts; documentation:
 * docs/engines/motion.md and docs/motion/.
 *
 * Modules, bottom up: math (vectors, quaternions, transforms) → skeleton (rig identity, joint mapping, validation,
 * forward kinematics) → anatomy (joint frames, anatomical angles, limits) → ik (two-bone, spine and body reach, pole,
 * feet) → stance and balance (neutral stance, feet, centre of mass, support polygon) → blend and retarget (crossfades,
 * masks and layers; clip transfer between rigs) → locomotion (footstep plans, foot roll, root trajectory, gait
 * synthesis) → objects, grasp and interaction (surfaces and props, the grasp lifecycle, interaction primitives) →
 * track, qc and recovery (the fae.motion.track/1 contract, deterministic motion QC, conservative repair) → scenario
 * (the reference cup sequence) → fingerprint (cache keys and track hashes); ragdoll-walk (a walk on the physics
 * engine's ragdoll).
 */
export { manifest } from './manifest.js';
export * from './modes.js';
export * from './math.js';
export * from './skeleton.js';
export * from './anatomy.js';
export * from './ik.js';
export * from './stance.js';
export * from './balance.js';
export * from './blend.js';
export * from './retarget.js';
export * from './locomotion.js';
export * from './objects.js';
export * from './grasp.js';
export * from './interaction.js';
export * from './track.js';
export * from './qc.js';
export * from './recovery.js';
export * from './scenario.js';
export * from './fingerprint.js';
export * from './ragdoll-walk.js';
