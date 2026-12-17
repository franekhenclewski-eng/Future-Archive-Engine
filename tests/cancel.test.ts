// Cancelling and resuming a run (src/pipeline/lifecycle.ts, runner.ts, cli/commands/{cancel,resume,queue}.ts,
// ADR-035): a cancel request stops a run's executor at its next frame (the run polls for the request and aborts its
// signal); `fae cancel` sends SIGTERM to a produce/render process on this host but never to a queue runner, which stops
// the run through the request and goes on; a job cancelled in the queue is never queued again; `fae resume` replays the
// options the run recorded. The project is a copy of a testbed in a scratch projects tree (FAE_PROJECTS_DIR +
// FAE_OUTPUT_DIR); the render stage is a fake executor with a fake session, so no browser is started.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { outDir, projectDir } from '../src/core/paths.js';
import type { ParsedArgs } from '../src/cli/args.js';
import { command as cancelCommand } from '../src/cli/commands/cancel.js';
import { drainQueue } from '../src/cli/commands/queue.js';
import { command as queueCommand } from '../src/cli/commands/queue.js';
import { planResume, resume } from '../src/cli/commands/resume.js';
import { retire } from '../src/cli/commands/retire.js';
import { phaseLines } from '../src/cli/commands/status.js';
import { dirLockHolder } from '../src/pipeline/dir-lock.js';
import { CommandNotAllowedError, FORCE_AFTER_MS, cancelRequestFile, productionPhase, requestCancel } from '../src/pipeline/lifecycle.js';
import { loadRecord, type HistoryEntry } from '../src/pipeline/production.js';
import { enqueue, readQueue } from '../src/pipeline/queue.js';
import { runPipeline, type RunResult } from '../src/pipeline/runner.js';
import type { RunContext } from '../src/pipeline/run-context.js';
import { runShotWorkers } from '../src/pipeline/stages/render.js';

type FakeStage = (ctx: RunContext) => Promise<unknown>;
const { fake, pick } = vi.hoisted(() => {
  const fake = { stages: {} as Record<string, FakeStage | undefined> };
  const pick =
    <F extends (...a: never[]) => unknown>(name: string, real: F) =>
    (...a: Parameters<F>) => {
      const f = fake.stages[name];
      return f ? f(a[0] as unknown as RunContext) : real(...a);
    };
  return { fake, pick };
});
vi.mock('../src/pipeline/stages/prepare.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/prepare.js')>();
  return { ...o, scriptApprovalStage: pick('script-approval', o.scriptApprovalStage), runtimeStage: pick('runtime', o.runtimeStage), framingStage: pick('framing', o.framingStage) };
});
vi.mock('../src/pipeline/stages/preflight.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/preflight.js')>();
  return { ...o, preflightStage: pick('preflight', o.preflightStage), preflightDetail: (r: never) => (fake.stages.preflight ? undefined : o.preflightDetail(r)) };
});
vi.mock('../src/pipeline/stages/render.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/render.js')>();
  return { ...o, renderStage: pick('render', o.renderStage) };
});

const ID = 'testbed-temporal-reference';
const SPEC = path.join(import.meta.dirname, '..', 'testbeds', ID, 'project.json');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cancel-'));
const quiet = () => new Logger('cancel', { quiet: true });
const lastEntry = (): HistoryEntry => loadRecord(ID).history.at(-1)!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 10_000) => {
  for (const t0 = Date.now(); !ok(); ) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await sleep(5);
  }
};
const args = (...positional: string[]): ParsedArgs => ({ cmd: positional[0], positional: positional.slice(1), flags: new Set(), options: new Map() });

/** A fake browser session: renders a frame in FRAME_MS and remembers which frames it rendered, and whether the run was aborted when each began. */
const FRAME_MS = 5;
interface FakeSession {
  frames: Array<{ shot: string; frame: number; abortedBefore: boolean }>;
}
/**
 * The stages up to the render, faked; the render is an executor that checks the run's signal before every frame (as
 * the render executors do), on a fake session. `onFrame` runs after each frame.
 */
const fakeRender = (session: FakeSession, onFrame: (shot: string, frame: number) => void = () => undefined, framesPerShot = 400) => {
  fake.stages = {
    'script-approval': async () => ({ scriptApproved: true }),
    preflight: async () => ({}),
    runtime: async () => 'fake-runtime',
    framing: async () => undefined,
    render: async (ctx) => {
      await runShotWorkers(
        ['S01', 'S02'],
        1,
        async (shot) => {
          for (let frame = 0; frame < framesPerShot; frame++) {
            if (ctx.signal?.aborted) throw ctx.signal.reason;
            session.frames.push({ shot, frame, abortedBefore: ctx.signal?.aborted === true });
            await sleep(FRAME_MS);
            onFrame(shot, frame);
          }
        },
        { signal: ctx.signal },
      );
      return [];
    },
  };
};
const writeRequest = (runId: string, by = 'tester', reason = 'wrong take') => {
  fs.mkdirSync(path.dirname(cancelRequestFile(ID, runId)), { recursive: true });
  fs.writeFileSync(cancelRequestFile(ID, runId), JSON.stringify({ by, at: new Date().toISOString(), reason }));
};

beforeEach(() => {
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
  vi.stubEnv('FAE_OPERATOR', 'tester');
  fs.rmSync(projectDir(ID), { recursive: true, force: true });
  fs.rmSync(path.join(root, 'output'), { recursive: true, force: true });
  fs.mkdirSync(projectDir(ID), { recursive: true });
  fs.copyFileSync(SPEC, path.join(projectDir(ID), 'project.json'));
  fake.stages = {};
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('cancel', () => {
  it('stops the executor at its next frame once the run finds its cancel request, and records the run cancelled', async () => {
    const session: FakeSession = { frames: [] };
    let requestedAfter: number | undefined;
    let runId = '';
    fakeRender(session, (shot, frame) => {
      if (shot === 'S01' && frame === 9) {
        runId = lastEntry().runId;
        writeRequest(runId);
        requestedAfter = session.frames.length;
      }
    });
    const res = await runPipeline(ID, { quality: 'draft', log: quiet(), cancelPollMs: 20 });
    expect(res.status).toBe('cancelled');
    expect(res.runId).toBe(runId);
    // no frame began once the run was aborted; the poll (20 ms) found the request within a few frames; S02 never began
    expect(session.frames.filter((f) => f.abortedBefore)).toEqual([]);
    expect(session.frames.length - requestedAfter!).toBeLessThan(40);
    expect(session.frames.every((f) => f.shot === 'S01')).toBe(true);
    const last = lastEntry();
    expect(last).toMatchObject({ status: 'cancelled', cancel: { by: 'tester', reason: 'wrong take' }, stages: { render: { status: 'failed' } } });
    expect(last.transitions!.at(-1)).toMatchObject({ from: 'running', to: 'cancelled', reason: 'cancelled by tester (wrong take)' });
    expect(fs.existsSync(path.join(outDir(ID).base, '.run.lock'))).toBe(false);
  });

  it('never sends SIGTERM to a queue runner (unless forced after 30 s); a produce process on this host is sent one', async () => {
    for (const role of ['queue', 'cli'] as const) {
      const session: FakeSession = { frames: [] };
      fakeRender(session);
      const run: Promise<RunResult> = runPipeline(ID, { quality: 'draft', log: quiet(), role, cancelPollMs: 20 });
      await until(() => session.frames.length > 2);
      const holder = dirLockHolder(outDir(ID).base)!;
      expect(holder.role).toBe(role);
      expect(productionPhase(loadRecord(ID), undefined, holder, undefined)).toBe('in-production');
      const kill = vi.fn();
      const now = Date.now();
      const out = requestCancel(ID, { by: 'tester', reason: 'stop', now }, { kill });
      expect(out.runId).toBe(lastEntry().runId);
      if (role === 'queue') {
        expect(out.signalled).toBe(false);
        expect(kill).not.toHaveBeenCalled();
        // --force: only once the request has been ignored for 30 s (the request in force keeps its time)
        expect(requestCancel(ID, { by: 'tester', force: true, now: now + FORCE_AFTER_MS - 1 }, { kill }).signalled).toBe(false);
        expect(kill).not.toHaveBeenCalled();
        expect(requestCancel(ID, { by: 'tester', force: true, now: now + FORCE_AFTER_MS }, { kill }).signalled).toBe(true);
      } else expect(out.signalled).toBe(true);
      if (kill.mock.calls.length) expect(kill.mock.calls).toEqual([[process.pid, 'SIGTERM']]);
      expect((await run).status).toBe('cancelled');
      expect(lastEntry()).toMatchObject({ status: 'cancelled', cancel: { by: 'tester', reason: 'stop' } });
    }
    // nothing in progress: nothing to cancel
    expect(() => requestCancel(ID, { by: 'tester' }, { kill: vi.fn() })).toThrow(CommandNotAllowedError);
  });

  it('fae cancel of a queue run asks the run to stop without a signal; the job is cancelled, never queued again', async () => {
    const kill = vi.spyOn(process, 'kill');
    const session: FakeSession = { frames: [] };
    fakeRender(session);
    const job = await enqueue(ID, 'draft');
    const drained = drainQueue(args('queue', 'run'));
    await until(() => session.frames.length > 2);
    expect(readQueue()[0]).toMatchObject({ id: job.id, status: 'running', runId: lastEntry().runId });
    await cancelCommand.run(args('cancel', ID));
    expect(await drained).toEqual([]);
    expect(kill.mock.calls.filter((c) => c[1] === 'SIGTERM')).toEqual([]);
    expect(lastEntry()).toMatchObject({ status: 'cancelled', cancel: { by: 'tester' } });
    const after = readQueue()[0];
    expect(after).toMatchObject({ status: 'cancelled', attempts: 1, cancel: { by: 'tester' } });
    // a later queue run does not take it again
    await queueCommand.run(args('queue', 'run'));
    expect(readQueue()[0]).toMatchObject({ status: 'cancelled', attempts: 1 });
    expect(loadRecord(ID).history).toHaveLength(1);
  });

  it('queue cancel of a running job stops its run through the run’s cancel request', async () => {
    const session: FakeSession = { frames: [] };
    fakeRender(session);
    const job = await enqueue(ID, 'draft');
    const drained = drainQueue(args('queue', 'run'));
    await until(() => session.frames.length > 2);
    await queueCommand.run({ ...args('queue', 'cancel', job.id), options: new Map([['reason', 'replaced']]) });
    await drained;
    expect(lastEntry()).toMatchObject({ status: 'cancelled', cancel: { by: 'tester', reason: 'replaced' } });
    expect(readQueue()[0]).toMatchObject({ status: 'cancelled', cancel: { reason: 'replaced' } });
  });
});

describe('resume', () => {
  const seed = (history: HistoryEntry[]) => fs.writeFileSync(path.join(projectDir(ID), 'production.json'), JSON.stringify({ project: ID, approvals: {}, history }));
  const old = (status: HistoryEntry['status']): HistoryEntry => ({
    runId: '2026-12-01T00-00-00-000Z',
    startedAt: '2026-12-01T00:00:00.000Z',
    status,
    quality: 'draft',
    options: { quality: 'draft', stopAfter: 'validate', narration: 'flite' },
    stages: {},
  });

  it('replays the options the run recorded (never --force), as a new run that names the run it resumes', async () => {
    seed([old('cancelled')]);
    expect(planResume(ID)).toMatchObject({ runId: old('x').runId, recorded: true, options: { quality: 'draft', stopAfter: 'validate', narration: 'flite' } });
    const res = await resume(ID);
    expect(res.status).toBe('stopped');
    const [before, now] = loadRecord(ID).history;
    expect(before).toMatchObject({ status: 'cancelled', resumedBy: res.runId });
    expect(now).toMatchObject({ runId: res.runId, resumeOf: before.runId, options: { quality: 'draft', stopAfter: 'validate', narration: 'flite' } });
    expect(now.options).toEqual(before.options);
  });

  it('refuses a production whose latest run is not interrupted, failed or cancelled, and a retired one', async () => {
    seed([old('stopped')]);
    expect(() => planResume(ID)).toThrow('only an interrupted, failed or cancelled run can be resumed');
    seed([old('interrupted')]);
    expect(retire(ID, { by: 'tester', note: 'replaced by v2' })).toMatchObject({ by: 'tester', note: 'replaced by v2' });
    expect(() => planResume(ID)).toThrow(`${ID} is retired: run "fae retire ${ID} --undo" first`);
    await expect(runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() })).rejects.toThrow('is retired');
    expect(() => retire(ID, { by: 'tester' })).toThrow('already retired');
    retire(ID, { by: 'tester', undo: true });
    expect(loadRecord(ID).retired).toBeUndefined();
    expect(planResume(ID).runId).toBe(old('x').runId);
  });

  it('shows the phase, and the run in progress with its heartbeat (fae status)', () => {
    const rec = { project: ID, approvals: {}, history: [{ ...old('running'), runner: { pid: 7, host: 'h', token: 't', since: 's' } }] };
    const lines = phaseLines('in-production', rec, { pid: 7, host: 'h', token: 't', since: 's' }, { stage: 'render', heartbeatAt: '2026-12-15T10:00:00.000Z' }, Date.parse('2026-12-15T10:00:05.000Z'));
    expect(lines).toEqual([
      'phase:           in-production',
      `  run:           ${rec.history[0].runId} — pid 7, since s`,
      '  stage:         render',
      '  heartbeat:     5 s ago',
    ]);
    expect(phaseLines('interrupted', rec, undefined, undefined)).toEqual(['phase:           interrupted', `  next:          npm run fae -- resume ${ID} (a new run with the options of the last one)`]);
  });
});
