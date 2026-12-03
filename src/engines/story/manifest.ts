/** Manifest of the story engine: versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'story',
  kind: 'engine',
  name: 'Story engine',
  version: '2.0.0',
  contract: '1.0.0',
  purpose: 'Turns a topic into a validated ProductionSpec: structures × worlds × stage tables → composer → critique → scoring; validator for any spec.',
  entry: 'src/engines/story/index.ts',
  inputs: [
    'topic, seed, structure/world choice',
    'ProductionSpec (for validate/critique/script)',
  ],
  outputs: [
    'projects/<id>/project.json (draft spec)',
    'validation issues',
    'critique and scores',
    'script text',
  ],
  dependsOn: {
    render: '^1.0.0',
    character: '^1.0.0',
    audio: '^1.0.0',
  },
  required: true,
  config: [
    'FAE_LLM_URL',
    'FAE_LLM_MODEL',
  ],
  docs: 'docs/engines/story.md',
};
