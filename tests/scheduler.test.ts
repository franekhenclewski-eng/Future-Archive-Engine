// The render scheduler (src/pipeline/scheduler.ts, ADR-036), pure with fake executors: dependency order, `drain` vs
// `fail-fast`, no start after a permanent failure (also for a shot queued on the Blender slot), settlement (never
// before every executor has ended), transient retries vs PermanentError, abort → interrupted/cancelled, the Blender
// slot's capacity of one, memory and disk admission, progress counts, and the browser session pool.
import { describe, expect, it } from 'vitest';
import { PermanentError } from '../src/pipeline/cache.js';
import type { Job, JobGraph, JobKind, JobSlots } from '../src/pipeline/jobs.js';
import {
  DiskAdmissionError,
  DiskFullError,
  SessionPool,
  checkGraph,
  runJobs,
  type Executor,
  type ExecutorContext,
  type GraphResult,
  type RunJobsOptions,
  type SchedulerEvent,
} from '../src/pipeline/scheduler.js';

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (e: unknown) => void;
}
function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

/** Let the scheduler react: its continuations run on microtasks, its loop wakes on them. */
async function flush(turns = 8) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait until `ok()` holds (a retry timer of 0 ms still fires on a later turn of the event loop than setImmediate). */
async function until(ok: () => boolean, what: string, ms = 5_000) {
  for (const end = Date.now() + ms; !ok();) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await tick(1);
  }
  await flush();
}

/** Fake executors: every attempt waits until the test settles it; the log says what started, ended and failed. */
function fakes(o: { rejectOnAbort?: boolean } = {}) {
  const attempts = new Map<string, Deferred[]>();
  const ctxs = new Map<string, ExecutorContext>();
  const log: string[] = [];
  const running = new Set<string>();
  const exec: Executor = (job, x) => {
    log.push(`start ${job.id}`);
    running.add(job.id);
    const d = deferred();
    attempts.set(job.id, [...(attempts.get(job.id) ?? []), d]);
    ctxs.set(job.id, x);
    if (o.rejectOnAbort) x.signal.addEventListener('abort', () => d.reject(new Error('aborted at the next frame')), { once: true });
    return d.promise.then(
      () => {
        running.delete(job.id);
        log.push(`end ${job.id}`);
      },
      (e: unknown) => {
        running.delete(job.id);
        log.push(`fail ${job.id}`);
        throw e;
      },
    );
  };
  const last = (id: string) => {
    const a = attempts.get(id);
    if (!a?.length) throw new Error(`${id} never started`);
    return a[a.length - 1];
  };
  return {
    exec,
    log,
    running,
    finish: async (id: string) => (last(id).resolve(), flush()),
    fail: async (id: string, e: unknown = new Error(`${id} broke`)) => (last(id).reject(e), flush()),
    ctx: (id: string) => ctxs.get(id)!,
    started: () => log.filter((l) => l.startsWith('start ')).map((l) => l.slice(6)),
  };
}

interface Spec {
  id: string;
  shot?: string;
  deps?: string[];
  slots?: JobSlots;
  attempts?: number;
  backoffMs?: number;
  kind?: JobKind;
  cached?: boolean;
}
function graph(specs: Spec[]): JobGraph {
  const g: JobGraph = { runId: 'run', jobs: {}, order: [] };
  for (const s of specs) {
    const j: Job = {
      id: s.id,
      kind: s.kind ?? 'render-frames',
      shot: s.shot ?? s.id,
      deps: s.deps ?? [],
      slots: s.slots ?? { chromium: 1 },
      retry: { attempts: s.attempts ?? 1, backoffMs: s.backoffMs ?? 0 },
      state: s.cached ? 'done' : 'pending',
      attempts: 0,
      ...(s.cached ? { cached: true } : {}),
    };
    g.jobs[s.id] = j;
    g.order.push(s.id);
  }
  return g;
}

/** Start runJobs and keep its result; `settled` says whether it resolved yet. */
function start(g: JobGraph, exec: Executor, opts: Partial<RunJobsOptions> = {}) {
  const events: SchedulerEvent[] = [];
  const h = { settled: false, result: undefined as GraphResult | undefined, events, promise: undefined as unknown as Promise<GraphResult> };
  h.promise = runJobs(g, { 'render-frames': exec, 'encode-shot': exec }, { slots: { chromium: 1 }, onEvent: (e) => void events.push(e), ...opts }).then((r) => {
    h.settled = true;
    h.result = r;
    return r;
  });
  return h;
}
const states = (g: JobGraph) => Object.fromEntries(g.order.map((id) => [id, g.jobs[id].state]));

describe('scheduler: order and dependencies', () => {
  it('starts a job only once its dependencies are done, independent jobs side by side', async () => {
    const f = fakes();
    const g = graph([{ id: 'A' }, { id: 'B', deps: ['A'] }, { id: 'C', deps: ['B'] }, { id: 'D' }]);
    const h = start(g, f.exec, { slots: { chromium: 2 } });
    await flush();
    expect(f.started()).toEqual(['A', 'D']);
    await f.finish('D');
    expect(f.started()).toEqual(['A', 'D']); // B still waits for A
    await f.finish('A');
    expect(f.started()).toEqual(['A', 'D', 'B']);
    await f.finish('B');
    await f.finish('C');
    const r = await h.promise;
    expect(r.status).toBe('done');
    expect(states(g)).toEqual({ A: 'done', B: 'done', C: 'done', D: 'done' });
    // the path of B through the table
    expect(h.events.filter((e) => e.type === 'transition' && e.job.id === 'B').map((e) => (e.type === 'transition' ? `${e.from}>${e.to}` : ''))).toEqual([
      'pending>ready',
      'ready>running',
      'running>done',
    ]);
  });

  it('takes ready jobs in the graph order on at most the slot capacity, and never runs a cached job', async () => {
    const f = fakes();
    let peak = 0;
    const exec: Executor = (job, x) => {
      const p = f.exec(job, x);
      peak = Math.max(peak, f.running.size);
      return p;
    };
    const g = graph([{ id: 'S1' }, { id: 'S2', cached: true }, { id: 'S3' }, { id: 'S4' }, { id: 'S5' }]);
    const h = start(g, exec, { slots: { chromium: 2 } });
    for (const id of ['S1', 'S3', 'S4', 'S5']) {
      await flush();
      await f.finish(id);
    }
    const r = await h.promise;
    expect(f.started()).toEqual(['S1', 'S3', 'S4', 'S5']);
    expect(peak).toBeLessThanOrEqual(2);
    expect(r.counts).toMatchObject({ total: 5, done: 5, cached: 1, failed: 0 });
  });

  it('blocks the dependents of a failed job, and cancels them when the graph settles', async () => {
    const f = fakes();
    const g = graph([
      { id: 'render:X', shot: 'X' },
      { id: 'encode:X', shot: 'X', deps: ['render:X'], kind: 'encode-shot' },
      { id: 'verify:X', shot: 'X', deps: ['encode:X'], kind: 'encode-shot' },
    ]);
    const h = start(g, f.exec);
    await flush();
    await f.fail('render:X', new PermanentError('the shot is broken'));
    const r = await h.promise;
    expect(states(g)).toEqual({ 'render:X': 'failed', 'encode:X': 'cancelled', 'verify:X': 'cancelled' });
    expect(g.jobs['encode:X'].reason).toBe('dependency render:X failed');
    expect(g.jobs['verify:X'].reason).toBe('dependency encode:X blocked');
    expect(r.failures.map((x) => x.job)).toEqual(['render:X']);
    expect(f.started()).toEqual(['render:X']);
  });
});

describe('scheduler: after a permanent failure', () => {
  it('drain: no new shot starts, the job in flight finishes, and the graph settles only after it', async () => {
    const f = fakes();
    const g = graph([{ id: 'S1' }, { id: 'S2' }, { id: 'S3' }, { id: 'S4' }]);
    const h = start(g, f.exec, { slots: { chromium: 2 } });
    await flush();
    expect(f.started()).toEqual(['S1', 'S2']);
    await f.fail('S2', new Error('S2 failed after 3 attempts'));
    // S1 still renders: nothing settles behind its back, and no other shot is taken
    await tick(30);
    expect(h.settled).toBe(false);
    expect(f.started()).toEqual(['S1', 'S2']);
    expect(f.ctx('S1').signal.aborted).toBe(false); // drain lets it finish
    await f.finish('S1');
    const r = await h.promise;
    expect(r.status).toBe('failed');
    expect(r.failures.map((x) => [x.job, x.error.message])).toEqual([['S2', 'S2 failed after 3 attempts']]);
    expect(states(g)).toEqual({ S1: 'done', S2: 'failed', S3: 'cancelled', S4: 'cancelled' });
    expect(g.jobs.S3.reason).toBe('not started: the run stops after S2 failed');
    expect(f.started()).toEqual(['S1', 'S2']);
  });

  it('fail-fast: the jobs in flight are aborted through their signal and end cancelled', async () => {
    const f = fakes({ rejectOnAbort: true });
    const g = graph([{ id: 'S1' }, { id: 'S2' }, { id: 'S3' }]);
    const h = start(g, f.exec, { slots: { chromium: 2 }, failurePolicy: 'fail-fast' });
    await flush();
    await f.fail('S2', new PermanentError('refused'));
    const r = await h.promise;
    expect(f.ctx('S1').signal.aborted).toBe(true);
    expect(states(g)).toEqual({ S1: 'cancelled', S2: 'failed', S3: 'cancelled' });
    expect(g.jobs.S1.reason).toBe('stopped: the run stops after S2 failed (fail-fast)');
    expect(r.status).toBe('failed');
    expect(r.failures.map((x) => x.job)).toEqual(['S2']); // S1's abort is not a failure of its own
  });

  it('drain lets the shots in flight finish their remaining jobs, and starts no job of another shot', async () => {
    const f = fakes();
    const g = graph([
      { id: 'render:X', shot: 'X' },
      { id: 'render:Y', shot: 'Y' },
      { id: 'encode:X', shot: 'X', deps: ['render:X'], kind: 'encode-shot' },
      { id: 'render:Z', shot: 'Z' },
    ]);
    const h = start(g, f.exec, { slots: { chromium: 2 } });
    await flush();
    await f.fail('render:Y', new PermanentError('Y cannot be drawn'));
    await f.finish('render:X');
    expect(f.started()).toEqual(['render:X', 'render:Y', 'encode:X']); // X's frames are not left unencoded
    await f.finish('encode:X');
    await h.promise;
    expect(states(g)).toEqual({ 'render:X': 'done', 'render:Y': 'failed', 'encode:X': 'done', 'render:Z': 'cancelled' });
  });

  // Hand-off from the seams package: a Cycles shot already waiting for the one Blender still ran after another shot
  // failed for good. The Blender slot is a slot: a job waiting for it has not started, and does not start any more.
  it('does not start a shot queued for the Blender slot once another shot failed for good', async () => {
    const f = fakes();
    const cycles = { chromium: 1 as const, blender: 1 as const };
    const g = graph([{ id: 'C1', slots: cycles }, { id: 'C2', slots: cycles }, { id: 'T1' }]);
    const h = start(g, f.exec, { slots: { chromium: 3, blender: 1 } });
    await flush();
    expect(f.started()).toEqual(['C1', 'T1']); // C2 waits for the Blender slot
    await f.fail('T1', new PermanentError('T1 refused'));
    await f.finish('C1'); // the Blender slot is free again
    await h.promise;
    expect(f.started()).toEqual(['C1', 'T1']);
    expect(states(g)).toEqual({ C1: 'done', C2: 'cancelled', T1: 'failed' });
  });

  it('does not retry a job after another job failed for good', async () => {
    const f = fakes();
    const g = graph([{ id: 'S1', attempts: 3 }, { id: 'S2' }]);
    const h = start(g, f.exec, { slots: { chromium: 2 } });
    await flush();
    await f.fail('S2', new PermanentError('S2 refused'));
    await f.fail('S1', new Error('a transient hiccup'));
    const r = await h.promise;
    expect(f.started()).toEqual(['S1', 'S2']);
    expect(g.jobs.S1).toMatchObject({ state: 'cancelled', attempts: 1, reason: 'not retried: the run stops after S2 failed', error: { message: 'a transient hiccup', permanent: false } });
    expect(r.failures.map((x) => x.job)).toEqual(['S2']);
  });

  // Review fix: a job whose backoff was over but whose slot was taken (ready again, attempted before) was not counted as
  // waiting for its retry: once the slot came free after another job failed for good, its retry started.
  it('does not retry a job whose retry waits for a slot once another job failed for good', async () => {
    const f = fakes();
    const g = graph([{ id: 'S1', attempts: 3 }, { id: 'S2' }]);
    const h = start(g, f.exec); // one browser slot
    await flush();
    await f.fail('S1', new Error('browser crashed')); // S2 takes the slot S1 left
    await until(() => g.jobs.S1.state === 'ready', 'the end of the backoff of S1');
    expect(f.started()).toEqual(['S1', 'S2']); // S1's retry waits for the slot S2 holds
    await f.fail('S2', new PermanentError('S2 refused'));
    expect(f.started()).toEqual(['S1', 'S2']); // the freed slot does not start the retry
    const r = await h.promise;
    expect(g.jobs.S1).toMatchObject({ state: 'cancelled', attempts: 1, reason: 'not retried: the run stops after S2 failed' });
    expect(r.failures.map((x) => x.job)).toEqual(['S2']);
  });
});

describe('scheduler: retries', () => {
  it('retries a transient error after the backoff, and a third attempt can succeed', async () => {
    const f = fakes();
    // when each attempt starts: a busy machine only delays a retry, so "not before its backoff" holds under load (less
    // 30 ms: a timer counts from the event loop's clock of its turn, which can be a little behind Date.now())
    const startedAt: number[] = [];
    const exec: Executor = (job, x) => (startedAt.push(Date.now()), f.exec(job, x));
    const g = graph([{ id: 'S1', attempts: 3, backoffMs: 100 }]);
    const h = start(g, exec);
    await flush();
    const failedAt = Date.now();
    await f.fail('S1', new Error('browser crashed'));
    expect(g.jobs.S1.state).toBe('retry-wait');
    expect(f.started()).toEqual(['S1']); // waiting for its backoff
    await until(() => f.started().length === 2, 'the second attempt');
    expect(startedAt[1] - failedAt).toBeGreaterThanOrEqual(100 - 30);
    const failedAgainAt = Date.now();
    await f.fail('S1', new Error('browser crashed again'));
    await until(() => f.started().length === 3, 'the third attempt');
    expect(startedAt[2] - failedAgainAt).toBeGreaterThanOrEqual(200 - 30); // backoff × attempt
    await f.finish('S1');
    const r = await h.promise;
    expect(r.status).toBe('done');
    expect(g.jobs.S1).toMatchObject({ state: 'done', attempts: 3 });
  });

  it('never retries a PermanentError, and fails a job whose attempts are exhausted', async () => {
    const f = fakes();
    const g = graph([
      { id: 'P', attempts: 3 },
      { id: 'X', attempts: 2, backoffMs: 10_000 },
    ]);
    const h = start(g, f.exec, { slots: { chromium: 2 } });
    await flush();
    await f.fail('X', new Error('flaky'));
    expect(g.jobs.X.state).toBe('retry-wait');
    await f.fail('P', new PermanentError('--frames is not available yet'));
    const r = await h.promise;
    expect(g.jobs.P).toMatchObject({ state: 'failed', attempts: 1, error: { permanent: true } });
    expect(r.failures[0].error).toBeInstanceOf(PermanentError);
    // X failed once, before P, and waited for its retry: it is not retried after P failed (no 10 s wait either)
    expect(g.jobs.X).toMatchObject({ state: 'cancelled', attempts: 1, reason: 'not retried: the run stops after P failed' });
    expect(f.started()).toEqual(['P', 'X']);

    const f2 = fakes();
    const g2 = graph([{ id: 'X', attempts: 2 }]);
    const h2 = start(g2, f2.exec);
    await flush();
    await f2.fail('X', new Error('flaky'));
    await until(() => f2.started().length === 2, 'the second attempt of X');
    await f2.fail('X', new Error('flaky again'));
    const r2 = await h2.promise;
    expect(g2.jobs.X).toMatchObject({ state: 'failed', attempts: 2, error: { message: 'flaky again', permanent: true } });
    expect(r2.failures).toEqual([{ job: 'X', error: new Error('flaky again'), attempts: 2 }]);
  });
});

describe('scheduler: abort', () => {
  it('ends the jobs in flight and the waiting ones interrupted, and settles after the jobs in flight', async () => {
    const f = fakes({ rejectOnAbort: true });
    const ac = new AbortController();
    const g = graph([{ id: 'S1' }, { id: 'S2' }, { id: 'S3' }]);
    const h = start(g, f.exec, { slots: { chromium: 2 }, signal: ac.signal });
    await flush();
    ac.abort(new Error('SIGTERM'));
    const r = await h.promise;
    expect(f.ctx('S1').signal.aborted).toBe(true);
    expect(states(g)).toEqual({ S1: 'interrupted', S2: 'interrupted', S3: 'interrupted' });
    expect(g.jobs.S3.reason).toBe('not started: the run was interrupted: SIGTERM');
    expect(r).toMatchObject({ status: 'interrupted', aborted: true, failures: [] });
    expect((r.abortReason as Error).message).toBe('SIGTERM');
    expect(f.started()).toEqual(['S1', 'S2']);
  });

  it('ends them cancelled when the abort is a cancel request, and keeps a job that finished anyway', async () => {
    const f = fakes();
    const ac = new AbortController();
    const g = graph([{ id: 'S1' }, { id: 'S2', attempts: 3, backoffMs: 1000 }, { id: 'S3' }]);
    let asked = 0;
    const h = start(g, f.exec, { slots: { chromium: 2 }, signal: ac.signal, isCancel: () => (asked++, true) });
    await flush();
    await f.fail('S2', new Error('hiccup')); // S2 waits 1 s for its retry
    expect(g.jobs.S2.state).toBe('retry-wait');
    ac.abort(new Error('cancel requested'));
    await flush();
    expect(g.jobs.S2).toMatchObject({ state: 'cancelled', reason: 'not retried: the run was cancelled: cancel requested' });
    // S3 took the browser slot S2 left while waiting; it stops on the abort
    expect(f.started()).toEqual(['S1', 'S2', 'S3']);
    await f.fail('S3', new Error('target closed'));
    await f.finish('S1'); // it ignored the signal and finished: its work is kept
    const r = await h.promise;
    expect(states(g)).toEqual({ S1: 'done', S2: 'cancelled', S3: 'cancelled' });
    expect(r.status).toBe('cancelled');
    expect(r.failures).toEqual([]); // an attempt ended by the abort is not a failure
    expect(asked).toBe(1);
  });

  it('does not retry a job whose retry waits for a slot when the run is aborted, and says so', async () => {
    const f = fakes({ rejectOnAbort: true });
    const ac = new AbortController();
    const g = graph([{ id: 'S1', attempts: 3 }, { id: 'S2' }]);
    const h = start(g, f.exec, { signal: ac.signal }); // one browser slot
    await flush();
    await f.fail('S1', new Error('browser crashed'));
    await until(() => g.jobs.S1.state === 'ready', 'the end of the backoff of S1');
    ac.abort(new Error('SIGTERM'));
    await h.promise;
    expect(f.started()).toEqual(['S1', 'S2']);
    expect(g.jobs.S1).toMatchObject({ state: 'interrupted', attempts: 1, reason: 'not retried: the run was interrupted: SIGTERM' });
    expect(g.jobs.S2).toMatchObject({ state: 'interrupted', attempts: 1 });
  });

  it('starts nothing when the signal is already aborted', async () => {
    const f = fakes();
    const g = graph([{ id: 'S1' }, { id: 'S2', cached: true }]);
    const r = await runJobs(g, { 'render-frames': f.exec }, { slots: { chromium: 1 }, signal: AbortSignal.abort(new Error('gone')) });
    expect(f.started()).toEqual([]);
    expect(states(g)).toEqual({ S1: 'interrupted', S2: 'done' });
    expect(r.status).toBe('interrupted');
  });
});

describe('scheduler: slots and admission', () => {
  it('runs one Blender job at a time, with Three.js jobs beside it', async () => {
    const f = fakes();
    let blenderAtOnce = 0;
    let peakBlender = 0;
    const exec: Executor = (job, x) => {
      if (x.grant.blender !== undefined) peakBlender = Math.max(peakBlender, ++blenderAtOnce);
      return f.exec(job, x).finally(() => {
        if (x.grant.blender !== undefined) blenderAtOnce--;
      });
    };
    const cycles = { chromium: 1 as const, blender: 1 as const };
    const g = graph([{ id: 'C1', slots: cycles }, { id: 'C2', slots: cycles }, { id: 'C3', slots: cycles }, { id: 'T1' }, { id: 'T2' }]);
    const h = start(g, exec, { slots: { chromium: 3, blender: 1 } });
    await flush();
    expect(f.started()).toEqual(['C1', 'T1', 'T2']);
    expect(f.ctx('C1').grant).toEqual({ chromium: 0, blender: 0 });
    await f.finish('T1');
    expect(f.started()).toEqual(['C1', 'T1', 'T2']); // a free browser slot does not let C2 past the busy Blender
    await f.finish('C1');
    expect(f.started()).toEqual(['C1', 'T1', 'T2', 'C2']);
    await f.finish('C2');
    await f.finish('C3');
    await f.finish('T2');
    const r = await h.promise;
    expect(r.status).toBe('done');
    expect(peakBlender).toBe(1);
  });

  it('admits a job only when its memory fits beside the reserve, counting what admitted jobs may not have taken yet', async () => {
    const f = fakes();
    let freeMB = 3500;
    const g = graph([
      { id: 'B1', slots: { chromium: 1, memMB: 1000 } },
      { id: 'B2', slots: { chromium: 1, memMB: 1000 } },
      { id: 'B3', slots: { chromium: 1, memMB: 1000 } },
    ]);
    const h = start(g, f.exec, { slots: { chromium: 3 }, memory: () => freeMB, reserveMB: 1024, memoryPollMs: 10 });
    await flush();
    // 3500 free: B1 fits (1000 + 1024), B2 fits in the 2500 left of the budget, B3 does not (1500 < 2024)
    expect(f.started()).toEqual(['B1', 'B2']);
    const wait = h.events.find((e) => e.type === 'memory');
    expect(wait).toMatchObject({ type: 'memory', admitted: false, needMB: 1000, availableMB: 1500, reserveMB: 1024 });
    expect(wait?.type === 'memory' && wait.job.id).toBe('B3');
    // B1 ends: the budget allows B3 again, but the machine now says 1800 MB free (someone else took memory): it waits
    freeMB = 1800;
    await f.finish('B1');
    await tick(30);
    await flush();
    expect(f.started()).toEqual(['B1', 'B2']);
    freeMB = 3200; // memory came back; the next poll admits B3
    await tick(30);
    await flush();
    expect(f.started()).toEqual(['B1', 'B2', 'B3']);
    await f.finish('B2');
    await f.finish('B3');
    expect((await h.promise).status).toBe('done');
    expect(h.events.filter((e) => e.type === 'memory')).toHaveLength(1); // the wait is reported once
  });

  it('starts a job short of memory when nothing else runs (it would wait for ever), and says so', async () => {
    const f = fakes();
    const g = graph([{ id: 'B1', slots: { chromium: 1, memMB: 1900 } }]);
    const h = start(g, f.exec, { memory: () => 1500 });
    await flush();
    expect(f.started()).toEqual(['B1']);
    expect(h.events.find((e) => e.type === 'memory')).toMatchObject({ admitted: true, needMB: 1900, availableMB: 1500 });
    await f.finish('B1');
    expect((await h.promise).status).toBe('done');
  });

  it('refuses a job the disk check refuses, and one whose kind has no executor', async () => {
    const f = fakes();
    const g = graph([{ id: 'S1', slots: { chromium: 1, diskBytes: 5e9 } }]);
    const r = await runJobs(g, { 'render-frames': f.exec }, { slots: { chromium: 1 }, disk: (bytes) => ({ ok: false, detail: `need ${bytes} bytes, free 1000` }) });
    expect(f.started()).toEqual([]);
    expect(r.failures[0].error).toBeInstanceOf(DiskAdmissionError);
    expect(r.failures[0].error.message).toBe('disk: need 5000000000 bytes, free 1000');
    expect(g.jobs.S1).toMatchObject({ state: 'failed', attempts: 0, error: { permanent: true } });

    const g2 = graph([{ id: 'P', kind: 'prepare-shot' }]);
    const r2 = await runJobs(g2, { 'render-frames': f.exec }, { slots: { chromium: 1 } });
    expect(r2.failures[0].error.message).toBe('no executor for jobs of kind prepare-shot');
    expect(g2.jobs.P.state).toBe('failed');
  });
});

describe('scheduler: disk admission and resident memory (ADR-043)', () => {
  it('passes the disk check what the jobs in flight have still to write: their bytes less the share their progress says is done', async () => {
    const f = fakes();
    const calls: Array<[number, number]> = [];
    const g = graph([
      { id: 'S1', slots: { chromium: 1, diskBytes: 1000 } },
      { id: 'S2', slots: { chromium: 1, diskBytes: 1000 } },
      { id: 'S3', slots: { chromium: 1, diskBytes: 1000 } },
      { id: 'S4', slots: { chromium: 1 } }, // writes nothing kept: never checked
    ]);
    g.jobs.S1.progress = { done: 0, total: 4, reused: 0, unit: 'frames' };
    const h = start(g, f.exec, { slots: { chromium: 2 }, disk: (bytes, inFlight) => (calls.push([bytes, inFlight]), { ok: true }) });
    await flush();
    expect(calls).toEqual([
      [1000, 0],
      [1000, 1000], // S1 has written nothing yet
    ]);
    f.ctx('S1').progress(3, 4);
    await f.finish('S2');
    expect(calls.at(-1)).toEqual([1000, 250]); // S1 is three quarters done
    await f.finish('S1');
    await f.finish('S3');
    await f.finish('S4');
    expect((await h.promise).status).toBe('done');
    expect(calls).toHaveLength(3);
  });

  it('counts a resumed job\'s bytes in flight over the frames it renders, not over all its frames (the reused ones are no writes)', async () => {
    const f = fakes();
    const calls: Array<[number, number]> = [];
    const g = graph([
      // 100 frames, 90 of them kept from an earlier run: its 1000 bytes are for the 10 frames it renders
      { id: 'S1', slots: { chromium: 1, diskBytes: 1000 } },
      { id: 'S2', slots: { chromium: 1, diskBytes: 1000 } },
      { id: 'S3', slots: { chromium: 1, diskBytes: 1000 } },
    ]);
    g.jobs.S1.progress = { done: 0, total: 100, reused: 90, unit: 'frames' };
    const h = start(g, f.exec, { slots: { chromium: 2 }, disk: (bytes, inFlight) => (calls.push([bytes, inFlight]), { ok: true }) });
    await flush();
    expect(calls).toEqual([
      [1000, 0],
      [1000, 1000], // S1 has rendered nothing yet
    ]);
    f.ctx('S1').progress(5, 100); // 5 of the 10 frames it renders
    await f.finish('S2');
    expect(calls.at(-1)).toEqual([1000, 500]); // half its bytes are still to come, not 95 % of them
    await f.finish('S1');
    await f.finish('S3');
    expect((await h.promise).status).toBe('done');
  });

  it('refuses a job the disk will not hold once the bytes in flight are counted, as a disk-full error (never retried)', async () => {
    const f = fakes();
    const g = graph([
      { id: 'S1', slots: { chromium: 1, diskBytes: 600 } },
      { id: 'S2', slots: { chromium: 1, diskBytes: 600 }, attempts: 3 },
    ]);
    const free = 1000;
    const h = start(g, f.exec, { slots: { chromium: 2 }, disk: (bytes, inFlight) => (bytes + inFlight <= free ? { ok: true } : { ok: false, detail: `need ${bytes + inFlight}, free ${free}` }) });
    await flush();
    await f.finish('S1');
    const r = await h.promise;
    expect(g.jobs.S2).toMatchObject({ state: 'failed', attempts: 0, error: { permanent: true } });
    expect(r.failures[0].error).toBeInstanceOf(DiskFullError);
    expect(r.failures[0].error).toBeInstanceOf(DiskAdmissionError);
    expect(r.failures[0].error.message).toBe('disk: need 1200, free 1000');
  });

  it('samples the resident memory of the run while jobs run: each job its own peak, the graph the highest', async () => {
    const f = fakes();
    let mb: number | null = 100;
    const g = graph([{ id: 'S1' }, { id: 'S2' }]);
    // S1's processes are gone by the time S2 starts (the sample at a start comes after its transition to running)
    const onEvent = (e: SchedulerEvent) => void (e.type === 'transition' && e.job.id === 'S2' && e.to === 'running' && (mb = 300));
    const h = start(g, f.exec, { rss: () => mb, rssSampleMs: 60_000, onEvent });
    await flush();
    mb = 700; // sampled when S1 ends
    await f.finish('S1');
    expect(g.jobs.S2.state).toBe('running');
    mb = null; // a sample that cannot be read changes nothing
    await f.finish('S2');
    const r = await h.promise;
    expect(g.jobs.S1.peakRssMB).toBe(700);
    expect(g.jobs.S2.peakRssMB).toBe(300);
    expect(r.peakRssMB).toBe(700);
  });

  it('samples on a timer while a job runs, and stops asking a sampler that threw (its error returned once)', async () => {
    const f = fakes();
    let mb = 100;
    let calls = 0;
    const g = graph([{ id: 'S1' }]);
    const h = start(g, f.exec, { rss: () => (calls++, mb), rssSampleMs: 10 });
    await flush();
    mb = 900;
    await until(() => (g.jobs.S1.peakRssMB ?? 0) === 900, 'a timed sample');
    mb = 50;
    await f.finish('S1');
    expect((await h.promise).peakRssMB).toBe(900);
    expect(calls).toBeGreaterThan(2);

    const f2 = fakes();
    let thrown = 0;
    const g2 = graph([{ id: 'S1' }]);
    const h2 = start(g2, f2.exec, {
      rss: () => {
        thrown++;
        throw new Error('no /proc');
      },
      rssSampleMs: 10,
    });
    await flush();
    await tick(50);
    await f2.finish('S1');
    const r2 = await h2.promise;
    expect(r2.status).toBe('done');
    expect(r2.listenerErrors.map((e) => e.message)).toEqual(['no /proc']);
    expect(thrown).toBe(1);
    expect(r2.peakRssMB).toBeUndefined();
    expect(g2.jobs.S1.peakRssMB).toBeUndefined();
  });

  it('without a sampler records no memory figure', async () => {
    const f = fakes();
    const g = graph([{ id: 'S1' }]);
    const h = start(g, f.exec);
    await flush();
    await f.finish('S1');
    const r = await h.promise;
    expect(r.peakRssMB).toBeUndefined();
    expect('peakRssMB' in g.jobs.S1).toBe(false);
  });
});

describe('scheduler: progress and evidence', () => {
  it('reports each attempt’s progress and counts the jobs by state at the end', async () => {
    const f = fakes();
    const g = graph([{ id: 'S1' }, { id: 'S2', cached: true }, { id: 'S3' }]);
    g.jobs.S1.progress = { done: 0, total: 10, reused: 2, unit: 'frames' };
    const h = start(g, f.exec);
    await flush();
    f.ctx('S1').progress(5, 10);
    const p = h.events.filter((e) => e.type === 'progress');
    expect(p).toHaveLength(1);
    expect(p[0].job.progress).toEqual({ done: 5, total: 10, reused: 2, unit: 'frames' });
    await f.finish('S1');
    await f.fail('S3', new PermanentError('broken'));
    const r = await h.promise;
    expect(r.counts).toEqual({ total: 3, pending: 0, ready: 0, running: 0, retryWait: 0, done: 2, cached: 1, failed: 1, blocked: 0, cancelled: 0, interrupted: 0 });
    expect(g.jobs.S1.startedAt).toBeTypeOf('string');
    expect(g.jobs.S1.finishedAt).toBeTypeOf('string');
    expect(g.jobs.S2.startedAt).toBeUndefined(); // cached: never ran
    // a progress report after the attempt ended is ignored
    f.ctx('S1').progress(9, 10);
    expect(g.jobs.S1.progress?.done).toBe(5);
  });

  it('keeps scheduling when a listener throws, and returns its errors', async () => {
    const f = fakes();
    const g = graph([{ id: 'S1' }]);
    const p = runJobs(
      g,
      { 'render-frames': f.exec },
      {
        slots: { chromium: 1 },
        onEvent: () => {
          throw new Error('disk full while writing progress.json');
        },
      },
    );
    await flush();
    await f.finish('S1');
    const r = await p;
    expect(r.status).toBe('done');
    expect(r.listenerErrors.length).toBeGreaterThan(0);
    expect(r.listenerErrors[0].message).toBe('disk full while writing progress.json');
  });

  it('treats a memory check that throws as no check, a disk check that throws as a refusal, and a cancel check that throws as no', async () => {
    const f = fakes({ rejectOnAbort: true });
    const g = graph([
      { id: 'B1', slots: { chromium: 1, memMB: 1000 } },
      { id: 'DISK', slots: { chromium: 1, diskBytes: 10 } },
    ]);
    const ac = new AbortController();
    const h = start(g, f.exec, {
      slots: { chromium: 2 },
      memory: () => {
        throw new Error('cannot read /proc/meminfo');
      },
      disk: () => {
        throw new Error('statfs failed');
      },
      signal: ac.signal,
      isCancel: () => {
        throw new Error('cannot read cancel.request');
      },
    });
    await flush();
    expect(f.started()).toEqual(['B1']);
    expect(g.jobs.DISK).toMatchObject({ state: 'failed', attempts: 0, reason: 'disk: the check failed: statfs failed' });
    ac.abort(new Error('SIGTERM'));
    const r = await h.promise;
    expect(r.failures.map((x) => [x.job, x.error.constructor.name])).toEqual([['DISK', 'DiskAdmissionError']]);
    expect(g.jobs.B1.state).toBe('interrupted');
    expect(r.listenerErrors.map((e) => e.message)).toEqual(['cannot read /proc/meminfo', 'cannot read /proc/meminfo', 'cannot read cancel.request']);
  });

  it('on a defect of its own, starts nothing more, stops the jobs in flight and throws only once they ended', async () => {
    const f = fakes();
    const g = graph([{ id: 'A' }, { id: 'B', deps: ['A'] }, { id: 'C' }]);
    let armed = false;
    // a graph changed behind the scheduler's back: reading B's dependencies fails once armed
    Object.defineProperty(g.jobs.B, 'deps', {
      get: () => {
        if (armed) throw new Error('corrupt job record');
        return ['A'];
      },
    });
    const p = runJobs(g, { 'render-frames': f.exec }, { slots: { chromium: 2 } });
    let settled = false;
    p.catch(() => undefined).finally(() => (settled = true));
    await flush();
    expect(f.started()).toEqual(['A', 'C']);
    armed = true;
    await f.finish('A'); // the next promotion reads B's dependencies
    expect(f.ctx('C').signal.aborted).toBe(true);
    expect(settled).toBe(false); // C still runs
    await f.fail('C', new Error('stopped at the next frame'));
    await expect(p).rejects.toThrow('corrupt job record');
    expect(g.jobs.C).toMatchObject({ state: 'cancelled', reason: 'stopped: the scheduler failed: corrupt job record' });
    expect(f.started()).toEqual(['A', 'C']);
  });

  // Review fix: a defect while a job started (its transition to running threw) left the job holding its slots in the
  // running set with no executor, so runJobs never settled.
  it('throws, and does not wait for ever, on a defect while a job starts', async () => {
    const f = fakes();
    const g = graph([{ id: 'A', slots: { chromium: 1, memMB: 10 } }]);
    // the job's state changes behind the scheduler's back between its admission and its start: armed by the memory
    // check of its admission (the first memory read is the start budget)
    let state: Job['state'] = 'pending';
    let armed = false;
    Object.defineProperty(g.jobs.A, 'state', { get: () => (armed ? 'done' : state), set: (s: Job['state']) => void (state = s), enumerable: true });
    let reads = 0;
    const p = runJobs(g, { 'render-frames': f.exec }, { slots: { chromium: 1 }, memory: () => ((armed = ++reads === 2), 64_000) });
    const outcome = await Promise.race([
      p.then(
        () => 'resolved',
        (e: Error) => `rejected: ${e.message}`,
      ),
      tick(2_000).then(() => 'still running after 2 s'),
    ]);
    expect(outcome).toBe('rejected: job A: done → running on "granted" is not an allowed transition');
    expect(f.started()).toEqual([]);
  });

  it('refuses a graph it cannot run', () => {
    expect(() => checkGraph(graph([{ id: 'A', deps: ['nope'] }]))).toThrow('job graph: job A depends on unknown job nope');
    expect(() =>
      checkGraph(
        graph([
          { id: 'A', deps: ['B'] },
          { id: 'B', deps: ['A'] },
        ]),
      ),
    ).toThrow(/dependency cycle A → B → A/);
    const g = graph([{ id: 'A' }]);
    g.order.push('A');
    expect(() => checkGraph(g)).toThrow(/listed twice/);
    const g2 = graph([{ id: 'A' }]);
    g2.jobs.A.state = 'running';
    expect(() => checkGraph(g2)).toThrow(/a graph runs once/);
  });
});

describe('browser session pool', () => {
  const pool = () => {
    const opened: string[] = [];
    const closed: string[] = [];
    let n = 0;
    const p = new SessionPool(async (slot) => {
      const name = `s${slot}.${++n}`;
      opened.push(name);
      return { name, close: async () => void closed.push(name) };
    });
    return { p, opened, closed };
  };

  it('opens one session per slot and reuses it, and opens a fresh one after a discard', async () => {
    const { p, opened, closed } = pool();
    const a = await p.get(0);
    expect(await p.get(0)).toBe(a);
    await p.get(1);
    expect(opened).toEqual(['s0.1', 's1.2']);
    await p.discard(0); // a failed attempt
    expect(closed).toEqual(['s0.1']);
    expect((await p.get(0)).name).toBe('s0.3');
    expect(p.opened).toBe(3);
    await p.closeAll();
    expect(closed.sort()).toEqual(['s0.1', 's0.3', 's1.2']);
    await expect(p.get(0)).rejects.toThrow(/pool is closed/);
  });

  it('forgets a session that failed to open, closes one still opening at closeAll, and reports close errors', async () => {
    let fail = true;
    let release!: () => void;
    const closed: number[] = [];
    const p = new SessionPool(async (slot) => {
      if (fail) {
        fail = false;
        throw new Error('chromium did not start');
      }
      if (slot === 1) await new Promise<void>((r) => (release = r));
      return {
        close: async () => {
          closed.push(slot);
          if (slot === 2) throw new Error('close failed');
        },
      };
    });
    await expect(p.get(0)).rejects.toThrow('chromium did not start');
    expect(p.size).toBe(0);
    await p.get(0);
    const opening = p.get(1);
    await p.get(2);
    const all = p.closeAll();
    release();
    await opening;
    await all;
    expect(closed.sort()).toEqual([0, 1, 2]);
    expect(p.closeErrors.map((e) => e.message)).toEqual(['close failed']);
  });
});
