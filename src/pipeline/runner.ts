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
import os from 'node:os';
import path from 'node:path';
import { buildTimeline } from '../core/timeline.js';
import { Logger } from '../core/logger.js';
import { bindOutputOrigin, headAndTail, outDir, projectDir, withoutLocalPaths } from '../core/paths.js';
import { QUALITY, QUALITY_VERSIONS, assertDeliveryProfile, profileHash } from '../engines/render/index.js';
import { loadRecord, loadSpec, markInterruptedRuns, recordRunEndSync, recordedHost, updateRecords, type HistoryEntry, type RunStatus } from './production.js';
import { DIR_LOCK_FILE, dirLockHolder, withDirLock, type DirLockOwner } from './dir-lock.js';
import { PermanentError, engineVersion, visualShotKey, withRetries } from './cache.js';
import { loadState, saveState } from './state.js';
import { PROGRESS_INTERVAL_MS, buildRenderReport, openJournal, readRunJournal, writeProgress, writeRenderReport } from './journal.js';
import { DiskAdmissionError, RSS_SAMPLE_MS, asDiskFull, isDiskFull } from './scheduler.js';
import { reapedChildrenCpuSeconds, resourceSampler, type ResourceSampler } from './resources.js';
import { sweepTemps } from './clean.js';
import { loadRenderConfig } from '../core/config.js';
import { interruptionEnd, onInterruption, readCancelRequest, type CancelRequest } from './run-signals.js';
import {
  RESUMABLE_STATUSES,
  STOP_STAGES,
  assertCommandAllowed,
  canStopAfter,
  cancelRequestFile,
  noteReconciled,
  runCancelRequest,
  runOptionsRecord,
  startRunEntry,
  transitionRun,
} from './lifecycle.js';
import { REQUIRED_EVIDENCE } from './evidence.js';
import type { RunContext, RunOptions, RunResult as StagesRunResult, StageName } from './run-context.js';
import { framingStage, runtimeStage, scriptApprovalStage, validateStage } from './stages/prepare.js';
import { preflightDetail, preflightStage } from './stages/preflight.js';
import { bodiesDetail, bodiesStage } from './stages/bodies.js';
import { renderStage, writeTiming } from './stages/render.js';
import { audioStage, captionsStage, noteNarration } from './stages/audio.js';
import { composeStage, finalFileOf } from './stages/compose.js';
import { qcStage } from './stages/qc.js';
import { registerStage } from './stages/register.js';
import { assertValidAtQuality, noteDowngrades, renderConfigRef, resolveRenderConfig, writeRenderConfig } from './render-config.js';

export { STAGES, type RunOptions, type StageName } from './run-context.js';
export { shotFile, type ShotState } from './state.js';
export { onInterruption } from './run-signals.js';

/** Render cache key of a shot: only what changes its pixels (see cache.ts). */
export const shotKey = visualShotKey;

/** How a run ended: as the stages report it, or cancelled (a cancel request) or interrupted (aborted without one). */
export type RunResult = Omit<StagesRunResult, 'status'> & { status: StagesRunResult['status'] | 'cancelled' | 'interrupted' };

/**
 * Whether `e` (or an error it wraps) says the disk is full: ENOSPC from a write, "No space left on device" from a tool,
 * or a job the disk check refused (scheduler.ts isDiskFull). A run it ends is interrupted, not failed (ADR-043).
 */
export function diskFull(e: unknown): boolean {
  return isDiskFull(e);
}

/** The first error in `e`, its causes or an AggregateError's errors that `pick` accepts. */
function findError<T>(e: unknown, pick: (x: unknown) => x is T, depth = 0): T | undefined {
  for (let x: unknown = e, d = depth; x && d < 8; x = (x as { cause?: unknown }).cause, d++) {
    if (pick(x)) return x;
    if (x instanceof AggregateError)
      for (const y of x.errors) {
        const found = findError(y, pick, d + 1);
        if (found) return found;
      }
  }
  return undefined;
}

/**
 * The reason a run a full disk ended is recorded with: the disk check's refusal as it says it (`disk: need …, free …`),
 * else `disk full: <the error>`.
 */
export function diskReason(e: unknown, msg: string): string {
  const refused = findError(e, (x): x is DiskAdmissionError => x instanceof DiskAdmissionError);
  return refused ? withoutLocalPaths(refused.message).slice(0, 500) : `disk full: ${msg.slice(0, 500)}`;
}

/** An error that says the disk is full, as a permanent DiskFullError (a retry would fill the disk again); others as they are. */
const permanentIfDiskFull = (e: unknown): unknown => (e instanceof PermanentError ? e : (asDiskFull(e) ?? e));

/** How long a run waits for a run lock it cannot read (being written, or just released) before it fails. */
const RUN_LOCK_UNREADABLE_WAIT_MS = 60_000;

/** The final record of a run could not be written: the run's outcome stands, only its record is missing. */
export class RunRecordError extends Error {}

/** How often a run looks for its cancel request and writes its heartbeat (ms). */
export const CANCEL_POLL_MS = 1_000;

/** How a run is started, beyond its options: who runs it, and who hears its run id. */
export interface RunControl {
  /** who runs under the project's run lock: a `fae produce`/`render`/`resume` command (default) or the queue runner */
  role?: 'cli' | 'queue';
  /** hears the run id once the run is recorded (the queue links its job to the run); a failure is logged, never fatal */
  onStart?: (runId: string) => void | Promise<void>;
  /** how often the run looks for a cancel request (ms; default CANCEL_POLL_MS) */
  cancelPollMs?: number;
}

/** Another live run holds the project's run lock: `fae produce` fails at once; the queue puts the job back. */
export class ProjectBusyError extends Error {
  constructor(
    message: string,
    readonly holder: DirLockOwner,
  ) {
    super(message);
    this.name = 'ProjectBusyError';
  }
}

/**
 * Refuse options a run could not honour, before anything is recorded: a stop stage the runner cannot stop after (it
 * would run on to the end: at final quality, to a registered film awaiting approval), and shots the spec does not have,
 * to render (`--shot`) or to force (`--force=`): none of them would be rendered (again), and the run would still end
 * stopped, as if they had been (a typo, or `fae resume` of a run whose shot has been removed from the spec since).
 */
function assertRunnable(projectId: string, opts: Pick<RunOptions, 'stopAfter' | 'only' | 'force'>): void {
  if (opts.stopAfter !== undefined && !canStopAfter(opts.stopAfter)) throw new PermanentError(`--stop-after ${opts.stopAfter}: a run can stop only after ${STOP_STAGES.join(', ')}`);
  const lists: [string, string[]][] = [];
  if (opts.only !== undefined) lists.push(['--shot ', opts.only]);
  if (Array.isArray(opts.force)) lists.push(['--force=', opts.force]);
  if (!lists.length) return;
  for (const [option, ids] of lists) {
    if (!ids.length) throw new PermanentError(`${option.trim()}: no shot given`);
    if (ids.some((s) => !s)) throw new PermanentError(`${option}${ids.join(',')}: an empty shot id (a stray comma?)`);
  }
  const shots = loadSpec(projectId).shots.map((s) => s.id);
  for (const [option, ids] of lists) {
    const unknown = ids.filter((s) => !shots.includes(s));
    if (unknown.length) throw new PermanentError(`${option}${unknown.join(',')}: no such shot in ${projectId} (its shots: ${shots.join(', ')})`);
  }
}

/** The run was aborted: its cancel request (`cancel`), or its caller's signal. Permanent: an aborted stage is not retried. */
export class RunAbortedError extends PermanentError {
  constructor(
    message: string,
    readonly cancel?: CancelRequest,
  ) {
    super(message);
    this.name = 'RunAbortedError';
  }
}

/**
 * Run the pipeline for one project. One run per project at a time: runs share output/<id> (shot temp files,
 * state.json) and production.json, so a run holds the project's run lock (output/<id>/.run.lock, dir-lock.ts, with the
 * role of its caller) while it runs and fails at once with a ProjectBusyError, naming the holder, while another live run
 * holds it. A lock left by a run whose process has ended is taken over. output/<id>/ belongs to one projects tree
 * (bindOutputOrigin): a run of the same id from another tree (a scratch copy under FAE_PROJECTS_DIR) is refused before
 * it starts. A retired production is refused, and so are options the run could not honour: a stop stage it cannot stop
 * after (STOP_STAGES) and shots (to render or to force) the spec does not have; nothing is recorded for them.
 *
 * The run's status changes only through the lifecycle's transitions (lifecycle.ts): it starts running and ends
 * stopped, succeeded or awaiting-approval (with its completion evidence, else failed), failed, interrupted or cancelled.
 * About every second the run looks for its cancel request (output/<id>/runs/<runId>/cancel.request, `fae cancel`) and
 * writes its heartbeat (progress.json); a request aborts the run's signal, which every stage and executor checks, and
 * the run ends cancelled.
 */
export async function runPipeline(projectId: string, opts: RunOptions & RunControl): Promise<RunResult> {
  assertRunnable(projectId, opts);
  if (loadRecord(projectId).retired) assertCommandAllowed('retired', 'produce', projectId);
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
      role: opts.role ?? 'cli',
      onWait: (holder) => {
        if (holder)
          throw new ProjectBusyError(
            `${projectId}: another run of this project is in progress (pid ${holder.pid} on ${holder.host}, since ${holder.since}; lock ${path.join(base, DIR_LOCK_FILE)}). Wait for it to end; remove the lock only if that run has ended (a run on another host cannot be checked from here)`,
            holder,
          );
      },
    },
  );
}

async function runLocked(projectId: string, opts: RunOptions & RunControl, lock: DirLockOwner): Promise<RunResult> {
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const dirs = outDir(projectId);
  const logFile = path.join(dirs.logs, `${runId}.jsonl`);
  const spec = loadSpec(projectId);
  const timeline = buildTimeline(spec);
  const quality = QUALITY[opts.quality];
  assertDeliveryProfile(opts.quality, quality);
  const state = loadState(projectId);
  const entry: HistoryEntry = startRunEntry(
    {
      runId,
      startedAt: new Date().toISOString(),
      runner: { ...lock, host: recordedHost(lock.host) },
      quality: opts.quality,
      profile: { version: QUALITY_VERSIONS[opts.quality], hash: profileHash(quality) },
      options: runOptionsRecord(opts),
      ...(opts.resumeOf ? { resumeOf: opts.resumeOf } : {}),
      stages: {},
    },
    opts.resumeOf ? `run started (resumes ${opts.resumeOf})` : 'run started',
  );
  // the run's log, opened only now: what comes before it logs nothing, and a failure there (a damaged state.json, a
  // missing spec) would otherwise leave the log's file open, one per attempt in a long-lived `fae queue run`
  const log = opts.log ?? new Logger('fae', { file: logFile });
  // runs that ended without recording it (killed, or their container gone) are recorded as interrupted now (or as their
  // run-end journal says); a resumed run is annotated (resumedBy), its status stays as it is
  let marked: Array<{ runId: string; status: RunStatus; pid?: number; host?: string }>;
  try {
    marked = await updateRecords(projectId, (rec) => {
      if (rec.retired) assertCommandAllowed('retired', 'produce', projectId);
      const at = new Date().toISOString();
      const m = markInterruptedRuns(rec, lock);
      // a run its journal ended cancelled (its signal handler could not write production.json) keeps who cancelled it
      for (const h of m) noteReconciled(h, at, h.status === 'cancelled' ? runCancelRequest(projectId, h.runId) : undefined);
      if (opts.resumeOf) {
        const old = rec.history.find((h) => h.runId === opts.resumeOf);
        if (!old) throw new PermanentError(`${projectId}: no run ${opts.resumeOf} to resume`);
        if (!RESUMABLE_STATUSES.includes(old.status)) throw new PermanentError(`${projectId}: run ${old.runId} is ${old.status}; only an interrupted, failed or cancelled run can be resumed`);
        old.resumedBy = runId;
      }
      rec.history.push(structuredClone(entry));
      return m.map((h) => ({ runId: h.runId, status: h.status, pid: h.runner?.pid, host: h.runner?.host }));
    });
  } catch (e) {
    await log.close();
    throw e;
  }
  for (const h of marked) log.warn(`an earlier run ended without recording its end — recorded as ${h.status}`, h);
  // the temporary files of writers that have ended (ADR-043): this run holds the run lock, so no other run is alive, and
  // a temporary file another kind of writer names with its pid stays while that pid lives. Never fails the run
  try {
    const swept = sweepTemps(projectId, { currentRun: runId });
    if (swept.removed.length)
      log.info('removed the temporary files of writers that have ended', { files: swept.removed.length, bytes: swept.bytes, first: swept.removed.slice(0, 5).map((t) => t.rel) });
    for (const error of swept.errors) log.warn('could not remove a temporary file', { error });
  } catch (e) {
    log.warn('the sweep of temporary files failed (the run goes on)', { error: (e as Error).message });
  }
  const putEntry = (rec: { history: HistoryEntry[] }) => {
    rec.history = rec.history.filter((h) => h.runId !== runId).concat(entry);
  };

  // the run's abort signal: its cancel request (polled), or the caller's signal
  const cancelFile = cancelRequestFile(projectId, runId);
  const controller = new AbortController();
  const external = opts.signal;
  const forward = () => controller.abort(external?.reason ?? new Error('the run was aborted'));
  if (external?.aborted) forward();
  else external?.addEventListener('abort', forward, { once: true });
  const cancelled = (req: CancelRequest) => new RunAbortedError(`cancelled by ${req.by}${req.reason ? ` (${req.reason})` : ''}`, req);
  /**
   * Throws (a RunAbortedError) once the run is aborted or has a cancel request; called before every stage and every
   * attempt. Not after the last stage a run makes: a run that has done all it was asked ends as it finished (stopped,
   * or with its registered film), and a request that comes after that changes nothing.
   */
  const checkpoint = () => {
    if (!controller.signal.aborted) {
      const req = readCancelRequest(cancelFile);
      if (req) controller.abort(cancelled(req));
    }
    if (!controller.signal.aborted) return;
    const r: unknown = controller.signal.reason;
    throw r instanceof RunAbortedError ? r : new RunAbortedError(`the run was aborted${r instanceof Error ? `: ${r.message}` : ''}`);
  };

  /** the run's end is on disk (or being written by the signal handler): nothing more to record */
  let ended = false;
  /** the run's context: built inside the try below, so a journal that cannot be opened fails the run like any stage */
  let ctx: RunContext | undefined;

  // the heartbeat: output/<id>/runs/<runId>/progress.json, merged (other writers add their own keys), at most every 2 s
  // unless forced. Display only: no decision reads it (it compares the clocks of possibly different hosts)
  let currentStage: StageName | null = null;
  /** when the stage in flight started (Date.now()) */
  let stageStartedAt = 0;
  let lastBeat = 0;
  const heartbeat = (force = false) => {
    if (!ctx) return; // no journal (yet)
    const now = Date.now();
    if (!force && now - lastBeat < PROGRESS_INTERVAL_MS) return;
    lastBeat = now;
    let current: Record<string, unknown> = {};
    try {
      current = JSON.parse(fs.readFileSync(path.join(ctx.journal.dir, 'progress.json'), 'utf8')) as Record<string, unknown>;
    } catch {
      // none yet
    }
    delete current.at;
    const stages = Object.fromEntries(Object.entries(entry.stages).map(([k, v]) => [k, v.status]));
    writeProgress(ctx, { ...current, runId, pid: process.pid, host: os.hostname(), heartbeatAt: new Date(now).toISOString(), status: entry.status, stage: currentStage, stages }, { force: true, now });
  };
  const beat = (force = false) => {
    try {
      heartbeat(force);
    } catch (e) {
      log.warn('could not write the run heartbeat', { error: (e as Error).message });
    }
  };
  // the run's resources (render-report.json): memory of its process tree and free disk, sampled every RSS_SAMPLE_MS
  // and at every stage's start and end; CPU time from here to the report
  let sampler: ResourceSampler | undefined;
  let lastSample = 0;
  const cpu0 = process.cpuUsage();
  const children0 = reapedChildrenCpuSeconds();
  const sample = (force = false) => {
    if (!sampler || (!force && Date.now() - lastSample < RSS_SAMPLE_MS)) return;
    lastSample = Date.now();
    try {
      sampler.sample(currentStage);
    } catch (e) {
      log.warn("could not sample the run's resources", { error: (e as Error).message });
      sampler = undefined;
    }
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const startPolling = () => {
    timer = setInterval(() => {
      sample();
      try {
        if (!controller.signal.aborted) {
          const req = readCancelRequest(cancelFile);
          if (req) {
            log.warn('cancel requested: the run stops at its next check', { ...req });
            controller.abort(cancelled(req));
          }
        }
      } catch (e) {
        log.warn('could not check for a cancel request', { error: (e as Error).message });
      }
      beat();
    }, opts.cancelPollMs ?? CANCEL_POLL_MS);
    timer.unref?.();
  };
  const stopPolling = () => clearInterval(timer);

  // a signal (or any exit) before the run finishes: record it (interrupted, cancelled when the run has a cancel request,
  // or the status a finish in progress set) and release its lock, which withDirLock no longer can once the process
  // exits. Synchronous: nothing awaited here runs. The exit hooks (frame manifests) run first (run-signals.ts). When the
  // record lock stays held, the run's journal carries its entry whole, so the next load records it as it ended
  const unwatch = onInterruption((why) => {
    if (ended) return;
    ended = true;
    stopPolling();
    const at = new Date().toISOString();
    const end = interruptionEnd(why, readCancelRequest(cancelFile));
    if (entry.status === 'running') {
      const reason = withoutLocalPaths(end.reason);
      transitionRun(entry, end.status, reason, { at });
      Object.assign(entry, { finishedAt: at, error: reason, ...(end.cancel ? { cancel: { ...end.cancel } } : {}) });
      // the stage in flight ends with the run, as a stage an abort stops does (stage() below): never left running
      if (currentStage && entry.stages[currentStage]?.status === 'running')
        entry.stages[currentStage] = { status: 'failed', seconds: (Date.now() - stageStartedAt) / 1000, detail: headAndTail(reason, 500) };
    }
    // progress.json says how the run ended (its last heartbeat said running); the render stage's exit hook has
    // recorded its jobs (run-signals.ts runs the hooks first)
    currentStage = null;
    beat(true);
    try {
      recordRunEndSync(
        projectId,
        runId,
        { status: entry.status === 'cancelled' ? 'cancelled' : 'interrupted', reason: entry.error ?? withoutLocalPaths(end.reason), at: entry.finishedAt ?? at, entry: structuredClone(entry) },
        putEntry,
      );
    } finally {
      if (dirLockHolder(dirs.base)?.token === lock.token) fs.rmSync(path.join(dirs.base, DIR_LOCK_FILE), { force: true });
    }
  });

  // the run is recorded and its signal handler installed: whoever started it hears its id now (the queue links its job
  // to the run; a job cancelled meanwhile gets the run's cancel request, found at the first check)
  try {
    await opts.onStart?.(runId);
  } catch (e) {
    log.warn('could not report the start of the run', { error: (e as Error).message });
  }

  /** End the run (in memory; written once, below): the transition, checked; a completion without evidence ends failed. */
  const settle = (status: RunStatus, reason: string, extra: Partial<HistoryEntry> = {}): RunResult['status'] => {
    // the signal handler has recorded the run's end already (the process exits; only a stubbed exit gets here): it stands
    if (entry.status !== 'running') return entry.status as RunResult['status'];
    Object.assign(entry, extra);
    const t = transitionRun(entry, status, reason, { required: REQUIRED_EVIDENCE });
    entry.finishedAt = t.at;
    if (t.to !== status) {
      entry.error = t.reason;
      log.error(`the run cannot end ${status}: ${t.reason}`);
    }
    return t.to as RunResult['status'];
  };
  const stage = async <T>(name: StageName, fn: () => Promise<T>, attempts = 1, detailOf?: (result: T) => string | undefined): Promise<T> => {
    checkpoint();
    const t0 = Date.now();
    log.info(`▶ ${name}`);
    currentStage = name;
    stageStartedAt = t0;
    entry.stages[name] = { status: 'running' };
    beat(true);
    sample(true);
    try {
      // an aborted run never starts another attempt: the check before each attempt throws a permanent error, and a full
      // disk is never retried (DiskFullError): the next attempt would fill it again
      const r = await withRetries(
        async () => {
          checkpoint();
          try {
            return await fn();
          } catch (e) {
            throw permanentIfDiskFull(e);
          }
        },
        { attempts, onRetry: (a, e) => log.warn(`stage ${name} attempt ${a} failed — retrying`, { error: e.message.slice(0, 500) }) },
      );
      const detail = detailOf?.(r);
      sample(true);
      entry.stages[name] = { status: 'done', seconds: (Date.now() - t0) / 1000, ...(detail ? { detail } : {}) };
      state.stages[name] = { status: 'done', at: new Date().toISOString(), ...(detail ? { detail } : {}) };
      saveState(state);
      return r;
    } catch (e) {
      sample(true);
      const msg = (e as Error).message;
      // production.json is committed: tool messages there name no local directory (state.json and the log keep them)
      entry.stages[name] = { status: 'failed', seconds: (Date.now() - t0) / 1000, detail: headAndTail(withoutLocalPaths(msg), 500) };
      state.stages[name] = { status: 'failed', at: new Date().toISOString(), detail: msg.slice(0, 500) };
      saveState(state);
      log.error(`stage ${name} failed`, { error: msg.slice(0, 2000) });
      throw e;
    }
  };
  const stopHere = (name: StageName) => opts.stopAfter === name;
  const result = (status: RunResult['status'], more: Partial<RunResult> = {}): RunResult => ({ status, runId, logFile, ...more });
  const stopped = (after: StageName): RunResult => result(settle('stopped', opts.only ? `render --shot ${opts.only.join(',')}: stopped after ${after}` : `--stop-after ${after}`));
  /**
   * runs/<runId>/render-report.json (ADR-043): written before the film is registered (the version keeps a copy) and
   * again when the run ends. Evidence only: a report that cannot be written is logged and the run goes on; the error
   * is returned (the version needs the report: ADR-042).
   */
  const writeReport = (ended: boolean): Error | undefined => {
    if (!ctx) return undefined;
    try {
      sample(true);
      const { jobs, events } = readRunJournal(ctx);
      const cpu = process.cpuUsage(cpu0);
      const children = reapedChildrenCpuSeconds();
      let config: unknown = null;
      try {
        config = loadRenderConfig();
      } catch (e) {
        config = { error: (e as Error).message.slice(0, 300) };
      }
      const only = opts.only ? new Set(opts.only) : undefined;
      // the composed film's size: before register the record has no output yet (the version keeps that copy)
      let filmBytes: number | undefined;
      try {
        if (ctx.finalFile) filmBytes = fs.statSync(ctx.finalFile).size;
      } catch {
        // not composed (yet)
      }
      writeRenderReport(
        ctx,
        buildRenderReport({
          projectId,
          runId,
          quality: opts.quality,
          ended,
          entry,
          shots: timeline.shots.filter((s) => !only || only.has(s.id)).map((s) => ({ id: s.id, frames: s.renderFrames })),
          states: state.shots[opts.quality] ?? {},
          renderStats: ctx.renderStats,
          jobs,
          events,
          config,
          filmFrames: timeline.totalFrames,
          ...(filmBytes !== undefined ? { filmBytes } : {}),
          resources: sampler?.summary() ?? null,
          cpu: { userSeconds: cpu.user / 1e6, systemSeconds: cpu.system / 1e6, childrenSeconds: children !== null && children0 !== null ? children - children0 : null },
        }),
      );
      return undefined;
    } catch (e) {
      log.warn('could not write the render report (evidence only; the run goes on)', { error: (e as Error).message.slice(0, 300) });
      return e as Error;
    }
  };

  let res: RunResult;
  try {
    const c: RunContext = {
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
      signal: controller.signal,
      // inside the try: a journal that cannot be opened fails the run like any stage, and is recorded so
      journal: openJournal(projectId, runId),
      renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
    };
    ctx = c;
    // the run's render configuration, resolved once before any work (ADR-042): its hash is in the run's record, the file
    // in the run's journal (the version directory keeps a copy; the register stage writes it again if it is lost)
    c.renderConfig = resolveRenderConfig(spec, opts, { render: loadRenderConfig() });
    entry.renderConfig = renderConfigRef(c.renderConfig);
    noteDowngrades(c);
    try {
      writeRenderConfig(c, c.renderConfig);
    } catch (e) {
      log.warn('could not write the render configuration to the run journal (the register stage writes it again)', { error: (e as Error).message.slice(0, 300) });
    }
    try {
      sampler = resourceSampler(dirs.base);
    } catch (e) {
      log.warn("could not sample the run's resources", { error: (e as Error).message });
    }
    startPolling();
    beat(true);
    res = await (async (): Promise<RunResult> => {
      const validate = () =>
        stage('validate', async () => {
          await validateStage(c);
          // what only a run at this quality may not have (a final film is never upscaled)
          assertValidAtQuality(c);
        });
      await validate();
      if (stopHere('validate')) return stopped('validate');

      // script approval gate
      await stage('script-approval', () => scriptApprovalStage(c));

      // dependency checks before rendering
      const preflight = () => stage('preflight', () => preflightStage(c), 1, preflightDetail);
      await preflight();
      if (stopHere('preflight')) return stopped('preflight');

      // generated bodies, made and measured before anything is drawn: the spec was checked on an estimated foot when one
      // had none, so it is checked again on the measured foot (a walk the drawn legs cannot make stops the run here)
      if (spec.cast.some((m) => m.body)) {
        const { measured } = await stage('bodies', () => bodiesStage(c), 1, bodiesDetail);
        if (measured.length) {
          await validate();
          await preflight();
        }
      }

      // render runtime
      const runtimeHash = await stage('runtime', () => runtimeStage(c));
      entry.engine = engineVersion(runtimeHash);

      // framing preflight (no rendering)
      if (!opts.only) await stage('framing', () => framingStage(c));

      // render
      await stage('render', () => renderStage(c));
      // what the render used that is not what was asked for (a fallback backend, a skipped identity model)
      noteDowngrades(c);
      if (stopHere('render')) return stopped('render');

      // audio
      writeTiming(projectId, opts.quality, c.renderStats, state.shots[opts.quality] ?? {}, entry);
      if (opts.only) throw new PermanentError('--shot renders only some shots; it must stop after the render stage');
      await stage('audio', () => audioStage(c), 2);
      noteNarration(c);

      // captions & graphics
      await stage('captions', () => captionsStage(c), 2);

      // compose
      c.finalFile = finalFileOf(c);
      const finalFile = c.finalFile;
      await stage('compose', () => composeStage(c), 2);

      // QC
      const report = await stage('qc', () => qcStage(c));

      writeTiming(projectId, opts.quality, c.renderStats, state.shots[opts.quality] ?? {}, entry);
      // the render report so far: the version registered next keeps a copy, and the register stage refuses a run
      // without one (ADR-042). A full disk that stopped it interrupts the run as anywhere else (resumable once space is
      // freed), where the register stage would end it failed for a missing report
      const reportError = writeReport(false);
      if (reportError && isDiskFull(reportError)) throw permanentIfDiskFull(reportError);
      // register the film (the record of its file; a draft's own copy)
      const output = await stage('register', () => registerStage(c));
      if (report.status === 'fail') {
        return result(settle('failed', 'quality control failed', { qc: report.status, production: report.production, output, error: 'quality control failed' }), { finalFile, report });
      }
      // film approval gate (human)
      if (report.production.state === 'blocked') log.warn('film is technically valid but BLOCKED from production readiness', { blockers: report.production.blockers });
      else log.info('film passed QC and is ready for review — awaiting manual approval', { file: finalFile, qc: report.status });
      if (opts.quality !== 'final') {
        // a draft or preview is for review only: it can never be approved, so nothing awaits approval
        entry.stages['film-approval'] = { status: 'not-applicable', detail: `${opts.quality} film: for review only; only a final-quality film can be approved` };
        return result(settle('succeeded', `${opts.quality} film registered (QC ${report.status})`, { qc: report.status, production: report.production, output }), { finalFile, report });
      }
      entry.stages['film-approval'] = { status: 'awaiting', detail: `run: npm run fae -- approve ${projectId} film` };
      return result(settle('awaiting-approval', `final film registered (QC ${report.status}); awaits the film approval`, { qc: report.status, production: report.production, output }), {
        finalFile,
        report,
      });
    })();
  } catch (e) {
    const msg = withoutLocalPaths((e as Error).message);
    if (entry.status === 'running') {
      // a cancel request wins over whatever else ended the run: it was the user's intent
      const reason: unknown = controller.signal.reason;
      const req = readCancelRequest(cancelFile) ?? (e instanceof RunAbortedError ? e.cancel : undefined) ?? (reason instanceof RunAbortedError ? reason.cancel : undefined);
      if (req) settle('cancelled', `cancelled by ${req.by}${req.reason ? ` (${req.reason})` : ''}`, { cancel: { ...req }, error: msg.slice(0, 1000) });
      else if (controller.signal.aborted) settle('interrupted', `aborted: ${headAndTail(msg, 500)}`, { error: msg.slice(0, 1000) });
      // a full disk is not the run's fault: interrupted, so that `fae resume` (once space is freed) and the queue pick it up
      else if (isDiskFull(e)) settle('interrupted', diskReason(e, msg), { error: msg.slice(0, 1000) });
      else settle('failed', headAndTail(msg, 500), { error: msg.slice(0, 1000) });
    }
    res = result(entry.status as RunResult['status']);
  }
  stopPolling();
  external?.removeEventListener('abort', forward);
  // the downgrades as the run ended (evidence: a failure to read an outcome never changes how the run ended)
  if (ctx)
    try {
      noteDowngrades(ctx);
    } catch (e) {
      log.warn("could not collect the run's downgrades", { error: (e as Error).message.slice(0, 300) });
    }
  writeReport(true);
  currentStage = null;
  beat(true);
  try {
    await updateRecords(projectId, putEntry);
    ended = true;
  } catch (e) {
    // the run's outcome stands: only its record could not be written (the entry stays running until a later run
    // finds this one ended), so the error goes to the caller and never turns the outcome into a failure
    throw new RunRecordError(`the run ended ${entry.status}, but its record could not be written: ${(e as Error).message}`, { cause: e });
  } finally {
    unwatch();
    await log.close();
  }
  return res;
}
