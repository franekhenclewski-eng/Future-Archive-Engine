/** Manifest of the editing engine: versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'editing',
  kind: 'engine',
  name: 'Editing engine',
  version: '1.1.0',
  contract: '1.0.0',
  purpose: 'Captions (ASS/SRT, safe-area layout), documentary graphics and the final composition and delivery encode.',
  entry: 'src/engines/editing/index.ts',
  inputs: [
    'shot intermediates',
    'mix.wav',
    'placed narration lines',
    'Timeline',
  ],
  outputs: [
    'output/<id>/final/<id>.mp4',
    'subtitles .ass/.srt',
    'layout boxes for QC',
  ],
  dependsOn: {
    audio: '^1.0.0',
  },
  required: true,
  config: [],
  docs: 'docs/engines/editing.md',
};
