import { describe, expect, it } from 'vitest';
import { loadRenderConfig, RenderConfig } from '../src/core/config.js';
import { profileFor, cyclesLadderIssues } from '../src/engines/cycles/index.js';
import { QUALITY, QUALITY_ORDER, QUALITY_VERSIONS, assertDeliveryProfile, isQualityName, profileHash, qualityLadderIssues } from '../src/engines/render/index.js';
import { nextSnapshots, readSnapshots } from '../src/engines/render/quality-snapshot.js';
import { decideRun } from '../src/pipeline/policy.js';

const semver = (v: string) => v.split('.').map(Number);
const newer = (a: string, b: string) => {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

describe('quality profiles: versioned and frozen', () => {
  it('the snapshot records every current profile; a changed profile needs a new version and snapshot', () => {
    const snap = readSnapshots();
    // regenerating from the current code and config must change nothing
    expect(nextSnapshots(snap)).toEqual(snap);
    for (const q of QUALITY_ORDER) {
      const last = snap.threejs[q]?.at(-1);
      expect(last, `three.js ${q}`).toEqual({ version: QUALITY_VERSIONS[q], hash: profileHash(QUALITY[q]) });
    }
    for (const [name, hist] of Object.entries({ ...snap.threejs, ...Object.fromEntries(Object.entries(snap.cycles).map(([k, v]) => [`cycles:${k}`, v])) })) {
      for (let i = 1; i < hist.length; i++) {
        expect(newer(hist[i].version, hist[i - 1].version), `${name}: versions must increase`).toBe(true);
        expect(hist[i].hash, `${name}: a new version must change the settings`).not.toBe(hist[i - 1].hash);
      }
    }
  });

  it('the published tiers are unchanged by Part 4 (existing films keep their pixels and cache keys)', () => {
    expect(QUALITY.final).toEqual({ width: 1080, height: 1920, samples: 4, shadowMapSize: 2048, textureSize: 1024, particles: 1, ao: true, dof: true, envMap: true });
    expect(QUALITY.preview).toEqual({ width: 540, height: 960, samples: 2, shadowMapSize: 1024, textureSize: 512, particles: 0.7, ao: false, dof: true, envMap: true });
    expect(QUALITY.draft).toEqual({ width: 360, height: 640, samples: 0, shadowMapSize: 512, textureSize: 256, particles: 0.5, ao: false, dof: false, envMap: true });
    for (const q of ['draft', 'preview', 'final'] as const) expect(QUALITY_VERSIONS[q]).toBe('1.0.0');
  });

  it('profiles cannot be changed at run time', () => {
    expect(Object.isFrozen(QUALITY)).toBe(true);
    for (const q of QUALITY_ORDER) expect(Object.isFrozen(QUALITY[q])).toBe(true);
    expect(() => {
      (QUALITY.final as { samples: number }).samples = 0;
    }).toThrow();
  });

  it('each tier is at least as good as the one below it, in both renderers', () => {
    expect(qualityLadderIssues()).toEqual([]);
    expect(cyclesLadderIssues(loadRenderConfig())).toEqual([]);
    const bad = { ...QUALITY, final: { ...QUALITY.final, ao: false, shadowMapSize: 1024 } };
    expect(qualityLadderIssues(bad)).toEqual(['final.shadowMapSize = 1024 is worse than high.shadowMapSize = 2048', 'final.ao is off but high.ao is on']);
  });

  it('high is a review tier: final effects below delivery resolution', () => {
    expect(isQualityName('high')).toBe(true);
    expect(QUALITY.high.width).toBeLessThan(QUALITY.final.width);
    const { width, height, ...effects } = QUALITY.high;
    const { width: fw, height: fh, ...finalEffects } = QUALITY.final;
    expect(effects).toEqual(finalEffects);
    expect(width / height).toBeCloseTo(fw / fh, 6);
  });
});

describe('quality profiles: final never inherits a lower tier', () => {
  it('a final run refuses any profile other than the published final one', () => {
    expect(() => assertDeliveryProfile('final', QUALITY.final)).not.toThrow();
    expect(() => assertDeliveryProfile('final', QUALITY.high)).toThrow(/width \(810 ≠ 1080\)/);
    expect(() => assertDeliveryProfile('final', { ...QUALITY.final, ao: false })).toThrow(/ao/);
    expect(() => assertDeliveryProfile('preview', QUALITY.draft)).not.toThrow();
  });

  it('Cycles: a configuration that maps final to a lower profile is refused', () => {
    const cfg = loadRenderConfig();
    expect(profileFor(cfg, 'final').name).toBe('production');
    expect(profileFor(cfg, 'high').name).toBe('high');
    const leak = RenderConfig.parse({ ...cfg, cycles: { ...cfg.cycles, qualityToProfile: { ...cfg.cycles.qualityToProfile, final: 'review' } } });
    expect(() => profileFor(leak, 'final')).toThrow(/top of the quality ladder/);
    const noHigh = RenderConfig.parse({ ...cfg, cycles: { ...cfg.cycles, qualityToProfile: { draft: 'draft', preview: 'review', final: 'production' } } });
    expect(() => profileFor(noHigh, 'high')).toThrow(/no profile for quality high/);
    expect(profileFor(noHigh, 'final').name).toBe('production');
  });

  it('high needs no script approval but is never a delivery', () => {
    const narration = { draftProviders: ['flite'], finalProviders: ['kokoro'] } as never;
    const high = decideRun({ quality: 'high', scriptApproved: false, specProvider: 'flite', narration });
    expect(high.allowed).toBe(true);
    expect(high.warnings.join(' ')).toMatch(/UNAPPROVED/);
    expect(decideRun({ quality: 'final', scriptApproved: false, specProvider: 'kokoro', narration }).allowed).toBe(false);
  });
});

describe('quality profiles: cache keys', () => {
  it('a tier at 1.0.0 leaves shot keys as they were; a new tier version changes them', async () => {
    const { vi } = await import('vitest');
    const fs = await import('node:fs');
    const { parseProductionSpec } = await import('../src/core/schema.js');
    const spec = parseProductionSpec(JSON.parse(fs.readFileSync('projects/archive-001-the-last-signal/project.json', 'utf8')));
    const { visualShotKey } = await import('../src/pipeline/cache.js');
    const { hashJson } = await import('../src/pipeline/production.js');
    const before = visualShotKey(spec, 'S03', 'rt', 'final');
    // the key as it was computed before tier versions existed (Part 3): no profile field; since locomotion 2.0.0 (design
    // D10) with the plans that the runtime draws, for ARCHIVE 001 too, and since a scene has one seed (core/scenes.ts) with
    // the shot that gives it, for a shot that is not the first of its scene
    const { buildTimeline } = await import('../src/core/timeline.js');
    const { firstOfScene } = await import('../src/core/scenes.js');
    const idx = spec.shots.findIndex((s) => s.id === 'S03');
    const visual: Record<string, unknown> = { ...spec.shots[idx] };
    for (const k of ['beat', 'description', 'narration', 'audio', 'overlays', 'story', 'transitionOut']) delete visual[k];
    const { characters, planShot } = await import('../src/engines/character/index.js');
    const plan = planShot(spec, idx);
    const cast = spec.shots[idx].characters.map((c) => characters[spec.cast.find((m) => m.id === c.cast)?.character ?? ''] ?? c.cast);
    const legacy = hashJson({
      v: 2,
      visual,
      renderFrames: buildTimeline(spec).shots[idx].renderFrames,
      cast,
      runtimeHash: 'rt',
      quality: 'final',
      fps: spec.format.fps,
      seed: spec.seed,
      idx,
      loco: { v: '2.0.0', plans: hashJson(plan.plans) },
      setOf: firstOfScene(spec, idx),
    });
    expect(firstOfScene(spec, idx)).toBeLessThan(idx);
    expect(before).toBe(legacy);
    vi.resetModules();
    vi.doMock('../src/engines/render/index.js', async (orig) => ({ ...(await orig<object>()), QUALITY_VERSIONS: { ...QUALITY_VERSIONS, final: '1.1.0' } }));
    const bumped = (await import('../src/pipeline/cache.js')).visualShotKey(spec, 'S03', 'rt', 'final');
    vi.doUnmock('../src/engines/render/index.js');
    expect(bumped).not.toBe(before);
  });
});
