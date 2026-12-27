/**
 * Trial renders draw the newest figures the library has, or stop (owner's rule of 2026-12-27, CLAUDE.md "Trial renders
 * draw the newest library"). Regression: a look-dev still of a cast with generated bodies was drawn with the procedural
 * figures, because the body data was not in place; one warning among the log lines was all that said so.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { projectDir } from '../src/core/paths.js';
import { drawnCast, trialFigures } from '../src/pipeline/identity-models.js';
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
    expect(() => trialFigures(testbed('testbed-hybrid-control'), prepared, '`--other` draws the old ones')).toThrow(
      /old figure.*security: generated body not available: no base\.obj.*researcher: identity model build failed: x.*library; `--other` draws the old ones$/s,
    );
  });

  it('names the cast members that the library has no newer figure of', () => {
    const { models, old } = trialFigures(loadArchive001(), { models: {}, skipped: {} });
    expect(models).toEqual({});
    expect(old).toEqual({ lead: expect.stringContaining('ilse-maren'), tech: expect.stringContaining('jonah-okafor') });
  });

  it('judges only the cast members of the shots that are drawn', () => {
    const spec = testbed('testbed-cinematic-reference');
    const cast = (shots?: string[]) => drawnCast(spec, shots).cast.map((m) => m.id);
    const empty = spec.shots.find((s) => !s.characters.length)!.id;
    const one = spec.shots.find((s) => s.characters.length === 1)!;
    expect(cast()).toEqual(spec.cast.map((m) => m.id));
    expect(cast([empty])).toEqual([]);
    expect(cast([empty, one.id])).toEqual([one.characters[0].cast]);
  });

  // Every command that draws stills for a person to look at. Regression: only lookdev, lookdev-cycles, lookref and grip did
  // it; `fae stills`, lookdev-story and lookdev-cast drew the procedural figures of a cinematic cast and said nothing.
  const TOOLS: Array<[string, string[], string]> = [
    ['lookdev.ts', ['testbed-tablet-grip', 'draft', 'S01:1'], '--as-production'],
    ['main.ts', ['stills', 'testbed-tablet-grip', 'S01:1', '--quality', 'draft'], '--as-production'],
    ['lookdev-story.ts', ['--project', 'testbed-tablet-grip', 'draft'], '--as-production'],
    ['lookdev-cast.ts', ['draft'], '--as-production'],
    ['grip.ts', [], '--no-model'],
  ];
  it('a look-dev command stops before it draws when the newest figures cannot be built, and names its way out', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-trial-figures-'));
    const run = ([tool, args]: (typeof TOOLS)[number], i: number) =>
      new Promise<{ status: number | null; stderr: string }>((done) => {
        const env = { ...process.env, FAE_OUTPUT_DIR: path.join(root, String(i)), FAE_BLENDER: path.join(root, 'no-blender'), FAE_CINEMATIC_IDENTITIES: '' };
        const p = spawn(process.execPath, ['--import', 'tsx', path.join(REPO, 'src', 'cli', tool), ...args], { cwd: REPO, stdio: ['ignore', 'ignore', 'pipe'], timeout: 90_000, env });
        let stderr = '';
        p.stderr.on('data', (d) => (stderr += d));
        p.on('close', (status) => done({ status, stderr }));
      });
    try {
      for (const [i, r] of (await Promise.all(TOOLS.map(run))).entries()) {
        const [tool, , wayOut] = TOOLS[i];
        expect(r.stderr, tool).toContain('the old figure would be drawn');
        expect(r.stderr, tool).toContain(wayOut);
        expect(r.status, tool).toBe(1);
        const drawn = fs.existsSync(path.join(root, String(i))) ? fs.readdirSync(path.join(root, String(i)), { recursive: true }).filter((f) => String(f).endsWith('.png')) : [];
        expect(drawn, tool).toEqual([]);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
