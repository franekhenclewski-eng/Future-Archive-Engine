/**
 * File-based production queue (output/queue.json).
 *
 * Deliberately simple: one process drains the queue sequentially (each job is
 * itself parallel across shots). Jobs survive process restarts; a job left
 * "running" by a dead process is re-queued on the next `queue run`, unless its run was cancelled (or has a cancel request).
 * A job records the runner that claimed it as a lock owner does (pid, host, boot, PID namespace, start time), so a runner
 * whose pid another process has taken since (a reboot, a wrap-around) counts as dead, as a lock holder's would.
 *
 * Every change to queue.json (add, claim, complete, cancel) reads, changes and writes it while holding the directory
 * lock of the output directory (dir-lock.ts), so processes that change the queue at the same time never lose each
 * other's jobs or claim one job twice. Job ids carry a random suffix: ids made in the same millisecond differ. A job's
 * status changes only as QUEUE_TRANSITIONS (lifecycle.ts) allows: done and cancelled are terminal, and a cancelled job
 * is never queued again.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paths } from '../core/paths.js';
import type { QualityName } from '../engines/render/index.js';
import { newOwner, staleDirLock, withDirLock, type DirLockOwner } from './dir-lock.js';
import { RESUMABLE_STATUSES, runCancelRequest, transitionQueueJob, type CancelRequest, type QueueStatus } from './lifecycle.js';
import { loadRecord, type HistoryEntry } from './production.js';

export interface QueueJob {
  id: string;
  project: string;
  quality: QualityName;
  status: QueueStatus;
  attempts: number;
  addedAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: string;
  pid?: number;
  /** the queue runner that claimed the job, as a lock records its owner (absent on jobs claimed by older versions) */
  runner?: DirLockOwner;
  /** the run of the job's latest attempt (production.json history) */
  runId?: string;
  /** who cancelled the job, when, and why */
  cancel?: { by: string; at: string; reason?: string };
}

const queueFile = () => path.join(paths.output, 'queue.json');

export function readQueue(): QueueJob[] {
  const f = queueFile();
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as QueueJob[]) : [];
}

function writeQueue(jobs: QueueJob[]) {
  const tmp = queueFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(jobs, null, 2));
  fs.renameSync(tmp, queueFile());
}

/** Read, change and write queue.json as one step: one process at a time (the lock of the output directory). */
async function updateQueue<T>(change: (jobs: QueueJob[]) => T): Promise<T> {
  const dir = path.dirname(queueFile());
  fs.mkdirSync(dir, { recursive: true });
  // a queue change holds the lock for a few milliseconds: a short poll keeps concurrent `queue` commands quick, and a
  // holder that keeps it for a minute is not changing the queue (the error names it and how to remove its lock)
  return withDirLock(
    dir,
    async () => {
      const jobs = readQueue();
      const out = change(jobs);
      writeQueue(jobs);
      return out;
    },
    { pollMs: 20, maxWaitMs: 60_000 },
  );
}

/** A job id: the time (base 36) and a random suffix, unique among `jobs`. */
function newJobId(jobs: QueueJob[]): string {
  const taken = new Set(jobs.map((j) => j.id));
  for (;;) {
    const id = `job-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    if (!taken.has(id)) return id;
  }
}

export function enqueue(project: string, quality: QualityName): Promise<QueueJob> {
  return updateQueue((jobs) => {
    const job: QueueJob = { id: newJobId(jobs), project, quality, status: 'queued', attempts: 0, addedAt: new Date().toISOString() };
    jobs.push(job);
    return job;
  });
}

function alive(pid?: number) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * This thread as a queue runner: one owner, recorded on every job it claims, and shared by every copy of this module in
 * the thread's realm (as dir-lock.ts keeps its tokens).
 */
const RUNNER = Symbol.for('future-archive-engine/queue/runner');
const thisRunner = (): DirLockOwner => ((globalThis as unknown as Record<symbol, DirLockOwner | undefined>)[RUNNER] ??= newOwner('queue'));

/**
 * Whether the runner that claimed job `j` has certainly ended. One of this host is judged as a lock holder is
 * (staleDirLock): another kernel boot, or in this PID namespace its pid gone or now a process started at another time
 * (a pid reused after a reboot or a wrap-around: `process.kill(pid, 0)` alone took such a job for running for ever).
 * This thread's own jobs are running. A job claimed by an older version (no runner recorded), or by a runner of
 * another host, is judged by its pid alone, as before. A runner of this host in another PID namespace (a container that
 * was restarted, or one still running beside this one) cannot be checked: its job stays running, never run twice, and
 * `queue run` names it (jobsOfOtherRunners).
 */
function runnerEnded(j: QueueJob): boolean {
  const r = j.runner;
  if (!r || r.host !== os.hostname()) return !alive(j.pid);
  if (r.token === thisRunner().token) return false;
  return staleDirLock(r);
}

/** The jobs recorded running by a runner other than this thread: live elsewhere, or ended where it cannot be told from here. */
export function jobsOfOtherRunners(): QueueJob[] {
  return readQueue().filter((j) => j.status === 'running' && j.runner?.token !== thisRunner().token);
}

/** The history entry of a project's run, as production.json records it now (undefined: no such run, or no record). */
export function recordedRun(project: string, runId: string): Pick<HistoryEntry, 'status' | 'cancel' | 'runner' | 'finishedAt'> | undefined {
  try {
    return loadRecord(project).history.find((h) => h.runId === runId);
  } catch {
    return undefined;
  }
}

export interface ClaimOptions {
  /** jobs this queue run has put back already (project busy): not taken again in the same pass */
  skip?: ReadonlySet<string>;
  /** how a job's run reads in production.json (default recordedRun) */
  runOf?: (project: string, runId: string) => Pick<HistoryEntry, 'status' | 'cancel' | 'finishedAt'> | undefined;
  /** the cancel request of a job's run (default: its file in the run's journal, lifecycle.ts runCancelRequest) */
  cancelOf?: (project: string, runId: string) => CancelRequest | undefined;
}

/** The run statuses with which a job's run has done what the job asked: the job is done. */
const FINISHED_RUN: ReadonlySet<string> = new Set(['succeeded', 'awaiting-approval', 'stopped']);

/**
 * Take the next queued job (not one of `skip`). Jobs left running by a runner that has died are recovered first: a job
 * whose run finished (succeeded, awaiting approval, stopped; the runner died before it recorded the job) is done, never
 * run again; a job whose run was cancelled (`fae cancel` ended the runner), or did not finish and has a cancel request
 * (production.json still says running: the runner was killed, or its signal handler could write the end only to the
 * run's journal), is cancelled, never queued again; any other is queued again.
 */
export function claimNext(opts: ClaimOptions = {}): Promise<QueueJob | undefined> {
  const runOf = opts.runOf ?? recordedRun;
  const cancelOf = opts.cancelOf ?? runCancelRequest;
  return updateQueue((jobs) => {
    for (const j of jobs) {
      if (j.status !== 'running' || !runnerEnded(j)) continue;
      const run = j.runId ? runOf(j.project, j.runId) : undefined;
      if (run && FINISHED_RUN.has(run.status)) {
        // a second run would make the film again (at final quality: another film awaiting approval)
        transitionQueueJob(j, 'done');
        // when its run ended (a job claimed again still carries the end of its previous attempt)
        j.finishedAt = run.finishedAt ?? new Date().toISOString();
        j.result = `run ${j.runId} ended ${run.status} (its queue runner ended before it recorded the job)`;
        continue;
      }
      const unfinished = !run || run.status === 'running' || RESUMABLE_STATUSES.includes(run.status);
      const request = j.runId && unfinished && run?.status !== 'cancelled' ? cancelOf(j.project, j.runId) : undefined;
      if (run?.status === 'cancelled' || request) {
        const c = run?.cancel ?? request;
        transitionQueueJob(j, 'cancelled');
        j.cancel ??= { by: c?.by ?? 'unknown', at: c?.at ?? new Date().toISOString(), ...(c?.reason ? { reason: c.reason } : {}) };
        j.finishedAt = run?.finishedAt ?? new Date().toISOString();
        j.result = `run ${j.runId} was cancelled`;
      } else transitionQueueJob(j, 'queued');
    }
    const job = jobs.find((j) => j.status === 'queued' && !opts.skip?.has(j.id));
    if (job) {
      transitionQueueJob(job, 'running');
      Object.assign(job, { startedAt: new Date().toISOString(), pid: process.pid, runner: thisRunner(), attempts: job.attempts + 1 });
    }
    return job;
  });
}

/** Link job `id` to the run its attempt started (its runId). Returns the job as it is now (a cancelled job stays cancelled). */
export function attachRun(id: string, runId: string): Promise<QueueJob | undefined> {
  return updateQueue((jobs) => {
    const job = jobs.find((j) => j.id === id);
    if (job) job.runId = runId;
    return job && structuredClone(job);
  });
}

/**
 * Put a claimed job back in the queue without counting the attempt: its project's run lock is held by another live run
 * (`fae produce` started by hand, another queue runner). The next `queue run` takes it again.
 */
export function deferJob(id: string, reason: string): Promise<QueueJob | undefined> {
  return updateQueue((jobs) => {
    const job = jobs.find((j) => j.id === id);
    if (!job || job.status !== 'running') return job && structuredClone(job);
    transitionQueueJob(job, 'queued');
    job.attempts = Math.max(0, job.attempts - 1);
    job.result = reason;
    return structuredClone(job);
  });
}

/**
 * Record how a job's attempt ended. A failed attempt is queued again while attempts remain (`maxAttempts`); a cancelled
 * run cancels the job; a job cancelled while it ran stays cancelled whatever its run did (it is never queued again).
 */
export function completeJob(id: string, status: 'done' | 'failed' | 'cancelled', result: string, maxAttempts = 2): Promise<void> {
  return updateQueue((jobs) => {
    const job = jobs.find((j) => j.id === id);
    if (!job) return;
    job.finishedAt = new Date().toISOString();
    if (job.status === 'cancelled') {
      job.result = `${result} (the job was cancelled)`;
      return;
    }
    job.result = result;
    if (job.status !== 'running') return; // put back by another runner meanwhile: left as it is
    transitionQueueJob(job, status);
    if (status === 'failed' && job.attempts < maxAttempts) transitionQueueJob(job, 'queued');
  });
}

/**
 * Cancel job `id`: a queued job is cancelled at once; a running job is marked cancelled (its run is cancelled through
 * the run's cancel request, see lifecycle.ts requestCancel; the queue never re-queues it). A done, failed or cancelled job
 * cannot be cancelled. Returns the job as it was before (its status and run), and as it is now.
 */
export function cancelJob(id: string, by: string, reason?: string): Promise<{ before: QueueJob; job: QueueJob }> {
  return updateQueue((jobs) => {
    const job = jobs.find((j) => j.id === id);
    if (!job) throw new Error(`no queue job ${id}`);
    const before = structuredClone(job);
    transitionQueueJob(job, 'cancelled');
    job.cancel = { by, at: new Date().toISOString(), ...(reason ? { reason } : {}) };
    job.finishedAt ??= job.cancel.at;
    return { before, job: structuredClone(job) };
  });
}

/** Cancel the running job whose attempt is run `runId` (`fae cancel` of a run the queue started). Undefined: no such job. */
export function cancelJobByRun(runId: string, by: string, reason?: string): Promise<QueueJob | undefined> {
  return updateQueue((jobs) => {
    const job = jobs.find((j) => j.runId === runId && j.status === 'running');
    if (!job) return undefined;
    transitionQueueJob(job, 'cancelled');
    job.cancel = { by, at: new Date().toISOString(), ...(reason ? { reason } : {}) };
    job.finishedAt ??= job.cancel.at;
    return structuredClone(job);
  });
}
