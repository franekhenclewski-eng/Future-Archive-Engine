/**
 * A Cycles shot and the stop of the render: what reaches Blender. The render stage (src/pipeline/stages/render.ts), the
 * shot render (src/pipeline/shot-render.ts, renderOneShot) and the Cycles backend (src/engines/cycles/render-shot.ts,
 * renderShotCycles) are the real ones; below them the scene build and Blender are fakes (vi.mock), and the browser
 * session, the backend plan and the memory are the stage's overrides. No browser, no Blender, no ffmpeg.
 *
 * The stage hands each shot render its job's signal (the scheduler aborts it when the run is aborted), renderOneShot
 * hands it to renderShotCycles, and that reads it before the scene is built, before Blender starts and after it ends.
 * So a Cycles shot that holds the Blender slot and is still building its scene contract when the run is aborted starts
 * no Blender. The worker loop the stage had before documented that window as open: the stop was read only where the
 * shot got the slot.
 *
 * After another shot has failed for good the run is not aborted: the stage lets the jobs in flight finish (ADR-036,
 * `drain`), so such a shot goes on and starts Blender, and is not tried again if that attempt fails.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { outDir, paths } from '../src/core/paths.js';
import { buildTimeline } from '../src/core/timeline.js';
import { QUALITY } from '../src/engines/render/index.js';
import type { RuntimeSession } from '../src/engines/render/host/index.js';
import type { ShotBackend } from '../src/pipeline/backends.js';
import { PermanentError } from '../src/pipeline/cache.js';
import { openJournal } from '../src/pipeline/journal.js';
import type { Job } from '../src/pipeline/jobs.js';
import { loadSpec, type HistoryEntry } from '../src/pipeline/production.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import { renderOneShot } from '../src/pipeline/shot-render.js';
import { loadState } from '../src/pipeline/state.js';
import { renderStage, type RenderStageDeps } from '../src/pipeline/stages/render.js';

/** What the fakes below the Cycles backend do and record; each test resets them. */
const fake = vi.hoisted(() => ({
  /** the scene builds begun, and the Blender runs started (their arguments after the script) */
  builds: 0,
  blenderRuns: [] as string[][],
  /** holds the n-th scene build (from 0) open until the test lets it end */
  holdBuild: undefined as undefined | ((n: number) => Promise<void>),
}));

vi.mock('../src/engines/cycles/contract.js', async (importOriginal) => {
  const { glb } = await import('./helpers.js');
  return {
    ...(await importOriginal<typeof import('../src/engines/cycles/contract.js')>()),
    // the scene build without a runtime: it writes a scene contract and a set, as the real one does, and can be held open
    buildSceneContract: async (o: { dir: string; timing: { renderFrames: number } }) => {
      const n = fake.builds++;
      await fake.holdBuild?.(n);
      fs.mkdirSync(o.dir, { recursive: true });
      const contract = { contractVersion: '1.0.0', frames: o.timing.renderFrames, samples: [{ lights: [] }] };
      const file = path.join(o.dir, 'scene.json');
      fs.writeFileSync(file, JSON.stringify(contract));
      const setFile = path.join(o.dir, 'set.glb');
      fs.writeFileSync(setFile, glb([Buffer.from('set')], [0]));
      return { contract, file, setFile };
    },
  };
});
vi.mock('../src/engines/cycles/blender.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/engines/cycles/blender.js')>()),
  // Blender, as far as these tests go: whether it was started. It renders nothing and ends with an error.
  runBlender: async (_bin: string, _script: string, args: string[]) => {
    fake.blenderRuns.push(args);
    return { code: 1, lines: ['stand-in Blender: started, renders nothing'] };
  },
}));

const ID = 'testbed-temporal-reference';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-stop-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  fake.builds = 0;
  fake.blenderRuns = [];
  fake.holdBuild = undefined;
});
afterEach(() => vi.unstubAllEnvs());

const CYCLES: ShotBackend = {
  backend: 'cycles',
  blender: { path: '/nonexistent/blender-under-test', version: '5.0.1' },
  device: 'CPU',
  profile: { name: 'draft', spec: {} as never },
  salt: { cycles: 'under-test' },
};

let runs = 0;

/** The render stage's run context for a scratch copy of the testbed (the runtime stage done: its hash is set). */
function scratchRun(opts: Partial<RunOptions>, signal?: AbortSignal): RunContext {
  const dir = path.join(tmp, `run${++runs}`);
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(path.join(projects, ID), { recursive: true });
  fs.copyFileSync(path.join(paths.testbeds, ID, 'project.json'), path.join(projects, ID, 'project.json'));
  vi.stubEnv('FAE_PROJECTS_DIR', projects);
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(dir, 'out'));
  vi.stubEnv('FAE_CINEMATIC_IDENTITIES', '0');
  const runId = `run-${runs}`;
  const spec = loadSpec(ID);
  const entry: HistoryEntry = { runId, startedAt: new Date().toISOString(), status: 'running', quality: 'draft', stages: {} };
  return {
    projectId: ID,
    runId,
    spec,
    timeline: buildTimeline(spec),
    quality: QUALITY.draft,
    opts: { quality: 'draft', ...opts },
    dirs: outDir(ID),
    log: new Logger('test', { quiet: true }),
    logFile: path.join(outDir(ID).logs, `${runId}.jsonl`),
    entry,
    state: loadState(ID),
    signal,
    journal: openJournal(ID, runId),
    runtimeHash: 'runtime-under-test',
    renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
  };
}

/**
 * What the stage uses of the outside world: S03 is planned on Cycles and rendered by the real renderOneShot (`signals`
 * keeps the signal the stage handed it); every other shot is on Three.js and fails as `others` says, without a render.
 */
function world(others: (shot: string) => Error = (shot) => new Error(`${shot} is not rendered in this test`)) {
  const signals: Array<AbortSignal | undefined> = [];
  const sessions: Array<{ closed: boolean }> = [];
  const deps: Partial<RenderStageDeps> = {
    planBackends: async (spec) => ({ shots: Object.fromEntries(spec.shots.map((s) => [s.id, s.id === 'S03' ? CYCLES : ({ backend: 'threejs' } as ShotBackend)])), fallbacks: [] }),
    openSession: async () => {
      const s = { closed: false, close: async () => void (s.closed = true), inspect: async () => [] };
      sessions.push(s);
      return s as unknown as RuntimeSession;
    },
    memory: () => 64_000,
    cpus: () => 4,
    renderShot: async (ctx, id, ...rest) => {
      if (id !== 'S03') throw others(id);
      signals.push(ctx.signal);
      return renderOneShot(ctx, id, ...rest);
    },
  };
  return { deps, signals, sessions };
}

/** A gate the test opens: `passed` resolves once `release()` is called; `reached` once something waits at it. */
function gate() {
  let release!: () => void;
  let arrive!: () => void;
  const passed = new Promise<void>((resolve) => (release = resolve));
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  return { release, reached, wait: () => (arrive(), passed) };
}

const failureOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => e as Error,
  );

const jobOf = (ctx: RunContext, shot: string) => (JSON.parse(fs.readFileSync(path.join(ctx.journal.dir, 'jobs.json'), 'utf8')) as { jobs: Record<string, Job> }).jobs[`render-frames:${shot}`];

describe('a Cycles shot when the render stops', () => {
  it('starts Blender once its scene contract is built, while the render goes on (the stand-in is seen)', async () => {
    const ctx = scratchRun({ only: ['S03'] });
    const w = world();
    const err = await failureOf(renderStage(ctx, w.deps));
    // the stand-in Blender ends with an error, so both attempts of the Cycles shot build the scene and start it
    expect(err?.message).toMatch(/^shot S03 failed after 2 attempts: blender failed for S03 \(exit 1\): stand-in Blender/);
    expect(fake.builds).toBe(2);
    expect(fake.blenderRuns).toHaveLength(2);
    expect(fake.blenderRuns[0][0]).toBe(path.join(ctx.dirs.base, 'cycles', 'draft', 'S03', 'scene.json'));
  });

  it('starts no Blender when the run is aborted while it builds its scene contract', async () => {
    const ac = new AbortController();
    const ctx = scratchRun({ only: ['S03'] }, ac.signal);
    const w = world();
    const build = gate();
    fake.holdBuild = (n) => (n === 0 ? build.wait() : Promise.resolve());
    const run = failureOf(renderStage(ctx, w.deps));
    // S03 holds the Blender slot (its job runs) and builds its scene contract
    await build.reached;
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'running', attempts: 1, slots: { blender: 1 } });
    const reason = new Error('cancelled by the user');
    ac.abort(reason);
    build.release();
    expect(await run).toBe(reason);
    // the scene contract was built to its end, and Blender was not started for it
    expect(fake.builds).toBe(1);
    expect(fs.existsSync(path.join(ctx.dirs.base, 'cycles', 'draft', 'S03', 'scene.json'))).toBe(true);
    expect(fake.blenderRuns).toEqual([]);
    // the shot render was handed its job's signal, not the run's, and that is the one the abort reached
    expect(w.signals).toHaveLength(1);
    expect(w.signals[0]).not.toBe(ac.signal);
    expect(w.signals[0]?.aborted).toBe(true);
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'interrupted', attempts: 1, reason: 'the run was interrupted: cancelled by the user' });
    expect(loadState(ID).shots.draft ?? {}).toEqual({});
    expect(w.sessions.every((s) => s.closed)).toBe(true);
  });

  it('goes on and starts Blender when another shot fails for good while it builds its scene contract; it is not tried again', async () => {
    const fatal = new PermanentError('the scene contract of S02 is invalid');
    const ctx = scratchRun({ only: ['S03', 'S02'], workers: 2 });
    const w = world(() => fatal);
    const build = gate();
    fake.holdBuild = (n) => (n === 0 ? build.wait() : Promise.resolve());
    const run = failureOf(renderStage(ctx, w.deps));
    await build.reached;
    // S02 fails for good beside it: the run stops claiming work, the job in flight finishes (drain)
    for (const t0 = Date.now(); jobOf(ctx, 'S02').state !== 'failed';) {
      if (Date.now() - t0 > 5_000) throw new Error('timed out waiting for S02 to fail');
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(w.signals[0]?.aborted).toBe(false);
    build.release();
    expect(await run).toBe(fatal);
    expect(fake.blenderRuns).toHaveLength(1);
    // its attempt failed (the stand-in renders nothing) after the stop: no second attempt, no second Blender
    expect(fake.builds).toBe(1);
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'cancelled', attempts: 1, reason: 'not retried: the run stops after render-frames:S02 failed' });
  });
});
