// The job model of the render stage (src/pipeline/jobs.ts, ADR-036): the transition table, deterministic job ids, and
// planJobs — cached shots planned done, the order (longest first), the slots, retries and dependencies of each job.
import { describe, expect, it } from 'vitest';
import {
  BLENDER_MEMORY_MB,
  IllegalJobTransitionError,
  JOB_EVENTS,
  JOB_STATES,
  JOB_TRANSITIONS,
  RENDER_RETRY,
  TERMINAL_JOB_STATES,
  cachedCandidates,
  jobCounts,
  jobId,
  jobTransitionAllowed,
  planJobs,
  transitionJob,
  type Job,
  type PlanInput,
} from '../src/pipeline/jobs.js';
import { backendOf } from '../src/pipeline/render-backends/index.js';
import { NO_FRAME_INSPECTION, type InspectFrames } from '../src/pipeline/run-context.js';
import type { ShotState } from '../src/pipeline/state.js';

const job = (state: Job['state']): Job => ({ id: 'render-frames:S1', kind: 'render-frames', shot: 'S1', deps: [], slots: { chromium: 1 }, retry: { attempts: 3, backoffMs: 0 }, state, attempts: 0 });

/** Shots S1–S4 (frames 30, 90, 60, 90): S2 and S4 tie for the longest. */
function input(over: Partial<PlanInput> = {}): PlanInput {
  const frames: Record<string, number> = { S1: 30, S2: 90, S3: 60, S4: 90 };
  const ids = Object.keys(frames);
  return {
    runId: 'run-1',
    spec: { shots: ids.map((id) => ({ id })) },
    timeline: { shots: ids.map((id) => ({ id, renderFrames: frames[id] })) },
    backends: { shots: Object.fromEntries(ids.map((id) => [id, { backend: 'threejs' as const }])) },
    opts: { quality: 'draft' },
    keys: Object.fromEntries(ids.map((id) => [id, `key-${id}`])),
    shotStates: {},
    verified: {},
    inspect: NO_FRAME_INSPECTION,
    size: { width: 540, height: 960 },
    needsOf: (b) => backendOf(b).job,
    ...over,
  };
}

const state = (key: string): ShotState => ({ key, file: 'x.mp4', frames: 1, seconds: 1, msPerFrame: 1, errors: 0, renderedAt: '2026-12-17T00:00:00.000Z', sha256: 'abc' });

describe('job transitions', () => {
  it('allows exactly the rows of the table, and nothing leaves a final state', () => {
    for (const from of JOB_STATES)
      for (const to of JOB_STATES)
        for (const event of JOB_EVENTS) {
          const listed = JOB_TRANSITIONS.some((t) => t.from === from && t.to === to && t.event === event);
          expect(jobTransitionAllowed(from, to, event)).toBe(listed);
          const j = job(from);
          if (listed) {
            expect(transitionJob(j, to, event)).toBe(from);
            expect(j.state).toBe(to);
          } else {
            expect(() => transitionJob(j, to, event)).toThrow(IllegalJobTransitionError);
            expect(j.state).toBe(from); // a refused transition changes nothing
          }
        }
    for (const t of JOB_TRANSITIONS) expect(TERMINAL_JOB_STATES.has(t.from)).toBe(false);
  });

  it('holds the rows of the plan', () => {
    const rows = JOB_TRANSITIONS.map((t) => `${t.from} ${t.event} ${t.to}`);
    for (const r of [
      'pending deps-done ready',
      'pending cached done',
      'pending dep-failed blocked',
      'ready granted running',
      'running finished done',
      'running retry retry-wait',
      'retry-wait backoff-over ready',
      'running failed failed',
      'running aborted interrupted',
      'running aborted cancelled',
      'blocked settled cancelled',
    ])
      expect(rows).toContain(r);
    expect(() => transitionJob(job('done'), 'running', 'granted')).toThrow('job render-frames:S1: done → running on "granted" is not an allowed transition');
    expect(() => transitionJob(job('failed'), 'ready', 'backoff-over')).toThrow(IllegalJobTransitionError);
  });
});

describe('job ids', () => {
  it('are kind[:shot[:first-last]], the range as --frames writes it', () => {
    expect(jobId('prepare-characters')).toBe('prepare-characters');
    expect(jobId('render-frames', 'S05')).toBe('render-frames:S05');
    expect(jobId('render-frames', 'S05', { first: 40, last: 47 })).toBe('render-frames:S05:40-47');
    expect(() => jobId('render-frames', undefined, { first: 0, last: 1 })).toThrow(/needs a shot/);
  });
});

describe('planJobs', () => {
  it('plans one independent render job per shot, longest first, ties in spec order', () => {
    const g = planJobs(input());
    expect(g.runId).toBe('run-1');
    expect(g.order).toEqual(['render-frames:S2', 'render-frames:S4', 'render-frames:S3', 'render-frames:S1']);
    for (const id of g.order) {
      const j = g.jobs[id];
      expect(j).toMatchObject({ id, kind: 'render-frames', deps: [], state: 'pending', attempts: 0, slots: { chromium: 1 }, retry: RENDER_RETRY.threejs });
      expect(j.key).toBe(`key-${j.shot}`);
      expect(j.cached).toBeUndefined();
    }
    expect(g.jobs['render-frames:S2'].progress).toEqual({ done: 0, total: 90, reused: 0, unit: 'frames' });
  });

  it('plans a shot done and cached only when its recorded key is current and its file verified', () => {
    const shotStates = { S1: state('key-S1'), S2: state('key-S2'), S3: state('an-old-key'), S4: state('key-S4') };
    const g = planJobs(input({ shotStates, verified: { S1: null, S2: 'checksum mismatch' } }));
    expect(g.jobs['render-frames:S1']).toMatchObject({ state: 'done', cached: true });
    expect(g.jobs['render-frames:S1'].progress).toBeUndefined();
    expect(g.jobs['render-frames:S2'].state).toBe('pending'); // the file failed verification
    expect(g.jobs['render-frames:S3'].state).toBe('pending'); // another key: the shot changed
    expect(g.jobs['render-frames:S4'].state).toBe('pending'); // a candidate nobody verified is not reused
    // the cached job keeps its place in the order
    expect(g.order).toEqual(['render-frames:S2', 'render-frames:S4', 'render-frames:S3', 'render-frames:S1']);
  });

  it('re-renders forced shots whatever their state: --force, --force for some, and the shot of a frame range', () => {
    const shotStates = { S1: state('key-S1'), S2: state('key-S2'), S3: state('key-S3'), S4: state('key-S4') };
    const verified = { S1: null, S2: null, S3: null, S4: null };
    const states = (opts: PlanInput['opts']) => Object.fromEntries(Object.values(planJobs(input({ opts, shotStates, verified })).jobs).map((j) => [j.shot, j.state]));
    expect(states({ quality: 'draft' })).toEqual({ S1: 'done', S2: 'done', S3: 'done', S4: 'done' });
    expect(states({ quality: 'draft', force: true })).toEqual({ S1: 'pending', S2: 'pending', S3: 'pending', S4: 'pending' });
    expect(states({ quality: 'draft', force: ['S3'] })).toEqual({ S1: 'done', S2: 'done', S3: 'pending', S4: 'done' });
    expect(cachedCandidates({ ...input({ shotStates }), opts: { quality: 'draft', force: ['S3'] } })).toEqual(['S1', 'S2', 'S4']);
    // render --shot S2 --frames 40-47: a range job of the selected shot, never taken from the cache
    const g = planJobs(input({ opts: { quality: 'draft', only: ['S2'], frameRange: { first: 40, last: 47 } }, shotStates, verified }));
    expect(g.order).toEqual(['render-frames:S2:40-47']);
    expect(g.jobs['render-frames:S2:40-47']).toMatchObject({ shot: 'S2', frames: [40, 48], state: 'pending', progress: { done: 0, total: 8, reused: 0, unit: 'frames' } });
  });

  it('plans only the shots of --shot, in the spec order before sorting', () => {
    const g = planJobs(input({ opts: { quality: 'draft', only: ['S3', 'S1'] } }));
    expect(g.order).toEqual(['render-frames:S3', 'render-frames:S1']);
    expect(cachedCandidates({ ...input({ shotStates: { S1: state('key-S1'), S3: state('key-S3'), S4: state('key-S4') } }), opts: { quality: 'draft', only: ['S3', 'S1'] } })).toEqual(['S1', 'S3']);
  });

  it('gives a Cycles shot the Blender slot, the memory of one Blender and two attempts', () => {
    const backends = { shots: { S1: { backend: 'threejs' as const }, S2: { backend: 'cycles' as const }, S3: { backend: 'cycles' as const }, S4: { backend: 'threejs' as const } } };
    const g = planJobs(input({ backends }));
    expect(g.jobs['render-frames:S2']).toMatchObject({ slots: { chromium: 1, blender: 1, memMB: BLENDER_MEMORY_MB }, retry: { attempts: 2, backoffMs: 0 } });
    expect(g.jobs['render-frames:S1']).toMatchObject({ slots: { chromium: 1 }, retry: { attempts: 3, backoffMs: 0 } });
    expect(BLENDER_MEMORY_MB).toBe(1900);
  });

  it('asks the injected inspection about every shot it renders (never a cached one) and records reusable frames', () => {
    const asked: Parameters<InspectFrames>[0][] = [];
    const inspect: InspectFrames = (q) => {
      asked.push(q);
      if (q.shot === 'S2') return { total: 90, reusable: 64, missing: [64, 65], failed: [66], stale: false };
      if (q.shot === 'S3') return { total: 60, reusable: 0, missing: [], failed: [], stale: true };
      return null;
    };
    const g = planJobs(input({ inspect, shotStates: { S1: state('key-S1') }, verified: { S1: null } }));
    expect(asked.map((q) => q.shot).sort()).toEqual(['S2', 'S3', 'S4']);
    expect(asked.find((q) => q.shot === 'S2')).toEqual({ shot: 'S2', quality: 'draft', backend: 'threejs', key: 'key-S2', total: 90, width: 540, height: 960 });
    expect(g.jobs['render-frames:S2'].progress).toEqual({ done: 0, total: 90, reused: 64, unit: 'frames' });
    expect(g.jobs['render-frames:S3'].progress?.reused).toBe(0); // a stale frame folder reuses nothing
    expect(g.jobs['render-frames:S4'].progress?.reused).toBe(0); // no kept frames: rendered whole (today's behaviour)
  });

  // Review fix: a range job took the whole shot's reusable frames as its own (64 reused of 8), so progress.json would say
  // nothing was left to do while the range was still to render.
  it('counts no reused frame for a frame range: the range is rendered again whole', () => {
    const inspect: InspectFrames = () => ({ total: 90, reusable: 64, missing: [64, 65], failed: [], stale: false });
    const g = planJobs(input({ inspect, opts: { quality: 'draft', only: ['S2'], frameRange: { first: 40, last: 47 } } }));
    expect(g.jobs['render-frames:S2:40-47'].progress).toEqual({ done: 0, total: 8, reused: 0, unit: 'frames' });
  });

  it('is pure: the same input gives the same graph, and the input is not changed', () => {
    const i = input({ shotStates: { S1: state('key-S1') }, verified: { S1: null } });
    const before = JSON.stringify(i);
    expect(planJobs(i)).toEqual(planJobs(i));
    expect(JSON.stringify(i)).toBe(before);
  });

  it('refuses a shot without a render key or a planned backend', () => {
    expect(() => planJobs(input({ keys: { S1: 'k1' } }))).toThrow(/no render key for shot S2/);
    expect(() => planJobs(input({ backends: { shots: {} } }))).toThrow(/no backend planned for shot S1/);
  });

  it('counts jobs by state, cached ones also as done', () => {
    const g = planJobs(input({ shotStates: { S1: state('key-S1') }, verified: { S1: null } }));
    g.jobs['render-frames:S2'].state = 'running';
    g.jobs['render-frames:S3'].state = 'retry-wait';
    expect(jobCounts(g)).toEqual({ total: 4, pending: 1, ready: 0, running: 1, retryWait: 1, done: 1, cached: 1, failed: 0, blocked: 0, cancelled: 0, interrupted: 0 });
  });
});
