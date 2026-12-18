/**
 * Production runner — executes the pipeline for one project, resumably.
 *
 *  validate → script-approval → preflight → runtime → framing (no rendering) → render (parallel, cached per shot)
 *  → audio → captions → compose → qc → register → film-approval
 *
 * Every stage is idempotent and keyed by a content hash, so re-running after a
 * crash, a closed cloud session or a single edited shot only redoes what changed.
 * Shot cache keys cover only what changes pixels (see cache.ts): editing narration,
 * captions, overlays or sound never re-renders 3D. Cached shot files are verified
 * (frame count, size, checksum) before reuse. Failed shot renders are retried with a
 * fresh browser session; transient audio/caption/compose failures are retried once.
 * Parallel workers are capped by CPU and by available memory.
 *
 * This module is the orchestrator: the stages themselves are in stages/*.ts, one shot's render in shot-render.ts,
 * the run's contracts in run-context.ts, the working state in state.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import { buildTimeline, type Timeline } from '../core/timeline.js';
import { Logger } from '../core/logger.js';
import { bindOutputOrigin, outDir, projectDir, withoutLocalPaths } from '../core/paths.js';
import { QUALITY, QUALITY_VERSIONS, assertDeliveryProfile, profileHash } from '../engines/render/index.js';
import { loadSpec, markInterruptedRuns, recordRunEndSync, recordedHost, updateRecords, type HistoryEntry } from './production.js';
import { DIR_LOCK_FILE, dirLockHolder, withDirLock, type DirLockOwner } from './dir-lock.js';
import { PermanentError, engineVersion, visualShotKey, withRetries } from './cache.js';
import { loadState, saveState } from './state.js';
import { openJournal } from './journal.js';
import { onInterruption } from './run-signals.js';
import type { RunContext, RunOptions, RunResult, StageName } from './run-context.js';
import { framingStage, runtimeStage, scriptApprovalStage, validateStage } from './stages/prepare.js';
import { preflightDetail, preflightStage } from './stages/preflight.js';
import { renderStage, writeTiming } from './stages/render.js';
import { audioStage, captionsStage, noteNarration } from './stages/audio.js';
import { composeStage, finalFileOf } from './stages/compose.js';
import { qcStage } from './stages/qc.js';
import { registerStage } from './stages/register.js';

export { STAGES, type RunOptions, type RunResult, type StageName } from './run-context.js';
export { shotFile, type ShotState } from './state.js';
export { onInterruption } from './run-signals.js';

/** Render cache key of a shot: only what changes its pixels (see cache.ts). */
export const shotKey = visualShotKey;

/** How long a run waits for a run lock it cannot read (being written, or just released) before it fails. */
const RUN_LOCK_UNREADABLE_WAIT_MS = 60_000;

/** The final record of a run could not be written: the run's outcome stands, only its record is missing. */
export class RunRecordError extends Error {}

/**
 * Run the pipeline for one project. One run per project at a time: runs share output/<id> (shot temp files,
 * state.json) and production.json, so a run holds the project's run lock (output/<id>/.run.lock, dir-lock.ts) while it
 * runs and fails at once, naming the holder, while another live run holds it. A lock left by a run whose process has
 * ended is taken over. output/<id>/ belongs to one projects tree (bindOutputOrigin): a run of the same id from another
 * tree (a scratch copy under FAE_PROJECTS_DIR) is refused before it starts.
 */
export async function runPipeline(projectId: string, opts: RunOptions): Promise<RunResult> {
  const base = outDir(projectId).base;
  fs.mkdirSync(base, { recursive: true });
  return withDirLock(
    base,
    (lock) => {
      bindOutputOrigin(base, path.dirname(projectDir(projectId)));
      return runLocked(projectId, opts, lock);
    },
    {
      maxWaitMs: RUN_LOCK_UNREADABLE_WAIT_MS,
      onWait: (holder) => {
        if (holder)
          throw new Error(
            `${projectId}: another run of this project is in progress (pid ${holder.pid} on ${holder.host}, since ${holder.since}; lock ${path.join(base, DIR_LOCK_FILE)}). Wait for it to end; remove the lock only if that run has ended (a run on another host cannot be checked from here)`,
          );
      },
    },
  );
}

async function runLocked(projectId: string, opts: RunOptions, lock: DirLockOwner): Promise<RunResult> {
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const dirs = outDir(projectId);
  const logFile = path.join(dirs.logs, `${runId}.jsonl`);
  const log = opts.log ?? new Logger('fae', { file: logFile });
  const spec = loadSpec(projectId);
  const timeline = buildTimeline(spec);
  const quality = QUALITY[opts.quality];
  assertDeliveryProfile(opts.quality, quality);
  const state = loadState(projectId);
  const entry: HistoryEntry = {
    runId,
    startedAt: new Date().toISOString(),
    status: 'running',
    runner: { ...lock, host: recordedHost(lock.host) },
    quality: opts.quality,
    profile: { version: QUALITY_VERSIONS[opts.quality], hash: profileHash(quality) },
    stages: {},
  };
  // runs that ended without recording it (killed, or their container gone) are recorded as interrupted now
  const marked = await updateRecords(projectId, (rec) => {
    const m = markInterruptedRuns(rec, lock).map((h) => ({ runId: h.runId, status: h.status, pid: h.runner?.pid, host: h.runner?.host }));
    rec.history.push(structuredClone(entry));
    return m;
  });
  for (const h of marked) log.warn(`an earlier run ended without recording its end — recorded as ${h.status}`, h);
  const putEntry = (rec: { history: HistoryEntry[] }) => {
    rec.history = rec.history.filter((h) => h.runId !== runId).concat(entry);
  };
  /** the run's final status is on disk (or being written by the signal handler): nothing more to record */
  let ended = false;
  // a signal (or any exit) before the run finishes: record it (interrupted, or the status a finish in progress set) and
  // release its lock, which withDirLock no longer can once the process exits. Synchronous: nothing awaited here runs.
  // When the record lock stays held, the run's journal carries its entry whole, so the next load records it as it ended
  const unwatch = onInterruption((reason) => {
    if (ended) return;
    ended = true;
    if (entry.status === 'running') Object.assign(entry, { status: 'interrupted', finishedAt: new Date().toISOString(), error: withoutLocalPaths(reason) });
    try {
      recordRunEndSync(projectId, runId, { status: 'interrupted', reason: withoutLocalPaths(reason), at: entry.finishedAt ?? new Date().toISOString(), entry: structuredClone(entry) }, putEntry);
    } finally {
      if (dirLockHolder(dirs.base)?.token === lock.token) fs.rmSync(path.join(dirs.base, DIR_LOCK_FILE), { force: true });
    }
  });
  const finish = async (status: HistoryEntry['status'], extra: Partial<HistoryEntry> = {}) => {
    Object.assign(entry, extra, { status, finishedAt: new Date().toISOString() });
    try {
      await updateRecords(projectId, putEntry);
      ended = true;
    } catch (e) {
      // the run's outcome stands: only its record could not be written (the entry stays running until a later run
      // finds this one ended), so the error goes to the caller and never turns the outcome into a failure
      throw new RunRecordError(`the run ended ${status}, but its record could not be written: ${(e as Error).message}`, { cause: e });
    } finally {
      unwatch();
      await log.close();
    }
  };
  const stage = async <T>(name: StageName, fn: () => Promise<T>, attempts = 1, detailOf?: (result: T) => string | undefined): Promise<T> => {
    const t0 = Date.now();
    log.info(`▶ ${name}`);
    entry.stages[name] = { status: 'running' };
    try {
      const r = await withRetries(() => fn(), { attempts, onRetry: (a, e) => log.warn(`stage ${name} attempt ${a} failed — retrying`, { error: e.message.slice(0, 500) }) });
      const detail = detailOf?.(r);
      entry.stages[name] = { status: 'done', seconds: (Date.now() - t0) / 1000, ...(detail ? { detail } : {}) };
      state.stages[name] = { status: 'done', at: new Date().toISOString(), ...(detail ? { detail } : {}) };
      saveState(state);
      return r;
    } catch (e) {
      const msg = (e as Error).message;
      // production.json is committed: tool messages there name no local directory (state.json and the log keep them)
      entry.stages[name] = { status: 'failed', seconds: (Date.now() - t0) / 1000, detail: withoutLocalPaths(msg).slice(0, 500) };
      state.stages[name] = { status: 'failed', at: new Date().toISOString(), detail: msg.slice(0, 500) };
      saveState(state);
      log.error(`stage ${name} failed`, { error: msg.slice(0, 2000) });
      throw e;
    }
  };
  const stopHere = (name: StageName) => opts.stopAfter === name;
  const stopped = async (): Promise<RunResult> => (await finish('stopped'), { status: 'stopped', runId, logFile });

  try {
    const ctx: RunContext = {
      projectId,
      runId,
      spec,
      timeline,
      quality,
      opts,
      dirs,
      log,
      logFile,
      entry,
      state,
      signal: opts.signal,
      // inside the try: a journal that cannot be opened fails the run like any stage, and is recorded so
      journal: openJournal(projectId, runId),
      renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
    };
    await stage('validate', () => validateStage(ctx));
    if (stopHere('validate')) return await stopped();

    // script approval gate
    await stage('script-approval', () => scriptApprovalStage(ctx));

    // dependency checks before rendering
    await stage('preflight', () => preflightStage(ctx), 1, preflightDetail);
    if (stopHere('preflight')) return await stopped();

    // render runtime
    const runtimeHash = await stage('runtime', () => runtimeStage(ctx));
    entry.engine = engineVersion(runtimeHash);

    // framing preflight (no rendering)
    if (!opts.only) await stage('framing', () => framingStage(ctx));

    // render
    await stage('render', () => renderStage(ctx));
    if (stopHere('render')) return await stopped();

    // audio
    writeTiming(projectId, opts.quality, ctx.renderStats, state.shots[opts.quality] ?? {}, entry);
    if (opts.only) throw new PermanentError('--shot renders only some shots; it must stop after the render stage');
    await stage('audio', () => audioStage(ctx), 2);
    noteNarration(ctx);

    // captions & graphics
    await stage('captions', () => captionsStage(ctx), 2);

    // compose
    ctx.finalFile = finalFileOf(ctx);
    const finalFile = ctx.finalFile;
    await stage('compose', () => composeStage(ctx), 2);

    // QC
    const report = await stage('qc', () => qcStage(ctx));

    writeTiming(projectId, opts.quality, ctx.renderStats, state.shots[opts.quality] ?? {}, entry);
    // register the film (the record of its file; a draft's own copy)
    const output = await stage('register', () => registerStage(ctx));
    if (report.status === 'fail') {
      await finish('failed', { qc: report.status, production: report.production, output, error: 'quality control failed' });
      return { status: 'failed', finalFile, report, runId, logFile };
    }
    // film approval gate (human)
    if (report.production.state === 'blocked') log.warn('film is technically valid but BLOCKED from production readiness', { blockers: report.production.blockers });
    else log.info('film passed QC and is ready for review — awaiting manual approval', { file: finalFile, qc: report.status });
    if (opts.quality !== 'final') {
      // a draft or preview is for review only: it can never be approved, so nothing awaits approval
      entry.stages['film-approval'] = { status: 'not-applicable', detail: `${opts.quality} film: for review only; only a final-quality film can be approved` };
      await finish('succeeded', { qc: report.status, production: report.production, output });
      return { status: 'succeeded', finalFile, report, runId, logFile };
    }
    entry.stages['film-approval'] = { status: 'awaiting', detail: `run: npm run fae -- approve ${projectId} film` };
    await finish('awaiting-approval', { qc: report.status, production: report.production, output });
    return { status: 'awaiting-approval', finalFile, report, runId, logFile };
  } catch (e) {
    if (e instanceof RunRecordError) throw e;
    await finish('failed', { error: withoutLocalPaths((e as Error).message).slice(0, 1000) });
    return { status: 'failed', runId, logFile };
  }
}

export function timelineOf(spec: ProductionSpec): Timeline {
  return buildTimeline(spec);
}
