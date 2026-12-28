// Preflight (src/pipeline/preflight.ts, src/pipeline/stages/preflight.ts): every dependency check with injected probes
// (no tool, no network, no render): what is an error, a warning or info; every check runs whatever fails; checks are
// scoped to the stages a run reaches; the stage writes preflight.json and stops the run with every error listed. A few
// tests use the probes of this machine where they need neither a tool nor the network (recorded takes, the Kokoro
// model offline, the output probe).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { loadRenderConfig, loadSeriesConfig } from '../src/core/config.js';
import { buildTimeline } from '../src/core/timeline.js';
import type { DeliveryOutput, ProductionSpec } from '../src/core/schema.js';
import { parseCapabilities, type FfmpegCapabilities } from '../src/lib/media/capabilities.js';
import { validateSpec } from '../src/engines/story/index.js';
import { PRODUCTION_RENDERERS_DRAW_APPEARANCE } from '../src/engines/character/index.js';
import { voiceDir } from '../src/engines/audio/tts/voice-files.js';
import { loadSpec, type HistoryEntry } from '../src/pipeline/production.js';
import type { RenderBenchmarks } from '../src/pipeline/estimate.js';
import { PermanentError } from '../src/pipeline/cache.js';
import { openJournal } from '../src/pipeline/journal.js';
import type { RunContext } from '../src/pipeline/run-context.js';
import {
  BRIEF_COVERAGE,
  DETAIL_PLAN_MODE,
  FFMPEG_PIN,
  MAKEHUMAN_INPUTS,
  PREFLIGHT_CHECKS,
  STOP_POINTS,
  VALIDATION_ONLY_ENGINES,
  defaultProbes,
  detailModeEnvName,
  ffmpegNeeds,
  fpsLevelOk,
  lastStage,
  narrationLineIds,
  preflight,
  probeWritable,
  projectIdProblem,
  recordedTakes,
  type PreflightOptions,
  type PreflightProbes,
  type PreflightReport,
} from '../src/pipeline/preflight.js';
import { preflightDetail, preflightStage } from '../src/pipeline/stages/preflight.js';
import { checkSpec } from '../src/pipeline/stages/prepare.js';
import { specIssues } from '../src/pipeline/spec-issues.js';
import { inspectGeneratedBody, refusingGates, type GeneratedBodyInspection } from '../src/pipeline/generated-bodies.js';
import type { GenerationReport } from '../src/pipeline/body-generation.js';
import { DISK_BOUNDS, frameSummary, type KeptFrameSet } from '../src/pipeline/resources.js';
import { inspectCharacters, type CharacterPreparationOptions } from '../src/pipeline/character-production.js';
import { detailModeEnv } from '../src/pipeline/character-plan.js';
import { DETAIL_PLAN_MODE as QC_DETAIL_PLAN_MODE } from '../src/pipeline/character-qc.js';
import type { FrameInspection } from '../src/lib/media/frames.js';
import { clone, loadArchive001 } from './helpers.js';
import { writeGeneratedBody } from './helpers/generated-body.js';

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
    encoder: async () => ({
      path: 'ffmpeg',
      version: 'ffmpeg version 6.1.1-3ubuntu5 Copyright (c) 2000-2023 the FFmpeg developers',
      buildconfHash: 'abc',
      license: 'GPL-2.0-or-later',
      gpl: true,
      nonfree: false,
    }),
    ffprobe: async () => 'ffprobe version 6.1.1-3ubuntu5',
    capabilities: async () => CAPS,
    chromium: async () => ({ path: '/chromium', exists: true }),
    runtimeCurrent: () => true,
    backends: async (spec) => ({ shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' as const }])) }),
    blender: () => ({ install: { path: '/blender', version: '5.0.1' }, tried: [], pinned: '5.0.1' }),
    generatedBody: (m) => ({ cast: m.id, spec: m.body, ref: {} as GeneratedBodyInspection['ref'], state: 'ready', refused: [], c10Fails: false }),
    makehumanAssets: () => ({ dir: '/makehuman', missing: [] }),
    identityReady: () => true,
    characters: (spec, o) => inspectCharacters(spec, o),
    productionFlags: async () => ({ PRODUCTION_RENDERERS_DRAW_APPEARANCE: false }),
    narration: async () => ({ available: true }),
    asr: () => ({ cached: true, downloads: false }),
    fonts: () => ({ fonts: ['Inter-Medium.otf', 'JetBrainsMono-Regular.ttf'], licences: ['OFL-Inter.txt', 'LICENSE-JetBrainsMono.txt'] }),
    writable: () => null,
    freeBytes: () => 500_000 * MB,
    memoryMB: () => 16_000,
    cpus: () => 4,
    scriptApproved: () => true,
    existing: () => ({ shots: {} }),
    bench: () => BENCH,
    keptFrames: () => [],
    renderConfig: () => cfg,
    seriesNarration: () => loadSeriesConfig().narration,
    ...over,
  };
}

const ARCHIVE = 'archive-001-the-last-signal';
const draft: PreflightOptions = { quality: 'draft' };
/** `fae render <id> --shot S01 --quality draft`, as CI's integration job runs it */
const renderS01: PreflightOptions = { quality: 'draft', stopAfter: 'render', only: ['S01'] };
const run = (spec: ProductionSpec, opts: PreflightOptions = draft, over: Partial<PreflightProbes> = {}, env: NodeJS.ProcessEnv = {}) => preflight(spec, opts, env, probes(over));
const find = (r: PreflightReport, id: string) => r.checks.filter((c) => c.id === id);
const one = (r: PreflightReport, id: string) => {
  const found = find(r, id);
  expect(found, id).toHaveLength(1);
  return found[0];
};
const boom = (): never => {
  throw new Error('probe exploded');
};
/** the spec of ARCHIVE 001 in memory, asking for one file beside the film (the validator is injected here) */
const asking = (output: DeliveryOutput): ProductionSpec => ({ ...loadArchive001(), delivery: { outputs: [output] } });
const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('preflight report', () => {
  it('has its shape, every check once, and no error on a healthy machine', async () => {
    const r = await run(loadArchive001(), draft, {}, {});
    expect(r.schema).toBe('fae.preflight/1');
    expect(r).toMatchObject({ project: ARCHIVE, quality: 'draft', stopsAfter: 'film-approval', blocking: false });
    expect(new Date(r.at).toISOString()).toBe(r.at);
    expect(PREFLIGHT_CHECKS).toEqual([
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
      'characters.contract',
      'characters.flags',
      'characters.detail',
      'audio.narration',
      'audio.asr',
      'audio.fonts',
      'output.writable',
      'disk.space',
      'memory.worker',
      'resume.frames',
      'resume.stale',
      'protection.archive',
      'protection.optins',
    ]);
    expect([...new Set(r.checks.map((c) => c.id))]).toEqual([...PREFLIGHT_CHECKS]);
    expect(r.counts.error + r.counts.warn + r.counts.info).toBe(r.checks.length);
    expect(r.counts.error).toBe(0);
    // the ARCHIVE notice is the one warning
    expect(r.checks.filter((c) => c.severity !== 'info').map((c) => c.id)).toEqual(['protection.archive']);
    for (const c of r.checks) {
      expect(['spec', 'policy', 'tools', 'renderer', 'characters', 'audio', 'disk', 'memory', 'output', 'resume', 'protection']).toContain(c.area);
      expect(c.detail.length).toBeGreaterThan(0);
    }
    // config/render.json keeps the frames of every tier (ADR-037, activation 2026-12-21)
    expect(r.plan).toMatchObject({ frames: 'png', audio: 'mix', narration: 'kokoro', shots: loadArchive001().shots.map((s) => s.id) });
    expect(Object.keys(r.plan.backends)).toHaveLength(loadArchive001().shots.length);
    expect(r.disk.free).toBe(500_000 * MB);
    expect(r.disk.items.map((i) => i.item)).toContain('film');
    // the brief's items: textures and simulation data are n/a, never "passed"
    expect(r.coverage.filter((c) => c.status === 'n/a').map((c) => c.item)).toEqual(['textures', 'simulation data']);
    // JSON as written to preflight.json
    expect(JSON.parse(JSON.stringify(r))).toMatchObject({ schema: 'fae.preflight/1', counts: r.counts });
  });

  it('runs every check when everything fails (no fail-fast), and a check whose probe throws is a warning, never a pass', async () => {
    const r = await run(loadArchive001(), draft, {
      encoder: async () => ({ error: 'spawn ffmpeg ENOENT' }),
      ffprobe: async () => null,
      capabilities: async () => {
        throw new Error('listing exploded');
      },
      chromium: async () => ({ error: 'no playwright' }),
      narration: async () => ({ available: false }),
      fonts: () => ({ fonts: [], licences: [] }),
      writable: () => 'EACCES',
      freeBytes: () => 1,
      memoryMB: () => 100,
      engines: () => ['render: needs story ^9'],
      validate: () => [{ severity: 'error', message: 'shot S01: unknown anchor "x"' }],
      asr: boom,
    });
    expect([...new Set(r.checks.map((c) => c.id))]).toEqual([...PREFLIGHT_CHECKS]);
    expect(r.blocking).toBe(true);
    expect(one(r, 'tools.ffmpeg.caps')).toMatchObject({ severity: 'warn', detail: 'the check could not run: listing exploded' });
    expect(one(r, 'audio.asr')).toMatchObject({ severity: 'warn', detail: 'the check could not run: probe exploded' });
    const errors = r.checks.filter((c) => c.severity === 'error').map((c) => c.id);
    expect(errors).toEqual(['spec.valid', 'engines.compat', 'tools.ffmpeg', 'tools.chromium', 'audio.narration', 'audio.fonts', 'output.writable', 'disk.space']);
    for (const c of r.checks.filter((x) => x.severity === 'error')) expect(c.remedy, c.id).toBeTruthy();
    expect(one(r, 'memory.worker').severity).toBe('warn');
  });

  it('reports a probe that throws while a shared plan is made by the checks that need it, and runs every other check', async () => {
    // these probes were once called outside any check, so one exception rejected the whole preflight
    const r = await run(loadSpec('testbed-hybrid-control'), draft, { identityReady: boom, bench: boom, cpus: boom }, { FAE_CINEMATIC_IDENTITIES: '1' });
    expect([...new Set(r.checks.map((c) => c.id))]).toEqual([...PREFLIGHT_CHECKS]);
    expect(one(r, 'renderer.blender')).toMatchObject({ severity: 'warn', detail: 'the check could not run: the identity models cannot be planned: probe exploded' });
    expect(one(r, 'characters.identities')).toMatchObject({ severity: 'warn', detail: 'the check could not run: probe exploded' });
    expect(one(r, 'disk.space')).toMatchObject({ severity: 'warn', detail: 'the check could not run: probe exploded' });
    expect(r.plan.workers).toBe(1);
    expect(r.disk).toMatchObject({ items: [], need: 0, confident: 0 });
    // the validator's probe: spec.format and protection.optins say what they could not check
    const v = await run(loadArchive001(), draft, { validate: boom });
    expect(one(v, 'spec.valid').severity).toBe('warn');
    expect(one(v, 'spec.format')).toMatchObject({ severity: 'warn' });
    expect(one(v, 'spec.format').detail).toContain('the validator’s format rules were not checked');
    expect(one(v, 'protection.optins')).toMatchObject({ severity: 'warn', detail: 'the check could not run: the validator could not run (spec.valid)' });
  });
});

describe('the spec', () => {
  /** What the preflight says about a spec with the machine's own validator. */
  const valid = async (spec: ProductionSpec) => one(await run(spec, draft, { validate: defaultProbes.validate }), 'spec.valid');

  it('names what fae validate warns about: a seat beside its chair’s height (regression: the preflight asked the story validator alone)', async () => {
    const spec = loadSpec('testbed-seated-posture');
    expect((await valid(spec)).detail).not.toMatch(/sit target height/);
    const low = clone(spec);
    const sit = low.shots[0].characters[0].actions.find((a) => a.clip === 'sit')!;
    sit.target = [(sit.target as number[])[0], 0.35, (sit.target as number[])[2]]; // the stool's seat is at 0.65 m
    const row = await valid(low);
    expect(row.severity).toBe('info');
    expect(row.detail).toMatch(/^valid, with \d+ warning\(s\) \(npm run fae -- validate testbed-seated-posture\): /);
    const seat = 'S01 operator: sit target height 0.35 m, but the stool "stool" seat is at 0.65 m — use 0.65';
    expect((row.data as { warnings: string[] }).warnings).toContain(seat);
    // it writes out five of them: what the picture will show comes before what the story validator says
    const beats = ['hook', 'setup', 'development', 'escalation', 'climax', 'resolution'] as const;
    const wordy = clone(low);
    wordy.shots = beats.map((beat, k) => ({ ...clone(low.shots[0]), id: `S0${k + 1}`, beat }));
    for (const shot of wordy.shots.slice(1)) shot.characters[0].actions = [];
    expect(specIssues(wordy).filter((i) => !/ sit target height /.test(i.message)).length).toBeGreaterThan(5);
    expect((await valid(wordy)).detail).toContain(seat);
    // beside an error it is the same list (regression: a number there)
    const both = clone(low);
    both.look = { preset: 'no-such-look@1.0.0' };
    const refused = await valid(both);
    expect(refused.severity).toBe('error');
    expect((refused.data as { warnings: string[] }).warnings).toContain(seat);
    // the same list, and no second one: every reader asks one function
    expect((row.data as { warnings: string[] }).warnings).toEqual(specIssues(low).map((i) => `${i.shot ? `${i.shot} ` : ''}${i.message}`));
    // ARCHIVE 001 types at a keyboard that the arms do not quite reach (S04, S08): without those targets it has no warning
    const quiet = clone(loadArchive001());
    for (const typing of quiet.shots.flatMap((s) => s.characters.flatMap((c) => c.actions.filter((x) => x.clip === 'type')))) delete typing.target;
    expect((await valid(quiet)).detail).toBe('valid, no warning');
  });

  it('names every error of a spec whose Cycles shot has a character file that cannot be read (regression: that file alone, as a check that could not run)', async () => {
    const broken = clone(loadSpec('testbed-generated-body'));
    broken.cast[1].body = 'config/characters/testbed/no-such-body.json';
    broken.shots[2].props.push({ id: 'thing', asset: 'no-such-asset', at: [0, 0, 0], rotationY: 0, scale: 1, params: {} });
    const r = await run(broken, draft, { validate: defaultProbes.validate });
    const row = one(r, 'spec.valid');
    expect(row.severity).toBe('error');
    expect(row.detail).toMatch(/cast "operator" body "config\/characters\/testbed\/no-such-body\.json"/);
    expect(row.detail).toMatch(/S03 unknown prop asset "no-such-asset"/);
    // and the check that the file stopped is named, not left out without a word
    expect((row.data as { warnings: string[] }).warnings.filter((w) => /could not run/.test(w))).toEqual([expect.stringMatching(/^the check of the render backends could not run: .*no-such-body/)]);
    expect(one(r, 'spec.format').severity).toBe('info');
    const log = new Logger('test', { quiet: true });
    const said = vi.spyOn(log, 'error');
    expect(() => checkSpec(broken, log)).toThrow(/^2 story validation error\(s\)$/);
    expect(said.mock.calls.map(([m]) => m).join(' ')).toMatch(/no-such-body.*no-such-asset/);
  });

  it('the first stage of a run logs the same warnings', async () => {
    const log = new Logger('test', { quiet: true });
    const warned = vi.spyOn(log, 'warn');
    const spec = loadSpec('testbed-seated-posture');
    const sit = spec.shots[0].characters[0].actions.find((a) => a.clip === 'sit')!;
    sit.target = [(sit.target as number[])[0], 0.35, (sit.target as number[])[2]];
    checkSpec(spec, log);
    expect(warned).toHaveBeenCalledWith('story: operator: sit target height 0.35 m, but the stool "stool" seat is at 0.65 m — use 0.65', { shot: 'S01' });
  });
});

describe('tools', () => {
  it('no ffmpeg: an error naming ffmpeg and ffprobe, with the remedy', async () => {
    const r = await run(loadArchive001(), draft, { encoder: async () => ({ error: 'spawn ffmpeg ENOENT' }), ffprobe: async () => null });
    expect(one(r, 'tools.ffmpeg')).toMatchObject({ severity: 'error', detail: 'ffmpeg cannot be started: spawn ffmpeg ENOENT; ffprobe cannot be started' });
    expect(one(r, 'tools.ffmpeg').remedy).toContain('scripts/setup.sh');
  });

  it('another ffmpeg than the pinned one is a warning', async () => {
    const r = await run(loadArchive001(), draft, {
      encoder: async () => ({ path: 'ffmpeg', version: 'ffmpeg version 7.0.2', buildconfHash: 'x', license: 'GPL-3.0-or-later', gpl: true, nonfree: false }),
    });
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
    expect(c.detail).toBe('ffmpeg lacks encoder libx264 (render: the shot intermediates and the film (H.264))');
    expect(c.data).toEqual({ missing: ['libx264'] });
  });

  // `delivery.outputs` was an option of preflight that neither the preflight stage nor `fae preflight` ever passed: a run
  // whose spec asks for a master was told nothing before the render
  it('the outputs come from the spec: a missing ProRes encoder is a warning naming the downgrade, a missing HEVC encoder an error, each only when the spec asks for that output', async () => {
    const caps = async () => without(CAPS, 'prores_ks', 'mov', 'libx265');
    expect(one(await run(loadArchive001(), draft, { capabilities: caps }), 'tools.ffmpeg.caps').severity).toBe('info');
    const master = one(await run(asking('master-prores@1.0.0'), draft, { capabilities: caps }), 'tools.ffmpeg.caps');
    // the compose stage makes the film without a master it cannot encode, so the run is not stopped (ADR-042)
    expect(master).toMatchObject({ severity: 'warn', data: { missing: ['prores_ks', 'mov'] } });
    expect(master.detail).toBe('ffmpeg lacks encoder prores_ks (compose: the ProRes master), muxer mov (compose: the ProRes master): the run goes on without it (downgrade master-skipped)');
    const hevc = await run(asking('hevc@1.0.0'), draft, { capabilities: caps });
    expect(one(hevc, 'tools.ffmpeg.caps')).toMatchObject({ severity: 'error', data: { missing: ['libx265'] } });
    // with the film's own encoder missing too, the run would fail: one error that lists everything
    const both = one(await run(asking('master-prores@1.0.0'), draft, { capabilities: async () => without(CAPS, 'libx264', 'prores_ks') }), 'tools.ffmpeg.caps');
    expect(both).toMatchObject({ severity: 'error', data: { missing: ['libx264', 'prores_ks'] } });
    expect(both.detail).not.toContain('goes on without');
    // a run that stops after the render composes nothing: no master, nothing missing
    const early = one(await run(asking('master-prores@1.0.0'), renderS01, { capabilities: caps }), 'tools.ffmpeg.caps');
    expect(early).toMatchObject({ severity: 'info' });
    expect(early.detail).toContain('not needed by this run');
  });

  it('has the encoder of every output the spec asks for among what it needs, on an ffmpeg that has them all', async () => {
    expect(one(await run(asking('master-prores@1.0.0')), 'tools.ffmpeg.caps').detail).toMatch(/^all needed: .*\bprores_ks, mov\b/);
    expect(one(await run(loadArchive001()), 'tools.ffmpeg.caps').detail).not.toContain('prores_ks');
  });

  it('the audio filters follow the provider, the voice pitch and --audio', () => {
    const names = (o: Parameters<typeof ffmpegNeeds>[0]) => ffmpegNeeds(o).map((n) => n.name);
    // every provider: overrunning lines are time-fitted with atempo (src/engines/audio/narration.ts)
    expect(names({ provider: 'kokoro', audio: 'mix' })).toEqual(expect.arrayContaining(['atempo', 'ebur128', 'aac']));
    expect(names({ provider: 'kokoro', audio: 'mix' })).not.toContain('rubberband');
    expect(names({ provider: 'kokoro', audio: 'mix', pitch: true })).toContain('rubberband');
    expect(names({ provider: 'flite', audio: 'mix' })).toEqual(expect.arrayContaining(['flite', 'rubberband', 'atempo']));
    for (const n of ['flite', 'atempo', 'ebur128', 'aac', 'rubberband']) expect(names({ provider: 'flite', audio: 'none', pitch: true })).not.toContain(n);
    // the QC stills: a JPEG contact sheet and thumbnail, a PNG waveform
    expect(
      ffmpegNeeds({ provider: 'kokoro', audio: 'mix' })
        .filter((n) => n.stage === 'qc')
        .map((n) => `${n.kind} ${n.name}`),
    ).toEqual(expect.arrayContaining(['encoder mjpeg', 'encoder png', 'muxer image2', 'filter showwavespic']));
  });

  it('the flite filter is needed only when flite narrates; rubberband when the spec shifts the voice pitch', async () => {
    const noFlite = async () => without(CAPS, 'flite');
    expect(one(await run(loadArchive001(), draft, { capabilities: noFlite }), 'tools.ffmpeg.caps').severity).toBe('info');
    expect(one(await run(loadArchive001(), { ...draft, narration: 'flite' }, { capabilities: noFlite }), 'tools.ffmpeg.caps').detail).toContain('filter flite (audio');
    const pitched = clone(loadArchive001());
    pitched.voice.pitch = -1;
    const noRubberband = async () => without(CAPS, 'rubberband');
    expect(one(await run(loadArchive001(), draft, { capabilities: noRubberband }), 'tools.ffmpeg.caps').severity).toBe('info');
    expect(one(await run(pitched, draft, { capabilities: noRubberband }), 'tools.ffmpeg.caps').detail).toBe('ffmpeg lacks filter rubberband (audio: the voice pitch (voice.pitch))');
  });

  it('no atempo or mjpeg: an error at the stage that needs it', async () => {
    const r = await run(loadArchive001(), draft, { capabilities: async () => without(CAPS, 'atempo', 'mjpeg') });
    expect(one(r, 'tools.ffmpeg.caps').detail).toBe('ffmpeg lacks filter atempo (audio: narration lines that overrun their window), encoder mjpeg (qc: the QC contact sheet and thumbnail)');
  });

  it('a missing Chromium is an error with the setup remedy, for a --shot render too', async () => {
    const missing = async () => ({ path: '/nowhere/chrome', exists: false });
    expect(one(await run(loadArchive001(), draft, { chromium: missing }), 'tools.chromium')).toMatchObject({ severity: 'error', remedy: 'scripts/setup.sh (installs the Playwright Chromium)' });
    // --shot skips the framing stage, but its render draws in Chromium
    expect(one(await run(loadArchive001(), renderS01, { chromium: missing }), 'tools.chromium').severity).toBe('error');
  });
});

describe('narration', () => {
  it('Kokoro not cached and offline: an error with every remedy this run can use', async () => {
    const narration = vi.fn(async (provider: string, _dir: string | undefined, _spec: ProductionSpec) => ({
      available: provider !== 'kokoro',
      detail: 'the Kokoro model is not cached, and downloads are off',
    }));
    const r = await run(loadArchive001(), draft, { narration });
    const c = one(r, 'audio.narration');
    expect(c).toMatchObject({ severity: 'error', subject: 'kokoro' });
    expect(c.detail).toContain('(the Kokoro model is not cached, and downloads are off)');
    expect(c.remedy).toContain('npm run fae -- models fetch');
    expect(c.remedy).toContain('FAE_OFFLINE must be unset');
    expect(c.remedy).toContain('--narration flite');
    // --audio none is offered because the pipeline accepts it (stages/audio.ts); the film is then never approvable
    expect(c.remedy).toContain('--audio none (a film without a soundtrack; never approvable)');
    expect(narration).toHaveBeenCalledWith('kokoro', expect.stringContaining(ARCHIVE), expect.objectContaining({ id: ARCHIVE }));
    // at final, a scratch voice is no remedy
    const final = await run(loadArchive001(), { quality: 'final' }, { narration });
    expect(one(final, 'audio.narration').remedy).not.toContain('flite');
  });

  // Regression (scenario H, 2026-12-21, F1): a run switched to Kokoro keeps the spec's voice (`--narration kokoro` changes
  // the provider only), so a flite spec's voice "slt" reached Kokoro, which refuses it in the audio stage, after the
  // render. Preflight now refuses it before the first frame; the validator already refuses it in a spec that names Kokoro.
  it('a run switched to Kokoro with a voice that is not a Kokoro voice: an error before the render', async () => {
    const flite = clone(loadArchive001());
    flite.voice = { ...flite.voice, provider: 'flite', voice: 'slt' };
    const narration = vi.fn(async () => ({ available: true }));
    const c = one(await run(flite, { ...draft, narration: 'kokoro' }, { narration }), 'audio.narration');
    expect(c).toMatchObject({ severity: 'error', subject: 'kokoro' });
    expect(c.detail).toBe('voice "slt" (the spec\'s voice.voice, a flite voice) is not a Kokoro voice: --narration kokoro keeps it, and the audio stage would fail after the render');
    expect(c.remedy).toContain('voice.voice to a Kokoro voice');
    expect(narration).not.toHaveBeenCalled();
    // the spec's own voice, a Kokoro voice, or a spec with no narration line (Kokoro speaks nothing): no such error
    expect(one(await run(flite, draft), 'audio.narration').severity).toBe('info');
    expect(one(await run({ ...flite, voice: { ...flite.voice, voice: 'af_heart' } }, { ...draft, narration: 'kokoro' }), 'audio.narration').severity).toBe('info');
    const silent = { ...flite, shots: flite.shots.map((s) => ({ ...s, narration: [] })) };
    expect(one(await run(silent, { ...draft, narration: 'kokoro' }), 'audio.narration').severity).toBe('info');
  });

  it('CI: render --shot S01 at draft, offline without Kokoro: narration is not needed (info), and not probed', async () => {
    const narration = vi.fn(async () => ({ available: false }));
    const asr = vi.fn(() => ({ cached: false, downloads: false }));
    const fonts = vi.fn(probes().fonts);
    const capabilities = vi.fn(async () => without(CAPS, 'ebur128', 'aac', 'subtitles'));
    const r = await run(loadArchive001(), renderS01, { narration, asr, fonts, capabilities }, { FAE_OFFLINE: '1' });
    expect(r.stopsAfter).toBe('render');
    expect(r.blocking).toBe(false);
    expect(one(r, 'audio.narration')).toEqual({ id: 'audio.narration', area: 'audio', severity: 'info', detail: 'not needed: the run stops after render' });
    expect(one(r, 'audio.asr').severity).toBe('info');
    expect(narration).not.toHaveBeenCalled();
    expect(asr).not.toHaveBeenCalled();
    // the runtime bundle draws in-scene text: the fonts are checked
    expect(fonts).toHaveBeenCalled();
    expect(one(r, 'audio.fonts')).toMatchObject({ severity: 'info', detail: '2 fonts, each with its licence file' });
    // later stages' capabilities are not needed either
    expect(one(r, 'tools.ffmpeg.caps')).toMatchObject({ severity: 'info' });
    expect(one(r, 'tools.ffmpeg.caps').detail).toMatch(/^all needed: libx264, mp4 \(not needed by this run: atempo, ebur128, aac, /);
    expect(r.plan.shots).toEqual(['S01']);
    // the draft tier keeps the shot's frames until it verifies (config/render.json frames.persist.draft)
    expect(r.disk.items.map((i) => `${i.item}:${i.subject ?? ''}`)).toEqual(['frames:S01', 'intermediates:S01']);
    // the ARCHIVE notice is the only warning
    expect(r.checks.filter((c) => c.severity !== 'info').map((c) => c.id)).toEqual(['protection.archive']);
  });

  it('--stop-after scopes the same way; a stage the runner does not stop after scopes to the end', async () => {
    const fonts = vi.fn(probes().fonts);
    const r = await run(loadArchive001(), { quality: 'draft', stopAfter: 'preflight' }, { narration: async () => ({ available: false }), chromium: async () => ({ error: 'none' }), fonts });
    expect(r.blocking).toBe(false);
    for (const id of ['tools.chromium', 'renderer.runtime', 'renderer.backends', 'renderer.blender', 'audio.narration', 'audio.fonts', 'memory.worker']) expect(one(r, id).severity, id).toBe('info');
    expect(fonts).not.toHaveBeenCalled();
    expect(r.disk.items).toEqual([]);
    expect(r.plan.backends).toEqual({});
    // a run that stops before the render writes nothing: a small disk is no warning (it once warned for the reserve)
    const freeBytes = vi.fn(() => 1);
    const dry = await run(loadArchive001(), { quality: 'draft', stopAfter: 'preflight' }, { freeBytes });
    expect(one(dry, 'disk.space')).toEqual({ id: 'disk.space', area: 'disk', severity: 'info', detail: 'not needed: the run stops after preflight' });
    expect(freeBytes).not.toHaveBeenCalled();
    expect(one(await run(loadArchive001(), renderS01, { freeBytes }), 'disk.space').severity).not.toBe('info');
    expect(STOP_POINTS).toEqual(['validate', 'preflight', 'render']);
    expect(lastStage({})).toBe('film-approval');
    expect(lastStage({ stopAfter: 'render' })).toBe('render');
    expect(lastStage({ only: ['S01'] })).toBe('render');
    // the runner ends a run early only after validate, preflight or render (`--stop-after audio` runs to the end)
    expect(lastStage({ stopAfter: 'audio' })).toBe('film-approval');
    expect(lastStage({ stopAfter: 'audio', only: ['S01'] })).toBe('render');
  });

  it('a missing Whisper model is a warning only when it cannot be downloaded (QC then skips one check)', async () => {
    expect(one(await run(loadArchive001(), draft, { asr: () => ({ cached: false, downloads: false }) }), 'audio.asr')).toMatchObject({
      severity: 'warn',
      remedy: 'npm run fae -- models fetch (with the network)',
    });
    expect(one(await run(loadArchive001(), draft, { asr: () => ({ cached: false, downloads: true }) }), 'audio.asr').severity).toBe('info');
    const asr = vi.fn((env: NodeJS.ProcessEnv) => ({ cached: false, downloads: env.FAE_OFFLINE !== '1' }));
    await run(loadArchive001(), draft, { asr }, { FAE_OFFLINE: '1' });
    expect(asr).toHaveBeenCalledWith({ FAE_OFFLINE: '1' });
  });

  it('a font without its licence file is an error', async () => {
    const r = await run(loadArchive001(), draft, { fonts: () => ({ fonts: ['Inter-Medium.otf', 'Other-Bold.ttf'], licences: ['OFL-Inter.txt'] }) });
    expect(one(r, 'audio.fonts')).toMatchObject({ severity: 'error', detail: 'no licence file in assets/fonts/licenses for Other-Bold.ttf' });
  });
});

describe('recorded narration (the `file` provider)', () => {
  const spec = loadArchive001();
  const lines = narrationLineIds(spec);
  let dir: string | undefined;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });
  const project = (files: string[]) => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = tmp('fae-voice-');
    if (files.length) fs.mkdirSync(voiceDir(dir));
    for (const f of files) fs.writeFileSync(path.join(voiceDir(dir), f), 'x');
    return dir;
  };

  it('names the narration lines as the audio stage names them', () => {
    expect(lines).toHaveLength(spec.shots.reduce((a, s) => a + s.narration.length, 0));
    expect(lines[0]).toBe(`${spec.shots.find((s) => s.narration.length)!.id}-0`);
  });

  it('needs a take for every line: a file of its own, or a continuous take aligned with Whisper', () => {
    const whisper = vi.fn(() => true);
    expect(recordedTakes(undefined, spec, whisper)).toMatchObject({ available: false, detail: 'the project has no voice/ folder' });
    expect(recordedTakes(project([]), spec, whisper)).toMatchObject({ available: false, detail: 'the project has no voice/ folder' });
    expect(recordedTakes(project(lines.map((l, i) => `${l}.${i % 2 ? 'flac' : 'wav'}`)), spec, whisper)).toEqual({ available: true, detail: `a recording for each of the ${lines.length} line(s)` });
    expect(whisper).not.toHaveBeenCalled();
    // one line missing, no take: unavailable, naming the line
    const partial = recordedTakes(project([...lines.slice(1).map((l) => `${l}.wav`), 'notes.txt']), spec, whisper);
    expect(partial).toMatchObject({ available: false, detail: `no recording for 1 of ${lines.length} line(s) (${lines[0]}) and no continuous take` });
    expect(partial.remedy).toContain('voice/take.wav');
    // a continuous take covers the rest, if Whisper can align it
    const take = recordedTakes(project(['take.wav']), spec, whisper);
    expect(take).toMatchObject({ available: true });
    expect(take.detail).toContain(`the take take.wav is aligned with Whisper to the other ${lines.length} line(s)`);
    const offline = recordedTakes(project(['take.wav']), spec, () => false);
    expect(offline).toMatchObject({ available: false });
    expect(offline.detail).toContain('which needs the Whisper model: it is not cached, and downloads are off');
    expect(offline.remedy).toContain('npm run fae -- models fetch');
  });

  it('a line recorded with an upper-case extension (S01-0.WAV) is that line’s recording, as in the audio stage', () => {
    const whisper = vi.fn(() => true);
    expect(recordedTakes(project(lines.map((l, i) => `${l}.${i % 2 ? 'FLAC' : 'WAV'}`)), spec, whisper)).toEqual({
      available: true,
      detail: `a recording for each of the ${lines.length} line(s)`,
    });
    // a lower-case line id (s01-0.wav) is that line's recording too, here as in the audio stage (tests/voice.test.ts)
    const lower = recordedTakes(project([`${lines[0].toLowerCase()}.wav`, ...lines.slice(1).map((l) => `${l}.wav`)]), spec, whisper);
    expect(lower).toEqual({ available: true, detail: `a recording for each of the ${lines.length} line(s)` });
  });

  it('is what preflight reports for --narration file', async () => {
    const r = await run(loadArchive001(), { ...draft, narration: 'file' }, { narration: async (_p, d, s) => recordedTakes(d, s, () => true) });
    expect(one(r, 'audio.narration')).toMatchObject({ severity: 'error', subject: 'file' });
    expect(one(r, 'audio.narration').remedy).toMatch(/^record every line into the project’s voice\/ folder/);
  });
});

describe('the probes of this machine', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('Kokoro offline without its model: unavailable, and says why', async () => {
    dir = tmp('fae-models-');
    vi.stubEnv('FAE_MODEL_CACHE', dir);
    vi.stubEnv('FAE_OFFLINE', '1');
    expect(await defaultProbes.narration('kokoro', undefined, loadArchive001())).toEqual({
      available: false,
      detail: 'the Kokoro model is not cached, and downloads are off (FAE_OFFLINE=1, or the models integration is disabled)',
    });
    expect(defaultProbes.asr({ FAE_OFFLINE: '1' })).toEqual({ cached: false, downloads: false });
  }, 20_000);

  it('a recorded take offline without Whisper: unavailable', async () => {
    dir = tmp('fae-models-');
    vi.stubEnv('FAE_MODEL_CACHE', dir);
    vi.stubEnv('FAE_OFFLINE', '1');
    fs.mkdirSync(voiceDir(path.join(dir, 'proj')), { recursive: true });
    fs.writeFileSync(path.join(voiceDir(path.join(dir, 'proj')), 'take.wav'), 'x');
    const r = await defaultProbes.narration('file', path.join(dir, 'proj'), loadArchive001());
    expect(r.available).toBe(false);
    expect(r.detail).toContain('take.wav, which needs the Whisper model');
  });

  it('the output probe leaves nothing behind, and makes and removes only the directories it needs', () => {
    dir = tmp('fae-writable-');
    const deep = path.join(dir, 'out', 'project');
    expect(probeWritable(deep)).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
    // an existing directory stays, empty
    fs.mkdirSync(deep, { recursive: true });
    expect(probeWritable(deep)).toBeNull();
    expect(fs.readdirSync(deep)).toEqual([]);
    // a directory that cannot be made: the reason, and nothing left
    fs.writeFileSync(path.join(dir, 'file'), 'x');
    expect(probeWritable(path.join(dir, 'file', 'below'))).toMatch(/ENOTDIR|EEXIST/);
    expect(fs.readdirSync(dir).sort()).toEqual(['file', 'out']);
  });

  it('the MakeHuman probe looks where the generator reads (FAE_MAKEHUMAN_DIR), for every file it reads on every generation', () => {
    dir = tmp('fae-makehuman-');
    vi.stubEnv('FAE_MAKEHUMAN_DIR', dir);
    expect(defaultProbes.makehumanAssets()).toEqual({ dir, missing: ['base.obj', 'targets', 'default.mhskel', 'default_weights.mhw'] });
    fs.mkdirSync(path.join(dir, 'targets'));
    for (const f of ['base.obj', 'default.mhskel', 'default_weights.mhw']) fs.writeFileSync(path.join(dir, f), '');
    expect(defaultProbes.makehumanAssets()).toEqual({ dir, missing: [] });
    // the list is what the generator opens below its MakeHuman directory, less the head proxies a request may leave out
    const script = fs.readFileSync(path.join(REPO, 'src/engines/character/generation/blender/body_gen.py'), 'utf8');
    const read = new Set([...script.matchAll(/os\.path\.join\(mh\.ROOT, '([^']+)'/g)].map((m) => m[1]));
    expect([...read].filter((f) => !MAKEHUMAN_INPUTS.includes(f))).toEqual(['proxies']);
    expect(MAKEHUMAN_INPUTS.filter((f) => !read.has(f))).toEqual([]);
  });

  it('loads no validation-only engine: it reads the appearance flag of the character engine, and says the others are not read', async () => {
    // production code reaches the deformation, garment-physics, motion and character-detail engines only through the
    // engine registry's manifests (tests/deformation-engine.test.ts, tests/physics-garment-pipeline.test.ts); the
    // preflight stage runs in every production run, so neither it nor `fae preflight` may load them
    for (const f of ['src/pipeline/preflight.ts', 'src/pipeline/stages/preflight.ts', 'src/cli/commands/preflight.ts'])
      expect(fs.readFileSync(path.join(REPO, f), 'utf8'), f).not.toMatch(/engines\/(deformation|physics|motion|character-detail)\//);
    expect(await defaultProbes.productionFlags()).toEqual({ PRODUCTION_RENDERERS_DRAW_APPEARANCE });
    const flags = one(await run(loadArchive001()), 'characters.flags');
    expect(flags).toMatchObject({ severity: 'info', detail: `all off (PRODUCTION_RENDERERS_DRAW_APPEARANCE); ${VALIDATION_ONLY_ENGINES}` });
    expect(flags.detail).toContain('PRODUCTION_STAGES_USE_* flags are not read here');
  });
});

describe('generated bodies on disk (inspectGeneratedBody)', () => {
  it('reads what exists and generates nothing: the state, and the gates that refuse the body', () => {
    const dir = tmp('fae-bodies-');
    try {
      vi.stubEnv('FAE_OUTPUT_DIR', dir);
      const member = { id: 'operator', body: 'config/characters/testbed/testbed-operator-athletic.json' };
      const before = inspectGeneratedBody(member);
      expect(before).toMatchObject({ cast: 'operator', spec: member.body, state: 'to-generate', refused: [], c10Fails: false });
      expect(before.report).toBeUndefined();
      expect(before.ref.dir.startsWith(dir)).toBe(true);
      expect(fs.readdirSync(dir)).toEqual([]);
      // a finished generation without body.blend: still to generate (the render stage regenerates it), its gates already read
      const report = { c1: { pass: true, checks: [] }, c4: { pass: false, checks: [] }, c10: { pass: false, checks: [] } };
      writeGeneratedBody(member.body, report, { blend: false });
      expect(inspectGeneratedBody(member)).toMatchObject({ state: 'to-generate', refused: ['C4'], c10Fails: true });
      fs.writeFileSync(before.ref.blend, 'blend');
      expect(inspectGeneratedBody(member)).toMatchObject({ state: 'ready', refused: ['C4'], c10Fails: true, report });
      expect(refusingGates({ c1: { pass: false, checks: [] } } as unknown as GenerationReport)).toEqual(['C1']);
      expect(refusingGates({ c1: { pass: true, checks: [] }, c10: { pass: false, checks: [] } } as unknown as GenerationReport)).toEqual([]);
      // the probe of this machine reports a spec it cannot read, and preflight names it
      expect(defaultProbes.generatedBody({ id: 'x', body: 'config/characters/no-such-spec.json' })).toMatchObject({ error: expect.stringContaining('no-such-spec.json') });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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
        backends: async (spec) => ({
          shots: Object.fromEntries(spec.shots.map((s) => [s.id, s.id === 'S01' ? { backend: 'threejs' as const } : { backend: 'threejs' as const, fallback: 'no usable Blender ≥ 4.2.0' }])),
        }),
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

  it('Cycles shots and identity models without a production Blender: one finding for the role, naming each need', async () => {
    const tried = ['PATH: blender not found'];
    let asked = 0;
    const r = await run(
      hybrid(),
      draft,
      {
        identityReady: () => false,
        blender: () => (asked++, { install: null, tried, pinned: '5.0.1' }),
        backends: async (spec) => ({
          shots: Object.fromEntries(spec.shots.map((s) => [s.id, s.id === 'S01' ? { backend: 'threejs' as const } : { backend: 'threejs' as const, fallback: 'no usable Blender ≥ 4.2.0' }])),
        }),
      },
      { ...cyclesOn, FAE_CINEMATIC_IDENTITIES: '1' },
    );
    const bl = one(r, 'renderer.blender');
    expect(bl).toMatchObject({ severity: 'warn', subject: 'production', remedy: expect.stringContaining('scripts/setup-blender.sh') });
    expect(bl.detail).toBe(
      'no Blender 5.0.1 for role production, needed for Cycles shots (S02, S03): they fall back to Three.js (a downgrade); ' +
        'identity models to build (researcher, operator, security): they are drawn procedurally (a downgrade) (tried: PATH: blender not found)',
    );
    expect(asked).toBe(1);
    // with the production Blender: one info finding naming both needs
    const ok = await run(
      hybrid(),
      draft,
      { identityReady: () => false, blender: () => ({ install: { path: '/b', version: '5.0.1' }, tried: [], pinned: '5.0.1' }) },
      { ...cyclesOn, FAE_CINEMATIC_IDENTITIES: '1' },
    );
    expect(one(ok, 'renderer.blender')).toMatchObject({
      severity: 'info',
      subject: 'production',
      detail: expect.stringMatching(/^Blender 5\.0\.1 for Cycles shots \(S02, S03\); identity models to build/),
    });
  });

  it('Cycles shots with Blender: info, and the plan names them', async () => {
    const backends: PreflightProbes['backends'] = async (spec) => ({
      shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: s.id === 'S01' ? ('threejs' as const) : ('cycles' as const) }])),
    });
    const r = await run(hybrid(), draft, { backends }, cyclesOn);
    expect(one(r, 'renderer.backends')).toMatchObject({ severity: 'info', detail: 'three.js: S01; cycles: S02, S03' });
    expect(one(r, 'renderer.blender')).toMatchObject({ severity: 'info', subject: 'production' });
    // Cycles keeps its frames, and the draft tier keeps the Three.js shot's (config/render.json): the disk plan counts them
    expect(r.disk.items.filter((i) => i.item === 'frames').map((i) => i.subject)).toEqual(['S01', 'S02', 'S03']);
    // with --frames none the Three.js shot streams; the Cycles shots keep theirs all the same
    const streamed = await run(hybrid(), { ...draft, frames: 'none' }, { backends }, cyclesOn);
    expect(streamed.disk.items.filter((i) => i.item === 'frames').map((i) => i.subject)).toEqual(['S02', 'S03']);
  });

  it('a backend plan that fails (gpu without a GPU) is an error', async () => {
    const r = await run(
      hybrid(),
      draft,
      { backends: async (spec) => ({ shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' as const }])), error: 'FAE_CYCLES_DEVICE=gpu but no GPU' }) },
      cyclesOn,
    );
    expect(one(r, 'renderer.backends')).toMatchObject({ severity: 'error', detail: 'the render backends cannot be planned: FAE_CYCLES_DEVICE=gpu but no GPU' });
  });

  it('generated bodies: to generate without a generation Blender is an error; a body failing C1 or C4 is an error', async () => {
    const spec = loadSpec('testbed-generated-body');
    const toGenerate: PreflightProbes['generatedBody'] = (m) => ({ cast: m.id, spec: m.body, ref: {} as GeneratedBodyInspection['ref'], state: 'to-generate', refused: [], c10Fails: false });
    const noGeneration: PreflightProbes['blender'] = (role) =>
      role === 'generation' ? { install: null, tried: [], pinned: '5.0.1' } : { install: { path: '/b', version: '5.0.1' }, tried: [], pinned: '5.0.1' };
    const r = await run(spec, draft, { generatedBody: toGenerate, blender: noGeneration });
    expect(find(r, 'characters.bodies').map((c) => [c.subject, c.severity])).toEqual([
      ['operator', 'info'],
      ['security', 'info'],
    ]);
    expect(one(r, 'renderer.blender')).toMatchObject({ severity: 'error', subject: 'generation' });
    expect(one(r, 'renderer.blender').detail).toContain('generated bodies to make (operator, security): the bodies stage fails');
    const refused = await run(spec, draft, { generatedBody: (m) => ({ ...toGenerate(m), state: 'ready', refused: m.id === 'security' ? ['C4'] : [] }) });
    expect(find(refused, 'characters.bodies').map((c) => c.severity)).toEqual(['info', 'error']);
    expect(find(refused, 'characters.bodies')[1].detail).toContain('fails C4: a production never draws it');
    // with --shot the bodies are still checked (the bodies stage makes them, whatever the shots)
    expect(find(await run(spec, renderS01, { generatedBody: toGenerate, blender: noGeneration }), 'renderer.blender')[0].severity).toBe('error');
  });

  it('a body to generate without the MakeHuman assets the generator reads is an error, not "will be generated"', async () => {
    const spec = loadSpec('testbed-generated-body');
    const toGenerate: PreflightProbes['generatedBody'] = (m) => ({
      cast: m.id,
      spec: m.body,
      ref: {} as GeneratedBodyInspection['ref'],
      state: m.id === 'operator' ? 'to-generate' : 'ready',
      refused: [],
      c10Fails: false,
    });
    let asked = 0;
    const missing: PreflightProbes['makehumanAssets'] = () => (asked++, { dir: '/nowhere/makehuman', missing: ['base.obj', 'targets'] });
    // what is generated again says why
    const again: PreflightProbes['generatedBody'] = (m) => ({ ...(toGenerate(m) as GeneratedBodyInspection), because: 'made from other generator sources (key a, now b)' });
    const why = await run(spec, draft, { generatedBody: again, makehumanAssets: () => ({ dir: '/assets', missing: [] }) });
    expect(find(why, 'characters.bodies')[0]).toMatchObject({
      subject: 'operator',
      severity: 'info',
      detail: 'will be generated and measured in stage bodies (Blender role generation), then the spec is checked again on its measured foot: made from other generator sources (key a, now b)',
    });
    const r = await run(spec, draft, { generatedBody: toGenerate, makehumanAssets: missing });
    expect(find(r, 'characters.bodies').map((c) => [c.subject, c.severity])).toEqual([
      ['operator', 'error'],
      ['security', 'info'],
    ]);
    expect(find(r, 'characters.bodies')[0]).toMatchObject({
      detail: 'cannot be generated: the MakeHuman CC0 assets the generator reads are missing in /nowhere/makehuman (base.obj, targets)',
      remedy: expect.stringContaining('scripts/fetch-makehuman.sh'),
    });
    expect(r.blocking).toBe(true);
    // a body that exists needs no assets, and a run that stops before the bodies are made does not ask
    asked = 0;
    await run(spec, draft, { makehumanAssets: missing });
    expect(asked).toBe(0);
    await run(spec, { quality: 'draft', stopAfter: 'preflight' }, { generatedBody: toGenerate, makehumanAssets: missing });
    expect(asked).toBe(0);
  });

  it('a cinematic identity without its model and without Blender: a warning and a downgrade', async () => {
    const r = await run(hybrid(), draft, { identityReady: () => false, blender: () => ({ install: null, tried: [], pinned: '5.0.1' }) }, { FAE_CINEMATIC_IDENTITIES: '1' });
    const ids = find(r, 'characters.identities');
    expect(ids.map((c) => [c.subject, c.severity])).toEqual([
      ['researcher', 'warn'],
      ['operator', 'warn'],
      ['security', 'warn'],
    ]);
    expect((ids[0].data as { downgrades: unknown[] }).downgrades).toEqual([
      { kind: 'identity-model-skipped', subject: 'researcher', requested: 'identity model', used: 'procedural', reason: 'not built and no usable Blender to build it' },
    ]);
    expect(one(r, 'renderer.blender')).toMatchObject({ severity: 'warn', subject: 'production' });
    expect(one(r, 'renderer.blender').detail).toContain('needed for identity models to build (researcher, operator, security): they are drawn procedurally (a downgrade)');
    // switched off (the default): Three.js draws the procedural characters, as before
    expect(one(await run(hybrid(), draft, { identityReady: () => false }), 'characters.identities')).toMatchObject({ severity: 'info' });
  });
});

describe('the character production contract (characters.contract) and the character-detail switch (characters.detail)', () => {
  it('one finding per cast member from inspectCharacters: info with its state and every substitution listed', async () => {
    const spec = loadArchive001();
    const r = await run(spec, draft);
    const found = find(r, 'characters.contract');
    expect(found.map((c) => c.subject)).toEqual(spec.cast.map((m) => m.id));
    for (const c of found) {
      expect(c.severity, c.subject).toBe('info');
      expect(c.detail, c.subject).toMatch(/^ready; \d+ shot\(s\) of this run by the backend plan; /);
    }
    // identity models off (the default): a cinematic cast member is drawn procedurally by Three.js, listed, not a warning
    const inspected = inspectCharacters(spec, { quality: 'draft', backends: { shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' as const }])) }, env: {} });
    for (const c of inspected.contracts) {
      const finding = found.find((f) => f.subject === c.identity.cast)!;
      expect((finding.data as { substitutions: unknown[] }).substitutions).toEqual(c.substitutions);
      if (c.substitutions.length) expect(finding.detail).toContain(`substitution: ${c.substitutions[0].kind} in `);
      else expect(finding.detail).toContain('no substitution');
    }
  });

  it('is given the backend plan of renderer.backends (with each fallback), the shots of the run and the env', async () => {
    const seen: CharacterPreparationOptions[] = [];
    const backends: PreflightProbes['backends'] = async (spec) => ({
      shots: Object.fromEntries(spec.shots.map((s) => [s.id, s.id === 'S01' ? { backend: 'threejs' as const } : { backend: 'threejs' as const, fallback: 'no usable Blender ≥ 4.2.0' }])),
    });
    const characters: PreflightProbes['characters'] = (spec, o) => (seen.push(o), inspectCharacters(spec, o));
    const r = await run(loadSpec('testbed-hybrid-control'), renderS01, { backends, characters }, { FAE_CYCLES: '1' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ quality: 'draft', only: ['S01'], env: { FAE_CYCLES: '1' } });
    expect(seen[0].backends!.shots.S02).toEqual({ backend: 'threejs', fallback: 'no usable Blender ≥ 4.2.0' });
    // a fallback is the warning of renderer.backends; the contract lists it as a substitution (only in the shots of the run)
    expect(find(r, 'characters.contract').every((c) => c.severity === 'info')).toBe(true);
    const all = await run(loadSpec('testbed-hybrid-control'), draft, { backends }, { FAE_CYCLES: '1' });
    expect(find(all, 'characters.contract').some((c) => c.detail.includes('backend-fallback in S02'))).toBe(true);
    // a plan that failed is not passed on: the contract derives the shots that ask for Cycles itself
    seen.length = 0;
    await run(loadSpec('testbed-hybrid-control'), draft, {
      backends: async (spec) => ({ shots: Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' as const }])), error: 'no GPU' }),
      characters,
    });
    expect(seen[0].backends).toBeUndefined();
  });

  it('a refused cast member is an error naming the field, the reason and the remedy; the run is blocked', async () => {
    const spec = clone(loadArchive001());
    spec.cast[0] = { ...spec.cast[0], body: 'config/characters/e2e/e2e-01-standard.json' };
    const r = await run(spec, draft);
    const refused = find(r, 'characters.contract').filter((c) => c.severity === 'error');
    expect(refused.map((c) => c.subject)).toEqual([spec.cast[0].id]);
    expect(refused[0].detail).toContain('cast[].body: ');
    expect(refused[0].detail).toContain('is a protected production');
    expect(refused[0].remedy).toContain('remove cast[].body');
    expect(r.blocking).toBe(true);
  });

  it('a probe that throws is a warning (never a pass); a run that stops before the render does not inspect', async () => {
    expect(one(await run(loadArchive001(), draft, { characters: boom }), 'characters.contract')).toMatchObject({ severity: 'warn', detail: 'the check could not run: probe exploded' });
    let asked = 0;
    const r = await run(loadArchive001(), { quality: 'draft', stopAfter: 'preflight' }, { characters: (spec, o) => (asked++, inspectCharacters(spec, o)) });
    expect(asked).toBe(0);
    expect(one(r, 'characters.contract').severity).toBe('info');
  });

  it('characters.detail: off is info; validation is info for a testbed and an error for a protected production; other modes are info', async () => {
    expect(detailModeEnvName()).toBe(detailModeEnv());
    expect(DETAIL_PLAN_MODE).toBe(QC_DETAIL_PLAN_MODE);
    const name = detailModeEnvName();
    expect(one(await run(loadArchive001()), 'characters.detail')).toMatchObject({
      severity: 'info',
      detail: `${name} is not set: no character plan is computed (the character-detail engine is not loaded)`,
    });
    expect(one(await run(loadArchive001(), draft, {}, { [name]: ' disabled ' }), 'characters.detail').severity).toBe('info');
    const testbed = one(await run(loadSpec('testbed-hybrid-control'), draft, {}, { [name]: 'validation' }), 'characters.detail');
    expect(testbed).toMatchObject({ severity: 'info' });
    expect(testbed.detail).toContain('character-detail-plan');
    expect(one(await run(loadSpec('testbed-hybrid-control'), draft, {}, { [name]: 'preview' }), 'characters.detail').detail).toContain('no production stage computes a plan in this mode');
    const refused = await run(loadArchive001(), draft, {}, { [name]: ' validation ' });
    expect(one(refused, 'characters.detail')).toMatchObject({ severity: 'error', subject: ARCHIVE, remedy: `unset ${name} (or set it to disabled) for this production` });
    expect(refused.blocking).toBe(true);
    // in any other mode no stage of a run loads the engine, so nothing would fail: not an error, even for ARCHIVE
    // (ADR-038: errors only for what would fail anyway)
    for (const value of ['preview', 'production-opt-in', 'not-a-mode']) {
      const r = await run(loadArchive001(), draft, {}, { [name]: value });
      expect(one(r, 'characters.detail'), value).toMatchObject({ severity: 'info', detail: `${name}=${value}: no production stage computes a plan in this mode (QC computes it for validation only)` });
      expect(r.blocking, value).toBe(false);
    }
    // a run that stops before QC never computes the plan: not needed
    expect(one(await run(loadArchive001(), renderS01, {}, { [name]: 'validation' }), 'characters.detail').severity).toBe('info');
  });

  it("the brief's character configurations are checked by the contract, not left open", () => {
    const item = BRIEF_COVERAGE.find((c) => c.item === 'character configurations')!;
    expect(item.checks).toEqual(['characters.bodies', 'characters.identities', 'characters.contract', 'characters.detail']);
    expect(item.note).not.toContain('does not exist yet');
    for (const c of item.checks) expect(PREFLIGHT_CHECKS).toContain(c);
  });
});

describe('disk, memory, output', () => {
  it('disk short of the benchmarked files: an error with the breakdown', async () => {
    const r = await run(loadArchive001(), draft, { freeBytes: () => 10 * MB });
    const c = one(r, 'disk.space');
    expect(c.severity).toBe('error');
    // the kept frames of the draft tier are a bound: they are in the breakdown, not in what the run writes at least
    expect(c.detail).toMatch(
      /^10 MB free < \d+ MB that the run writes by measured and benchmarked sizes alone \(frames \d+ MB \(bound\), intermediates \d+ MB \(benchmark\), audio \d+ MB \(bound\), film \d+ MB \(bound\), preview \d+ MB \(bound\)\)$/,
    );
    expect(c.remedy).toContain('FAE_OUTPUT_DIR');
  });

  it('counts the preview the register stage makes of every film, and the master when the spec asks for one', async () => {
    const items = async (spec: ProductionSpec, opts: PreflightOptions) => (await run(spec, opts)).disk.items;
    const film = await items(loadArchive001(), draft);
    expect(film.map((i) => i.item)).toContain('preview');
    expect(film.map((i) => i.item)).not.toContain('master');
    const master = (await items(asking('master-prores@1.0.0'), draft)).find((i) => i.item === 'master');
    expect(master).toMatchObject({ basis: 'bound', bytes: Math.ceil(DISK_BOUNDS.masterBytesPerFrame * 30 * buildTimeline(loadArchive001()).duration) });
    // every ProRes frame is coded on its own: a film at 60 fps has twice the master
    const at60 = asking('master-prores@1.0.0');
    const fast = (await items({ ...at60, format: { ...at60.format, fps: 60 } }, draft)).find((i) => i.item === 'master');
    expect(fast!.bytes / master!.bytes).toBeCloseTo(2, 6);
    // a run that stops after the render makes neither
    expect((await items(asking('master-prores@1.0.0'), renderS01)).map((i) => i.item).filter((i) => i === 'master' || i === 'preview')).toEqual([]);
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
    const scriptApproved = vi.fn(() => true);
    const narration = vi.fn(async (_p: string, _d: string | undefined, _s: ProductionSpec) => ({ available: true }));
    const r = await run(loadArchive001(), { ...draft, projectId: '../escape' }, { writable, existing, narration, scriptApproved });
    expect(one(r, 'spec.id')).toMatchObject({ severity: 'error', subject: '../escape' });
    expect(one(r, 'spec.id').detail).toContain('is not a project id: it is a path');
    expect(one(r, 'output.writable').severity).toBe('info');
    expect(writable).not.toHaveBeenCalled();
    expect(existing).not.toHaveBeenCalled();
    expect(scriptApproved).not.toHaveBeenCalled();
    expect(narration.mock.calls[0][1]).toBeUndefined();
  });

  it('a project whose directory and spec id differ is an error (a run refuses it)', async () => {
    const r = await run(loadArchive001(), { ...draft, projectId: 'archive-009-elsewhere' });
    expect(one(r, 'spec.id')).toMatchObject({ severity: 'error', detail: `the project "archive-009-elsewhere" holds the spec of "${ARCHIVE}": a run refuses it` });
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

  it('final: an unapproved script does not hide a narration provider the policy refuses (both are errors)', async () => {
    // the policy names one reason at a time; preflight once reported only the approval, and the provider refusal came
    // after the script was approved
    const both = await run(loadArchive001(), { quality: 'final', narration: 'flite' }, { scriptApproved: () => false });
    const found = find(both, 'policy.script');
    expect(found.map((c) => c.severity)).toEqual(['error', 'error']);
    expect(found[0].detail).toContain('approve the script');
    expect(found[0].remedy).toContain(`approve ${ARCHIVE} script`);
    expect(found[1].detail).toContain('narration provider "flite" is not allowed for final quality');
    expect(found[1].remedy).toContain('config/series.json');
    // approved: the provider refusal alone; a draft: the provider refusal once, the missing approval a label
    expect(find(await run(loadArchive001(), { quality: 'final', narration: 'flite' }), 'policy.script').map((c) => c.severity)).toEqual(['error']);
    const draftRefused = find(await run(loadArchive001(), { quality: 'draft', narration: 'elevenlabs' }, { scriptApproved: () => false }), 'policy.script');
    expect(draftRefused).toHaveLength(1);
    expect(draftRefused[0].detail).toContain('is not allowed for draft runs');
  });

  it('options the pipeline cannot honour are errors; options it ignores are warnings', async () => {
    // kept frames are honoured since the frames library (ADR-037): planned, not refused
    const kept = await run(loadArchive001(), { ...draft, frames: 'png' });
    expect(one(kept, 'policy.options')).toMatchObject({ severity: 'info', detail: 'frames png, audio mix' });
    expect(kept.plan.frames).toBe('png');
    // a frame range for more or fewer than one shot is what the frame options still refuse (assertFrameOptionsAvailable)
    const range = one(await run(loadArchive001(), { ...draft, frameRange: { first: 0, last: 3 } }), 'policy.options');
    expect(range).toMatchObject({ severity: 'error', detail: 'a frame range (--frames a-b) needs exactly one shot (--shot S)' });
    expect(range.remedy).toBe('--frames takes png or none; a frame range a-b needs exactly one --shot and kept frames (not --frames none)');
    // --shot without the stop after render: the run would render, then fail
    const shot = one(await run(loadArchive001(), { ...draft, only: ['S01'] }), 'policy.options');
    expect(shot).toMatchObject({ severity: 'error', detail: '--shot renders only some shots; it must stop after the render stage (the run would fail there)' });
    expect(shot.remedy).toBe(`npm run fae -- render ${ARCHIVE} --shot S01 (it stops after the render stage)`);
    // --stop-after audio: the runner does not stop there, so the checks cover the whole run
    const audio = await run(loadArchive001(), { ...draft, stopAfter: 'audio' });
    expect(audio.stopsAfter).toBe('film-approval');
    expect(one(audio, 'policy.options')).toMatchObject({
      severity: 'warn',
      detail: '--stop-after audio is not honoured: a run ends early only after validate, preflight, render; this one goes on to film-approval',
    });
    // a shot the film does not have: nothing is rendered for it
    const unknown = await run(loadArchive001(), { ...renderS01, only: ['S01', 'S99'] });
    expect(one(unknown, 'policy.options')).toMatchObject({ severity: 'warn' });
    expect(one(unknown, 'policy.options').detail).toMatch(/^--shot S99: not a shot of this film \(S01, S02, .*\): nothing is rendered for it$/);
    expect(unknown.plan.shots).toEqual(['S01']);
    expect(one(await run(loadArchive001(), renderS01), 'policy.options')).toMatchObject({ severity: 'info', detail: 'frames png, audio mix, shots S01' });
    expect(one(await run(loadArchive001(), { ...renderS01, frames: 'none' }), 'policy.options')).toMatchObject({ severity: 'info', detail: 'frames none, audio mix, shots S01' });
    // the last stage is where every run ends: `--stop-after film-approval` is honoured, no warning
    expect(one(await run(loadArchive001(), { ...draft, stopAfter: 'film-approval' }), 'policy.options')).toMatchObject({ severity: 'info' });
  });

  it('the stop points are the stages after which the runner stops a run (src/pipeline/runner.ts)', () => {
    const runner = fs.readFileSync(path.join(REPO, 'src', 'pipeline', 'runner.ts'), 'utf8');
    const stops = [...runner.matchAll(/stopHere\('([a-z-]+)'\)/g)].map((m) => m[1]);
    expect([...new Set(stops)].sort()).toEqual([...STOP_POINTS].sort());
  });

  it('an opt-in a protected production refuses is reported once, by protection.optins (the validator decides)', async () => {
    const spec = clone(loadArchive001());
    spec.delivery = { ...(spec.delivery ?? {}), color: 'bt709@1.0.0' };
    expect(validateSpec(spec).filter((i) => i.severity === 'error')).toHaveLength(1);
    const r = await run(spec, draft, { validate: validateSpec });
    expect(one(r, 'protection.optins')).toMatchObject({ severity: 'error' });
    expect(one(r, 'protection.optins').detail).toContain('delivery.color "bt709@1.0.0"');
    expect(one(r, 'spec.valid').severity).toBe('info');
    expect(r.counts.error).toBe(1);
    expect(one(r, 'protection.archive').severity).toBe('warn');
    // the same opt-in elsewhere is the spec's business
    const testbed = loadSpec('testbed-hybrid-control');
    testbed.delivery = { color: 'bt709@1.0.0' };
    const t = await run(testbed, draft, { validate: validateSpec });
    expect(one(t, 'protection.optins')).toMatchObject({ severity: 'info', detail: 'not a protected production' });
    expect(one(t, 'protection.archive').severity).toBe('info');
  });

  it('a protected production in a scratch copy is no warning', async () => {
    const r = await run(loadArchive001(), draft, {}, { FAE_PROJECTS_DIR: '/scratch/projects', FAE_OUTPUT_DIR: '/scratch/output' });
    expect(one(r, 'protection.archive')).toMatchObject({ severity: 'info' });
    expect(one(r, 'protection.archive').detail).toContain('a scratch copy (FAE_PROJECTS_DIR)');
  });

  it('FAE_PROJECTS_DIR inside a git checkout is no scratch copy: the warning stays', async () => {
    // once any FAE_PROJECTS_DIR counted as a scratch copy, so `FAE_PROJECTS_DIR=projects` (the tracked tree itself)
    // turned the warning into "its tracked files are not touched" while a run rewrote them
    for (const dir of [path.join(REPO, 'projects'), 'projects']) {
      const r = await run(loadArchive001(), draft, {}, { FAE_PROJECTS_DIR: dir, FAE_OUTPUT_DIR: '/scratch/output' });
      expect(one(r, 'protection.archive').severity, dir).toBe('warn');
      expect(one(r, 'protection.archive').detail, dir).toContain('FAE_PROJECTS_DIR is inside a git checkout');
    }
    // a link to the tracked tree is the tracked tree
    const dir = tmp('fae-scratch-link-');
    try {
      fs.symlinkSync(path.join(REPO, 'projects'), path.join(dir, 'projects'));
      const r = await run(loadArchive001(), draft, {}, { FAE_PROJECTS_DIR: path.join(dir, 'projects'), FAE_OUTPUT_DIR: '/scratch/output' });
      expect(one(r, 'protection.archive').severity).toBe('warn');
      // a copy of its own, outside any checkout, is a scratch copy
      fs.mkdirSync(path.join(dir, 'copy', ARCHIVE), { recursive: true });
      const copy = await run(loadArchive001(), draft, {}, { FAE_PROJECTS_DIR: path.join(dir, 'copy'), FAE_OUTPUT_DIR: '/scratch/output' });
      expect(one(copy, 'protection.archive').severity).toBe('info');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('project ids', () => {
  it('refuses paths and anything the spec id would refuse', () => {
    expect(projectIdProblem(ARCHIVE)).toBeNull();
    expect(projectIdProblem('testbed-hybrid-control')).toBeNull();
    for (const id of ['../x', '..', '.', 'a/b', 'a\\b', '/abs', 'projects/../../etc']) expect(projectIdProblem(id), id).toMatch(/is a path/);
    for (const id of ['Upper', 'a_b', 'a--b', '-a', 'a-', ' a']) expect(projectIdProblem(id), id).toMatch(/is not a project id \(/);
    expect(projectIdProblem(undefined)).toBe('no project id given');
    expect(projectIdProblem('')).toBe('no project id given');
  });
});

describe('preflight stage', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const context = (spec: ProductionSpec, runId: string): RunContext => {
    dir = tmp('fae-preflight-');
    vi.stubEnv('FAE_OUTPUT_DIR', dir);
    return {
      projectId: spec.id,
      runId,
      spec,
      opts: { quality: 'draft', stopAfter: 'render', only: ['S01'] },
      log: new Logger('test', { quiet: true }),
      entry: { runId, startedAt: '2026-12-15T00:00:00.000Z', status: 'running', stages: {} } as unknown as HistoryEntry,
      journal: openJournal(spec.id, runId),
      decision: { allowed: true, provider: 'kokoro', warnings: [], scriptApproved: true },
    } as unknown as RunContext;
  };

  it('writes preflight.json, records its summary and the hash of its bytes, and returns the report', async () => {
    const ctx = context(loadSpec('testbed-hybrid-control'), 'run-ok');
    const report = await preflightStage(ctx, probes(), {});
    const file = path.join(dir!, 'testbed-hybrid-control', 'runs', 'run-ok', 'preflight.json');
    const bytes = fs.readFileSync(file);
    expect(JSON.parse(bytes.toString('utf8'))).toEqual(JSON.parse(JSON.stringify(report)));
    expect(ctx.entry.preflight).toEqual({ ok: true, errors: 0, warnings: 0, reportSha256: crypto.createHash('sha256').update(bytes).digest('hex') });
    expect(ctx.preflight).toBe(report);
    expect(report).toMatchObject({ stopsAfter: 'render', plan: { shots: ['S01'] } });
    expect(preflightDetail(report)).toBe(`${report.checks.length} checks: 0 error(s), 0 warning(s)`);
  });

  it('the run checks what its spec asks for: a master this ffmpeg cannot encode is in the report, and the run goes on', async () => {
    const spec: ProductionSpec = { ...loadSpec('testbed-hybrid-control'), delivery: { outputs: ['master-prores@1.0.0'] } };
    const ctx = context(spec, 'run-master');
    ctx.opts = { quality: 'draft' };
    const report = await preflightStage(ctx, probes({ capabilities: async () => without(CAPS, 'prores_ks') }), {});
    expect(one(report, 'tools.ffmpeg.caps')).toMatchObject({ severity: 'warn', data: { missing: ['prores_ks'] } });
    expect(report.disk.items.map((i) => i.item)).toContain('master');
    expect(ctx.entry.preflight).toMatchObject({ ok: true, errors: 0 });
  });

  it('stops the run with every error and its remedy in one PermanentError, after writing the report', async () => {
    const ctx = context(loadSpec('testbed-hybrid-control'), 'run-blocked');
    const err = await preflightStage(ctx, probes({ encoder: async () => ({ error: 'ENOENT' }), writable: () => 'EACCES' }), {}).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentError);
    expect(err.message).toMatch(
      /^preflight: 2 blocking problem\(s\) — \[tools\.ffmpeg\] ffmpeg cannot be started: ENOENT \(remedy: .*\) \| \[output\.writable\] the output directory cannot be written: EACCES \(remedy: .*\)$/,
    );
    expect(ctx.entry.preflight).toMatchObject({ ok: false, errors: 2 });
    expect(fs.existsSync(path.join(dir!, 'testbed-hybrid-control', 'runs', 'run-blocked', 'preflight.json'))).toBe(true);
  });

  it('keeps "no checks yet" for an empty outcome', () => {
    expect(preflightDetail({ checks: [], blocking: false })).toBe('no checks yet');
  });
});

describe('resume checks (ADR-043)', () => {
  // ARCHIVE 001 S01: 3.6 s at 30 fps, cut out = 108 frames
  const S01 = 108;
  const kept = (o: {
    shot?: string;
    backend?: 'threejs' | 'cycles';
    quality?: 'draft' | 'preview' | 'high' | 'final';
    reusable: number;
    stale?: KeptFrameSet['stale'];
    released?: boolean;
    manifest?: boolean;
  }): KeptFrameSet => {
    const recorded = o.stale?.length ? 64 : o.reusable;
    const inspection: FrameInspection = {
      dir: '/frames',
      manifest: o.manifest === false ? null : ({ key: 'k1' } as FrameInspection['manifest']),
      stale: false,
      total: S01,
      recorded: o.manifest === false ? 0 : recorded,
      reusable: o.reusable,
      missing: Array.from({ length: S01 - o.reusable }, (_, i) => o.reusable + i),
      failed: [],
      corrupt: [],
      unrecorded: o.manifest === false ? ['f00000.png', 'f00001.png'] : [],
      bytes: recorded * 1000,
      ...(o.released ? { released: { at: '2026-12-01T00:00:00.000Z', reason: 'intermediate verified', frames: S01, bytes: 0 } as unknown as FrameInspection['released'] } : {}),
    };
    return { shot: o.shot ?? 'S01', quality: o.quality ?? 'draft', backend: o.backend ?? 'threejs', dir: '/frames', inspection, stale: o.stale ?? [], unchecked: ['chromium', 'gl'] };
  };
  const findings = (r: PreflightReport, id: string) => r.checks.filter((c) => c.id === id);

  it('kept frames a resume reuses are info, with what is left to render', async () => {
    const r = await run(loadArchive001(), { ...renderS01, frames: 'png' }, { keptFrames: () => [kept({ reusable: 40 })] });
    expect(findings(r, 'resume.frames')).toEqual([
      expect.objectContaining({ severity: 'info', subject: 'S01', detail: `40 of ${S01} frame(s) kept: reused, ${S01 - 40} to render (not checked before the render: chromium, gl)` }),
    ]);
    expect(findings(r, 'resume.stale')).toEqual([expect.objectContaining({ severity: 'info', detail: 'no stale kept frames at draft' })]);
  });

  it('a stale set the run uses is a warning naming the frames and the input that changed', async () => {
    const stale = [{ fact: 'runtimeHash', was: 'a1', now: 'b2' }];
    const r = await run(loadArchive001(), { ...renderS01, frames: 'png' }, { keptFrames: () => [kept({ reusable: 0, stale })] });
    expect(findings(r, 'resume.stale')).toEqual([expect.objectContaining({ severity: 'warn', subject: 'S01', detail: 'S01: 64 frames will be discarded: runtimeHash a1 → b2' })]);
    // and resume.frames does not count it again
    expect(findings(r, 'resume.frames')).toEqual([expect.objectContaining({ severity: 'info', detail: 'no kept frames for the shots of this run at draft: every frame is rendered' })]);
    expect(r.blocking).toBe(false);
  });

  it('long hashes are shortened; a stale set this run does not use (another shot, or not in the spec) is info', async () => {
    const stale = [{ fact: 'payloadHash', was: 'a'.repeat(64), now: 'b'.repeat(64) }];
    const r = await run(
      loadArchive001(),
      { ...renderS01, frames: 'png' },
      { keptFrames: () => [kept({ shot: 'S09', reusable: 0, stale: [{ fact: 'shot', was: 'S09', now: '(not in the spec)' }] }), kept({ shot: 'S02', reusable: 0, stale })] },
    );
    const f = findings(r, 'resume.stale');
    expect(f.map((c) => c.severity)).toEqual(['info', 'info']);
    expect(f[1].detail).toContain(`payloadHash ${'a'.repeat(12)} → ${'b'.repeat(12)}`);
    expect(f[1].detail).toContain('npm run fae -- clean archive-001-the-last-signal frames');
  });

  it('a run that streams its Three.js frames ignores the kept ones (and leaves them)', async () => {
    const r = await run(
      loadArchive001(),
      { ...renderS01, frames: 'none' },
      { keptFrames: () => [kept({ reusable: 40 }), kept({ reusable: 0, shot: 'S01', stale: [{ fact: 'seed', was: '1', now: '2' }] })] },
    );
    expect(findings(r, 'resume.frames')).toEqual([
      expect.objectContaining({ severity: 'info', subject: 'S01', detail: '40 kept frame(s) not used: this run streams its frames (--frames none); the folder is left as it is' }),
    ]);
    // a stale set a streaming run does not touch is no warning
    expect(findings(r, 'resume.stale').map((c) => c.severity)).toEqual(['info']);
  });

  it('a partial Three.js set is reused at every tier (FRAME_RESUME_CAPABLE)', async () => {
    for (const quality of ['draft', 'preview', 'high', 'final'] as const) {
      const r = await run(loadArchive001(), { quality, stopAfter: 'render', only: ['S01'], frames: 'png' }, { keptFrames: () => [kept({ reusable: 40, quality })] });
      expect(findings(r, 'resume.frames'), quality).toEqual([
        expect.objectContaining({ severity: 'info', subject: 'S01', detail: `40 of ${S01} frame(s) kept: reused, ${S01 - 40} to render (not checked before the render: chromium, gl)` }),
      ]);
    }
    // a tier whose seek gate has not passed: every frame is planned again, for Three.js only
    const noSeek = { threejs: { preview: false }, cycles: { preview: true } };
    expect(frameSummary(kept({ reusable: 40, quality: 'preview' }), S01, noSeek)).toMatchObject({ reusable: 0, stale: false, missing: { length: S01 } });
    expect(frameSummary(kept({ reusable: 40, quality: 'preview', backend: 'cycles' }), S01, noSeek)).toMatchObject({ reusable: 40, missing: { length: S01 - 40 } });
  });

  it('released sets and unrecorded files are reported for what the render does with them', async () => {
    const released = await run(loadArchive001(), { ...renderS01, frames: 'png' }, { keptFrames: () => [kept({ reusable: 0, released: true })] });
    expect(findings(released, 'resume.frames')[0].detail).toMatch(/^the kept frames were released \(intermediate verified\)/);
    const unrecorded = await run(loadArchive001(), { ...renderS01, frames: 'png' }, { keptFrames: () => [kept({ reusable: 0, manifest: false })] });
    expect(findings(unrecorded, 'resume.frames')[0].detail).toBe('2 frame file(s) no manifest records: the render deletes them and draws every frame');
  });

  it('are not probed for a run that stops before the render, and a probe that throws is a warning', async () => {
    const early = await run(loadArchive001(), { quality: 'draft', stopAfter: 'preflight' }, { keptFrames: boom });
    expect(findings(early, 'resume.frames').map((c) => c.severity)).toEqual(['info']);
    expect(findings(early, 'resume.stale').map((c) => c.severity)).toEqual(['info']);
    const broken = await run(loadArchive001(), { ...renderS01, frames: 'png' }, { keptFrames: boom });
    expect(findings(broken, 'resume.frames')).toEqual([expect.objectContaining({ severity: 'warn', detail: 'the check could not run: probe exploded' })]);
  });

  it('the default probe reads a real folder without changing it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-resume-'));
    try {
      const prev = process.env.FAE_OUTPUT_DIR;
      process.env.FAE_OUTPUT_DIR = dir;
      try {
        expect(defaultProbes.keptFrames('archive-001-the-last-signal', loadArchive001(), 'draft')).toEqual([]);
      } finally {
        if (prev === undefined) delete process.env.FAE_OUTPUT_DIR;
        else process.env.FAE_OUTPUT_DIR = prev;
      }
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
