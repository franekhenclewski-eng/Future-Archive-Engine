/** Manifest of the quality-control engine: versions, contract, dependencies. See src/core/engine.ts. */
import type { EngineManifest } from '../../core/engine.js';

export const manifest: EngineManifest = {
  id: 'qc',
  kind: 'engine',
  name: 'Quality-control engine',
  version: '2.6.0',
  contract: '1.4.0',
  purpose: 'Automated checks on a composed film (technical PASS/WARN/FAIL) and the separate production-readiness verdict. Never approves a film.',
  entry: 'src/engines/qc/index.ts',
  inputs: ['final MP4', 'spec', 'timeline', 'cue sheet', 'subtitle layout', 'framing samples', 'foot-contact measurements of the shots'],
  outputs: ['output/<id>/qc/report.json + report.md', 'preview frames and contact sheet'],
  dependsOn: {
    audio: '^1.0.0',
    character: '^2.0.0',
    editing: '^1.0.0',
    story: '^1.0.0',
    models: '^1.0.0',
  },
  required: true,
  config: ['FAE_OFFLINE'],
  docs: 'docs/engines/qc.md',
  activation: { switch: 'always' },
};
