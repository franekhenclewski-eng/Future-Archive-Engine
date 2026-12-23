/**
 * The render stage on its job graph (ADR-036), without a browser: what the stage uses of the outside world (the backend
 * plan, browser sessions, the shot render, the cached-file check, memory and CPUs) is replaced by fakes through
 * `renderStage`'s overrides, on a scratch copy of a testbed (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR). What a real render
 * produces is checked by tests/render-stage-parity.test.ts (Chromium-gated).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Logger, type LogLevel, type LogRecord } from '../src/core/logger.js';
import { runSyncExitHooks } from '../src/core/exit-hooks.js';
import { outDir, paths } from '../src/core/paths.js';
import type { ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { CONTACT_METRICS_VERSION, type FootContactSummary } from '../src/engines/character/index.js';
import { gradeSourceHash } from '../src/engines/cycles/index.js';
import { QUALITY } from '../src/engines/render/index.js';
import type { RuntimeSession } from '../src/engines/render/host/index.js';
import type { ShotBackend } from '../src/pipeline/backends.js';
import { PermanentError, visualShotKey } from '../src/pipeline/cache.js';
import { openJournal, writeProgress } from '../src/pipeline/journal.js';
import { BLENDER_MEMORY_MB, type Job, type JobGraph } from '../src/pipeline/jobs.js';
import { loadSpec, type HistoryEntry } from '../src/pipeline/production.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import { loadState, shotFile } from '../src/pipeline/state.js';
import { plannedFrames, renderProgress, renderStage, type PlannedFrames, type RenderStageDeps } from '../src/pipeline/stages/render.js';
import { DiskAdmissionError } from '../src/pipeline/scheduler.js';
import { frameBytesBound, type KeptFrameSet } from '../src/pipeline/resources.js';
import { loadRenderConfig } from '../src/core/config.js';
import { closeFrames, frameName, prepareFrames, recordFrame } from '../src/lib/media/frames.js';
import { CHARACTER_PREPARATION_SCHEMA, CharacterPreparationError, prepareCharacters, type CharacterPreparationOptions } from '../src/pipeline/character-production.js';

const ID = 'testbed-temporal-reference';
const RUNTIME = 'runtime-under-test';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-render-stage-'));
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
  const entry: HistoryEntry = {
    runId,
    startedAt: new Date().toISOString(),
    status: 'running',
    runner: { pid: process.pid, host: 'host-under-test', token: 'token', since: new Date().toISOString() },
    quality: 'draft',
    stages: {},
  };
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
    runtimeHash: RUNTIME,
    renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
  };
  return { ctx, log };
}

/** A current foot-contact record that passed. */
const FEET: FootContactSummary = {
  version: CONTACT_METRICS_VERSION,
  backend: 'threejs',
  locomotion: '2.0.0',
  pass: true,
  maxMm: { drift: 0, penetration: 0, lift: 0, ikError: 0, drag: 0 },
  discontinuities: 0,
  unexplainedLockLoss: 0,
  freshMismatchMm: 0,
  report: 'qc/foot-contact/draft/S01.json',
};

const CYCLES: ShotBackend = {
  backend: 'cycles',
  blender: { path: '/opt/blender-under-test/blender', version: '5.0.1' },
  device: 'cpu',
  profile: { name: 'draft', spec: {} as never },
  salt: { cycles: 'under-test' },
};
/** What the backend adds to a Cycles shot's key here: the testbed has a look, so the post stage that writes the file is in it. */
const CYCLES_KEY_SALT = { cycles: 'under-test', grade: gradeSourceHash() };

interface FakeSession {
  id: number;
  closed: boolean;
  failed: boolean;
  close(): Promise<void>;
}

/**
 * The fakes: a shot render that reports every frame (or those `frames` gives) and writes a small file; `hold` keeps a
 * shot's render open until the test releases or rejects it (or its signal aborts, as closing the browser ends a real
 * render); `fail` makes an attempt throw after its frames; `slowOpen` keeps each browser opening until the test calls
 * `opened()`.
 */
function world(
  o: {
    backends?: (spec: ProductionSpec) => Record<string, ShotBackend>;
    verify?: (shot: string) => string | null;
    fail?: (shot: string, attempt: number) => Error | undefined;
    hold?: (shot: string, attempt: number) => boolean;
    memory?: number;
    cpus?: number;
    slowOpen?: boolean;
    /** closing a browser session fails (after it is marked closed) */
    closeFails?: boolean;
    /** the frames an attempt reports, in order (default: every frame of the shot) */
    frames?: (shot: string, attempt: number, total: number) => number[];
    /** the foot contact of a cached shot measured again (default: a current record that passed) */
    measure?: (shot: string) => FootContactSummary | undefined;
  } = {},
) {
  const started: string[] = [];
  const sessions: FakeSession[] = [];
  const problems: string[] = [];
  const verified: string[] = [];
  const measured: string[] = [];
  const signals: AbortSignal[] = [];
  const held = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
  const opening: Array<() => void> = [];
  const peak = { running: 0, cycles: 0 };
  let running = 0;
  let cycles = 0;
  const deps: Partial<RenderStageDeps> = {
    planBackends: async (spec) => ({ shots: o.backends?.(spec) ?? Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' } as ShotBackend])), fallbacks: [] }),
    openSession: async () => {
      const s: FakeSession = {
        id: sessions.length,
        closed: false,
        failed: false,
        close: async () => {
          s.closed = true;
          if (o.closeFails) throw new Error('browser close failed');
        },
      };
      sessions.push(s);
      if (o.slowOpen) await new Promise<void>((r) => opening.push(r));
      return s as unknown as RuntimeSession;
    },
    verifyShot: async (file) => {
      const shot = path.basename(file, '.mp4');
      verified.push(shot);
      return o.verify?.(shot) ?? null;
    },
    measureShot: async (_ctx, id, session) => {
      const s = session as unknown as FakeSession;
      if (s.closed || s.failed) problems.push(`${id} was measured in a session that is ${s.closed ? 'closed' : 'failed'}`);
      measured.push(id);
      return o.measure ? o.measure(id) : FEET;
    },
    memory: () => o.memory ?? 64_000,
    cpus: () => o.cpus ?? 4,
    renderShot: async (ctx, id, session, plan, onFrame, aux) => {
      const s = session as unknown as FakeSession;
      if (s.closed || s.failed) problems.push(`${id} was given a session that is ${s.closed ? 'closed' : 'failed'}`);
      const attempt = started.filter((x) => x.startsWith(`${id}#`)).length + 1;
      started.push(`${id}#${attempt}`);
      signals.push(ctx.signal!);
      peak.running = Math.max(peak.running, ++running);
      if (plan.backend === 'cycles') peak.cycles = Math.max(peak.cycles, ++cycles);
      try {
        const total = ctx.timeline.shots.find((t) => t.id === id)!.renderFrames;
        await aux.blender(async () => {
          await new Promise((r) => setTimeout(r, 2));
          if (o.hold?.(id, attempt))
            await new Promise<void>((resolve, reject) => {
              held.set(id, { resolve, reject });
              ctx.signal?.addEventListener('abort', () => reject(new Error('Target page, context or browser has been closed')), { once: true });
            });
          for (const f of o.frames?.(id, attempt, total) ?? range(0, total)) onFrame(f, total);
        });
        const e = o.fail?.(id, attempt);
        if (e) {
          s.failed = true;
          throw e;
        }
        const file = shotFile(ctx.dirs.shots, ctx.opts.quality, id);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `fake ${id}`);
        return {
          key: aux.key,
          file,
          frames: total,
          seconds: 0.05,
          msPerFrame: 1,
          errors: aux.log.errors - aux.errorsBefore,
          renderedAt: new Date().toISOString(),
          sha256: `sha-${id}`,
          width: ctx.quality.width,
          height: ctx.quality.height,
          backend: plan.backend,
        };
      } finally {
        running--;
        if (plan.backend === 'cycles') cycles--;
      }
    },
  };
  return {
    deps,
    started,
    sessions,
    problems,
    verified,
    measured,
    signals,
    held,
    peak,
    opening,
    release: (shot: string) => held.get(shot)!.resolve(),
    reject: (shot: string, e: Error) => held.get(shot)!.reject(e),
    opened: () => opening.splice(0).forEach((r) => r()),
  };
}

/** The frame indices first … last − 1. */
const range = (first: number, last: number) => Array.from({ length: last - first }, (_, i) => first + i);

/** The `overall` field of every progress line the workers logged, in order. */
const overallOf = (log: { records: LogRecord[] }) => log.records.filter((r) => typeof r.data?.overall === 'string').map((r) => r.data!.overall);

/** What the run journal holds: jobs.json, events.jsonl, progress.json. */
function journalOf(ctx: RunContext) {
  const read = (f: string) => fs.readFileSync(path.join(ctx.journal.dir, f), 'utf8');
  return {
    jobs: JSON.parse(read('jobs.json')) as { schema: string; runId: string; stage: string; failurePolicy: string; slots: Record<string, number>; order: string[]; jobs: Record<string, Job> },
    events: read('events.jsonl')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>),
    progress: JSON.parse(read('progress.json')) as Record<string, any>,
  };
}

const jobState = (ctx: RunContext, shot: string) => {
  try {
    return journalOf(ctx).jobs.jobs[`render-frames:${shot}`]?.state;
  } catch {
    return undefined;
  }
};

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

describe('render stage on the job graph', () => {
  it('renders the shots that are not up to date, longest first, and records its jobs in the run journal', async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    const w = world();
    const files = await renderStage(ctx, w.deps);
    expect(w.started).toEqual(['S03#1', 'S02#1', 'S01#1']);
    expect(files).toEqual(['S01', 'S02', 'S03'].map((id) => shotFile(ctx.dirs.shots, 'draft', id)));
    expect(ctx.shotFiles).toEqual(files);
    expect(ctx.renderStats).toMatchObject({ rendered: ['S03', 'S02', 'S01'], cached: [], framesRendered: 162, workers: 1, limitedBy: 'request' });
    expect(log.records.find((r) => r.msg === 'rendering shots')?.data).toEqual({ pending: ['S03', 'S02', 'S01'], workers: 1, quality: 'draft', totalFrames: 162 });
    // each shot's state is saved as it finishes, under its render key
    const st = loadState(ID).shots.draft;
    expect(Object.keys(st).sort()).toEqual(['S01', 'S02', 'S03']);
    expect(st.S02.key).toBe(visualShotKey(ctx.spec, 'S02', RUNTIME, 'draft'));
    // one browser session for the one worker, reused across shots, closed at the end
    expect(w.sessions).toHaveLength(1);
    expect(w.sessions[0].closed).toBe(true);
    expect(w.problems).toEqual([]);

    const j = journalOf(ctx);
    expect(j.jobs).toMatchObject({
      schema: 'fae.jobs/1',
      runId: ctx.runId,
      stage: 'render',
      failurePolicy: 'drain',
      slots: { chromium: 1, blender: 1, ffmpeg: 1 },
      order: ['render-frames:S03', 'render-frames:S02', 'render-frames:S01'],
    });
    for (const id of j.jobs.order) expect(j.jobs.jobs[id]).toMatchObject({ state: 'done', attempts: 1, slots: { chromium: 1 }, retry: { attempts: 3, backoffMs: 0 } });
    expect(j.jobs.jobs['render-frames:S03'].progress).toEqual({ done: 72, total: 72, reused: 0, unit: 'frames' });
    expect(j.events.filter((e) => e.job === 'render-frames:S02').map((e) => `${e.from}>${e.to}:${e.event}`)).toEqual(['pending>ready:deps-done', 'ready>running:granted', 'running>done:finished']);
    expect(j.events.find((e) => e.job === 'render-frames:S02' && e.to === 'running')).toMatchObject({ type: 'job', attempt: 1, slot: 0 });
    expect(j.progress).toMatchObject({
      runId: ctx.runId,
      pid: process.pid,
      host: 'host-under-test',
      stage: 'render',
      jobs: { total: 3, done: 3, running: 0, failed: 0, cached: 0, waiting: 0, cancelled: 0, interrupted: 0 },
      frames: { total: 162, reused: 0, rendered: 162, todo: 0 },
      etaSec: 0,
      etaBasis: 'measured this run (162 frames)',
    });
    expect(j.progress.shots.S03).toEqual({ state: 'done', done: 72, total: 72, reused: 0, attempts: 1 });
  });

  it('measures the feet of a cached shot without a current record again, and renders nothing for it (H7)', async () => {
    const cached = (ctx: RunContext, feet: Record<string, FootContactSummary | undefined>) => {
      ctx.state.shots.draft = Object.fromEntries(
        Object.entries(feet).map(([id, footContact]) => [
          id,
          {
            key: visualShotKey(ctx.spec, id, RUNTIME, 'draft'),
            file: shotFile(ctx.dirs.shots, 'draft', id),
            frames: ctx.timeline.shots.find((t) => t.id === id)!.renderFrames,
            seconds: 1,
            msPerFrame: 18,
            errors: 0,
            renderedAt: '2026-12-01T00:00:00.000Z',
            sha256: `recorded-${id}`,
            ...(footContact ? { footContact } : {}),
          },
        ]),
      );
    };
    // S01 has no record (its measurement failed after the render), S02 one of older metrics, S03 no characters
    {
      const { ctx } = scratchRun({ workers: 1 });
      cached(ctx, { S01: undefined, S02: { ...FEET, version: '2.1.0' }, S03: undefined });
      const w = world();
      await renderStage(ctx, w.deps);
      expect(w.started).toEqual([]);
      expect([...w.measured].sort()).toEqual(['S01', 'S02']);
      const st = loadState(ID).shots.draft;
      expect(st.S01).toMatchObject({ sha256: 'recorded-S01', footContact: { version: CONTACT_METRICS_VERSION, pass: true } });
      expect(st.S02).toMatchObject({ sha256: 'recorded-S02', footContact: { version: CONTACT_METRICS_VERSION } });
      expect(st.S03?.footContact).toBeUndefined();
      expect(w.sessions.every((s) => s.closed)).toBe(true);
      expect(w.problems).toEqual([]);
    }
    // a current record: neither measured nor a browser opened for it
    {
      const { ctx } = scratchRun({ workers: 1 });
      cached(ctx, { S01: FEET, S02: FEET, S03: undefined });
      const w = world();
      await renderStage(ctx, w.deps);
      expect(w.measured).toEqual([]);
      expect(w.sessions).toEqual([]);
    }
    // it fails again: the stage ends well, the file and its record stay, QC will say that the feet were not measured
    {
      const { ctx, log } = scratchRun({ workers: 1 });
      cached(ctx, { S01: undefined, S02: FEET, S03: undefined });
      const w = world({
        measure: () => {
          throw new Error('Target page, context or browser has been closed');
        },
      });
      expect(await renderStage(ctx, w.deps)).toHaveLength(3);
      expect(w.measured).toEqual(['S01']);
      expect(ctx.state.shots.draft!.S01).toMatchObject({ sha256: 'recorded-S01' });
      expect(ctx.state.shots.draft!.S01!.footContact).toBeUndefined();
      expect(log.records.find((r) => r.msg === 'the foot contact of a cached shot was not measured')?.data).toMatchObject({ shot: 'S01', error: 'Target page, context or browser has been closed' });
      expect(w.sessions.every((s) => s.closed)).toBe(true);
    }
  });

  it('measures the feet of a cached Cycles shot from what its render kept: no browser is opened for it', async () => {
    const { ctx } = scratchRun({ workers: 1 });
    const threejs = { backend: 'threejs' } as ShotBackend;
    const w = world({ backends: (spec) => Object.fromEntries(spec.shots.map((s) => [s.id, s.id === 'S02' ? CYCLES : threejs])) });
    ctx.state.shots.draft = Object.fromEntries(
      ctx.spec.shots.map((s) => [
        s.id,
        {
          key: visualShotKey(ctx.spec, s.id, RUNTIME, 'draft', s.id === 'S02' ? CYCLES_KEY_SALT : undefined),
          file: shotFile(ctx.dirs.shots, 'draft', s.id),
          frames: ctx.timeline.shots.find((t) => t.id === s.id)!.renderFrames,
          seconds: 1,
          msPerFrame: 18,
          errors: 0,
          renderedAt: '2026-12-01T00:00:00.000Z',
          sha256: `recorded-${s.id}`,
          backend: s.id === 'S02' ? ('cycles' as const) : ('threejs' as const),
          ...(s.id === 'S01' ? { footContact: FEET } : s.id === 'S02' ? { footContact: { ...FEET, version: '1.0.0', backend: 'cycles' as const } } : {}),
        },
      ]),
    );
    const given: unknown[] = [];
    const measureShot: RenderStageDeps['measureShot'] = async (_ctx, id, session) => (given.push([id, session]), { ...FEET, backend: 'cycles' });
    await renderStage(ctx, { ...w.deps, measureShot });
    expect(w.started).toEqual([]);
    expect(given).toEqual([['S02', undefined]]);
    expect(w.sessions).toEqual([]);
    expect(loadState(ID).shots.draft.S02).toMatchObject({ sha256: 'recorded-S02', footContact: { version: CONTACT_METRICS_VERSION, backend: 'cycles' } });
  });

  it('reuses a cached shot only while its file still verifies; a forced shot is not even checked', async () => {
    const record = (ctx: RunContext) => {
      ctx.state.shots.draft = {
        S02: {
          key: visualShotKey(ctx.spec, 'S02', RUNTIME, 'draft'),
          file: shotFile(ctx.dirs.shots, 'draft', 'S02'),
          frames: 54,
          seconds: 1,
          msPerFrame: 18,
          errors: 0,
          renderedAt: '2026-12-01T00:00:00.000Z',
          sha256: 'recorded',
        },
      };
    };
    // verified: reused, in its place in the plan
    {
      const { ctx, log } = scratchRun({ workers: 1 });
      record(ctx);
      const w = world();
      expect(await renderStage(ctx, w.deps)).toHaveLength(3);
      expect(w.verified).toEqual(['S02']);
      expect(w.started).toEqual(['S03#1', 'S01#1']);
      expect(ctx.renderStats.cached).toEqual(['S02']);
      expect(log.records.some((r) => r.msg === 'shot up to date (cached, verified)' && r.data?.shot === 'S02')).toBe(true);
      const j = journalOf(ctx);
      expect(j.jobs.order).toEqual(['render-frames:S03', 'render-frames:S02', 'render-frames:S01']);
      expect(j.jobs.jobs['render-frames:S02']).toMatchObject({ state: 'done', cached: true, attempts: 0 });
      expect(j.events.filter((e) => e.job === 'render-frames:S02')).toMatchObject([{ type: 'job', from: 'pending', to: 'done', event: 'cached' }]);
      expect(j.progress.shots.S02).toEqual({ state: 'done', cached: true });
      expect(j.progress.jobs).toMatchObject({ total: 3, done: 3, cached: 1 });
      expect(j.progress.frames).toEqual({ total: 108, reused: 0, rendered: 108, todo: 0 });
    }
    // the record is current but the file no longer verifies: rendered again
    {
      const { ctx, log } = scratchRun({ workers: 1 });
      record(ctx);
      const w = world({ verify: () => 'sha256 differs from the record' });
      await renderStage(ctx, w.deps);
      expect(w.started).toEqual(['S03#1', 'S02#1', 'S01#1']);
      expect(ctx.renderStats.cached).toEqual([]);
      expect(log.records.find((r) => r.msg === 'cached shot is unusable — re-rendering')?.data).toEqual({ shot: 'S02', problem: 'sha256 differs from the record' });
    }
    // the file verifies, but a render after it found frames that draw differently and did not finish: rendered again
    {
      const { ctx, log } = scratchRun({ workers: 1 });
      record(ctx);
      ctx.state.unfinishedDifferences = { 'draft/S02': { key: ctx.state.shots.draft.S02.key, frames: [5, 7] }, 'draft/S01': { key: 'an older key', frames: [1] } };
      const w = world();
      await renderStage(ctx, w.deps);
      expect(w.started).toEqual(['S03#1', 'S02#1', 'S01#1']);
      expect(w.verified).toEqual([]);
      expect(log.records.find((r) => r.msg === 'cached shot is unusable — re-rendering')?.data).toEqual({ shot: 'S02', problem: 'frame(s) 5, 7 drew differently in a render that did not finish' });
    }
    // forced: rendered without looking at the file
    {
      const { ctx } = scratchRun({ workers: 1, force: ['S02'] });
      record(ctx);
      const w = world();
      await renderStage(ctx, w.deps);
      expect(w.verified).toEqual([]);
      expect(w.started).toEqual(['S03#1', 'S02#1', 'S01#1']);
    }
  });

  it('renders only the shots --shot selects', async () => {
    const { ctx } = scratchRun({ workers: 2, only: ['S01'] });
    const w = world();
    expect(await renderStage(ctx, w.deps)).toEqual([shotFile(ctx.dirs.shots, 'draft', 'S01')]);
    expect(w.started).toEqual(['S01#1']);
    expect(ctx.renderStats.workers).toBe(1);
    expect(journalOf(ctx).jobs.order).toEqual(['render-frames:S01']);
  });

  it('renders shots side by side on the planned workers, one browser session per worker', async () => {
    const { ctx } = scratchRun();
    const w = world({ hold: () => true });
    const run = renderStage(ctx, w.deps);
    await until(() => w.held.size === 3, 'three shots in flight');
    expect(ctx.renderStats).toMatchObject({ workers: 3, limitedBy: 'cpu' });
    expect(journalOf(ctx).progress.jobs).toMatchObject({ running: 3, done: 0 });
    for (const id of ['S01', 'S02', 'S03']) w.release(id);
    await run;
    expect(w.peak.running).toBe(3);
    expect(w.sessions).toHaveLength(3);
    expect(w.sessions.every((s) => s.closed)).toBe(true);
    expect(w.problems).toEqual([]);
  });

  it('gives a Cycles shot the one Blender slot: two Cycles shots never render at once, a Three.js shot renders beside one', async () => {
    const { ctx } = scratchRun();
    const w = world({ backends: () => ({ S01: { backend: 'threejs' }, S02: CYCLES, S03: CYCLES }) });
    await renderStage(ctx, w.deps);
    expect(w.peak.cycles).toBe(1);
    expect(w.peak.running).toBe(2);
    expect(w.started).toEqual(['S03#1', 'S01#1', 'S02#1']);
    const j = journalOf(ctx).jobs;
    expect(j.jobs['render-frames:S03']).toMatchObject({ slots: { chromium: 1, blender: 1, memMB: BLENDER_MEMORY_MB }, retry: { attempts: 2, backoffMs: 0 } });
    // the Three.js shot keeps its frames at draft (config/render.json frames.persist): it carries their bytes, not a Blender slot
    const s01 = ctx.timeline.shots.find((t) => t.id === 'S01')!.renderFrames;
    expect(j.jobs['render-frames:S01'].slots).toEqual({ chromium: 1, diskBytes: s01 * frameBytesBound(QUALITY.draft.width, QUALITY.draft.height) });
    // a Cycles shot's key carries its backend salt
    expect(loadState(ID).shots.draft.S02.key).toBe(visualShotKey(ctx.spec, 'S02', RUNTIME, 'draft', CYCLES_KEY_SALT));
  });

  it('tries a failing Three.js shot 3 times, each time on a browser that has not failed, and fails the stage naming the shot', async () => {
    const { ctx } = scratchRun({ workers: 1 });
    const w = world({ fail: (shot) => (shot === 'S03' ? new Error('renderer crashed') : undefined) });
    const err = await failureOf(renderStage(ctx, w.deps));
    expect(err?.message).toBe('shot S03 failed after 3 attempts: renderer crashed');
    // a retry waits for a free worker like any job: the other shots render in between
    expect(w.started).toEqual(['S03#1', 'S02#1', 'S03#2', 'S01#1', 'S03#3']);
    expect(w.problems).toEqual([]);
    expect(w.sessions.every((s) => s.closed)).toBe(true);
    expect(Object.keys(loadState(ID).shots.draft).sort()).toEqual(['S01', 'S02']);
    const j = journalOf(ctx);
    expect(j.jobs.jobs['render-frames:S03']).toMatchObject({ state: 'failed', attempts: 3, error: { message: 'renderer crashed', permanent: true } });
    expect(j.events.filter((e) => e.job === 'render-frames:S03' && e.from === 'running').map((e) => [e.to, e.attempt, e.error])).toEqual([
      ['retry-wait', 1, 'renderer crashed'],
      ['retry-wait', 2, 'renderer crashed'],
      ['failed', 3, 'renderer crashed'],
    ]);
    expect(j.progress.jobs).toMatchObject({ done: 2, failed: 1 });
  });

  // Review fix (a finding of an automated review of the render stage before the scheduler, carried over into it): the
  // progress log counted a frame again each time a retry reported it, so its overall count passed the run's total
  // (124/162 at the 30th frame of S03's retry here, then up to 202/162) and its ETA went negative. Each frame of a shot
  // now counts once.
  it("counts each frame of a shot once in the progress log: a retry that renders a failed attempt's frames again does not pass the total", async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    // S03's first attempt renders 40 of its 72 frames and fails; its retry renders all 72
    const w = world({
      frames: (shot, attempt, total) => (shot === 'S03' && attempt === 1 ? range(0, 40) : range(0, total)),
      fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('renderer crashed') : undefined),
    });
    await renderStage(ctx, w.deps);
    expect(w.started).toEqual(['S03#1', 'S02#1', 'S03#2', 'S01#1']);
    expect(overallOf(log)).toEqual(['30/162', '70/162', '94/162', '94/162', '114/162', '126/162', '156/162', '162/162']);
    const lines = log.records.filter((r) => typeof r.data?.overall === 'string');
    expect(lines.every((r) => (r.data!.etaSec as number) >= 0)).toBe(true);
    // progress.json counts each attempt from 0 (the scheduler resets a job's progress when an attempt starts)
    expect(journalOf(ctx).progress.frames).toEqual({ total: 162, reused: 0, rendered: 162, todo: 0 });
  });

  // Review fix: the first fix of the overshoot above dropped a failed attempt's frames from the count, which left it short
  // of the total (122/162 here) after a Cycles retry: that keeps the frames its failed attempt recorded (cycles/resume.ts)
  // and reports only the frames it renders.
  it('counts the frames a retry keeps from its failed attempt (a Cycles resume): the progress log still reaches the total', async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    // S03's retry renders only the 32 frames its failed attempt did not record
    const w = world({
      frames: (shot, attempt, total) => (shot === 'S03' ? (attempt === 1 ? range(0, 40) : range(40, total)) : range(0, total)),
      fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('blender exited with code 1') : undefined),
    });
    await renderStage(ctx, w.deps);
    expect(w.started).toEqual(['S03#1', 'S02#1', 'S03#2', 'S01#1']);
    expect(overallOf(log)).toEqual(['30/162', '70/162', '94/162', '114/162', '126/162', '156/162', '162/162']);
  });

  // X19 O6: the attempt's log line and its events.jsonl entry kept the first 500 characters of the error; a Blender
  // failure ends with its exception, after the traceback, so neither had it.
  it("keeps a failed attempt's error start and end (the exception) in its log line and events.jsonl, within 500 characters", async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    const blender = `blender failed for S03 (exit 1): Traceback (most recent call last): | ${'  File "/srv/fae/src/engines/cycles/blender/render_contract.py", line 669, in main | '.repeat(6)}TypeError: 'str' object cannot be interpreted as an integer | Blender quit`;
    const w = world({ fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error(blender) : undefined) });
    await renderStage(ctx, w.deps);
    const logged = log.records.find((r) => r.msg === 'shot render attempt failed')!.data!.error as string;
    const event = journalOf(ctx).events.find((e) => e.job === 'render-frames:S03' && e.to === 'retry-wait')!.error as string;
    for (const [where, kept] of [
      ['log line', logged],
      ['events.jsonl', event],
    ] as const) {
      expect(kept.length, where).toBeLessThanOrEqual(500);
      expect(kept.startsWith('blender failed for S03 (exit 1)'), where).toBe(true);
      expect(kept, `${where}: the exception line is lost`).toContain("TypeError: 'str' object cannot be interpreted as an integer");
    }
  });

  // X19 O3: a resume renders only the frames an earlier run did not keep, and a backend reports only the frames it
  // renders, so the progress log ended short of its total (142/162 here) and its ETA counted the kept frames as to do.
  it('counts the frames the plan keeps from an earlier run as done: the progress log of a resume reaches its total', async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    // S03 kept 20 of its 72 frames from an earlier run; its render reports frames 20 … 71
    const inspect: RenderStageDeps['inspect'] = ({ shot, total }) => (shot === 'S03' ? { total, reusable: 20, missing: range(20, total), failed: [], stale: false } : null);
    const w = world({ frames: (shot, _attempt, total) => (shot === 'S03' ? range(20, total) : range(0, total)) });
    await renderStage(ctx, { ...w.deps, inspect });
    expect(w.started).toEqual(['S03#1', 'S02#1', 'S01#1']);
    expect(overallOf(log)).toEqual(['30/162', '60/162', '72/162', '102/162', '126/162', '156/162', '162/162']);
    expect(log.records.find((r) => r.msg === 'rendering shots')?.data).toMatchObject({ totalFrames: 162, reusedFrames: 20 });
    // the ETA of the first line: the time of 10 rendered frames per frame, for the 132 frames left
    const first = log.records.find((r) => r.data?.overall === '30/162')!;
    expect(first.data!.etaSec as number).toBeGreaterThanOrEqual(0);
    expect(journalOf(ctx).progress.frames).toMatchObject({ total: 162, reused: 20 });
  });

  // The same review found that a browser session whose close failed after a failed attempt replaced the attempt's error
  // and skipped the retry. On the job graph a session leaves the pool before it is closed, and a close error is reported,
  // never thrown: the attempt keeps its own error and is retried on a new session.
  it('keeps a failed attempt’s own error and retries it when its browser session cannot be closed', async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    const w = world({ closeFails: true, fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('renderer crashed') : undefined) });
    expect(await renderStage(ctx, w.deps)).toHaveLength(3);
    expect(w.started).toEqual(['S03#1', 'S02#1', 'S03#2', 'S01#1']);
    expect(w.problems).toEqual([]); // no attempt was given the session that failed
    const j = journalOf(ctx);
    expect(j.events.find((e) => e.job === 'render-frames:S03' && e.to === 'retry-wait')).toMatchObject({ error: 'renderer crashed' });
    expect(j.jobs.jobs['render-frames:S03']).toMatchObject({ state: 'done', attempts: 2 });
    expect(log.records.some((r) => r.msg.startsWith('render stage: a browser session') && r.data?.error === 'browser close failed')).toBe(true);
  });

  it('tries a failing Cycles shot 2 times; a shot not started by then does not start', async () => {
    const { ctx } = scratchRun({ workers: 1 });
    const w = world({
      backends: () => ({ S01: { backend: 'threejs' }, S02: { backend: 'threejs' }, S03: CYCLES }),
      fail: (shot) => (shot === 'S03' ? new Error('blender exited with code 1') : undefined),
    });
    const err = await failureOf(renderStage(ctx, w.deps));
    expect(err?.message).toBe('shot S03 failed after 2 attempts: blender exited with code 1');
    expect(w.started).toEqual(['S03#1', 'S02#1', 'S03#2']);
    expect(journalOf(ctx).jobs.jobs['render-frames:S01']).toMatchObject({ state: 'cancelled', attempts: 0, reason: 'not started: the run stops after render-frames:S03 failed' });
  });

  it('fails a shot with a PermanentError at once, as itself; no new shot starts, the one in flight finishes first and is saved', async () => {
    const { ctx } = scratchRun({ workers: 2 });
    const fatal = new PermanentError('the shot asks for a prop the runtime does not know');
    const w = world({ hold: (shot) => shot === 'S02', fail: (shot) => (shot === 'S03' ? fatal : undefined) });
    const run = renderStage(ctx, w.deps);
    let settled = false;
    void run.then(
      () => (settled = true),
      () => (settled = true),
    );
    await until(() => jobState(ctx, 'S03') === 'failed' && w.held.has('S02'), 'S03 failed while S02 renders');
    await new Promise((r) => setTimeout(r, 30));
    // the stage does not end while a shot still renders, and the free worker takes no new shot
    expect(settled).toBe(false);
    expect(w.started).toEqual(['S03#1', 'S02#1']);
    w.release('S02');
    expect(await failureOf(run)).toBe(fatal);
    expect(w.started).toEqual(['S03#1', 'S02#1']);
    expect(Object.keys(loadState(ID).shots.draft)).toEqual(['S02']);
    const j = journalOf(ctx);
    expect(j.jobs.jobs['render-frames:S03']).toMatchObject({ state: 'failed', attempts: 1, error: { permanent: true } });
    expect(j.jobs.jobs['render-frames:S02']).toMatchObject({ state: 'done', attempts: 1 });
    expect(j.jobs.jobs['render-frames:S01']).toMatchObject({ state: 'cancelled', attempts: 0, reason: 'not started: the run stops after render-frames:S03 failed' });
    expect(j.progress.jobs).toMatchObject({ done: 1, failed: 1, cancelled: 1, running: 0 });
  });

  // Hand-off: a retrying shot kept retrying after another shot's permanent failure (the retry loop was inside the shot).
  it('does not retry a shot whose attempt fails after another shot failed for good', async () => {
    const { ctx } = scratchRun({ workers: 2 });
    const fatal = new PermanentError('the scene contract is invalid');
    const w = world({ hold: (shot) => shot === 'S03', fail: (shot) => (shot === 'S02' ? fatal : undefined) });
    const run = renderStage(ctx, w.deps);
    await until(() => jobState(ctx, 'S02') === 'failed' && w.held.has('S03'), 'S02 failed while S03 renders');
    w.reject('S03', new Error('Target crashed'));
    expect(await failureOf(run)).toBe(fatal);
    expect(w.started).toEqual(['S03#1', 'S02#1']);
    expect(journalOf(ctx).jobs.jobs['render-frames:S03']).toMatchObject({ state: 'cancelled', attempts: 1, reason: 'not retried: the run stops after render-frames:S02 failed' });
  });

  // Review fix: with one worker, a shot's retry waits for the browser slot the next shot took; when that shot failed for
  // good, the retry still started on the freed slot.
  it('does not retry a shot whose retry waits for the browser slot once another shot failed for good', async () => {
    const { ctx } = scratchRun({ workers: 1 });
    const fatal = new PermanentError('the scene contract is invalid');
    const w = world({ hold: (shot) => shot === 'S02', fail: (shot, attempt) => (shot === 'S03' && attempt === 1 ? new Error('renderer crashed') : undefined) });
    const run = renderStage(ctx, w.deps);
    await until(() => w.held.has('S02') && jobState(ctx, 'S03') === 'ready', 'the retry of S03 waiting for the slot S02 holds');
    w.reject('S02', fatal);
    expect(await failureOf(run)).toBe(fatal);
    expect(w.started).toEqual(['S03#1', 'S02#1']);
    const j = journalOf(ctx).jobs;
    expect(j.jobs['render-frames:S03']).toMatchObject({ state: 'cancelled', attempts: 1, reason: 'not retried: the run stops after render-frames:S02 failed' });
    expect(j.jobs['render-frames:S01']).toMatchObject({ state: 'cancelled', attempts: 0 });
    expect(w.sessions.every((s) => s.closed)).toBe(true);
  });

  // Hand-off: shots already queued on the serial Blender slot still ran after a permanent failure.
  it('does not start a Cycles shot waiting for the Blender slot once another shot failed for good', async () => {
    const { ctx } = scratchRun();
    const fatal = new PermanentError('blender: the scene contract is invalid');
    const w = world({ backends: () => ({ S01: CYCLES, S02: CYCLES, S03: CYCLES }), fail: (shot) => (shot === 'S03' ? fatal : undefined) });
    expect(await failureOf(renderStage(ctx, w.deps))).toBe(fatal);
    expect(ctx.renderStats.workers).toBe(3);
    expect(w.started).toEqual(['S03#1']);
    const j = journalOf(ctx).jobs;
    for (const shot of ['S02', 'S01']) expect(j.jobs[`render-frames:${shot}`]).toMatchObject({ state: 'cancelled', attempts: 0, reason: 'not started: the run stops after render-frames:S03 failed' });
  });

  it('fails the stage with an AggregateError naming every shot that failed for good', async () => {
    const { ctx } = scratchRun();
    const w = world({ fail: (shot) => (shot === 'S02' ? undefined : new PermanentError(`${shot} is broken`)) });
    const err = await failureOf(renderStage(ctx, w.deps));
    expect(err).toBeInstanceOf(AggregateError);
    expect((err as AggregateError).errors.map((e: Error) => e.message).sort()).toEqual(['S01 is broken', 'S03 is broken']);
    expect(err?.message).toMatch(/^2 shots failed: S0[13] is broken \| S0[13] is broken$/);
    expect(journalOf(ctx).jobs.jobs['render-frames:S02'].state).toBe('done');
  });

  it('on an abort, ends the jobs interrupted, closes every browser session and fails with the abort reason', async () => {
    const ac = new AbortController();
    const { ctx } = scratchRun({ workers: 2 }, ac.signal);
    const w = world({ hold: () => true });
    const run = renderStage(ctx, w.deps);
    await until(() => w.held.size === 2, 'two shots in flight');
    const reason = new Error('SIGTERM');
    ac.abort(reason);
    expect(await failureOf(run)).toBe(reason);
    expect(w.started).toEqual(['S03#1', 'S02#1']);
    expect(w.sessions).toHaveLength(2);
    expect(w.sessions.every((s) => s.closed)).toBe(true);
    // each render was given its job's signal (not the run's), aborted with the run
    expect(w.signals.every((s) => s !== ac.signal && s.aborted)).toBe(true);
    const j = journalOf(ctx);
    expect(j.jobs.jobs['render-frames:S03']).toMatchObject({ state: 'interrupted', attempts: 1, reason: 'the run was interrupted: SIGTERM' });
    expect(j.jobs.jobs['render-frames:S01']).toMatchObject({ state: 'interrupted', attempts: 0, reason: 'not started: the run was interrupted: SIGTERM' });
    expect(j.progress.jobs).toMatchObject({ interrupted: 3, running: 0 });
  });

  it('on an abort with a cancel request (runs/<runId>/cancel.request), ends the jobs cancelled', async () => {
    const ac = new AbortController();
    const { ctx } = scratchRun({ workers: 1 }, ac.signal);
    const w = world({ hold: () => true });
    const run = renderStage(ctx, w.deps);
    await until(() => w.held.size === 1, 'a shot in flight');
    fs.mkdirSync(ctx.journal.dir, { recursive: true });
    fs.writeFileSync(path.join(ctx.journal.dir, 'cancel.request'), JSON.stringify({ by: 'operator', at: new Date().toISOString() }));
    ac.abort(new Error('cancel requested'));
    expect((await failureOf(run))?.message).toBe('cancel requested');
    const j = journalOf(ctx).jobs;
    expect(j.jobs['render-frames:S03']).toMatchObject({ state: 'cancelled', attempts: 1, reason: 'the run was cancelled: cancel requested' });
    expect(j.jobs['render-frames:S01']).toMatchObject({ state: 'cancelled', attempts: 0, reason: 'not started: the run was cancelled: cancel requested' });
  });

  // Regression (X19 O2, scenario evidence): `fae cancel` writes the cancel request and sends SIGTERM; the run's signal
  // handler records the run cancelled and ends the process before the scheduler sees any abort, so jobs.json kept its
  // job running, events.jsonl ended at `ready → running` and progress.json counted a running job while production.json
  // said cancelled. The handler runs the synchronous exit hooks first (run-signals.ts): the render stage's records how
  // its jobs ended.
  it.each([
    ['cancelled', true],
    ['interrupted', false],
  ] as const)('records its jobs %s in the journal when the process ends while they run (a signal: the exit hooks)', async (state, cancel) => {
    const ac = new AbortController();
    const { ctx } = scratchRun({ workers: 1 }, ac.signal);
    const w = world({ hold: () => true });
    const run = renderStage(ctx, w.deps);
    await until(() => w.held.size === 1 && jobState(ctx, 'S03') === 'running', 'a shot in flight');
    if (cancel) fs.writeFileSync(path.join(ctx.journal.dir, 'cancel.request'), JSON.stringify({ by: 'operator', at: new Date().toISOString() }));
    runSyncExitHooks('interrupted by SIGTERM');
    const j = journalOf(ctx);
    const note = `the run was ${state}: interrupted by SIGTERM`;
    expect(j.jobs.jobs['render-frames:S03']).toMatchObject({ state, attempts: 1, reason: note });
    expect(j.jobs.jobs['render-frames:S03'].finishedAt).toBeDefined();
    expect(j.jobs.jobs['render-frames:S01']).toMatchObject({ state, attempts: 0, reason: `not started: ${note}` });
    expect(j.events.filter((e) => e.type === 'job' && e.event === 'aborted').map((e) => [e.job, e.from, e.to])).toEqual([
      ['render-frames:S03', 'running', state],
      ['render-frames:S02', 'ready', state],
      ['render-frames:S01', 'ready', state],
    ]);
    expect(j.progress.jobs).toMatchObject({ [state]: 3, running: 0 });
    expect(j.progress.shots.S03).toMatchObject({ state });
    // a process that goes on (a stubbed exit) still has its graph: the scheduler settles it as before
    ac.abort(new Error('SIGTERM'));
    await failureOf(run);
    expect(journalOf(ctx).jobs.jobs['render-frames:S03'].state).toBe(state);
  });

  it('starts no render on a browser that finished opening after the abort', async () => {
    const ac = new AbortController();
    const { ctx } = scratchRun({ workers: 1 }, ac.signal);
    const w = world({ slowOpen: true });
    const run = renderStage(ctx, w.deps);
    await until(() => w.opening.length === 1, 'a browser opening');
    const reason = new Error('SIGTERM');
    ac.abort(reason);
    w.opened();
    expect(await failureOf(run)).toBe(reason);
    expect(w.started).toEqual([]);
    expect(w.sessions).toHaveLength(1);
    expect(w.sessions[0].closed).toBe(true);
    expect(journalOf(ctx).jobs.jobs['render-frames:S03']).toMatchObject({ state: 'interrupted', attempts: 1, reason: 'the run was interrupted: SIGTERM' });
  });

  it('starts nothing when the run is already aborted', async () => {
    const ac = new AbortController();
    const reason = new Error('SIGINT');
    ac.abort(reason);
    const { ctx } = scratchRun({}, ac.signal);
    const w = world();
    expect(await failureOf(renderStage(ctx, w.deps))).toBe(reason);
    expect(w.started).toEqual([]);
    expect(w.sessions).toEqual([]);
    expect(Object.values(journalOf(ctx).jobs.jobs).map((j) => j.state)).toEqual(['interrupted', 'interrupted', 'interrupted']);
  });

  it('keeps the fields another writer put in progress.json, and replaces its own', async () => {
    const { ctx } = scratchRun({ workers: 1 });
    fs.mkdirSync(ctx.journal.dir, { recursive: true });
    fs.writeFileSync(path.join(ctx.journal.dir, 'progress.json'), JSON.stringify({ at: '2026-12-17T00:00:00.000Z', heartbeat: { everyMs: 5000 }, stage: 'runtime' }));
    await renderStage(ctx, world().deps);
    const p = journalOf(ctx).progress;
    expect(p.heartbeat).toEqual({ everyMs: 5000 });
    expect(p.stage).toBe('render');
    expect(p.at).not.toBe('2026-12-17T00:00:00.000Z');
  });

  it("writes frame progress while the run's heartbeat writes progress.json every 2 s", async () => {
    // the runner's heartbeat writes progress.json (forced) every 2 s; it must not starve the stage's own writes
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { ctx } = scratchRun({ workers: 1, only: ['S01'] });
      const w = world();
      const renderShot = w.deps.renderShot!;
      const seen: number[] = [];
      const heartbeat = () => {
        const { at: _at, ...current } = journalOf(ctx).progress;
        writeProgress(ctx, { ...current, heartbeatAt: new Date().toISOString() }, { force: true });
      };
      await renderStage(ctx, {
        ...w.deps,
        renderShot: (c, id, session, plan, onFrame, aux) =>
          renderShot(
            c,
            id,
            session,
            plan,
            (f, total) => {
              // a frame every 2.5 s, and a heartbeat in between
              vi.setSystemTime(Date.now() + 2_500);
              heartbeat();
              onFrame(f, total);
              seen.push(journalOf(ctx).progress.shots.S01.done);
            },
            aux,
          ),
      });
      expect(seen).toHaveLength(36);
      expect(seen.slice(0, 3)).toEqual([1, 2, 3]);
      expect(seen.at(-1)).toBe(36);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prepares the characters in one call, with the plan, the shots of the run, the registry and the abort signal; records it in the run', async () => {
    const { ctx } = scratchRun({ workers: 1, only: ['S01', 'S02'] }, new AbortController().signal);
    const calls: CharacterPreparationOptions[] = [];
    const w = world({ backends: (spec) => Object.fromEntries(spec.shots.map((s) => [s.id, s.id === 'S02' ? CYCLES : ({ backend: 'threejs' } as ShotBackend)])) });
    await renderStage(ctx, { ...w.deps, prepareCharacters: (spec, o) => (calls.push(o), prepareCharacters(spec, o)) });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ quality: 'draft', only: ['S01', 'S02'], backends: ctx.backends });
    // with the run's abort signal, so a cancelled run stops the Blender that generates a body or builds a model
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(calls[0].signal).toBe(ctx.signal);
    // the registry decides which backend draws the shared identity models (Three.js does, Cycles builds its own)
    expect([calls[0].drawsModels!('S01'), calls[0].drawsModels!('S02')]).toEqual([true, false]);
    expect(ctx.characters?.record).toMatchObject({ schema: CHARACTER_PREPARATION_SCHEMA, project: ID, quality: 'draft', backends: 'plan', shots: ['S01', 'S02'], refusals: [] });
    const recorded = JSON.parse(fs.readFileSync(path.join(ctx.journal.dir, 'characters.json'), 'utf8'));
    expect(recorded).toEqual(JSON.parse(JSON.stringify(ctx.characters!.record)));
    // one contract per cast member; each names the shots of the run that draw it, and by what
    const usedBy = Object.fromEntries(ctx.characters!.contracts.map((c) => [c.identity.cast, c.usedBy.map((u) => `${u.shot}:${u.backend}:${u.representation}`)]));
    expect(usedBy).toEqual({ researcher: ['S01:threejs:procedural'], operator: [], security: ['S02:cycles:cinematic-build'] });
  });

  it('draws and keys each shot with the models the preparation returned, and only a Three.js shot of their cast', async () => {
    const { ctx } = scratchRun({ workers: 1 });
    const seen: Record<string, { key: string; models?: Record<string, string> }> = {};
    const prepared = { researcher: 'researcher-model-under-test', security: 'security-model-under-test' };
    const w = world({ backends: (spec) => Object.fromEntries(spec.shots.map((s) => [s.id, s.id === 'S02' ? CYCLES : ({ backend: 'threejs' } as ShotBackend)])) });
    await renderStage(ctx, {
      ...w.deps,
      prepareCharacters: async (spec, o) => ({ ...(await prepareCharacters(spec, o)), models: prepared }),
      renderShot: (c, id, s, p, f, aux) => ((seen[id] = { key: aux.key, models: aux.models }), w.deps.renderShot!(c, id, s, p, f, aux)),
    });
    // S01 casts the researcher (Three.js); S02 casts security but Cycles builds its own; S03 casts no one
    expect(seen.S01.models).toEqual({ researcher: prepared.researcher });
    expect(seen.S02.models).toBeUndefined();
    expect(seen.S03.models).toBeUndefined();
    expect(seen.S01.key).toBe(visualShotKey(ctx.spec, 'S01', RUNTIME, 'draft', { models: { researcher: prepared.researcher } }));
    expect(seen.S01.key).not.toBe(visualShotKey(ctx.spec, 'S01', RUNTIME, 'draft'));
    expect(seen.S03.key).toBe(visualShotKey(ctx.spec, 'S03', RUNTIME, 'draft'));
  });

  it("stops with the preparation's error, unchanged, before any browser opens or any shot renders", async () => {
    const { ctx } = scratchRun({ workers: 1 });
    const refusal = new CharacterPreparationError(ID, [{ cast: 'researcher', field: 'cast[].body', reason: 'refused under test', remedy: 'remove it' }]);
    const failure = new Error('no Blender to generate a body with');
    for (const err of [refusal, failure]) {
      const w = world();
      let calls = 0;
      const e = await failureOf(renderStage(ctx, { ...w.deps, prepareCharacters: async () => (calls++, Promise.reject(err)) }));
      expect(e).toBe(err);
      expect(e instanceof PermanentError).toBe(err === refusal);
      expect(calls).toBe(1);
      expect(w.sessions).toEqual([]);
      expect(w.started).toEqual([]);
    }
  });

  it('renders on when the run journal cannot be written, and says so once', async () => {
    const { ctx, log } = scratchRun({ workers: 1 });
    fs.mkdirSync(path.dirname(ctx.journal.dir), { recursive: true });
    fs.writeFileSync(ctx.journal.dir, 'not a directory');
    const w = world();
    expect(await renderStage(ctx, w.deps)).toHaveLength(3);
    expect(w.started).toHaveLength(3);
    expect(log.records.filter((r) => r.msg.startsWith('could not write the run journal'))).toHaveLength(1);
  });
});

describe('renderProgress', () => {
  const job = (id: string, shot: string, j: Partial<Job>): Job => ({
    id,
    kind: 'render-frames',
    shot,
    deps: [],
    slots: { chromium: 1 },
    retry: { attempts: 3, backoffMs: 0 },
    state: 'pending',
    attempts: 0,
    ...j,
  });
  const ctx = { runId: 'r1', entry: { runner: { pid: 1, host: 'host-a', token: 't', since: '' } } as HistoryEntry };

  it('counts jobs and frames and measures the ETA on the frames rendered in this run', () => {
    const graph: JobGraph = {
      runId: 'r1',
      order: ['a', 'b', 'c', 'd'],
      jobs: {
        a: job('a', 'S01', { state: 'done', cached: true }),
        b: job('b', 'S02', { state: 'done', attempts: 1, progress: { done: 36, total: 36, reused: 0, unit: 'frames' } }),
        c: job('c', 'S03', { state: 'running', attempts: 2, progress: { done: 10, total: 72, reused: 12, unit: 'frames' } }),
        d: job('d', 'S04', { state: 'ready', progress: { done: 0, total: 54, reused: 0, unit: 'frames' } }),
      },
    };
    const t0 = 1_000_000;
    const now = t0 + 28_000;
    const p = renderProgress(ctx, graph, t0, new Map([['c', now - 5_000]]), now);
    expect(p).toMatchObject({ runId: 'r1', host: 'host-a', stage: 'render', heartbeatAt: new Date(now).toISOString() });
    expect(p.jobs).toEqual({ total: 4, done: 2, running: 1, failed: 0, cached: 1, waiting: 1, cancelled: 0, interrupted: 0 });
    expect(p.frames).toEqual({ total: 162, reused: 12, rendered: 46, todo: 104 });
    expect(p.etaSec).toBe(Math.round((28 / 46) * 104));
    expect(p.etaBasis).toBe('measured this run (46 frames)');
    expect(p.shots).toEqual({
      S01: { state: 'done', cached: true },
      S02: { state: 'done', done: 36, total: 36, reused: 0, attempts: 1 },
      S03: { state: 'running', done: 10, total: 72, reused: 12, attempts: 2, msPerFrame: 500 },
      S04: { state: 'ready', done: 0, total: 54, reused: 0, attempts: 0 },
    });
  });

  it('gives no ETA before a frame is rendered, and no host for a run without a recorded runner', () => {
    const graph: JobGraph = { runId: 'r1', order: ['a'], jobs: { a: job('a', 'S01', { state: 'running', attempts: 1, progress: { done: 0, total: 36, reused: 0, unit: 'frames' } }) } };
    const p = renderProgress({ runId: 'r1', entry: {} as HistoryEntry }, graph, 0, new Map(), 10_000);
    expect(p.etaSec).toBeNull();
    expect(p.etaBasis).toBe('no frame rendered yet in this run');
    expect(p).not.toHaveProperty('host');
  });
});

describe('render stage: disk admission, kept frames and memory (ADR-043)', () => {
  /** A kept Three.js frame set of `shot` at draft (frames.json and its frames) whose recorded `facts` are given. */
  function keptSet(ctx: RunContext, shot: string, facts: Record<string, string>, frames: number) {
    const dir = path.join(ctx.dirs.frames, 'draft', shot);
    const total = ctx.timeline.shots.find((t) => t.id === shot)!.renderFrames;
    const key = `key-${shot}`;
    prepareFrames(dir, { key, facts, backend: 'threejs', shot, quality: 'draft', width: QUALITY.draft.width, height: QUALITY.draft.height, fps: 30, total, channels: 'rgba', runId: 'run-old' });
    for (let f = 0; f < frames; f++) {
      const png = Buffer.from(`png ${shot} ${f}`);
      fs.writeFileSync(path.join(dir, frameName(f)), png);
      recordFrame(dir, f, key, { sha256: crypto.createHash('sha256').update(png).digest('hex'), bytes: png.length, runId: 'run-old' });
    }
    closeFrames(dir);
    return dir;
  }

  it('admits a job that keeps its frames only when they fit beside the reserve: else the stage fails with the check’s figures, nothing rendered', async () => {
    const { ctx, log } = scratchRun({ workers: 1, frames: 'png' });
    const w = world();
    const seen: string[] = [];
    const e = await failureOf(renderStage(ctx, { ...w.deps, freeBytes: (dir) => (seen.push(dir), 1e6) }));
    expect(e).toBeInstanceOf(DiskAdmissionError);
    expect(e!.message).toMatch(/^disk: need [\d.]+ [MG]B \([\d.]+ MB for this job, [\d.]+ [MG]B reserve\), free 1 MB$/);
    expect(w.started).toEqual([]);
    expect(seen[0]).toBe(ctx.dirs.base);
    expect(log.records.find((r) => r.msg.startsWith('a render job does not fit on the disk'))?.level).toBe('error');
    const j = journalOf(ctx).jobs as unknown as { disk: { reserveMB: number }; jobs: Record<string, Job> };
    expect(j.disk.reserveMB).toBe(loadRenderConfig().frames.reserveMB);
    // the longest shot is considered first; each kept-frame job carries the bytes it will write
    for (const job of Object.values(j.jobs)) expect(job.slots.diskBytes).toBeGreaterThan(0);
  });

  it('a Three.js shot that streams its frames writes nothing kept: no disk check, as before', async () => {
    const { ctx } = scratchRun({ workers: 1, frames: 'none' });
    const w = world();
    let checked = 0;
    await renderStage(ctx, { ...w.deps, freeBytes: () => (checked++, 1) });
    expect(checked).toBe(0);
    expect(w.started).toHaveLength(3);
    const j = journalOf(ctx).jobs;
    for (const job of Object.values(j.jobs)) expect(job.slots.diskBytes).toBeUndefined();
  });

  it('without --frames a Three.js shot keeps its frames (config/render.json frames.persist): every job is admitted against the disk', async () => {
    expect(loadRenderConfig().frames.persist.draft).toBe('png');
    const { ctx } = scratchRun({ workers: 1 });
    const w = world();
    let checked = 0;
    await renderStage(ctx, { ...w.deps, freeBytes: () => (checked++, 1e12) });
    expect(checked).toBeGreaterThanOrEqual(3);
    expect(w.started).toHaveLength(3);
    const j = journalOf(ctx).jobs;
    for (const job of Object.values(j.jobs)) expect(job.slots.diskBytes, job.id).toBe(job.progress!.total * frameBytesBound(QUALITY.draft.width, QUALITY.draft.height));
  });

  it('records what the plan found of the kept frames: a stale set is discarded (with the input that changed), a set this run does not use is left', async () => {
    const { ctx, log } = scratchRun({ workers: 1, frames: 'png' });
    keptSet(ctx, 'S01', { fps: '24' }, 5);
    const w = world();
    await renderStage(ctx, { ...w.deps, freeBytes: () => 1e12 });
    const frames = (journalOf(ctx).jobs as unknown as { frames: Record<string, PlannedFrames> }).frames;
    expect(frames.S01).toEqual({ kept: 5, reusable: 0, discard: 5, reason: 'stale: fps 24 → 30' });
    expect(log.records.find((r) => r.msg === 'kept frames the render discards')?.data).toMatchObject({ shot: 'S01', discard: 5 });

    // a streaming run does not use them (nor discard them)
    const run2 = scratchRun({ workers: 1, frames: 'none' });
    keptSet(run2.ctx, 'S02', { fps: '30' }, 4);
    await renderStage(run2.ctx, { ...world().deps });
    expect((journalOf(run2.ctx).jobs as unknown as { frames: Record<string, PlannedFrames> }).frames).toEqual({ S02: { kept: 4, reusable: 0, discard: 0, reason: 'not used by this run' } });
  });

  it('samples the resident memory of the run while jobs run: each job its peak, the stage its peak, in jobs.json', async () => {
    const { ctx } = scratchRun({ workers: 1 });
    const w = world();
    await renderStage(ctx, { ...w.deps, rss: () => 1234 });
    const j = journalOf(ctx).jobs as unknown as { peakRssMB: number; jobs: Record<string, Job> };
    expect(j.peakRssMB).toBe(1234);
    for (const job of Object.values(j.jobs)) expect(job.peakRssMB).toBe(1234);
  });
});

describe('plannedFrames', () => {
  const set = (o: Partial<KeptFrameSet['inspection']> & { stale?: KeptFrameSet['stale']; unchecked?: string[] } = {}): KeptFrameSet => ({
    shot: 'S01',
    quality: 'preview',
    backend: 'threejs',
    dir: '/d',
    stale: o.stale ?? [],
    unchecked: o.unchecked ?? [],
    inspection: { dir: '/d', manifest: { key: 'k' } as never, stale: false, total: 10, recorded: 6, reusable: 6, missing: [6, 7, 8, 9], failed: [], corrupt: [], unrecorded: [], bytes: 60, ...o },
  });
  it('says what a resume reuses, what it discards and why', () => {
    expect(plannedFrames(null, null)).toBeNull();
    expect(plannedFrames(set({ manifest: null }), null)).toBeNull();
    expect(plannedFrames(set(), { total: 10, reusable: 6, missing: [6, 7, 8, 9], failed: [], stale: false })).toEqual({ kept: 6, reusable: 6, discard: 0 });
    expect(plannedFrames(set({ unchecked: ['chromium'] } as never), { total: 10, reusable: 0, missing: [], failed: [], stale: false })).toEqual({
      kept: 6,
      reusable: 0,
      discard: 6,
      reason: 'preview is not resume-capable for threejs: rendered again from frame 0',
      unchecked: ['chromium'],
    });
    expect(plannedFrames(set({ stale: [{ fact: 'runtimeHash', was: 'a'.repeat(64), now: 'b'.repeat(64) }] } as never), { total: 10, reusable: 0, missing: [], failed: [], stale: true })).toEqual({
      kept: 6,
      reusable: 0,
      discard: 6,
      reason: `stale: runtimeHash ${'a'.repeat(12)} → ${'b'.repeat(12)}`,
    });
  });
});
