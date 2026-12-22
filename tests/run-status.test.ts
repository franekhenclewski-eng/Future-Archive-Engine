// How runPipeline records a run's status through the lifecycle (src/pipeline/runner.ts, lifecycle.ts, ADR-035): an early
// stop is a transition running → stopped with the options the run was started with; a run that reaches its end without
// its completion evidence (the QC verdict) ends failed; an aborted stage is never retried; the signal handler records
// a run with a cancel request as cancelled (else interrupted) and runs the synchronous exit hooks before process.exit.
// The project is a copy of a testbed in a scratch projects tree (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR), never projects/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerSyncExitHook, runSyncExitHooks } from '../src/core/exit-hooks.js';
import { Logger } from '../src/core/logger.js';
import { outDir, projectDir } from '../src/core/paths.js';
import { assertCommandAllowed, cancelRequestFile, CommandNotAllowedError } from '../src/pipeline/lifecycle.js';
import { loadRecord, type HistoryEntry, type ProductionRecord } from '../src/pipeline/production.js';
import { onInterruption } from '../src/pipeline/run-signals.js';
import { diskFull, runPipeline } from '../src/pipeline/runner.js';
import type { RunContext } from '../src/pipeline/run-context.js';

/** a stage replaced by the test (undefined: the real stage) */
type FakeStage = (ctx: RunContext) => Promise<unknown>;
const { fake, pick } = vi.hoisted(() => {
  const fake = { stages: {} as Record<string, FakeStage | undefined>, calls: [] as string[] };
  const pick =
    <F extends (...a: never[]) => unknown>(name: string, real: F) =>
    (...a: Parameters<F>) => {
      fake.calls.push(name);
      const f = fake.stages[name];
      return f ? f(a[0] as unknown as RunContext) : real(...a);
    };
  return { fake, pick };
});
vi.mock('../src/pipeline/stages/prepare.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/prepare.js')>();
  return {
    ...o,
    validateStage: pick('validate', o.validateStage),
    scriptApprovalStage: pick('script-approval', o.scriptApprovalStage),
    runtimeStage: pick('runtime', o.runtimeStage),
    framingStage: pick('framing', o.framingStage),
  };
});
vi.mock('../src/pipeline/stages/preflight.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/preflight.js')>();
  return { ...o, preflightStage: pick('preflight', o.preflightStage), preflightDetail: (r: never) => (fake.stages.preflight ? undefined : o.preflightDetail(r)) };
});
vi.mock('../src/pipeline/stages/render.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/render.js')>();
  return { ...o, renderStage: pick('render', o.renderStage), writeTiming: (...a: Parameters<typeof o.writeTiming>) => (fake.stages.render ? undefined : o.writeTiming(...a)) };
});
vi.mock('../src/pipeline/stages/audio.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/audio.js')>();
  return {
    ...o,
    audioStage: pick('audio', o.audioStage),
    captionsStage: pick('captions', o.captionsStage),
    noteNarration: (ctx: RunContext) => (fake.stages.audio ? undefined : o.noteNarration(ctx)),
  };
});
vi.mock('../src/pipeline/stages/compose.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/compose.js')>();
  return { ...o, composeStage: pick('compose', o.composeStage) };
});
vi.mock('../src/pipeline/stages/qc.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/qc.js')>();
  return { ...o, qcStage: pick('qc', o.qcStage) };
});
vi.mock('../src/pipeline/stages/register.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/register.js')>();
  return { ...o, registerStage: pick('register', o.registerStage) };
});

const ID = 'testbed-temporal-reference';
const SPEC = path.join(import.meta.dirname, '..', 'testbeds', ID, 'project.json');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-run-status-'));
const quiet = () => new Logger('run-status', { quiet: true });
const lastEntry = (): HistoryEntry => loadRecord(ID).history.at(-1)!;
const until = async (ok: () => boolean, ms = 10_000) => {
  for (const t0 = Date.now(); !ok();) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

/**
 * Every stage faked: the run reaches its end in milliseconds. The compose fake records the validation of the encoded
 * film and the register fake the catalogue version, as the real stages do; `evidence` decides whether QC records its
 * verdict.
 */
const fakePipeline = (o: { evidence?: boolean; audio?: FakeStage } = {}) => {
  const report = { status: 'pass', production: { state: 'ready', blockers: [] } };
  fake.stages = {
    validate: async () => undefined,
    'script-approval': async () => ({ scriptApproved: true }),
    preflight: async () => ({}),
    runtime: async () => 'fake-runtime',
    framing: async () => undefined,
    render: async () => [],
    audio: o.audio ?? (async () => ({})),
    captions: async () => ({ assFile: 'x.ass', boxes: [] }),
    compose: async (ctx) => {
      ctx.entry.evidence = { ...ctx.entry.evidence, video: { ok: true, at: new Date().toISOString() } };
      return 'film.mp4';
    },
    qc: async (ctx) => {
      if (o.evidence) ctx.entry.evidence = { ...ctx.entry.evidence, qc: 'pass' };
      return report;
    },
    register: async (ctx) => {
      ctx.entry.evidence = { ...ctx.entry.evidence, registered: 1 };
      return { file: 'film.mp4', sha256: 'f'.repeat(64), bytes: 1, duration: 1, version: 1 };
    },
  };
};

/** production.json of the scratch copy, as given */
const seed = (rec: Partial<ProductionRecord>) => fs.writeFileSync(path.join(projectDir(ID), 'production.json'), JSON.stringify({ project: ID, approvals: {}, history: [], ...rec }));
/** `fae cancel`'s request for run `runId` */
const writeRequest = (runId: string, req: { by: string; at: string; reason?: string } = { by: 'tester', at: new Date().toISOString(), reason: 'wrong take' }) => {
  fs.mkdirSync(path.dirname(cancelRequestFile(ID, runId)), { recursive: true });
  fs.writeFileSync(cancelRequestFile(ID, runId), JSON.stringify(req));
};

beforeEach(() => {
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
  fs.rmSync(projectDir(ID), { recursive: true, force: true });
  fs.rmSync(outDir(ID).base, { recursive: true, force: true });
  fs.mkdirSync(projectDir(ID), { recursive: true });
  fs.copyFileSync(SPEC, path.join(projectDir(ID), 'project.json'));
  fake.stages = {};
  fake.calls = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  runSyncExitHooks();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('run status', () => {
  it('records a stop after validate on a scratch copy: running → stopped, with its options and heartbeat', async () => {
    const res = await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', narration: 'flite', force: true, log: quiet() });
    expect(res.status).toBe('stopped');
    expect(projectDir(ID).startsWith(root)).toBe(true);
    const last = lastEntry();
    expect(last).toMatchObject({ runId: res.runId, status: 'stopped', options: { quality: 'draft', stopAfter: 'validate', narration: 'flite' } });
    expect(last.options).not.toHaveProperty('force'); // a resume never replays --force
    expect(last.transitions!.map((t) => [t.from, t.to, t.reason])).toEqual([
      [null, 'running', 'run started'],
      ['running', 'stopped', '--stop-after validate'],
    ]);
    expect(last.transitions![1].at).toBe(last.finishedAt);
    // the heartbeat (display only): the run's last state, and who ran it
    const progress = JSON.parse(fs.readFileSync(path.join(outDir(ID).runs, res.runId, 'progress.json'), 'utf8'));
    expect(progress).toMatchObject({ runId: res.runId, pid: process.pid, host: os.hostname(), status: 'stopped', stage: null, stages: { validate: 'done' } });
  });

  it('ends a run that reaches its end without its QC verdict failed (evidence missing), and with it succeeded', async () => {
    fakePipeline({ evidence: false });
    const res = await runPipeline(ID, { quality: 'draft', log: quiet() });
    expect(res.status).toBe('failed');
    expect(lastEntry()).toMatchObject({ status: 'failed', error: 'evidence missing: qc' });
    expect(lastEntry().transitions!.at(-1)).toMatchObject({ from: 'running', to: 'failed', reason: 'evidence missing: qc' });

    fakePipeline({ evidence: true });
    const ok = await runPipeline(ID, { quality: 'draft', log: quiet() });
    expect(ok.status).toBe('succeeded');
    expect(lastEntry()).toMatchObject({ status: 'succeeded', evidence: { qc: 'pass' } });
    expect(lastEntry().error).toBeUndefined();
    expect(fake.calls.filter((c) => c === 'qc')).toHaveLength(2);
  });

  it('never retries a stage once the run is aborted: the run ends interrupted after one attempt', async () => {
    const controller = new AbortController();
    let attempts = 0;
    fakePipeline({
      evidence: true,
      audio: async () => {
        attempts++;
        controller.abort(new Error('the session is closing'));
        throw new Error('ffmpeg was killed');
      },
    });
    const res = await runPipeline(ID, { quality: 'draft', signal: controller.signal, log: quiet() });
    expect(attempts).toBe(1); // the audio stage has two attempts: the second never starts
    expect(res.status).toBe('interrupted');
    expect(lastEntry()).toMatchObject({ status: 'interrupted', stages: { audio: { status: 'failed' } } });
    expect(lastEntry().transitions!.at(-1)!.reason).toMatch(/^aborted: /);
    expect(fake.calls).not.toContain('captions');
  });

  // Regression (review of X19 O6): the failed stage's detail and the run's transition reason in production.json kept the
  // first 500 characters of the error, so a Blender failure lost its exception there (the run's error keeps 1000).
  it("keeps the start and the end of a long stage error in the stage's detail and the run's reason", async () => {
    fakePipeline({ evidence: true });
    const script = '/srv/build/future-archive-engine/.claude/worktrees/part6-x19/src/engines/cycles/blender/render_contract.py';
    const message = [
      'blender failed for S01 (exit 1): Blender 5.0.1 (hash a3db93c5b259 built 2025-12-16 01:30:59)',
      'Traceback (most recent call last):',
      `  File "${script}", line 702, in <module>`,
      '    main()',
      `  File "${script}", line 669, in main`,
      '    for f in (only if only is not None else range(n)):',
      '                                            ^^^^^^^^',
      "TypeError: 'str' object cannot be interpreted as an integer",
      `Error: script failed, file: '${script}', exiting.`,
      'Blender quit',
    ].join(' | ');
    expect(message.length).toBeGreaterThan(600);
    expect(message.slice(0, 500)).not.toContain('TypeError');
    fake.stages.render = async () => {
      throw new Error(message);
    };
    expect((await runPipeline(ID, { quality: 'draft', log: quiet() })).status).toBe('failed');
    const e = lastEntry();
    expect(e.error).toBe(message);
    const kept = { detail: e.stages.render!.detail!, reason: e.transitions!.at(-1)!.reason };
    expect(e.transitions!.at(-1)).toMatchObject({ from: 'running', to: 'failed' });
    for (const [k, text] of Object.entries(kept)) {
      expect(text.length, k).toBeLessThanOrEqual(500);
      expect(text.startsWith('blender failed for S01 (exit 1)'), k).toBe(true);
      expect(text, k).toContain("TypeError: 'str' object cannot be interpreted as an integer");
      expect(text.endsWith('Blender quit'), k).toBe(true);
    }
  });

  it('records a run ended by a full disk as interrupted (resumable), any other error as failed', async () => {
    fakePipeline({
      evidence: true,
      audio: async () => {
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      },
    });
    expect((await runPipeline(ID, { quality: 'draft', log: quiet() })).status).toBe('interrupted');
    expect(lastEntry().transitions!.at(-1)).toMatchObject({ from: 'running', to: 'interrupted', reason: 'disk full: ENOSPC: no space left on device, write' });
    expect(diskFull(new AggregateError([new Error('x'), new Error('ffmpeg: No space left on device')]))).toBe(true);
    expect(diskFull(new Error('render failed', { cause: Object.assign(new Error('write'), { code: 'ENOSPC' }) }))).toBe(true);
    fakePipeline({
      evidence: true,
      audio: async () => {
        throw new Error('ffmpeg exited 1');
      },
    });
    expect((await runPipeline(ID, { quality: 'draft', log: quiet() })).status).toBe('failed');
    expect(lastEntry()).toMatchObject({ status: 'failed', error: 'ffmpeg exited 1' });
  });

  it.each([
    ['without a cancel request: interrupted', false],
    ['with a cancel request: cancelled', true],
  ])('records a run ended by SIGTERM %s', async (_, request) => {
    const order: string[] = [];
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code: number) => void order.push(`exit ${code}`)) as never);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let reached = false;
    fake.stages.validate = async () => {
      reached = true;
      await held;
    };
    const run = runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet(), cancelPollMs: 60_000 });
    await until(() => reached);
    const runId = lastEntry().runId;
    if (request) {
      fs.mkdirSync(path.dirname(cancelRequestFile(ID, runId)), { recursive: true });
      fs.writeFileSync(cancelRequestFile(ID, runId), JSON.stringify({ by: 'tester', at: '2026-12-15T10:00:00.000Z', reason: 'wrong take' }));
    }
    // a frame writer's manifest flush: it must reach the disk before the process ends
    registerSyncExitHook(() => order.push('exit hook'));
    (process.listeners('SIGTERM')[0] as (s: NodeJS.Signals) => void)('SIGTERM');
    expect(exit).toHaveBeenCalledWith(143);
    expect(order).toEqual(['exit hook', 'exit 143']);
    const last = lastEntry();
    if (request) {
      expect(last).toMatchObject({ status: 'cancelled', error: 'cancelled by tester (wrong take): interrupted by SIGTERM', cancel: { by: 'tester', reason: 'wrong take' } });
      expect(last.transitions!.at(-1)).toMatchObject({ from: 'running', to: 'cancelled' });
    } else {
      expect(last).toMatchObject({ status: 'interrupted', error: 'interrupted by SIGTERM' });
      expect(last.cancel).toBeUndefined();
      expect(last.transitions!.at(-1)).toMatchObject({ from: 'running', to: 'interrupted' });
    }
    // a real process has ended here; this one lets the run go on, and its end changes nothing recorded
    release();
    expect((await run).status).toBe(request ? 'cancelled' : 'interrupted');
    expect(lastEntry().status).toBe(request ? 'cancelled' : 'interrupted');
  });

  // Regression (review of the X19 follow-up repair): the signal handler kept the first 500 characters of the reason in
  // the stage's detail, so a cancel with a long --reason (not capped) lost why the run ended (': interrupted by SIGTERM')
  it("keeps the start and the end of a long cancel reason in the stage's detail (signal handler)", async () => {
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let reached = false;
    fake.stages.validate = async () => {
      reached = true;
      await held;
    };
    const run = runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet(), cancelPollMs: 60_000 });
    await until(() => reached);
    const long = `wrong take: ${'the light in shot four is wrong '.repeat(30)}`.trim();
    expect(long.length).toBeGreaterThan(600);
    writeRequest(lastEntry().runId, { by: 'tester', at: '2026-12-15T10:00:00.000Z', reason: long });
    (process.listeners('SIGTERM')[0] as (s: NodeJS.Signals) => void)('SIGTERM');
    const last = lastEntry();
    expect(last.error).toBe(`cancelled by tester (${long}): interrupted by SIGTERM`);
    const detail = last.stages.validate!.detail!;
    expect(last.stages.validate!.status).toBe('failed');
    expect(detail.length).toBeLessThanOrEqual(500);
    expect(detail.startsWith('cancelled by tester (wrong take:')).toBe(true);
    expect(detail.endsWith('): interrupted by SIGTERM')).toBe(true);
    release();
    expect((await run).status).toBe('cancelled');
  });

  it('runs the synchronous exit hooks before recording the run and ending the process (signal handler)', () => {
    const order: string[] = [];
    vi.spyOn(process, 'exit').mockImplementation(((code: number) => void order.push(`exit ${code}`)) as never);
    registerSyncExitHook(() => order.push('frames flushed'));
    // the render stage's hook records its jobs' end with the reason the run ends (X19 O2)
    registerSyncExitHook((why) => order.push(`jobs ended: ${why}`));
    const off = onInterruption((reason) => order.push(`recorded: ${reason}`));
    try {
      (process.listeners('SIGINT')[0] as (s: NodeJS.Signals) => void)('SIGINT');
    } finally {
      off();
    }
    expect(order).toEqual(['frames flushed', 'jobs ended: interrupted by SIGINT', 'recorded: interrupted by SIGINT', 'exit 130']);
  });

  it('refuses to run a retired production, and records the resume link on the run it resumes', async () => {
    seed({ retired: { at: 't', by: 'tester' } });
    await expect(runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() })).rejects.toThrow(CommandNotAllowedError);
    expect(() => assertCommandAllowed('retired', 'produce', ID)).toThrow(`${ID} is retired`);
    expect(loadRecord(ID).history).toEqual([]);

    const old: HistoryEntry = { runId: '2026-12-01T00-00-00-000Z', startedAt: 't', status: 'interrupted', quality: 'draft', stages: {} };
    seed({ history: [old] });
    const res = await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', resumeOf: old.runId, log: quiet() });
    const h = loadRecord(ID).history;
    expect(h[0]).toMatchObject({ runId: old.runId, status: 'interrupted', resumedBy: res.runId }); // its status stays
    expect(h[1]).toMatchObject({ runId: res.runId, status: 'stopped', resumeOf: old.runId });
    expect(h[1].transitions![0].reason).toBe(`run started (resumes ${old.runId})`);
    // only an ended, unfinished run can be resumed
    await expect(runPipeline(ID, { quality: 'draft', stopAfter: 'validate', resumeOf: res.runId, log: quiet() })).rejects.toThrow('only an interrupted, failed or cancelled run can be resumed');
  });
  // Review fix: the run reported its start (onStart: the queue links its job to the run) before its signal handler was
  // installed, so a SIGTERM in between ended the process with the run still recorded running.
  it('records a run ended by SIGTERM while it reports its start', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const before = process.listenerCount('SIGTERM');
    let handled = false;
    const res = await runPipeline(ID, {
      quality: 'draft',
      stopAfter: 'validate',
      log: quiet(),
      onStart: () => {
        // only the run's own handler is called (it comes first once installed), never one of the test runner's
        if (process.listenerCount('SIGTERM') === before) return;
        handled = true;
        (process.listeners('SIGTERM')[0] as (s: NodeJS.Signals) => void)('SIGTERM');
      },
    });
    expect(handled).toBe(true);
    expect(exit).toHaveBeenCalledWith(143);
    expect(lastEntry()).toMatchObject({ status: 'interrupted', error: 'interrupted by SIGTERM' });
    // a real process has ended here; this one went on, and its end changed nothing recorded
    expect(res.status).toBe('interrupted');
  });

  // Review fix: a cancel request found after the last stage turned a run whose film was registered into a cancelled
  // run (which `fae resume` would then run again, registering the same film a second time), and a run stopped as asked
  // into a cancelled one.
  it('ends a run whose last stage has finished as it finished, even when a cancel request arrives meanwhile', async () => {
    fakePipeline({ evidence: true });
    const register = fake.stages.register!;
    fake.stages.register = async (ctx) => {
      writeRequest(ctx.runId);
      return register(ctx);
    };
    const res = await runPipeline(ID, { quality: 'draft', log: quiet(), cancelPollMs: 60_000 });
    expect(res.status).toBe('succeeded');
    expect(lastEntry()).toMatchObject({ status: 'succeeded', evidence: { qc: 'pass' } });
    expect(lastEntry().cancel).toBeUndefined();

    fake.stages = { validate: async (ctx) => writeRequest(ctx.runId) };
    expect((await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet(), cancelPollMs: 60_000 })).status).toBe('stopped');
    // a request in place before a stage starts stops the run there, recorded cancelled
    fake.stages = { validate: async (ctx) => writeRequest(ctx.runId) };
    const cancelled = await runPipeline(ID, { quality: 'draft', log: quiet(), cancelPollMs: 60_000 });
    expect(cancelled.status).toBe('cancelled');
    expect(lastEntry()).toMatchObject({ status: 'cancelled', cancel: { by: 'tester', reason: 'wrong take' } });
    expect(Object.keys(lastEntry().stages)).toEqual(['validate']);
  });

  // Review fix: the runner stops after validate, preflight and render only, and ignored any other stop stage: a run asked
  // to stop after audio (or after qc) went on to compose and register the film and, at final quality, ended awaiting the
  // film approval; `fae resume` replayed such a stop as it was.
  it('refuses a stop stage it cannot stop after, before it records anything', async () => {
    fakePipeline({ evidence: true });
    for (const stopAfter of ['script-approval', 'bodies', 'runtime', 'framing', 'audio', 'captions', 'compose', 'qc', 'register', 'film-approval'] as const)
      await expect(runPipeline(ID, { quality: 'draft', stopAfter, log: quiet() }), stopAfter).rejects.toThrow(`--stop-after ${stopAfter}: a run can stop only after validate, preflight, render`);
    expect(fake.calls).toEqual([]);
    expect(loadRecord(ID).history).toEqual([]);
    expect(fs.existsSync(path.join(outDir(ID).base, '.run.lock'))).toBe(false);
    expect((await runPipeline(ID, { quality: 'draft', stopAfter: 'preflight', log: quiet() })).status).toBe('stopped');
  });

  // Review fix: `render --shot` with a shot the spec does not have (a typo, or `fae resume` of a run whose shot has been
  // removed from the spec since) rendered nothing and still ended stopped, as if the shot had been rendered.
  it('refuses shots the spec does not have, before it records anything', async () => {
    fakePipeline({ evidence: true });
    await expect(runPipeline(ID, { quality: 'draft', only: ['S01', 's02', 'S99'], stopAfter: 'render', log: quiet() })).rejects.toThrow(
      `--shot s02,S99: no such shot in ${ID} (its shots: S01, S02, S03)`,
    );
    await expect(runPipeline(ID, { quality: 'draft', only: [], stopAfter: 'render', log: quiet() })).rejects.toThrow('--shot: no shot given');
    // `render --shot S01,` (a stray comma): the empty id would be recorded, and its resume refused
    await expect(runPipeline(ID, { quality: 'draft', only: ['S01', ''], stopAfter: 'render', log: quiet() })).rejects.toThrow('--shot S01,: an empty shot id (a stray comma?)');
    expect(fake.calls).toEqual([]);
    expect(loadRecord(ID).history).toEqual([]);
    const res = await runPipeline(ID, { quality: 'draft', only: ['S02'], stopAfter: 'render', log: quiet() });
    expect(res.status).toBe('stopped');
    expect(lastEntry()).toMatchObject({ status: 'stopped', options: { only: ['S02'], stopAfter: 'render' } });
  });

  // Regression (found next to SC-3 and SC-6 of the deep review of pull request 7): `render X --force=s05` forced
  // nothing, as no shot has that id, and the run still ended stopped, as if the shot had been rendered again.
  it('refuses forced shots the spec does not have, before it records anything', async () => {
    fakePipeline({ evidence: true });
    await expect(runPipeline(ID, { quality: 'draft', force: ['S01', 's02'], stopAfter: 'render', log: quiet() })).rejects.toThrow(`--force=s02: no such shot in ${ID} (its shots: S01, S02, S03)`);
    await expect(runPipeline(ID, { quality: 'draft', force: ['S01', ''], stopAfter: 'render', log: quiet() })).rejects.toThrow('--force=S01,: an empty shot id (a stray comma?)');
    expect(fake.calls).toEqual([]);
    expect(loadRecord(ID).history).toEqual([]);
    for (const force of [['S02'], true] as const) {
      const res = await runPipeline(ID, { quality: 'draft', force: force as true | string[], stopAfter: 'render', log: quiet() });
      expect(res.status).toBe('stopped');
    }
  });

  // LC-11 of the deep review of pull request 7: a project id that is a path made its run directory outside output/
  it('refuses a project id that is a path, and creates nothing for it', async () => {
    const outside = path.join(path.dirname(outDir(ID).base), '..', 'fae-outside-x');
    const id = path.relative(path.dirname(outDir(ID).base), outside);
    for (const opts of [{}, { only: ['S01'] }, { force: ['S01'] }]) await expect(runPipeline(id, { quality: 'draft', log: quiet(), ...opts })).rejects.toThrow(/project id|not a valid/i);
    expect(fs.existsSync(outside)).toBe(false);
  });

  // Review fix: when the signal handler could record a cancelled run only in its journal (the record lock stayed held),
  // the next run applied the journal but lost who cancelled the run and why.
  it('records an earlier run its journal says was cancelled, with who cancelled it, when the next run starts', async () => {
    const old: HistoryEntry = {
      runId: '2026-12-01T00-00-00-000Z',
      startedAt: '2026-12-01T00:00:00.000Z',
      status: 'running',
      transitions: [{ from: null, to: 'running', at: '2026-12-01T00:00:00.000Z', reason: 'run started' }],
      quality: 'draft',
      stages: {},
    };
    seed({ history: [old] });
    const at = '2026-12-01T00:05:00.000Z';
    writeRequest(old.runId, { by: 'tester', at: '2026-12-01T00:04:59.000Z', reason: 'wrong take' });
    fs.writeFileSync(path.join(outDir(ID).runs, old.runId, 'interrupted.json'), JSON.stringify({ status: 'cancelled', reason: 'cancelled by tester (wrong take): interrupted by SIGTERM', at }));
    await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() });
    const h = loadRecord(ID).history[0];
    expect(h).toMatchObject({ status: 'cancelled', finishedAt: at, cancel: { by: 'tester', at: '2026-12-01T00:04:59.000Z', reason: 'wrong take' } });
    expect(h.transitions!.at(-1)).toEqual({ from: 'running', to: 'cancelled', at, reason: 'cancelled by tester (wrong take): interrupted by SIGTERM' });
  });
});
