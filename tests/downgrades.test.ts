/**
 * Downgrades (src/pipeline/render-config.ts downgradesOf, ADR-042): what a run used that is not what was asked for, as
 * one pure function of the resolved configuration and the run's outcomes; the run collects the outcomes from its
 * context (only the shots its render stage drew or reused); the QC `downgrades` check passes when the tier is the only
 * one and blocks production at final for a fallback backend, a scratch voice and a film without sound. An upscale (a
 * format larger than the final tier renders) is a warning of the validator below final, an error at final, and a
 * downgrade of every run that makes one.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRenderConfig, type RenderConfig } from '../src/core/config.js';
import { Logger } from '../src/core/logger.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { castCharacter } from '../src/engines/character/index.js';
import { identityAsset } from '../src/engines/cycles/index.js';
import { DOWNGRADES_BLOCKING_AT_FINAL, downgradesCheck } from '../src/engines/qc/checks.js';
import { formatUpscaleIssues, validateSpec } from '../src/engines/story/validate.js';
import { PermanentError } from '../src/pipeline/cache.js';
import type { HistoryEntry } from '../src/pipeline/production.js';
import {
  DOWNGRADE_REASON_MAX,
  assertValidAtQuality,
  downgradesOf,
  identitiesSkipped,
  noteDowngrades,
  recordedDowngrade,
  resolveRenderConfig,
  runOutcomes,
  type RunOutcomes,
} from '../src/pipeline/render-config.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import { twoShotSpec } from './film-fixtures.js';
import { clone, loadArchive001 } from './helpers.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-downgrades-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => vi.stubEnv('FAE_OUTPUT_DIR', path.join(tmp, 'out')));
afterEach(() => vi.unstubAllEnvs());

const CFG = loadRenderConfig();
const config = (o: Partial<RunOptions> = {}, spec: ProductionSpec = twoShotSpec(), cfg: RenderConfig = CFG) => resolveRenderConfig(spec, { quality: 'final', ...o }, { render: cfg, env: {} });
const kinds = (list: { kind: string }[]) => list.map((d) => d.kind);
/** The largest 9:16 format above the final tier (1080x1920) that the delivery encode's H.264 level 4.2 still allows. */
const BIG = { width: 1116, height: 1984 };

describe('downgradesOf', () => {
  it('none for a final run that used what was asked for', () => {
    expect(downgradesOf(config(), { shots: { S01: { backend: 'threejs' }, S03: { backend: 'threejs' } } })).toEqual([]);
  });

  it('the tier below final', () => {
    expect(downgradesOf(config({ quality: 'draft' }))).toEqual([
      { kind: 'quality-tier', requested: 'final', used: 'draft', reason: "a draft run: 360x640 and the draft tier's effects, for review only" },
    ]);
    expect(kinds(downgradesOf(config({ quality: 'high' })))).toEqual(['quality-tier']);
  });

  it('every shot drawn by another backend than the one it asked for, in shot order', () => {
    const spec = twoShotSpec();
    spec.shots[0].render = { backend: 'cycles' };
    spec.shots[1].render = { backend: 'cycles' };
    const d = downgradesOf(config({}, spec), { shots: { S03: { backend: 'threejs', fallback: 'no usable Blender' }, S01: { backend: 'threejs' } } });
    expect(d).toEqual([
      { kind: 'backend-fallback', subject: 'S01', requested: 'cycles', used: 'threejs', reason: 'cycles was not available' },
      { kind: 'backend-fallback', subject: 'S03', requested: 'cycles', used: 'threejs', reason: 'no usable Blender' },
    ]);
    // a shot drawn as asked is none
    expect(downgradesOf(config({}, spec), { shots: { S01: { backend: 'cycles' } } })).toEqual([]);
  });

  it('cast members drawn procedurally although their identity model was asked for', () => {
    expect(downgradesOf(config(), { identitiesSkipped: { security: 'build failed', researcher: 'not built' } })).toEqual([
      { kind: 'identity-model-skipped', subject: 'researcher', requested: 'identity model', used: 'procedural stand-in', reason: 'not built' },
      { kind: 'identity-model-skipped', subject: 'security', requested: 'identity model', used: 'procedural stand-in', reason: 'build failed' },
    ]);
  });

  it("a scratch voice in place of the one asked for, never the spec's own scratch voice", () => {
    const kokoro = twoShotSpec({}, { voice: { ...twoShotSpec().voice, provider: 'kokoro', voice: 'af_heart' } });
    const finalProviders = ['kokoro', 'file'];
    const scratch: RunOutcomes['narration'] = { provider: 'flite', override: true, tiers: ['scratch'], production: false };
    // --narration flite over a kokoro spec
    expect(downgradesOf(config({ quality: 'draft', narration: 'flite' }, kokoro), { narration: scratch, finalProviders }).filter((d) => d.kind === 'narration-scratch')).toEqual([
      { kind: 'narration-scratch', requested: 'kokoro', used: 'flite (scratch)', reason: 'narration provider overridden for this run (--narration)' },
    ]);
    // a production voice that fell back to a scratch one
    expect(downgradesOf(config({}, kokoro), { narration: { provider: 'kokoro', override: false, tiers: ['neural', 'scratch'], production: false }, finalProviders })).toEqual([
      { kind: 'narration-scratch', requested: 'kokoro', used: 'kokoro (neural+scratch)', reason: 'the narration fell back to a scratch voice' },
    ]);
    // the fixture's spec asks for flite: it gets what it asked for
    expect(downgradesOf(config({ quality: 'draft' }), { narration: { ...scratch, override: false }, finalProviders }).map((d) => d.kind)).toEqual(['quality-tier']);
    // production narration, and no narration at all (--audio none is its own downgrade), are none
    expect(downgradesOf(config({}, kokoro), { narration: { provider: 'kokoro', override: false, tiers: ['neural'], production: true }, finalProviders })).toEqual([]);
    expect(kinds(downgradesOf(config({ audio: 'none' }), { narration: { provider: 'none', override: false, tiers: [], production: false }, finalProviders }))).toEqual(['audio-none']);
  });

  // Regression (scenario H, 2026-12-21): a final run of a kokoro spec with no narration line reported the blocking
  // downgrade "narration-scratch: kokoro → kokoro (no voice) (the narration fell back to a scratch voice)", although no
  // voice was made at all. A film with no narration has no narration downgrade; QC's narration check reports it.
  it('a film with no narration line has no narration downgrade: it made no voice, scratch or other', () => {
    const kokoro = twoShotSpec({}, { voice: { ...twoShotSpec().voice, provider: 'kokoro', voice: 'af_heart' } });
    const finalProviders = ['kokoro', 'file'];
    const list = downgradesOf(config({}, kokoro), { narration: { provider: 'kokoro', override: false, tiers: [], production: false }, finalProviders });
    expect(list).toEqual([]);
    // so the downgrades check passes at final; the film stays blocked by the narration check alone ("film has no narration")
    const check = downgradesCheck('final', list);
    expect(check.status).toBe('pass');
    expect(check.blocksProduction).toBeFalsy();
    // nor with the provider overridden for the run: --narration flite over a spec with no line speaks nothing either
    const flite = { provider: 'flite', override: true, tiers: [], production: false };
    expect(kinds(downgradesOf(config({ quality: 'draft', narration: 'flite' }, kokoro), { narration: flite, finalProviders }))).toEqual(['quality-tier']);
  });

  it('a film without sound, with the reason given', () => {
    expect(downgradesOf(config({ audio: 'none' }), { audioReason: 'requested with --audio none' })).toEqual([
      { kind: 'audio-none', requested: 'mix', used: 'none', reason: 'requested with --audio none' },
    ]);
  });

  it('frames streamed only where the configuration keeps them', () => {
    const keeps = structuredClone(CFG);
    keeps.frames.persist.final = 'png';
    expect(downgradesOf(config({ frames: 'none' }, twoShotSpec(), keeps))).toEqual([
      { kind: 'frames-none', requested: 'png', used: 'none', reason: 'frames streamed into the encoder (--frames none): nothing to resume from' },
    ]);
    const streams = structuredClone(CFG);
    streams.frames.persist.final = 'none';
    expect(downgradesOf(config({ frames: 'none' }, twoShotSpec(), streams))).toEqual([]);
    expect(downgradesOf(config({ frames: 'png' }, twoShotSpec(), streams))).toEqual([]);
  });

  it('a master asked for and not made', () => {
    expect(downgradesOf(config(), { masterSkipped: 'the encode with the master failed: x' })).toEqual([
      { kind: 'master-skipped', subject: 'master-prores@1.0.0', requested: 'master-prores@1.0.0', used: 'none', reason: 'the encode with the master failed: x' },
    ]);
  });

  it('lists the kinds in a fixed order', () => {
    const spec = twoShotSpec(BIG);
    spec.shots[1].render = { backend: 'cycles' };
    const keeps = structuredClone(CFG);
    keeps.frames.persist.draft = 'png';
    const d = downgradesOf(config({ quality: 'draft', audio: 'none', frames: 'none' }, spec, keeps), {
      shots: { S01: { backend: 'threejs' }, S03: { backend: 'threejs', fallback: 'off' } },
      identitiesSkipped: { researcher: 'not built' },
      masterSkipped: 'failed',
    });
    expect(kinds(d)).toEqual(['quality-tier', 'backend-fallback', 'identity-model-skipped', 'audio-none', 'frames-none', 'master-skipped', 'upscale']);
  });
});

describe('upscale: a format larger than the final tier renders', () => {
  it('the validator warns without a quality and below final, and errors at final', () => {
    const spec = twoShotSpec(BIG);
    const message = /format 1116x1984 is larger than the final tier renders \(1080x1920\)/;
    expect(formatUpscaleIssues(spec)).toEqual([{ severity: 'warning', message: expect.stringMatching(message) }]);
    expect(formatUpscaleIssues(spec, 'draft')).toEqual([{ severity: 'warning', message: expect.stringMatching(message) }]);
    expect(formatUpscaleIssues(spec, 'final')).toEqual([{ severity: 'error', message: expect.stringMatching(/a final film is never upscaled/) }]);
    expect(formatUpscaleIssues(twoShotSpec({ width: 1080, height: 1920 }), 'final')).toEqual([]);
    expect(formatUpscaleIssues(twoShotSpec(), 'final')).toEqual([]);
    // as validateSpec reports it: the H.264 level rule holds for this format, so the upscale is its only format issue
    const at = (q?: 'final' | 'draft') => validateSpec(spec, q ? { quality: q } : {}).filter((i) => /format/.test(i.message));
    expect(at().map((i) => i.severity)).toEqual(['warning']);
    expect(at('draft').map((i) => i.severity)).toEqual(['warning']);
    expect(at('final').map((i) => i.severity)).toEqual(['error']);
  });

  it('a final run refuses it before any work; a draft run goes on', () => {
    // ARCHIVE 001 as a new, unprotected production: a spec that validates at final
    const asNew = (format?: Partial<ProductionSpec['format']>) => {
      const s = clone(loadArchive001());
      s.id = 'test-new-production';
      s.format = { ...s.format, ...format };
      return parseProductionSpec(s);
    };
    const spec = asNew(BIG);
    const log = new Logger('test', { quiet: true });
    expect(() => assertValidAtQuality({ spec, opts: { quality: 'final' }, log })).toThrow(PermanentError);
    expect(() => assertValidAtQuality({ spec, opts: { quality: 'final' }, log })).toThrow(/^1 story validation error\(s\) at final quality: format 1116x1984 is larger/);
    expect(() => assertValidAtQuality({ spec, opts: { quality: 'draft' }, log })).not.toThrow();
    expect(() => assertValidAtQuality({ spec: asNew(), opts: { quality: 'final' }, log })).not.toThrow();
  });

  it('is recorded for the shots Three.js draws (Cycles renders the format itself)', () => {
    const c = config({ quality: 'draft' }, twoShotSpec(BIG));
    expect(c.render.upscale.value).toBe(true);
    const up = (o: RunOutcomes) => downgradesOf(c, o).filter((d) => d.kind === 'upscale');
    const all = { kind: 'upscale', requested: '1116x1984', used: '360x640 upscaled', reason: 'the format is larger than the final tier renders (1080x1920)' };
    // before the render stage: the film as a whole
    expect(up({})).toEqual([all]);
    expect(up({ shots: { S01: { backend: 'threejs' }, S03: { backend: 'threejs' } } })).toEqual([all]);
    expect(up({ shots: { S01: { backend: 'cycles' }, S03: { backend: 'threejs' } } })).toEqual([{ ...all, subject: 'S03' }]);
    expect(up({ shots: { S01: { backend: 'cycles' }, S03: { backend: 'cycles' } } })).toEqual([]);
    expect(downgradesOf(config({}, twoShotSpec(BIG))).find((d) => d.kind === 'upscale')).toMatchObject({ used: '1080x1920 upscaled' });
  });
});

describe('the downgrades of a run, from its context', () => {
  const context = (o: { quality?: RunOptions['quality']; touched?: string[]; identities?: boolean; spec?: ProductionSpec } = {}) => {
    const spec = o.spec ?? twoShotSpec();
    const quality = o.quality ?? 'draft';
    const opts = { quality } as RunOptions;
    return {
      spec,
      opts,
      state: {
        project: spec.id,
        stages: {},
        shots: { [quality]: { S01: { backend: 'threejs', fallback: 'from an earlier run' }, S03: { backend: 'threejs' } } },
      } as unknown as RunContext['state'],
      entry: { runId: 'r', startedAt: '', status: 'running', quality, stages: {} } as HistoryEntry,
      renderStats: { rendered: o.touched ?? [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
      renderConfig: resolveRenderConfig(spec, opts, { render: CFG, env: o.identities ? { FAE_CINEMATIC_IDENTITIES: '1' } : {} }),
      masterSkipped: undefined,
    };
  };

  it('reads only the shots its render stage drew or reused: a state of an earlier run says nothing about this one', () => {
    const spec = twoShotSpec();
    spec.shots[0].render = { backend: 'cycles' };
    expect(runOutcomes(context({ spec })).shots).toBeUndefined();
    const ctx = context({ spec, touched: ['S01'] });
    expect(runOutcomes(ctx).shots).toEqual({ S01: { backend: 'threejs', fallback: 'from an earlier run' } });
    expect(noteDowngrades(ctx).map((d) => [d.kind, d.subject])).toEqual([
      ['quality-tier', undefined],
      ['backend-fallback', 'S01'],
    ]);
    expect(ctx.entry.downgrades).toHaveLength(2);
  });

  it('records the narration, the soundtrack and the master as the entry and context hold them', () => {
    const ctx = context();
    ctx.entry.audio = { present: false, reason: 'requested with --audio none' };
    ctx.entry.narration = { provider: 'flite', override: true, tiers: ['scratch'], production: false };
    (ctx as { masterSkipped?: string }).masterSkipped = 'failed';
    expect(runOutcomes(ctx)).toMatchObject({ audioReason: 'requested with --audio none', narration: ctx.entry.narration, finalProviders: ['kokoro', 'file'], masterSkipped: 'failed' });
  });

  it('identity models: skipped only when the run asked for them and the model is not built', () => {
    const spec = twoShotSpec();
    // S01 has the researcher, a cinematic identity; S03 has no one
    expect(identitiesSkipped(spec, ['S01', 'S03'], false)).toEqual({});
    expect(identitiesSkipped(spec, ['S03'], true)).toEqual({});
    expect(identitiesSkipped(spec, ['S01'], true)).toEqual({ researcher: expect.stringMatching(/^identity model not built/) });
    // once the model exists (FAE_OUTPUT_DIR/_assets/identities/<name>/), the cast member was drawn from it
    const a = identityAsset(castCharacter(spec, 'researcher')!);
    expect(a.dir.startsWith(tmp)).toBe(true);
    fs.mkdirSync(a.dir, { recursive: true });
    fs.writeFileSync(a.glb, 'glb');
    fs.writeFileSync(a.measurements, '{}');
    expect(identitiesSkipped(spec, ['S01'], true)).toEqual({});
    fs.rmSync(a.dir, { recursive: true });
    // as a run collects it: only with the flag on
    expect(runOutcomes(context({ touched: ['S01', 'S03'] })).identitiesSkipped).toEqual({});
    expect(runOutcomes(context({ touched: ['S01', 'S03'], identities: true })).identitiesSkipped).toEqual({ researcher: expect.any(String) });
  });

  it('records the reasons as a committed record may hold them: on one line, no local directory, bounded', () => {
    // Review fix: the reasons are tool text (the Blender paths a backend plan tried, an ffmpeg error naming the files it
    // wrote), and the run's history entry and the catalogue entry are committed files: they reached them verbatim
    const spec = twoShotSpec();
    spec.shots[0].render = { backend: 'cycles' };
    const ctx = context({ spec, touched: ['S01'] });
    const out = path.join(tmp, 'out');
    const home = os.homedir();
    const homeOk = path.isAbsolute(home) && path.parse(home).root !== home;
    const blender = homeOk ? path.join(home, 'tools', 'blender', 'blender') : '/opt/blender-x/blender';
    (ctx.state.shots.draft as Record<string, { backend: string; fallback?: string }>).S01.fallback = `no usable Blender ≥ 4.2.0 (tried: ${blender},\n  /opt/blender-5.0.1/blender; set FAE_BLENDER)`;
    (ctx as { masterSkipped?: string }).masterSkipped =
      `the encode with the master failed: ffmpeg exited 1\n${path.join(out, spec.id, 'final', 'film.master.mov.partial.mp4')}: Is a directory ${'x'.repeat(600)}`;
    const list = noteDowngrades(ctx);
    expect(ctx.entry.downgrades).toEqual(list);
    const fallback = list.find((d) => d.kind === 'backend-fallback')!;
    expect(fallback.reason).toBe(`no usable Blender ≥ 4.2.0 (tried: ${homeOk ? '~/tools/blender/blender' : blender}, /opt/blender-5.0.1/blender; set FAE_BLENDER)`);
    const master = list.find((d) => d.kind === 'master-skipped')!;
    expect(master.reason).toMatch(new RegExp(`^the encode with the master failed: ffmpeg exited 1 \\$FAE_OUTPUT_DIR/${spec.id}/final/film\\.master\\.mov\\.partial\\.mp4: Is a directory x+$`));
    expect(master.reason).toHaveLength(DOWNGRADE_REASON_MAX);
    for (const d of list) {
      expect(d.reason).not.toMatch(/[\r\n]/);
      expect(d.reason).not.toContain(out);
      if (homeOk) expect(d.reason).not.toContain(home);
    }
    // the pure list keeps the reasons as the outcomes gave them; only what is recorded is rewritten
    expect(recordedDowngrade({ kind: 'audio-none', requested: 'mix', used: 'none', reason: 'requested with --audio none' })).toEqual({
      kind: 'audio-none',
      requested: 'mix',
      used: 'none',
      reason: 'requested with --audio none',
    });
  });

  it('nothing without a resolved configuration (a run that failed before it started keeps what it had)', () => {
    const ctx = { ...context(), renderConfig: undefined };
    ctx.entry.downgrades = [];
    expect(noteDowngrades(ctx)).toEqual([]);
  });
});

describe('QC: the downgrades check', () => {
  const tier = { kind: 'quality-tier', requested: 'final', used: 'draft', reason: 'a draft run' };
  const fallback = { kind: 'backend-fallback', subject: 'S02', requested: 'cycles', used: 'threejs', reason: 'Cycles is off' };

  it('passes a film made as asked, and a draft whose only downgrade is its tier (its verdict does not change)', () => {
    expect(downgradesCheck('final', [])).toMatchObject({ id: 'downgrades', status: 'pass', detail: 'none: the film was made as asked' });
    const d = downgradesCheck('draft', [tier]);
    expect(d).toMatchObject({ status: 'pass', detail: 'draft tier only (a context blocker: not a delivery render)' });
    expect(d.data).toEqual({ quality: 'draft', downgrades: [tier] });
  });

  it('warns for every other downgrade, naming each, and blocks production at final for a fallback, a scratch voice or no sound', () => {
    const draft = downgradesCheck('draft', [tier, fallback]);
    expect(draft).toMatchObject({ status: 'warn', blocksProduction: false, detail: 'backend-fallback S02: cycles → threejs (Cycles is off); and the draft tier' });
    expect(DOWNGRADES_BLOCKING_AT_FINAL).toEqual(['backend-fallback', 'narration-scratch', 'audio-none']);
    for (const kind of DOWNGRADES_BLOCKING_AT_FINAL) expect(downgradesCheck('final', [{ ...fallback, kind }])).toMatchObject({ status: 'warn', blocksProduction: true });
    for (const kind of ['identity-model-skipped', 'frames-none', 'master-skipped', 'upscale'])
      expect(downgradesCheck('final', [{ ...fallback, kind }])).toMatchObject({ status: 'warn', blocksProduction: false });
  });
});
