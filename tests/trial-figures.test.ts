/**
 * Trial renders draw the newest figures the library has, or stop (owner's rule of 2026-12-27, CLAUDE.md "Trial renders
 * draw the newest library"). Regression: a look-dev still of a cast with generated bodies was drawn with the procedural
 * figures, because the body data was not in place; one warning among the log lines was all that said so.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { projectDir } from '../src/core/paths.js';
import { trialFigures } from '../src/pipeline/identity-models.js';
import { loadArchive001 } from './helpers.js';

const REPO = path.join(import.meta.dirname, '..');
const testbed = (id: string): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(id), 'project.json'), 'utf8')));

describe('trial renders: the newest figures or none', () => {
  it('returns the models when every cinematic cast member has one', () => {
    const models = { operator: 'op-a', researcher: 'rs-a', security: 'sec-a' };
    expect(trialFigures(testbed('testbed-hybrid-control'), { models, skipped: {} })).toEqual({ models, old: {} });
  });

  it('refuses a cast member that would be drawn by its old figure, with the reason and the way out', () => {
    const prepared = { models: { operator: 'op-a' }, skipped: { security: 'generated body not available: no base.obj', researcher: 'identity model build failed: x' } };
    expect(() => trialFigures(testbed('testbed-hybrid-control'), prepared)).toThrow(
      /old figure.*security: generated body not available: no base\.obj.*researcher: identity model build failed: x.*--as-production/s,
    );
  });

  it('names the cast members that the library has no newer figure of', () => {
    const { models, old } = trialFigures(loadArchive001(), { models: {}, skipped: {} });
    expect(models).toEqual({});
    expect(old).toEqual({ lead: expect.stringContaining('ilse-maren'), tech: expect.stringContaining('jonah-okafor') });
  });

  it('lookdev stops before it draws when the newest figures cannot be built', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-trial-figures-'));
    try {
      const id = 'testbed-tablet-grip';
      const env = { ...process.env, FAE_OUTPUT_DIR: path.join(root, 'output'), FAE_BLENDER: path.join(root, 'no-blender'), FAE_CINEMATIC_IDENTITIES: '' };
      const r = spawnSync(process.execPath, ['--import', 'tsx', path.join(REPO, 'src', 'cli', 'lookdev.ts'), id, 'draft', 'S01:1'], { cwd: REPO, encoding: 'utf8', timeout: 60_000, env });
      expect(r.signal).toBeNull();
      expect(r.stderr).toContain('old figure');
      expect(r.status).toBe(1);
      expect(fs.existsSync(path.join(root, 'output', id, 'lookdev'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
});
