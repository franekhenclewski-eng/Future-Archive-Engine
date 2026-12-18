/** Manifest of the local model integration: versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'models',
  kind: 'integration',
  name: 'Local model integration',
  version: '1.1.0',
  contract: '1.1.0',
  purpose: 'Download/cache of free local models (Kokoro-82M, Whisper base.en; Apache-2.0), pinned by Hugging Face commit and SHA-256, and Whisper ASR. No network after the first fetch.',
  entry: 'src/integrations/models/index.ts',
  inputs: ['model id'],
  outputs: ['assets/cache/hf (not committed)', 'transcripts'],
  dependsOn: {},
  required: false,
  config: ['FAE_MODEL_CACHE', 'FAE_OFFLINE', 'HTTPS_PROXY'],
  docs: 'docs/engines/models.md',
  activation: { switch: 'engines-config', off: 'no model is downloaded, as with FAE_OFFLINE=1; cached models are still used' },
};
