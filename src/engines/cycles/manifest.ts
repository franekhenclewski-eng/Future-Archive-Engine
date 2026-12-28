/** Manifest of the Cycles render backend: versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'cycles',
  kind: 'engine',
  name: 'Cycles render backend (experimental)',
  version: '0.10.0',
  contract: '1.2.0',
  purpose:
    'Renders chosen shots in Blender/Cycles from the scene contract the Three.js runtime resolves: the same spec, set (GLB), camera and lights, with MakeHuman-based cinematic characters. Behind a feature flag.',
  entry: 'src/engines/cycles/index.ts',
  inputs: ['production spec + shot with render.backend = "cycles"', 'character library (cinematic builds)', 'config/render.json profiles'],
  outputs: ['intermediate shot MP4 (same format as the Three.js backend)', 'scene.json contract, set.glb, render report'],
  dependsOn: {
    render: '^1.1.0',
    character: '^2.0.0',
  },
  required: false,
  config: ['config/render.json', 'FAE_CYCLES', 'FAE_BLENDER', 'FAE_CYCLES_DEVICE', 'FAE_CINEMATIC_IDENTITIES'],
  docs: 'docs/engines/cycles.md',
  activation: { switch: 'render-config', key: 'backends.cycles.enabled', env: 'FAE_CYCLES' },
};
