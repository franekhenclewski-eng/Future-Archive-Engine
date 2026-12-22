/**
 * The pipeline seams (ADR-044): the runner re-exports the moved names unchanged, the stage order, the guards that refuse
 * run options the pipeline cannot honour yet, the preflight stub's detail, a signal module that loads no pipeline code,
 * and the frame-persistence defaults of config/render.json.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as runner from '../src/pipeline/runner.js';
import * as runContext from '../src/pipeline/run-context.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import { validateStage } from '../src/pipeline/stages/prepare.js';
import { loadSpec } from '../src/pipeline/production.js';
import { Logger } from '../src/core/logger.js';
import * as state from '../src/pipeline/state.js';
import * as signals from '../src/pipeline/run-signals.js';
import { PermanentError } from '../src/pipeline/cache.js';
import { assertFrameOptionsAvailable } from '../src/pipeline/shot-render.js';
import { assertAudioOptionsAvailable } from '../src/pipeline/stages/audio.js';
import { preflightDetail } from '../src/pipeline/stages/preflight.js';
import { RenderConfig, loadRenderConfig } from '../src/core/config.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-seams-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('pipeline seams', () => {
  it('the runner re-exports the moved names as the same objects', () => {
    expect(runner.STAGES).toBe(runContext.STAGES);
    expect(runner.shotFile).toBe(state.shotFile);
    expect(runner.onInterruption).toBe(signals.onInterruption);
  });

  it('runs preflight after script approval and register after QC', () => {
    expect([...runContext.STAGES]).toEqual(['validate', 'script-approval', 'preflight', 'bodies', 'runtime', 'framing', 'render', 'audio', 'captions', 'compose', 'qc', 'register', 'film-approval']);
  });

  // WP4 (ADR-037) implemented kept frames and frame ranges: the guard now refuses only what cannot be honoured
  it('accepts kept frames, and a frame range of exactly one selected shot; refuses the rest with a permanent error', () => {
    expect(() => assertFrameOptionsAvailable({ frames: 'png' })).not.toThrow();
    expect(() => assertFrameOptionsAvailable({ frames: 'none' })).not.toThrow();
    expect(() => assertFrameOptionsAvailable({})).not.toThrow();
    expect(() => assertFrameOptionsAvailable({ frameRange: { first: 0, last: 3 }, only: ['S01'] })).not.toThrow();
    expect(() => assertFrameOptionsAvailable({ frameRange: { first: 0, last: 3 } })).toThrow(PermanentError);
    expect(() => assertFrameOptionsAvailable({ frameRange: { first: 0, last: 3 } })).toThrow('a frame range (--frames a-b) needs exactly one shot (--shot S)');
    expect(() => assertFrameOptionsAvailable({ frameRange: { first: 0, last: 3 }, only: ['S01', 'S02'] })).toThrow(PermanentError);
    expect(() => assertFrameOptionsAvailable({ frameRange: { first: 4, last: 3 }, only: ['S01'] })).toThrow('--frames 4-3 is not a frame range');
    expect(() => assertFrameOptionsAvailable({ frames: 'none', frameRange: { first: 0, last: 3 }, only: ['S01'] })).toThrow(/cannot run with --frames none/);
    expect(() => assertFrameOptionsAvailable({ frames: 'tiff' as never })).toThrow(PermanentError);
  });

  it('accepts a film without audio (--audio none, ADR-039) and refuses an audio mode it does not know', () => {
    expect(() => assertAudioOptionsAvailable({ audio: 'none' })).not.toThrow();
    expect(() => assertAudioOptionsAvailable({ audio: 'mix' })).not.toThrow();
    expect(() => assertAudioOptionsAvailable({})).not.toThrow();
    expect(() => assertAudioOptionsAvailable({ audio: 'surround' as RunOptions['audio'] })).toThrow(PermanentError);
  });

  // Regression: `--audio none` was refused only by the audio stage, after the whole render (about 25 minutes at final),
  // and `--frames png` only once the runtime was built and the framing preflight had run. `--audio none` is honoured
  // now (ADR-039); an audio mode the pipeline does not know is refused the same early way.
  it('refuses those options in the validate stage, before any work (no script.md written, nothing rendered)', async () => {
    const id = 'testbed-temporal-reference';
    const projects = path.join(tmp, 'projects');
    fs.mkdirSync(path.join(projects, id), { recursive: true });
    fs.copyFileSync(path.join('testbeds', id, 'project.json'), path.join(projects, id, 'project.json'));
    vi.stubEnv('FAE_PROJECTS_DIR', projects);
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'out'));
    try {
      const ctx = (opts: RunOptions) => ({ projectId: id, spec: loadSpec(id), opts, log: new Logger('test', { quiet: true }) }) as unknown as RunContext;
      for (const opts of [
        { quality: 'draft', audio: 'surround' },
        { quality: 'draft', frameRange: { first: 0, last: 3 } },
      ] as RunOptions[]) {
        const err = await validateStage(ctx(opts)).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(PermanentError);
        expect((err as Error).message).toMatch(/^(--audio takes mix or none, not "surround"|a frame range \(--frames a-b\) needs exactly one shot \(--shot S\))$/);
        expect(fs.existsSync(path.join(projects, id, 'script.md'))).toBe(false);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses a run whose output directory belongs to another projects tree before it records anything', async () => {
    const id = 'testbed-temporal-reference';
    const projects = path.join(tmp, 'projects-origin');
    const out = path.join(tmp, 'out-origin');
    fs.mkdirSync(path.join(projects, id), { recursive: true });
    fs.copyFileSync(path.join('testbeds', id, 'project.json'), path.join(projects, id, 'project.json'));
    const other = path.join(tmp, 'another-tree');
    fs.mkdirSync(other);
    fs.mkdirSync(path.join(out, id), { recursive: true });
    fs.writeFileSync(path.join(out, id, '.origin'), fs.realpathSync(other) + '\n');
    vi.stubEnv('FAE_PROJECTS_DIR', projects);
    vi.stubEnv('FAE_OUTPUT_DIR', out);
    try {
      await expect(runner.runPipeline(id, { quality: 'draft', log: new Logger('test', { quiet: true }) } as RunOptions)).rejects.toThrow(/belongs to the projects tree/);
      expect(fs.existsSync(path.join(projects, id, 'production.json'))).toBe(false);
      expect(fs.readdirSync(path.join(out, id)).sort()).toEqual(['.origin']); // no run lock left, no log, no state
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('records the preflight stub as "no checks yet"', () => {
    expect(preflightDetail({ checks: [], blocking: false })).toBe('no checks yet');
  });

  it('the signal module imports node built-ins and the core exit hooks only, so a child process that loads it compiles no pipeline code', () => {
    const imports = (file: string) => [...fs.readFileSync(file, 'utf8').matchAll(/^\s*import\s[^;]*?from\s+'([^']+)'/gm)].map((m) => m[1]);
    const specs = imports(path.join('src', 'pipeline', 'run-signals.ts'));
    expect(specs.length).toBeGreaterThan(0);
    // the signal handler runs the synchronous exit hooks before the process exits (frame manifests are flushed there)
    expect(specs.filter((s) => !s.startsWith('node:'))).toEqual(['../core/exit-hooks.js']);
    expect(imports(path.join('src', 'core', 'exit-hooks.ts')).filter((s) => !s.startsWith('node:'))).toEqual([]);
  });

  // WP11 item 2 (ADR-037, amendment 2026-12-21): the activation check passed at every tier, so the committed file keeps
  // the frames of a Three.js shot at draft, preview, high and final. The schema defaults stay `none`: they decide only a
  // file without the block (a configuration written before Part VI) or a tier it leaves out, and such a file streams,
  // as it did before kept frames existed.
  it('ships kept frames at every tier; a file without the block, or a tier it leaves out, streams', () => {
    const shipped = loadRenderConfig();
    expect(shipped.frames).toEqual({
      persist: { draft: 'png', preview: 'png', high: 'png', final: 'png' },
      retain: 'until-shot-verified',
      reserveMB: 2048,
    });
    const raw = JSON.parse(fs.readFileSync(path.join('config', 'render.json'), 'utf8')) as Record<string, unknown>;
    // the committed file states every tier itself: no tier of the shipped behaviour rests on a schema default
    expect(Object.keys((raw.frames as { persist: Record<string, unknown> }).persist).sort()).toEqual(['draft', 'final', 'high', 'preview']);
    delete raw.frames;
    fs.writeFileSync(path.join(tmp, 'render.json'), JSON.stringify(raw));
    expect(loadRenderConfig(tmp).frames).toEqual({
      persist: { draft: 'none', preview: 'none', high: 'none', final: 'none' },
      retain: 'until-shot-verified',
      reserveMB: 2048,
    });
    expect(RenderConfig.parse({ ...raw, frames: { persist: { final: 'png' } } }).frames.persist).toEqual({
      draft: 'none',
      preview: 'none',
      high: 'none',
      final: 'png',
    });
    expect(RenderConfig.parse({ ...raw, frames: { persist: { draft: 'none' } } }).frames.persist).toEqual({
      draft: 'none',
      preview: 'none',
      high: 'none',
      final: 'none',
    });
  });
});
