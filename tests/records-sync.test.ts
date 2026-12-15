// The record write of a signal or exit handler (src/pipeline/production.ts updateRecordsSync, recordRunEndSync): it
// cannot await, so it waits for the record lock by blocking for a bounded time, and when another process holds the
// lock past the bound it records the run's end in the run's journal (interrupted.json), which the next load applies.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIR_LOCK_FILE, DirLockTimeoutError, processStart, type DirLockOwner } from '../src/pipeline/dir-lock.js';
import { loadRecord, markInterruptedRuns, recordLockDir, recordRunEndSync, runEndFile, updateRecord, updateRecordsSync, type HistoryEntry } from '../src/pipeline/production.js';

const ID = 'testbed-records-sync';
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-records-sync-'));
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
  fs.mkdirSync(path.join(root, 'projects', ID), { recursive: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

const PID_NS = fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : undefined;
const liveOwner = (): DirLockOwner => {
  const started = processStart(process.ppid);
  return { pid: process.ppid, host: os.hostname(), token: crypto.randomUUID(), since: 'test', ...(PID_NS ? { pidNs: PID_NS } : {}), ...(started ? { started } : {}) };
};
const lockFile = () => path.join(recordLockDir(ID), DIR_LOCK_FILE);
const hold = () => {
  fs.mkdirSync(recordLockDir(ID), { recursive: true, mode: 0o700 }); // as the writer makes it: a looser base is refused
  const o = liveOwner();
  fs.writeFileSync(lockFile(), JSON.stringify(o));
  return o;
};
/** remove the lock file after `ms`, from another process (this thread is blocked while it waits) */
const releaseLater = (ms: number) => spawn('sh', ['-c', `sleep ${ms / 1000}; rm -f '${lockFile()}'`], { stdio: 'ignore' });
const running = (runId: string): HistoryEntry => ({ runId, startedAt: runId, status: 'running', quality: 'draft', stages: {} });
const RUN = '2026-12-14T10-00-00-000Z';

describe('record writes from a signal handler', () => {
  it('blocks for a lock held briefly by another process, then writes, within the bound', () => {
    hold();
    const releaser = releaseLater(300);
    const t0 = Date.now();
    updateRecordsSync(ID, (r) => void r.history.push(running('a')), { maxWaitMs: 2_000 });
    const waited = Date.now() - t0;
    expect(waited).toBeGreaterThanOrEqual(250);
    expect(waited).toBeLessThan(2_000);
    expect(loadRecord(ID).history.map((h) => h.runId)).toEqual(['a']);
    expect(fs.existsSync(lockFile())).toBe(false);
    releaser.kill();
  });

  it('gives up after the bound, naming the holder', () => {
    const o = hold();
    const t0 = Date.now();
    expect(() => updateRecordsSync(ID, () => undefined, { maxWaitMs: 200 })).toThrow(DirLockTimeoutError);
    expect(Date.now() - t0).toBeLessThan(1_500);
    try {
      updateRecordsSync(ID, () => undefined, { maxWaitMs: 50 });
    } catch (e) {
      expect((e as DirLockTimeoutError).holder?.token).toBe(o.token);
    }
  });

  it('records the end of a run in production.json when it can', async () => {
    await updateRecord(ID, (r) => void r.history.push(running(RUN)));
    const where = recordRunEndSync(ID, RUN, { status: 'interrupted', reason: 'interrupted by SIGTERM', at: 'then' }, (r) => {
      Object.assign(
        r.history.find((h) => h.runId === RUN)!,
        { status: 'interrupted', finishedAt: 'then', error: 'interrupted by SIGTERM' },
      );
    });
    expect(where).toBe('record');
    expect(loadRecord(ID).history[0]).toMatchObject({ status: 'interrupted', finishedAt: 'then', error: 'interrupted by SIGTERM' });
    expect(fs.existsSync(runEndFile(ID, RUN)!)).toBe(false);
  });

  it('falls back to interrupted.json while the lock stays held, and the next load applies it', async () => {
    await updateRecord(ID, (r) => void r.history.push(running(RUN), running('other')));
    hold();
    const t0 = Date.now();
    const where = recordRunEndSync(
      ID,
      RUN,
      { status: 'interrupted', reason: 'interrupted by SIGINT', at: '2026-12-14T10:05:00.000Z' },
      () => {
        throw new Error('never called: the lock is held');
      },
      { maxWaitMs: 200 },
    );
    expect(where).toBe('journal');
    expect(Date.now() - t0).toBeLessThan(1_500);
    const file = runEndFile(ID, RUN)!;
    expect(file).toBe(path.join(root, 'output', ID, 'runs', RUN, 'interrupted.json'));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ status: 'interrupted', reason: 'interrupted by SIGINT', at: '2026-12-14T10:05:00.000Z' });
    // production.json still says running; the reconciler applies the journal (only to that run)
    const rec = loadRecord(ID);
    expect(rec.history.map((h) => h.status)).toEqual(['running', 'running']);
    const marked = markInterruptedRuns(rec, undefined);
    expect(marked.map((h) => h.runId)).toEqual([RUN]);
    expect(rec.history[0]).toMatchObject({ status: 'interrupted', finishedAt: '2026-12-14T10:05:00.000Z', error: 'interrupted by SIGINT' });
    expect(rec.history[1].status).toBe('running'); // no runner recorded: cannot be checked, as before
  });

  it('applies a cancelled end as cancelled, and never a journal of a run id that is not a directory name', () => {
    fs.mkdirSync(path.join(root, 'output', ID, 'runs', 'c1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'output', ID, 'runs', 'c1', 'interrupted.json'), JSON.stringify({ status: 'cancelled', reason: 'cancelled by operator', at: 'x' }));
    const rec = { project: ID, approvals: {}, history: [running('c1'), running('../c1')] };
    expect(markInterruptedRuns(rec, undefined).map((h) => [h.runId, h.status])).toEqual([['c1', 'cancelled']]);
    expect(runEndFile(ID, '../c1')).toBeUndefined();
  });
});
