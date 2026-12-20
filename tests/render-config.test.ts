/**
 * The run's render configuration (src/pipeline/render-config.ts, ADR-042): every setting resolved once with its source,
 * a hash of the values (not the sources, not the workers), the summary the catalogue keeps, the journal file, and the
 * film's `fae_*` tags. The settings brief §8.2 lists per production are partly per tier or profile: sampling, denoising
 * and motion blur are recorded, and no spec field changes them.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadRenderConfig, type RenderConfig } from '../src/core/config.js';
import { QUALITY, QUALITY_VERSIONS, profileHash } from '../src/engines/render/index.js';
import { openJournal } from '../src/pipeline/journal.js';
import {
  RENDER_CONFIG_SCHEMA,
  RENDER_CONFIG_VERSION,
  catalogueRenderConfig,
  formatDowngrades,
  metadataTags,
  renderConfigHash,
  renderConfigRef,
  resolveRenderConfig,
  writeRenderConfig,
  type ResolvedRenderConfig,
} from '../src/pipeline/render-config.js';
import { twoShotSpec } from './film-fixtures.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-render-config-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const CFG = loadRenderConfig();
const resolve = (o: Partial<Parameters<typeof resolveRenderConfig>[1]> = {}, env: NodeJS.ProcessEnv = {}, spec = twoShotSpec(), cfg: RenderConfig = CFG) =>
  resolveRenderConfig(spec, { quality: 'draft', ...o }, { render: cfg, env });

/** Every setting of a resolved configuration with its source, as `path: source`. */
function sources(c: ResolvedRenderConfig): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (x: unknown, at: string) => {
    if (x && typeof x === 'object' && !Array.isArray(x)) {
      const o = x as Record<string, unknown>;
      if (Object.keys(o).length === 2 && 'value' in o && 'source' in o) out[at] = String(o.source);
      else for (const [k, v] of Object.entries(o)) walk(v, at ? `${at}.${k}` : k);
    }
  };
  walk(c, '');
  return out;
}

describe('resolveRenderConfig', () => {
  it('resolves every setting of a draft run once, each with where its value came from', () => {
    const spec = twoShotSpec();
    const c = resolve({}, {}, spec);
    expect(c).toMatchObject({ schema: RENDER_CONFIG_SCHEMA, version: RENDER_CONFIG_VERSION, project: spec.id });
    expect(c.quality).toEqual({ value: 'draft', source: 'cli' });
    expect(c.profile).toEqual({ value: { version: QUALITY_VERSIONS.draft, hash: profileHash(QUALITY.draft) }, source: 'tier' });
    expect(c.format).toEqual({
      width: { value: 72, source: 'spec' },
      height: { value: 128, source: 'spec' },
      fps: { value: 30, source: 'spec' },
      aspect: { value: '9:16', source: 'fixed' },
    });
    expect(c.render).toEqual({ width: { value: 360, source: 'tier' }, height: { value: 640, source: 'tier' }, upscale: { value: false, source: 'spec' } });
    expect(c.encode).toEqual({ video: { value: 'review-h264@1.0.0', source: 'tier' }, audio: { value: 'audio-aac@1.0.0', source: 'fixed' } });
    expect(c.color).toEqual({ value: 'legacy', source: 'fixed' });
    expect(c.metadata).toEqual({ value: null, source: 'spec' });
    expect(c.outputs).toEqual({ value: [], source: 'spec' });
    expect(c.posterAt).toEqual({ value: null, source: 'spec' });
    expect(c.audio).toEqual({ value: 'mix', source: 'fixed' });
    expect(c.voice).toEqual({ value: spec.voice.provider, source: 'spec' });
    expect(c.narration).toEqual({ value: spec.voice.provider, source: 'spec' });
    expect(c.workers).toEqual({ value: 'auto', source: 'fixed' });
    expect(c.frames.persist).toEqual({ value: CFG.frames.persist.draft, source: 'config' });
    expect(c.backends.cyclesEnabled).toEqual({ value: CFG.backends.cycles.enabled, source: 'config' });
    expect(c.backends.cyclesProfile).toEqual({ value: CFG.cycles.qualityToProfile.draft, source: 'config' });
    expect(Object.keys(c.backends.shots)).toEqual(spec.shots.map((s) => s.id));
    // every leaf is a setting with one of the six sources
    expect(new Set(Object.values(sources(c)))).toEqual(new Set(['cli', 'tier', 'spec', 'fixed', 'config']));
    expect(c.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(renderConfigRef(c)).toEqual({ version: RENDER_CONFIG_VERSION, hash: c.hash });
  });

  it('takes the run options from the command line and the session flags from the environment', () => {
    const c = resolve({ quality: 'final', frames: 'png', audio: 'none', narration: 'flite', workers: 3 }, { FAE_CYCLES: '1', FAE_CYCLES_DEVICE: 'cpu', FAE_CINEMATIC_IDENTITIES: '1' });
    expect(c.quality).toEqual({ value: 'final', source: 'cli' });
    expect(c.render).toMatchObject({ width: { value: 1080 }, height: { value: 1920 } });
    expect(c.encode).toEqual({ video: { value: 'delivery-h264@1.0.0', source: 'tier' }, audio: { value: null, source: 'cli' } });
    expect(c.frames.persist).toEqual({ value: 'png', source: 'cli' });
    expect(c.frames.configured).toEqual({ value: CFG.frames.persist.final, source: 'config' });
    expect(c.audio).toEqual({ value: 'none', source: 'cli' });
    expect(c.narration).toEqual({ value: 'flite', source: 'cli' });
    expect(c.workers).toEqual({ value: 3, source: 'cli' });
    expect(c.backends.cyclesEnabled).toEqual({ value: true, source: 'env' });
    expect(c.backends.cyclesDevice).toEqual({ value: 'cpu', source: 'env' });
    expect(c.backends.cinematicIdentities).toEqual({ value: true, source: 'env' });
    // a flag set to anything but 1 is the configuration's value, as cyclesEnabled reads it
    expect(resolve({}, { FAE_CYCLES: '0' }).backends.cyclesEnabled).toEqual({ value: CFG.backends.cycles.enabled, source: 'config' });
  });

  it("records the spec's delivery options and a shot's own backend", () => {
    const spec = twoShotSpec({}, { delivery: { color: 'bt709@1.0.0', metadata: 'fae-tags@1.0.0', outputs: ['master-prores@1.0.0'], poster: { at: 0.5 } } });
    spec.shots[0].render = { backend: 'cycles' };
    delete spec.shots[1].render; // the fixture's shot names its backend; without one, backends.default decides
    const c = resolve({}, {}, spec);
    expect(c.color).toEqual({ value: 'bt709@1.0.0', source: 'spec' });
    expect(c.metadata).toEqual({ value: 'fae-tags@1.0.0', source: 'spec' });
    expect(c.outputs).toEqual({ value: ['master-prores@1.0.0'], source: 'spec' });
    expect(c.posterAt).toEqual({ value: 0.5, source: 'spec' });
    expect(c.backends.shots[spec.shots[0].id]).toEqual({ value: 'cycles', source: 'spec' });
    expect(c.backends.shots[spec.shots[1].id]).toEqual({ value: CFG.backends.default, source: 'config' });
  });

  it('records sampling, denoising and motion blur per tier and profile: no spec field changes them (brief §8.2, partly met)', () => {
    for (const q of ['draft', 'preview', 'high', 'final'] as const) {
      const c = resolve({ quality: q });
      const profile = CFG.cycles.profiles[CFG.cycles.qualityToProfile[q]!]!;
      expect(c.sampling).toEqual({ threejs: { value: QUALITY[q].samples, source: 'tier' }, cycles: { value: profile.samples, source: 'config' } });
      expect(c.denoise).toEqual({ threejs: { value: 'not-applicable', source: 'fixed' }, cycles: { value: profile.denoise, source: 'config' } });
      expect(c.motionBlur).toEqual({ threejs: { value: 'unsupported', source: 'fixed' }, cycles: { value: profile.motionBlur, source: 'config' } });
      expect(c.ambientOcclusion).toEqual({ value: QUALITY[q].ao, source: 'tier' });
      expect(c.depthOfField).toEqual({ value: QUALITY[q].dof, source: 'tier' });
    }
    // a tier without a Cycles profile (`high` is optional) records none
    const noHigh = structuredClone(CFG);
    delete noHigh.cycles.qualityToProfile.high;
    expect(resolve({ quality: 'high' }, {}, twoShotSpec(), noHigh)).toMatchObject({ sampling: { cycles: { value: null } }, backends: { cyclesProfile: { value: null } } });
    // the spec's settings that do change are other settings: the same tier samples the same with any spec
    const other = twoShotSpec({}, { delivery: { color: 'bt709@1.0.0' } });
    expect(resolve({ quality: 'final' }, {}, other).sampling).toEqual(resolve({ quality: 'final' }).sampling);
  });

  it("records the Cycles profile's content hash: every setting Blender gets from it, not only samples, denoising and motion blur", () => {
    // Review fix: a profile's resolution scale, bounces, adaptive threshold or volumetrics change what a Cycles shot
    // makes, and the configuration (and its hash) did not record them
    for (const q of ['draft', 'preview', 'high', 'final'] as const) {
      const name = CFG.cycles.qualityToProfile[q]!;
      expect(resolve({ quality: q }).backends.cyclesProfileHash).toEqual({ value: profileHash(CFG.cycles.profiles[name]!), source: 'config' });
    }
    const final = resolve({ quality: 'final' });
    for (const change of [{ maxBounces: 12 }, { resolutionScale: 0.9 }, { adaptiveThreshold: 0.01 }, { volumetrics: false }, { persistentData: false }]) {
      const cfg = structuredClone(CFG);
      const name = cfg.cycles.qualityToProfile.final;
      cfg.cycles.profiles[name] = { ...cfg.cycles.profiles[name]!, ...change };
      const c = resolve({ quality: 'final' }, {}, twoShotSpec(), cfg);
      expect(c.sampling, JSON.stringify(change)).toEqual(final.sampling);
      expect(c.hash, JSON.stringify(change)).not.toBe(final.hash);
    }
    const noHigh = structuredClone(CFG);
    delete noHigh.cycles.qualityToProfile.high;
    expect(resolve({ quality: 'high' }, {}, twoShotSpec(), noHigh).backends.cyclesProfileHash).toEqual({ value: null, source: 'config' });
  });
});

describe('the render configuration hash', () => {
  it('is the same for the same settings, whatever their sources or the number of workers', () => {
    const a = resolve();
    expect(resolve().hash).toBe(a.hash);
    expect(renderConfigHash(a)).toBe(a.hash);
    // the file written and read back hashes the same
    expect(renderConfigHash(JSON.parse(JSON.stringify(a)))).toBe(a.hash);
    expect(resolve({ workers: 7 }).hash).toBe(a.hash);
    // --narration naming the spec's own voice is a cli source for the same value
    const same = resolve({ narration: twoShotSpec().voice.provider });
    expect(same.narration.source).toBe('cli');
    expect(same.hash).toBe(a.hash);
  });

  it('changes with any value that changes what the run makes', () => {
    const a = resolve().hash;
    const changed = [
      resolve({ quality: 'preview' }),
      resolve({ audio: 'none' }),
      resolve({ narration: 'silent' }),
      resolve({ frames: CFG.frames.persist.draft === 'png' ? 'none' : 'png' }),
      // the session flags switch a feature on (config/render.json has both off)
      ...(CFG.backends.cycles.enabled ? [] : [resolve({}, { FAE_CYCLES: '1' })]),
      ...(CFG.threejs.cinematicIdentities ? [] : [resolve({}, { FAE_CINEMATIC_IDENTITIES: '1' })]),
      resolve({}, {}, twoShotSpec({}, { delivery: { color: 'bt709@1.0.0' } })),
      resolve({}, {}, twoShotSpec({}, { delivery: { metadata: 'fae-tags@1.0.0' } })),
      resolve({}, {}, twoShotSpec({ fps: 24 })),
    ].map((c) => c.hash);
    for (const h of changed) expect(h).not.toBe(a);
    expect(new Set(changed).size).toBe(changed.length);
  });
});

describe('what the run keeps of it', () => {
  it('the catalogue summary: reference, film format, shots per backend and the frame mode', () => {
    const c = resolve();
    const [s1, s2] = twoShotSpec().shots.map((s) => s.id);
    expect(catalogueRenderConfig(c, { [s1]: 'threejs', [s2]: 'cycles' })).toEqual({
      version: RENDER_CONFIG_VERSION,
      hash: c.hash,
      width: 72,
      height: 128,
      fps: 30,
      aspect: '9:16',
      backends: { threejs: 1, cycles: 1 },
      frames: CFG.frames.persist.draft,
    });
  });

  it('runs/<runId>/render-config.json: the whole configuration, its hash included', () => {
    const c = resolve();
    const journal = openJournal('testbed-temporal-reference', 'run-render-config');
    journal.dir = path.join(tmp, 'run');
    const file = writeRenderConfig({ projectId: 'testbed-temporal-reference', runId: 'run-render-config', journal }, c);
    expect(file).toBe(path.join(tmp, 'run', 'render-config.json'));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(c);
  });

  it("the film's fae_* tags: every key of fae-tags@1.0.0 but the catalogue version, which is not known before register", () => {
    const c = resolve();
    const tags = metadataTags({
      projectId: 'testbed-temporal-reference',
      runId: 'run-1',
      config: c,
      specHash: 'abc123',
      engine: { engine: '1.2.3', git: 'deadbeef', dirty: true, runtime: 'r', node: 'v22' },
      downgrades: [{ kind: 'quality-tier', requested: 'final', used: 'draft', reason: 'a draft run' }],
    });
    expect(Object.keys(tags).sort()).toEqual(['fae_audio', 'fae_color', 'fae_downgrades', 'fae_engine', 'fae_profile', 'fae_project', 'fae_quality', 'fae_render_config', 'fae_run', 'fae_spec']);
    expect(tags).toEqual({
      fae_project: 'testbed-temporal-reference',
      fae_run: 'run-1',
      fae_quality: 'draft',
      fae_profile: `draft@${QUALITY_VERSIONS.draft}#${profileHash(QUALITY.draft)}`,
      fae_spec: 'abc123',
      fae_engine: '1.2.3+deadbeef-dirty',
      fae_render_config: `${RENDER_CONFIG_VERSION}#${c.hash}`,
      fae_downgrades: 'quality-tier:final>draft',
      fae_audio: 'mix',
      fae_color: 'legacy',
    });
    expect(metadataTags({ projectId: 'p', runId: 'r', config: c, specHash: 's', downgrades: [] })).toMatchObject({ fae_engine: 'unknown', fae_downgrades: 'none' });
  });

  it('formats the downgrades on one line, `;` between them, never a separator or a line break inside one', () => {
    expect(formatDowngrades([])).toBe('none');
    expect(
      formatDowngrades([
        { kind: 'quality-tier', requested: 'final', used: 'draft', reason: 'x' },
        { kind: 'backend-fallback', subject: 'S02', requested: 'cycles', used: 'threejs', reason: 'off' },
        { kind: 'narration-scratch', requested: 'kokoro', used: 'flite (scratch;\nvoice)', reason: 'y' },
      ]),
    ).toBe('quality-tier:final>draft;backend-fallback:S02 cycles>threejs;narration-scratch:kokoro>flite (scratch, voice)');
  });
});
