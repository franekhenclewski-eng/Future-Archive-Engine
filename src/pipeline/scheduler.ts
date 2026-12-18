/**
 * The in-process render scheduler (ADR-036): runs a job graph (jobs.ts) on bounded slots. A job starts when its
 * dependencies are done, a unit of every slot it names is free (chromium: the run's browser sessions; blender: one;
 * ffmpeg), the memory it needs fits beside the reserve, and the disk check (when one is given) passes for the bytes it
 * will write beside what the jobs in flight have still to write (ADR-043). Failed attempts are retried by the job's
 * rule; a PermanentError is not, and neither is a full disk (DiskFullError: ENOSPC, or a tool that says "No space left
 * on device"): a retry would fill the disk again.
 *
 * While jobs run, the resident memory of the run's processes is sampled (when `rss` is given, every RSS_SAMPLE_MS and at
 * every start and end of an attempt): each job records the peak seen while it ran (`peakRssMB`), the graph the peak of
 * the whole stage. Sessions are pooled and shots run side by side, so a job's figure is the run's processes while it
 * ran, not its own.
 *
 * After a job fails for good, the run stops claiming work: no job of a shot that has not started yet starts, and no
 * attempt is retried (also not one whose backoff is over and that waits for a slot). Under `drain` (the default) the jobs
 * in flight finish, and so do the remaining jobs of shots already in flight; under `fail-fast` the jobs in flight are
 * aborted through their signal. An abort of the run's signal stops it the same way as `fail-fast`. Either way `runJobs`
 * resolves only once no executor runs any more: nothing goes on rendering behind the stage's back.
 *
 * No daemon, no database, no network: one process, its event loop and its child processes.
 */
import { PermanentError } from './cache.js';
import { SLOT_KINDS, isTerminalJobState, jobCounts, transitionJob, type Job, type JobCounts, type JobEvent, type JobGraph, type JobKind, type JobState, type SlotKind } from './jobs.js';

export type FailurePolicy = 'drain' | 'fail-fast';

/** Memory kept free beside every admitted job (MB), as planWorkers keeps it. */
export const MEMORY_RESERVE_MB = 1024;

/** How often a job waiting for memory checks again while other jobs run (ms). */
export const MEMORY_POLL_MS = 2_000;

/** How often the resident memory of the run's processes is sampled while jobs run (ms). */
export const RSS_SAMPLE_MS = 2_000;

/** The unit of each slot a running job holds (an index per slot kind: chromium 0 is the first browser session). */
export type SlotGrant = Partial<Record<SlotKind, number>>;

export interface ExecutorContext {
  /** aborted when the run is aborted, or when another job failed under `fail-fast`: stop at the next frame */
  signal: AbortSignal;
  /** 1 for the first attempt */
  attempt: number;
  /** the slots this attempt holds (a chromium index names the browser session it may use) */
  grant: Readonly<SlotGrant>;
  /** report this attempt's progress (`done` of `total`, `reused` kept from before) */
  progress(done: number, total: number, reused?: number): void;
}

/** Does one attempt of a job; throws to fail it (a PermanentError is never retried). */
export type Executor = (job: Readonly<Job>, x: ExecutorContext) => Promise<void>;
export type Executors = Partial<Record<JobKind, Executor>>;

/** The answer of a disk check for the bytes a job will write. */
export interface DiskAdmission {
  ok: boolean;
  detail?: string;
}

/**
 * The disk is full (or will be): a write failed with ENOSPC, a tool said "No space left on device", or the disk check
 * refused a job. Permanent: a retry would fill the disk again. A run that ends with it is interrupted (reason `disk`),
 * not failed: its inputs are fine, and `fae clean` then `fae resume` is the remedy (ADR-043).
 */
export class DiskFullError extends PermanentError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DiskFullError';
  }
}

/** A job refused because the disk check failed (a prediction, before it wrote anything): the run cannot go on until space is freed. */
export class DiskAdmissionError extends DiskFullError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DiskAdmissionError';
  }
}

/** A write that failed for want of space: the error code, or the text a tool prints. */
const NO_SPACE = /\bENOSPC\b|no space left on device/i;

/**
 * Whether `e`, an error it wraps (`cause`, up to 8 deep) or one of an AggregateError's errors says the disk is full:
 * a DiskFullError, the code ENOSPC, or the text of ENOSPC or "No space left on device" (ffmpeg, Blender and Python
 * print it; a child's error carries its stderr).
 */
export function isDiskFull(e: unknown, depth = 0): boolean {
  for (let x: unknown = e, d = depth; x && d < 8; x = (x as { cause?: unknown }).cause, d++) {
    if (x instanceof DiskFullError) return true;
    if ((x as NodeJS.ErrnoException).code === 'ENOSPC') return true;
    if (x instanceof AggregateError && x.errors.some((y) => isDiskFull(y, d + 1))) return true;
    if (x instanceof Error && NO_SPACE.test(x.message)) return true;
    if (typeof x === 'string' && NO_SPACE.test(x)) return true;
  }
  return false;
}

/** `e` as a DiskFullError (its message kept, `e` its cause) when it says the disk is full; else undefined. */
export function asDiskFull(e: unknown): DiskFullError | undefined {
  if (e instanceof DiskFullError) return e;
  if (!isDiskFull(e)) return undefined;
  return new DiskFullError(e instanceof Error ? e.message : String(e), { cause: e });
}

export type SchedulerEvent =
  | { type: 'transition'; job: Readonly<Job>; from: JobState; to: JobState; event: JobEvent; grant?: Readonly<SlotGrant>; at: string }
  | { type: 'progress'; job: Readonly<Job>; at: string }
  /** a job waits for memory (`admitted: false`), or starts short of it because nothing else runs (`admitted: true`) */
  | { type: 'memory'; job: Readonly<Job>; needMB: number; availableMB: number; reserveMB: number; admitted: boolean; at: string };

export interface RunJobsOptions {
  /** capacity per slot kind (at least 1 each; default 1) */
  slots: Partial<Record<SlotKind, number>>;
  /** memory this process may still use (MB), e.g. availableMemoryMB; absent (or when it throws): memory is not checked */
  memory?: () => number;
  reserveMB?: number;
  memoryPollMs?: number;
  /**
   * checks that `bytes` more fit on the disk, beside `inFlightBytes` the jobs in flight have still to write (their
   * diskBytes less the share their progress says is written); absent: the disk is not checked; a check that throws
   * refuses the job
   */
  disk?: (bytes: number, inFlightBytes: number) => DiskAdmission;
  /** the run's signal: an abort stops the graph (jobs end interrupted, or cancelled when `isCancel` says so) */
  signal?: AbortSignal;
  /** was the abort a cancel request (asked once, at the first abort-ended job; a throw counts as no) */
  isCancel?: () => boolean;
  failurePolicy?: FailurePolicy;
  /** every transition, progress report and memory decision; it must not throw (an error it throws is collected) */
  onEvent?: (e: SchedulerEvent) => void;
  /**
   * the resident memory of the run's processes now (MB), e.g. treeRssMB (resources.ts); null when it cannot be read.
   * Absent: not sampled. An error it throws is collected, and that sample is skipped.
   */
  rss?: () => number | null;
  /** how often rss is sampled while jobs run (ms; default RSS_SAMPLE_MS) */
  rssSampleMs?: number;
}

export interface GraphFailure {
  job: string;
  /** the error of its last attempt (or of its refusal) */
  error: Error;
  attempts: number;
}

export interface GraphResult {
  /** `failed` when any job failed (even if the run was also aborted later), else `interrupted`/`cancelled` after an abort */
  status: 'done' | 'failed' | 'interrupted' | 'cancelled';
  /** the graph given, its jobs in their final states */
  graph: JobGraph;
  /** jobs that failed for good, in the order they failed */
  failures: GraphFailure[];
  aborted: boolean;
  abortReason?: unknown;
  counts: JobCounts;
  /** errors thrown by onEvent, memory, rss or isCancel (they never stop the graph) */
  listenerErrors: Error[];
  /** the highest resident memory of the run's processes sampled while jobs ran (MB); absent when not sampled */
  peakRssMB?: number;
}

const FAILED_OR_STOPPED: ReadonlySet<JobState> = new Set<JobState>(['failed', 'cancelled', 'interrupted', 'blocked']);

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : reason === undefined ? 'aborted' : String(reason);
}

/** Refuse a graph the scheduler cannot run: order must list every job once, dependencies must exist and not form a cycle. */
export function checkGraph(graph: JobGraph): void {
  const ids = Object.keys(graph.jobs);
  const inOrder = new Set(graph.order);
  if (inOrder.size !== graph.order.length) throw new Error('job graph: a job is listed twice in the order');
  if (graph.order.length !== ids.length || !ids.every((id) => inOrder.has(id))) throw new Error('job graph: the order must list every job exactly once');
  for (const id of ids) {
    const j = graph.jobs[id];
    if (j.id !== id) throw new Error(`job graph: job ${id} carries the id ${j.id}`);
    if (!(j.retry.attempts >= 1)) throw new Error(`job graph: job ${id} has no attempt`);
    if (j.state !== 'pending' && !(j.state === 'done' && j.cached)) throw new Error(`job graph: job ${id} is ${j.state}; a graph runs once (its jobs start pending, or done when cached)`);
    for (const d of j.deps) if (!graph.jobs[d]) throw new Error(`job graph: job ${id} depends on unknown job ${d}`);
  }
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string, path: string[]) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') throw new Error(`job graph: dependency cycle ${[...path, id].join(' → ')}`);
    state.set(id, 'visiting');
    for (const d of graph.jobs[id].deps) visit(d, [...path, id]);
    state.set(id, 'done');
  };
  for (const id of ids) visit(id, []);
}

/**
 * Run `graph` with `executors` (one per job kind). Changes the jobs in place along JOB_TRANSITIONS and resolves once
 * every executor has settled, with every job in a final state: done, failed, cancelled or interrupted. Never rejects for
 * a job's failure (see GraphResult); rejects only for a graph it cannot run (checkGraph) or a defect of its own.
 */
export async function runJobs(graph: JobGraph, executors: Executors, opts: RunJobsOptions): Promise<GraphResult> {
  checkGraph(graph);
  const jobs = graph.jobs;
  const policy: FailurePolicy = opts.failurePolicy ?? 'drain';
  const reserveMB = opts.reserveMB ?? MEMORY_RESERVE_MB;
  const busy = Object.fromEntries(SLOT_KINDS.map((k) => [k, new Array<boolean>(Math.max(1, Math.floor(opts.slots[k] ?? 1))).fill(false)])) as Record<SlotKind, boolean[]>;
  /** what the executors see: aborted by the run's signal, or by a failure under fail-fast */
  const stop = new AbortController();
  const running = new Map<string, { grant: SlotGrant; memMB: number }>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const memoryWaiting = new Set<string>();
  const failures: GraphFailure[] = [];
  const listenerErrors: Error[] = [];
  const defects: Error[] = [];
  /** the first job that failed for good: from then on no new shot starts and nothing is retried */
  let failedFirst: string | undefined;
  let aborted = false;
  let abortReason: unknown;
  let cancelAnswer: boolean | undefined;
  let committedMB = 0;
  let peakRssMB: number | undefined;

  // one pending wake-up at most: a notify before the loop sleeps is kept, so no wake-up is lost
  let woken = false;
  let resolveWake: (() => void) | undefined;
  const wake = () => {
    if (resolveWake) {
      const r = resolveWake;
      resolveWake = undefined;
      r();
    } else woken = true;
  };
  const sleep = () => (woken ? ((woken = false), Promise.resolve()) : new Promise<void>((r) => (resolveWake = r)));

  const now = () => new Date().toISOString();
  const emit = (e: SchedulerEvent) => {
    if (!opts.onEvent) return;
    try {
      opts.onEvent(e);
    } catch (err) {
      listenerErrors.push(toError(err));
    }
  };
  /** memory free now (MB); Infinity when it is not checked or cannot be read */
  const memoryNow = (): number => {
    if (!opts.memory) return Infinity;
    try {
      return opts.memory();
    } catch (err) {
      listenerErrors.push(toError(err));
      return Infinity;
    }
  };
  const baselineMB = memoryNow();
  /** a sampler that threw once is not asked again (its error is returned once, not every 2 s) */
  let rssBroken = false;
  /** one sample of the run's resident memory: the graph's peak, and the peak of every job running now */
  const sampleRss = () => {
    if (!opts.rss || rssBroken) return;
    let mb: number | null;
    try {
      mb = opts.rss();
    } catch (err) {
      rssBroken = true;
      listenerErrors.push(toError(err));
      return;
    }
    if (mb === null || !Number.isFinite(mb) || mb < 0) return;
    const v = Math.round(mb);
    peakRssMB = Math.max(peakRssMB ?? 0, v);
    for (const id of running.keys()) jobs[id].peakRssMB = Math.max(jobs[id].peakRssMB ?? 0, v);
  };
  /**
   * what the jobs in flight have still to write: their diskBytes less the share their progress says is done. A job's
   * diskBytes are for the units it has to make (its total less those it reuses), and its progress counts the units it
   * made in this attempt: the share is done / (total − reused), never done / total, which would count the reused units
   * as written and keep most of a resumed job's bytes in flight after it has written them
   */
  const inFlightBytes = () => {
    let n = 0;
    for (const id of running.keys()) {
      const j = jobs[id];
      const bytes = Math.max(0, j.slots.diskBytes ?? 0);
      const toMake = Math.max(0, (j.progress?.total ?? 0) - Math.max(0, j.progress?.reused ?? 0));
      const done = Math.min(toMake, Math.max(0, j.progress?.done ?? 0));
      n += toMake > 0 ? bytes * (1 - done / toMake) : bytes;
    }
    return Math.ceil(n);
  };
  const move = (j: Job, to: JobState, event: JobEvent, extra: { grant?: SlotGrant; reason?: string } = {}) => {
    const from = transitionJob(j, to, event);
    if (extra.reason !== undefined) j.reason = extra.reason;
    if (isTerminalJobState(to) && j.startedAt !== undefined) j.finishedAt = now();
    emit({ type: 'transition', job: j, from, to, event, ...(extra.grant ? { grant: extra.grant } : {}), at: now() });
  };
  const isCancel = (): boolean => {
    try {
      return opts.isCancel?.() === true;
    } catch (err) {
      listenerErrors.push(toError(err));
      return false;
    }
  };
  const abortedState = (): JobState => ((cancelAnswer ??= isCancel()) ? 'cancelled' : 'interrupted');
  const abortNote = () => `the run was ${abortedState() === 'cancelled' ? 'cancelled' : 'interrupted'}: ${reasonText(abortReason)}`;

  /**
   * a job waiting for its retry is not retried once the run stops: one waiting for its backoff (retry-wait), and one
   * whose backoff is over but that still waits for a slot (ready, attempted before)
   */
  const endRetries = () => {
    for (const t of retryTimers.values()) clearTimeout(t);
    retryTimers.clear();
    for (const id of graph.order) {
      const j = jobs[id];
      if (j.state !== 'retry-wait' && !(j.state === 'ready' && j.attempts > 0)) continue;
      if (aborted) move(j, abortedState(), 'aborted', { reason: `not retried: ${abortNote()}` });
      else move(j, 'cancelled', 'settled', { reason: `not retried: ${failedFirst !== undefined ? `the run stops after ${failedFirst} failed` : 'the run stopped'}` });
    }
  };
  const onAbort = () => {
    if (aborted) return;
    aborted = true;
    abortReason = opts.signal?.reason;
    if (!stop.signal.aborted) stop.abort(abortReason);
    try {
      endRetries();
    } catch (e) {
      broke(e);
    }
    wake();
  };
  const fail = (j: Job, error: Error) => {
    failures.push({ job: j.id, error, attempts: j.attempts });
    if (failedFirst !== undefined) return;
    failedFirst = j.id;
    if (policy === 'fail-fast' && !stop.signal.aborted) stop.abort(new Error(`stopped: job ${j.id} failed (fail-fast)`));
    endRetries();
  };

  const release = (r: { grant: SlotGrant; memMB: number }) => {
    for (const k of SLOT_KINDS) if (r.grant[k] !== undefined) busy[k][r.grant[k]!] = false;
    committedMB -= r.memMB;
  };
  const settle = (j: Job, attempt: number, err: unknown) => {
    const r = running.get(j.id)!;
    // the attempt's last sample, while it still counts as running
    sampleRss();
    running.delete(j.id);
    release(r);
    if (err === undefined) {
      move(j, 'done', 'finished', { grant: r.grant });
      return;
    }
    // a full disk is never retried: the next attempt would fill it again
    const e = asDiskFull(err) ?? toError(err);
    j.error = { message: e.message.slice(0, 2000), permanent: false, at: now() };
    if (aborted) {
      move(j, abortedState(), 'aborted', { grant: r.grant, reason: abortNote() });
    } else if (stop.signal.aborted) {
      // fail-fast (or a defect): an attempt that ends in an error after the stop is the stop's doing
      const why = defects.length ? `the scheduler failed: ${defects[0].message}` : `the run stops after ${failedFirst} failed (fail-fast)`;
      move(j, 'cancelled', 'settled', { grant: r.grant, reason: `stopped: ${why}` });
    } else if (e instanceof PermanentError || attempt >= j.retry.attempts) {
      j.error.permanent = true;
      move(j, 'failed', 'failed', { grant: r.grant });
      fail(j, e);
    } else if (failedFirst !== undefined) {
      move(j, 'cancelled', 'settled', { grant: r.grant, reason: `not retried: the run stops after ${failedFirst} failed` });
    } else {
      move(j, 'retry-wait', 'retry', { grant: r.grant });
      retryTimers.set(
        j.id,
        setTimeout(() => {
          retryTimers.delete(j.id);
          if (j.state === 'retry-wait') move(j, 'ready', 'backoff-over');
          wake();
        }, j.retry.backoffMs * attempt),
      );
    }
  };

  const start = (j: Job, grant: SlotGrant, memMB: number) => {
    j.attempts++;
    j.startedAt ??= now();
    if (j.progress) j.progress = { ...j.progress, done: 0 };
    const attempt = j.attempts;
    move(j, 'running', 'granted', { grant });
    // only once the job is running: a transition that throws (a defect) leaves no slot taken by a job without executor
    for (const k of SLOT_KINDS) if (grant[k] !== undefined) busy[k][grant[k]!] = true;
    committedMB += memMB;
    running.set(j.id, { grant, memMB });
    sampleRss();
    const x: ExecutorContext = {
      signal: stop.signal,
      attempt,
      grant,
      progress: (done, total, reused) => {
        if (j.state !== 'running' || j.attempts !== attempt) return;
        const kept = reused ?? j.progress?.reused;
        j.progress = { done, total, ...(kept !== undefined ? { reused: kept } : {}), unit: j.progress?.unit ?? 'steps' };
        emit({ type: 'progress', job: j, at: now() });
      },
    };
    const exec = executors[j.kind]!;
    void Promise.resolve()
      .then(() => exec(j, x))
      .then(
        () => settle(j, attempt, undefined),
        (e: unknown) => settle(j, attempt, e ?? new Error(`job ${j.id} failed without an error`)),
      )
      .catch((defect: unknown) => {
        // a defect of the scheduler itself (an illegal transition): keep the slot accounting right and stop the graph
        const r = running.get(j.id);
        if (r) {
          release(r);
          running.delete(j.id);
        }
        broke(defect);
      })
      .finally(wake);
  };

  const refuse = (j: Job, error: Error) => {
    j.error = { message: error.message.slice(0, 2000), permanent: true, at: now() };
    move(j, 'failed', 'refused', { reason: error.message });
    fail(j, error);
  };

  /** pending → ready when every dependency is done; → blocked when one failed, was stopped or is blocked (to a fixpoint) */
  const promote = () => {
    for (let changed = true; changed;) {
      changed = false;
      for (const id of graph.order) {
        const j = jobs[id];
        if (j.state !== 'pending') continue;
        const bad = j.deps.map((d) => jobs[d]).find((d) => FAILED_OR_STOPPED.has(d.state));
        if (bad) {
          move(j, 'blocked', 'dep-failed', { reason: `dependency ${bad.id} ${bad.state}` });
          changed = true;
        } else if (j.deps.every((d) => jobs[d].state === 'done')) {
          move(j, 'ready', 'deps-done');
          changed = true;
        }
      }
    }
  };

  /** a shot whose work started before the run stopped, and none of whose jobs failed or was stopped */
  const shotInFlight = (shot: string | undefined) => {
    if (shot === undefined) return false;
    const of = graph.order.map((id) => jobs[id]).filter((x) => x.shot === shot);
    return of.some((x) => x.startedAt !== undefined) && !of.some((x) => FAILED_OR_STOPPED.has(x.state));
  };
  const grantFor = (j: Job): SlotGrant | null => {
    const g: SlotGrant = {};
    for (const k of SLOT_KINDS) {
      if (!j.slots[k]) continue;
      const i = busy[k].indexOf(false);
      if (i < 0) return null;
      g[k] = i;
    }
    return g;
  };
  const admit = () => {
    if (stop.signal.aborted) return;
    for (const id of graph.order) {
      const j = jobs[id];
      if (j.state !== 'ready') continue;
      if (failedFirst !== undefined && !shotInFlight(j.shot)) continue;
      if (!executors[j.kind]) {
        refuse(j, new PermanentError(`no executor for jobs of kind ${j.kind}`));
        if (stop.signal.aborted) return;
        continue;
      }
      const grant = grantFor(j);
      if (!grant) continue;
      const needMB = Math.max(0, j.slots.memMB ?? 0);
      const freeMB = needMB > 0 ? memoryNow() : Infinity;
      if (needMB > 0 && freeMB !== Infinity) {
        // what is free now, and never more than the start budget minus what admitted jobs may not have taken yet
        const availableMB = Math.floor(Math.min(freeMB, baselineMB - committedMB));
        if (availableMB - reserveMB < needMB) {
          if (running.size > 0) {
            if (!memoryWaiting.has(j.id)) emit({ type: 'memory', job: j, needMB, availableMB, reserveMB, admitted: false, at: now() });
            memoryWaiting.add(j.id);
            continue;
          }
          // nothing else runs: waiting would wait for ever, so it starts (and says so), as one render worker always does
          emit({ type: 'memory', job: j, needMB, availableMB, reserveMB, admitted: true, at: now() });
        }
      }
      memoryWaiting.delete(j.id);
      const bytes = j.slots.diskBytes ?? 0;
      if (bytes > 0 && opts.disk) {
        let d: DiskAdmission;
        try {
          d = opts.disk(bytes, inFlightBytes());
        } catch (err) {
          d = { ok: false, detail: `the check failed: ${toError(err).message}` };
        }
        if (!d.ok) {
          refuse(j, new DiskAdmissionError(`disk: ${d.detail ?? `${bytes} bytes do not fit`}`));
          if (stop.signal.aborted) return;
          continue;
        }
      }
      start(j, grant, needMB);
    }
  };

  /** a defect of the scheduler itself: nothing more starts, the executors are stopped, and it is thrown once they ended */
  const broke = (e: unknown) => {
    defects.push(toError(e));
    if (!stop.signal.aborted) stop.abort(toError(e));
    for (const t of retryTimers.values()) clearTimeout(t);
    retryTimers.clear();
    memoryWaiting.clear();
  };

  if (opts.signal?.aborted) onAbort();
  else opts.signal?.addEventListener('abort', onAbort, { once: true });
  const rssTimer = opts.rss ? setInterval(sampleRss, Math.max(10, opts.rssSampleMs ?? RSS_SAMPLE_MS)) : undefined;
  rssTimer?.unref?.();
  try {
    for (;;) {
      if (!defects.length) {
        try {
          if (!aborted) promote();
          admit();
        } catch (e) {
          broke(e);
        }
      }
      for (const id of memoryWaiting) if (jobs[id].state !== 'ready') memoryWaiting.delete(id);
      // nothing runs and no retry waits: nothing more can start (all slots are free, memory admits one job when idle)
      if (running.size === 0 && retryTimers.size === 0) break;
      const poll = memoryWaiting.size > 0 && !stop.signal.aborted ? setTimeout(wake, opts.memoryPollMs ?? MEMORY_POLL_MS) : undefined;
      await sleep();
      if (poll) clearTimeout(poll);
    }
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    clearInterval(rssTimer);
  }

  // every job that has not finished ends now: blocked → cancelled; never started → interrupted/cancelled (abort) or
  // cancelled (the run stops after a failure)
  if (defects.length) throw defects[0];
  endRetries();
  for (const id of graph.order) {
    const j = jobs[id];
    if (isTerminalJobState(j.state)) continue;
    if (j.state === 'blocked') move(j, 'cancelled', 'settled', { reason: j.reason ?? 'blocked' });
    else if (aborted) move(j, abortedState(), 'aborted', { reason: `not started: ${abortNote()}` });
    else move(j, 'cancelled', 'settled', { reason: failedFirst !== undefined ? `not started: the run stops after ${failedFirst} failed` : 'not started' });
  }
  const allDone = graph.order.every((id) => jobs[id].state === 'done');
  const status: GraphResult['status'] = failures.length ? 'failed' : aborted ? (abortedState() as 'interrupted' | 'cancelled') : allDone ? 'done' : 'failed';
  return { status, graph, failures, aborted, ...(aborted ? { abortReason } : {}), counts: jobCounts(graph), listenerErrors, ...(peakRssMB !== undefined ? { peakRssMB } : {}) };
}

/** What a pooled session must offer: closing it (RuntimeSession). */
export interface PooledSession {
  close(): Promise<void>;
}

/**
 * Browser sessions by chromium slot: one session per slot, opened when a job on the slot first asks for it and reused by
 * the slot's next jobs (a session's page is reloaded per shot); dropped after a failed attempt, so no attempt runs on a
 * browser that failed (the slot's next job opens a new one); all closed at the end of the graph, or as each job is
 * aborted.
 */
export class SessionPool<S extends PooledSession> {
  private readonly sessions = new Map<number, Promise<S>>();
  private readonly closing = new Set<Promise<void>>();
  private closed = false;
  /** sessions opened so far */
  opened = 0;
  /** errors of closing sessions (a session that cannot close is reported, never thrown) */
  readonly closeErrors: Error[] = [];

  constructor(private readonly open: (slot: number) => Promise<S>) {}

  /** The session of `slot`, opened on first use. Refused once the pool is closed. */
  get(slot: number): Promise<S> {
    if (this.closed) return Promise.reject(new Error('the browser session pool is closed (the render stage ended or was aborted)'));
    let s = this.sessions.get(slot);
    if (!s) {
      const opening = this.open(slot);
      s = opening;
      this.opened++;
      this.sessions.set(slot, opening);
      // a session that failed to open is forgotten, so the next attempt opens again
      opening.catch(() => {
        if (this.sessions.get(slot) === opening) this.sessions.delete(slot);
      });
    }
    return s;
  }

  /** Close the session of `slot` (after a failed attempt, an abort, or when no job will use it again). */
  discard(slot: number): Promise<void> {
    const s = this.sessions.get(slot);
    if (!s) return Promise.resolve();
    this.sessions.delete(slot);
    const c = s
      .then(
        (session) => session.close(),
        () => undefined,
      )
      .catch((e: unknown) => void this.closeErrors.push(toError(e)));
    this.closing.add(c);
    void c.finally(() => this.closing.delete(c));
    return c;
  }

  /** Close every session (waiting for those being opened or closed) and refuse new ones. */
  async closeAll(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.sessions.keys()].map((slot) => this.discard(slot)));
    await Promise.all([...this.closing]);
  }

  /** Slots with a session open or being opened. */
  get size(): number {
    return this.sessions.size;
  }
}
