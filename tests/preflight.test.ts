// Preflight (src/pipeline/preflight.ts, src/pipeline/stages/preflight.ts): every dependency check with injected probes
// (no tool, no network, no render): what is an error, a warning or info; every check runs whatever fails; checks are
// scoped to the stages a run reaches; the stage writes preflight.json and stops the run with every error listed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { loadRenderConfig, loadSeriesConfig } from '../src/core/config.js';
import type { ProductionSpec } from '../src/core/schema.js';
import { parseCapabilities, type FfmpegCapabilities } from '../src/lib/media/capabilities.js';
import { loadSpec, type HistoryEntry } from '../src/pipeline/production.js';
import type { RenderBenchmarks } from '../src/pipeline/estimate.js';
import { PermanentError } from '../src/pipeline/cache.js';
import { openJournal } from '../src/pipeline/journal.js';
import type { RunContext } from '../src/pipeline/run-context.js';
import { FFMPEG_PIN, assertProjectId, fpsLevelOk, lastStage, preflight, projectIdProblem, type PreflightOptions, type PreflightProbes, type PreflightReport } from '../src/pipeline/preflight.js';
import { preflightDetail, preflightStage } from '../src/pipeline/stages/preflight.js';
import type { GeneratedBodyInspection } from '../src/pipeline/generated-bodies.js';
import { clone, loadArchive001 } from './helpers.js';

const REPO = path.join(import.meta.dirname, '..');
const FIXTURES = path.join(REPO, 'tests', 'fixtures', 'ffmpeg-6.1.1');
const CAPS: FfmpegCapabilities = parseCapabilities({
  encoders: fs.readFileSync(path.join(FIXTURES, 'encoders.txt'), 'utf8'),
  filters: fs.readFileSync(path.join(FIXTURES, 'filters.txt'), 'utf8'),
  muxers: fs.readFileSync(path.join(FIXTURES, 'muxers.txt'), 'utf8'),
});
const without = (caps: FfmpegCapabilities, ...names: string[]): FfmpegCapabilities => ({
  encoders: new Set([...caps.encoders].filter((n) => !names.includes(n))),
  filters: new Set([...caps.filters].filter((n) => !names.includes(n))),
  muxers: new Set([...caps.muxers].filter((n) => !names.includes(n))),
});
const MB = 1e6;
const BENCH: RenderBenchmarks = {
  machine: 'test',
  measuredAt: '2026-12-15',
  gpuAssumption: { speedup: 10, basis: 'assumed' },
  costs: [
    { backend: 'threejs', quality: 'draft', secondsPerFrame: 0.3, buildSeconds: 0, mp4BytesPerSecond: 1_000_000, source: 't' },
    { backend: 'cycles', quality: 'draft', secondsPerFrame: 5, buildSeconds: 60, mp4BytesPerSecond: 200_000, frameBytes: 200_000, source: 't' },
  ],
};

/** A healthy machine: every tool, every model, plenty of disk and memory. Override what a test changes. */
function probes(over: Partial<PreflightProbes> = {}): PreflightProbes {
  const cfg = loadRenderConfig();
  return {
    validate: () => [],
    engines: () => [],
    encoder: async () => ({ bin: 'ffmpeg', version: 'ffmpeg version 6.1.1-3ubuntu5 Copyright (c) 2000-2023 the FFmpeg developers', buildconfHash: 'abc', license: 'GPL-2.0-or-later', gpl: true, nonfree: false }),
    ffprobe: async () => 'ffprobe version 6.1.1-3ubuntu5',
    capabilities: async () => CAPS,
    chromium: async () => ({ path: '/chromium', exists: true }),
    runtimeCurrent: () => true,
    backends: async (spec) => ({ shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' as const }])) }),
    blender: () => ({ install: { path: '/blender', version: '5.0.1' }, tried: [], pinned: '5.0.1' }),
    generatedBody: (m) => ({ cast: m.id, spec: m.body, ref: {} as GeneratedBodyInspection['ref'], state: 'ready', refused: [], c10Fails: false }),
    identityReady: () => true,
    productionFlags: async () => ({ PRODUCTION_STAGES_USE_MOTION: false }),
    narration: async () => true,
    asrCached: () => true,
    fonts: () => ({ fonts: ['Inter-Medium.otf', 'JetBrainsMono-Regular.ttf'], licences: ['OFL-Inter.txt', 'LICENSE-JetBrainsMono.txt'] }),
    writable: () => null,
    freeBytes: () => 500_000 * MB,
    memoryMB: () => 16_000,
    cpus: () => 4,
    scriptApproved: () => true,
    existing: () => ({ shots: {} }),
    bench: () => BENCH,
    renderConfig: () => cfg,
    seriesNarration: () => loadSeriesConfig().narration,
    ...over,
  };
}

const ARCHIVE = 'archive-001-the-last-signal';
const draft: PreflightOptions = { quality: 'draft' };
const run = (spec: ProductionSpec, opts: PreflightOptions = draft, over: Partial<PreflightProbes> = {}, env: NodeJS.ProcessEnv = {}) => preflight(spec, opts, env, probes(over));
const find = (r: PreflightReport, id: string) => r.checks.filter((c) => c.id === id);
const one = (r: PreflightReport, id: string) => {
  const found = find(r, id);
  expect(found, id).toHaveLength(1);
  return found[0];
};
const ALL_IDS = [
  'spec.id',
  'spec.valid',
  'spec.format',
  'policy.script',
  'policy.options',
  'engines.compat',
  'tools.ffmpeg',
  'tools.ffmpeg.caps',
  'tools.chromium',
  'renderer.runtime',
  'renderer.backends',
  'characters.bodies',
  'renderer.blender',
  'characters.identities',
  'characters.flags',
  'audio.narration',
  'audio.asr',
  'audio.fonts',
  'output.writable',
  'disk.space',
  'memory.worker',
  'protection.archive',
  'protection.optins',
];

describe('preflight report', () => {
  it('has its shape, every check once, and no error on a healthy machine', async () => {
    const r = await run(loadArchive001(), draft, {}, {});
    expect(r.schema).toBe('fae.preflight/1');
    expect(r).toMatchObject({ project: ARCHIVE, quality: 'draft', stopsAfter: 'film-approval', blocking: false });
    expect(new Date(r.at).toISOString()).toBe(r.at);
    expect([...new Set(r.checks.map((c) => c.id))]).toEqual(ALL_IDS);
    expect(r.counts.error + r.counts.warn + r.counts.info).toBe(r.checks.length);
    expect(r.counts.error).toBe(0);
    // the ARCHIVE notice is the one warning
    expect(r.checks.filter((c) => c.severity !== 'info').map((c) => c.id)).toEqual(['protection.archive']);
    for (const c of r.checks) {
      expect(['spec', 'policy', 'tools', 'renderer', 'characters', 'audio', 'disk', 'memory', 'output', 'resume', 'protection']).toContain(c.area);
      expect(c.detail.length).toBeGreaterThan(0);
    }
    expect(r.plan).toMatchObject({ frames: 'none', audio: 'mix', narration: 'kokoro', shots: loadArchive001().shots.map((s) => s.id) });
    expect(r.disk.free).toBe(500_000 * MB);
    expect(r.disk.items.map((i) => i.item)).toContain('film');
    // the brief's items: textures and simulation data are n/a, never "passed"
    expect(r.coverage.filter((c) => c.status === 'n/a').map((c) => c.item)).toEqual(['textures', 'simulation data']);
    // JSON as written to preflight.json
    expect(JSON.parse(JSON.stringify(r))).toMatchObject({ schema: 'fae.preflight/1', counts: r.counts });
  });

  it('runs every check when everything fails (no fail-fast), and a check whose probe throws is a warning, never a pass', async () => {
    const boom = () => {
      throw new Error('probe exploded');
    };
    const r = await run(loadArchive001(), draft, {
      encoder: async () => ({ error: 'spawn ffmpeg ENOENT' }),
      ffprobe: async () => null,
      capabilities: async () => {
        throw new Error('listing exploded');
      },
      chromium: async () => ({ error: 'no playwright' }),
      narration: async () => false,
      fonts: () => ({ fonts: [], licences: [] }),
      writable: () => 'EACCES',
      freeBytes: () => 1,
      memoryMB: () => 100,
      engines: () => ['render: needs story ^9'],
      validate: () => [{ severity: 'error', message: 'shot S01: unknown anchor "x"' }],
      asrCached: boom,
    });
    expect([...new Set(r.checks.map((c) => c.id))]).toEqual(ALL_IDS);
    expect(r.blocking).toBe(true);
    expect(one(r, 'tools.ffmpeg.caps')).toMatchObject({ severity: 'warn', detail: 'the check could not run: listing exploded' });
    expect(one(r, 'audio.asr')).toMatchObject({ severity: 'warn', detail: 'the check could not run: probe exploded' });
    const errors = r.checks.filter((c) => c.severity === 'error').map((c) => c.id);
    expect(errors).toEqual(['spec.valid', 'engines.compat', 'tools.ffmpeg', 'tools.chromium', 'audio.narration', 'audio.fonts', 'output.writable', 'disk.space']);
    for (const c of r.checks.filter((x) => x.severity === 'error')) expect(c.remedy, c.id).toBeTruthy();
    expect(one(r, 'memory.worker').severity).toBe('warn');
  });
});

describe('tools', () => {
  it('no ffmpeg: an error naming ffmpeg and ffprobe, with the remedy', async () => {
    const r = await run(loadArchive001(), draft, { encoder: async () => ({ error: 'spawn ffmpeg ENOENT' }), ffprobe: async () => null });
    expect(one(r, 'tools.ffmpeg')).toMatchObject({ severity: 'error', detail: 'ffmpeg cannot be started: spawn ffmpeg ENOENT; ffprobe cannot be started' });
    expect(one(r, 'tools.ffmpeg').remedy).toContain('scripts/setup.sh');
  });

  it('another ffmpeg than the pinned one is a warning', async () => {
    const r = await run(loadArchive001(), draft, { encoder: async () => ({ bin: 'ffmpeg', version: 'ffmpeg version 7.0.2', buildconfHash: 'x', license: 'GPL-3.0-or-later', gpl: true, nonfree: false }) });
    expect(one(r, 'tools.ffmpeg')).toMatchObject({ severity: 'warn' });
    expect(one(r, 'tools.ffmpeg').detail).toContain(`not the ffmpeg ${FFMPEG_PIN}`);
  });

  it('the pin is the version docs/DEPENDENCIES.md names', () => {
    expect(fs.readFileSync(path.join(REPO, 'docs', 'DEPENDENCIES.md'), 'utf8')).toMatch(new RegExp(`\\| ffmpeg \\| ${FFMPEG_PIN.replace('.', '\\.')} `));
  });

  it('no libx264: an error naming the encoder and the stage that needs it', async () => {
    const r = await run(loadArchive001(), draft, { capabilities: async () => without(CAPS, 'libx264') });
    const c = one(r, 'tools.ffmpeg.caps');
    expect(c.severity).toBe('error');
    expect(c.detail).toBe('ffmpeg lacks encoder libx264 (render: shot intermediates and the film (H.264))');
    expect(c.data).toEqual({ missing: ['libx264'] });
  });

  it('a missing ProRes encoder is an error only when a master is asked for', async () => {
    const caps = async () => without(CAPS, 'prores_ks', 'mov');
    expect(one(await run(loadArchive001(), draft, { capabilities: caps }), 'tools.ffmpeg.caps').severity).toBe('info');
    const r = await run(loadArchive001(), { ...draft, outputs: { master: true } }, { capabilities: caps });
    expect(one(r, 'tools.ffmpeg.caps')).toMatchObject({ severity: 'error', data: { missing: ['prores_ks', 'mov'] } });
  });

  it('the flite filters are needed only when flite narrates', async () => {
    const caps = async () => without(CAPS, 'flite');
    expect(one(await run(loadArchive001(), draft, { capabilities: caps }), 'tools.ffmpeg.caps').severity).toBe('info');
    expect(one(await run(loadArchive001(), { ...draft, narration: 'flite' }, { capabilities: caps }), 'tools.ffmpeg.caps').detail).toContain('filter flite (audio');
  });

  it('a missing Chromium is an error with the setup remedy', async () => {
    const r = await run(loadArchive001(), draft, { chromium: async () => ({ path: '/nowhere/chrome', exists: false }) });
    expect(one(r, 'tools.chromium')).toMatchObject({ severity: 'error', remedy: 'scripts/setup.sh (installs the Playwright Chromium)' });
  });
});

describe('narration', () => {
  it('Kokoro not cached and offline: an error with every remedy this run can use', async () => {
    const narration = vi.fn(async (provider: string) => provider !== 'kokoro');
    const r = await run(loadArchive001(), draft, { narration });
    const c = one(r, 'audio.narration');
    expect(c).toMatchObject({ severity: 'error', subject: 'kokoro' });
    expect(c.remedy).toContain('npm run fae -- models fetch');
    expect(c.remedy).toContain('FAE_OFFLINE must be unset');
    expect(c.remedy).toContain('--narration flite');
    // --audio none is not offered while the pipeline refuses it
    expect(c.remedy).not.toContain('--audio none');
    expect(narration).toHaveBeenCalledWith('kokoro', expect.any(String));
    // at final, a scratch voice is no remedy
    const final = await run(loadArchive001(), { quality: 'final' }, { narration });
    expect(one(final, 'audio.narration').remedy).not.toContain('flite');
  });

  it('render --shot S01 at draft, offline without Kokoro: narration is not needed (info), and not probed', async () => {
    const narration = vi.fn(async () => false);
    const asrCached = vi.fn(() => false);
    const capabilities = vi.fn(async () => without(CAPS, 'ebur128', 'aac', 'subtitles'));
    const r = await run(loadArchive001(), { quality: 'draft', only: ['S01'] }, { narration, asrCached, capabilities }, { FAE_OFFLINE: '1' });
    expect(r.stopsAfter).toBe('render');
    expect(r.blocking).toBe(false);
    expect(one(r, 'audio.narration')).toEqual({ id: 'audio.narration', area: 'audio', severity: 'info', detail: 'not needed: the run stops after render' });
    expect(one(r, 'audio.asr').severity).toBe('info');
    expect(one(r, 'audio.fonts').severity).toBe('info');
    expect(narration).not.toHaveBeenCalled();
    expect(asrCached).not.toHaveBeenCalled();
    // later stages' capabilities are not needed either
    expect(one(r, 'tools.ffmpeg.caps')).toMatchObject({ severity: 'info' });
    expect(one(r, 'tools.ffmpeg.caps').detail).toMatch(/^all 2 needed: libx264, mp4 \(not needed by this run: /);
    expect(r.plan.shots).toEqual(['S01']);
    expect(r.disk.items.map((i) => `${i.item}:${i.subject ?? ''}`)).toEqual(['intermediates:S01']);
  });

  it('--stop-after scopes the same way; --audio none needs no narration', async () => {
    const r = await run(loadArchive001(), { quality: 'draft', stopAfter: 'preflight' }, { narration: async () => false, chromium: async () => ({ error: 'none' }) });
    expect(r.blocking).toBe(false);
    for (const id of ['tools.chromium', 'renderer.backends', 'renderer.blender', 'audio.narration', 'memory.worker']) expect(one(r, id).severity, id).toBe('info');
    expect(r.disk.items).toEqual([]);
    expect(lastStage({})).toBe('film-approval');
    expect(lastStage({ only: ['S01'] })).toBe('render');
    expect(lastStage({ stopAfter: 'audio', only: ['S01'] })).toBe('audio');
  });

  it('a missing Whisper model is a warning (QC skips one check)', async () => {
    expect(one(await run(loadArchive001(), draft, { asrCached: () => false }), 'audio.asr')).toMatchObject({ severity: 'warn', remedy: 'npm run fae -- models fetch' });
  });

  it('a font without its licence file is an error', async () => {
    const r = await run(loadArchive001(), draft, { fonts: () => ({ fonts: ['Inter-Medium.otf', 'Other-Bold.ttf'], licences: ['OFL-Inter.txt'] }) });
    expect(one(r, 'audio.fonts')).toMatchObject({ severity: 'error', detail: 'no licence file in assets/fonts/licenses for Other-Bold.ttf' });
  });
});

describe('renderers and characters', () => {
  const hybrid = () => loadSpec('testbed-hybrid-control');
  const cyclesOn = { FAE_CYCLES: '1' };

  it('no Blender with Cycles shots: a warning and a downgrade per shot, not an error', async () => {
    const r = await run(
      hybrid(),
      draft,
      {
        blender: () => ({ install: null, tried: ['PATH: blender not found'], pinned: '5.0.1' }),
        backends: async (spec) => ({ shots: Object.fromEntries(spec.shots.map((s) => [s.id, s.id === 'S01' ? { backend: 'threejs' as const } : { backend: 'threejs' as const, fallback: 'no usable Blender ≥ 4.2.0' }])) }),
      },
      cyclesOn,
    );
    expect(r.blocking).toBe(false);
    const b = one(r, 'renderer.backends');
    expect(b.severity).toBe('warn');
    expect(b.data).toEqual({
      downgrades: [
        { kind: 'backend-fallback', subject: 'S02', requested: 'cycles', used: 'threejs', reason: 'no usable Blender ≥ 4.2.0' },
        { kind: 'backend-fallback', subject: 'S03', requested: 'cycles', used: 'threejs', reason: 'no usable Blender ≥ 4.2.0' },
      ],
    });
    const bl = one(r, 'renderer.blender');
    expect(bl).toMatchObject({ severity: 'warn', subject: 'production' });
    expect(bl.detail).toContain('needed for Cycles shots (S02, S03): they fall back to Three.js (a downgrade)');
    expect(bl.remedy).toContain('scripts/setup-blender.sh');
    expect(r.plan.backends).toEqual({ S01: 'threejs', S02: 'threejs', S03: 'threejs' });
  });

  it('Cycles shots with Blender: info, and the plan names them', async () => {
    const backends: PreflightProbes['backends'] = async (spec) => ({ shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: s.id === 'S01' ? ('threejs' as const) : ('cycles' as const) }])) });
    const r = await run(hybrid(), draft, { backends }, cyclesOn);
    expect(one(r, 'renderer.backends')).toMatchObject({ severity: 'info', detail: 'three.js: S01; cycles: S02, S03' });
    expect(one(r, 'renderer.blender')).toMatchObject({ severity: 'info', subject: 'production' });
    // Cycles keeps its frames: the disk plan counts them
    expect(r.disk.items.filter((i) => i.item === 'frames').map((i) => i.subject)).toEqual(['S02', 'S03']);
  });

  it('a device the machine cannot give (gpu without a GPU) is an error', async () => {
    const r = await run(hybrid(), draft, { backends: async (spec) => ({ shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' as const }])), error: 'FAE_CYCLES_DEVICE=gpu but no GPU' }) }, cyclesOn);
    expect(one(r, 'renderer.backends')).toMatchObject({ severity: 'error', detail: 'FAE_CYCLES_DEVICE=gpu but no GPU' });
  });

  it('generated bodies: to generate without a generation Blender is an error; a body failing C1 or C4 is an error', async () => {
    const spec = loadSpec('testbed-generated-body');
    const toGenerate: PreflightProbes['generatedBody'] = (m) => ({ cast: m.id, spec: m.body, ref: {} as GeneratedBodyInspection['ref'], state: 'to-generate', refused: [], c10Fails: false });
    const noGeneration: PreflightProbes['blender'] = (role) => (role === 'generation' ? { install: null, tried: [], pinned: '5.0.1' } : { install: { path: '/b', version: '5.0.1' }, tried: [], pinned: '5.0.1' });
    const r = await run(spec, draft, { generatedBody: toGenerate, blender: noGeneration });
    expect(find(r, 'characters.bodies').map((c) => [c.subject, c.severity])).toEqual([
      ['operator', 'info'],
      ['security', 'info'],
    ]);
    expect(one(r, 'renderer.blender')).toMatchObject({ severity: 'error', subject: 'generation' });
    expect(one(r, 'renderer.blender').detail).toContain('generated bodies to make (operator, security): the render stage fails');
    const refused = await run(spec, draft, { generatedBody: (m) => ({ ...toGenerate(m), state: 'ready', refused: m.id === 'security' ? ['C4'] : [] }) });
    expect(find(refused, 'characters.bodies').map((c) => c.severity)).toEqual(['info', 'error']);
    expect(find(refused, 'characters.bodies')[1].detail).toContain('fails C4: a production never draws it');
    // with --shot the bodies are still checked (the render stage makes them)
    expect(find(await run(spec, { ...draft, only: ['S01'] }, { generatedBody: toGenerate, blender: noGeneration }), 'renderer.blender')[0].severity).toBe('error');
  });

  it('a cinematic identity without its model and without Blender: a warning and a downgrade', async () => {
    const r = await run(hybrid(), draft, { identityReady: () => false, blender: () => ({ install: null, tried: [], pinned: '5.0.1' }) }, { FAE_CINEMATIC_IDENTITIES: '1' });
    const ids = find(r, 'characters.identities');
    expect(ids.map((c) => [c.subject, c.severity])).toEqual([
      ['researcher', 'warn'],
      ['operator', 'warn'],
      ['security', 'warn'],
    ]);
    expect((ids[0].data as { downgrades: unknown[] }).downgrades).toEqual([{ kind: 'identity-model-skipped', subject: 'researcher', requested: 'identity model', used: 'procedural', reason: 'not built and no usable Blender to build it' }]);
    expect(one(r, 'renderer.blender')).toMatchObject({ severity: 'warn', subject: 'production' });
    // switched off (the default): Three.js draws the procedural characters, as before
    expect(one(await run(hybrid(), draft, { identityReady: () => false }), 'characters.identities')).toMatchObject({ severity: 'info' });
  });
});

describe('disk, memory, output', () => {
  it('disk short of the benchmarked files: an error with the breakdown', async () => {
    const r = await run(loadArchive001(), draft, { freeBytes: () => 10 * MB });
    const c = one(r, 'disk.space');
    expect(c.severity).toBe('error');
    expect(c.detail).toMatch(/^10 MB free < \d+ MB that the run writes by measured and benchmarked sizes alone \(intermediates \d+ MB \(benchmark\), audio \d+ MB \(bound\), film \d+ MB \(bound\)\)$/);
    expect(c.remedy).toContain('FAE_OUTPUT_DIR');
  });

  it('a shortfall that rests on bounds only: a warning', async () => {
    const unsized: RenderBenchmarks = { ...BENCH, costs: BENCH.costs.map(({ mp4BytesPerSecond: _m, frameBytes: _f, ...c }) => c) };
    const r = await run(loadArchive001(), draft, { freeBytes: () => 10 * MB, bench: () => unsized });
    expect(one(r, 'disk.space').severity).toBe('warn');
    expect(r.disk.confident).toBe(0);
  });

  it('a project id that is a path is refused before any directory is touched', async () => {
    const writable = vi.fn(() => null);
    const existing = vi.fn(() => ({ shots: {} }));
    const narration = vi.fn(async () => true);
    const r = await run(loadArchive001(), { ...draft, projectId: '../escape' }, { writable, existing, narration });
    expect(one(r, 'spec.id')).toMatchObject({ severity: 'error', subject: '../escape' });
    expect(one(r, 'output.writable').severity).toBe('info');
    expect(writable).not.toHaveBeenCalled();
    expect(existing).not.toHaveBeenCalled();
    expect(narration.mock.calls[0][1]).not.toContain('escape');
  });

  it('an unwritable output directory is an error; low memory a warning', async () => {
    const r = await run(loadArchive001(), draft, { writable: () => 'EROFS: read-only file system', memoryMB: () => 900 });
    expect(one(r, 'output.writable')).toMatchObject({ severity: 'error', detail: 'the output directory cannot be written: EROFS: read-only file system' });
    expect(one(r, 'memory.worker').severity).toBe('warn');
  });
});

describe('spec, policy and protection', () => {
  it('format errors are reported once, by spec.format; other validation errors by spec.valid', async () => {
    const r = await run(loadArchive001(), draft, {
      validate: () => [
        { severity: 'error', message: 'format 1080x1080 is not 9:16' },
        { severity: 'warning', message: 'S03 is long' },
      ],
    });
    expect(one(r, 'spec.valid').severity).toBe('info');
    expect(one(r, 'spec.format')).toMatchObject({ severity: 'error', detail: 'format 1080x1080 is not 9:16' });
  });

  it('a frame rate past the H.264 level is a format error', async () => {
    expect(fpsLevelOk(1080, 1920, 30)).toBe(true);
    expect(fpsLevelOk(1080, 1920, 64)).toBe(true);
    expect(fpsLevelOk(1080, 1920, 65)).toBe(false);
    expect(fpsLevelOk(2160, 3840, 24)).toBe(false);
    const spec = clone(loadArchive001());
    spec.format.fps = 120;
    expect(one(await run(spec), 'spec.format').severity).toBe('error');
  });

  it('final without an approved script is an error naming the approval', async () => {
    const r = await run(loadArchive001(), { quality: 'final' }, { scriptApproved: () => false });
    expect(one(r, 'policy.script')).toMatchObject({ severity: 'error' });
    expect(one(r, 'policy.script').remedy).toContain(`approve ${ARCHIVE} script`);
  });

  it('options the pipeline refuses are a policy error', async () => {
    const r = await run(loadArchive001(), { ...draft, frames: 'png' });
    expect(one(r, 'policy.options')).toMatchObject({ severity: 'error', detail: '--frames is not available yet' });
  });

  it('an opt-in output on a protected production is an error; the ARCHIVE notice a warning', async () => {
    const spec = clone(loadArchive001()) as ProductionSpec & { delivery?: { color?: string } };
    spec.delivery = { ...(spec.delivery ?? {}), color: 'bt709' } as never;
    const r = await run(spec);
    expect(one(r, 'protection.optins')).toMatchObject({ severity: 'error' });
    expect(one(r, 'protection.archive').severity).toBe('warn');
    expect(one(await run(loadSpec('testbed-hybrid-control')), 'protection.archive').severity).toBe('info');
  });
});

describe('project ids', () => {
  it('refuses paths and anything the spec id would refuse', () => {
    expect(projectIdProblem(ARCHIVE)).toBeNull();
    expect(projectIdProblem('testbed-hybrid-control')).toBeNull();
    for (const id of ['../x', '..', '.', 'a/b', 'a\\b', '/abs', 'projects/../../etc']) expect(projectIdProblem(id), id).toMatch(/is a path/);
    for (const id of ['Upper', 'a_b', 'a--b', '-a', 'a-', ' a']) expect(projectIdProblem(id), id).toMatch(/is not a project id \(/);
    expect(projectIdProblem(undefined)).toBe('no project id given');
    expect(() => assertProjectId('../testbeds/testbed-hybrid-control')).toThrow(/is a path/);
    expect(assertProjectId(ARCHIVE)).toBe(ARCHIVE);
  });
});

describe('preflight stage', () => {
  let dir: string | undefined;
  afterEach(() => {
    vi.unstubAllEnvs();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const context = (spec: ProductionSpec, runId: string): RunContext => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-preflight-'));
    vi.stubEnv('FAE_OUTPUT_DIR', dir);
    return {
      projectId: spec.id,
      runId,
      spec,
      opts: { quality: 'draft', only: ['S01'] },
      log: new Logger('test', { quiet: true }),
      entry: { runId, startedAt: '2026-12-15T00:00:00.000Z', status: 'running', stages: {} } as unknown as HistoryEntry,
      journal: openJournal(spec.id, runId),
      decision: { allowed: true, provider: 'kokoro', warnings: [], scriptApproved: true },
    } as unknown as RunContext;
  };

  it('writes preflight.json, records its summary and hash, and returns the report', async () => {
    const ctx = context(loadSpec('testbed-hybrid-control'), 'run-ok');
    const report = await preflightStage(ctx, probes(), {});
    const file = path.join(dir!, 'testbed-hybrid-control', 'runs', 'run-ok', 'preflight.json');
    const text = fs.readFileSync(file, 'utf8');
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(report)));
    expect(ctx.entry.preflight).toEqual({ ok: true, errors: 0, warnings: 0, reportSha256: crypto.createHash('sha256').update(text).digest('hex') });
    expect(ctx.preflight).toBe(report);
    expect(preflightDetail(report)).toBe(`${report.checks.length} checks: 0 error(s), 0 warning(s)`);
  });

  it('stops the run with every error and its remedy in one PermanentError, after writing the report', async () => {
    const ctx = context(loadSpec('testbed-hybrid-control'), 'run-blocked');
    const err = await preflightStage(ctx, probes({ encoder: async () => ({ error: 'ENOENT' }), writable: () => 'EACCES' }), {}).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentError);
    expect(err.message).toMatch(/^preflight: 2 blocking problem\(s\) — \[tools\.ffmpeg\] ffmpeg cannot be started: ENOENT \(remedy: .*\) \| \[output\.writable\] the output directory cannot be written: EACCES \(remedy: .*\)$/);
    expect(ctx.entry.preflight).toMatchObject({ ok: false, errors: 2 });
    expect(fs.existsSync(path.join(dir!, 'testbed-hybrid-control', 'runs', 'run-blocked', 'preflight.json'))).toBe(true);
  });

  it('keeps "no checks yet" for an empty outcome', () => {
    expect(preflightDetail({ checks: [], blocking: false })).toBe('no checks yet');
  });
});
