/** Manifest of the physics engine (Stage III Parts I–II, global stage 4): versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'physics',
  kind: 'engine',
  name: 'Physics engine',
  version: '0.2.0',
  // 1.1.0: solver selection by name (solvers.ts), the optional `refusals` member of SolverAdapter and the optional Jolt
  // adapter (additive). `version` stays: it is hashed into every Part I input fingerprint and no Rapier result changes.
  contract: '1.1.0',
  purpose:
    'Physical foundation (opt-in): SI world specs, fixed-step deterministic simulation through solver adapters (Rapier, the default; Jolt, an optional rigid-body solver chosen by name), rigid and articulated bodies, cloth and FEM soft bodies, physical materials, character proxies, fingerprints, checkpoints, physical QC P01–P15 and benchmarks; garment–body contact on the body surface with explicit layers, equipment attachment contracts, foot anchoring, garment QC G01–G13 and renderer-independent garment results (Part II, run modes default disabled). No production stage calls it yet.',
  entry: 'src/engines/physics/index.ts',
  inputs: ['PhysicsWorldSpec (JSON)', 'generated body report and skeleton (character engine)', 'fae.physics.dressed-poses/1 (dressed character export)'],
  outputs: ['output/_physics/<id>/<fingerprint>/result.json', 'qc.json', 'diagnostics (SVG)', 'output/_physics/garment/<character>/<pose>.<fingerprint>.json'],
  dependsOn: {
    character: '^2.0.0',
  },
  required: false,
  config: ['FAE_PHYSICS_CACHE (off = always re-simulate)', 'FAE_GARMENT_PHYSICS (disabled | preview | validation; default disabled)'],
  docs: 'docs/engines/physics.md',
  // garment physics (Part II); the Part I commands of the physics CLI are validation tools that no production stage calls
  activation: { switch: 'run-mode', env: 'FAE_GARMENT_PHYSICS', production: false, opensWith: 'docs/physics/FEATURE_FLAGS.md' },
};
