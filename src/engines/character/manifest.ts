/** Manifest of the character engine: versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'character',
  kind: 'engine',
  name: 'Character engine',
  version: '2.0.0',
  contract: '1.0.0',
  purpose: 'Character definitions (anatomy, outfits, helmets), locomotion solver and the in-browser character rig and clips.',
  entry: 'src/engines/character/index.ts',
  inputs: [
    'cast entries',
    'character placements and actions',
  ],
  outputs: [
    'character rigs inside the render runtime',
    'footstep timings for audio',
  ],
  dependsOn: {
    render: '^1.0.0',
  },
  required: true,
  config: [],
  docs: 'docs/engines/character.md',
};
