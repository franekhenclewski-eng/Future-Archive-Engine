/**
 * A full disk (ADR-043): ENOSPC from a write, or "No space left on device" from a tool, is a permanent DiskFullError,
 * never retried (a retry would fill the disk again), and a run it ends is interrupted (resumable once space is freed),
 * not failed. Injected in a fake executor (the scheduler), in an atomic write inside a stage, and as a tool's error text;
 * a job the disk check refuses ends the run interrupted with the check's own words. At the start of a run, under its
 * lock, the temporary files of ended writers are swept and a live writer's are spared. The project is a copy of a
 * testbed in a scratch projects tree (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR), never projects/.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFileAtomic } from '../src/core/atomic-write.js';
import { runSyncExitHooks } from '../src/core/exit-hooks.js';
import { Logger } from '../src/core/logger.js';
import { outDir, projectDir } from '../src/core/paths.js';
import { PermanentError } from '../src/pipeline/cache.js';
import type { Job, JobGraph } from '../src/pipeline/jobs.js';
import { loadRecord, type HistoryEntry } from '../src/pipeline/production.js';
import type { RunContext } from '../src/pipeline/run-context.js';
import { diskFull, diskReason, runPipeline } from '../src/pipeline/runner.js';
import { DiskAdmissionError, DiskFullError, asDiskFull, isDiskFull, runJobs, type Executor } from '../src/pipeline/scheduler.js';
import { renderStageError } from '../src/pipeline/stages/render.js';

type FakeStage = (ctx: RunContext) => Promise<unknown>;
const { fake, pick } = vi.hoisted(() => {
  const fake = { stages: {} as Record<string, FakeStage | undefined>, calls: [] as string[], report: undefined as undefined | ((report: unknown) => void) };
  const pick =
    <F extends (...a: never[]) => unknown>(name: string, real: F) =>
    (...a: Parameters<F>) => {
      fake.calls.push(name);
      const f = fake.stages[name];
      return f ? f(a[0] as unknown as RunContext) : real(...a);
    };
  return { fake, pick };
});
vi.mock('../src/pipeline/stages/prepare.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/prepare.js')>();
  return {
    ...o,
    validateStage: pick('validate', o.validateStage),
    scriptApprovalStage: pick('script-approval', o.scriptApprovalStage),
    runtimeStage: pick('runtime', o.runtimeStage),
    framingStage: pick('framing', o.framingStage),
  };
});
vi.mock('../src/pipeline/stages/preflight.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/preflight.js')>();
  return { ...o, preflightStage: pick('preflight', o.preflightStage), preflightDetail: () => undefined };
});
vi.mock('../src/pipeline/stages/render.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/render.js')>();
  return { ...o, renderStage: pick('render', o.renderStage), writeTiming: () => undefined };
});
vi.mock('../src/pipeline/stages/audio.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/audio.js')>();
  return { ...o, audioStage: pick('audio', o.audioStage), captionsStage: pick('captions', o.captionsStage), noteNarration: () => undefined };
});
vi.mock('../src/pipeline/stages/compose.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/compose.js')>();
  return { ...o, composeStage: pick('compose', o.composeStage) };
});
vi.mock('../src/pipeline/stages/qc.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/qc.js')>();
  return { ...o, qcStage: pick('qc', o.qcStage) };
});
// the render report's writer, with a hook before it (a full disk under the report)
vi.mock('../src/pipeline/journal.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/journal.js')>();
  return {
    ...o,
    writeRenderReport: (...a: Parameters<typeof o.writeRenderReport>) => {
      fake.report?.(a[1]);
      return o.writeRenderReport(...a);
    },
  };
});
vi.mock('../src/pipeline/stages/register.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/register.js')>();
  return { ...o, registerStage: pick('register', o.registerStage) };
});

const ID = 'testbed-temporal-reference';
const SPEC = path.join(import.meta.dirname, '..', 'testbeds', ID, 'project.json');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-disk-full-'));
const quiet = () => new Logger('disk-full', { quiet: true });
const lastEntry = (): HistoryEntry => loadRecord(ID).history.at(-1)!;
const enospc = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });

/** Every stage faked (milliseconds); `over` replaces some. */
const fakePipeline = (over: Record<string, FakeStage> = {}) => {
  fake.stages = {
    validate: async () => undefined,
    'script-approval': async () => ({ scriptApproved: true }),
    preflight: async () => ({}),
    runtime: async () => 'fake-runtime',
    framing: async () => undefined,
    render: async () => [],
    audio: async () => ({}),
    captions: async () => ({ assFile: 'x.ass', boxes: [] }),
    compose: async (ctx) => {
      ctx.entry.evidence = { ...ctx.entry.evidence, video: { ok: true, at: new Date().toISOString() } };
      return 'film.mp4';
    },
    qc: async (ctx) => {
      ctx.entry.evidence = { ...ctx.entry.evidence, qc: 'pass' };
      return { status: 'pass', production: { state: 'ready', blockers: [] } };
    },
    register: async (ctx) => {
      ctx.entry.evidence = { ...ctx.entry.evidence, registered: 1 };
      return { file: 'film.mp4', sha256: 'f'.repeat(64), bytes: 1, duration: 1, version: 1 };
    },
    ...over,
  };
};
const attemptsOf = (stage: string) => fake.calls.filter((c) => c === stage).length;

beforeEach(() => {
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
  fs.rmSync(projectDir(ID), { recursive: true, force: true });
  fs.rmSync(outDir(ID).base, { recursive: true, force: true });
  fs.mkdirSync(projectDir(ID), { recursive: true });
  fs.copyFileSync(SPEC, path.join(projectDir(ID), 'project.json'));
  fake.stages = {};
  fake.calls = [];
  fake.report = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  runSyncExitHooks();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('what counts as a full disk', () => {
  it('ENOSPC by code or text, a tool saying "No space left on device", through causes and AggregateErrors', () => {
    expect(isDiskFull(enospc())).toBe(true);
    expect(isDiskFull(new Error('ffmpeg exited 1: [out#0/mp4] Error writing trailer: No space left on device'))).toBe(true);
    expect(isDiskFull(new Error('render failed', { cause: new Error('wrap', { cause: enospc() }) }))).toBe(true);
    expect(isDiskFull(new AggregateError([new Error('x'), new Error('blender: no space left on device')]))).toBe(true);
    expect(isDiskFull(new DiskAdmissionError('disk: need 2.0 GB, free 1.0 GB'))).toBe(true);
    expect(isDiskFull(new Error('browser crashed'))).toBe(false);
    expect(isDiskFull(undefined)).toBe(false);
    // the runner's own name for it is the same rule
    expect(diskFull(new Error('No space left on device'))).toBe(true);
    // as a permanent error, the message kept and the original its cause
    const e = enospc();
    const d = asDiskFull(e)!;
    expect(d).toBeInstanceOf(DiskFullError);
    expect(d).toBeInstanceOf(PermanentError);
    expect(d.message).toBe(e.message);
    expect(d.cause).toBe(e);
    expect(asDiskFull(new Error('browser crashed'))).toBeUndefined();
  });

  it('the reason a run records: the disk check in its own words, else "disk full: <the error>"', () => {
    expect(diskReason(new AggregateError([new DiskAdmissionError('disk: need 3.1 GB (…), free 1.0 GB')]), 'x')).toBe('disk: need 3.1 GB (…), free 1.0 GB');
    expect(diskReason(enospc(), 'ENOSPC: no space left on device, write')).toBe('disk full: ENOSPC: no space left on device, write');
  });
});

describe('in a fake executor (the scheduler)', () => {
  const job = (id: string, attempts: number): Job => ({ id, kind: 'render-frames', shot: id, deps: [], slots: { chromium: 1 }, retry: { attempts, backoffMs: 0 }, state: 'pending', attempts: 0 });
  const graphOf = (...jobs: Job[]): JobGraph => ({ runId: 'run', jobs: Object.fromEntries(jobs.map((j) => [j.id, j])), order: jobs.map((j) => j.id) });

  it('an ENOSPC write is not retried: the job fails after one attempt with a DiskFullError, and so does the stage', async () => {
    let calls = 0;
    const exec: Executor = async () => {
      calls++;
      throw enospc();
    };
    const g = graphOf(job('S1', 3));
    const r = await runJobs(g, { 'render-frames': exec }, { slots: { chromium: 1 } });
    expect(calls).toBe(1);
    expect(g.jobs.S1).toMatchObject({ state: 'failed', attempts: 1, error: { permanent: true } });
    expect(r.failures[0].error).toBeInstanceOf(DiskFullError);
    expect(r.failures[0].error.message).toBe('ENOSPC: no space left on device, write');
    // the render stage fails with it as it is (a PermanentError is not wrapped as "failed after N attempts")
    expect(renderStageError(r)).toBe(r.failures[0].error);
  });

  it('a tool that says "No space left on device" is not retried either; any other error still is', async () => {
    const seen: string[] = [];
    const exec: Executor = async (j, x) => {
      seen.push(`${j.id}#${x.attempt}`);
      if (j.id === 'S1') throw new Error('ffmpeg exited with 1: av_interleaved_write_frame(): No space left on device');
      if (x.attempt === 1) throw new Error('browser crashed');
    };
    const g = graphOf(job('S1', 3));
    const r = await runJobs(g, { 'render-frames': exec }, { slots: { chromium: 1 } });
    expect(g.jobs.S1).toMatchObject({ state: 'failed', attempts: 1 });
    expect(r.failures[0].error).toBeInstanceOf(DiskFullError);
    const g2 = graphOf(job('S2', 3));
    expect((await runJobs(g2, { 'render-frames': exec }, { slots: { chromium: 1 } })).status).toBe('done');
    expect(seen).toEqual(['S1#1', 'S2#1', 'S2#2']);
  });
});

describe('a run that meets a full disk', () => {
  it('an atomic write that fails with ENOSPC in a stage is not retried, and the run ends interrupted (resumable)', async () => {
    fakePipeline({
      audio: async (ctx) => {
        // the real writer, with the disk full under it
        fs.mkdirSync(ctx.dirs.audio, { recursive: true });
        vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
          throw enospc();
        });
        writeFileAtomic(path.join(ctx.dirs.audio, 'mix.json'), '{}');
        return {};
      },
    });
    const res = await runPipeline(ID, { quality: 'draft', log: quiet() });
    expect(res.status).toBe('interrupted');
    expect(attemptsOf('audio')).toBe(1); // the audio stage has two attempts: a full disk uses one
    expect(fake.calls).not.toContain('captions');
    expect(lastEntry()).toMatchObject({ status: 'interrupted', stages: { audio: { status: 'failed' } } });
    expect(lastEntry().transitions!.at(-1)).toMatchObject({ from: 'running', to: 'interrupted', reason: 'disk full: ENOSPC: no space left on device, write' });
    // the atomic write left no temporary file behind
    expect(fs.readdirSync(outDir(ID).audio).filter((n) => n.includes('.fae-tmp'))).toEqual([]);
  });

  it('a full disk under the render report before register ends the run interrupted, never registered nor failed', async () => {
    // Review fix (ADR-042): the register stage refuses a run without its render report, so the report's write, once
    // evidence only, decides the run; a full disk there ended it failed ("no render report") instead of interrupted
    fakePipeline();
    let writes = 0;
    fake.report = () => {
      if (writes++ === 0) throw enospc();
    };
    const res = await runPipeline(ID, { quality: 'draft', log: quiet() });
    expect(res.status).toBe('interrupted');
    expect(fake.calls).toContain('qc');
    expect(fake.calls).not.toContain('register');
    expect(lastEntry().transitions!.at(-1)).toMatchObject({ from: 'running', to: 'interrupted', reason: 'disk full: ENOSPC: no space left on device, write' });
    // the report of the run's end is written all the same (the disk had room again)
    expect(writes).toBe(2);
    expect(fs.existsSync(path.join(outDir(ID).runs, res.runId, 'render-report.json'))).toBe(true);
  });

  it('a tool that runs out of space in a stage with retries ends the run interrupted after one attempt', async () => {
    fakePipeline({
      compose: async () => {
        throw new Error('ffmpeg exited 1: Error writing trailer of final.mp4: No space left on device');
      },
    });
    const res = await runPipeline(ID, { quality: 'draft', log: quiet() });
    expect(res.status).toBe('interrupted');
    expect(attemptsOf('compose')).toBe(1);
    expect(lastEntry().transitions!.at(-1)!.reason).toBe('disk full: ffmpeg exited 1: Error writing trailer of final.mp4: No space left on device');
  });

  it('a render job the disk check refuses ends the run interrupted, with the check’s figures as the reason', async () => {
    fakePipeline({
      render: async () => {
        throw new DiskAdmissionError('disk: need 3.1 GB (2.0 GB for this job, 0 B still to be written by the jobs in flight, 1.0 GB reserve), free 1.0 GB');
      },
    });
    const res = await runPipeline(ID, { quality: 'draft', log: quiet() });
    expect(res.status).toBe('interrupted');
    expect(lastEntry().transitions!.at(-1)!.reason).toBe('disk: need 3.1 GB (2.0 GB for this job, 0 B still to be written by the jobs in flight, 1.0 GB reserve), free 1.0 GB');
    expect(fake.calls).not.toContain('audio');
  });

  it('any other error still fails the run', async () => {
    fakePipeline({
      compose: async () => {
        throw new Error('ffmpeg exited 1: invalid filter graph');
      },
    });
    const res = await runPipeline(ID, { quality: 'draft', log: quiet() });
    expect(res.status).toBe('failed');
    expect(attemptsOf('compose')).toBe(2); // a transient failure keeps its retry
  });
});

describe('the sweep at the start of a run', () => {
  it('removes the temporary files of ended writers under the run lock, and spares a live writer’s', async () => {
    const base = outDir(ID).base;
    const put = (rel: string) => {
      const p = path.join(base, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, 'x');
      return p;
    };
    const dead = put('state/.state.json.4000000-0a0b0c0d.fae-tmp'); // pid above pid_max: ended
    const live = put(`state/.state.json.${process.pid}-0a0b0c0d.fae-tmp`);
    const oldEncode = put('shots/draft/S01.2026-01-01T00-00-00-000Z.partial.mp4');
    const oldFrames = put('frames/draft/S01/.f00003.png.2026-01-01T00-00-00-000Z.fae-tmp');
    const unknown = put('state/.state.json.who-knows.fae-tmp');
    fakePipeline();
    let seenDuringRun: boolean[] = [];
    fake.stages.validate = async () => void (seenDuringRun = [dead, live, oldEncode, oldFrames, unknown].map((p) => fs.existsSync(p)));
    expect((await runPipeline(ID, { quality: 'draft', log: quiet() })).status).toBe('succeeded');
    // already gone when the first stage ran
    expect(seenDuringRun).toEqual([false, true, false, false, true]);
  });
});
