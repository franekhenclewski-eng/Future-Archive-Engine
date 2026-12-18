// A run that renders only some shots (`only`: `fae render --shot`) leaves the other shots as they are, so no film can be
// made from it: it must end with the render stage. A run that would go on is refused before any work, not after the
// render: with no stop, in the validate stage (src/pipeline/stages/prepare.ts); with a stop the runner cannot stop
// after, before the run records anything (assertRunnable in runner.ts). The runtime, framing and render stages are
// fakes: nothing is built or rendered here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { PermanentError } from '../src/pipeline/cache.js';
import { loadRecord } from '../src/pipeline/production.js';
import { runPipeline } from '../src/pipeline/runner.js';
import type { RunOptions } from '../src/pipeline/run-context.js';
import * as prepare from '../src/pipeline/stages/prepare.js';

const calls = vi.hoisted(() => ({ render: 0 }));
vi.mock('../src/pipeline/stages/render.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/pipeline/stages/render.js')>();
  return {
    ...orig,
    renderStage: async () => {
      calls.render++;
    },
    writeTiming: () => undefined,
  };
});
vi.mock('../src/pipeline/stages/prepare.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/pipeline/stages/prepare.js')>();
  return { ...orig, runtimeStage: async () => 'no-runtime-built', framingStage: async () => undefined };
});

const ID = 'testbed-temporal-reference';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-shot-selection-'));
const projects = path.join(tmp, 'projects');
const quiet = () => new Logger('shot-selection', { quiet: true });
const REFUSAL = '--shot renders only some shots; it must stop after the render stage';

beforeEach(() => {
  calls.render = 0;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(projects, ID), { recursive: true });
  fs.copyFileSync(path.join('testbeds', ID, 'project.json'), path.join(projects, ID, 'project.json'));
  vi.stubEnv('FAE_PROJECTS_DIR', projects);
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'out'));
});
afterEach(() => vi.unstubAllEnvs());
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('a run that renders only some shots (--shot)', () => {
  // Regression (Graphify review of pull request 7): the runner refused such a run only after its render stage, so
  // the selected shots were rendered (about 25 minutes for a whole film at final) and the run then failed.
  it('is refused in the validate stage, before anything is rendered: no stop', async () => {
    const res = await runPipeline(ID, { quality: 'draft', only: ['S01'], log: quiet() });
    expect(calls.render).toBe(0);
    expect(res.status).toBe('failed');
    const last = loadRecord(ID).history.at(-1)!;
    expect(last).toMatchObject({ status: 'failed', error: REFUSAL, stages: { validate: { status: 'failed', detail: REFUSAL } } });
    expect(Object.keys(last.stages)).toEqual(['validate']);
    expect(fs.existsSync(path.join(projects, ID, 'script.md'))).toBe(false);
  });

  // A stop the runner cannot stop after (a later stage, or one it does not stop at) is refused earlier still, before the
  // run records anything, with or without a shot selection (assertRunnable in runner.ts; tests/run-status.test.ts)
  it.each([
    ['a stop after a later stage', { stopAfter: 'audio' }],
    ['a stop the runner does not make', { stopAfter: 'framing' }],
  ] as [string, Partial<RunOptions>][])('is refused before anything is recorded or rendered: %s', async (_name, extra) => {
    await expect(runPipeline(ID, { quality: 'draft', only: ['S01'], log: quiet(), ...extra })).rejects.toThrow(
      `--stop-after ${extra.stopAfter}: a run can stop only after validate, preflight, render`,
    );
    expect(calls.render).toBe(0);
    expect(loadRecord(ID).history).toEqual([]);
    expect(fs.existsSync(path.join(projects, ID, 'script.md'))).toBe(false);
  });

  it('still renders its shots when it stops after the render stage, as `fae render --shot` runs it', async () => {
    const res = await runPipeline(ID, { quality: 'draft', only: ['S01'], stopAfter: 'render', log: quiet() });
    expect(res.status).toBe('stopped');
    expect(calls.render).toBe(1);
    const last = loadRecord(ID).history.at(-1)!;
    expect(last.status).toBe('stopped');
    expect(Object.keys(last.stages)).toEqual(['validate', 'script-approval', 'preflight', 'runtime', 'render']);
  });

  it('is refused by the options alone: a whole run, and a selection that stops by the render stage, are not', () => {
    const refused = (opts: Pick<RunOptions, 'only' | 'stopAfter'>) => {
      try {
        prepare.assertShotSelectionStops(opts);
        return undefined;
      } catch (e) {
        return e;
      }
    };
    for (const stopAfter of [undefined, 'script-approval', 'runtime', 'framing', 'audio', 'captions', 'compose', 'qc', 'register', 'film-approval'] as const) {
      const err = refused({ only: ['S01'], stopAfter });
      expect(err).toBeInstanceOf(PermanentError);
      expect((err as Error).message).toBe(REFUSAL);
      expect(refused({ stopAfter })).toBeUndefined();
    }
    for (const stopAfter of ['validate', 'preflight', 'render'] as const) expect(refused({ only: ['S01'], stopAfter })).toBeUndefined();
  });
});
