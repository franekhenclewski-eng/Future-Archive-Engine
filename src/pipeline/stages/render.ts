/**
 * The render stage: which shots are up to date (cached and verified), and the job graph that renders the others
 * (jobs.ts: one job per shot, longest first), run by the scheduler (scheduler.ts) on the run's browser sessions (one
 * per chromium slot, reused across shots, a fresh one after a failed attempt) and the one Blender slot. What the jobs
 * do is recorded as evidence in output/<id>/runs/<runId>/ (jobs.json, events.jsonl, progress.json).
 *
 * Resources (ADR-043, docs/production/adr/ADR-043-resources-retention.md): the planner sees each shot's kept frames
 * (resources.ts keptFrameInspector: what a resume would reuse, what is stale), a job that keeps frames is admitted only
 * when they fit on the disk beside the reserve (config/render.json frames.reserveMB) and what the jobs in flight still
 * write, else the run ends interrupted (`disk: need X, free Y`); a full disk during a job is never retried
 * (DiskFullError); the resident memory of the run's processes is sampled every 2 s (each job's peak, the stage's peak).
 *
 * Backends (ADR-046, docs/production/adr/ADR-046-render-backend-interface.md): the stage names none. What a shot's
 * backend adds to its key, whether it draws the shared identity models, whether it keeps its frames and what its jobs
 * hold come from the registry (`deps.backends`, default RENDER_BACKENDS), which the shot render uses as well.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { headAndTail, outDir } from '../../core/paths.js';
import { registerSyncExitHook } from '../../core/exit-hooks.js';
import { RuntimeSession } from '../../engines/render/host/index.js';
import { WORKER_MEMORY_MB, type QualityName, type QualityProfile } from '../../engines/render/index.js';
import type { Logger } from '../../core/logger.js';
import type { ProductionSpec } from '../../core/schema.js';
import { planBackends, type BackendPlan } from '../backends.js';
import { shotModels } from '../identity-models.js';
import { prepareCharacters, type CharacterPreparation, type CharacterPreparationOptions } from '../character-production.js';
import { PermanentError, availableMemoryMB, planWorkers, verifyShotFile, visualShotKey } from '../cache.js';
import { saveState, shotFile, type ShotState } from '../state.js';
import { assertFrameOptionsAvailable, feetToMeasure, frameModeFor, framePolicy, measureFinishedShot, renderOneShot, type SerialSlot } from '../shot-render.js';
import { RENDER_BACKENDS, backendOf, fallbackBackend } from '../render-backends/index.js';
import { unfinishedDifference } from '../render-backends/open-nondeterminism.js';
import type { RenderBackend } from '../render-backends/types.js';
import { diskCheck, freeBytes, keptFrameInspector, renderJobDiskBytes, shortFact, treeRssMB, type KeptFrameSet } from '../resources.js';
import { loadBenchmarks, type RenderBenchmarks } from '../estimate.js';
import { loadRenderConfig } from '../../core/config.js';
import { needs, type FrameInspectionSummary, type InspectFrames, type RenderStats, type RunContext } from '../run-context.js';
import type { HistoryEntry } from '../production.js';
import { PROGRESS_INTERVAL_MS, appendEvent, writeProgress, writeRunFile, type JournalRun } from '../journal.js';
import { cachedCandidates, isTerminalJobState, jobCounts, planJobs, runShots, transitionJob, type Job, type JobGraph } from '../jobs.js';
import { SessionPool, runJobs, type DiskAdmission, type ExecutorContext, type FailurePolicy, type GraphResult, type SchedulerEvent } from '../scheduler.js';

/**
 * How often a shot of the fallback backend (Three.js) is tried at most before the run gives it up (each failed attempt
 * reopens the browser session): its `job.retry` in the registry.
 */
export const SHOT_ATTEMPTS = fallbackBackend().job.retry.attempts;

/** What the render stage leaves to the outside world; tests replace them with fakes (no browser, no Blender, no ffprobe). */
export interface RenderStageDeps {
  /** the backend of every shot, decided against `registry` (the stage passes `backends`, so a plan names only its backends) */
  planBackends: (spec: ProductionSpec, quality: QualityName, log: Logger, registry: readonly RenderBackend[]) => Promise<BackendPlan>;
  openSession: (quality: QualityProfile, log: Logger) => Promise<RuntimeSession>;
  renderShot: typeof renderOneShot;
  /** the feet of a cached shot without a current measurement (feetToMeasure) */
  measureShot: typeof measureFinishedShot;
  verifyShot: typeof verifyShotFile;
  /** memory this process may still use (MB) */
  memory: () => number;
  cpus: () => number;
  /** free bytes on the file system of a directory (null: cannot be read; the disk check then admits) */
  freeBytes: (dir: string) => number | null;
  /** the resident memory of the run's processes now (MB), sampled every 2 s; null: not readable here */
  rss: () => number | null;
  /** the measured frame sizes (config/render-benchmarks.json); undefined: the bounds are used */
  bench: () => RenderBenchmarks | undefined;
  /** the planner's view of kept frames; default: the shot's frame folder (resources.ts keptFrameInspector) */
  inspect?: InspectFrames;
  /** the render backends the stage plans with (handed to `planBackends`) and looks a plan's names up in (default RENDER_BACKENDS) */
  backends: readonly RenderBackend[];
  /**
   * every cast member of the run through the character production contract (src/pipeline/character-production.ts):
   * refusals first, then the generated bodies and the shared identity models; called once per stage
   */
  prepareCharacters: (spec: ProductionSpec, opts: CharacterPreparationOptions) => Promise<CharacterPreparation>;
}

const DEFAULT_DEPS: RenderStageDeps = {
  planBackends: (spec, quality, log, registry) => planBackends(spec, quality, log, process.env, registry),
  openSession: (quality, log) => RuntimeSession.open(quality, log),
  renderShot: renderOneShot,
  measureShot: measureFinishedShot,
  verifyShot: verifyShotFile,
  memory: availableMemoryMB,
  cpus: () => os.cpus().length,
  freeBytes,
  rss: () => treeRssMB(),
  bench: () => {
    try {
      return loadBenchmarks();
    } catch {
      return undefined;
    }
  },
  backends: RENDER_BACKENDS,
  prepareCharacters,
};

/** What the planner saw of a shot's kept frames (jobs.json `frames`, the render report). */
export interface PlannedFrames {
  /** frames kept in the folder (recorded) */
  kept: number;
  /** frames a resume reuses */
  reusable: number;
  /** kept frames the render discards: stale, or a partial Three.js set on a tier that is not resume-capable */
  discard: number;
  reason?: string;
  /** recorded inputs that could not be re-checked at plan time */
  unchecked?: string[];
}

/** What the planner saw of one shot's kept set, as recorded (null when nothing is kept). */
export function plannedFrames(set: KeptFrameSet | null, summary: FrameInspectionSummary | null): PlannedFrames | null {
  if (!set?.inspection.manifest || set.inspection.released) return null;
  const kept = set.inspection.recorded;
  if (!summary) return { kept, reusable: 0, discard: 0, reason: 'not used by this run' };
  if (summary.stale) return { kept, reusable: 0, discard: kept, reason: `stale: ${set.stale.map((d) => `${d.fact} ${shortFact(d.was)} → ${shortFact(d.now)}`).join('; ')}` };
  const discard = Math.max(0, kept - summary.reusable);
  return {
    kept,
    reusable: summary.reusable,
    discard,
    ...(discard && summary.reusable === 0 && set.inspection.reusable > 0 ? { reason: `${set.quality} is not resume-capable for ${set.backend}: rendered again from frame 0` } : {}),
    ...(set.unchecked.length ? { unchecked: set.unchecked } : {}),
  };
}

/** The render stage's failure policy: the jobs in flight finish, no new shot starts, nothing is retried (ADR-036). */
const FAILURE_POLICY: FailurePolicy = 'drain';

/** The scheduler grants a Cycles job the Blender slot before it starts, so inside the job the Blender work runs at once. */
const HELD_BLENDER_SLOT: SerialSlot = (run) => run();

/** The run asked to be cancelled (`fae cancel` writes runs/<runId>/cancel.request): an abort ends jobs cancelled, not interrupted. */
export function cancelRequested(run: JournalRun): boolean {
  return fs.existsSync(path.join(run.journal.dir, 'cancel.request'));
}

export interface ShotWorkerOptions {
  /** once aborted, no worker starts another shot */
  signal?: AbortSignal;
  /** called for every worker once no worker renders any more (closes its browser session) */
  onWorkerEnd?: (w: number) => Promise<void> | void;
}

/**
 * Render `ids` (in that order) on `workers` workers, through the scheduler: each takes the next shot when it is free;
 * `renderOne` retries on its own (each job is tried once). After a shot fails, or the signal aborts, no worker takes
 * another shot; every render in flight still settles, and only then does this fail: with the shot's own error when one
 * shot failed, with an AggregateError naming every failed shot when several did, or with the abort reason. The render
 * stage itself plans and runs its jobs directly (renderStage); this keeps the simpler contract for a list of shots.
 */
export async function runShotWorkers(ids: readonly string[], workers: number, renderOne: (id: string, w: number) => Promise<void>, opts: ShotWorkerOptions = {}): Promise<void> {
  const n = Math.max(1, workers);
  const graph: JobGraph = { runId: 'shot-workers', jobs: {}, order: [] };
  for (const id of ids) {
    if (graph.jobs[id]) throw new Error(`runShotWorkers: shot ${id} is listed twice`);
    graph.jobs[id] = { id, kind: 'render-frames', shot: id, deps: [], slots: { chromium: 1 }, retry: { attempts: 1, backoffMs: 0 }, state: 'pending', attempts: 0 };
    graph.order.push(id);
  }
  const r = await runJobs(graph, { 'render-frames': (job, x) => renderOne(job.shot!, x.grant.chromium!) }, { slots: { chromium: n }, signal: opts.signal, failurePolicy: 'drain' });
  const errors = r.failures.map((f) => f.error);
  for (let w = 0; w < n; w++) {
    try {
      await opts.onWorkerEnd?.(w);
    } catch (e) {
      errors.push(e as Error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, `${errors.length} shots failed: ${errors.map((e) => e.message).join(' | ')}`);
  if (r.aborted) throw r.abortReason instanceof Error ? r.abortReason : new Error('the render was aborted');
}

/** The error a failed render job fails the stage with: a PermanentError as it was thrown, else the shot and its attempts. */
function shotError(job: Job, error: Error, attempts: number): Error {
  if (error instanceof PermanentError) return error;
  return new Error(`shot ${job.shot} failed after ${attempts} attempts: ${error.message}`);
}

/** The stage's outcome: one failure as itself, several as an AggregateError, else the abort reason; undefined when done. */
export function renderStageError(r: GraphResult): Error | undefined {
  const errors = r.failures.map((f) => shotError(r.graph.jobs[f.job], f.error, f.attempts));
  if (errors.length === 1) return errors[0];
  if (errors.length > 1) return new AggregateError(errors, `${errors.length} shots failed: ${errors.map((e) => e.message).join(' | ')}`);
  if (r.aborted) return r.abortReason instanceof Error ? r.abortReason : new Error('the render was aborted');
  if (r.status !== 'done') return new Error(`the render ended ${r.status}`);
  return undefined;
}

/**
 * Render every shot of the run that is not up to date. Returns the shot files of the run (by shot id order).
 * `overrides` replace what the stage uses of the outside world (tests).
 */
export async function renderStage(ctx: RunContext, overrides: Partial<RenderStageDeps> = {}): Promise<string[]> {
  const deps: RenderStageDeps = { ...DEFAULT_DEPS, ...overrides };
  assertFrameOptionsAvailable(ctx.opts);
  const { spec, opts, log, dirs, timeline, quality, state } = ctx;
  const runtimeHash = needs(ctx.runtimeHash, 'the runtime hash');
  const renderStats = ctx.renderStats;
  const backends = await deps.planBackends(spec, opts.quality, log, deps.backends);
  ctx.backends = backends;
  const backendOfShot = (id: string) => backendOf(backends.shots[id].backend, deps.backends);
  // the characters of the run, in one call (ADR-045): what the validator's cast checks and the rig check refuse stops
  // the run first; then, with the same functions in the same order as before, the generated bodies (cast[].body)
  // before any Blender build needs them (a body the gates refused stops the run) and the shared cinematic models for
  // the shots of a backend that draws them (Three.js; feature flag; off = procedural characters, unchanged keys). Its
  // error is the stage's, unchanged; its record is the run's characters.json (evidence)
  const prep = await deps.prepareCharacters(spec, { quality: opts.quality, backends, only: opts.only, log, drawsModels: (id) => backendOfShot(id).models, signal: ctx.signal });
  ctx.characters = prep;
  // a journal that cannot be written is said once per stage (here, or by the job journal below)
  let journalWarned = false;
  try {
    writeRunFile(ctx, 'characters.json', prep.record);
  } catch (e) {
    journalWarned = true;
    log.warn('could not write the run journal (it is evidence only; the render goes on)', { file: 'characters.json', error: (e as Error).message.slice(0, 300) });
  }
  const models = prep.models;
  const modelsOf = (id: string) => (backendOfShot(id).models ? shotModels(spec, id, models) : undefined);
  // what the shot's backend adds to its key (Three.js: its models, if any; Cycles: its salt)
  const keyOf = (id: string) =>
    visualShotKey(spec, id, runtimeHash, opts.quality, backendOfShot(id).keySalt(backends.shots[id], { shot: spec.shots.find((s) => s.id === id)!, look: spec.look, models: modelsOf(id) }));
  const qShots = (state.shots[opts.quality] ??= {});
  const shots = runShots({ spec, timeline, backends }, opts);
  const files = shots.map((id) => shotFile(dirs.shots, opts.quality, id));
  const keys = Object.fromEntries(shots.map((id) => [id, keyOf(id)]));
  const source = { spec, timeline, backends, opts, keys, shotStates: qShots };
  // a shot recorded with its current key is reused only when its file still verifies (exists, decodes, frames, size, sha256)
  const verified: Record<string, string | null> = {};
  for (const id of cachedCandidates(source)) {
    const frames = timeline.shots.find((t) => t.id === id)!.renderFrames;
    // a later render of it, which ended unfinished, found frames that draw differently: the older file would hide that
    const differs = unfinishedDifference(state, opts.quality, id, keys[id]);
    const problem = differs
      ? `frame(s) ${differs.join(', ')} drew differently in a render that did not finish`
      : await deps.verifyShot(shotFile(dirs.shots, opts.quality, id), { frames, width: quality.width, height: quality.height, sha256: qShots[id]!.sha256 });
    verified[id] = problem;
    if (problem) log.warn('cached shot is unusable — re-rendering', { shot: id, problem });
    else log.info('shot up to date (cached, verified)', { shot: id });
  }
  // the kept frames of each shot (ADR-037): what a resume reuses, what is stale (evidence: the shot render decides by key)
  const policy = framePolicy();
  // whether a backend whose frames are configurable keeps them in this run (--frames, the tier's config, a frame range)
  const configurableKept = frameModeFor(opts, 'configurable', policy.persist) === 'png';
  const planned: Record<string, PlannedFrames> = {};
  const inspect: InspectFrames =
    deps.inspect ??
    keptFrameInspector(ctx.projectId, spec, {
      threejsKept: configurableKept,
      runtimeHash,
      shotKeys: keys,
      capable: policy.capable,
      hash: false,
      onInspect: (shot, set, summary) => {
        const p = plannedFrames(set, summary);
        if (p) planned[shot] = p;
      },
    });
  const graph = planJobs({
    runId: ctx.runId,
    ...source,
    verified,
    inspect,
    size: { width: quality.width, height: quality.height },
    needsOf: (name) => backendOf(name, deps.backends).job,
  });
  for (const [shot, p] of Object.entries(planned)) if (p.discard) log.info('kept frames the render discards', { shot, ...p });
  // what each job writes that the disk check admits: the frames it keeps and has still to render (ADR-043)
  const bench = deps.bench();
  const cfg = loadRenderConfig();
  for (const id of graph.order) {
    const j = graph.jobs[id];
    if (j.state === 'done') continue;
    const backend = backends.shots[j.shot!].backend;
    const toRender = j.frames ? j.frames[1] - j.frames[0] : (j.progress?.total ?? 0) - (j.progress?.reused ?? 0);
    const kept = frameModeFor(opts, backendOfShot(j.shot!).frames, policy.persist) === 'png';
    const bytes = renderJobDiskBytes({ spec, quality: opts.quality, backend, kept, frames: toRender, bench, cfg });
    if (bytes > 0) j.slots.diskBytes = bytes;
  }
  const disk = (bytes: number, inFlight: number): DiskAdmission => {
    const d = diskCheck({ dir: dirs.base, bytes, inFlight, reserveMB: cfg.frames.reserveMB, free: deps.freeBytes });
    if (!d.ok) log.error('a render job does not fit on the disk: the run stops (interrupted, disk)', { need: d.need, free: d.free, detail: d.detail });
    return { ok: d.ok, detail: d.detail };
  };
  const jobOf = new Map(graph.order.map((id) => [graph.jobs[id].shot!, graph.jobs[id]]));
  const pending = graph.order.filter((id) => graph.jobs[id].state !== 'done').map((id) => graph.jobs[id].shot!);
  const plan = planWorkers({ requested: opts.workers, cpus: deps.cpus(), availableMB: deps.memory(), perWorkerMB: WORKER_MEMORY_MB[opts.quality], pending: pending.length });
  const workers = plan.workers;
  if (plan.limitedBy === 'memory') log.warn('render workers limited by available memory', { ...plan, perWorkerMB: WORKER_MEMORY_MB[opts.quality] });
  renderStats.cached = shots.filter((id) => jobOf.get(id)?.cached);
  renderStats.workers = workers;
  renderStats.limitedBy = plan.limitedBy;
  const frameCount = (id: string) => timeline.shots.find((s) => s.id === id)!.renderFrames;
  const totalFrames = pending.reduce((n, id) => n + frameCount(id), 0);
  // the frames the plan found kept by an earlier run: done before this run renders anything, and never reported through
  // onFrame (a backend reports the frames it renders), so they are counted here
  const reusedOf = new Map(pending.map((id) => [id, Math.min(frameCount(id), jobOf.get(id)?.progress?.reused ?? 0)]));
  const reusedFrames = [...reusedOf.values()].reduce((a, b) => a + b, 0);
  log.info('rendering shots', { pending, workers, quality: opts.quality, totalFrames, ...(reusedFrames ? { reusedFrames } : {}) });

  const t0 = Date.now();
  // frames of the run done (kept or rendered), and those rendered by this run (the ETA's rate)
  let framesDone = reusedFrames;
  let framesRendered = 0;
  // the frames of each shot counted in framesDone: a retry renders a failed attempt's frames again (Three.js), or keeps
  // the frames its failed attempt recorded and reports only the ones it renders (a Cycles resume); each frame counts
  // once, so framesDone ends at totalFrames and never passes it
  const counted = new Map<string, Set<number>>();
  const logs: Logger[] = [];
  const workerLog = (slot: number) => (logs[slot] ??= log.child(`render${slot}`));
  const pool = new SessionPool((slot) => deps.openSession(quality, workerLog(slot)));
  const run: JournalRun = { projectId: ctx.projectId, runId: ctx.runId, journal: ctx.journal };
  const slots = { chromium: workers, blender: 1, ffmpeg: 1 };
  const journal = renderJournal(ctx, run, graph, { t0, slots, pool, planned, reserveMB: cfg.frames.reserveMB, warned: journalWarned });

  const renderFrames = async (job: Readonly<Job>, x: ExecutorContext) => {
    const id = job.shot!;
    const slot = x.grant.chromium!;
    const wlog = workerLog(slot);
    const errorsBefore = wlog.errors;
    // an abort (the run's, or the policy's) reaches the browser: closing it ends the render at its next frame
    const dropSession = () => void pool.discard(slot);
    x.signal.addEventListener('abort', dropSession, { once: true });
    let done = 0;
    let st: ShotState;
    try {
      const session = await pool.get(slot);
      // aborted while the browser opened: no render starts on a session that is being closed
      if (x.signal.aborted) throw x.signal.reason instanceof Error ? x.signal.reason : new Error('the render was aborted');
      const seen = counted.get(id) ?? new Set<number>();
      counted.set(id, seen);
      const onFrame = (f: number, total: number) => {
        if (!seen.has(f)) {
          seen.add(f);
          framesRendered++;
          // a shot whose kept frames the backend discarded after all (an input the plan cannot check) renders them:
          // they were counted already
          if (reusedOf.get(id)! + seen.size <= frameCount(id)) framesDone++;
        }
        x.progress(++done, total);
        if (f % 30 === 29 || f === total - 1) {
          const el = (Date.now() - t0) / 1000;
          const eta = (el / framesRendered) * (totalFrames - framesDone);
          wlog.info(`${id} ${f + 1}/${total}`, { overall: `${framesDone}/${totalFrames}`, etaSec: Math.round(eta) });
        }
      };
      // the job's signal, not the run's: the render stops for the run's abort and for the policy's alike
      st = await deps.renderShot({ ...ctx, signal: x.signal }, id, session, backends.shots[id], onFrame, {
        key: job.key!,
        models: modelsOf(id),
        log: wlog,
        blender: HELD_BLENDER_SLOT,
        errorsBefore,
        backends: deps.backends,
      });
    } catch (e) {
      wlog.warn('shot render attempt failed', { shot: id, attempt: x.attempt, error: headAndTail((e as Error).message, 500) });
      await pool.discard(slot);
      throw e;
    } finally {
      x.signal.removeEventListener('abort', dropSession);
    }
    // the shot rendered: record it, outside the attempt. A state that cannot be written fails the shot for good (a
    // PermanentError: rendering it again would not write the state, and its browser has not failed); the run's stats
    // count it only once it is recorded
    qShots[id] = st;
    try {
      saveState(state);
    } catch (e) {
      throw new PermanentError(`shot ${id} rendered, but the run state could not be written: ${(e as Error).message}`, { cause: e });
    }
    renderStats.rendered.push(id);
    renderStats.framesRendered += st.frames;
    wlog.info('shot rendered', { shot: id, frames: st.frames, seconds: Math.round(st.seconds), msPerFrame: Math.round(st.msPerFrame) });
  };

  /**
   * Cached shots whose foot contact QC could not judge (feetToMeasure): measured after the renders, one after another,
   * without rendering them. A shot that cannot be measured keeps its file and stays without a record: QC says so, and
   * the next run tries again.
   */
  const measureCached = async () => {
    for (const id of renderStats.cached) {
      const st = qShots[id];
      if (!feetToMeasure(spec, id, st, backends.shots[id], deps.backends)) continue;
      ctx.signal?.throwIfAborted();
      const wlog = workerLog(0);
      wlog.info('measuring the foot contact of a cached shot', { shot: id, record: st!.footContact ? `metrics ${st!.footContact.version}` : 'none' });
      const dropSession = () => void pool.discard(0);
      ctx.signal?.addEventListener('abort', dropSession, { once: true });
      try {
        const session = backendOfShot(id).feetFromKept ? undefined : await pool.get(0);
        const footContact = await deps.measureShot(ctx, id, session, backends.shots[id], { key: keys[id], models: modelsOf(id), log: wlog, backends: deps.backends });
        if (!footContact) continue;
        qShots[id] = { ...st!, footContact };
        saveState(state);
      } catch (e) {
        ctx.signal?.throwIfAborted();
        wlog.warn('the foot contact of a cached shot was not measured', { shot: id, error: headAndTail((e as Error).message, 300) });
        await pool.discard(0);
      } finally {
        ctx.signal?.removeEventListener('abort', dropSession);
      }
    }
  };

  let result: GraphResult;
  // a signal (or an exit) while the jobs run ends the process before the scheduler sees the abort: the journal records
  // how its jobs ended all the same (run-signals.ts runs this hook before it records the run)
  const unhook = registerSyncExitHook((why) => journal.abandoned(cancelRequested(run), why));
  try {
    journal.planned();
    result = await runJobs(
      graph,
      { 'render-frames': renderFrames },
      { slots, memory: deps.memory, disk, rss: deps.rss, signal: ctx.signal, isCancel: () => cancelRequested(run), failurePolicy: FAILURE_POLICY, onEvent: journal.onEvent },
    );
    if (result.status === 'done') await measureCached();
  } finally {
    unhook();
    await pool.closeAll();
  }
  for (const e of [...pool.closeErrors, ...result.listenerErrors]) log.warn('render stage: a browser session or the run journal reported an error', { error: e.message.slice(0, 300) });
  journal.settled(result.peakRssMB);
  renderStats.seconds = (Date.now() - t0) / 1000;
  const failure = renderStageError(result);
  if (failure) throw failure;
  ctx.shotFiles = files;
  return files;
}

/**
 * What the render stage records while its jobs run (evidence for a person and for `fae status`, never authority):
 * runs/<runId>/jobs.json (the graph, rewritten at every transition), events.jsonl (one line per transition) and
 * progress.json (at every transition, and at most every 2 s while frames come in). A write that fails is logged once and
 * the render goes on. Also closes a browser session once no job will need its slot again (as a worker without shots did).
 */
function renderJournal(
  ctx: RunContext,
  run: JournalRun,
  graph: JobGraph,
  o: { t0: number; slots: Record<string, number>; pool: SessionPool<RuntimeSession>; planned: Record<string, PlannedFrames>; reserveMB: number; warned?: boolean },
) {
  const log = ctx.log;
  // already said by the stage (characters.json): not again
  let warned = o.warned ?? false;
  let peakRssMB: number | undefined;
  const attemptStart = new Map<string, number>();
  const safe = (what: string, write: () => void) => {
    try {
      write();
    } catch (e) {
      if (warned) return;
      warned = true;
      log.warn('could not write the run journal (it is evidence only; the render goes on)', { file: what, error: (e as Error).message.slice(0, 300) });
    }
  };
  const writeJobs = (g: JobGraph = graph) =>
    safe('jobs.json', () =>
      writeRunFile(run, 'jobs.json', {
        schema: 'fae.jobs/1',
        runId: g.runId,
        stage: 'render',
        failurePolicy: FAILURE_POLICY,
        slots: o.slots,
        order: g.order,
        jobs: g.jobs,
        // ADR-043: the kept frames the plan found, the disk reserve the admission kept, the stage's peak resident memory
        frames: o.planned,
        disk: { reserveMB: o.reserveMB },
        ...(peakRssMB !== undefined ? { peakRssMB } : {}),
      }),
    );
  // the stage's own clock, not the journal's: the run's heartbeat writes progress.json every 2 s, and on the shared
  // clock no frame would ever be written between two heartbeats
  let lastWrite = 0;
  const progress = (force: boolean, g: JobGraph = graph) =>
    safe('progress.json', () => {
      if (!force && Date.now() - lastWrite < PROGRESS_INTERVAL_MS) return;
      // another writer's fields (the run's heartbeat) are kept; the render stage's own are replaced
      const { at: _at, ...kept } = readJson(path.join(run.journal.dir, 'progress.json'));
      writeProgress(run, { ...kept, ...renderProgress(ctx, g, o.t0, attemptStart) }, { force: true });
      lastWrite = Date.now();
    });
  const needsChromiumLater = () =>
    graph.order.some((id) => {
      const j = graph.jobs[id];
      return j.slots.chromium !== undefined && (j.state === 'pending' || j.state === 'ready' || j.state === 'retry-wait');
    });
  return {
    planned() {
      writeJobs();
      for (const id of graph.order) if (graph.jobs[id].cached) safe('events.jsonl', () => appendEvent(run, { type: 'job', job: id, from: 'pending', to: 'done', event: 'cached' }));
      progress(true);
    },
    onEvent(e: SchedulerEvent) {
      if (e.type === 'progress') return progress(false);
      if (e.type === 'memory') {
        const data = { job: e.job.id, needMB: e.needMB, availableMB: e.availableMB, reserveMB: e.reserveMB };
        if (e.admitted) log.warn('a render job starts with less memory than it needs (nothing else is running)', data);
        else log.info('a render job waits for memory', data);
        safe('events.jsonl', () => appendEvent(run, { type: 'memory', admitted: e.admitted, ...data }));
        return;
      }
      const j = e.job;
      if (e.to === 'running') attemptStart.set(j.id, Date.now());
      const failedAttempt = e.to === 'retry-wait' || e.to === 'failed' || ((e.to === 'cancelled' || e.to === 'interrupted') && e.from === 'running');
      safe('events.jsonl', () =>
        appendEvent(run, {
          type: 'job',
          job: j.id,
          from: e.from,
          to: e.to,
          event: e.event,
          attempt: j.attempts,
          ...(e.grant?.chromium !== undefined ? { slot: e.grant.chromium } : {}),
          ...(failedAttempt && j.error ? { error: headAndTail(j.error.message, 500) } : {}),
          ...(isTerminalJobState(e.to) && j.reason ? { reason: j.reason } : {}),
        }),
      );
      writeJobs();
      progress(true);
      // a slot no job will use again gives its browser back now, not at the end of the stage
      if (e.from === 'running' && e.grant?.chromium !== undefined && !needsChromiumLater()) void o.pool.discard(e.grant.chromium);
    },
    settled(peak?: number) {
      peakRssMB = peak;
      writeJobs();
      progress(true);
    },
    /**
     * The process ends while the jobs run (a signal, or an exit: a synchronous exit hook, so nothing awaited runs):
     * record every job that has not ended as the scheduler would have, had the abort reached it (cancelled with a cancel
     * request, else interrupted; a blocked job cancelled), in events.jsonl, jobs.json and progress.json. On a copy of
     * the graph: should the process go on (a stubbed exit), the scheduler still owns the live one.
     */
    abandoned(cancel: boolean, why = 'the process ended') {
      const g = structuredClone(graph);
      const to = cancel ? 'cancelled' : 'interrupted';
      const note = `the run was ${to}: ${why}`;
      const at = new Date().toISOString();
      for (const id of g.order) {
        const j = g.jobs[id];
        if (isTerminalJobState(j.state)) continue;
        const from = j.state;
        const blocked = from === 'blocked';
        const event = blocked ? 'settled' : 'aborted';
        transitionJob(j, blocked ? 'cancelled' : to, event);
        j.reason = blocked ? (j.reason ?? 'blocked') : from === 'running' ? note : from === 'retry-wait' || (from === 'ready' && j.attempts > 0) ? `not retried: ${note}` : `not started: ${note}`;
        if (j.startedAt !== undefined) j.finishedAt = at;
        safe('events.jsonl', () => appendEvent(run, { type: 'job', job: id, from, to: j.state, event, attempt: j.attempts, reason: j.reason }));
      }
      writeJobs(g);
      progress(true, g);
    },
  };
}

function readJson(file: string): Record<string, unknown> {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The render stage's part of progress.json (ADR-036): jobs, frames, shots and an ETA measured in this run. */
export function renderProgress(
  ctx: Pick<RunContext, 'runId' | 'entry'>,
  graph: JobGraph,
  t0: number,
  attemptStart: ReadonlyMap<string, number> = new Map(),
  now = Date.now(),
): Record<string, unknown> {
  const counts = jobCounts(graph);
  const renders = graph.order.map((id) => graph.jobs[id]).filter((j) => j.kind === 'render-frames');
  const live = renders.filter((j) => !j.cached);
  const sum = (f: (j: Job) => number) => live.reduce((n, j) => n + f(j), 0);
  const total = sum((j) => j.progress?.total ?? 0);
  const reused = sum((j) => j.progress?.reused ?? 0);
  const rendered = sum((j) => (j.state === 'done' ? (j.progress?.total ?? 0) - (j.progress?.reused ?? 0) : (j.progress?.done ?? 0)));
  const todo = Math.max(0, total - reused - rendered);
  const seconds = (now - t0) / 1000;
  const shots = Object.fromEntries(
    renders.map((j) => {
      if (j.cached) return [j.shot!, { state: j.state, cached: true }];
      const done = j.progress?.done ?? 0;
      const started = attemptStart.get(j.id);
      const msPerFrame = j.state === 'running' && started !== undefined && done > 0 ? Math.round((now - started) / done) : undefined;
      return [j.shot!, { state: j.state, done, total: j.progress?.total ?? 0, reused: j.progress?.reused ?? 0, attempts: j.attempts, ...(msPerFrame !== undefined ? { msPerFrame } : {}) }];
    }),
  );
  return {
    runId: ctx.runId,
    pid: process.pid,
    ...(ctx.entry.runner?.host ? { host: ctx.entry.runner.host } : {}),
    heartbeatAt: new Date(now).toISOString(),
    stage: 'render',
    jobs: {
      total: counts.total,
      done: counts.done,
      running: counts.running,
      failed: counts.failed,
      cached: counts.cached,
      waiting: counts.pending + counts.ready + counts.retryWait,
      cancelled: counts.cancelled,
      interrupted: counts.interrupted,
    },
    frames: { total, reused, rendered, todo },
    shots,
    etaSec: rendered > 0 ? Math.round((seconds / rendered) * todo) : null,
    etaBasis: rendered > 0 ? `measured this run (${rendered} frames)` : 'no frame rendered yet in this run',
  };
}

/** output/<id>/timing.json: where the time of the last run went (stages, shots, cache). Also kept in the history. */
export function writeTiming(projectId: string, quality: string, render: RenderStats, shots: Record<string, ShotState>, entry: HistoryEntry) {
  const rendered = render.rendered.map((id) => shots[id]).filter(Boolean);
  const msPerFrame = rendered.length
    ? Math.round(
        rendered.reduce((a, s) => a + s.msPerFrame * s.frames, 0) /
          Math.max(
            1,
            rendered.reduce((a, s) => a + s.frames, 0),
          ),
      )
    : null;
  entry.timing = { render: { ...render, msPerFrame } };
  const report = {
    runId: entry.runId,
    quality,
    stages: entry.stages,
    render: { ...render, msPerFrame },
    shots: Object.fromEntries(
      Object.entries(shots).map(([id, s]) => [id, { frames: s.frames, seconds: Math.round(s.seconds), msPerFrame: s.msPerFrame, renderedAt: s.renderedAt, cachedThisRun: render.cached.includes(id) }]),
    ),
    engine: entry.engine,
  };
  const f = path.join(path.dirname(outDir(projectId).state), 'timing.json');
  fs.writeFileSync(f, JSON.stringify(report, null, 2));
}
