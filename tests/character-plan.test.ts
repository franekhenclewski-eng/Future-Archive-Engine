/**
 * The character plan from production data (src/pipeline/character-plan.ts; docs/production/CHARACTER_PIPELINE.md,
 * "Visibility and level of detail"): the gate, the coverage each production renderer draws, the dependency plan
 * against what the renderers provide, the whole-shot plan of a real scene contract (testbed-hybrid-control S03,
 * tests/fixtures/character-plan) and its cross-check against the runtime's own framing samples (gate G-B3), and the
 * one-importer boundary, checked on the syntax tree of the sources.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { runModeActivation } from '../src/core/engine.js';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { characters, HEADGEAR, OUTFIT_BASES, type CharacterDef } from '../src/engines/character/index.js';
import * as detail from '../src/engines/character-detail/index.js';
import { manifest as detailManifest } from '../src/engines/character-detail/manifest.js';
import {
  CHARACTER_PLAN_SCHEMA,
  CHEST_HEIGHT_SHARE,
  CROSS_CHECK_RULE,
  REFERENCE_RIG,
  LIBRARY_HAIR_STYLE,
  OUTFIT_COVERAGE,
  RENDERER_PROVIDES,
  SEALED_SUIT_COVERAGE,
  characterPlanner,
  detailModeEnv,
  poseReferenceRig,
  toDetail,
  type CharacterPlanner,
  type ContractShot,
  type DetailImporter,
  type FramingSample,
  type ShotCharacterPlan,
} from '../src/pipeline/character-plan.js';
import { ENGINES } from '../src/pipeline/engines.js';

const here = path.dirname(new URL(import.meta.url).pathname);
const ENV = 'FAE_CHARACTER_DETAIL';
const TESTBED = 'testbed-hybrid-control';

interface Fixture extends Omit<ContractShot, 'shot' | 'project'> {
  schema: string;
  source: { project: string; shot: string; commit: string; contractVersion: string };
  framing: FramingSample[];
}
const FIXTURE = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/character-plan/hybrid-control-s03.json'), 'utf8')) as Fixture;
const S03: ContractShot = { ...FIXTURE, project: FIXTURE.source.project, shot: FIXTURE.source.shot };

async function validationPlanner(): Promise<CharacterPlanner> {
  const p = await characterPlanner({ projectId: TESTBED, env: { [ENV]: 'validation' } });
  if (p.mode === 'disabled') throw new Error('expected a planner');
  return p;
}

/** A static sealed-suit character at the origin facing +Z; the camera on its axis looking down −Z, from z0 to z1. */
function dolly(z0: number, z1: number, n = 60): ContractShot {
  return {
    shot: 'DOLLY',
    fps: 30,
    frames: n,
    width: 1080,
    height: 1920,
    samples: Array.from({ length: n }, (_, f) => ({ frame: f, camera: { position: [0, 1.0, z0 + (z1 - z0) * (f / (n - 1))], quaternion: [0, 0, 0, 1], fovDeg: 40 } })),
    characters: [{ cast: 'op', characterId: 'operator-ops11', height: 1.79, track: Array.from({ length: n }, (_, f) => ({ frame: f, position: [0, 0, 0], heading: 0 })) }],
  };
}

const runs = <T>(xs: readonly T[]): Array<{ value: T; start: number; length: number }> => {
  const out: Array<{ value: T; start: number; length: number }> = [];
  xs.forEach((x, i) => {
    const last = out[out.length - 1];
    if (last && last.value === x) last.length++;
    else out.push({ value: x, start: i, length: 1 });
  });
  return out;
};

// ---------------------------------------------------------------------------------------------------------------

describe('character plan: the gate', () => {
  it("reads the engine's run-mode variable from its manifest through the registry", () => {
    expect(detailModeEnv()).toBe(ENV);
    expect(detailModeEnv()).toBe(runModeActivation(ENGINES.find((e) => e.id === 'character-detail')!).env);
  });

  it('disabled mode never calls the injected importer', async () => {
    for (const env of [{}, { [ENV]: '' }, { [ENV]: '  ' }, { [ENV]: 'disabled' }, { [ENV]: ' disabled\n' }]) {
      for (const projectId of [TESTBED, ...PROTECTED_PRODUCTIONS]) {
        const importer = vi.fn<DetailImporter>(() => import('../src/engines/character-detail/index.js'));
        const p = await characterPlanner({ projectId, env, importer });
        expect(p.mode, JSON.stringify(env)).toBe('disabled');
        expect(importer).not.toHaveBeenCalled();
      }
    }
  });

  it('an ARCHIVE id with the variable set throws (every mode but disabled), and so do production-opt-in and an unknown mode', async () => {
    expect(PROTECTED_PRODUCTIONS.length).toBe(3);
    for (const projectId of PROTECTED_PRODUCTIONS)
      for (const mode of ['validation', 'preview', 'production-opt-in'])
        await expect(characterPlanner({ projectId, env: { [ENV]: mode } }), `${projectId} ${mode}`).rejects.toThrow(/is a protected production/);
    await expect(characterPlanner({ projectId: TESTBED, env: { [ENV]: 'production-opt-in' } })).rejects.toThrow(/cannot be switched on from the environment/);
    await expect(characterPlanner({ projectId: TESTBED, env: { [ENV]: 'turbo' } })).rejects.toThrow(/unknown mode "turbo"/);
  });

  it('validation mode loads the engine once and never feeds a renderer', async () => {
    const importer = vi.fn<DetailImporter>(() => import('../src/engines/character-detail/index.js'));
    const p = await characterPlanner({ projectId: TESTBED, env: { [ENV]: ' validation ' }, importer });
    expect(importer).toHaveBeenCalledTimes(1);
    expect(p.mode).toBe('validation');
    if (p.mode === 'disabled') return;
    expect(p.feedsRenderer).toBe(false);
    expect(p.engine).toBe(`character-detail@${detailManifest.version}`);
    expect(p.contract).toBe(detailManifest.contract);
    // a mode that would hand the plan to a renderer is refused by this module even if the engine's gate let it through
    const fake = vi.fn<DetailImporter>(
      async () => ({ ...detail, resolveDetailMode: () => ({ ...detail.resolveDetailMode({ projectId: TESTBED, env: { [ENV]: 'validation' } }), feedsRenderer: true }) }) as never,
    );
    await expect(characterPlanner({ projectId: TESTBED, env: { [ENV]: 'validation' }, importer: fake })).rejects.toThrow(/validation only/);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('character plan: coverage each renderer draws', () => {
  it("coverage reproduces the Three.js builder's coversHair/coversFace for every library character", async () => {
    const p = await validationPlanner();
    // the builder's own flags, read from its source (as tests/character-detail-visibility.test.ts does)
    const src = fs.readFileSync(path.join(here, '../src/engines/character/runtime/outfits.ts'), 'utf8');
    const start = src.indexOf('export function headgear(');
    expect(start).toBeGreaterThan(0);
    const fn = src.slice(start, src.indexOf('\n}\n', start));
    const cases = [...fn.matchAll(/case '([^']+)':[\s\S]*?return \{ coversHair: ([^,]+), coversFace: ([^}]+?) \};/g)].map((m) => ({ headgear: m[1], hair: m[2].trim(), face: m[3].trim() }));
    expect(/default:\s*return \{ coversHair: (\w+), coversFace: (\w+) \};/.exec(fn)?.slice(1)).toEqual(['false', 'false']);
    const evalFlag = (expr: string, visor: string | undefined): boolean => {
      if (expr === 'true' || expr === 'false') return expr === 'true';
      const m = /^o\.visor !== '([a-z]+)'$/.exec(expr);
      if (!m) throw new Error(`cannot evaluate "${expr}"`);
      return visor !== m[1];
    };
    const ids = Object.keys(characters);
    expect(ids.length).toBeGreaterThanOrEqual(10);
    const seen = new Set<string>();
    for (const id of ids) {
      const def = characters[id];
      const c = cases.find((x) => x.headgear === def.outfit.headgear) ?? { hair: 'false', face: 'false' };
      const cov = p.castCoverage(def, 'threejs');
      expect(cov.builder, id).toEqual({ coversHair: evalFlag(c.hair, def.outfit.visor), coversFace: evalFlag(c.face, def.outfit.visor) });
      expect(cov.source).toBe('library-outfit');
      expect(cov.items[0], id).toEqual({ id: `outfit:${def.outfit.base}`, kind: 'garment', covers: [...OUTFIT_COVERAGE[def.outfit.base]] });
      expect(
        cov.items.some((i) => i.kind === 'gloves'),
        id,
      ).toBe(!!def.outfit.gloves);
      expect(
        cov.items.some((i) => i.kind === 'glasses'),
        id,
      ).toBe(def.outfit.gear.includes('glasses'));
      seen.add(`${cov.builder!.coversHair}/${cov.builder!.coversFace}`);
    }
    // the library exercises every combination the builder has
    expect([...seen].sort()).toEqual(['false/false', 'true/false', 'true/true']);
    expect(Object.keys(OUTFIT_COVERAGE).sort()).toEqual(Object.keys(OUTFIT_BASES).sort());
    for (const h of Object.keys(HEADGEAR)) expect(() => detail.legacyHeadgearItems(h)).not.toThrow();
  });

  it('every library hair style maps to a hair style the engine knows; every region named is a canonical region', () => {
    for (const def of Object.values(characters)) expect(detail.HAIR_STYLES, def.id).toContain(LIBRARY_HAIR_STYLE[def.hair.style]);
    for (const covers of [...Object.values(OUTFIT_COVERAGE), ...SEALED_SUIT_COVERAGE.flatMap((i) => (i.kind === 'garment' && i.covers ? [i.covers] : []))])
      expect(() => detail.validateWornItem({ id: 'g', kind: 'garment', covers: [...covers] } as never)).not.toThrow();
    for (const it of SEALED_SUIT_COVERAGE) expect(() => detail.validateWornItem(it)).not.toThrow();
  });

  it('Cycles draws the sealed suit for every cinematic character and refuses a character it cannot draw', async () => {
    const p = await validationPlanner();
    const cinematic = Object.values(characters).filter((d) => d.cinematic);
    expect(cinematic.length).toBeGreaterThanOrEqual(3);
    for (const def of cinematic) {
      const cov = p.castCoverage(def, 'cycles');
      expect(cov.source).toBe('sealed-suit');
      expect(cov.items).toEqual(SEALED_SUIT_COVERAGE);
      expect(cov.items).not.toBe(SEALED_SUIT_COVERAGE);
      expect(cov.builder).toBeUndefined();
    }
    expect(() => p.castCoverage(characters['ana-petrov'], 'cycles')).toThrow(/no cinematic build/);
  });

  it("the plan's chest point is the runtime's: the pelvis, spine and chest shares of the builder's proportions", () => {
    const src = fs.readFileSync(path.join(here, '../src/engines/character/runtime/character.ts'), 'utf8');
    const block = /export const PROPORTIONS = \{([\s\S]*?)\n\};/.exec(src)?.[1] ?? '';
    const share = (k: string) => Number(new RegExp(`\\n\\s*${k}: ([0-9.]+),`).exec(block)?.[1]);
    expect(share('pelvis') + share('spine') + share('chest')).toBeCloseTo(CHEST_HEIGHT_SHARE, 12);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('character plan: the body on the contract', () => {
  it('runtime → engine is a rotation; at heading h the reference rig faces (sin h, 0, cos h), its left eye on its left', async () => {
    const p = await validationPlanner();
    const rig = p.referenceRig();
    expect(rig.stature).toBe(REFERENCE_RIG.stature);
    expect(Object.keys(rig.bones)).toHaveLength(163);
    // a proper rotation: the determinant of the mapping is +1
    const [ex, ey, ez] = [toDetail([1, 0, 0]), toDetail([0, 1, 0]), toDetail([0, 0, 1])];
    const det = ex[0] * (ey[1] * ez[2] - ey[2] * ez[1]) - ex[1] * (ey[0] * ez[2] - ey[2] * ez[0]) + ex[2] * (ey[0] * ez[1] - ey[1] * ez[0]);
    expect(det).toBe(1);
    expect(ey.map((x) => x + 0)).toEqual([0, 0, 1]); // runtime up is the engine's up (+ 0 turns −0 into 0)
    for (const h of [0, Math.PI / 2, Math.PI, -2.75, 1]) {
      const ground = toDetail([1.75, 0, -4.2]);
      const b = poseReferenceRig(rig, ['head', 'eye.L', 'eye.R'], ground, h, 1.84);
      const eyes = [0, 1, 2].map((i) => (b['eye.L'].origin[i] + b['eye.R'].origin[i]) / 2);
      const fwd = toDetail([Math.sin(h), 0, Math.cos(h)]);
      const left = toDetail([Math.cos(h), 0, -Math.sin(h)]); // the runtime turns +X (left at heading 0) by h about Y
      const d = [eyes[0] - b.head.origin[0], eyes[1] - b.head.origin[1]];
      const l = Math.hypot(d[0], d[1]);
      expect((d[0] * fwd[0] + d[1] * fwd[1]) / l, `heading ${h}`).toBeGreaterThan(0.99);
      const lr = [0, 1].map((i) => b['eye.L'].origin[i] - b['eye.R'].origin[i]);
      expect(lr[0] * left[0] + lr[1] * left[1], `heading ${h}`).toBeGreaterThan(0.05);
      expect(b.head.origin[2]).toBeCloseTo(ground[2] + rig.bones.head.origin[2] * (1.84 / REFERENCE_RIG.stature), 9);
    }
  });
});

describe('character plan: dependencies against what the renderers provide', () => {
  it('sealed suit: face, eyes, teeth and hair are enclosed on every frame, and no hidden component needs a simulation', async () => {
    const p = await validationPlanner();
    for (const cast of ['operator', 'security']) {
      const r = p.shotPlanFromContract(S03, cast);
      expect(r.record.frames.count).toBe(90);
      const by = (c: string) => r.record.components.find((x) => x.component === c)!;
      for (const c of ['face-skin', 'eyes', 'teeth', 'hair']) {
        expect(by(c).states, `${cast} ${c}`).toEqual({ contained: 90 });
        expect(by(c).enclosedFrames, `${cast} ${c}`).toBe(90);
        expect(by(c).levels, `${cast} ${c}`).toEqual({ off: 90 });
        expect(by(c).simulatedFrames, `${cast} ${c}`).toBe(0);
      }
      for (const c of r.record.components) expect(c.classes['hidden-simulation-relevant'] ?? 0, `${cast} ${c.component}`).toBe(0);
      // the visible suit is the one thing the engine's graph would simulate; Cycles draws it skinned, not simulated
      expect(r.record.unmet.map((u) => u.component)).toEqual(['clothing']);
      expect(r.record.unmet[0].drawnInstead).toBe(RENDERER_PROVIDES.cycles.clothing);
    }
    for (const def of Object.values(characters).filter((d) => d.cinematic)) {
      const s = p.staticDependencyPlan(def, 'cycles');
      expect(s.simulation.hidden, def.id).toEqual([]);
      expect(s.simulation.needed, def.id).toEqual(['clothing']);
      expect(
        s.components.filter((c) => ['face-skin', 'eyes', 'teeth', 'hair'].includes(c.component)).every((c) => c.enclosed && !c.simulate),
        def.id,
      ).toBe(true);
      expect(
        s.unmet.map((u) => u.component),
        def.id,
      ).toEqual(['clothing']);
    }
  });

  it('a visible long-hair character: unmet names the hair simulation and what is drawn instead', async () => {
    const p = await validationPlanner();
    const ana = characters['ana-petrov'];
    expect([ana.hair.style, ana.outfit.headgear]).toEqual(['ponytail', 'none']);
    const s = p.staticDependencyPlan(ana, 'threejs');
    expect(s.components.find((c) => c.component === 'hair')).toMatchObject({ state: 'visible', simulate: true, enclosed: false });
    expect(s.simulation.needed).toContain('hair');
    const hair = s.unmet.find((u) => u.component === 'hair')!;
    expect(hair).toMatchObject({ need: 'simulation', drawnInstead: RENDERER_PROVIDES.threejs.hair });
    expect(hair.text).toMatch(/hair simulation; threejs draws a static procedural hair mesh .*no simulation/);
    // hair under a covering helmet: the builder builds none, and the plan says so (a ponytail would still show)
    const mira = p.staticDependencyPlan(characters['mira-solberg'], 'threejs');
    expect(mira.coverage.builder).toEqual({ coversHair: true, coversFace: true });
    expect(mira.unmet.find((u) => u.component === 'hair')?.drawnInstead).toBe(RENDERER_PROVIDES.threejs.hairCovered);
    // nothing is simulated by either production renderer
    expect(RENDERER_PROVIDES.threejs.simulates).toEqual([]);
    expect(RENDERER_PROVIDES.cycles.simulates).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('character plan: the whole-shot schedule', () => {
  /** The LOD inputs of a component as the engine built them, from the plan's own visibility. */
  const lodInputs = (r: ShotCharacterPlan, c: (typeof detail.DETAIL_COMPONENTS)[number]) =>
    r.plan!.visibility.map((fr, f) => {
      const v = fr.find((x) => x.component === c)!;
      const p = r.plan!.plans[f].find((x) => x.component === c)!;
      return { screenPx: v.screenPx, state: v.state, relevance: v.relevance, proxy: p.class === 'low-detail-proxy' && p.render !== 'off', ...(v.enclosed ? { sealed: true } : {}) };
    });

  it('reading the schedule frame by frame, in any order, equals the whole-shot schedule', async () => {
    const p = await validationPlanner();
    for (const r of [p.shotPlanFromContract(S03, 'operator'), p.shotPlanFromContract(S03, 'security'), p.shotPlanFromContract(dolly(10, 4.5), 'op')]) {
      const n = r.plan!.frames;
      // a fixed permutation of the frames (random access)
      const order = Array.from({ length: n }, (_, i) => (i * 37 + 11) % n);
      expect(new Set(order).size).toBe(n);
      for (const c of r.plan!.components) {
        const inputs = lodInputs(r, c);
        expect(detail.lodSchedule(c, inputs), `${r.record.shot}/${r.record.cast} ${c}`).toEqual(r.plan!.lod[c]);
        for (const f of order) expect(detail.lodAt(c, inputs, f), `${c} frame ${f}`).toEqual(r.plan!.lod[c]![f]);
      }
    }
  });

  it('no level run is shorter than the hold', async () => {
    const p = await validationPlanner();
    let checked = 0;
    for (const r of [p.shotPlanFromContract(S03, 'operator'), p.shotPlanFromContract(S03, 'security'), p.shotPlanFromContract(dolly(10, 4.5), 'op'), p.shotPlanFromContract(dolly(4.5, 10), 'op')])
      for (const c of r.plan!.components)
        for (const run of runs(r.plan!.lod[c]!.map((l) => l.level))) {
          expect(run.length, `${r.record.shot}/${r.record.cast} ${c} ${run.value} at ${run.start}`).toBeGreaterThanOrEqual(detail.LOD_DEFAULTS.holdFrames);
          checked++;
        }
    expect(checked).toBeGreaterThan(60);
  });

  it('a synthetic dolly through one threshold gives exactly one transition, prewarmed, with hysteresis', async () => {
    const p = await validationPlanner();
    const inward = p.shotPlanFromContract(dolly(10, 4.5), 'op');
    expect(inward.record.lod).toEqual({ transitions: 1, maxStep: 1, prewarmFrames: detail.LOD_DEFAULTS.prewarmFrames });
    expect(inward.record.components.filter((c) => c.transitions).map((c) => [c.component, c.transitions])).toEqual([['equipment', 1]]);
    const eq = inward.plan!.lod.equipment!.map((l) => l.level);
    const switchAt = eq.indexOf('L1');
    expect(runs(eq).map((r) => r.value)).toEqual(['L2', 'L1']);
    // the helmet enters L1 only above the threshold plus the band, and a dolly out leaves it only below minus the band
    const px = (r: ShotCharacterPlan, f: number) => r.plan!.visibility[f].find((v) => v.component === 'equipment')!.screenPx;
    const outward = p.shotPlanFromContract(dolly(4.5, 10), 'op');
    const leaveAt = outward.plan!.lod.equipment!.findIndex((l) => l.level === 'L2');
    expect(outward.record.lod?.transitions).toBe(1);
    expect(px(inward, switchAt)).toBeGreaterThan(px(outward, leaveAt));
    // a dolly that crosses no threshold changes nothing
    expect(p.shotPlanFromContract(dolly(10, 9), 'op').record.lod).toEqual({ transitions: 0, maxStep: 0, prewarmFrames: 0 });
  });

  it('two casts planned on one cache, in either order, give the digests of fresh caches', async () => {
    const p = await validationPlanner();
    const fresh = Object.fromEntries(['operator', 'security'].map((c) => [c, p.shotPlanFromContract(S03, c).record.digest]));
    expect(fresh.operator).not.toBe(fresh.security);
    for (const order of [
      ['operator', 'security'],
      ['security', 'operator'],
    ]) {
      const cache = p.newCache();
      for (const c of order) expect(p.shotPlanFromContract(S03, c, { cache }).record.digest, order.join('>')).toBe(fresh[c]);
      for (const c of order) expect(p.shotPlanFromContract(S03, c, { cache }).record.digest, `${order.join('>')} again`).toBe(fresh[c]);
      expect(cache.stats().hits).toBeGreaterThan(0);
    }
  });

  it('the plan JSON is identical over two runs (two planners, fresh and shared caches)', async () => {
    const a = await validationPlanner();
    const b = await validationPlanner();
    const cache = b.newCache();
    b.shotPlanFromContract(dolly(10, 4.5), 'op', { cache });
    for (const cast of ['operator', 'security']) {
      const ra = a.shotPlanFromContract(S03, cast).record;
      const rb = b.shotPlanFromContract(S03, cast, { cache }).record;
      expect(JSON.stringify(rb)).toBe(JSON.stringify(ra));
      expect(ra.schema).toBe(CHARACTER_PLAN_SCHEMA);
      expect(ra).toMatchObject({ basis: 'scene-contract', pose: 'standing-proxy', renderer: 'cycles', mode: 'validation', feedsRenderer: false, project: TESTBED, shot: 'S03' });
      expect(ra.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(ra.inputKey).toMatch(/^[0-9a-f]{64}$/);
    }
    const sa = a.shotPlanFromSamples(FIXTURE.framing, 'operator', FIXTURE, { def: characters['operator-ops11'], shot: 'S03', fovYDeg: 65.47 }).record;
    const sb = b.shotPlanFromSamples(FIXTURE.framing, 'operator', FIXTURE, { def: characters['operator-ops11'], shot: 'S03', fovYDeg: 65.47 }).record;
    expect(JSON.stringify(sb)).toBe(JSON.stringify(sa));
  });

  it('refuses inputs it cannot plan', async () => {
    const p = await validationPlanner();
    expect(() => p.shotPlanFromContract(S03, 'nobody')).toThrow(/no cast member "nobody"/);
    expect(() => p.shotPlanFromContract({ ...S03, samples: S03.samples.slice(1) }, 'operator')).toThrow(/89 camera samples/);
    expect(() => p.shotPlanFromContract({ ...S03, characters: [{ ...S03.characters[0], characterId: 'nobody' }] }, 'operator')).toThrow(/unknown library character/);
    expect(() => p.shotPlanFromSamples(FIXTURE.framing, 'operator', FIXTURE, { def: characters['operator-ops11'], shot: 'S03', fovYDeg: 0 })).toThrow(/field of view/);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('character plan: cross-check against the runtime (gate G-B3)', () => {
  it('the rule is the pre-registered one', () => {
    expect(CROSS_CHECK_RULE).toEqual({ inside: 0.9, outside: 1.1, heightTolerance: 0.1, nearDepth: 0.05 });
    expect(Object.isFrozen(CROSS_CHECK_RULE)).toBe(true);
  });

  it('S03: the Cycles plan (standing proxy on the contract) and the Three.js plan (sampled runtime) agree with FAE.inspect', async () => {
    const p = await validationPlanner();
    expect(FIXTURE.framing.map((s) => s.frame)).toEqual([23, 45, 68]);
    const fov = 2 * Math.atan(18 / 28) * (180 / Math.PI); // lensToFov(28), the shot's lens
    expect(FIXTURE.samples[0].camera.fovDeg).toBeCloseTo(fov, 4);
    for (const cast of ['operator', 'security']) {
      const ch = S03.characters.find((c) => c.cast === cast)!;
      for (const r of [
        p.shotPlanFromContract(S03, cast),
        p.shotPlanFromSamples(FIXTURE.framing, cast, FIXTURE, { def: characters[ch.characterId] as CharacterDef, shot: 'S03', project: TESTBED, fovYDeg: fov }),
      ]) {
        const x = p.crossCheck(r, FIXTURE.framing);
        expect(x.inFrame, `${cast} ${r.record.basis}`).toEqual({ compared: 9, agreed: 9, ambiguous: 0 });
        expect(x.height.compared).toBe(3);
        expect(x.height.within).toBe(3);
        expect(Math.abs(x.height.worstRatio! - 1)).toBeLessThanOrEqual(CROSS_CHECK_RULE.heightTolerance);
        expect(x.agrees).toBe(true);
        // reported, not gated: the plan's head lands where the runtime drew it (a mirrored or turned body would not);
        // the sampled basis fits its camera to the runtime's head and height, so there both hold by construction
        expect(x.headOffset, `${cast} ${r.record.basis}`).toBeLessThan(r.record.basis === 'sampled-runtime' ? 1e-5 : 0.1);
        if (r.record.basis === 'sampled-runtime') expect(Math.abs(x.height.worstRatio! - 1)).toBeLessThan(1e-4);
      }
    }
  });

  it('negative controls: a flag that differs, a height off by 20 %, a point in the edge band, a character out of frame', async () => {
    const p = await validationPlanner();
    const r = p.shotPlanFromContract(S03, 'operator');
    const edit = (fn: (v: FramingSample['views'][number]) => void): FramingSample[] =>
      FIXTURE.framing.map((s) => ({ ...s, views: s.views.map((v) => (v.cast === 'operator' ? (fn((v = { ...v })), v) : v)) }));
    const flipped = p.crossCheck(
      r,
      edit((v) => (v.feet = false)),
    );
    expect(flipped.inFrame).toEqual({ compared: 9, agreed: 6, ambiguous: 0 });
    expect(flipped.agrees).toBe(false);
    const taller = p.crossCheck(
      r,
      edit((v) => (v.height *= 1.2)),
    );
    expect(taller.height.within).toBe(0);
    expect(taller.agrees).toBe(false);
    // a plan point at x = 0.95 lies in the band: not compared, whatever the runtime says
    const banded: ShotCharacterPlan = { ...r, points: r.points.map((q) => ({ ...q, feet: { ...q.feet, x: 0.95 } })) };
    const band = p.crossCheck(
      banded,
      edit((v) => (v.feet = false)),
    );
    expect(band.inFrame).toEqual({ compared: 6, agreed: 6, ambiguous: 3 });
    expect(band.agrees).toBe(true);
    // the runtime sees nothing of the character: the sampled-runtime plan looks away and agrees
    const away = edit((v) => Object.assign(v, { head: false, chest: false, feet: false, height: 0 }));
    const s = p.shotPlanFromSamples(away, 'operator', FIXTURE, { def: characters['operator-ops11'], shot: 'S03', fovYDeg: 65.47 });
    expect(s.record.components.every((c) => (c.levels.off ?? 0) === 3)).toBe(true);
    expect(p.crossCheck(s, away).inFrame).toMatchObject({ compared: 9, agreed: 9 });
  });

  it('a sample the runtime saw the character in but that cannot be fitted is listed as unfitted, never planned as out of frame', async () => {
    const p = await validationPlanner();
    const def = characters['operator-ops11'];
    const plan = (framing: FramingSample[]) => p.shotPlanFromSamples(framing, 'operator', FIXTURE, { def, shot: 'S03', fovYDeg: 65.47 });
    const edit = (frames: number[], fn: (v: FramingSample['views'][number]) => void): FramingSample[] =>
      FIXTURE.framing.map((s) => ({ ...s, views: s.views.map((v) => (v.cast === 'operator' && frames.includes(s.frame) ? (fn((v = { ...v })), v) : v)) }));
    // no head position (the shape QC reads has it optional): the camera cannot be fitted
    const noHead = edit([23, 45, 68], (v) => delete (v as { headNdc?: unknown }).headNdc);
    const a = plan(noHead);
    expect(a.record.frames).toEqual({ count: 0, sampled: [], unfitted: [23, 45, 68] });
    expect(a.points).toEqual([]);
    const xa = p.crossCheck(a, noHead);
    expect(xa.inFrame).toEqual({ compared: 0, agreed: 0, ambiguous: 0 });
    expect(xa.unplanned).toEqual([23, 45, 68]);
    expect(xa.agrees).toBeNull();
    // a projected height of 0 while in frame (a camera straight above) and a height no level camera can give
    for (const height of [0, Number.NaN, 1000]) {
      const one = edit([45], (v) => (v.height = height));
      const b = plan(one);
      expect(b.record.frames, `height ${height}`).toEqual({ count: 2, sampled: [23, 68], unfitted: [45] });
      const xb = p.crossCheck(b, one);
      expect(xb.inFrame, `height ${height}`).toEqual({ compared: 6, agreed: 6, ambiguous: 0 });
      expect(xb.unplanned).toEqual([45]);
      expect(xb.agrees).toBe(true);
    }
    // out of frame is still planned (looking away), not unfitted
    const away = edit([23], (v) => Object.assign(v, { head: false, chest: false, feet: false, height: 0 }));
    expect(plan(away).record.frames).toEqual({ count: 3, sampled: [23, 45, 68], unfitted: [] });
    expect(p.crossCheck(plan(away), away).unplanned).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------

/**
 * The string literals of a TypeScript source that name the engine's folder, each with where it stands: a static import
 * or export, a dynamic `import(...)` call, an `import(...)` type, or anything else. A literal names the folder when its
 * text contains the folder path, or when, read as a specifier relative to `file` (a repository-relative path with `/`),
 * it resolves into the folder: inside src/engines a sibling engine is reached by `../character-detail/…`, which does
 * not contain the path as text. Comments are not code and are not collected.
 */
type Use = 'static' | 'dynamic-import' | 'import-type' | 'other';
const ENGINE_DIR = 'src/engines/character-detail';
function engineUses(file: string, text: string, needle = 'engines/character-detail/'): Array<{ use: Use; spec: string; resolved: string }> {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: Array<{ use: Use; spec: string; resolved: string }> = [];
  const resolve = (spec: string) => (spec.startsWith('./') || spec.startsWith('../') ? path.posix.join(path.posix.dirname(file), spec) : spec);
  const names = (spec: string) => {
    const r = resolve(spec);
    return spec.includes(needle) || r === ENGINE_DIR || r.startsWith(`${ENGINE_DIR}/`);
  };
  const visit = (n: ts.Node) => {
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && names(n.text)) {
      const p = n.parent;
      const use: Use =
        (ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) && p.moduleSpecifier === n
          ? 'static'
          : ts.isCallExpression(p) && p.expression.kind === ts.SyntaxKind.ImportKeyword
            ? 'dynamic-import'
            : ts.isLiteralTypeNode(p) && ts.isImportTypeNode(p.parent)
              ? 'import-type'
              : 'other';
      out.push({ use, spec: n.text, resolved: resolve(n.text) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe('character plan: the one production importer of the engine', () => {
  const ROOTS = ['src/pipeline', 'src/core', 'src/lib', 'src/engines/render', 'src/engines/cycles'];
  const files = (dir: string): string[] =>
    fs.existsSync(dir)
      ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|mts|tsx|js|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : []))
      : [];

  it('the syntax scan tells code from comments (negative controls)', () => {
    const t = (src: string) => engineUses('x.ts', src).map((u) => u.use);
    expect(t(`import { a } from '../engines/character-detail/index.js';`)).toEqual(['static']);
    expect(t(`import type { a } from '../engines/character-detail/shot.js';`)).toEqual(['static']);
    expect(t(`export * from '../engines/character-detail/index.js';`)).toEqual(['static']);
    expect(t(`const m = await import('../engines/character-detail/index.js');`)).toEqual(['dynamic-import']);
    expect(t(`type E = typeof import('../engines/character-detail/index.js');`)).toEqual(['import-type']);
    expect(t('const p = `../engines/character-detail/${x}`;')).toEqual(['other']);
    expect(t(`const p = '../engines/character-detail/index.js'; await import(p);`)).toEqual(['other']);
    expect(t(`// see src/engines/character-detail/timeline.ts\n/* engines/character-detail/ */ const a = 1;`)).toEqual([]);
    // a relative specifier is resolved from the file that holds it: inside src/engines a sibling engine is reached by
    // '../character-detail/…', which does not contain the folder path as text
    const at = (file: string, src: string) => engineUses(file, src).map((u) => [u.use, u.resolved]);
    expect(at('src/engines/cycles/x.ts', `import { a } from '../character-detail/index.js';`)).toEqual([['static', 'src/engines/character-detail/index.js']]);
    expect(at('src/engines/render/runtime/x.ts', `const m = await import('../../character-detail/shot.js');`)).toEqual([['dynamic-import', 'src/engines/character-detail/shot.js']]);
    expect(at('src/engines/render/x.ts', `export * from '../character-detail';`)).toEqual([['static', 'src/engines/character-detail']]);
    expect(at('src/pipeline/stages/x.ts', `import '../../engines/character-detail/index.js';`)).toEqual([['static', 'src/engines/character-detail/index.js']]);
    // no false positive: another engine, a folder whose name only starts the same, a bare package name
    expect(at('src/engines/cycles/x.ts', `import { a } from '../character/index.js'; import b from '../character-detail-extra/x.js'; import c from 'character-detail';`)).toEqual([]);
  });

  it('under src/pipeline, src/core, src/lib and the renderer engines the engine folder appears only in engines.ts and inside import( in this module', () => {
    const all = ROOTS.flatMap(files);
    expect(all).toContain(path.join('src', 'pipeline', 'character-plan.ts'));
    const found = all.flatMap((f) => engineUses(f.split(path.sep).join('/'), fs.readFileSync(f, 'utf8')).map((u) => ({ file: f.split(path.sep).join('/'), ...u })));
    const allowed = (u: (typeof found)[number]) =>
      (u.file === 'src/pipeline/engines.ts' && u.use === 'static' && u.spec === '../engines/character-detail/manifest.js') ||
      (u.file === 'src/pipeline/character-plan.ts' && (u.use === 'dynamic-import' || u.use === 'import-type') && u.spec === '../engines/character-detail/index.js');
    expect(found.filter((u) => !allowed(u))).toEqual([]);
    // the module loads the engine through exactly one dynamic import; every other mention is erased type syntax
    const own = found.filter((u) => u.file === 'src/pipeline/character-plan.ts');
    expect(own.filter((u) => u.use === 'dynamic-import')).toHaveLength(1);
    expect(own.filter((u) => u.use === 'static')).toEqual([]);
    expect(found.filter((u) => u.file === 'src/pipeline/engines.ts')).toEqual([
      { file: 'src/pipeline/engines.ts', use: 'static', spec: '../engines/character-detail/manifest.js', resolved: 'src/engines/character-detail/manifest.js' },
    ]);
  });
});
