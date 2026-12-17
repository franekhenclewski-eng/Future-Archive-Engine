/**
 * The render stage's retries and progress (src/pipeline/stages/render.ts, renderStage), without a browser: the browser
 * session, the shot render, the backend plan and the free memory are fakes (vi.mock), on a scratch copy of a testbed
 * (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR). Regressions from the automated review of pull request 7:
 * - a shot whose attempt failed after the render had stopped (another shot failed for good, or the run's signal was
 *   aborted) was tried again, each time in a new browser: the retry loop never asked whether the render stops;
 * - nor did an attempt that had not begun its work when the render stopped: one whose browser was still opening
 *   rendered, and a Cycles render waiting for the Blender slot ran Blender once the slot freed;
 * - the overall progress counted the frames of a failed attempt again on its retry, so it went past the total.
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
 * an attempt throw after its frames. The shots in `cycles` are planned on Cycles, and their render runs inside the
 * Blender slot, as renderOneShot runs renderShotCycles there. `opening` runs before the n-th browser (from 0, in the
 * order they are asked for) opens: it can hold the opening or fail it.
 * `started` lists the renders whose work began (for Cycles: Blender ran) and `queued` the Cycles renders that asked for
 * the Blender slot. Both number a shot's renders (calls of renderOneShot), not the stage's attempts: an attempt whose
 * browser failed to open rendered nothing.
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
  const renders: Record<string, number> = {};
  const held = new Map<string, { release: () => void; reject: (e: Error) => void }>();
  fake.sessions = [];
  fake.opens = 0;
  fake.opening = o.opening;
  fake.cycles = new Set(o.cycles);
  fake.render = async (ctx, id, _session, plan, onFrame, aux) => {
    const attempt = (renders[id] = (renders[id] ?? 0) + 1);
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
  return { started, queued, held, reject: (shot: string, e: Error) => held.get(shot)!.reject(e), release: (shot: string) => held.get(shot)!.release() };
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

describe('render stage: retries', () => {
  it('tries a failed attempt again, in a new browser, while the render goes on', async () => {
    const { ctx } = scratchRun({ workers: 1 });
    const w = world({ fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('Target crashed') : undefined) });
    await renderStage(ctx);
    expect(w.started).toEqual(['S03#1', 'S03#2', 'S02#1', 'S01#1']);
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions.every((s) => s.closed)).toBe(true);
    expect(Object.keys(loadState(ID).shots.draft).sort()).toEqual(['S01', 'S02', 'S03']);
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
    expect(log.records.filter((r) => r.msg === 'shot not retried: the render stops').map((r) => r.data)).toEqual([{ shot: 'S03', attempt: 1 }]);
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
    expect(loadState(ID).shots.draft ?? {}).toEqual({});
  });

  it('starts no render in a retry whose browser opens only after the run was aborted', async () => {
    const ac = new AbortController();
    const { ctx, log } = scratchRun({ workers: 1 }, ac.signal);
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
    expect(log.records.filter((r) => r.msg === 'shot not started: the render stops').map((r) => r.data)).toEqual([{ shot: 'S03', attempt: 2 }]);
    // the browser that finished opening after the abort was closed unused
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions.every((s) => s.closed)).toBe(true);
    expect(loadState(ID).shots.draft ?? {}).toEqual({});
  });

  it('runs no Blender for a retry that gets the Blender slot only after another shot failed for good', async () => {
    const { ctx, log } = scratchRun({ workers: 3 });
    const fatal = new PermanentError('the scene contract is invalid');
    // S03 and S02 on Cycles, S01 on Three.js. S02's first browser fails to open (a launch timeout), so its retry asks for
    // the Blender slot while S03 renders in it; then S01 fails for good, and then S03 finishes
    const w = world({
      cycles: ['S03', 'S02'],
      opening: async (n) => {
        if (n === 1) throw new Error('browserType.launch: Timeout 180000ms exceeded');
      },
      hold: (shot, attempt) => (shot === 'S03' || shot === 'S01') && attempt === 1,
    });
    const run = failureOf(renderStage(ctx));
    await until(() => w.held.has('S03') && w.held.has('S01') && w.queued.includes('S02#1'), "S02's retry waits for the Blender slot S03 holds");
    w.reject('S01', fatal);
    await until(() => attemptFailed(log, 'S01'), 'S01 failed for good');
    w.release('S03');
    expect(await run).toBe(fatal);
    // before the fix S02's retry ran Blender once S03 left the slot, and S02 was saved
    expect(w.queued).toEqual(['S03#1', 'S02#1']);
    expect([...w.started].sort()).toEqual(['S01#1', 'S03#1']);
    expect(log.records.filter((r) => r.msg === 'shot not started: the render stops').map((r) => r.data)).toEqual([{ shot: 'S02', attempt: 2 }]);
    // a retry that starts nothing is not a failed attempt
    expect(log.records.filter((r) => r.msg === 'shot render attempt failed').map((r) => [r.data?.shot, r.data?.attempt])).toEqual([
      ['S02', 1],
      ['S01', 1],
    ]);
    // S03 was rendering when the render stopped: it finished and was saved
    expect(Object.keys(loadState(ID).shots.draft ?? {})).toEqual(['S03']);
    expect(fake.sessions.every((s) => s.closed)).toBe(true);
  });

  it('runs no Blender for a shot that gets the Blender slot only after the run was aborted', async () => {
    const ac = new AbortController();
    const { ctx, log } = scratchRun({ workers: 2 }, ac.signal);
    // S03 and S02 on Cycles: S02's first attempt waits for the Blender slot while S03 renders in it
    const w = world({ cycles: ['S03', 'S02'], hold: (shot, attempt) => shot === 'S03' && attempt === 1 });
    const run = failureOf(renderStage(ctx));
    await until(() => w.held.has('S03') && w.queued.includes('S02#1'), 'S02 waits for the Blender slot S03 holds');
    const reason = new Error('cancelled by the user');
    ac.abort(reason);
    w.release('S03');
    expect(await run).toBe(reason);
    // before the fix S02 ran Blender once S03 left the slot, and S02 was saved
    expect(w.queued).toEqual(['S03#1', 'S02#1']);
    expect(w.started).toEqual(['S03#1']);
    expect(log.records.filter((r) => r.msg === 'shot not started: the render stops').map((r) => r.data)).toEqual([{ shot: 'S02', attempt: 1 }]);
    expect(log.records.some((r) => r.msg === 'shot render attempt failed')).toBe(false);
    // S03 was rendering when the run was aborted: it finished and was saved
    expect(Object.keys(loadState(ID).shots.draft ?? {})).toEqual(['S03']);
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions.every((s) => s.closed)).toBe(true);
  });
});

describe('render stage: progress', () => {
  /** The `overall` field of every progress line the workers logged, in order. */
  const overall = (log: MemLog) => log.records.filter((r) => r.data && 'overall' in r.data).map((r) => r.data!.overall);

  it("counts each frame of a shot once: a retry that renders a failed attempt's frames again does not pass the total", async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    // S03's first attempt renders 40 of its 72 frames and fails; its retry renders all 72
    world({
      frames: (shot, attempt, total) => (shot === 'S03' && attempt === 1 ? range(0, 40) : range(0, total)),
      fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('Target crashed') : undefined),
    });
    await renderStage(ctx);
    expect(log.records.find((r) => r.msg === 'rendering shots')?.data?.totalFrames).toBe(162);
    // before the fix: 70/162 at the retry's 30th frame, then up to 202/162 (and a negative ETA past 162)
    expect(overall(log)).toEqual(['30/162', '40/162', '60/162', '72/162', '102/162', '126/162', '156/162', '162/162']);
  });

  it('counts the frames a retry keeps from its failed attempt (a Cycles resume): the total is still reached', async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    // as a Cycles retry resumes from the frames its failed attempt kept, S03's retry renders only its last 32 frames
    world({
      frames: (shot, attempt, total) => (shot === 'S03' ? (attempt === 1 ? range(0, 40) : range(40, total)) : range(0, total)),
      fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('blender exited with code 1') : undefined),
    });
    await renderStage(ctx);
    expect(overall(log)).toEqual(['30/162', '60/162', '72/162', '102/162', '126/162', '156/162', '162/162']);
  });
});
