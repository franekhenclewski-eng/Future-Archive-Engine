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
import { command as statusCommand, phaseLines } from '../src/cli/commands/status.js';
import { DIR_LOCK_FILE, dirLockHolder } from '../src/pipeline/dir-lock.js';
import { CommandNotAllowedError, FORCE_AFTER_MS, cancelRequestFile, productionPhase, requestCancel, runInProgress, writeCancelRequest } from '../src/pipeline/lifecycle.js';
import { loadRecord, type HistoryEntry, type ProductionRecord } from '../src/pipeline/production.js';
import { cancelJob, enqueue, readQueue } from '../src/pipeline/queue.js';
import { runPipeline, type RunResult } from '../src/pipeline/runner.js';
import type { RunContext } from '../src/pipeline/run-context.js';
import { runShotWorkers } from '../src/pipeline/stages/render.js';

type FakeStage = (ctx: RunContext) => Promise<unknown>;
const { fake, pick } = vi.hoisted(() => {
  const fake = { stages: {} as Record<string, FakeStage | undefined>, beforeAttach: undefined as ((jobId: string) => Promise<void>) | undefined };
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
// the queue links a job to its run as the run starts (attachRun): `beforeAttach` runs just before, to cancel the job there
vi.mock('../src/pipeline/queue.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/queue.js')>();
  return {
    ...o,
    attachRun: async (id: string, runId: string) => {
      await fake.beforeAttach?.(id);
      return o.attachRun(id, runId);
    },
  };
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
  for (const t0 = Date.now(); !ok();) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await sleep(5);
  }
};
const args = (...positional: string[]): ParsedArgs => ({ cmd: positional[0], positional: positional.slice(1), flags: new Set(), options: new Map() });

/**
 * A fake browser session: renders a frame in FRAME_MS and remembers which frames it rendered, and how many it had begun
 * when the signal the render stage was given aborted.
 */
const FRAME_MS = 5;
interface FakeSession {
  frames: Array<{ shot: string; frame: number }>;
  abortedAt?: number;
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
      ctx.signal?.addEventListener('abort', () => (session.abortedAt = session.frames.length), { once: true });
      await runShotWorkers(
        ['S01', 'S02'],
        1,
        async (shot) => {
          for (let frame = 0; frame < framesPerShot; frame++) {
            if (ctx.signal?.aborted) throw ctx.signal.reason;
            session.frames.push({ shot, frame });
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
  fake.beforeAttach = undefined;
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
    // the run's poll (20 ms) found the request and aborted the very signal the render stage was given, within a few
    // frames (not the check before the next stage, which comes only after all 800 frames); S02 never began
    expect(session.abortedAt).toBeDefined();
    expect(session.abortedAt! - requestedAfter!).toBeLessThan(40);
    expect(session.frames.length).toBe(session.abortedAt);
    expect(session.frames.every((f) => f.shot === 'S01')).toBe(true);
    const last = lastEntry();
    expect(last).toMatchObject({ status: 'cancelled', cancel: { by: 'tester', reason: 'wrong take' }, stages: { render: { status: 'failed' } } });
    expect(last.transitions!.at(-1)).toMatchObject({ from: 'running', to: 'cancelled', reason: 'cancelled by tester (wrong take)' });
    expect(fs.existsSync(path.join(outDir(ID).base, '.run.lock'))).toBe(false);
  });

  // Review fix: two `fae cancel` at the same moment both found no request and both wrote one (temporary file + rename),
  // so the later replaced the earlier: who asked, why, and the time from which --force may signal a queue runner
  it('keeps the request another fae cancel wrote first, also when it appears just after this one looked', () => {
    const RUN = '2026-12-01T00-00-00-000Z';
    const f = cancelRequestFile(ID, RUN);
    const first = { by: 'first', at: '2026-12-15T10:00:00.000Z', reason: 'one' };
    const read = fs.readFileSync;
    let raced = false;
    // the other `fae cancel` writes its request just after this one found none
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
      if (p === f && !raced) {
        raced = true;
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, JSON.stringify(first));
        throw Object.assign(new Error(`ENOENT: no such file or directory, open '${f}'`), { code: 'ENOENT' });
      }
      return read(p, o as never);
    }) as typeof fs.readFileSync);
    expect(writeCancelRequest(ID, RUN, { by: 'second', at: '2026-12-15T10:00:05.000Z' })).toEqual({ request: first, written: false });
    expect(raced).toBe(true);
    expect(JSON.parse(read(f, 'utf8'))).toEqual(first);
    // no file of this writer is left beside it
    expect(fs.readdirSync(path.dirname(f))).toEqual(['cancel.request']);
    // a request where there is none is written whole
    vi.restoreAllMocks();
    fs.rmSync(f);
    expect(writeCancelRequest(ID, RUN, { by: 'second', at: '2026-12-15T10:00:05.000Z' })).toMatchObject({ written: true });
    expect(JSON.parse(read(f, 'utf8'))).toEqual({ by: 'second', at: '2026-12-15T10:00:05.000Z' });
    expect(fs.readdirSync(path.dirname(f))).toEqual(['cancel.request']);
  });

  it('leaves neither a request nor a temporary file when the write of a request fails (a full disk)', () => {
    const RUN = '2026-12-01T00-00-00-000Z';
    const f = cancelRequestFile(ID, RUN);
    const write = fs.writeFileSync;
    // the file is created and half written, then the disk is full
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, data: string) => {
      write(p, data.slice(0, 5));
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }) as typeof fs.writeFileSync);
    expect(() => writeCancelRequest(ID, RUN, { by: 'tester', at: '2026-12-15T10:00:06.000Z' })).toThrow('ENOSPC');
    vi.restoreAllMocks();
    expect(fs.readdirSync(path.dirname(f))).toEqual([]);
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

  // Review fix: a job claimed again keeps the run id of its previous attempt until its new run starts; `queue cancel` in
  // between wrote the cancel request into that ended run's journal (and said that run would stop). Only the new run must
  // be asked, as it starts.
  it('queue cancel of a job claimed again asks its new run to stop as it starts, never the ended run of its last attempt', async () => {
    const OLD_RUN = '2026-12-01T00-00-00-000Z';
    const history = [{ runId: OLD_RUN, startedAt: '2026-12-01T00:00:00.000Z', status: 'failed', quality: 'draft', stages: {}, error: 'boom' }];
    fs.writeFileSync(path.join(projectDir(ID), 'production.json'), JSON.stringify({ project: ID, approvals: {}, history }));
    const job = await enqueue(ID, 'draft');
    // as completeJob leaves a job whose first attempt failed: queued again, with the run of that attempt
    const jobs = readQueue().map((j) => ({ ...j, attempts: 1, runId: OLD_RUN }));
    fs.writeFileSync(path.join(root, 'output', 'queue.json'), JSON.stringify(jobs));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // the job is cancelled after its claim, while its new run starts (recorded, not linked to the job yet)
    fake.beforeAttach = async (id) => {
      expect(readQueue()[0]).toMatchObject({ id, status: 'running', attempts: 2, runId: OLD_RUN });
      await queueCommand.run({ ...args('queue', 'cancel', id), options: new Map([['reason', 'replaced']]) });
    };
    expect(await drainQueue(args('queue', 'run'))).toEqual([]);
    expect(fs.existsSync(cancelRequestFile(ID, OLD_RUN))).toBe(false);
    expect(log.mock.calls.flat().join('\n')).toContain('no run of it is in progress');
    const [before, now] = loadRecord(ID).history;
    expect(before).toMatchObject({ runId: OLD_RUN, status: 'failed', resumedBy: now.runId });
    // the new run stopped before its first stage, recorded cancelled with who cancelled the job and why
    expect(now).toMatchObject({ status: 'cancelled', resumeOf: OLD_RUN, cancel: { by: 'tester', reason: 'replaced' } });
    expect(now.stages).toEqual({});
    expect(readQueue()[0]).toMatchObject({ id: job.id, status: 'cancelled', attempts: 2, runId: now.runId, cancel: { by: 'tester', reason: 'replaced' } });
  });
});

describe('queue resume', () => {
  // Review fix: a job whose runner died (killed, or out of memory) left its run recorded running, so the next queue run
  // did not resume it: the new run did not name it (resumeOf), and the old one never got its resumedBy. The new run's
  // start records the old one interrupted first, then checks the resume.
  it('resumes the run of a job whose runner died, though production.json still records that run running', async () => {
    const OLD_RUN = '2026-12-01T00-00-00-000Z';
    const dead = (() => {
      for (let pid = 4_000_000; ; pid++)
        try {
          process.kill(pid, 0);
        } catch {
          return pid;
        }
    })();
    const runner = { pid: dead, host: 'another-host', token: 'a'.repeat(32), since: '2026-12-01T00:00:00.000Z' };
    const history = [{ runId: OLD_RUN, startedAt: '2026-12-01T00:00:00.000Z', status: 'running', quality: 'draft', stages: {}, runner }];
    fs.writeFileSync(path.join(projectDir(ID), 'production.json'), JSON.stringify({ project: ID, approvals: {}, history }));
    const job = await enqueue(ID, 'draft');
    fs.writeFileSync(path.join(root, 'output', 'queue.json'), JSON.stringify(readQueue().map((j) => ({ ...j, status: 'running', pid: dead, attempts: 1, runId: OLD_RUN }))));
    // stop the new run before its first stage: only how it starts matters here
    fake.beforeAttach = async (id) => void (await cancelJob(id, 'tester', 'stop after the start'));
    await drainQueue(args('queue', 'run'));
    const [before, now] = loadRecord(ID).history;
    expect(before).toMatchObject({ runId: OLD_RUN, status: 'interrupted', resumedBy: now.runId });
    expect(now).toMatchObject({ resumeOf: OLD_RUN, status: 'cancelled' });
    expect(readQueue()[0]).toMatchObject({ id: job.id, status: 'cancelled', attempts: 2, runId: now.runId });
  });
});

describe('resume', () => {
  const seed = (history: HistoryEntry[]) => fs.writeFileSync(path.join(projectDir(ID), 'production.json'), JSON.stringify({ project: ID, approvals: {}, history }));
  const OLD_RUN = '2026-12-01T00-00-00-000Z';
  const old = (status: HistoryEntry['status']): HistoryEntry => ({
    runId: OLD_RUN,
    startedAt: '2026-12-01T00:00:00.000Z',
    status,
    quality: 'draft',
    options: { quality: 'draft', stopAfter: 'validate', narration: 'flite' },
    stages: {},
  });

  it('replays the options the run recorded (never --force), as a new run that names the run it resumes', async () => {
    seed([old('cancelled')]);
    expect(planResume(ID)).toMatchObject({ runId: OLD_RUN, recorded: true, options: { quality: 'draft', stopAfter: 'validate', narration: 'flite' } });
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
    expect(planResume(ID).runId).toBe(OLD_RUN);
  });

  it('shows the phase, and the run in progress with its heartbeat (fae status)', () => {
    const rec = { project: ID, approvals: {}, history: [{ ...old('running'), runner: { pid: 7, host: 'h', token: 't', since: 's' } }] };
    const lines = phaseLines('in-production', rec, { pid: 7, host: 'h', token: 't', since: 's' }, { stage: 'render', heartbeatAt: '2026-12-15T10:00:00.000Z' }, Date.parse('2026-12-15T10:00:05.000Z'));
    expect(lines).toEqual(['phase:           in-production', `  run:           ${rec.history[0].runId} — pid 7, since s`, '  stage:         render', '  heartbeat:     5 s ago']);
    const ended = { ...rec, history: [old('interrupted')] };
    expect(phaseLines('interrupted', ended, undefined, undefined)).toEqual([
      'phase:           interrupted',
      `  next:          npm run fae -- resume ${ID} (a new run with the options of the last one)`,
    ]);
  });

  // Review fix: a latest run still recorded running without a process to check (recorded before runs kept their
  // process) makes the phase interrupted, but `fae resume` refuses it: status must not suggest it.
  it('suggests fae resume only when the latest run ended interrupted, failed or cancelled', () => {
    const legacy = { project: ID, approvals: {}, history: [old('running')] };
    expect(phaseLines('interrupted', legacy, undefined, undefined)).toEqual(['phase:           interrupted']);
    seed([old('running')]);
    expect(() => planResume(ID)).toThrow('only an interrupted, failed or cancelled run can be resumed');
  });
});

// A run lock that is there but cannot be read (a read error, JSON of another format, one still being written):
// dirLockHolder gives null for it, and the next run waits for it. Each command that takes that result reads it as "a
// run may be in progress", never as "no run". Before dirLockHolder told such a lock from no lock, these commands took
// it for no lock: status showed the phase of the record, cancel said "no run in progress", resume started a run.
describe('a run lock that cannot be read', () => {
  const RUN = '2026-12-01T00-00-00-000Z';
  const elsewhere = { pid: 4242, host: `not-${os.hostname()}`, token: '0f8fad5b-d9cb-469f-a165-70867728950e', since: '2026-12-01T00:00:00.000Z' };
  const lockFile = () => path.join(outDir(ID).base, DIR_LOCK_FILE);
  const record = (status: HistoryEntry['status']): ProductionRecord => ({
    project: ID,
    approvals: {},
    history: [{ runId: RUN, startedAt: '2026-12-01T00:00:00.000Z', status, quality: 'draft', options: { quality: 'draft', stopAfter: 'validate' }, stages: {}, runner: { ...elsewhere } }],
  });
  /** A run of another host as recorded, and the run lock in a format this version does not read (its pid is text). */
  const unreadableLock = (status: HistoryEntry['status'] = 'running') => {
    fs.writeFileSync(path.join(projectDir(ID), 'production.json'), JSON.stringify(record(status)));
    fs.mkdirSync(outDir(ID).base, { recursive: true });
    fs.writeFileSync(lockFile(), JSON.stringify({ ...elsewhere, pid: String(elsewhere.pid) }));
    expect(dirLockHolder(outDir(ID).base)).toBeNull();
  };
  const NOTE = /the run lock \S+\.run\.lock is there but cannot be read \(a read error, another format, or still being written\): a run may be in progress, and the next run waits for this lock/;

  it('makes the production in-production, whatever its latest run recorded (productionPhase)', () => {
    for (const status of ['running', 'interrupted', 'failed', 'cancelled', 'stopped', 'succeeded'] as const) expect(productionPhase(record(status), undefined, null, undefined)).toBe('in-production');
    expect(productionPhase({ project: ID, approvals: {}, history: [] }, undefined, null, undefined)).toBe('in-production');
    // no lock at all: the phase is the record's; and a retired production stays retired, as with a readable lock
    expect(productionPhase(record('failed'), undefined, undefined, undefined)).toBe('failed');
    expect(productionPhase({ ...record('running'), retired: { by: 'tester', at: '2026-12-02T00:00:00.000Z' } }, undefined, null, undefined)).toBe('retired');
  });

  it('is shown by fae status: in-production, the lock cannot be read, the run still running; nothing is written', async () => {
    unreadableLock();
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    await statusCommand.run(args('status', ID));
    log.mockRestore();
    expect(lines[1]).toBe('phase:           in-production');
    expect(lines[2]).toMatch(new RegExp(`^  run:           \\(not known\\) ${NOTE.source}$`));
    expect(lines.find((l) => l.startsWith(`  ${RUN} `))).toMatch(/ running /);
    expect(lines.join('\n')).not.toContain('fae -- resume');
    expect(loadRecord(ID).history[0].status).toBe('running');
    // the lines themselves, also before any run is recorded (the lock of a run that is starting)
    expect(phaseLines('in-production', { project: ID, approvals: {}, history: [] }, null, undefined)).toEqual(['phase:           in-production', expect.stringMatching(NOTE)]);
    // a readable lock and no lock print no such line
    expect(phaseLines('in-production', record('running'), { ...elsewhere }, undefined).join('\n')).not.toMatch(/cannot be read/);
    expect(phaseLines('interrupted', record('interrupted'), undefined, undefined).join('\n')).not.toMatch(/cannot be read/);
  });

  it('makes fae cancel refuse and say so: no request is written, no process is signalled, and it never says "no run"', async () => {
    unreadableLock();
    const kill = vi.spyOn(process, 'kill');
    const err = await cancelCommand.run(args('cancel', ID)).then(
      () => undefined,
      (e: unknown) => e as CommandNotAllowedError,
    );
    expect(err).toBeInstanceOf(CommandNotAllowedError);
    expect(err).toMatchObject({ command: 'cancel', phase: 'in-production' });
    expect(err!.message).toMatch(NOTE);
    expect(err!.message).toContain('Which run that is cannot be told, so nothing was requested');
    expect(err!.message).not.toContain('no run in progress');
    // requestCancel on its own: given the lock as read, and reading it itself
    for (const deps of [{ kill: vi.fn(), holder: null }, { kill: vi.fn() }]) {
      expect(() => requestCancel(ID, { by: 'tester' }, deps)).toThrow(NOTE);
      expect(deps.kill).not.toHaveBeenCalled();
    }
    expect(kill.mock.calls.filter((c) => c[1] === 'SIGTERM')).toEqual([]);
    expect(fs.existsSync(cancelRequestFile(ID, RUN))).toBe(false);
    expect(loadRecord(ID).history[0].status).toBe('running');
    // with no lock at all there is no run to cancel
    fs.rmSync(lockFile());
    expect(() => requestCancel(ID, { by: 'tester' }, { kill: vi.fn() })).toThrow(`${ID}: no run in progress`);
  });

  it('makes fae resume refuse: a run may be in progress', () => {
    unreadableLock('interrupted');
    expect(() => planResume(ID)).toThrow(`${ID} is in-production: only an interrupted, failed or cancelled run can be resumed`);
    // the same record with no lock can be resumed
    fs.rmSync(lockFile());
    expect(planResume(ID)).toMatchObject({ runId: RUN, status: 'interrupted' });
  });

  it('makes fae queue cancel say that no run was asked to stop, not that no run is in progress', async () => {
    unreadableLock();
    const job = await enqueue(ID, 'draft');
    // as a claimed job whose run has started: running, linked to its run
    fs.writeFileSync(path.join(root, 'output', 'queue.json'), JSON.stringify(readQueue().map((j) => ({ ...j, status: 'running', attempts: 1, runId: RUN }))));
    expect(runInProgress(ID)).toBeNull();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await queueCommand.run(args('queue', 'cancel', job.id));
    const said = log.mock.calls.flat().join('\n');
    expect(said).toMatch(NOTE);
    expect(said).toContain(`No run was asked to stop: if one goes on, run "fae cancel ${ID}" once the lock can be read`);
    expect(said).not.toContain('no run of it is in progress');
    expect(fs.existsSync(cancelRequestFile(ID, RUN))).toBe(false);
    expect(readQueue()[0]).toMatchObject({ id: job.id, status: 'cancelled', cancel: { by: 'tester' } });
    // with no lock at all, no run of the job is in progress
    fs.rmSync(lockFile());
    expect(runInProgress(ID)).toBeUndefined();
  });
});
