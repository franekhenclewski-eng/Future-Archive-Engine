/** Manifest of the character engine: versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'character',
  kind: 'engine',
  name: 'Character engine',
  version: '2.7.0',
  contract: '1.5.0',
  purpose: 'Character definitions (anatomy, outfits, helmets), locomotion solver and the in-browser character rig and clips.',
  entry: 'src/engines/character/index.ts',
  inputs: ['cast entries', 'character placements and actions'],
  outputs: ['character rigs inside the render runtime', 'footstep timings for audio', 'resolved character specifications (system/, renderer-independent; not used by productions yet)'],
  dependsOn: {
    render: '^1.0.0',
  },
  required: true,
  config: [],
  docs: 'docs/engines/character.md',
};
