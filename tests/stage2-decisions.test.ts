/**
 * Internal Stage 1 (global stages 1 and 2) decisions implemented in internal Stage 2 Part II
 * (global stage 3): D1 (new-production defaults), D4 (per-shot in-scattering), D5 (Blender environment).
 */
import { describe, expect, it } from 'vitest';
import { applyProductionDefaults, closedInteriors, DEFAULT_OPTION_IDS, DEFAULT_OPTIONS, DEFAULTS_PROFILE, defaultsIssues, parseDefaultsSelection } from '../src/core/production-defaults.js';
import { lookIssues, resolveLook } from '../src/core/look/index.js';
import { inscatterOptions } from '../src/engines/render/runtime/inscatter.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { BlenderEnvConfig, blenderForRole, loadBlenderEnv } from '../src/engines/cycles/blender-env.js';
import { validateSpec } from '../src/engines/story/index.js';
import { clone, loadArchive001 } from './helpers.js';

/** ARCHIVE 001 as a new, unprotected production (the defaults never touch the real one). */
const fresh = (mut?: (s: ProductionSpec) => void): ProductionSpec => {
  const s = clone(loadArchive001());
  s.id = 'test-new-production';
  mut?.(s);
  return parseProductionSpec(s);
};

describe('D1: new-production defaults', () => {
  it('every option of the profile has a version, an effect and a source', () => {
    expect(DEFAULTS_PROFILE).toBe('new-production@1.2.0');
    for (const id of DEFAULT_OPTION_IDS) {
      expect(DEFAULT_OPTIONS[id].version).toMatch(/^\d+\.\d+\.\d+$/);
      // A–F: the Part 4 recommendations; G: internal Stage 1 decision D3; H: the embedded film metadata (ADR-042)
      expect(DEFAULT_OPTIONS[id].source).toMatch(id === 'G' ? /STAGE1_DECISIONS/ : id === 'H' ? /ADR-042/ : /PART4_DECISIONS/);
    }
  });

  it('never applies to a protected production', () => {
    expect(() => applyProductionDefaults(clone(loadArchive001()))).toThrow(/protected/);
    const a = clone(loadArchive001());
    a.defaults = { profile: DEFAULTS_PROFILE, options: { A: '1.0.0' } };
    expect(defaultsIssues(a).errors.join()).toMatch(/protected production/);
  });

  it('writes each selected option into the spec and records it; the result validates', () => {
    const s = fresh((x) => {
      x.look = { lighting: 'laboratory@1.0.0' };
    });
    const r = applyProductionDefaults(s);
    expect(s.delivery?.color).toBe('bt709@1.0.0');
    // B: nothing is written, the locomotion plan holds the feet of every production
    expect(s.animation).toBeUndefined();
    expect(r.applied.find((a) => a.option === 'B')).toMatchObject({ version: '2.0.0', changes: [] });
    // D: the lab interiors get the measured table, the exterior shot does not
    const interior = s.shots.filter((x) => closedInteriors().includes(x.environment.template));
    expect(interior.length).toBeGreaterThan(0);
    for (const x of s.shots) expect(x.look?.ambientOcclusion).toBe(closedInteriors().includes(x.environment.template) ? 'set@1.0.0' : undefined);
    // F: Three.js-only production keeps the authored falloff
    expect(s.look?.falloff).toBeUndefined();
    expect(r.applied.find((a) => a.option === 'F')?.skipped).toMatch(/Three\.js only/);
    // G: the bloom input clamp
    expect(s.look?.bloomClamp).toBe('glint-clamp@1.0.0');
    // H: the film's fae_* tags
    expect(s.delivery?.metadata).toBe('fae-tags@1.0.0');
    expect(s.defaults).toEqual({ profile: DEFAULTS_PROFILE, options: { A: '1.0.0', B: '2.0.0', C: '1.0.0', D: '1.0.0', E: '1.0.0', F: '1.0.0', G: '1.0.0', H: '1.0.0' } });
    const parsed = parseProductionSpec(JSON.parse(JSON.stringify(s)));
    expect(validateSpec(parsed).filter((i) => i.severity === 'error' && /defaults|look|delivery/.test(i.message))).toEqual([]);
  });

  it('options are independent: a selection applies only those, and explicit spec values win', () => {
    const s = fresh();
    const r = applyProductionDefaults(s, parseDefaultsSelection('a,b'));
    expect(s.delivery?.color).toBe('bt709@1.0.0');
    expect(r.applied.find((a) => a.option === 'B')?.skipped).toMatch(/rule only/);
    expect(Object.keys(s.defaults!.options)).toEqual(['A', 'B']);
    const own = fresh((x) => (x.delivery = { color: 'legacy' }));
    expect(applyProductionDefaults(own, parseDefaultsSelection('a')).applied.find((a) => a.option === 'A')?.skipped).toMatch(/already sets/);
    expect(own.delivery?.color).toBe('legacy');
    const none = fresh();
    applyProductionDefaults(none, parseDefaultsSelection('none'));
    expect(none.defaults).toBeUndefined();
    expect(none.delivery).toBeUndefined();
    expect(() => parseDefaultsSelection('A,Z')).toThrow(/unknown option/);
  });

  it('F applies to dual-backend productions; D is skipped without a lighting rig', () => {
    const s = fresh((x) => {
      x.shots[0].render = { backend: 'cycles' };
    });
    const r = applyProductionDefaults(s, ['D', 'F']);
    expect(s.look?.falloff).toBe('physical@1.0.0');
    expect(s.look?.probeCap).toBeUndefined(); // no rig: the probe cap needs one
    expect(r.applied.find((a) => a.option === 'D')?.skipped).toMatch(/no lighting rig/);
  });

  it('option C warns on a held tablet without a grip; unknown option versions are errors', () => {
    const s = fresh();
    const shot = s.shots.find((x) => x.characters.length)!;
    shot.characters[0].holding = 'tablet';
    delete shot.characters[0].grip;
    s.defaults = { profile: DEFAULTS_PROFILE, options: { C: '1.0.0', A: '9.9.9' } };
    const i = defaultsIssues(s);
    expect(i.warnings.join()).toMatch(/without a grip/);
    expect(i.errors.join()).toMatch(/A: version 9\.9\.9/);
  });

  it('a spec that recorded option B 1.0.0 (a foot contact model) stays valid; an unknown version of B does not', () => {
    const s = fresh((x) => {
      x.defaults = { profile: DEFAULTS_PROFILE, options: { B: '1.0.0' } };
    });
    expect(defaultsIssues(s).errors).toEqual([]);
    expect(validateSpec(s).filter((i) => i.severity === 'error' && /defaults/.test(i.message))).toEqual([]);
    s.defaults = { profile: DEFAULTS_PROFILE, options: { B: '3.0.0' } };
    expect(defaultsIssues(s).errors.join()).toMatch(/B: version 3\.0\.0 is unknown \(known: 1\.0\.0, 2\.0\.0\)/);
  });

  it('a spec written under profile 1.0.0 stays valid; G is not part of 1.0.0; explicit bloomClamp wins', () => {
    const old = fresh();
    old.defaults = { profile: 'new-production@1.0.0', options: { A: '1.0.0', F: '1.0.0' } };
    expect(defaultsIssues(old).errors).toEqual([]);
    old.defaults = { profile: 'new-production@1.0.0', options: { G: '1.0.0' } };
    expect(defaultsIssues(old).errors.join()).toMatch(/not part of profile new-production@1\.0\.0/);
    const s = fresh((x) => {
      x.look = { bloomClamp: 'glint-clamp@1.0.0' };
    });
    const r = applyProductionDefaults(s, ['G']);
    expect(r.applied[0]!.skipped).toMatch(/already sets look\.bloomClamp/);
  });
});

describe('D4: per-shot in-scattering strength', () => {
  const steam = { preset: 'rim-silhouette@1.0.0' };

  it('the shot strength replaces the profile strength; the lookref experiment wins over both', () => {
    expect(inscatterOptions(resolveLook(steam))).toEqual({});
    const r = resolveLook(steam, { inscatter: 0.46 });
    expect(r?.inscatter).toBe(0.46);
    expect(inscatterOptions(r).inscatter?.strength).toBe(0.46);
    expect(inscatterOptions(r, 0.7).inscatter?.strength).toBe(0.7);
    expect(inscatterOptions(resolveLook(steam, { inscatter: 0 }))).toEqual({});
  });

  it('needs an atmosphere, is per shot, experimental, and refused in ARCHIVE productions', () => {
    expect(() => resolveLook({ lighting: 'laboratory@1.0.0' }, { inscatter: 0.5 })).toThrow(/atmosphere/);
    const shots = [{ id: 'S08', look: { inscatter: 0.46 } }];
    expect(lookIssues('test-x', steam, shots).warnings.join()).toMatch(/S08: look\.inscatter 0\.46 is experimental.*lookref --inscatter=0\.46/);
    expect(lookIssues('archive-009-x', steam, shots).errors.join()).toMatch(/not allowed in ARCHIVE/);
    expect(lookIssues('test-x', { ...steam, inscatter: 0.5 }, []).errors.join()).toMatch(/per-shot choice/);
  });
});

describe('D5: Blender environment', () => {
  it('the committed configuration pins both roles to 5.0.1 (production re-baselined 2026-12-06) and keeps 4.5.17 installed, all from download.blender.org', () => {
    const env = loadBlenderEnv();
    expect(blenderForRole('production', env).version).toBe('5.0.1');
    expect(env.installs['4.5.17']).toBeDefined();
    expect(blenderForRole('generation', env).version).toBe('5.0.1');
    for (const i of Object.values(env.installs)) {
      expect(i.url.startsWith('https://download.blender.org/release/')).toBe(true);
      expect(i.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('refuses a role pinned to a version without an install record, and other hosts', () => {
    const env = loadBlenderEnv();
    expect(() => BlenderEnvConfig.parse({ ...env, roles: { ...env.roles, generation: '5.1.0' } })).toThrow(/no install record/);
    const bad = clone(env);
    bad.installs['5.0.1']!.url = 'https://example.com/blender.tar.xz';
    expect(() => BlenderEnvConfig.parse(bad)).toThrow();
  });
});
