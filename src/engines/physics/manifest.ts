/** Manifest of the physics engine (Stage III Part I): versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'physics',
  kind: 'engine',
  name: 'Physics engine',
  version: '0.1.0',
  contract: '1.0.0',
  purpose:
    'Physical foundation (opt-in): SI world specs, fixed-step deterministic simulation through solver adapters (Rapier), rigid and articulated bodies, cloth and FEM soft bodies, physical materials, character proxies, fingerprints, checkpoints, physical QC P01–P15 and benchmarks. No production stage calls it yet.',
  entry: 'src/engines/physics/index.ts',
  inputs: ['PhysicsWorldSpec (JSON)', 'generated body report and skeleton (character engine)'],
  outputs: ['output/_physics/<id>/<fingerprint>/result.json', 'qc.json', 'diagnostics (SVG)'],
  dependsOn: {
    character: '^1.5.0',
  },
  required: false,
  config: ['FAE_PHYSICS_CACHE (off = always re-simulate)'],
  docs: 'docs/engines/physics.md',
};
