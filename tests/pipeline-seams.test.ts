/**
 * The pipeline seams (ADR-044): the runner re-exports the moved names unchanged, the stage order, the guards that refuse
 * run options the pipeline cannot honour yet, the preflight stub's detail, a signal module that loads no pipeline code,
 * and the frame-persistence defaults of config/render.json.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import * as runner from '../src/pipeline/runner.js';
import * as runContext from '../src/pipeline/run-context.js';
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
    expect([...runContext.STAGES]).toEqual(['validate', 'script-approval', 'preflight', 'runtime', 'framing', 'render', 'audio', 'captions', 'compose', 'qc', 'register', 'film-approval']);
  });

  it('refuses kept frames and frame ranges with a permanent error until they are implemented', () => {
    expect(() => assertFrameOptionsAvailable({ frames: 'png' })).toThrow(PermanentError);
    expect(() => assertFrameOptionsAvailable({ frameRange: { first: 0, last: 3 } })).toThrow('--frames is not available yet');
    expect(() => assertFrameOptionsAvailable({ frames: 'none' })).not.toThrow();
    expect(() => assertFrameOptionsAvailable({})).not.toThrow();
  });

  it('refuses a film without audio with a permanent error until it is implemented', () => {
    expect(() => assertAudioOptionsAvailable({ audio: 'none' })).toThrow(PermanentError);
    expect(() => assertAudioOptionsAvailable({ audio: 'none' })).toThrow('--audio none is not available yet');
    expect(() => assertAudioOptionsAvailable({ audio: 'mix' })).not.toThrow();
    expect(() => assertAudioOptionsAvailable({})).not.toThrow();
  });

  it('records the preflight stub as "no checks yet"', () => {
    expect(preflightDetail({ checks: [], blocking: false })).toBe('no checks yet');
  });

  it('the signal module imports node built-ins only, so a child process that loads it compiles no pipeline code', () => {
    const src = fs.readFileSync(path.join('src', 'pipeline', 'run-signals.ts'), 'utf8');
    const specs = [...src.matchAll(/^\s*import\s[^;]*?from\s+'([^']+)'/gm)].map((m) => m[1]);
    expect(specs.length).toBeGreaterThan(0);
    expect(specs.filter((s) => !s.startsWith('node:'))).toEqual([]);
  });

  it('keeps every frame-persistence tier off, explicitly and when the block is missing', () => {
    const shipped = loadRenderConfig();
    expect(shipped.frames).toEqual({
      persist: { draft: 'none', preview: 'none', high: 'none', final: 'none' },
      retain: 'until-shot-verified',
      reserveMB: 2048,
    });
    const raw = JSON.parse(fs.readFileSync(path.join('config', 'render.json'), 'utf8')) as Record<string, unknown>;
    delete raw.frames;
    fs.writeFileSync(path.join(tmp, 'render.json'), JSON.stringify(raw));
    expect(loadRenderConfig(tmp).frames).toEqual(shipped.frames);
    expect(RenderConfig.parse({ ...raw, frames: { persist: { final: 'png' } } }).frames.persist).toEqual({
      draft: 'none',
      preview: 'none',
      high: 'none',
      final: 'png',
    });
  });
});
