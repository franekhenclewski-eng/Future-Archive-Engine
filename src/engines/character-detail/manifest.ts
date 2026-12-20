/** Manifest of the character detail engine (Stage III Part V, global stage 4): versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'character-detail',
  kind: 'engine',
  name: 'Character detail engine',
  version: '0.3.0',
  contract: '2.2.0',
  purpose:
    'Character appearance detail for validation (opt-in, run modes default disabled): canonical character regions mapped from every existing region vocabulary, data-driven coverage by equipment and garments (helmet with opaque, clear or open visor, hood, gloves, boots, clothing, mask), multi-state visibility and occlusion per component, a render/simulation dependency graph that keeps render detail apart from simulation detail, screen-space LOD with a deterministic per-shot schedule (hysteresis, prewarm, crossfade), content-keyed evaluation caches, facial regions and landmarks, facial/jaw/eye/scalp/hair rig compatibility contracts, eye and oral anatomy validation, a reusable hair system (groom, guide strands, cards, shells, collision, equipment containment) with deterministic approximate dynamics, approximate secondary dynamics, and identity consistency checks. Renderer-independent; no production stage calls it.',
  entry: 'src/engines/character-detail/index.ts',
  inputs: [
    'fae.motion.track/1 (head and body bone transforms per frame)',
    'fae.character-detail.head-export/1 (head, eye, teeth, tongue and hair geometry exported from a generated body in Blender)',
    'the character engine’s appearance catalog (garment, hair and equipment items)',
    'fae.character-detail.body-export/1 (upper body exported from a generated body by blender/body_export.py: the hair torso collider)',
  ],
  outputs: ['visibility, detail and LOD plans per shot', 'hair guide strands and approximate dynamics', 'validation reports under output/_detail/…'],
  dependsOn: {
    character: '^1.5.0',
    deformation: '^1.2.0',
    physics: '^1.0.0',
    motion: '^1.0.0',
  },
  required: false,
  config: ['FAE_CHARACTER_DETAIL (disabled | preview | validation; default disabled)'],
  docs: 'docs/engines/character-detail.md',
  activation: { switch: 'run-mode', env: 'FAE_CHARACTER_DETAIL', production: false, opensWith: 'docs/character-detail/README.md' },
};
