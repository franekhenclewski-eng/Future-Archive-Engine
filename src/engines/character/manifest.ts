/** Manifest of the character engine: versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'character',
  kind: 'engine',
  name: 'Character engine',
  version: '2.10.0',
  contract: '1.7.0',
  purpose: 'Character definitions (anatomy, outfits, helmets), locomotion solver and the in-browser character rig and clips.',
  entry: 'src/engines/character/index.ts',
  inputs: ['cast entries', 'character placements and actions'],
  outputs: [
    'character rigs inside the render runtime',
    'footstep timings for audio',
    'resolved character specifications (system/, renderer-independent; a production uses them only for cast[].body and cast[].appearance)',
  ],
  dependsOn: {
    render: '^1.0.0',
  },
  required: true,
  config: [],
  docs: 'docs/engines/character.md',
  activation: { switch: 'always' },
  // drawing generated clothing and hair in production scenes (look-approval.ts); S3-9 lists what opens it
  features: [{ id: 'production-appearance', flag: 'PRODUCTION_RENDERERS_DRAW_APPEARANCE', production: false, opensWith: 'docs/character-system/PRODUCTION_APPEARANCE.md' }],
};
