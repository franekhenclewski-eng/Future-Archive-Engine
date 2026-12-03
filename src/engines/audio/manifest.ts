/** Manifest of the audio engine: versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'audio',
  kind: 'engine',
  name: 'Audio engine',
  version: '2.0.0',
  contract: '1.0.0',
  purpose: 'Narration (TTS adapters, treatment, fit), 39 procedural SFX, set acoustics, 4 music cues, ducking and −14 LUFS mastering.',
  entry: 'src/engines/audio/index.ts',
  inputs: [
    'ProductionSpec',
    'Timeline',
    'narration provider',
  ],
  outputs: [
    'output/<id>/audio/mix.wav',
    'stems',
    'cues.json',
    'placed narration lines',
  ],
  dependsOn: {
    render: '^1.0.0',
    character: '^1.0.0',
    models: '^1.0.0',
  },
  required: true,
  config: [
    'FAE_OFFLINE',
    'FAE_TTS_APPROVED (external providers only; needs user approval)',
  ],
  docs: 'docs/engines/audio.md',
};
