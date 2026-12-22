/** Manifest of the motion engine (Stage III Part IV, global stage 4): versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'motion',
  kind: 'engine',
  name: 'Character motion engine',
  version: '0.4.0',
  contract: '1.1.0',
  purpose:
    'Character motion for validation (opt-in, run modes default disabled): skeleton identity and joint mapping checks, anatomical joint frames and limits, animation blending and layers, retargeting, root motion, locomotion with planted feet, inverse kinematics, centre of mass and support, a dynamic grasp lifecycle and interaction primitives over the character engine’s grasp solver, deterministic motion QC and recovery, a walk that drives the physics engine’s ragdoll, and the fae.motion.track/1 contract. Renderer-independent; no production stage calls it.',
  entry: 'src/engines/motion/index.ts',
  inputs: ['fae.deformation.rig-export/1 (bones and rest matrices of a generated body)', 'interaction objects and grasp plans (character engine)'],
  outputs: ['fae.motion.track/1 (per-frame bone matrices, contacts, attachments, stage records)', 'output/_motion/<scenario>/…'],
  dependsOn: {
    character: '^1.7.0',
    physics: '^1.0.0',
    deformation: '^1.0.0',
  },
  required: false,
  config: ['FAE_MOTION (disabled | preview | validation; default disabled)'],
  docs: 'docs/engines/motion.md',
  activation: { switch: 'run-mode', env: 'FAE_MOTION', production: false, opensWith: 'docs/motion/README.md' },
};
