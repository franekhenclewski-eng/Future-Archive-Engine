/**
 * The render stage's retries and progress (src/pipeline/stages/render.ts, renderStage), without a browser: the browser
 * session, the shot render, the backend plan and the free memory are fakes (vi.mock), on a scratch copy of a testbed
 * (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR). The fakes replace the modules themselves, so the stage runs with its default
 * wiring (tests/render-stage.test.ts replaces the same things through the stage's overrides). Regressions from the
 * automated review of pull request 7, found in the worker loop the stage had then:
 * - a shot whose attempt failed after the render had stopped (another shot failed for good, or the run's signal was
 *   aborted) was tried again, each time in a new browser: the retry loop never asked whether the render stops;
 * - nor did an attempt that had not begun its work when the render stopped: one whose browser was still opening
 *   rendered, and a Cycles render waiting for the Blender slot ran Blender once the slot freed;
 * - the overall progress counted the frames of a failed attempt again on its retry, so it went past the total.
 *
 * The stage now runs its shots as jobs of the scheduler (src/pipeline/scheduler.ts, ADR-036), which decides what starts
 * and what is retried; these cases are those regressions on that stage. What the stage did not do is read from the job
 * records in the run journal (jobs.json: state, attempts, reason), where the loop logged a line. Where the scheduler
 * leaves no room for the old scenario, the case says so: a job starts only once it holds every slot it needs, so no
 * browser is opened for a Cycles shot that still waits for the Blender slot.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Logger, type LogLevel, type LogRecord } from '../src/core/logger.js';
import { outDir, paths } from '../src/core/paths.js';
import type { ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { QUALITY } from '../src/engines/render/index.js';
import { PermanentError } from '../src/pipeline/cache.js';
import { openJournal } from '../src/pipeline/journal.js';
import type { Job } from '../src/pipeline/jobs.js';
import { loadSpec, type HistoryEntry } from '../src/pipeline/production.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import type { renderOneShot } from '../src/pipeline/shot-render.js';
import { loadState, shotFile } from '../src/pipeline/state.js';
import { renderStage } from '../src/pipeline/stages/render.js';

type RenderOneShot = typeof renderOneShot;

/** What the fakes do and record; each test sets them through world(). */
const fake = vi.hoisted(() => ({
  sessions: [] as Array<{ id: number; closed: boolean }>,
  render: undefined as undefined | ((...a: Parameters<RenderOneShot>) => ReturnType<RenderOneShot>),
  /** how many browsers were asked for, and what happens before the n-th (from 0) opens */
  opens: 0,
  opening: undefined as undefined | ((n: number) => Promise<void>),
  /** the shots planned on Cycles (the others on Three.js) */
  cycles: new Set<string>(),
  /** how many of the next state writes fail (a disk full for a moment) */
  saveFails: 0,
}));

vi.mock('../src/engines/render/host/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/engines/render/host/index.js')>()),
  // a browser session that costs nothing: the tests count how many were opened and whether each was closed
  RuntimeSession: {
    open: async () => {
      const n = fake.opens++;
      if (fake.opening) await fake.opening(n);
      const s = { id: fake.sessions.length, closed: false, close: async () => void (s.closed = true) };
      fake.sessions.push(s);
      return s;
    },
  },
}));
vi.mock('../src/pipeline/shot-render.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/pipeline/shot-render.js')>();
  return { ...orig, renderOneShot: (...a: Parameters<RenderOneShot>) => fake.render!(...a) };
});
vi.mock('../src/pipeline/backends.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/pipeline/backends.js')>()),
  // Three.js, or Cycles for the shots in fake.cycles: no Blender lookup (the fake render never runs Blender)
  planBackends: async (spec: ProductionSpec) => ({
    shots: Object.fromEntries(
      spec.shots.map((s) => [
        s.id,
        fake.cycles.has(s.id)
          ? { backend: 'cycles', blender: { path: '/nonexistent/blender', version: '0.0.0' }, device: 'cpu', profile: { name: 'test', spec: {} }, salt: { test: 1 } }
          : { backend: 'threejs' },
      ]),
    ),
    fallbacks: [],
  }),
}));
vi.mock('../src/pipeline/state.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/pipeline/state.js')>();
  return {
    ...orig,
    saveState: (...a: Parameters<typeof orig.saveState>) => {
      if (fake.saveFails > 0) {
        fake.saveFails--;
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      }
      return orig.saveState(...a);
    },
  };
});
vi.mock('../src/pipeline/cache.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/pipeline/cache.js')>()),
  // the worker count follows the request, not the memory other processes take on this machine
  availableMemoryMB: () => 64_000,
}));

const ID = 'testbed-temporal-reference';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-render-retry-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/** A logger that keeps its records, and its children's, in memory. */
class MemLog extends Logger {
  constructor(
    readonly records: LogRecord[] = [],
    private readonly where = 'test',
  ) {
    super(where, { quiet: true });
  }
  override child(scope: string): MemLog {
    return new MemLog(this.records, `${this.where}:${scope}`);
  }
  override log(level: LogLevel, msg: string, data?: Record<string, unknown>) {
    this.records.push({ ts: new Date().toISOString(), level, scope: this.where, msg, data });
    super.log(level, msg, data);
  }
}

let runs = 0;

/**
 * A scratch copy of the testbed whose three shots differ in length (S01 36, S02 54, S03 72 frames at 30 fps), with its
 * own output directory, and the render stage's run context for it (the runtime stage done: its hash is set).
 */
function scratchRun(opts: Partial<RunOptions> = {}, signal?: AbortSignal) {
  const dir = path.join(tmp, `run${++runs}`);
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(path.join(projects, ID), { recursive: true });
  const spec = JSON.parse(fs.readFileSync(path.join(paths.testbeds, ID, 'project.json'), 'utf8'));
  spec.shots[0].duration = 1.2;
  spec.shots[2].duration = 2.4;
  fs.writeFileSync(path.join(projects, ID, 'project.json'), JSON.stringify(spec, null, 2));
  vi.stubEnv('FAE_PROJECTS_DIR', projects);
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(dir, 'out'));
  vi.stubEnv('FAE_CINEMATIC_IDENTITIES', '0');
  const runId = `run-${runs}`;
  const log = new MemLog();
  const loaded = loadSpec(ID);
  const entry: HistoryEntry = { runId, startedAt: new Date().toISOString(), status: 'running', quality: 'draft', stages: {} };
  const ctx: RunContext = {
    projectId: ID,
    runId,
    spec: loaded,
    timeline: buildTimeline(loaded),
    quality: QUALITY.draft,
    opts: { quality: 'draft', ...opts },
    dirs: outDir(ID),
    log,
    logFile: path.join(outDir(ID).logs, `${runId}.jsonl`),
    entry,
    state: loadState(ID),
    signal,
    journal: openJournal(ID, runId),
    runtimeHash: 'runtime-under-test',
    renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
  };
  return { ctx, log };
}

const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);

/**
 * The fake shot render: reports the frames `frames` names (all of them by default) and writes a small file. `hold` keeps
 * an attempt open until the test rejects it (as a browser that crashes ends a real render) or releases it; `fail` makes
 * an attempt throw after its frames. It does not read the run's signal: a held attempt ends only when the test ends it.
 * The shots in `cycles` are planned on Cycles, and their render runs inside the Blender slot the stage hands it, as
 * renderOneShot runs renderShotCycles there (the scheduler holds the slot for the job, so the work begins at once).
 * `opening` runs before the n-th browser (from 0, in the order they are asked for) opens: it can hold the opening or fail
 * it.
 * `started` lists the renders whose work began (for Cycles: Blender ran), `queued` the Cycles renders handed to the shot
 * render, and `on` the browser each render was given. All number a shot's renders (calls of renderOneShot), not the
 * stage's attempts: an attempt whose browser opened after the stop rendered nothing.
 */
function world(
  o: {
    hold?: (shot: string, attempt: number) => boolean;
    fail?: (shot: string, attempt: number) => Error | undefined;
    frames?: (shot: string, attempt: number, total: number) => number[];
    cycles?: string[];
    opening?: (n: number) => Promise<void>;
  } = {},
) {
  const started: string[] = [];
  const queued: string[] = [];
  const on: Record<string, number> = {};
  const renders: Record<string, number> = {};
  const held = new Map<string, { release: () => void; reject: (e: Error) => void }>();
  fake.sessions = [];
  fake.opens = 0;
  fake.saveFails = 0;
  fake.opening = o.opening;
  fake.cycles = new Set(o.cycles);
  fake.render = async (ctx, id, session, plan, onFrame, aux) => {
    const attempt = (renders[id] = (renders[id] ?? 0) + 1);
    on[`${id}#${attempt}`] = (session as unknown as { id: number }).id;
    const work = async () => {
      started.push(`${id}#${attempt}`);
      const total = ctx.timeline.shots.find((t) => t.id === id)!.renderFrames;
      if (o.hold?.(id, attempt)) await new Promise<void>((resolve, reject) => held.set(id, { release: () => resolve(), reject }));
      for (const f of o.frames?.(id, attempt, total) ?? range(0, total)) onFrame(f, total);
      const e = o.fail?.(id, attempt);
      if (e) throw e;
      const file = shotFile(ctx.dirs.shots, ctx.opts.quality, id);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `fake ${id}`);
      return {
        key: aux.key,
        file,
        frames: total,
        seconds: 0.05,
        msPerFrame: 1,
        errors: 0,
        renderedAt: new Date().toISOString(),
        sha256: `sha-${id}`,
        width: ctx.quality.width,
        height: ctx.quality.height,
        backend: plan.backend,
      };
    };
    if (plan.backend !== 'cycles') return work();
    queued.push(`${id}#${attempt}`);
    return aux.blender(work);
  };
  return { started, queued, on, held, reject: (shot: string, e: Error) => held.get(shot)!.reject(e), release: (shot: string) => held.get(shot)!.release() };
}

/** A gate the test opens: `passed` resolves once `release()` is called. */
function gate() {
  let release!: () => void;
  const passed = new Promise<void>((resolve) => (release = resolve));
  return { passed, release };
}

async function until(ok: () => boolean, what: string, ms = 5_000) {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

const failureOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => e as Error,
  );

const attemptFailed = (log: MemLog, shot: string) => log.records.some((r) => r.msg === 'shot render attempt failed' && r.data?.shot === shot);
const failedAttempts = (log: MemLog) => log.records.filter((r) => r.msg === 'shot render attempt failed').map((r) => [r.data?.shot, r.data?.attempt]);

/** A shot's render job as the run journal records it (runs/<runId>/jobs.json); undefined before the stage wrote it. */
function jobOf(ctx: RunContext, shot: string): Job | undefined {
  try {
    return (JSON.parse(fs.readFileSync(path.join(ctx.journal.dir, 'jobs.json'), 'utf8')) as { jobs: Record<string, Job> }).jobs[`render-frames:${shot}`];
  } catch {
    return undefined;
  }
}

describe('render stage: retries', () => {
  it('tries a failed attempt again while the render goes on, on a browser that has not failed', async () => {
    const { ctx } = scratchRun({ workers: 1 });
    const w = world({ fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('Target crashed') : undefined) });
    await renderStage(ctx);
    // the retry is a job like any other: it waits for the worker, and the other shots may render before it
    expect(w.started[0]).toBe('S03#1');
    expect([...w.started].sort()).toEqual(['S01#1', 'S02#1', 'S03#1', 'S03#2']);
    // the browser of the failed attempt was closed, and no later render was given it
    expect(fake.sessions).toHaveLength(2);
    expect(w.on).toEqual({ 'S03#1': 0, 'S02#1': 1, 'S01#1': 1, 'S03#2': 1 });
    expect(fake.sessions.every((s) => s.closed)).toBe(true);
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'done', attempts: 2 });
    expect(Object.keys(loadState(ID).shots.draft).sort()).toEqual(['S01', 'S02', 'S03']);
  });

  it('fails a shot whose state cannot be written once it rendered: not rendered again, not counted', async () => {
    const { ctx } = scratchRun({ workers: 1 });
    const w = world();
    fake.saveFails = 1; // the state write after the first shot rendered
    const e = await failureOf(renderStage(ctx));
    expect(e).toBeInstanceOf(PermanentError);
    expect(e?.message).toMatch(/^shot S03 rendered, but the run state could not be written: ENOSPC/);
    // rendered once; no other shot starts (the failure policy), and its browser was not taken for a failed one
    expect(w.started).toEqual(['S03#1']);
    expect(fake.sessions).toHaveLength(1);
    expect(ctx.renderStats).toMatchObject({ rendered: [], framesRendered: 0 });
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'failed', attempts: 1 });
  });

  it('does not try a shot again when its attempt fails after another shot failed for good', async () => {
    const { ctx, log } = scratchRun({ workers: 2 });
    const fatal = new PermanentError('the scene contract is invalid');
    const w = world({ hold: (shot, attempt) => shot === 'S03' && attempt === 1, fail: (shot) => (shot === 'S02' ? fatal : undefined) });
    const run = failureOf(renderStage(ctx));
    await until(() => w.held.has('S03') && attemptFailed(log, 'S02'), 'S02 failed for good while S03 renders');
    w.reject('S03', new Error('Target crashed'));
    // the stage fails with the failure that stopped it
    expect(await run).toBe(fatal);
    // S03 got no second attempt, and no browser was opened for one
    expect(w.started).toEqual(['S03#1', 'S02#1']);
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions.every((s) => s.closed)).toBe(true);
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'cancelled', attempts: 1, reason: 'not retried: the run stops after render-frames:S02 failed' });
    expect(loadState(ID).shots.draft ?? {}).toEqual({});
  });

  it('does not try a shot again when its attempt fails after the run was aborted', async () => {
    const ac = new AbortController();
    const { ctx } = scratchRun({ workers: 1 }, ac.signal);
    const w = world({ hold: (shot, attempt) => shot === 'S03' && attempt === 1 });
    const run = failureOf(renderStage(ctx));
    await until(() => w.held.has('S03'), 'S03 renders');
    const reason = new Error('cancelled by the user');
    ac.abort(reason);
    w.reject('S03', new Error('Target crashed'));
    expect(await run).toBe(reason);
    expect(w.started).toEqual(['S03#1']);
    expect(fake.sessions).toHaveLength(1);
    expect(fake.sessions[0].closed).toBe(true);
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'interrupted', attempts: 1, reason: 'the run was interrupted: cancelled by the user' });
    expect(loadState(ID).shots.draft ?? {}).toEqual({});
  });

  it('starts no render in a retry whose browser opens only after the run was aborted', async () => {
    const ac = new AbortController();
    // S03 alone, so that its retry is the next job the one worker takes
    const { ctx } = scratchRun({ workers: 1, only: ['S03'] }, ac.signal);
    const retryBrowser = gate();
    let retryOpening = false;
    // S03's first attempt fails at once; the browser of its retry (the second browser) is still opening at the abort
    const w = world({
      fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('Target crashed') : undefined),
      opening: async (n) => {
        if (n !== 1) return;
        retryOpening = true;
        await retryBrowser.passed;
      },
    });
    const run = failureOf(renderStage(ctx));
    await until(() => retryOpening, "S03's retry opens its browser");
    const reason = new Error('cancelled by the user');
    ac.abort(reason);
    retryBrowser.release();
    expect(await run).toBe(reason);
    // before the fix the retry rendered S03 again in that browser, and S03 was saved: started [S03#1, S03#2]
    expect(w.started).toEqual(['S03#1']);
    // the second attempt began (its browser was opening) and ended with the abort, without a render
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'interrupted', attempts: 2, reason: 'the run was interrupted: cancelled by the user' });
    // the browser that finished opening after the abort was closed unused
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions.every((s) => s.closed)).toBe(true);
    expect(loadState(ID).shots.draft ?? {}).toEqual({});
  });

  it('renders in an attempt whose browser opens after another shot failed for good: a job in flight finishes', async () => {
    const { ctx, log } = scratchRun({ workers: 2, only: ['S03', 'S02'] });
    const fatal = new PermanentError('the scene contract is invalid');
    const firstBrowser = gate();
    // S03 starts first, and its browser (the first one asked for) is still opening while S02 renders and fails for good
    const w = world({
      fail: (shot) => (shot === 'S02' ? fatal : undefined),
      opening: async (n) => {
        if (n === 0) await firstBrowser.passed;
      },
    });
    const run = failureOf(renderStage(ctx));
    await until(() => attemptFailed(log, 'S02'), "S02 failed for good while S03's browser opens");
    expect(w.started).toEqual(['S02#1']);
    firstBrowser.release();
    expect(await run).toBe(fatal);
    // the worker loop's stop check ended such an attempt without a render. The stage's failure policy (drain) lets a job
    // in flight finish, and only an abort reaches its signal: S03 renders on the browser that opened late, and is saved
    expect(w.started).toEqual(['S02#1', 'S03#1']);
    expect(w.on).toEqual({ 'S02#1': 0, 'S03#1': 1 });
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'done', attempts: 1 });
    expect(Object.keys(loadState(ID).shots.draft ?? {})).toEqual(['S03']);
    expect(fake.sessions.every((s) => s.closed)).toBe(true);
  });

  it('runs no Blender for a retry that waits for the Blender slot when another shot fails for good', async () => {
    const { ctx, log } = scratchRun({ workers: 3 });
    const fatal = new PermanentError('the scene contract is invalid');
    // S03 and S02 on Cycles, S01 on Three.js. S03's first attempt fails, so S02 gets the Blender slot and S03's retry
    // waits for it; then S01 fails for good, and then S02 finishes. (In the worker loop a browser was opened before the
    // shot asked for the slot, and could fail first; a job now starts only once it holds both.)
    const w = world({
      cycles: ['S03', 'S02'],
      fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('blender exited with code 1') : undefined),
      hold: (shot, attempt) => (shot === 'S02' || shot === 'S01') && attempt === 1,
    });
    const run = failureOf(renderStage(ctx));
    await until(() => w.held.has('S02') && w.held.has('S01') && jobOf(ctx, 'S03')?.state === 'ready', "S03's retry waits for the Blender slot S02 holds");
    w.reject('S01', fatal);
    await until(() => attemptFailed(log, 'S01'), 'S01 failed for good');
    w.release('S02');
    expect(await run).toBe(fatal);
    // before the fix the retry ran Blender once the slot freed, and its shot was saved
    expect(w.queued).toEqual(['S03#1', 'S02#1']);
    expect([...w.started].sort()).toEqual(['S01#1', 'S02#1', 'S03#1']);
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'cancelled', attempts: 1, reason: 'not retried: the run stops after render-frames:S01 failed' });
    // a retry that starts nothing is not a failed attempt
    expect(failedAttempts(log)).toEqual([
      ['S03', 1],
      ['S01', 1],
    ]);
    // S02 was rendering when the render stopped: it finished and was saved
    expect(Object.keys(loadState(ID).shots.draft ?? {})).toEqual(['S02']);
    expect(fake.sessions.every((s) => s.closed)).toBe(true);
  });

  it('runs no Blender, and opens no browser, for a shot that still waits for the Blender slot when the run is aborted', async () => {
    const ac = new AbortController();
    // S03 and S02 on Cycles, and only they: S02 waits for the Blender slot while S03 renders in it (S01 would render
    // beside S03 on the second worker)
    const { ctx, log } = scratchRun({ workers: 2, only: ['S03', 'S02'] }, ac.signal);
    const w = world({ cycles: ['S03', 'S02'], hold: (shot, attempt) => shot === 'S03' && attempt === 1 });
    const run = failureOf(renderStage(ctx));
    await until(() => w.held.has('S03') && jobOf(ctx, 'S02')?.state === 'ready', 'S02 waits for the Blender slot S03 holds');
    const reason = new Error('cancelled by the user');
    ac.abort(reason);
    w.release('S03');
    expect(await run).toBe(reason);
    // before the fix S02 ran Blender once S03 left the slot, and S02 was saved
    expect(w.queued).toEqual(['S03#1']);
    expect(w.started).toEqual(['S03#1']);
    expect(jobOf(ctx, 'S02')).toMatchObject({ state: 'interrupted', attempts: 0, reason: 'not started: the run was interrupted: cancelled by the user' });
    expect(failedAttempts(log)).toEqual([]);
    // S03's render had begun, and this fake ends it well after the abort: a render that returns its shot is saved (the
    // real Cycles render reads the signal after Blender ends and fails instead: tests/cycles-stop.test.ts)
    expect(Object.keys(loadState(ID).shots.draft ?? {})).toEqual(['S03']);
    expect(jobOf(ctx, 'S03')).toMatchObject({ state: 'done', attempts: 1 });
    // only S03's browser was opened: S02 never started
    expect(fake.sessions).toHaveLength(1);
    expect(fake.sessions[0].closed).toBe(true);
  });
});

describe('render stage: progress', () => {
  /** The `overall` field of every progress line the workers logged, in order. */
  const overall = (log: MemLog) => log.records.filter((r) => r.data && 'overall' in r.data).map((r) => r.data!.overall);
  const etas = (log: MemLog) => log.records.filter((r) => r.data && 'overall' in r.data).map((r) => r.data!.etaSec as number);

  it("counts each frame of a shot once: a retry that renders a failed attempt's frames again does not pass the total", async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    // S03's first attempt renders 40 of its 72 frames and fails; its retry renders all 72
    const w = world({
      frames: (shot, attempt, total) => (shot === 'S03' && attempt === 1 ? range(0, 40) : range(0, total)),
      fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('Target crashed') : undefined),
    });
    await renderStage(ctx);
    expect(log.records.find((r) => r.msg === 'rendering shots')?.data?.totalFrames).toBe(162);
    // the retry waits for the worker like any job; with these fakes the two other shots render before it
    expect(w.started).toEqual(['S03#1', 'S02#1', 'S01#1', 'S03#2']);
    // counting a frame each time it is reported: 160/162 at the retry's 30th frame, then up to 202/162 (and a negative ETA)
    expect(overall(log)).toEqual(['30/162', '70/162', '94/162', '124/162', '130/162', '130/162', '150/162', '162/162']);
    expect(etas(log).every((eta) => eta >= 0)).toBe(true);
  });

  it('counts the frames a retry keeps from its failed attempt (a Cycles resume): the total is still reached', async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    // as a Cycles retry resumes from the frames its failed attempt kept, S03's retry renders only its last 32 frames
    const w = world({
      frames: (shot, attempt, total) => (shot === 'S03' ? (attempt === 1 ? range(0, 40) : range(40, total)) : range(0, total)),
      fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('blender exited with code 1') : undefined),
    });
    await renderStage(ctx);
    expect(w.started).toEqual(['S03#1', 'S02#1', 'S01#1', 'S03#2']);
    expect(overall(log)).toEqual(['30/162', '70/162', '94/162', '124/162', '130/162', '150/162', '162/162']);
  });
});
