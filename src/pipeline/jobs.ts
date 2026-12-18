/**
 * The job model of the render stage (ADR-036): what a run still has to render, as a graph of jobs with dependencies,
 * resource slots, retry rules and a state that changes only along JOB_TRANSITIONS. `planJobs` builds the graph from
 * what the run knows before it renders (it is pure: no disk, no clock); `runJobs` (scheduler.ts) runs it.
 *
 * Jobs are evidence (`output/<id>/runs/<runId>/jobs.json`), never authority: a resumed run plans again from content keys
 * and verified files, and never reads an old jobs.json to decide anything.
 */
import type { RenderBackendName } from '../core/config.js';
import type { QualityName } from '../engines/render/index.js';
import type { BackendJobNeeds } from './render-backends/types.js';
import type { FrameInspectionSummary, FrameRange, InspectFrames } from './run-context.js';
import type { ShotState } from './state.js';

export const JOB_STATES = ['pending', 'ready', 'running', 'retry-wait', 'done', 'failed', 'blocked', 'cancelled', 'interrupted'] as const;
export type JobState = (typeof JOB_STATES)[number];

/** States a job never leaves. */
export const TERMINAL_JOB_STATES: ReadonlySet<JobState> = new Set<JobState>(['done', 'failed', 'cancelled', 'interrupted']);

export function isTerminalJobState(s: JobState): boolean {
  return TERMINAL_JOB_STATES.has(s);
}

/**
 * The kinds of the job model. `planJobs` plans `render-frames` today (one per shot: render, encode and verify, as
 * `renderOneShot` does them); the other kinds are the model's places for the work later packages split out of it.
 */
export type JobKind = 'prepare-characters' | 'prepare-shot' | 'render-frames' | 'encode-shot' | 'verify-shot';

/** Slots with a capacity: a browser session, the one Blender, an ffmpeg encode. */
export const SLOT_KINDS = ['chromium', 'blender', 'ffmpeg'] as const;
export type SlotKind = (typeof SLOT_KINDS)[number];

/**
 * What a job holds while it runs: one unit of each named slot, and the memory and disk it needs beyond what its slots
 * already hold (a pooled browser session is the chromium slot's: a Three.js render needs no memory of its own).
 */
export interface JobSlots {
  chromium?: 1;
  blender?: 1;
  ffmpeg?: 1;
  memMB?: number;
  diskBytes?: number;
}

export interface JobRetry {
  /** attempts in all (1 = never retried) */
  attempts: number;
  /** wait before attempt n+1: backoffMs × n */
  backoffMs: number;
}

export interface JobProgress {
  done: number;
  total: number;
  reused?: number;
  unit: 'frames' | 'steps';
}

export interface JobError {
  message: string;
  /** a PermanentError, or the attempts are exhausted: retrying cannot help */
  permanent: boolean;
  at: string;
  frames?: number[];
}

export interface Job {
  /** deterministic: kind[:shot[:first-last]] (jobId) */
  id: string;
  kind: JobKind;
  shot?: string;
  /** the frames of a range job, half-open [from, to) */
  frames?: [number, number];
  deps: string[];
  slots: JobSlots;
  retry: JobRetry;
  /** content key of what the job produces (a render job: the shot's render key) */
  key?: string;
  state: JobState;
  /** attempts started so far */
  attempts: number;
  /** satisfied at plan time by a verified file of the same key */
  cached?: boolean;
  /** when the first attempt started */
  startedAt?: string;
  finishedAt?: string;
  progress?: JobProgress;
  error?: JobError;
  peakRssMB?: number;
  /** why the job ended without being done (blocked by a failed dependency, not started, not retried, aborted) */
  reason?: string;
}

export interface JobGraph {
  runId: string;
  jobs: Record<string, Job>;
  /** every job id once, in the order jobs are considered for a slot (longest shot first) */
  order: string[];
}

/** What moves a job from one state to another (the "Event" column of the transition table). */
export const JOB_EVENTS = ['deps-done', 'cached', 'dep-failed', 'granted', 'refused', 'finished', 'retry', 'backoff-over', 'failed', 'aborted', 'settled'] as const;
export type JobEvent = (typeof JOB_EVENTS)[number];

export interface JobTransition {
  from: JobState;
  event: JobEvent;
  to: JobState;
}

/**
 * Every allowed change of a job's state (the table in ADR-036). The rows after the first eleven say what happens to a job
 * that has not finished when the run stops (an abort, or a permanent failure elsewhere).
 */
export const JOB_TRANSITIONS: readonly JobTransition[] = Object.freeze([
  { from: 'pending', event: 'deps-done', to: 'ready' }, // its dependencies are done
  { from: 'pending', event: 'cached', to: 'done' }, // satisfied at plan time (verified cache)
  { from: 'pending', event: 'dep-failed', to: 'blocked' }, // a dependency failed, was cancelled or interrupted, or is blocked
  { from: 'ready', event: 'granted', to: 'running' }, // its slots (and memory) are granted
  { from: 'running', event: 'finished', to: 'done' },
  { from: 'running', event: 'retry', to: 'retry-wait' }, // a transient error with attempts left
  { from: 'retry-wait', event: 'backoff-over', to: 'ready' },
  { from: 'running', event: 'failed', to: 'failed' }, // a PermanentError, or the attempts are exhausted
  { from: 'running', event: 'aborted', to: 'interrupted' }, // the run was aborted (a signal)
  { from: 'running', event: 'aborted', to: 'cancelled' }, // … with a cancel request
  { from: 'blocked', event: 'settled', to: 'cancelled' }, // the run settles
  // refused at admission (no executor for its kind, or the disk check failed): it never ran
  { from: 'ready', event: 'refused', to: 'failed' },
  // the run was aborted before the job ran (or before its retry)
  ...(['pending', 'ready', 'retry-wait'] as const).flatMap((from) => [
    { from, event: 'aborted' as const, to: 'interrupted' as const },
    { from, event: 'aborted' as const, to: 'cancelled' as const },
  ]),
  // the run stops after a permanent failure: a job not started, not retried, or stopped by the fail-fast policy
  ...(['pending', 'ready', 'retry-wait', 'running'] as const).map((from) => ({ from, event: 'settled' as const, to: 'cancelled' as const })),
]);

export class IllegalJobTransitionError extends Error {
  constructor(
    readonly job: string,
    readonly from: JobState,
    readonly to: JobState,
    readonly event: JobEvent,
  ) {
    super(`job ${job}: ${from} → ${to} on "${event}" is not an allowed transition`);
  }
}

export function jobTransitionAllowed(from: JobState, to: JobState, event: JobEvent): boolean {
  return JOB_TRANSITIONS.some((t) => t.from === from && t.to === to && t.event === event);
}

/** Change `job.state` to `to` on `event`; throws IllegalJobTransitionError when the table does not allow it. Returns the old state. */
export function transitionJob(job: Job, to: JobState, event: JobEvent): JobState {
  const from = job.state;
  if (!jobTransitionAllowed(from, to, event)) throw new IllegalJobTransitionError(job.id, from, to, event);
  job.state = to;
  return from;
}

/** A job id: `kind`, `kind:shot`, or `kind:shot:first-last` for a frame range (both inclusive, as `--frames a-b` is written). */
export function jobId(kind: JobKind, shot?: string, range?: FrameRange): string {
  if (range && !shot) throw new Error(`job id: a frame range needs a shot (${kind})`);
  return [kind, ...(shot ? [shot] : []), ...(range ? [`${range.first}-${range.last}`] : [])].join(':');
}

/**
 * Attempts of a shot render, by backend: a fresh browser session each time; Blender restarts with the missing frames.
 * The backends' `job` (render-backends/) holds these; planJobs reads a shot's needs through `needsOf`. Typed by the two
 * backends of today, not by RenderBackendName: a new backend keeps its retry in its own `job` and adds nothing here.
 */
export const RENDER_RETRY: Readonly<Record<'threejs' | 'cycles', JobRetry>> = Object.freeze({
  threejs: Object.freeze({ attempts: 3, backoffMs: 0 }),
  cycles: Object.freeze({ attempts: 2, backoffMs: 0 }),
});

/** Memory one Blender render needs beyond the browser session of its job: peak RSS 1.7–1.9 GB measured (docs/PERFORMANCE.md). */
export const BLENDER_MEMORY_MB = 1900;

/** A shot of the run as the planner sees it. */
export interface PlanShotSource {
  spec: { shots: ReadonlyArray<{ id: string }> };
  timeline: { shots: ReadonlyArray<{ id: string; renderFrames: number }> };
  backends: { shots: Readonly<Record<string, { backend: RenderBackendName }>> };
}

/** The run options the planner reads. */
export interface PlanOptions {
  quality: QualityName;
  only?: string[];
  force?: boolean | string[];
  frameRange?: FrameRange;
}

export interface PlanInput extends PlanShotSource {
  runId: string;
  opts: PlanOptions;
  /** the render key of every shot of the run (visualShotKey, computed by the render stage) */
  keys: Readonly<Record<string, string>>;
  /** state.json's records at this quality */
  shotStates: Readonly<Record<string, ShotState | undefined>>;
  /**
   * The verification of every cached file `cachedCandidates` named, done before planning (verifyShotFile): null when
   * the file is intact, else why it cannot be used. A candidate missing here is not reused.
   */
  verified: Readonly<Record<string, string | null>>;
  /** the kept frames of a shot (injected: the planner never reads the disk) */
  inspect: InspectFrames;
  /** the run's frame size */
  size: { width: number; height: number };
  /** what one render job of a backend holds and how often it is tried (the render stage: the registry's `job`) */
  needsOf: (backend: RenderBackendName) => BackendJobNeeds;
}

/** The shots of the run, in spec order (only those of `--shot` when it is given). */
export function runShots(src: PlanShotSource, opts: Pick<PlanOptions, 'only'>): string[] {
  return src.spec.shots.filter((s) => !opts.only || opts.only.includes(s.id)).map((s) => s.id);
}

/** Shots rendered whatever their state: `--force` (all or some), and the shot of a frame range (`render --shot S --frames a-b`). */
export function forcedShot(opts: PlanOptions, shot: string): boolean {
  if (opts.force === true || (Array.isArray(opts.force) && opts.force.includes(shot))) return true;
  return opts.frameRange !== undefined && (opts.only?.includes(shot) ?? false);
}

/**
 * Shots whose recorded state has the current key and that are not forced: the files the render stage verifies before
 * planning (a verified one is planned done and cached).
 */
export function cachedCandidates(input: Omit<PlanInput, 'verified' | 'inspect' | 'runId' | 'size' | 'needsOf'>): string[] {
  return runShots(input, input.opts).filter((id) => !forcedShot(input.opts, id) && input.shotStates[id]?.key !== undefined && input.shotStates[id]?.key === keyOf(input.keys, id));
}

function keyOf(keys: Readonly<Record<string, string>>, shot: string): string {
  const k = keys[shot];
  if (!k) throw new Error(`planJobs: no render key for shot ${shot}`);
  return k;
}

function framesOf(src: PlanShotSource, shot: string): number {
  const t = src.timeline.shots.find((s) => s.id === shot);
  if (!t) throw new Error(`planJobs: shot ${shot} is not in the timeline`);
  return t.renderFrames;
}

/** What the plan records about a shot's kept frames: reused frames count as reused progress (none when the folder is stale). */
function progressOf(total: number, summary: FrameInspectionSummary | null): JobProgress {
  return { done: 0, total, reused: summary && !summary.stale ? summary.reusable : 0, unit: 'frames' };
}

/**
 * Plan the render stage of a run. One `render-frames` job per shot of the run (in `--shot` order of the spec, then
 * sorted longest first, ties in spec order: today's order). A shot whose recorded key equals its current key and whose
 * file verified is planned done and cached, unless it is forced. A job holds the slots and memory its backend needs and
 * is tried as often as its backend allows (`needsOf`: a Three.js shot a chromium slot, three attempts; a Cycles shot a
 * chromium slot, since its scene contract is exported from the browser, the Blender slot and the memory of one Blender,
 * two attempts). Pure: the same input gives the same graph.
 */
export function planJobs(input: PlanInput): JobGraph {
  const { opts } = input;
  const graph: JobGraph = { runId: input.runId, jobs: {}, order: [] };
  const shots = runShots(input, opts);
  for (const shot of shots) {
    const key = keyOf(input.keys, shot);
    const total = framesOf(input, shot);
    const backend = input.backends.shots[shot]?.backend;
    if (!backend) throw new Error(`planJobs: no backend planned for shot ${shot}`);
    const needs = input.needsOf(backend);
    const range = opts.frameRange && opts.only?.includes(shot) ? opts.frameRange : undefined;
    const id = jobId('render-frames', shot, range);
    const job: Job = {
      id,
      kind: 'render-frames',
      shot,
      ...(range ? { frames: [range.first, range.last + 1] as [number, number] } : {}),
      deps: [],
      slots: { ...needs.slots },
      retry: { ...needs.retry },
      key,
      state: 'pending',
      attempts: 0,
    };
    const st = input.shotStates[shot];
    const reusable = !forcedShot(opts, shot) && st?.key === key && input.verified[shot] === null;
    if (reusable) {
      job.cached = true;
      transitionJob(job, 'done', 'cached');
    } else {
      const kept = input.inspect({ shot, quality: opts.quality, backend, key, total, width: input.size.width, height: input.size.height });
      // a frame range is forced: its frames are rendered again, so none of them is reused (the shot's other kept frames
      // are not this job's)
      job.progress = range ? progressOf(range.last + 1 - range.first, null) : progressOf(total, kept);
    }
    graph.jobs[id] = job;
    graph.order.push(id);
  }
  // longest shot first for better load balancing (Array.prototype.sort is stable: ties keep spec order)
  const frames = (id: string) => framesOf(input, graph.jobs[id].shot!);
  graph.order.sort((a, b) => frames(b) - frames(a));
  return graph;
}

export interface JobCounts {
  total: number;
  pending: number;
  ready: number;
  running: number;
  retryWait: number;
  done: number;
  /** done at plan time from a verified file (also counted in done) */
  cached: number;
  failed: number;
  blocked: number;
  cancelled: number;
  interrupted: number;
}

export function jobCounts(graph: JobGraph): JobCounts {
  const c: JobCounts = { total: 0, pending: 0, ready: 0, running: 0, retryWait: 0, done: 0, cached: 0, failed: 0, blocked: 0, cancelled: 0, interrupted: 0 };
  for (const id of graph.order) {
    const j = graph.jobs[id];
    c.total++;
    if (j.cached) c.cached++;
    if (j.state === 'retry-wait') c.retryWait++;
    else c[j.state]++;
  }
  return c;
}
