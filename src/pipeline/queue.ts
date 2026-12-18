/**
 * File-based production queue (output/queue.json).
 *
 * Deliberately simple: one process drains the queue sequentially (each job is
 * itself parallel across shots). Jobs survive process restarts; a job left
 * "running" by a dead process is re-queued on the next `queue run`.
 *
 * Every change to queue.json (add, claim, complete) reads, changes and writes it while holding the directory lock of
 * the output directory (dir-lock.ts), so processes that change the queue at the same time never lose each other's
 * jobs or claim one job twice. Job ids carry a random suffix: ids made in the same millisecond differ.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../core/paths.js';
import type { QualityName } from '../engines/render/index.js';
import { withDirLock } from './dir-lock.js';

export interface QueueJob {
  id: string;
  project: string;
  quality: QualityName;
  status: 'queued' | 'running' | 'done' | 'failed';
  attempts: number;
  addedAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: string;
  pid?: number;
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

/** Take the next job (recovering jobs orphaned by a dead runner). */
export function claimNext(): Promise<QueueJob | undefined> {
  return updateQueue((jobs) => {
    for (const j of jobs) if (j.status === 'running' && !alive(j.pid)) j.status = 'queued';
    const job = jobs.find((j) => j.status === 'queued');
    if (job) Object.assign(job, { status: 'running', startedAt: new Date().toISOString(), pid: process.pid, attempts: job.attempts + 1 });
    return job;
  });
}

export function completeJob(id: string, status: 'done' | 'failed', result: string, maxAttempts = 2): Promise<void> {
  return updateQueue((jobs) => {
    const job = jobs.find((j) => j.id === id);
    if (!job) return;
    job.finishedAt = new Date().toISOString();
    job.result = result;
    job.status = status === 'failed' && job.attempts < maxAttempts ? 'queued' : status;
  });
}
