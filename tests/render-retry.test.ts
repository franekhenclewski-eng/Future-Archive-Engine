/**
 * The render stage's retries and progress (src/pipeline/stages/render.ts, renderStage), without a browser: the browser
 * session, the shot render, the backend plan and the free memory are fakes (vi.mock), on a scratch copy of a testbed
 * (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR). Regressions from the automated review of pull request 7:
 * - a shot whose attempt failed after the render had stopped (another shot failed for good, or the run's signal was
 *   aborted) was tried again, each time in a new browser: the retry loop never asked whether the render stops;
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
}));

vi.mock('../src/engines/render/host/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/engines/render/host/index.js')>()),
  // a browser session that costs nothing: the tests count how many were opened and whether each was closed
  RuntimeSession: {
    open: async () => {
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
  // every shot on Three.js: no Blender lookup
  planBackends: async (spec: ProductionSpec) => ({ shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' }])), fallbacks: [] }),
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
 * an attempt open until the test rejects it (as a browser that crashes ends a real render); `fail` makes an attempt
 * throw after its frames.
 */
function world(
  o: {
    hold?: (shot: string, attempt: number) => boolean;
    fail?: (shot: string, attempt: number) => Error | undefined;
    frames?: (shot: string, attempt: number, total: number) => number[];
  } = {},
) {
  const started: string[] = [];
  const held = new Map<string, (e: Error) => void>();
  fake.sessions = [];
  fake.render = async (ctx, id, _session, plan, onFrame, aux) => {
    const attempt = started.filter((x) => x.startsWith(`${id}#`)).length + 1;
    started.push(`${id}#${attempt}`);
    const total = ctx.timeline.shots.find((t) => t.id === id)!.renderFrames;
    if (o.hold?.(id, attempt)) await new Promise<void>((_resolve, reject) => held.set(id, reject));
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
  return { started, held, reject: (shot: string, e: Error) => held.get(shot)!(e) };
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
