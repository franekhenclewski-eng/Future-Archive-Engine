// Quality names given on the command line outside `--quality` of the command modules: the look-dev helper
// (src/cli/lookdev.ts, quality as its second argument) and `fae exposure` refuse an unknown name with the message of
// qualityOpt (src/cli/command.ts), before they read a project or render anything.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { qualityArg, qualityOpt } from '../src/cli/command.js';
import { parseArgs } from '../src/cli/args.js';

const REPO = path.join(import.meta.dirname, '..');
const TSX = path.join(REPO, 'node_modules', '.bin', 'tsx');
const UNKNOWN = 'unknown quality "bogus" (draft, preview, high, final)';

/** Runs a CLI script on a scratch copy of a testbed project, with its own output directory. */
function onScratchProject<T>(fn: (run: (script: string, args: string[]) => SpawnSyncReturns<string>, id: string, out: string) => T): T {
  const id = 'testbed-tablet-grip';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cli-quality-'));
  try {
    fs.mkdirSync(path.join(root, 'projects', id), { recursive: true });
    fs.copyFileSync(path.join(REPO, 'testbeds', id, 'project.json'), path.join(root, 'projects', id, 'project.json'));
    const env = { ...process.env, FAE_PROJECTS_DIR: path.join(root, 'projects'), FAE_OUTPUT_DIR: path.join(root, 'output') };
    return fn((script, args) => spawnSync(TSX, [path.join(REPO, 'src', 'cli', script), ...args], { encoding: 'utf8', timeout: 30_000, env }), id, path.join(root, 'output'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('quality names on the command line', () => {
  it('qualityArg refuses an unknown name with the message of --quality', () => {
    expect(qualityArg('draft')).toBe('draft');
    expect(() => qualityArg('bogus')).toThrow(UNKNOWN);
    expect(() => qualityOpt(parseArgs(['render', 'x', '--quality=bogus']))).toThrow(UNKNOWN);
    expect(qualityOpt(parseArgs(['render', 'x']))).toBe('final');
  });

  // Regression (verifier of Graphify finding G7-40, pull request 7): lookdev.ts cast its quality argument to a quality
  // name unchecked, so an unknown name reached the renderer as an undefined profile: it built the runtime, launched
  // Chromium and failed with "TypeError: Cannot read properties of undefined (reading 'width')".
  it('lookdev refuses an unknown quality before it renders, naming the qualities', () => {
    onScratchProject((run, id, out) => {
      const r = run('lookdev.ts', [id, 'bogus', 'S01:1']);
      expect(r.signal).toBeNull();
      expect(r.stderr).toContain(UNKNOWN);
      expect(r.stderr).not.toContain('TypeError');
      expect(r.status).toBe(1);
      expect(fs.existsSync(path.join(out, id, 'lookdev'))).toBe(false);
    });
  }, 60_000);

  // Regression (same review): `exposure --quality=bogus` answered "exposure previews run at draft or preview quality;
  // final quality is for approved films", which reads as if the typo were the final quality.
  it('exposure refuses an unknown --quality as unknown, and a known one other than draft or preview by its own rule', () => {
    onScratchProject((run, id, out) => {
      const bogus = run('main.ts', ['exposure', id, '--quality=bogus']);
      expect(bogus.stderr).toContain(UNKNOWN);
      expect(bogus.stderr).not.toContain('final quality is for approved films');
      expect(bogus.status).toBe(1);
      for (const q of ['final', 'high']) {
        const known = run('main.ts', ['exposure', id, '--quality', q]);
        expect(known.stderr).toContain('exposure previews run at draft or preview quality; final quality is for approved films');
        expect(known.status).toBe(1);
      }
      expect(fs.existsSync(path.join(out, id, 'lookdev'))).toBe(false);
    });
  }, 90_000);

  // Regression (verifier of the lookdev fix above): six more look-dev and benchmark scripts cast their quality argument
  // to a quality name unchecked; an unknown name failed later with "TypeError: Cannot read properties of undefined
  // (reading 'width')" or rendered nothing useful. Each now refuses it with the message of --quality.
  it('the look-dev, parity, reference and benchmark scripts refuse an unknown quality, naming the qualities', () => {
    onScratchProject((run, id) => {
      const cases: Array<[string, string[]]> = [
        ['lookdev-story.ts', ['--project', id, 'bogus']],
        ['bench-render.ts', ['bogus']],
        ['lookdev-cycles.ts', [id, 'bogus', 'S01:1']],
        ['parity.ts', [id, 'bogus', 'S01:1']],
        ['lookref.ts', [id, 'bogus', 'S01:1']],
        ['baseline.ts', [id, 'bogus']],
      ];
      for (const [script, args] of cases) {
        const r = run(script, args);
        expect({ script, signal: r.signal, status: r.status, unknown: r.stderr.includes(UNKNOWN) }).toEqual({ script, signal: null, status: 1, unknown: true });
      }
    });
  }, 240_000);
});
