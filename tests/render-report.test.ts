/**
 * The render report (runs/<runId>/render-report.json, src/pipeline/journal.ts; ADR-043) and the measurements behind it
 * (src/pipeline/resources.ts): per shot the backend, fallback, frames rendered / reused / discarded, ms per frame and
 * peak memory; per stage the wall time; render and encode throughput; the preflight summary and the downgrades; the
 * run's CPU time, peak memory and disk use; what it does not cover. A run writes it before the film is registered (the
 * version keeps a copy) and again when it ends, whatever the outcome. The memory and disk probes read a fake /proc.
 * The project is a copy of a testbed in a scratch projects tree (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR), never projects/.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSyncExitHooks } from '../src/core/exit-hooks.js';
import { Logger } from '../src/core/logger.js';
import { outDir, projectDir } from '../src/core/paths.js';
import { RENDER_REPORT_SCHEMA, buildRenderReport, openJournal, readRunJournal, type RenderReport, type RenderReportInput } from '../src/pipeline/journal.js';
import { loadRecord } from '../src/pipeline/production.js';
import { diskCheck, processTree, reapedChildrenCpuSeconds, resourceSampler, sampleRss, treeMemory } from '../src/pipeline/resources.js';
import type { RunContext } from '../src/pipeline/run-context.js';
import { runPipeline } from '../src/pipeline/runner.js';

type FakeStage = (ctx: RunContext) => Promise<unknown>;
const { fake, pick } = vi.hoisted(() => {
  const fake = { stages: {} as Record<string, FakeStage | undefined>, calls: [] as string[] };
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
vi.mock('../src/pipeline/stages/register.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/stages/register.js')>();
  return { ...o, registerStage: pick('register', o.registerStage) };
});

const ID = 'testbed-temporal-reference';
const SPEC = path.join(import.meta.dirname, '..', 'testbeds', ID, 'project.json');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-render-report-'));
const quiet = () => new Logger('render-report', { quiet: true });
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

// ------------------------------------------------------------------------------------------------ the builder

const AT = new Date('2026-12-18T10:00:00.000Z');
function input(over: Partial<RenderReportInput> = {}): RenderReportInput {
  return {
    projectId: 'p',
    runId: 'run-1',
    quality: 'final',
    ended: true,
    entry: {
      status: 'awaiting-approval',
      startedAt: '2026-12-18T09:00:00.000Z',
      finishedAt: '2026-12-18T09:30:00.000Z',
      stages: { render: { status: 'done', seconds: 1200.123 }, compose: { status: 'done', seconds: 40 }, qc: { status: 'done', seconds: 20 } },
      preflight: { ok: true, errors: 0, warnings: 1, reportSha256: 'a'.repeat(64) },
      downgrades: [{ kind: 'backend-fallback', subject: 'S02', requested: 'cycles', used: 'threejs', reason: 'no Blender' }],
      profile: { version: '1.0.0', hash: 'h' },
      options: { frames: 'png' },
      output: { bytes: 40 * 2 ** 20 },
    },
    shots: [
      { id: 'S01', frames: 100 },
      { id: 'S02', frames: 60 },
      { id: 'S03', frames: 90 },
    ],
    states: {
      S01: { frames: 100, msPerFrame: 3012.44, frameSet: { reused: 40, rendered: 60 } },
      S02: { frames: 60, msPerFrame: 2900, backend: 'threejs', fallback: 'no Blender for Cycles' },
      S03: { frames: 90, msPerFrame: 8200, backend: 'cycles', frameSet: { reused: 0, rendered: 90 } },
    },
    renderStats: { rendered: ['S01', 'S02'], cached: ['S03'], framesRendered: 120, seconds: 1200, workers: 2, limitedBy: 'memory' },
    jobs: {
      jobs: {
        'render-frames:S01': { kind: 'render-frames', shot: 'S01', state: 'done', attempts: 2, peakRssMB: 2100 },
        'render-frames:S02': { kind: 'render-frames', shot: 'S02', state: 'done', attempts: 1, peakRssMB: 1800 },
        'render-frames:S03': { kind: 'render-frames', shot: 'S03', state: 'done', attempts: 0, cached: true },
      },
      frames: { S01: { discard: 12 } },
      peakRssMB: 2300,
    },
    events: [
      { at: 'x', type: 'memory', job: 'render-frames:S02' },
      { at: 'x', type: 'frames.seek-nondeterministic', shot: 'S01', frame: 63 },
      { at: 'x', type: 'frames.nondeterministic', shot: 'S01', backend: 'threejs', frames: [42] },
      { at: 'x', type: 'job', job: 'render-frames:S01' },
    ],
    config: { frames: { persist: { final: 'png' } } },
    filmFrames: 250,
    resources: { samples: 12, peakRssMB: 2400, stagePeakRssMB: { render: 2300, compose: 900 }, nodePeakRssMB: 310, disk: { freeAtStart: 10e9, freeMin: 7e9, freeNow: 9e9 } },
    cpu: { userSeconds: 100.456, systemSeconds: 5, childrenSeconds: 2000 },
    now: () => AT,
    ...over,
  };
}

describe('the render report', () => {
  it('per shot: backend, fallback, frames rendered / reused / discarded, ms per frame, peak memory, attempts', () => {
    const r = buildRenderReport(input());
    expect(r).toMatchObject({ schema: RENDER_REPORT_SCHEMA, project: 'p', runId: 'run-1', quality: 'final', status: 'awaiting-approval', ended: true, writtenAt: AT.toISOString() });
    expect(r.shots).toEqual([
      {
        shot: 'S01',
        backend: 'threejs',
        cached: false,
        frames: 100,
        framesRendered: 60,
        framesReused: 40,
        framesDiscarded: 12,
        frameMode: 'png',
        msPerFrame: 3012.4,
        peakRssMB: 2100,
        attempts: 2,
        state: 'done',
      },
      {
        shot: 'S02',
        backend: 'threejs',
        fallback: 'no Blender for Cycles',
        cached: false,
        frames: 60,
        framesRendered: 60,
        framesReused: 0,
        framesDiscarded: 0,
        frameMode: 'streamed',
        msPerFrame: 2900,
        peakRssMB: 1800,
        attempts: 1,
        state: 'done',
      },
      {
        shot: 'S03',
        backend: 'cycles',
        cached: true,
        frames: 90,
        framesRendered: 0,
        framesReused: 0,
        framesDiscarded: 0,
        frameMode: 'png',
        msPerFrame: 8200,
        peakRssMB: null,
        attempts: 0,
        state: 'done',
      },
    ]);
  });

  // X19 O3: a resume after kill -9 deleted the frame an orphaned Blender wrote after the runner died (unrecorded), and
  // the report said framesDiscarded 0: the plan counts recorded frames only.
  it('frames discarded of a shot rendered in this run are those its backend deleted; of any other shot, the plan’s', () => {
    const shots = (states: RenderReportInput['states']) => buildRenderReport(input({ states })).shots.map((s) => [s.shot, s.framesDiscarded]);
    const base = input().states;
    expect(shots({ ...base, S01: { ...base.S01!, frameSet: { reused: 20, rendered: 80, discarded: 1 } } })).toEqual([
      ['S01', 1],
      ['S02', 0],
      ['S03', 0],
    ]);
    // a state written before the backend counted them: the plan's count
    expect(shots(base)[0]).toEqual(['S01', 12]);
    // a cached shot was not prepared by this run: its state's count is an earlier run's
    expect(shots({ ...base, S03: { ...base.S03!, frameSet: { reused: 0, rendered: 90, discarded: 5 } } })[2]).toEqual(['S03', 0]);
  });

  it('per stage the wall time; render and encode throughput; jobs per kind with their retries; the determinism findings', () => {
    const r = buildRenderReport(input());
    expect(r.stages).toEqual({ render: { status: 'done', seconds: 1200.12 }, compose: { status: 'done', seconds: 40 }, qc: { status: 'done', seconds: 20 } });
    expect(r.render).toEqual({
      seconds: 1200,
      workers: 2,
      limitedBy: 'memory',
      framesRendered: 120,
      framesPerSecond: 0.1,
      peakRssMB: 2300,
      jobs: { 'render-frames': { count: 3, done: 3, failed: 0, retries: 1 } },
      memoryWaits: 1,
    });
    expect(r.encode).toMatchObject({ frames: 250, bytes: 40 * 2 ** 20, seconds: 40, framesPerSecond: 6.25, mbPerSecond: 1 });
    expect(r.encode!.basis).toMatch(/compose stage/);
    expect(r.determinism).toEqual({ seekNondeterministic: [{ shot: 'S01', frame: 63 }], nondeterministic: [{ shot: 'S01', backend: 'threejs', frames: [42] }] });
  });

  it('the configuration, the preflight summary, the downgrades, CPU, memory and disk, and what it does not cover', () => {
    const r = buildRenderReport(input());
    expect(r.config).toEqual({ render: { frames: { persist: { final: 'png' } } }, renderConfig: null, profile: { version: '1.0.0', hash: 'h' }, options: { frames: 'png' } });
    expect(r.preflight).toEqual({ ok: true, errors: 0, warnings: 1, reportSha256: 'a'.repeat(64) });
    expect(r.downgrades).toHaveLength(1);
    expect(r.resources).toEqual({
      cpu: { userSeconds: 100.46, systemSeconds: 5, childrenSeconds: 2000 },
      peakRssMB: 2400,
      stagePeakRssMB: { render: 2300, compose: 900 },
      nodePeakRssMB: 310,
      samples: 12,
      disk: { freeAtStart: 10e9, freeMin: 7e9, freeAtEnd: 9e9, peakUsedBytes: 3e9 },
    });
    expect(r.limitations.join('\n')).toMatch(/transfer seconds are not part of a run/);
    expect(r.limitations.join('\n')).toMatch(/sampled every 2 s/);
    expect(r.limitations.join('\n')).toMatch(/CPU time of child processes counts only those that ended/);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it('says what it lacks: no jobs.json, no compose, nothing measured, written before the run ended', () => {
    const r = buildRenderReport(
      input({
        ended: false,
        jobs: null,
        resources: null,
        cpu: { userSeconds: 1, systemSeconds: 0, childrenSeconds: null },
        entry: { status: 'running', startedAt: 's', stages: { render: { status: 'failed', seconds: 3 } } },
      }),
    );
    expect(r.encode).toBeNull();
    expect(r.preflight).toBeNull();
    expect(r.downgrades).toEqual([]);
    expect(r.render.peakRssMB).toBeNull();
    expect(r.resources).toMatchObject({ peakRssMB: null, samples: 0, disk: { freeAtStart: null, peakUsedBytes: null }, cpu: { childrenSeconds: null } });
    expect(r.shots.every((s) => s.state === 'not-planned' && s.attempts === 0)).toBe(true);
    expect(r.limitations).toEqual(expect.arrayContaining([expect.stringMatching(/before the film was registered/), expect.stringMatching(/no jobs.json/)]));
    // a failed job says why
    const failed = buildRenderReport(input({ jobs: { jobs: { j: { kind: 'render-frames', shot: 'S01', state: 'failed', attempts: 3, error: { message: 'browser crashed' } } } } }));
    expect(failed.shots[0]).toMatchObject({ state: 'failed', attempts: 3, error: 'browser crashed' });
    // X19 O6: a long error keeps its start and its end (a Blender failure's exception), within 500 characters
    const blender = `blender failed for S01 (exit 1): Traceback (most recent call last): | ${'  File "/srv/fae/src/engines/cycles/blender/render_contract.py", line 669, in main | '.repeat(6)}TypeError: 'str' object cannot be interpreted as an integer | Blender quit`;
    const long = buildRenderReport(input({ jobs: { jobs: { j: { kind: 'render-frames', shot: 'S01', state: 'failed', attempts: 2, error: { message: blender } } } } })).shots[0]!.error!;
    expect(long.length).toBeLessThanOrEqual(500);
    expect(long.startsWith('blender failed for S01 (exit 1)')).toBe(true);
    expect(long, 'the exception line is lost').toContain("TypeError: 'str' object cannot be interpreted as an integer");
  });

  it('reads the run journal it is built from, leaving out what cannot be read', () => {
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'journal-out'));
    try {
      const run = { projectId: 'p', runId: 'r1', journal: openJournal('p', 'r1') };
      expect(readRunJournal(run)).toEqual({ jobs: null, events: [] });
      fs.mkdirSync(run.journal.dir, { recursive: true });
      fs.writeFileSync(path.join(run.journal.dir, 'jobs.json'), JSON.stringify({ jobs: { a: { kind: 'render-frames', state: 'done', attempts: 1 } } }));
      fs.writeFileSync(path.join(run.journal.dir, 'events.jsonl'), '{"type":"memory"}\n{"type":"job"\n[1]\n\n{"type":"job"}\n');
      const j = readRunJournal(run);
      expect(Object.keys(j.jobs!.jobs)).toEqual(['a']);
      expect(j.events).toEqual([{ type: 'memory' }, { type: 'job' }]); // a line cut short and a non-object are left out
      fs.writeFileSync(path.join(run.journal.dir, 'jobs.json'), '{"jobs": 3}');
      expect(readRunJournal(run).jobs).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

// ------------------------------------------------------------------------------------------------ the run writes it

const fakePipeline = (over: Record<string, FakeStage> = {}) => {
  fake.stages = {
    validate: async () => undefined,
    'script-approval': async () => ({ scriptApproved: true }),
    preflight: async (ctx) => {
      ctx.entry.preflight = { ok: true, errors: 0, warnings: 2 };
      return {};
    },
    runtime: async () => 'fake-runtime',
    framing: async () => undefined,
    render: async (ctx) => {
      ctx.renderStats.rendered.push('S01');
      ctx.renderStats.framesRendered = 30;
      ctx.renderStats.seconds = 3;
      return [];
    },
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
const reportOf = (runId: string): RenderReport => JSON.parse(fs.readFileSync(path.join(outDir(ID).runs, runId, 'render-report.json'), 'utf8'));

describe('a run writes its render report', () => {
  beforeEach(() => {
    vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
    fs.rmSync(projectDir(ID), { recursive: true, force: true });
    fs.rmSync(outDir(ID).base, { recursive: true, force: true });
    fs.mkdirSync(projectDir(ID), { recursive: true });
    fs.copyFileSync(SPEC, path.join(projectDir(ID), 'project.json'));
    fake.stages = {};
    fake.calls = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    runSyncExitHooks();
  });

  it('before the film is registered (the version copies it) and again when the run ends', async () => {
    let atRegister: RenderReport | undefined;
    fakePipeline({
      register: async (ctx) => {
        atRegister = reportOf(ctx.runId);
        ctx.entry.evidence = { ...ctx.entry.evidence, registered: 1 };
        return { file: 'film.mp4', sha256: 'f'.repeat(64), bytes: 1, duration: 1, version: 1 };
      },
    });
    const res = await runPipeline(ID, { quality: 'draft', log: quiet() });
    expect(res.status).toBe('succeeded');
    expect(atRegister).toMatchObject({ schema: RENDER_REPORT_SCHEMA, status: 'running', ended: false, quality: 'draft' });
    expect(Object.keys(atRegister!.stages)).toEqual(['validate', 'script-approval', 'preflight', 'runtime', 'framing', 'render', 'audio', 'captions', 'compose', 'qc']);
    const r = reportOf(res.runId);
    expect(r).toMatchObject({ status: 'succeeded', ended: true, preflight: { ok: true, errors: 0, warnings: 2 }, render: { framesRendered: 30, seconds: 3, framesPerSecond: 10 } });
    expect(r.stages.register).toMatchObject({ status: 'done' });
    expect(r.shots.map((s) => s.shot)).toEqual(['S01', 'S02', 'S03']);
    expect(r.config.render).toMatchObject({ frames: expect.any(Object) }); // config/render.json as the run read it
    expect(r.resources.cpu.userSeconds).toBeGreaterThan(0);
    if (process.platform === 'linux') {
      expect(r.resources.samples).toBeGreaterThan(0);
      expect(r.resources.peakRssMB).toBeGreaterThan(0);
      expect(r.resources.disk.freeAtStart).toBeGreaterThan(0);
    }
    expect(loadRecord(ID).history.at(-1)!.status).toBe('succeeded');
  });

  it('the copy the version keeps (written before register) has the encode throughput, from the composed film on disk', async () => {
    let atRegister: RenderReport | undefined;
    fakePipeline({
      compose: async (ctx) => {
        fs.mkdirSync(path.dirname(ctx.finalFile!), { recursive: true });
        fs.writeFileSync(ctx.finalFile!, Buffer.alloc(3 * 2 ** 20)); // a 3 MiB film
        await new Promise((r) => setTimeout(r, 20)); // a stage with a wall time
        ctx.entry.evidence = { ...ctx.entry.evidence, video: { ok: true, at: new Date().toISOString() } };
        return ctx.finalFile!;
      },
      register: async (ctx) => {
        atRegister = reportOf(ctx.runId);
        ctx.entry.evidence = { ...ctx.entry.evidence, registered: 1 };
        return { file: ctx.finalFile!, sha256: 'f'.repeat(64), bytes: 5, duration: 1, version: 1 };
      },
    });
    const res = await runPipeline(ID, { quality: 'draft', log: quiet() });
    expect(res.status).toBe('succeeded');
    expect(atRegister!.ended).toBe(false);
    expect(atRegister!.encode).toMatchObject({ bytes: 3 * 2 ** 20, frames: expect.any(Number) });
    expect(atRegister!.encode!.mbPerSecond).toBeGreaterThan(0);
    // once registered, the record's figure is the one the run reports
    expect(reportOf(res.runId).encode).toMatchObject({ bytes: 5 });
  });

  it('when the run fails or stops early, with what it reached', async () => {
    fakePipeline({
      render: async () => {
        throw new Error('the browser would not start');
      },
    });
    const failed = await runPipeline(ID, { quality: 'draft', log: quiet() });
    expect(failed.status).toBe('failed');
    expect(reportOf(failed.runId)).toMatchObject({ status: 'failed', ended: true, stages: { render: { status: 'failed' } } });
    fakePipeline();
    const stopped = await runPipeline(ID, { quality: 'draft', log: quiet(), stopAfter: 'preflight' });
    expect(stopped.status).toBe('stopped');
    expect(Object.keys(reportOf(stopped.runId).stages)).toEqual(['validate', 'script-approval', 'preflight']);
  });

  it('a report that cannot be written is logged and changes nothing about the run', async () => {
    fakePipeline({
      qc: async (ctx) => {
        // a directory where the report goes: its atomic rename fails
        fs.mkdirSync(path.join(ctx.journal.dir, 'render-report.json', 'x'), { recursive: true });
        ctx.entry.evidence = { ...ctx.entry.evidence, qc: 'pass' };
        return { status: 'pass', production: { state: 'ready', blockers: [] } };
      },
    });
    const warnings: string[] = [];
    const log = quiet();
    const warn = log.warn.bind(log);
    vi.spyOn(log, 'warn').mockImplementation((msg: string, data?: unknown) => (warnings.push(msg), warn(msg, data as Record<string, unknown>)));
    const res = await runPipeline(ID, { quality: 'draft', log });
    expect(res.status).toBe('succeeded');
    expect(warnings.filter((w) => w.startsWith('could not write the render report'))).toHaveLength(2);
  });
});

// ------------------------------------------------------------------------------------------------ measurements

describe('measurements (a fake /proc)', () => {
  const proc = (procs: Record<number, { ppid: number; rssKB?: number; hwmKB?: number }>, self?: { cutime: number; cstime: number }) => {
    const dir = fs.mkdtempSync(path.join(root, 'proc-'));
    for (const [pid, p] of Object.entries(procs)) {
      fs.mkdirSync(path.join(dir, pid));
      // /proc/<pid>/stat: pid (comm) state ppid …; the command may hold spaces and parentheses
      fs.writeFileSync(path.join(dir, pid, 'stat'), `${pid} (node (worker) x) S ${p.ppid} 1 1 0 -1 0 0 0 0 0 0 0 0 0 0\n`);
      fs.writeFileSync(path.join(dir, pid, 'status'), `Name:\tnode\nVmHWM:\t ${p.hwmKB ?? p.rssKB ?? 0} kB\nVmRSS:\t ${p.rssKB ?? 0} kB\n`);
    }
    if (self) {
      fs.mkdirSync(path.join(dir, 'self'));
      // utime stime cutime cstime are fields 14–17 (clock ticks, 100 per second)
      fs.writeFileSync(path.join(dir, 'self', 'stat'), `1 (node) S 0 1 1 0 -1 0 0 0 0 0 10 20 ${self.cutime} ${self.cstime} 0\n`);
    }
    return dir;
  };

  it('samples a process (VmRSS, VmHWM) and its tree (children of children, summed)', () => {
    const dir = proc({ 100: { ppid: 1, rssKB: 512_000, hwmKB: 600_000 }, 101: { ppid: 100, rssKB: 1_024_000 }, 102: { ppid: 101, rssKB: 256_000 }, 200: { ppid: 1, rssKB: 999_999 } });
    expect(sampleRss(100, dir)).toEqual({ pid: 100, rssMB: 500, peakMB: 585.9375 });
    expect(sampleRss(999, dir)).toBeNull();
    expect(processTree(100, dir).sort()).toEqual([100, 101, 102]);
    expect(treeMemory(100, dir)).toEqual({ mb: 1750, processes: 3, basis: 'sum of VmRSS' });
    expect(treeMemory(999, dir)).toBeNull();
  });

  it('reads the CPU time of reaped children, and gives null where /proc is not', () => {
    expect(reapedChildrenCpuSeconds(proc({}, { cutime: 1500, cstime: 250 }))).toBe(17.5);
    expect(reapedChildrenCpuSeconds(path.join(root, 'no-proc'))).toBeNull();
  });

  it('a sampler keeps the peaks (overall, per stage, the node process) and the lowest free space', () => {
    let mb = 100;
    let free: number | null = 5000;
    const s = resourceSampler('/out', { tree: () => ({ mb, processes: 1, basis: 'sum of VmRSS' }), self: () => ({ pid: 1, rssMB: 50, peakMB: 80 }), free: () => free });
    s.sample('render');
    mb = 900;
    free = 3000;
    s.sample('render');
    mb = 300;
    free = 4000;
    s.sample('compose');
    free = null; // unknown: the lowest stays
    s.sample(null);
    expect(s.summary()).toEqual({ samples: 4, peakRssMB: 900, stagePeakRssMB: { render: 900, compose: 300 }, nodePeakRssMB: 80, disk: { freeAtStart: 5000, freeMin: 3000, freeNow: null } });
  });

  it('the disk check counts the job, the bytes in flight and the reserve (MiB); an unknown free space is not checked', () => {
    const MiB = 2 ** 20;
    // 100 MB for the job, 50 (then 150) MB in flight, a 100 MiB reserve (104.9 MB)
    expect(diskCheck({ dir: '/out', bytes: 100e6, inFlight: 50e6, reserveMB: 100, free: () => 300e6 })).toMatchObject({ ok: true, need: 150e6 + 100 * MiB, free: 300e6 });
    const no = diskCheck({ dir: '/out', bytes: 100e6, inFlight: 150e6, reserveMB: 100, free: () => 300e6 });
    expect(no).toMatchObject({ ok: false, need: 250e6 + 100 * MiB });
    expect(no.detail).toBe('need 355 MB (100 MB for this job, 150 MB still to be written by the jobs in flight, 105 MB reserve), free 300 MB');
    expect(diskCheck({ dir: '/out', bytes: 2e9, reserveMB: 0, free: () => 1e9 }).detail).toBe('need 2.00 GB (2.00 GB for this job, 0 MB reserve), free 1.00 GB');
    expect(diskCheck({ dir: '/out', bytes: 1, reserveMB: 100, free: () => null })).toMatchObject({ ok: true, detail: expect.stringMatching(/^free space unknown \(not checked\)/) });
  });
});
