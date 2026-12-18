/**
 * The run journal: output/<id>/runs/<runId>/ holds what a run reports about itself while it runs (progress, events,
 * its preflight report, its resolved configuration). It is evidence for a person and for `fae status`, never authority:
 * reuse is decided from content keys and verified files alone, so a journal lost with the container, or cut short by a
 * crash, never causes a wrong reuse.
 */
import fs from 'node:fs';
import path from 'node:path';
import { outDir } from '../core/paths.js';
import { writeFileAtomic } from '../core/atomic-write.js';

/** The run a journal belongs to. */
export interface JournalRun {
  projectId: string;
  runId: string;
  journal: Journal;
}

/** The journal of one run: its directory, and when progress was last written (progress is written at most every 2 s). */
export interface Journal {
  dir: string;
  lastProgressAt: number;
}

/** How often progress.json is rewritten at most (ms), unless a write is forced. */
export const PROGRESS_INTERVAL_MS = 2_000;

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** output/<id>/runs/<runId>/ (a run id that cannot name one directory is refused). */
export function runDir(projectId: string, runId: string): string {
  if (!RUN_ID.test(runId) || runId.includes('..')) throw new Error(`not a run id: ${JSON.stringify(runId)}`);
  return path.join(outDir(projectId).runs, runId);
}

/** A run's journal; nothing is written until something is recorded in it. */
export function openJournal(projectId: string, runId: string): Journal {
  return { dir: runDir(projectId, runId), lastProgressAt: 0 };
}

function fileIn(run: JournalRun, name: string): string {
  if (!NAME.test(name) || name.includes('..')) throw new Error(`not a journal file name: ${JSON.stringify(name)}`);
  fs.mkdirSync(run.journal.dir, { recursive: true });
  return path.join(run.journal.dir, name);
}

/** Write `runs/<runId>/<name>` whole (atomically) as JSON. Returns the file. */
export function writeRunFile(run: JournalRun, name: string, value: unknown): string {
  const f = fileIn(run, name);
  writeFileAtomic(f, JSON.stringify(value, null, 2) + '\n');
  return f;
}

/** Append one event to `runs/<runId>/events.jsonl` (one JSON object per line, with the time it was recorded). */
export function appendEvent(run: JournalRun, event: Record<string, unknown>): void {
  const f = fileIn(run, 'events.jsonl');
  fs.appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n');
}

/**
 * Write `runs/<runId>/progress.json` (atomically), at most every PROGRESS_INTERVAL_MS unless `force` (the first and the
 * last write of a run). Returns whether it wrote.
 */
export function writeProgress(run: JournalRun, progress: Record<string, unknown>, opts: { force?: boolean; now?: number } = {}): boolean {
  const now = opts.now ?? Date.now();
  if (!opts.force && now - run.journal.lastProgressAt < PROGRESS_INTERVAL_MS) return false;
  writeRunFile(run, 'progress.json', { at: new Date(now).toISOString(), ...progress });
  run.journal.lastProgressAt = now;
  return true;
}
