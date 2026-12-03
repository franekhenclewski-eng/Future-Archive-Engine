/**
 * File-based production queue (output/queue.json).
 *
 * Deliberately simple: one process drains the queue sequentially (each job is
 * itself parallel across shots). Jobs survive process restarts; a job left
 * "running" by a dead process is re-queued on the next `queue run`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../core/paths.js';
import type { QualityName } from '../engines/render/profiles.js';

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
  fs.mkdirSync(path.dirname(queueFile()), { recursive: true });
  const tmp = queueFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(jobs, null, 2));
  fs.renameSync(tmp, queueFile());
}

export function enqueue(project: string, quality: QualityName): QueueJob {
  const jobs = readQueue();
  const job: QueueJob = { id: `job-${Date.now().toString(36)}`, project, quality, status: 'queued', attempts: 0, addedAt: new Date().toISOString() };
  jobs.push(job);
  writeQueue(jobs);
  return job;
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
export function claimNext(): QueueJob | undefined {
  const jobs = readQueue();
  for (const j of jobs) if (j.status === 'running' && !alive(j.pid)) j.status = 'queued';
  const job = jobs.find((j) => j.status === 'queued');
  if (job) Object.assign(job, { status: 'running', startedAt: new Date().toISOString(), pid: process.pid, attempts: job.attempts + 1 });
  writeQueue(jobs);
  return job;
}

export function completeJob(id: string, status: 'done' | 'failed', result: string, maxAttempts = 2) {
  const jobs = readQueue();
  const job = jobs.find((j) => j.id === id);
  if (!job) return;
  job.finishedAt = new Date().toISOString();
  job.result = result;
  job.status = status === 'failed' && job.attempts < maxAttempts ? 'queued' : status;
  writeQueue(jobs);
}
