/** Manifest of the deformation engine (Stage III Parts III–V, global stage 4): versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'deformation',
  kind: 'engine',
  name: 'Character deformation engine',
  version: '0.4.0',
  contract: '1.4.0',
  purpose:
    'Advanced character deformation (opt-in, run modes default disabled): Blender-compatible linear and dual quaternion skinning on CPU, a hybrid of the two, a TypeScript mirror of the C10 deformation measures, a versioned corrective stack (tension relaxation and skin contact, 2.0.0 without yes-or-no decisions by default, continuous but with a high gain on deep sliding contact in animation; an experimental 2.1.0 that is 2.0.0 with head vertices pinned; an experimental volumetric skin contact 3.0.0 without iteration, an experimental surface skin contact 4.0.0 (depth behind the partner skinned surface, fixed passes) and its experimental 4.1.0 (smoothed partner normals), tension relaxation 3.0.0 (continuous projection count), joint volume and pose-space correctives interpolated by RBF opt-in), pure temporal probes (frame tracks with output pair counts, bisection, sub-step paths, gain, the H1 criterion per frame step) with per-corrective diagnostics, body and rig support checks that refuse a corrective that cannot run, out-of-range detection, deformation fingerprints and the deformation output contract. Renderer-independent; no production stage calls it.',
  entry: 'src/engines/deformation/index.ts',
  inputs: ['fae.deformation.rig-export/1 (bones, rest matrices, skin weights, bind positions, faces and posed bone matrices exported from a generated body)'],
  outputs: ['fae.deformation.output/1 (corrected positions per pose, diagnostics, fingerprint)', 'output/_deformation/<character>/…'],
  dependsOn: {},
  required: false,
  config: ['FAE_DEFORMATION (disabled | preview | validation; default disabled)'],
  docs: 'docs/engines/deformation.md',
  activation: { switch: 'run-mode', env: 'FAE_DEFORMATION', production: false, opensWith: 'docs/deformation/FEATURE_FLAGS.md' },
};
