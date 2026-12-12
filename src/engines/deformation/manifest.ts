/** Manifest of the deformation engine (Stage III Part III): versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'deformation',
  kind: 'engine',
  name: 'Character deformation engine',
  version: '0.1.0',
  contract: '1.0.0',
  purpose:
    'Advanced character deformation (opt-in, run modes default disabled): Blender-compatible linear and dual quaternion skinning on CPU, a hybrid of the two, a TypeScript mirror of the C10 deformation measures, a versioned corrective stack (tension relaxation, skin contact, pose-space correctives interpolated by RBF) with per-corrective diagnostics, out-of-range detection, deformation fingerprints and the deformation output contract. Renderer-independent; no production stage calls it.',
  entry: 'src/engines/deformation/index.ts',
  inputs: ['fae.deformation.rig-export/1 (bones, rest matrices, skin weights, bind positions, faces and posed bone matrices exported from a generated body)'],
  outputs: ['fae.deformation.output/1 (corrected positions per pose, diagnostics, fingerprint)', 'output/_deformation/<character>/…'],
  dependsOn: {},
  required: false,
  config: ['FAE_DEFORMATION (disabled | preview | validation; default disabled)'],
  docs: 'docs/engines/deformation.md',
};
