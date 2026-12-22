// The lifecycle of a production run in projects/<id>/production.json (src/pipeline/runner.ts, production.ts): an early
// stop is recorded as stopped, a run ended by SIGINT/SIGTERM as interrupted before the process exits, a run whose
// process is gone as interrupted by the next run (never a live one), and one run per project at a time (the run lock).
// The project and its output live in a temporary directory (core/paths.js is mocked), never in projects/ or testbeds/.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../src/cli/args.js';
import { retire } from '../src/cli/commands/retire.js';
import { command as statusCommand } from '../src/cli/commands/status.js';
import { Logger } from '../src/core/logger.js';
import { outDir, paths, projectDir } from '../src/core/paths.js';
import { DIR_LOCK_FILE, bootId, processStart, type DirLockOwner } from '../src/pipeline/dir-lock.js';
import { cancelRequestFile, writeCancelRequest } from '../src/pipeline/lifecycle.js';
import { filmStates, loadRecord, markInterruptedRuns, recordLockDir, recordedHost, runEndFile, type HistoryEntry, type ProductionRecord } from '../src/pipeline/production.js';
import { runPipeline } from '../src/pipeline/runner.js';

vi.mock('../src/core/paths.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/core/paths.js')>();
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-run-lifecycle-'));
  const output = path.join(root, 'output');
  return {
    ...orig,
    paths: { ...orig.paths, output },
    projectDir: (id: string) => path.join(root, 'projects', id),
    outDir: (id: string) => Object.fromEntries(Object.entries(orig.outDir(id)).map(([k, v]) => [k, path.join(output, path.relative(orig.paths.output, v))])) as ReturnType<typeof orig.outDir>,
  };
});

/** hasFfmpeg (the first await of the validate stage) can be held, to act while a run is in progress, or fail */
const gate = vi.hoisted(() => ({ hold: undefined as Promise<void> | undefined, reached: undefined as (() => void) | undefined, fail: undefined as Error | undefined }));
vi.mock('../src/lib/media/ffmpeg.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/lib/media/ffmpeg.js')>();
  return {
    ...orig,
    hasFfmpeg: async () => {
      gate.reached?.();
      if (gate.hold) await gate.hold;
      if (gate.fail) throw gate.fail;
      return orig.hasFfmpeg();
    },
  };
});

/** openJournal can fail (a journal directory that cannot be created) */
const journalGate = vi.hoisted(() => ({ fail: undefined as Error | undefined }));
vi.mock('../src/pipeline/journal.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/pipeline/journal.js')>();
  return {
    ...orig,
    openJournal: (...a: Parameters<typeof orig.openJournal>) => {
      if (journalGate.fail) throw journalGate.fail;
      return orig.openJournal(...a);
    },
  };
});
/** the runner's record writes (updateRecords) can fail from the nth one on */
const recordGate = vi.hoisted(() => ({ calls: 0, failFrom: 0 }));
vi.mock('../src/pipeline/production.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/pipeline/production.js')>();
  return {
    ...orig,
    updateRecords: (...a: Parameters<typeof orig.updateRecords>) => {
      recordGate.calls++;
      if (recordGate.failFrom && recordGate.calls >= recordGate.failFrom) return Promise.reject(new Error('EIO: the record write failed'));
      return orig.updateRecords(...a);
    },
  };
});
/** the runner's wait for a run lock it cannot read (60 s) can be cut short, to see a run that waits for one give up */
const lockWait = vi.hoisted(() => ({ maxWaitMs: 0 }));
vi.mock('../src/pipeline/dir-lock.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/pipeline/dir-lock.js')>();
  return {
    ...orig,
    withDirLock: (...[dir, run, opts]: Parameters<typeof orig.withDirLock>) => orig.withDirLock(dir, run, lockWait.maxWaitMs ? { ...opts, pollMs: 10, maxWaitMs: lockWait.maxWaitMs } : opts),
  };
});

const ID = 'testbed-temporal-reference';
const REPO = path.join(import.meta.dirname, '..');
/** Node itself: the `tsx` command kills a child that has not confirmed a signal within 60 ms, as on a loaded machine. */
const TSX = ['--import', 'tsx'];
const SPEC = path.join(REPO, 'testbeds', ID, 'project.json');
const quiet = () => new Logger('run-lifecycle', { quiet: true });
const recordFile = () => path.join(projectDir(ID), 'production.json');
const lockFile = () => path.join(outDir(ID).base, DIR_LOCK_FILE);
const lastEntry = () => loadRecord(ID).history.at(-1)!;
const LISTENED = ['SIGINT', 'SIGTERM', 'exit'] as const;
const listeners = () => LISTENED.map((e) => process.listenerCount(e));
const PID_NS = fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : undefined;
/** a lock owner on this host and in this PID namespace: by default the parent process, which is running */
const owner = (o: Partial<DirLockOwner> = {}): DirLockOwner => {
  const pid = o.pid ?? process.ppid;
  const started = processStart(pid);
  return { pid, host: os.hostname(), token: crypto.randomUUID(), since: 'test', ...(PID_NS ? { pidNs: PID_NS } : {}), ...(started ? { started } : {}), ...o };
};
/** the pid (and start time) of a process that has ended */
const deadProcess = (): Pick<DirLockOwner, 'pid' | 'started'> => {
  const stat = `let s = ''; try { s = require('fs').readFileSync('/proc/self/stat', 'utf8'); } catch {} process.stdout.write(s && s.slice(s.lastIndexOf(')') + 2).split(' ')[19]);`;
  const child = spawnSync(process.execPath, ['-e', stat], { encoding: 'utf8' });
  return { pid: child.pid!, ...(child.stdout ? { started: child.stdout } : {}) };
};
const entry = (runId: string, status: HistoryEntry['status'], extra: Partial<HistoryEntry> = {}): HistoryEntry => ({ runId, startedAt: runId, status, quality: 'draft', stages: {}, ...extra });
const seed = (history: HistoryEntry[]) => fs.writeFileSync(recordFile(), JSON.stringify({ project: ID, approvals: {}, history } satisfies ProductionRecord));
/** a file last changed a minute ago */
const aged = (file: string) => fs.utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
/** the line `fae status` prints for run a (or the first line that starts with `prefix`) */
const shown = async (prefix = '  a ') => {
  const lines: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
  try {
    await statusCommand.run(parseArgs(['status', ID]));
  } finally {
    log.mockRestore();
  }
  return lines.find((l) => l.startsWith(prefix));
};

beforeEach(() => {
  fs.rmSync(projectDir(ID), { recursive: true, force: true });
  fs.rmSync(outDir(ID).base, { recursive: true, force: true });
  fs.mkdirSync(projectDir(ID), { recursive: true });
  fs.copyFileSync(SPEC, path.join(projectDir(ID), 'project.json'));
});
afterEach(() => {
  vi.restoreAllMocks();
  gate.hold = gate.reached = gate.fail = undefined;
  journalGate.fail = undefined;
  recordGate.calls = recordGate.failFrom = 0;
  lockWait.maxWaitMs = 0;
});
afterAll(() => fs.rmSync(path.dirname(path.dirname(projectDir(ID))), { recursive: true, force: true }));

describe('production run lifecycle', () => {
  it('records an early stop as stopped (not succeeded), with the process that ran it, and releases the run lock', async () => {
    const before = listeners();
    const res = await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() });
    expect(res.status).toBe('stopped');
    const last = lastEntry();
    expect(last).toMatchObject({ runId: res.runId, status: 'stopped', runner: { pid: process.pid, host: recordedHost() } });
    // the committed record names no machine: a salted hash of the host name, the salt kept in output/
    expect(last.runner!.host).toMatch(/^host-[0-9a-f]{16}$/);
    expect(fs.readFileSync(recordFile(), 'utf8')).not.toContain(`"${os.hostname()}"`);
    expect(last.finishedAt).toBeDefined();
    expect(Object.keys(last.stages)).toEqual(['validate']);
    expect(fs.existsSync(lockFile())).toBe(false);
    expect(listeners()).toEqual(before);
  });

  // Regression (Graphify review of pull request 7): the run context, its journal with it, was built before the try
  // whose catch records a failure, so a journal that could not be opened left the run recorded as running and its
  // interrupt handler installed.
  it('records a run whose journal cannot be opened as failed and removes its interrupt handler', async () => {
    const before = listeners();
    journalGate.fail = new Error('EACCES: the journal directory cannot be created');
    const res = await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() });
    expect(res.status).toBe('failed');
    expect(lastEntry()).toMatchObject({ runId: res.runId, status: 'failed', error: expect.stringContaining('the journal directory cannot be created') });
    expect(fs.existsSync(lockFile())).toBe(false);
    expect(listeners()).toEqual(before);
  });

  // Regression (Graphify review of pull request 7): a failed write of the final record reached the run's catch, which
  // recorded the run as failed, so a film that passed (or a run that stopped as asked) was saved as a failure.
  it('never records a run as failed because its final record could not be written', async () => {
    const before = listeners();
    recordGate.failFrom = 2; // the run's start is write 1, its end write 2
    await expect(runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() })).rejects.toThrow(/the run ended stopped, but its record could not be written: EIO/);
    const last = lastEntry();
    expect(last.status).toBe('running'); // a later run finds it ended (markInterruptedRuns); never "failed"
    expect(last.error).toBeUndefined();
    expect(recordGate.calls).toBe(2); // no second attempt that writes a failure
    expect(fs.existsSync(lockFile())).toBe(false);
    expect(listeners()).toEqual(before);
  });

  it('fails at once, naming the holder, while another live run of the project holds its run lock', async () => {
    seed([entry('2026-12-01T00-00-00-000Z', 'succeeded')]);
    fs.mkdirSync(outDir(ID).base, { recursive: true });
    const holder = owner();
    fs.writeFileSync(lockFile(), JSON.stringify(holder));
    const t0 = Date.now();
    await expect(runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() })).rejects.toThrow(`another run of this project is in progress (pid ${holder.pid} on ${holder.host}`);
    expect(Date.now() - t0).toBeLessThan(5000); // it does not wait for the other run
    expect(loadRecord(ID).history.map((h) => h.status)).toEqual(['succeeded']); // no entry for a run that never started
    expect(JSON.parse(fs.readFileSync(lockFile(), 'utf8')).token).toBe(holder.token);
  });

  it.runIf(fs.existsSync('/proc/self/fd'))('leaves no log file open when a run fails before it is recorded (a damaged state.json)', async () => {
    fs.mkdirSync(outDir(ID).base, { recursive: true });
    fs.writeFileSync(outDir(ID).state, '{ "project": '); // cut short
    const openLogs = () =>
      fs.readdirSync('/proc/self/fd').filter((fd) => {
        try {
          return fs.readlinkSync(`/proc/self/fd/${fd}`).startsWith(outDir(ID).base + path.sep);
        } catch {
          return false;
        }
      }).length;
    for (let i = 0; i < 3; i++) {
      // no log given: the run makes its own, writing to output/<id>/logs/<runId>.jsonl
      await expect(runPipeline(ID, { quality: 'draft', stopAfter: 'validate' })).rejects.toThrow(/state\.json/);
      await new Promise((r) => setTimeout(r, 5)); // another run id
    }
    await new Promise((r) => setTimeout(r, 100)); // a stream opens on a later tick
    expect(openLogs()).toBe(0);
    expect(loadRecord(ID).history).toEqual([]);
  });

  it('records a failed stage and the run error without the checkout or home path; the local state keeps them', async () => {
    // what ffmpeg prints when the subtitles filter loads the fonts (the text a committed record once kept verbatim)
    const font = path.join(paths.root, 'assets', 'fonts', 'Inter-Medium.otf');
    const cache = path.join(os.homedir(), '.cache', 'fae', 'x.bin');
    gate.fail = new Error(`ffmpeg exited 234\n[Parsed_subtitles_83 @ 0x555d276208c0] Loading font file '${font}'\ncannot read ${cache}`);
    const res = await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() });
    expect(res.status).toBe('failed');
    const last = lastEntry();
    const sep = path.sep;
    const recorded = `ffmpeg exited 234\n[Parsed_subtitles_83 @ 0x555d276208c0] Loading font file '.${sep}${path.join('assets', 'fonts', 'Inter-Medium.otf')}'\ncannot read ~${sep}${path.join('.cache', 'fae', 'x.bin')}`;
    expect(last).toMatchObject({ status: 'failed', error: recorded, stages: { validate: { status: 'failed', detail: recorded } } });
    const committed = fs.readFileSync(recordFile(), 'utf8');
    expect(committed).not.toContain(paths.root);
    expect(committed).not.toContain(`${os.homedir()}${sep}`);
    // output/<id>/state.json is never committed: it keeps the full path, which helps debugging
    const state = JSON.parse(fs.readFileSync(outDir(ID).state, 'utf8')) as { stages: Record<string, { detail?: string }> };
    expect(state.stages.validate.detail).toContain(font);
  });

  it('takes over the run lock of a run whose process has ended', async () => {
    fs.mkdirSync(outDir(ID).base, { recursive: true });
    fs.writeFileSync(lockFile(), JSON.stringify(owner(deadProcess())));
    expect((await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() })).status).toBe('stopped');
    expect(fs.existsSync(lockFile())).toBe(false);
  });

  it('takes over the run lock of an ended run even beside the marker of a breaker that ended, never naming it in progress', async () => {
    fs.mkdirSync(outDir(ID).base, { recursive: true });
    const stale = owner(deadProcess());
    fs.writeFileSync(lockFile(), JSON.stringify(stale));
    fs.writeFileSync(`${lockFile()}.break-${stale.token}`, JSON.stringify(owner(deadProcess())));
    expect((await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() })).status).toBe('stopped');
    expect(fs.readdirSync(outDir(ID).base).filter((f) => f.startsWith(DIR_LOCK_FILE))).toEqual([]);
  });

  it('records earlier runs whose process is gone as interrupted when a new run starts, never a live one', async () => {
    const dead = owner(deadProcess());
    const live = owner();
    const elsewhere = owner({ host: `not-${os.hostname()}`, pid: 4242 });
    seed([
      // a production.json from before run locks: the four old statuses, and a running entry with no process recorded
      entry('2026-12-01T00-00-00-000Z', 'succeeded'),
      entry('2026-12-01T00-00-01-000Z', 'failed', { error: 'quality control failed' }),
      entry('2026-12-01T00-00-02-000Z', 'awaiting-approval'),
      entry('2026-12-01T00-00-03-000Z', 'running'),
      entry('2026-12-01T00-00-04-000Z', 'running', { runner: dead }),
      entry('2026-12-01T00-00-05-000Z', 'running', { runner: live }),
      entry('2026-12-01T00-00-06-000Z', 'running', { runner: elsewhere }),
    ]);
    await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() });
    const h = loadRecord(ID).history;
    expect(h.map((e) => e.status)).toEqual(['succeeded', 'failed', 'awaiting-approval', 'running', 'interrupted', 'running', 'interrupted', 'stopped']);
    expect(h[4].error).toMatch(new RegExp(`^interrupted: its process \\(pid ${dead.pid} on ${os.hostname()}\\) ended without finishing the run`));
    expect(h[4].finishedAt).toBeUndefined(); // when it ended is not known
    expect(h[6].error).toMatch(/^interrupted: its process \(pid 4242 on not-/);
  });

  // Regression (internal review of the run lifecycle): a run started with another FAE_OUTPUT_DIR recorded its host with
  // that directory's salt, and holds its run lock there. A run (or `fae status`) of this output directory took it for a
  // run of another host that does not hold the lock, and recorded it interrupted while its process was running.
  it.skipIf(!PID_NS || bootId()[0] !== 'b')('checks a run of this machine by its process whatever host its record names (a run of another output directory)', async () => {
    // as another output directory's run records this machine: its own salt's host id, this boot and PID namespace
    const elsewhere = { host: 'host-0123456789abcdef', bootId: bootId() };
    const live = owner(elsewhere);
    const dead = owner({ ...deadProcess(), ...elsewhere });
    const rec = (): ProductionRecord => ({ project: ID, approvals: {}, history: [entry('a', 'running', { runner: { ...live } }), entry('b', 'running', { runner: { ...dead } })] });
    // this output directory's lock is another run's (or there is none): the live run stays running, the dead one is marked
    for (const holder of [owner(), undefined]) {
      const r = rec();
      expect(markInterruptedRuns(r, holder, 'now').map((h) => h.runId)).toEqual(['b']);
      expect(r.history.map((h) => h.status)).toEqual(['running', 'interrupted']);
      expect(r.history[1].error).toBe(`interrupted: its process (pid ${dead.pid} on ${elsewhere.host}) ended without finishing the run (found now)`);
    }
    // only a kernel boot id and this PID namespace name this machine: a boot time (two machines can share one), another
    // namespace or no namespace leave the run to the run lock, as before
    for (const other of [{ bootId: 't1797531246' }, { pidNs: 'pid:[1]' }, { pidNs: undefined }, { bootId: undefined }]) {
      const r: ProductionRecord = { project: ID, approvals: {}, history: [entry('a', 'running', { runner: { ...live, ...other } })] };
      expect(markInterruptedRuns(r, undefined, 'now').map((h) => h.runId)).toEqual(['a']);
    }
    // the next run of this output directory records the same, and `fae status` shows it
    seed(rec().history);
    expect(await shown()).toMatch(/^ {2}a draft +running /);
    expect((await runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() })).status).toBe('stopped');
    expect(loadRecord(ID).history.map((h) => h.status)).toEqual(['running', 'interrupted', 'stopped']);
  });

  // Regression (review of the integration): markInterruptedRuns keeps the live run of another output directory running,
  // but the phase took a latest run still recorded running for one that had ended (rule 3), so `fae status` of this
  // output directory showed `phase: interrupted` while that run was in progress, and `fae retire`, which in-production
  // refuses, was allowed
  it.skipIf(!PID_NS || bootId()[0] !== 'b')('reads the live latest run of another output directory as in production, a dead one as interrupted (fae status)', async () => {
    const elsewhere = { host: 'host-0123456789abcdef', bootId: bootId() };
    seed([entry('a', 'running', { runner: owner(elsewhere) })]);
    expect(await shown('phase:')).toMatch(/^phase: +in-production$/);
    expect(() => retire(ID, { by: 'test' })).toThrow(expect.objectContaining({ name: 'CommandNotAllowedError', phase: 'in-production' }));
    expect(loadRecord(ID).retired).toBeUndefined();
    seed([entry('a', 'running', { runner: owner({ ...deadProcess(), ...elsewhere }) })]);
    expect(await shown('phase:')).toMatch(/^phase: +interrupted$/);
    // a run of another host (not this boot and PID namespace) that holds no lock here has ended, as before
    seed([entry('a', 'running', { runner: owner({ host: 'host-fedcba9876543210', bootId: 'b0000000000000000' }) })]);
    expect(await shown('phase:')).toMatch(/^phase: +interrupted$/);
  });

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)('records a run ended by %s as interrupted, with finishedAt, before the process exits (%i)', async (sig, code) => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    let release!: () => void;
    gate.hold = new Promise<void>((r) => (release = r));
    const reached = new Promise<void>((r) => (gate.reached = r));
    const before = listeners();
    const run = runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() });
    await reached; // in the validate stage
    expect(lastEntry().status).toBe('running');
    expect(fs.existsSync(lockFile())).toBe(true);
    // the run's handler comes before every other one (Playwright's, a Blender run's)
    (process.listeners(sig)[0] as (s: NodeJS.Signals) => void)(sig);
    expect(exit).toHaveBeenCalledWith(code);
    const last = lastEntry();
    expect(last).toMatchObject({ status: 'interrupted', error: `interrupted by ${sig}` });
    expect(last.finishedAt).toBeDefined();
    expect(fs.existsSync(lockFile())).toBe(false); // released: the process is about to exit
    // a real process has ended here; this one lets the run go on to its end, which takes its handlers away
    gate.hold = undefined;
    release();
    await run;
    expect(listeners()).toEqual(before);
  });

  // Regression (X19 O2, scenario evidence): `fae cancel` (a cancel request, then SIGTERM) ended a run recorded cancelled
  // in production.json, while its journal's progress.json still said `status: running` with its stage running, and
  // production.json's stages map kept that stage running. The signal handler now ends the stage in flight and writes the
  // heartbeat once more.
  it('records the stage in flight and the heartbeat of a run that `fae cancel` ends (a cancel request, then SIGTERM)', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    let release!: () => void;
    gate.hold = new Promise<void>((r) => (release = r));
    const reached = new Promise<void>((r) => (gate.reached = r));
    const run = runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() });
    await reached; // in the validate stage
    const { runId } = lastEntry();
    const progressFile = path.join(path.dirname(cancelRequestFile(ID, runId)), 'progress.json');
    expect(JSON.parse(fs.readFileSync(progressFile, 'utf8'))).toMatchObject({ status: 'running', stage: 'validate', stages: { validate: 'running' } });
    writeCancelRequest(ID, runId, { by: 'operator', at: new Date().toISOString(), reason: 'wrong take' });
    (process.listeners('SIGTERM')[0] as (s: NodeJS.Signals) => void)('SIGTERM');
    expect(exit).toHaveBeenCalledWith(143);
    const reason = 'cancelled by operator (wrong take): interrupted by SIGTERM';
    expect(lastEntry()).toMatchObject({ status: 'cancelled', error: reason, stages: { validate: { status: 'failed', detail: reason } } });
    expect(JSON.parse(fs.readFileSync(progressFile, 'utf8'))).toMatchObject({ runId, status: 'cancelled', stage: null, stages: { validate: 'failed' } });
    gate.hold = undefined;
    release();
    await run;
  });

  // Regression (internal review of the run lifecycle, LC-7; automated review of pull request 7, an earlier round): the
  // finish sets the run's end and then waits for the record lock; a signal then found the lock still held, and the
  // handler's journal said only `interrupted`, so the next run recorded a finished run as interrupted.
  it('journals a run that a signal ends while its finish waits for the record lock as it finished, not interrupted', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    let release!: () => void;
    gate.hold = new Promise<void>((r) => (release = r));
    const reached = new Promise<void>((r) => (gate.reached = r));
    const run = runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() });
    await reached; // recorded running; now another process (an approval, another run's start) holds the record lock
    const recordLock = path.join(recordLockDir(ID), DIR_LOCK_FILE);
    fs.writeFileSync(recordLock, JSON.stringify(owner()));
    gate.hold = undefined;
    release();
    // the run ends stopped and its finish waits for the record lock (its second record write)
    for (let i = 0; i < 500 && recordGate.calls < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(recordGate.calls).toBe(2);
    // Ctrl-C now: the handler cannot take the record lock within its bound and writes the run's journal
    (process.listeners('SIGINT')[0] as (s: NodeJS.Signals) => void)('SIGINT');
    expect(exit).toHaveBeenCalledWith(130);
    const runId = lastEntry().runId;
    expect(lastEntry().status).toBe('running'); // the process would exit here: production.json was never written
    expect(fs.existsSync(runEndFile(ID, runId)!)).toBe(true);
    // the next load records the run as it ended
    const rec = loadRecord(ID);
    expect(markInterruptedRuns(rec, undefined).map((h) => [h.runId, h.status])).toEqual([[runId, 'stopped']]);
    expect(rec.history.at(-1)).toMatchObject({ runId, status: 'stopped', stages: { validate: { status: 'done' } } });
    expect(rec.history.at(-1)!.finishedAt).toBeDefined();
    expect(rec.history.at(-1)!.error).toBeUndefined();
    // (this process goes on: the record lock is released, and the finish writes the same end)
    fs.rmSync(recordLock);
    expect((await run).status).toBe('stopped');
    expect(lastEntry()).toMatchObject({ runId, status: 'stopped' });
  });

  it('ends the process on SIGINT/SIGTERM after recording, while the exit handlers that stop child processes still run', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-run-signal-'));
    try {
      const script = path.join(dir, 'child.mts');
      // the signal handler's own module: it loads no pipeline module, so the child starts quickly
      const signals = pathToFileURL(path.join(REPO, 'src', 'pipeline', 'run-signals.ts')).href;
      fs.writeFileSync(
        script,
        [
          `import fs from 'node:fs';`,
          `import { onInterruption } from ${JSON.stringify(signals)};`,
          `const [out, cleaned] = process.argv.slice(2);`,
          // like Playwright's and a Blender run's exit handlers, which stop Chromium and Blender
          `process.on('exit', () => fs.writeFileSync(cleaned, 'stopped'));`,
          // like Playwright's SIGTERM handler: it closes the browsers and does not end the process
          `process.on('SIGTERM', () => undefined);`,
          `onInterruption((reason) => fs.appendFileSync(out, reason + '\\n'));`,
          `console.log('ready');`,
          `setInterval(() => undefined, 1000);`,
        ].join('\n'),
      );
      const results = await Promise.all(
        (['SIGINT', 'SIGTERM'] as const).map(async (sig) => {
          const out = path.join(dir, `${sig}.txt`);
          const cleaned = path.join(dir, `${sig}.cleaned`);
          const child = spawn(process.execPath, [...TSX, script, out, cleaned], { cwd: REPO, stdio: ['ignore', 'pipe', 'inherit'] });
          const code = new Promise<number | null>((resolve) => child.on('exit', resolve));
          // ready to be signalled, or ended before (it could not start)
          const ready = await Promise.race([new Promise<boolean>((resolve) => child.stdout.on('data', (d: Buffer) => d.toString().includes('ready') && resolve(true))), code.then(() => false)]);
          if (ready) child.kill(sig);
          return { sig, code: await code, out: fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim().split('\n') : [], cleaned: fs.existsSync(cleaned) };
        }),
      );
      expect(results[0]).toMatchObject({ sig: 'SIGINT', code: 130, cleaned: true });
      expect(results[1]).toMatchObject({ sig: 'SIGTERM', code: 143, cleaned: true });
      for (const r of results) {
        expect(r.out[0]).toBe(`interrupted by ${r.sig}`);
        expect(r.out[1]).toMatch(/^the process exited \(code 1(30|43)\) before the run finished$/); // a no-op for the runner: already interrupted
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // Regression: the npm scripts started the `tsx` command, which kills its child 60 ms after a signal the child has not
  // confirmed. Ctrl-C while the runner hashed a film ended it before it could record the run or stop its children.
  it('lets a busy process record its end when Ctrl-C stops an npm script', { timeout: 60_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-npm-signal-'));
    try {
      const busy = path.join(dir, 'busy.mts');
      fs.writeFileSync(
        busy,
        [
          `import fs from 'node:fs';`,
          `process.on('SIGINT', () => { fs.writeFileSync(process.argv[2], 'recorded'); process.exit(130); });`,
          `console.log('ready');`,
          `const t = Date.now();`,
          `while (Date.now() - t < 1000);`,
          `setInterval(() => undefined, 1000);`,
        ].join('\n'),
      );
      const scripts = Object.entries(JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).scripts as Record<string, string>).filter(([, command]) =>
        / src\/cli\/\S+\.ts$/.test(command),
      );
      expect(scripts.map(([name]) => name)).toEqual(['fae', 'physics', 'deformation', 'motion', 'detail']);
      for (const [name, command] of scripts) {
        const out = path.join(dir, name);
        const env = { ...process.env, PATH: `${path.join(REPO, 'node_modules', '.bin')}${path.delimiter}${process.env.PATH}` };
        // its own process group, all of which a terminal's Ctrl-C reaches
        const child = spawn('sh', ['-c', `${command.replace(/src\/cli\/\S+$/, busy)} ${out}`], { cwd: REPO, env, detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
        const ended = new Promise((resolve) => child.on('exit', resolve));
        await Promise.race([new Promise((resolve) => child.stdout.on('data', resolve)), ended]);
        process.kill(-child.pid!, 'SIGINT');
        await ended;
        expect(fs.existsSync(out), `${name}: ${command}`).toBe(true);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still runs the exit handlers that stop child processes when recording the interrupted run fails', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-run-signal-'));
    try {
      const script = path.join(dir, 'child.mts');
      // the signal handler's own module: it loads no pipeline module, so the child starts quickly
      const signals = pathToFileURL(path.join(REPO, 'src', 'pipeline', 'run-signals.ts')).href;
      fs.writeFileSync(
        script,
        [
          `import fs from 'node:fs';`,
          `import { onInterruption } from ${JSON.stringify(signals)};`,
          `const [how, cleaned] = process.argv.slice(2);`,
          // like Playwright's and a Blender run's exit handlers, which stop Chromium and Blender
          `process.on('exit', () => fs.writeFileSync(cleaned, 'stopped'));`,
          // production.json cannot be written (a full disk, say)
          `onInterruption(() => { throw new Error('ENOSPC: no space left on device'); });`,
          `console.log('ready');`,
          // a signal, or another way out of the process while the run is in progress
          `if (how === 'exit') setTimeout(() => process.exit(3), 10); else setInterval(() => undefined, 1000);`,
        ].join('\n'),
      );
      const results = await Promise.all(
        (['SIGTERM', 'exit'] as const).map(async (how) => {
          const cleaned = path.join(dir, `${how}.cleaned`);
          const child = spawn(process.execPath, [...TSX, script, how, cleaned], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
          let stderr = '';
          child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
          // close, not exit: only then has all of stderr been read
          const code = new Promise<number | null>((resolve) => child.on('close', resolve));
          const ready = await Promise.race([new Promise<boolean>((resolve) => child.stdout.on('data', (d: Buffer) => d.toString().includes('ready') && resolve(true))), code.then(() => false)]);
          if (ready && how === 'SIGTERM') child.kill(how);
          return { how, code: await code, cleaned: fs.existsSync(cleaned), stderr };
        }),
      );
      expect(results).toMatchObject([
        { how: 'SIGTERM', code: 143, cleaned: true },
        { how: 'exit', code: 3, cleaned: true },
      ]);
      for (const r of results) expect(r.stderr).toContain('could not record the interrupted run: ENOSPC');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports a run of another host as running only while it holds the run lock (fae status)', () => {
    const elsewhere = owner({ host: `not-${os.hostname()}`, pid: 4242 });
    const rec = (): ProductionRecord => ({ project: ID, approvals: {}, history: [entry('a', 'running', { runner: { ...elsewhere } }), entry('b', 'running')] });
    const held = rec();
    expect(markInterruptedRuns(held, { ...elsewhere })).toEqual([]);
    expect(held.history.map((h) => h.status)).toEqual(['running', 'running']);
    const free = rec();
    expect(markInterruptedRuns(free, undefined, 'now').map((h) => h.runId)).toEqual(['a']);
    expect(free.history.map((h) => [h.status, h.error])).toEqual([
      ['interrupted', `interrupted: its process (pid 4242 on ${elsewhere.host}) ended without finishing the run (found now)`],
      ['running', undefined], // from before run locks: cannot be checked
    ]);
  });

  // Regression (Graphify review of pull request 7): a run lock that is there but cannot be read counted as no lock, so
  // `fae status` reported a live run of another host as interrupted ("its process ... ended without finishing the run").
  it('reports a run of another host as running while its run lock is there but cannot be read (fae status)', async () => {
    const elsewhere = owner({ host: `not-${os.hostname()}`, pid: 4242 });
    seed([entry('a', 'running', { runner: { ...elsewhere } })]);
    fs.mkdirSync(outDir(ID).base, { recursive: true });
    // its own lock, in a format this version does not read
    fs.writeFileSync(lockFile(), JSON.stringify({ ...elsewhere, pid: String(elsewhere.pid) }));
    expect(await shown()).toMatch(/^ {2}a draft +running /);
    // its own lock, another user's (EACCES)
    fs.writeFileSync(lockFile(), JSON.stringify(elsewhere));
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, opts?: unknown) => {
      if (file === lockFile()) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return readFileSync(file, opts as BufferEncoding);
    }) as typeof fs.readFileSync);
    expect(await shown()).toMatch(/^ {2}a draft +running /);
    vi.restoreAllMocks();
    // empty or cut short a moment ago (being written, or damaged just now): the next run waits for it as well
    for (const content of ['', '{"pid":']) {
      fs.writeFileSync(lockFile(), content);
      expect(await shown()).toMatch(/^ {2}a draft +running /);
    }
    // no lock at all: the run no longer holds the lock it took, so it has ended (shown; recorded by the next run)
    fs.rmSync(lockFile());
    expect(await shown()).toMatch(/^ {2}a draft +interrupted .*ended without finishing the run/);
    expect(loadRecord(ID).history.map((h) => h.status)).toEqual(['running']);
  });

  // Regression (the first fix of the finding above): an empty or cut-short run lock that has stayed unchanged for 30 s
  // (its creator ended between creating and writing it) is taken over by the next run, which records a running entry of
  // another host as interrupted, while `fae status` showed that entry as running. A run records its entry only once its
  // lock is written whole, so a lock never written is not its own. A lock the next run waits for still shows it running.
  it('shows a run of another host as the next run records it, also when its run lock has stayed unchanged for a minute (fae status)', async () => {
    const elsewhere = owner({ host: `not-${os.hostname()}`, pid: 4242 });
    const next = () => runPipeline(ID, { quality: 'draft', stopAfter: 'validate', log: quiet() });
    fs.mkdirSync(outDir(ID).base, { recursive: true });
    lockWait.maxWaitMs = 100;
    // its own lock in a format this version does not read, then another user's (EACCES): shown running, and the next
    // run waits for it (gives up, here) and records nothing
    seed([entry('a', 'running', { runner: { ...elsewhere } })]);
    fs.writeFileSync(lockFile(), JSON.stringify({ ...elsewhere, pid: String(elsewhere.pid) }));
    aged(lockFile());
    expect(await shown()).toMatch(/^ {2}a draft +running /);
    await expect(next()).rejects.toThrow('locked by an unreadable holder');
    fs.writeFileSync(lockFile(), JSON.stringify(elsewhere));
    aged(lockFile());
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, opts?: unknown) => {
      if (file === lockFile()) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return readFileSync(file, opts as BufferEncoding);
    }) as typeof fs.readFileSync);
    expect(await shown()).toMatch(/^ {2}a draft +running /);
    await expect(next()).rejects.toThrow('locked by an unreadable holder');
    vi.restoreAllMocks();
    expect(loadRecord(ID).history.map((h) => h.status)).toEqual(['running']);
    // empty or cut short: its creator ended before writing it. Shown interrupted, as the next run, which takes the lock
    // over, records it
    for (const content of ['', '{"pid":']) {
      seed([entry('a', 'running', { runner: { ...elsewhere } })]);
      fs.writeFileSync(lockFile(), content);
      aged(lockFile());
      expect(await shown()).toMatch(/^ {2}a draft +interrupted .*ended without finishing the run/);
      expect((await next()).status).toBe('stopped');
      expect(loadRecord(ID).history.map((h) => h.status)).toEqual(['interrupted', 'stopped']);
      expect(loadRecord(ID).history[0].error).toMatch(/^interrupted: its process \(pid 4242 on not-.*\) ended without finishing the run/);
    }
  });

  it('records the host as a salted hash: stable here, another salt makes another host, a status check makes no salt', () => {
    const saltFile = path.join(paths.output, '.host-salt');
    fs.rmSync(saltFile, { force: true });
    const elsewhere = owner({ host: `not-${os.hostname()}`, pid: 4242 });
    const rec = (): ProductionRecord => ({ project: ID, approvals: {}, history: [entry('a', 'running', { runner: { ...owner(), host: 'host-0123456789abcdef' } })] });
    // no salt yet: no run of this host can be recorded, and checking runs (fae status) makes none
    expect(markInterruptedRuns(rec(), { ...elsewhere }, 'now').map((h) => h.runId)).toEqual(['a']);
    expect(fs.existsSync(saltFile)).toBe(false);
    const here = recordedHost();
    expect(here).toMatch(/^host-[0-9a-f]{16}$/);
    expect(recordedHost()).toBe(here);
    expect(here).not.toContain(os.hostname());
    expect(recordedHost(`not-${os.hostname()}`)).not.toBe(here);
    expect(fs.readFileSync(saltFile, 'utf8')).toMatch(/^[0-9a-f]{32}$/);
    expect(fs.readdirSync(paths.output).filter((f) => f.startsWith('.host-salt'))).toEqual(['.host-salt']);
    // a live run of this host, as recorded, is checked by its process: never marked while it runs
    const live = (): ProductionRecord => ({ project: ID, approvals: {}, history: [entry('b', 'running', { runner: { ...owner(), host: here } })] });
    expect(markInterruptedRuns(live(), { ...elsewhere })).toEqual([]);
    // a new salt (output/ removed): this host's earlier runs read as another host's, checked by the run lock alone
    fs.writeFileSync(saltFile, 'f'.repeat(32));
    expect(recordedHost()).not.toBe(here);
    expect(markInterruptedRuns(live(), { ...elsewhere }, 'now').map((h) => h.runId)).toEqual(['b']);
    // a damaged salt file is replaced whole
    fs.writeFileSync(saltFile, 'not a salt');
    expect(recordedHost()).toMatch(/^host-[0-9a-f]{16}$/);
    expect(fs.readFileSync(saltFile, 'utf8')).toMatch(/^[0-9a-f]{32}$/);
  });

  it('keeps the film states on the last run with a film when later runs stopped or were interrupted', () => {
    const output = { file: 'output/x/final/x.draft.mp4', sha256: 'f'.repeat(64), bytes: 1, duration: 1 };
    const rec: ProductionRecord = {
      project: ID,
      approvals: {},
      history: [entry('a', 'succeeded', { output, qc: 'warn', production: { state: 'blocked', blockers: ['draft'] } }), entry('b', 'stopped'), entry('c', 'interrupted')],
    };
    expect(filmStates(rec, 'h')).toMatchObject({ file: output.file, quality: 'draft', technical: 'warn', production: { state: 'blocked' } });
  });
});
