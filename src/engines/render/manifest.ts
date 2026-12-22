/** Manifest of the render engine: versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'render',
  kind: 'engine',
  name: 'Render engine',
  version: '2.7.0',
  contract: '1.6.0',
  purpose: 'Three.js runtime in headless Chromium (SwiftShader): sets, props, lighting, camera, post. Renders shots and stills; owns the asset catalog shared with the validator.',
  entry: 'src/engines/render/index.ts',
  inputs: ['ProductionSpec shot', 'quality profile'],
  outputs: ['output/<id>/shots/<shot>.mp4 (intermediate)', 'stills PNG', 'runtime inspection data (framing)'],
  dependsOn: {
    character: '^2.0.0',
  },
  required: true,
  config: [],
  docs: 'docs/engines/render.md',
  activation: { switch: 'always' },
};
