/**
 * The render-backend interface (ADR-046, docs/production/adr/ADR-046-render-backend-interface.md).
 *
 * The registry holds one backend per name the configuration and the spec accept; what each backend adds to a shot's
 * key, what its jobs hold and how often they are tried are what the render stage and the job planner did before the
 * interface; `settings(quality)` reports the published tier profiles; the capabilities are those of the ADR's table and
 * of the look library.
 *
 * Conformance: a third backend, defined only in this file (no file under src/ names it), is planned by the real
 * planBackends, rendered by the real render stage, shot renderer, job planner and scheduler (it writes a synthetic MP4
 * with ffmpeg; the real verifyShotFile checks it) and cached on the next run. Only the browser session is a fake, and
 * the stub is registered through the stage's dependencies (`backends`, `planBackends`). Needs ffmpeg; skipped without.
 */
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { RenderBackendName, loadRenderConfig } from '../src/core/config.js';
import { Logger, type LogLevel, type LogRecord } from '../src/core/logger.js';
import { ATMOSPHERE_PROFILES } from '../src/core/look/index.js';
import { outDir, paths } from '../src/core/paths.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { GRADE_SOURCES, cyclesAssetPinsHash, cyclesSourceHash, gradeSourceHash, profileFor, renderSize } from '../src/engines/cycles/index.js';
import type { CheckResult } from '../src/engines/qc/index.js';
import { QUALITY, QUALITY_VERSIONS, profileHash, type QualityName } from '../src/engines/render/index.js';
import type { RenderShotResult, RuntimeSession } from '../src/engines/render/host/index.js';
import { run } from '../src/lib/media/ffmpeg.js';
import { backendChecks, backendIssues, planBackends } from '../src/pipeline/backends.js';
import { verifyShotFile, visualShotKey } from '../src/pipeline/cache.js';
import { openJournal } from '../src/pipeline/journal.js';
import { BLENDER_MEMORY_MB, RENDER_RETRY } from '../src/pipeline/jobs.js';
import { loadSpec, type HistoryEntry } from '../src/pipeline/production.js';
import { cyclesBackend, cyclesSalt } from '../src/pipeline/render-backends/cycles.js';
import {
  RENDER_BACKENDS,
  RENDER_FEATURES,
  backendOf,
  fallbackBackend,
  type BackendCapabilities,
  type RenderBackend,
  type ShotPlan,
  type ShotRenderRequest,
} from '../src/pipeline/render-backends/index.js';
import { threejsBackend } from '../src/pipeline/render-backends/threejs.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import { frameModeFor, frameModeOf, framePolicy } from '../src/pipeline/shot-render.js';
import { loadState, shotFile } from '../src/pipeline/state.js';
import { SHOT_ATTEMPTS, renderStage, type RenderStageDeps } from '../src/pipeline/stages/render.js';

const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0 && spawnSync('ffprobe', ['-hide_banner', '-version']).status === 0;
const ID = 'testbed-temporal-reference';
const RUNTIME = 'runtime-under-test';
const ADR = 'docs/production/adr/ADR-046-render-backend-interface.md';
/** The third backend's name: a name no file under src/ carries (checked below). */
const STUB = 'conformance-stub' as RenderBackendName;
const SALT = { backend: 'conformance-stub', tool: '1.0' };
const TIERS = Object.keys(QUALITY) as QualityName[];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-render-backends-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/** A logger that keeps its records, and its children's, in memory. */
class MemLog extends Logger {
  constructor(
    readonly records: LogRecord[] = [],
    private readonly where = 'test',
  ) {
    super(where, { quiet: true });
  }
  override child(scope: string): MemLog {
    return new MemLog(this.records, `${this.where}:${scope}`);
  }
  override log(level: LogLevel, msg: string, data?: Record<string, unknown>) {
    this.records.push({ ts: new Date().toISOString(), level, scope: this.where, msg, data });
    super.log(level, msg, data);
  }
}

/** The testbed's spec, validated (no output directory needed). */
function testbedSpec(): ProductionSpec {
  return parseProductionSpec(JSON.parse(fs.readFileSync(path.join(paths.testbeds, ID, 'project.json'), 'utf8')));
}

/** `ids` of `spec` ask for the stub (in memory: the spec's closed enum would refuse the name on disk). */
function askStub(spec: ProductionSpec, ids: readonly string[]): ProductionSpec {
  for (const s of spec.shots) if (ids.includes(s.id)) s.render = { ...s.render, backend: STUB };
  return spec;
}

interface StubPlan extends ShotPlan {
  salt: Record<string, unknown>;
}

const DIAGNOSTICS = { ok: true, controls: [], unknownTracks: [], drawCalls: 0, triangles: 0, lights: 0, errors: [] } as unknown as RenderShotResult['diagnostics'];

/**
 * The third backend: opt-in (switched on by FAE_STUB_BACKEND=1 in the env the planner is given), its own blockers and
 * preparation, a key salt, one ffmpeg slot and 64 MB per job, one attempt, and a render that writes a synthetic MP4
 * (ffmpeg testsrc2 at the run's size and frame count), verifies it and moves it into place. `unverified` skips the
 * verification and writes one frame too few (the shot renderer must catch it); `elsewhere` verifies its file but leaves
 * it beside the shot file and returns that path (the shot renderer must refuse it).
 */
function stubBackend(o: { blockers?: (shot: string) => string[]; refuse?: string; unverified?: boolean; elsewhere?: boolean } = {}) {
  const requests: ShotRenderRequest[] = [];
  const prepared: string[][] = [];
  const peak = { now: 0, max: 0 };
  const backend: RenderBackend<StubPlan> = {
    name: STUB,
    label: 'Stub',
    capabilities: Object.fromEntries(RENDER_FEATURES.map((f) => [f, 'none'])) as unknown as BackendCapabilities,
    frames: 'configurable',
    job: { slots: { chromium: 1, ffmpeg: 1, memMB: 64 }, retry: { attempts: 1, backoffMs: 0 } },
    models: false,
    switch: { on: (env) => env.FAE_STUB_BACKEND === '1', off: 'the stub backend is switched off (FAE_STUB_BACKEND=1)' },
    settings: (quality) => ({ backend: STUB, quality, profile: { name: 'stub', hash: 'stub' }, values: { width: QUALITY[quality].width, height: QUALITY[quality].height } }),
    blockers: (_spec, shot) => o.blockers?.(shot.id) ?? [],
    async prepare(input) {
      prepared.push(input.shots);
      return o.refuse ? { refused: o.refuse } : { plan: { backend: STUB, salt: SALT } };
    },
    keySalt: (plan) => plan.salt,
    async render(req) {
      requests.push(req);
      peak.max = Math.max(peak.max, ++peak.now);
      try {
        const { width, height } = req.ctx.quality;
        const n = req.timing.renderFrames - (o.unverified ? 1 : 0);
        const part = `${req.outFile}.${req.runTag}.stub.mp4`;
        fs.mkdirSync(path.dirname(req.outFile), { recursive: true });
        const t0 = Date.now();
        await run('ffmpeg', [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          `testsrc2=size=${width}x${height}:rate=${req.ctx.spec.format.fps}`,
          '-frames:v',
          String(n),
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          part,
        ]);
        for (let f = 0; f < n; f++) req.onFrame(f, req.timing.renderFrames);
        if (!o.unverified) await req.verify(part);
        const file = o.elsewhere ? `${req.outFile}.elsewhere.mp4` : req.outFile;
        fs.renameSync(part, file);
        const seconds = (Date.now() - t0) / 1000;
        return { result: { file, frames: n, seconds, msPerFrame: (seconds * 1000) / n, diagnostics: DIAGNOSTICS, framing: [] } };
      } finally {
        peak.now--;
      }
    },
    checks(spec, shots): CheckResult[] {
      const mine = spec.shots.filter((s) => shots[s.id]?.backend === STUB).map((s) => s.id);
      return mine.length ? [{ id: 'stub-shots', title: 'Shots the stub backend drew', status: 'pass', detail: mine.join(', ') }] : [];
    },
  };
  return { backend: backend as unknown as RenderBackend, requests, prepared, peak };
}

describe('the registry', () => {
  it('holds one backend per name the configuration and the spec accept, the fallback first', () => {
    expect(RENDER_BACKENDS.map((b) => b.name)).toEqual(RenderBackendName.options);
    expect(fallbackBackend()).toBe(threejsBackend);
    expect(backendOf('threejs')).toBe(threejsBackend);
    expect(backendOf('cycles')).toBe(cyclesBackend);
    expect(() => backendOf('nothing')).toThrow('no render backend named "nothing" (registered: threejs, cycles)');
    expect(() => fallbackBackend([cyclesBackend as unknown as RenderBackend])).toThrow(/exactly one fallback backend, has 0/);
    expect(() => fallbackBackend([threejsBackend, { ...threejsBackend, name: STUB }] as RenderBackend[])).toThrow(/has 2 \(threejs, conformance-stub\)/);
    for (const b of RENDER_BACKENDS) expect(Object.isFrozen(b), b.name).toBe(true);
  });

  it('declares every feature, as the ADR table and the look library say', () => {
    const lines = fs.readFileSync(ADR, 'utf8').split('\n');
    const header = lines.find((l) => l.startsWith('| Feature |'));
    expect(header, 'the capability table of the ADR').toBeDefined();
    expect(
      header!
        .split('|')
        .map((c) => c.trim())
        .slice(2, 2 + RENDER_BACKENDS.length),
    ).toEqual(RENDER_BACKENDS.map((b) => b.label));
    const row = new RegExp(`^\\| \`(${RENDER_FEATURES.join('|')})\` \\|(.*)$`);
    const table = new Map<string, string[]>();
    for (const l of lines) {
      const m = row.exec(l);
      if (m)
        table.set(
          m[1],
          m[2]
            .split('|')
            .map((c) => c.trim())
            .slice(0, RENDER_BACKENDS.length),
        );
    }
    expect([...table.keys()]).toEqual([...RENDER_FEATURES]);
    for (const [i, b] of RENDER_BACKENDS.entries()) {
      expect(Object.keys(b.capabilities).sort(), b.name).toEqual([...RENDER_FEATURES].sort());
      for (const f of RENDER_FEATURES) expect(table.get(f)![i], `${b.name} ${f}`).toBe(b.capabilities[f]);
    }
    // the look library's atmosphere profiles say the same of volumetrics, per renderer
    expect(ATMOSPHERE_PROFILES.length).toBeGreaterThan(0);
    for (const a of ATMOSPHERE_PROFILES) for (const b of RENDER_BACKENDS) expect(a.renderers[b.name], `${a.id} ${b.name}`).toBe(b.capabilities.volumetrics);
  });
});

describe('what the stage and the planner get from a backend is what they computed before the interface', () => {
  it('Three.js adds nothing to a key without shared models (keys unchanged), the models with them', () => {
    const spec = testbedSpec();
    expect(threejsBackend.keySalt({ backend: 'threejs' }, { shot: spec.shots[0] })).toBeUndefined();
    const models = { lead: 'lead-0123456789abcdef.glb' };
    expect(threejsBackend.keySalt({ backend: 'threejs' }, { shot: spec.shots[0], models })).toEqual({ models });
    for (const s of spec.shots) {
      expect(visualShotKey(spec, s.id, RUNTIME, 'draft', threejsBackend.keySalt({ backend: 'threejs' }, { shot: spec.shots[0] }))).toBe(visualShotKey(spec, s.id, RUNTIME, 'draft'));
      expect(visualShotKey(spec, s.id, RUNTIME, 'draft', threejsBackend.keySalt({ backend: 'threejs' }, { shot: spec.shots[0], models }))).toBe(
        visualShotKey(spec, s.id, RUNTIME, 'draft', { models }),
      );
    }
  });

  it('Cycles adds the salt its plan carries, made as before: profile, Blender minor version, adapter sources, asset pins (not the device)', () => {
    const profile = profileFor(loadRenderConfig(), 'draft');
    const salt = cyclesSalt(profile, '5.0.1');
    expect(salt).toEqual({ backend: 'cycles', source: cyclesSourceHash(), assets: cyclesAssetPinsHash(), profile, blender: '5.0' });
    const plan = { backend: 'cycles' as const, blender: { path: '/opt/blender-under-test/blender', version: '5.0.1' } as never, device: 'gpu', profile, salt };
    expect(cyclesBackend.keySalt(plan, { shot: { tracks: {} }, models: { lead: 'ignored.glb' } })).toBe(salt);
  });

  // regression: the shared post stage writes the file of such a shot, and a change of it reused the old file
  it('a Cycles shot with a look or a post track also has the post stage in its key', () => {
    const profile = profileFor(loadRenderConfig(), 'draft');
    const salt = cyclesSalt(profile, '5.0.1');
    const plan = { backend: 'cycles' as const, blender: { path: '/opt/blender-under-test/blender', version: '5.0.1' } as never, device: 'cpu', profile, salt };
    const graded = { ...salt, grade: gradeSourceHash() };
    const flash: Array<[number, number]> = [
      [0, 0],
      [0.5, 1],
      [0.6, 0],
    ];
    expect(cyclesBackend.keySalt(plan, { shot: { tracks: { 'post.flash': flash } } })).toEqual(graded);
    expect(cyclesBackend.keySalt(plan, { shot: { tracks: {}, look: { grade: 'any@1.0.0' } } })).toEqual(graded);
    expect(cyclesBackend.keySalt(plan, { shot: { tracks: {} }, look: { grade: 'any@1.0.0' } })).toEqual(graded);
    expect(cyclesBackend.keySalt(plan, { shot: { tracks: { 'screen.on': flash } } })).toBe(salt);
    // the hash reads the two files of the stage
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-grade-'));
    try {
      for (const f of GRADE_SOURCES) {
        fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
        fs.copyFileSync(f, path.join(root, f));
      }
      expect(gradeSourceHash(root)).toBe(gradeSourceHash());
      for (const f of GRADE_SOURCES) {
        const before = gradeSourceHash(root);
        fs.appendFileSync(path.join(root, f), '\n');
        expect(gradeSourceHash(root), f).not.toBe(before);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // regression: the look of the whole production was in no key, so a film with another look reused the shots of the old one
  it('the look of the production is in the key of every shot, and a production without one keeps its keys', () => {
    const spec = testbedSpec();
    const key = (look?: (typeof spec)['look']) => visualShotKey({ ...spec, look }, spec.shots[0].id, RUNTIME, 'draft');
    expect(spec.look).toBeUndefined();
    expect(new Set([key(), key({ grade: 'one@1.0.0' }), key({ grade: 'two@1.0.0' })]).size).toBe(3);
  });

  it('a job holds the slots and memory, and is tried as often, as the planner had it', () => {
    expect(threejsBackend.job).toEqual({ slots: { chromium: 1 }, retry: { attempts: 3, backoffMs: 0 } });
    expect(cyclesBackend.job).toEqual({ slots: { chromium: 1, blender: 1, memMB: 1900 }, retry: { attempts: 2, backoffMs: 0 } });
    expect(BLENDER_MEMORY_MB).toBe(1900);
    expect(RENDER_RETRY).toEqual({ threejs: threejsBackend.job.retry, cycles: cyclesBackend.job.retry });
    expect(SHOT_ATTEMPTS).toBe(3);
    // the limit of ADR-046: every backend's scene comes from the Three.js runtime, so every job holds a browser
    for (const b of RENDER_BACKENDS) expect(b.job.slots.chromium, b.name).toBe(1);
  });

  it('frames: Cycles always keeps them; Three.js as --frames, the tier and a frame range say', () => {
    expect([threejsBackend.frames, cyclesBackend.frames]).toEqual(['configurable', 'always']);
    expect([threejsBackend.models, cyclesBackend.models]).toEqual([true, false]);
    const persist = { ...framePolicy().persist, draft: 'none' as const, final: 'png' as const };
    const opts = (o: Partial<RunOptions>) => ({ quality: 'draft' as QualityName, ...o });
    expect(frameModeOf(opts({}), 'cycles', persist)).toBe('png');
    expect(frameModeOf(opts({ frames: 'none' }), 'cycles', persist)).toBe('png');
    expect(frameModeOf(opts({}), 'threejs', persist)).toBe('none');
    expect(frameModeOf(opts({ quality: 'final' }), 'threejs', persist)).toBe('png');
    expect(frameModeOf(opts({ frames: 'png' }), 'threejs', persist)).toBe('png');
    expect(frameModeOf(opts({ quality: 'final', frames: 'none' }), 'threejs', persist)).toBe('none');
    expect(frameModeOf(opts({ frameRange: { first: 0, last: 3 } }), 'threejs', persist)).toBe('png');
    expect(frameModeFor(opts({}), 'always', persist)).toBe('png');
    expect(frameModeFor(opts({}), 'configurable', persist)).toBe('none');
  });
});

describe('settings(quality): the published profile of each tier', () => {
  const published = JSON.parse(fs.readFileSync('src/engines/render/quality-snapshots.json', 'utf8')) as Record<string, Record<string, Array<{ version: string; hash: string }>>>;
  for (const q of TIERS)
    it(q, () => {
      const t = threejsBackend.settings(q);
      expect(t).toEqual({ backend: 'threejs', quality: q, profile: { name: q, version: QUALITY_VERSIONS[q], hash: profileHash(QUALITY[q]) }, values: { ...QUALITY[q] } });
      const cfg = loadRenderConfig();
      const p = profileFor(cfg, q);
      const c = cyclesBackend.settings(q, cfg);
      expect(c).toEqual({ backend: 'cycles', quality: q, profile: { name: p.name, hash: profileHash(p.spec) }, values: { ...p.spec, ...renderSize(QUALITY[q].width, QUALITY[q].height, p.spec) } });
      expect(cyclesBackend.settings(q)).toEqual(c);
      for (const s of [t, c]) {
        const newest = published[s.backend][s.profile.name].at(-1)!;
        expect(newest.hash, `${s.backend} ${s.profile.name}`).toBe(s.profile.hash);
        if (s.profile.version) expect(newest.version).toBe(s.profile.version);
        for (const [k, v] of Object.entries(s.values)) expect(['number', 'boolean', 'string'], `${s.backend} ${k}`).toContain(typeof v);
      }
    });
});

describe('planning and QC ask every registered backend (a stub registered in the test)', () => {
  const warnings = (log: MemLog) => log.records.filter((r) => r.level === 'warn').map((r) => `${r.msg}: ${String(r.data?.detail)}`);

  it('switched off: the shots that asked for it fall back with its reason, and it is not prepared', async () => {
    const stub = stubBackend();
    const log = new MemLog();
    const plan = await planBackends(askStub(testbedSpec(), ['S01', 'S02']), 'draft', log, {}, [...RENDER_BACKENDS, stub.backend]);
    const off = 'the stub backend is switched off (FAE_STUB_BACKEND=1)';
    expect(plan.shots).toEqual({ S01: { backend: 'threejs', fallback: off }, S02: { backend: 'threejs', fallback: off }, S03: { backend: 'threejs' } });
    expect(plan.fallbacks).toEqual([`S01: ${off}`, `S02: ${off}`]);
    expect(warnings(log)).toEqual([`shot falls back to the Three.js backend: S01: ${off}`, `shot falls back to the Three.js backend: S02: ${off}`]);
    expect(stub.prepared).toEqual([]);
  });

  it('switched on: its blockers and its preparation decide, once per run, for the shots it can draw', async () => {
    const stub = stubBackend({ blockers: (id) => (id === 'S02' ? ['needs a thing the shot lacks'] : []) });
    const spec = askStub(testbedSpec(), ['S01', 'S02']);
    const plan = await planBackends(spec, 'draft', new MemLog(), { FAE_STUB_BACKEND: '1' }, [...RENDER_BACKENDS, stub.backend]);
    expect(plan.shots).toEqual({
      S01: { backend: STUB, salt: SALT },
      S02: { backend: 'threejs', fallback: 'not supported by the Stub backend: needs a thing the shot lacks' },
      S03: { backend: 'threejs' },
    });
    expect(stub.prepared).toEqual([['S01']]);
    expect(backendIssues(spec, [...RENDER_BACKENDS, stub.backend])).toEqual([
      { severity: 'warning', shot: 'S02', message: `render.backend "${STUB}" → Three.js: not supported by the Stub backend: needs a thing the shot lacks` },
    ]);
  });

  it('a preparation that refuses sends its shots to the fallback with its reason', async () => {
    const stub = stubBackend({ refuse: 'no stub tool on this machine' });
    const plan = await planBackends(askStub(testbedSpec(), ['S03']), 'draft', new MemLog(), { FAE_STUB_BACKEND: '1' }, [...RENDER_BACKENDS, stub.backend]);
    expect(plan.shots.S03).toEqual({ backend: 'threejs', fallback: 'no stub tool on this machine' });
    expect(plan.fallbacks).toEqual(['S03: no stub tool on this machine']);
  });

  it('a name no registered backend has falls back (never a plan naming an unknown backend)', async () => {
    const plan = await planBackends(askStub(testbedSpec(), ['S02']), 'draft', new MemLog(), {}, RENDER_BACKENDS);
    expect(plan.shots.S02).toEqual({ backend: 'threejs', fallback: `no render backend named "${STUB}" is registered` });
  });

  it('QC lists each backend’s shots under its label and runs its own checks', () => {
    const stub = stubBackend();
    const spec = testbedSpec();
    const checks = backendChecks(spec, { S01: { backend: STUB }, S02: { backend: 'threejs', fallback: 'switched off' } }, [...RENDER_BACKENDS, stub.backend]);
    expect(checks).toEqual([
      { id: 'render-backends', title: 'Every shot drawn by the backend it asked for', status: 'warn', detail: 'three.js: S02, S03; cycles: —; stub: S01; fell back: S02: switched off' },
      { id: 'stub-shots', title: 'Shots the stub backend drew', status: 'pass', detail: 'S01' },
    ]);
  });
});

describe('no shared code names a backend', () => {
  it('no file under src/ names the stub backend', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile() && fs.readFileSync(p).includes(STUB)) hits.push(p);
      }
    };
    walk('src');
    expect(hits).toEqual([]);
  });

  it('the render stage, the job planner, the shot renderer and the scheduler name no backend outside comments', () => {
    for (const f of ['src/pipeline/stages/render.ts', 'src/pipeline/jobs.ts', 'src/pipeline/shot-render.ts', 'src/pipeline/scheduler.ts']) {
      let code = fs
        .readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/\s\/\/ .*$/gm, '')
        // module paths (shot-render.ts re-exports the Three.js frame helpers from render-backends/threejs.ts)
        .replace(/^.*\bfrom '[^']*';$/gm, '');
      // gate E4 of the plan: no quoted backend name at all, the retry table included (its keys are identifiers)
      expect(code.match(/(['"`])(threejs|cycles)\1/gi) ?? [], f).toEqual([]);
      // the one table kept by name: RENDER_RETRY stays exported with an entry per backend (ADR-046); planJobs reads `needsOf`
      if (f.endsWith('jobs.ts')) code = code.replace(/export const RENDER_RETRY\b[\s\S]*?\n\}[^\n]*\);/, '');
      expect(code.match(/\b(threejs|cycles)\b/gi) ?? [], f).toEqual([]);
    }
  });

  it('every other pipeline module that names a backend in code is listed in the ADR’s "What stays outside"', () => {
    const adr = fs.readFileSync(ADR, 'utf8');
    const start = adr.indexOf('## What stays outside');
    const outside = adr.slice(start, adr.indexOf('\n## ', start + 1));
    expect(start, 'the section of the ADR').toBeGreaterThan(0);
    const named: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (p !== path.join('src', 'pipeline', 'render-backends')) walk(p);
        } else if (e.name.endsWith('.ts')) {
          const code = fs
            .readFileSync(p, 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/^\s*\/\/.*$/gm, '')
            .replace(/\s\/\/ .*$/gm, '');
          if (/(['"`])(threejs|cycles)\1/.test(code)) named.push(path.relative(path.join('src', 'pipeline'), p).split(path.sep).join('/'));
        }
      }
    };
    walk(path.join('src', 'pipeline'));
    // the negative control: the walk finds the modules that are known to name a backend
    expect(named).toEqual(expect.arrayContaining(['backends.ts', 'preflight.ts', 'shot-qc.ts', 'stages/register.ts']));
    expect(named.filter((f) => !outside.includes(f))).toEqual([]);
  });

  it('a third name in the closed enums type-checks in the job planner, the shot renderer, the scheduler and the registry unedited', () => {
    // the type checker over the render stage's imports, with the two enums of ADR-046 "What a new backend adds" (item 2)
    // given a third name in memory; the files on disk are not changed
    const third = (text: string) => text.replace("z.enum(['threejs', 'cycles'])", "z.enum(['threejs', 'cycles', 'third-backend'])");
    const widened = ['src/core/config.ts', 'src/core/schema.ts'].map((f) => path.resolve(f));
    for (const f of widened) expect(third(fs.readFileSync(f, 'utf8')), f).not.toBe(fs.readFileSync(f, 'utf8'));
    const parsed = ts.getParsedCommandLineOfConfigFile('tsconfig.json', {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined })!;
    const host = ts.createCompilerHost(parsed.options);
    const read = host.getSourceFile.bind(host);
    host.getSourceFile = (file, language, onError, create) =>
      widened.includes(path.resolve(file)) ? ts.createSourceFile(file, third(fs.readFileSync(file, 'utf8')), language) : read(file, language, onError, create);
    const program = ts.createProgram(['src/pipeline/stages/render.ts'], { ...parsed.options, noEmit: true }, host);
    // the checker reads the widened enum (a control: without it every module below would pass trivially)
    expect(program.getSourceFile(path.resolve('src/core/config.ts'))?.text).toContain("'third-backend'");
    const errors = (f: string) => {
      const file = program.getSourceFile(path.resolve(f));
      if (!file) throw new Error(`${f} is not among the render stage's imports`);
      return program.getSemanticDiagnostics(file).map((d) => {
        const line = d.file!.getLineAndCharacterOfPosition(d.start!).line;
        return { line: d.file!.text.split('\n')[line], message: ts.flattenDiagnosticMessageText(d.messageText, ' ') };
      });
    };
    const modules = [
      'src/pipeline/jobs.ts',
      'src/pipeline/shot-render.ts',
      'src/pipeline/scheduler.ts',
      'src/pipeline/backends.ts',
      ...fs.readdirSync('src/pipeline/render-backends').map((f) => `src/pipeline/render-backends/${f}`),
    ];
    for (const f of modules) expect(errors(f), f).toEqual([]);
    // the render stage hands every job's backend to resources.ts (renderJobDiskBytes), whose type names the two of today
    // (ADR-046 L11 and "What a new backend adds" item 4); nothing else in the stage needs the name
    for (const e of errors('src/pipeline/stages/render.ts')) expect(e.line, e.message).toContain('renderJobDiskBytes(');
  });
});

let runs = 0;

/** A scratch copy of the testbed (S01 36, S02 54, S03 72 frames at 30 fps) with its own output directory. */
function scratchDir(): string {
  const dir = path.join(tmp, `run${++runs}`);
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(path.join(projects, ID), { recursive: true });
  const spec = JSON.parse(fs.readFileSync(path.join(paths.testbeds, ID, 'project.json'), 'utf8'));
  spec.shots[0].duration = 1.2;
  spec.shots[2].duration = 2.4;
  fs.writeFileSync(path.join(projects, ID, 'project.json'), JSON.stringify(spec, null, 2));
  return dir;
}

/** The render stage's run context for the scratch copy in `dir` (the runtime stage done), every shot asking for the stub. */
function runContext(dir: string, runId: string, opts: Partial<RunOptions> = {}): RunContext {
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(dir, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(dir, 'out'));
  vi.stubEnv('FAE_CINEMATIC_IDENTITIES', '0');
  const spec = loadSpec(ID);
  askStub(
    spec,
    spec.shots.map((s) => s.id),
  );
  const entry: HistoryEntry = {
    runId,
    startedAt: new Date().toISOString(),
    status: 'running',
    runner: { pid: process.pid, host: 'host-under-test', token: 'token', since: new Date().toISOString() },
    quality: 'draft',
    stages: {},
  };
  return {
    projectId: ID,
    runId,
    spec,
    timeline: buildTimeline(spec),
    quality: QUALITY.draft,
    opts: { quality: 'draft', ...opts },
    dirs: outDir(ID),
    log: new MemLog(),
    logFile: path.join(outDir(ID).logs, `${runId}.jsonl`),
    entry,
    state: loadState(ID),
    journal: openJournal(ID, runId),
    runtimeHash: RUNTIME,
    renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
  };
}

/** What the stage is given: the registry with the stub, the real planner switched on for it, a fake browser session. */
function stageDeps(registry: readonly RenderBackend[]): Partial<RenderStageDeps> {
  return {
    backends: registry,
    planBackends: (spec, quality, log) => planBackends(spec, quality, log, { FAE_STUB_BACKEND: '1' }, registry),
    openSession: async () => ({ close: async () => undefined }) as unknown as RuntimeSession,
    memory: () => 64_000,
    cpus: () => 4,
  };
}

const sha256 = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

describe.skipIf(!HAS_FFMPEG)('conformance: a third backend through the real render stage (ffmpeg)', () => {
  it('its shots are planned, rendered, verified, recorded under its key and reused on the next run; its jobs hold what it asks', async () => {
    const stub = stubBackend();
    const registry = [...RENDER_BACKENDS, stub.backend];
    const dir = scratchDir();
    const ctx = runContext(dir, 'run-1');
    const ids = ctx.spec.shots.map((s) => s.id);
    expect(ids).toEqual(['S01', 'S02', 'S03']);
    const files = await renderStage(ctx, stageDeps(registry));
    expect(files).toEqual(ids.map((id) => shotFile(ctx.dirs.shots, 'draft', id)));
    expect(ctx.backends?.shots).toEqual(Object.fromEntries(ids.map((id) => [id, { backend: STUB, salt: SALT }])));

    const states = loadState(ID).shots.draft!;
    for (const [i, id] of ids.entries()) {
      const s = states[id]!;
      const frames = ctx.timeline.shots.find((t) => t.id === id)!.renderFrames;
      expect(s.backend, id).toBe(STUB);
      expect(s.key, id).toBe(visualShotKey(ctx.spec, id, RUNTIME, 'draft', SALT));
      expect(s.key, id).not.toBe(visualShotKey(ctx.spec, id, RUNTIME, 'draft'));
      expect([s.frames, s.width, s.height], id).toEqual([frames, QUALITY.draft.width, QUALITY.draft.height]);
      expect(s.sha256, id).toBe(sha256(files[i]));
      expect(s.fallback, id).toBeUndefined();
      expect(s.frameSet, id).toBeUndefined();
      expect(await verifyShotFile(files[i], { frames, width: QUALITY.draft.width, height: QUALITY.draft.height, sha256: s.sha256 }), id).toBeNull();
    }
    // what the shot renderer handed the backend: its key, no shared models, frames streamed (draft keeps none)
    expect(stub.requests.map((r) => r.shotId).sort()).toEqual(ids);
    for (const r of stub.requests) {
      expect(r.key).toBe(states[r.shotId]!.key);
      expect(r.models).toBeUndefined();
      expect(r.frames).toBe(frameModeFor(ctx.opts, 'configurable', framePolicy().persist));
      expect(r.outFile).toBe(shotFile(ctx.dirs.shots, 'draft', r.shotId));
    }
    // its jobs hold its slots, memory and attempts; with one ffmpeg slot its shots ran one at a time on three workers
    const jobs = JSON.parse(fs.readFileSync(path.join(ctx.journal.dir, 'jobs.json'), 'utf8')) as { order: string[]; jobs: Record<string, { slots: unknown; retry: unknown; state: string }> };
    expect(jobs.order.length).toBe(3);
    for (const id of jobs.order) expect(jobs.jobs[id], id).toMatchObject({ slots: { chromium: 1, ffmpeg: 1, memMB: 64 }, retry: { attempts: 1, backoffMs: 0 }, state: 'done' });
    expect(ctx.renderStats.workers).toBe(3);
    expect(stub.peak.max).toBe(1);
    expect([...ctx.renderStats.rendered].sort()).toEqual(ids);
    expect(ctx.renderStats.framesRendered).toBe(36 + 54 + 72);
    // QC: the shared check lists its shots under its label; its own check runs
    expect(backendChecks(ctx.spec, states, registry)).toEqual([
      { id: 'render-backends', title: 'Every shot drawn by the backend it asked for', status: 'pass', detail: 'three.js: —; cycles: —; stub: S01, S02, S03' },
      { id: 'stub-shots', title: 'Shots the stub backend drew', status: 'pass', detail: 'S01, S02, S03' },
    ]);

    // the next run: every shot up to date (same key, the file verified again), the backend not asked to render
    const again = runContext(dir, 'run-2');
    await renderStage(again, stageDeps(registry));
    expect(stub.requests.length).toBe(3);
    expect([...again.renderStats.cached].sort()).toEqual(ids);
    expect(again.renderStats.rendered).toEqual([]);
  });

  it('a file its backend did not verify is verified by the shot renderer before it is recorded', async () => {
    const stub = stubBackend({ unverified: true });
    const dir = scratchDir();
    const ctx = runContext(dir, 'run-1', { only: ['S01'] });
    await expect(renderStage(ctx, stageDeps([...RENDER_BACKENDS, stub.backend]))).rejects.toThrow(/rendered file failed verification: 35 frames, expected 36/);
    expect(stub.requests.map((r) => r.shotId)).toEqual(['S01']);
    expect(loadState(ID).shots.draft?.S01).toBeUndefined();
  });

  it('a result that names another file than the shot file fails the shot (the stage hands on the shot file)', async () => {
    const stub = stubBackend({ elsewhere: true });
    const ctx = runContext(scratchDir(), 'run-1', { only: ['S01'] });
    const shot = shotFile(ctx.dirs.shots, 'draft', 'S01');
    await expect(renderStage(ctx, stageDeps([...RENDER_BACKENDS, stub.backend]))).rejects.toThrow(`the Stub backend returned ${shot}.elsewhere.mp4, not the shot's file ${shot}`);
    expect(stub.requests.map((r) => r.shotId)).toEqual(['S01']);
    expect(loadState(ID).shots.draft?.S01).toBeUndefined();
    expect(fs.existsSync(shot)).toBe(false);
  });

  it('the stage plans with the registry it is given: a planner of its own is not needed', async () => {
    const stub = stubBackend();
    const ctx = runContext(scratchDir(), 'run-1', { only: ['S01'] });
    vi.stubEnv('FAE_STUB_BACKEND', '1');
    const { planBackends: _own, ...deps } = stageDeps([...RENDER_BACKENDS, stub.backend]);
    expect(await renderStage(ctx, deps)).toEqual([shotFile(ctx.dirs.shots, 'draft', 'S01')]);
    expect(ctx.backends?.shots.S01).toEqual({ backend: STUB, salt: SALT });
    expect(stub.prepared).toEqual([['S01', 'S02', 'S03']]);
    expect(loadState(ID).shots.draft?.S01?.backend).toBe(STUB);
  });
});
