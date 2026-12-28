// Character detail engine (Stage III Part V, §3; global stage 4): canonical regions, coverage by worn items,
// per-component visibility and its validation against the Blender ray-cast ground truth of the head exports (fixtures
// in tests/fixtures/character-detail, see README-visibility.md). The rig is the CC0 MakeHuman fixture of
// tests/fixtures/motion in its rest pose; the head exports are the real e2e characters (output/_detail/head) reduced to
// fixtures, so nothing here reads output/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fixtureSkeleton } from './motion-fixture.js';
import { restPose, worldTransforms } from '../src/engines/motion/skeleton.js';
import { HEADGEAR } from '../src/engines/character/characters.js';
import {
  DETAIL_COMPONENTS,
  DETAIL_REGIONS,
  type ComponentVisibility,
  type DetailCamera,
  type RegionCoverage,
  type DetailComponent,
  type RigidFrame,
  type V3,
  type WornItem,
} from '../src/engines/character-detail/contracts.js';
import {
  COMPONENT_REGIONS,
  componentsOnRegion,
  FACE_COVER_REGIONS,
  REGION_TABLES,
  REGION_VOCABULARIES,
  requireDetailRegions,
  toDetailRegions,
  toDetailRegionSet,
  vocabularyTerms,
} from '../src/engines/character-detail/regions.js';
import {
  combineCoverage,
  combineRegion,
  COVERAGE_DEFAULTS,
  coverageFromAppearance,
  coverageOf,
  EXPOSED,
  hairContainment,
  HAIR_EXTENT,
  hairStyleOfItem,
  legacyFlags,
  legacyHeadgearItems,
  LEGACY_HEADGEAR,
  validateWornItem,
  visorPresetTransmission,
} from '../src/engines/character-detail/coverage.js';
import {
  AGREEMENT_RULE,
  BODY_PROXIES,
  compareGroundTruth,
  componentVisibility,
  itemProxies,
  mouthOpening,
  DEFAULT_PROXIES,
  framesFromWorld,
  frameFromMatrix,
  GT_COMPONENTS,
  HEAD_PROXIES,
  headScaleFromBones,
  measuredClass,
  occluderPass,
  occlusionSamples,
  predictedClass,
  projectSphere,
  proxyContainment,
  scaleHeadProxies,
  segmentHitsSphere,
  STATE_PRECEDENCE,
  toWorld,
  VISIBILITY_DEFAULTS,
  type GroundTruthFixture,
  type ProxyFixture,
} from '../src/engines/character-detail/visibility.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(here, 'fixtures/character-detail', name), 'utf8')) as T;

// ---------------------------------------------------------------------------------------------------------------
// The rig in its rest pose and cameras around its head

const { skel } = fixtureSkeleton();
const BONES: Record<string, RigidFrame> = framesFromWorld(skel.bones, worldTransforms(skel, restPose(skel)));
const HEAD = BONES.head.origin;
const at = (o: readonly number[]): V3 => [HEAD[0] + o[0], HEAD[1] + o[1], HEAD[2] + o[2]];
/** camera at an offset from the head joint (world; the character faces −Y), looking at a point near the eyes */
const cam = (offset: readonly number[], target: readonly number[] = [0, 0, 0.04], fovYDeg = 40): DetailCamera => ({ position: at(offset), target: at(target), fovYDeg, width: 1080, height: 1920 });
const FRONT = cam([0, -0.7, 0.04]);
const BACK = cam([0, 0.7, 0.04]);
const byComponent = (vs: readonly ComponentVisibility[]) => Object.fromEntries(vs.map((v) => [v.component, v])) as Record<DetailComponent, ComponentVisibility>;
const see = (extra: Partial<Parameters<typeof componentVisibility>[0]> = {}) => byComponent(componentVisibility({ camera: FRONT, bones: BONES, hair: { style: 'short' }, ...extra }));

// ---------------------------------------------------------------------------------------------------------------

describe('regions: every vocabulary maps onto the canonical regions', () => {
  it('every term of every vocabulary maps to at least one canonical region', () => {
    for (const v of REGION_VOCABULARIES) {
      const terms = vocabularyTerms(v);
      expect(terms.length, v).toBeGreaterThan(0);
      for (const t of terms) {
        const rs = toDetailRegions(v, t);
        expect(rs.length, `${v}:${t}`).toBeGreaterThan(0);
        for (const r of rs) expect(DETAIL_REGIONS, `${v}:${t} → ${r}`).toContain(r);
      }
    }
  });

  it('the tables have no row for a term their vocabulary does not define', () => {
    for (const v of REGION_VOCABULARIES) expect(Object.keys(REGION_TABLES[v]).sort(), v).toEqual([...vocabularyTerms(v)].sort());
  });

  it('every canonical region is reached from some vocabulary', () => {
    const reached = new Set(REGION_VOCABULARIES.flatMap((v) => vocabularyTerms(v).flatMap((t) => toDetailRegions(v, t))));
    expect(DETAIL_REGIONS.filter((r) => !reached.has(r))).toEqual([]);
  });

  it('an unknown term throws a clear message naming the vocabulary and the known terms', () => {
    expect(() => toDetailRegions('catalog-covers', 'elbow-pads')).toThrow(/unknown term "elbow-pads" in vocabulary "catalog-covers" \(known: torso, arms/);
    expect(() => toDetailRegions('mask-classes', 'toString')).toThrow(/unknown term "toString"/);
    expect(() => toDetailRegions('nope' as never, 'head')).toThrow(/unknown vocabulary "nope"/);
    expect(() => requireDetailRegions(['scalp', 'chest'], 'garment g')).toThrow(/garment g: not canonical region\(s\): chest/);
  });

  it('the same word means what its vocabulary means (head: a hat crown vs everything above the shoulders)', () => {
    expect(toDetailRegions('catalog-covers', 'head')).toEqual(['scalp', 'hairline']);
    expect(toDetailRegions('deformation-parts', 'head')).toContain('neck');
    expect(toDetailRegions('deformation-parts', 'head')).toContain('mouth-interior');
    expect(toDetailRegionSet('catalog-covers', ['legs', 'torso'])).toEqual(['shoulders', 'torso', 'pelvis', 'thighs', 'shins']);
  });

  it('components live on regions; the mouth interior holds teeth, tongue and the oral cavity', () => {
    expect(componentsOnRegion('mouth-interior')).toEqual(['teeth', 'tongue', 'oral-cavity']);
    for (const c of DETAIL_COMPONENTS) for (const r of COMPONENT_REGIONS[c]) expect(DETAIL_REGIONS).toContain(r);
    expect(COMPONENT_REGIONS.equipment).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('coverage: what each worn item covers', () => {
  it('helmet without a visor (open-face shell): scalp, ears and hairline enclosed, forehead partly, face exposed', () => {
    const c = coverageOf({ id: 'h', kind: 'helmet', visor: 'none' });
    expect(c.scalp).toEqual({ state: 'covered-opaque', fraction: 1, transmission: 0, contains: true });
    expect(c.ears?.contains).toBe(true);
    expect(c.hairline?.state).toBe('covered-opaque');
    expect(c.forehead).toEqual({ state: 'partial', fraction: 0.35, transmission: 1, contains: false });
    expect(c['eye.L']).toBeUndefined();
    expect(coverageOf({ id: 'h', kind: 'helmet' })).toEqual(c); // visor defaults to none
  });

  it('helmet with an opaque, a clear and an open visor', () => {
    const op = coverageOf({ id: 'h', kind: 'helmet', visor: 'opaque' });
    for (const r of FACE_COVER_REGIONS) expect(op[r], r).toEqual({ state: 'covered-opaque', fraction: 1, transmission: 0, contains: true });
    const cl = coverageOf({ id: 'h', kind: 'helmet', visor: 'clear' });
    for (const r of ['hairline', ...FACE_COVER_REGIONS] as const)
      expect(cl[r], r).toEqual({ state: 'covered-transparent', fraction: 1, transmission: COVERAGE_DEFAULTS.clearVisorTransmission, contains: true });
    expect(coverageOf({ id: 'h', kind: 'helmet', visor: 'clear', transmission: 0.25 })['eye.R']?.transmission).toBe(0.25);
    const open = coverageOf({ id: 'h', kind: 'helmet', visor: 'open' });
    expect(open.forehead?.fraction).toBe(0.5);
    expect(open.lips).toBeUndefined();
  });

  it('hood up and down', () => {
    const up = coverageOf({ id: 'hd', kind: 'hood', up: true });
    expect(up.scalp?.contains).toBe(true);
    expect(up.ears?.state).toBe('covered-opaque');
    expect(up.forehead?.state).toBe('partial');
    expect(up.neck?.fraction).toBe(0.5);
    expect(coverageOf({ id: 'hd', kind: 'hood' })).toEqual(up); // up by default
    const down = coverageOf({ id: 'hd', kind: 'hood', up: false });
    expect(Object.keys(down)).toEqual(['shoulders']);
    expect(down.shoulders?.state).toBe('partial');
  });

  it('gloves, boots, garment, mask, glasses and hat', () => {
    expect(coverageOf({ id: 'g', kind: 'gloves' }).hands?.state).toBe('covered-opaque');
    expect(coverageOf({ id: 'g', kind: 'gloves' }).forearms?.state).toBe('partial');
    expect(coverageOf({ id: 'b', kind: 'boots' }).feet?.state).toBe('covered-opaque');
    expect(coverageOf({ id: 'b', kind: 'boots' }).shins?.fraction).toBe(0.4);
    const suit = coverageOf({ id: 's', kind: 'garment', covers: ['torso', 'upper-arms'] });
    expect(Object.keys(suit).sort()).toEqual(['torso', 'upper-arms']);
    expect(suit.torso?.contains).toBe(false);
    const mask = coverageOf({ id: 'm', kind: 'mask' });
    expect([mask.lips?.state, mask['mouth-interior']?.state, mask.nose?.state]).toEqual(['covered-opaque', 'covered-opaque', 'covered-opaque']);
    expect(mask.cheeks?.state).toBe('partial');
    const gl = coverageOf({ id: 'gl', kind: 'glasses' });
    expect(gl['eye.L']).toEqual({ state: 'covered-transparent', fraction: 1, transmission: COVERAGE_DEFAULTS.glassesTransmission, contains: false });
    const hat = coverageOf({ id: 'f', kind: 'hat' });
    expect(hat.scalp?.contains).toBe(true);
    expect(hat.hairline?.state).toBe('partial');
  });

  it('refuses fields that do not apply to the item, and garments without canonical covers', () => {
    expect(() => validateWornItem({ id: 'x', kind: 'hood', visor: 'clear' })).toThrow(/visor \(helmet only\)/);
    expect(() => validateWornItem({ id: 'x', kind: 'helmet', visor: 'opaque', transmission: 0.5 })).toThrow(/transmission/);
    expect(() => validateWornItem({ id: 'x', kind: 'gloves', rimDrop: 0.1 })).toThrow(/rimDrop/);
    expect(() => validateWornItem({ id: 'x', kind: 'hat', covers: ['scalp'] })).toThrow(/covers \(garment only\)/);
    expect(() => validateWornItem({ id: 'x', kind: 'garment' })).toThrow(/needs covers/);
    expect(() => validateWornItem({ id: 'x', kind: 'garment', covers: ['chest'] })).toThrow(/not canonical/);
    expect(() => validateWornItem({ id: 'x', kind: 'helmet', extra: 1 } as unknown as WornItem)).toThrow();
  });

  it('combination: opaque > transparent > partial; transmissions multiply; partial covers are independent; contains if any', () => {
    const helmetClear: WornItem = { id: 'h', kind: 'helmet', visor: 'clear' };
    const c = combineCoverage([helmetClear, { id: 'm', kind: 'mask' }, { id: 'gl', kind: 'glasses' }]);
    expect(c.lips.state).toBe('covered-opaque');
    expect(c.lips.contains).toBe(true); // the helmet encloses the face even where the mask is the opaque cover
    expect(c['eye.L'].state).toBe('covered-transparent');
    expect(c['eye.L'].transmission).toBeCloseTo(0.9 * 0.92, 10);
    const p = combineCoverage([
      { id: 'hd', kind: 'hood' },
      { id: 'h', kind: 'helmet' },
    ]);
    expect(p.forehead.state).toBe('partial');
    expect(p.forehead.fraction).toBeCloseTo(1 - 0.75 * 0.65, 10);
    const balaclavaAndHat = combineCoverage([
      { id: 'b', kind: 'garment', covers: ['scalp'] },
      { id: 'f', kind: 'hat' },
    ]);
    expect(balaclavaAndHat.scalp).toEqual({ state: 'covered-opaque', fraction: 1, transmission: 0, contains: true });
    expect(combineCoverage([]).torso).toEqual(EXPOSED);
    const one = combineRegion([{ state: 'partial', fraction: 0.2, transmission: 1, contains: true }]);
    expect(one).toMatchObject({ state: 'partial', transmission: 1, contains: true });
    expect(one.fraction).toBeCloseTo(0.2, 12);
  });

  it('long hair emerges below a helmet or hood rim, short hair stays inside', () => {
    const helmet: WornItem = { id: 'h', kind: 'helmet', visor: 'clear' };
    const short = hairContainment([helmet], 'short');
    expect(short).toMatchObject({ contained: true, emergentFraction: 0, rimDrop: COVERAGE_DEFAULTS.rimDrop.helmet });
    expect(short.coverage).toEqual({ state: 'covered-opaque', fraction: 1, transmission: 0, contains: true });
    const pony = hairContainment([helmet], 'ponytail');
    const ext = HAIR_EXTENT.ponytail;
    expect(pony.emergentFraction).toBeCloseTo((ext.drop - 0.035) / (ext.drop + ext.crown), 10);
    expect(pony.coverage.state).toBe('partial');
    expect(pony.coverage.fraction).toBeCloseTo(1 - pony.emergentFraction, 10);
    expect(hairContainment([{ id: 'hd', kind: 'hood' }], 'long').emergentFraction).toBeGreaterThan(0);
    expect(hairContainment([{ id: 'hd', kind: 'hood' }], 'short').emergentFraction).toBe(0);
    // a rim that reaches below the ponytail keeps it inside; the rim decides
    expect(hairContainment([{ ...helmet, rimDrop: 0.25 }], 'ponytail').emergentFraction).toBe(0);
    // a lowered hood or gloves enclose nothing
    expect(
      hairContainment(
        [
          { id: 'hd', kind: 'hood', up: false },
          { id: 'g', kind: 'gloves' },
        ],
        'long',
      ),
    ).toMatchObject({ contained: false, rimDrop: null });
    expect(() => hairContainment([], 'mohawk' as never)).toThrow(/unknown hair style/);
  });

  it('coverage from a character appearance (catalog items, a helmet with the default visor preset)', () => {
    const a = coverageFromAppearance({
      items: ['male_worksuit01', 'shoes01', 'fedora01', 'ponytail01'],
      equipment: [
        { id: 'helmet', shape: 'helmet' },
        { id: 'radio', shape: 'radio' },
      ],
    });
    expect(a.items.map((i) => `${i.id}:${i.kind}`)).toEqual(['male_worksuit01:garment', 'shoes01:boots', 'fedora01:hat', 'helmet:helmet']);
    expect(a.items[0].covers).toEqual(['shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins']);
    // glass-visor@1.0.0 declares transmission 0.25, but 65 % metallic and a dark amber base let ~5e-6 through both
    // surfaces of the shell (optics.ts): opaque, as the e2e-01-helmet renders show (no face behind the visor)
    expect(a.items[3]).toEqual({ id: 'helmet', kind: 'helmet', visor: 'opaque' });
    expect(visorPresetTransmission('glass-visor@1.0.0')).toBeLessThan(1e-4);
    // a clear-glass visor is see-through: both surfaces of the shell, 0.96² (Fresnel at n = 1.5)
    const clear = coverageFromAppearance({ equipment: [{ id: 'helmet', shape: 'helmet', visorPreset: 'glass-clear@1.0.0' }] });
    expect(clear.items[0]).toEqual({ id: 'helmet', kind: 'helmet', visor: 'clear', transmission: 0.9216 });
    // the thin-sheet visor as well; a helmet that names no visor keeps the dark one of 1.0.0
    const sheet = coverageFromAppearance({ equipment: [{ id: 'helmet', shape: 'helmet', visorPreset: 'glass-visor@1.1.0' }] });
    expect(sheet.items[0]).toEqual({ id: 'helmet', kind: 'helmet', visor: 'clear', transmission: 0.8836 });
    expect(coverageFromAppearance({ equipment: [{ id: 'helmet', shape: 'helmet' }] }).items[0]).toMatchObject({ visor: 'opaque' });
    expect(a.hair).toEqual({ id: 'ponytail01', style: 'ponytail' });
    expect(a.notes.some((n) => n.startsWith('radio:'))).toBe(true);
    expect(hairStyleOfItem('short02')).toBe('short');
    expect(() => hairStyleOfItem('mohawk01')).toThrow(/no hair style/);
    expect(() => coverageFromAppearance({ items: ['short02', 'bob01'] })).toThrow(/two hair items/);
    expect(() => coverageFromAppearance({ equipment: [{ id: 'h', shape: 'helmet', visorPreset: 'no-such-glass@9' }] })).toThrow(/unknown visor preset/);
  });

  it("legacy compatibility: the coverage model reproduces outfits.ts headgear()'s coversHair/coversFace for every headgear and visor", () => {
    const src = fs.readFileSync(path.join(here, '../src/engines/character/runtime/outfits.ts'), 'utf8');
    const start = src.indexOf('export function headgear(');
    expect(start).toBeGreaterThan(0);
    const fn = src.slice(start, src.indexOf('\n}\n', start));
    const cases = [...fn.matchAll(/case '([^']+)':[\s\S]*?return \{ coversHair: ([^,]+), coversFace: ([^}]+?) \};/g)].map((m) => ({ headgear: m[1], hair: m[2].trim(), face: m[3].trim() }));
    const deflt = /default:\s*return \{ coversHair: (\w+), coversFace: (\w+) \};/.exec(fn);
    expect(deflt?.slice(1)).toEqual(['false', 'false']);
    const charSrc = fs.readFileSync(path.join(here, '../src/engines/character/characters.ts'), 'utf8');
    const visors = [...(/visor\?: ((?:'[a-z]+'(?: \| )?)+);/.exec(charSrc)?.[1] ?? '').matchAll(/'([a-z]+)'/g)].map((m) => m[1]) as Array<'tinted' | 'clear' | 'mirrored'>;
    expect(visors.sort()).toEqual(['clear', 'mirrored', 'tinted']);
    const evalFlag = (expr: string, visor: string | undefined): boolean => {
      if (expr === 'true' || expr === 'false') return expr === 'true';
      const m = /^o\.visor !== '([a-z]+)'$/.exec(expr);
      if (!m) throw new Error(`legacy test: cannot evaluate "${expr}"`);
      return visor !== m[1];
    };
    // every headgear has a case or falls to the default
    const known = Object.keys(HEADGEAR);
    expect(cases.map((c) => c.headgear).filter((h) => !known.includes(h))).toEqual([]);
    expect(Object.keys(LEGACY_HEADGEAR).sort()).toEqual([...known].sort());
    let compared = 0;
    for (const h of known) {
      const c = cases.find((x) => x.headgear === h) ?? { headgear: h, hair: 'false', face: 'false' };
      for (const visor of [undefined, ...visors]) {
        const want = { coversHair: evalFlag(c.hair, visor), coversFace: evalFlag(c.face, visor) };
        expect(legacyFlags(combineCoverage(legacyHeadgearItems(h, visor))), `${h} visor ${visor}`).toEqual(want);
        compared++;
      }
    }
    expect(compared).toBe(known.length * 4);
    expect(() => legacyHeadgearItems('top-hat')).toThrow(/unknown legacy headgear/);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('visibility: per-component states on the rig', () => {
  it('a front close-up sees the face, the eyes and the hair; the closed mouth hides the interior', () => {
    const v = see();
    for (const c of ['face-skin', 'eyes', 'eyelashes', 'eyebrows', 'hair'] as const) expect(v[c].state, c).toBe('visible');
    for (const c of ['teeth', 'tongue', 'oral-cavity'] as const) {
      expect(v[c].state, c).toBe('occluded');
      expect(v[c].reasons.join(' '), c).toMatch(/lips closed/);
    }
    expect(v.eyes.screenPx).toBeGreaterThan(100);
    expect(v.eyes.transmission).toBe(1);
  });

  it('the mouth opens smoothly: hidden at ≤ 2° jaw, a rising fraction up to 8°, fully exposed beyond', () => {
    const frac = (jaw: number) => see({ jawDeg: jaw }).teeth;
    expect(frac(2).state).toBe('occluded');
    const fs_ = [3, 4, 5, 6, 7, 8, 15].map((j) => frac(j).visibleFraction);
    for (let i = 1; i < fs_.length; i++) expect(fs_[i]).toBeGreaterThanOrEqual(fs_[i - 1]);
    expect(fs_[0]).toBeGreaterThan(0);
    expect(fs_[0]).toBeLessThan(0.2);
    expect(frac(8).visibleFraction).toBeCloseTo(1, 6);
    expect(frac(15).state).toBe('visible');
  });

  it('from behind, the face is back-facing and the hair is seen', () => {
    const v = byComponent(componentVisibility({ camera: BACK, bones: BONES, hair: { style: 'short' } }));
    for (const c of ['face-skin', 'eyes', 'eyelashes', 'eyebrows'] as const) expect(v[c].state, c).toBe('back-facing');
    expect(['visible', 'partial']).toContain(v.hair.state);
    // the closed mouth wins over back-facing: occluded comes first in the precedence
    expect(v.teeth.state).toBe('occluded');
  });

  it('outside the frustum is off-screen; far away is subpixel; screen size falls with distance', () => {
    const away = byComponent(componentVisibility({ camera: { ...FRONT, target: at([0, -1.4, 0.04]) }, bones: BONES, hair: { style: 'short' } }));
    for (const c of ['face-skin', 'eyes', 'hair'] as const) expect(away[c].state, c).toBe('off-screen');
    const far = byComponent(componentVisibility({ camera: cam([0, -250, 0.04]), bones: BONES, hair: { style: 'short' } }));
    expect(far.eyes.state).toBe('subpixel');
    expect(far.eyes.screenPx).toBeLessThan(1);
    expect(far['face-skin'].state).toBe('visible');
    const px = (d: number) => byComponent(componentVisibility({ camera: cam([0, -d, 0.04]), bones: BONES, hair: { style: 'short' } }))['face-skin'].screenPx;
    expect(px(4) / px(8)).toBeCloseTo(2, 1);
    // projectSphere: a sphere enclosing the camera fills the frame
    expect(projectSphere(FRONT, FRONT.position, 0.5).inView).toBe(1);
  });

  it('helmet: opaque visor encloses the face and the hair; clear visor shows them through it; open visor shows the eyes', () => {
    const op = see({ items: [{ id: 'h', kind: 'helmet', visor: 'opaque' }] });
    for (const c of ['face-skin', 'eyes', 'eyelashes', 'eyebrows', 'hair'] as const) expect(op[c].state, c).toBe('contained');
    // the helmet itself is drawn (partial: its 169 mm sphere is wider than the frame at 0.7 m)
    expect(['visible', 'partial']).toContain(op.equipment.state);
    const cl = see({ items: [{ id: 'h', kind: 'helmet', visor: 'clear', transmission: 0.25 }] });
    expect(cl.eyes.state).toBe('through-transparent');
    expect(cl.eyes.transmission).toBeCloseTo(0.25, 10);
    // the fringe is behind the visor (measured: the short02 fringe is seen through the visor of e2e-01-helmet)
    expect(cl.hair.state).toBe('through-transparent');
    const open = see({ items: [{ id: 'h', kind: 'helmet', visor: 'open' }] });
    expect(open.eyes.state).toBe('visible');
    expect(open.eyes.transmission).toBe(1);
    expect(open.hair.state).toBe('contained');
  });

  it('hood, mask and glasses', () => {
    const hood = see({ items: [{ id: 'hd', kind: 'hood' }] });
    expect(hood.hair.state).toBe('contained');
    expect(hood.ears.state).toBe('contained');
    expect(hood['face-skin'].state).toBe('visible');
    const mask = see({ items: [{ id: 'm', kind: 'mask' }], jawDeg: 20 });
    expect(mask.teeth.state).toBe('occluded');
    expect(mask['face-skin'].state).toBe('partial');
    expect(mask['face-skin'].visibleFraction).toBeGreaterThan(0.5);
    const gl = see({ items: [{ id: 'gl', kind: 'glasses' }] });
    expect(gl.eyes.state).toBe('through-transparent');
    expect(gl.eyes.transmission).toBeCloseTo(COVERAGE_DEFAULTS.glassesTransmission, 10);
    expect(gl.accessories.state).toBe('visible');
  });

  it('long hair under a helmet: the part below the rim is visible from behind (crown weight × emergent share)', () => {
    const back = cam([0, 1.5, 0.04]);
    const helmet: WornItem = { id: 'h', kind: 'helmet', visor: 'clear' };
    const pony = byComponent(componentVisibility({ camera: back, bones: BONES, hair: { style: 'ponytail' }, items: [helmet] }));
    expect(pony.hair.state).toBe('partial');
    // the crown proxy (weight 0.75) shows its emergent share; the fringe (0.25) faces away
    expect(pony.hair.visibleFraction).toBeCloseTo(0.75 * hairContainment([helmet], 'ponytail').emergentFraction, 6);
    const short = byComponent(componentVisibility({ camera: back, bones: BONES, hair: { style: 'short' }, items: [helmet] }));
    expect(short.hair.state).toBe('contained');
  });

  it('sphere occluders: opaque hides, transparent is seen through with its transmission, beside the line of sight does nothing', () => {
    const eyeMid = toWorld(BONES.head, [0.0845, 0.0383, 0]);
    const between: V3 = [eyeMid[0], (eyeMid[1] + FRONT.position[1]) / 2, eyeMid[2]];
    const opaque = see({ occluders: [{ id: 'board', center: between, radius: 0.15, transmission: 0 }] });
    expect(opaque.eyes.state).toBe('occluded');
    expect(opaque['face-skin'].state).toBe('occluded');
    const glass = see({ occluders: [{ id: 'pane', center: between, radius: 0.15, transmission: 0.6 }] });
    expect(glass.eyes.state).toBe('through-transparent');
    expect(glass.eyes.transmission).toBeCloseTo(0.6, 10);
    const beside = see({ occluders: [{ id: 'cup', center: [between[0] + 0.5, between[1], between[2]], radius: 0.05, transmission: 0 }] });
    expect(beside.eyes.state).toBe('visible');
    const small = see({ occluders: [{ id: 'pen', center: [between[0] + 0.035, between[1], between[2]], radius: 0.03, transmission: 0 }] });
    // a pen in front of one eye hides part of the face and part of the eyes: partial, not hidden
    expect(small['face-skin'].state).toBe('partial');
    expect(small['face-skin'].visibleFraction).toBeGreaterThan(0.5);
    expect(small.eyes.visibleFraction).toBeLessThan(1);
    // transmission uses the contract's one convention: 0 = opaque … 1 = clear (contract 2.0.0)
    expect(occluderPass({ id: 'o', center: [0, 0, 0], radius: 1, transmission: 0 })).toBe(0);
    expect(occluderPass({ id: 'o', center: [0, 0, 0], radius: 1, transmission: 0.3 })).toBe(0.3);
    // continuous at the clear end: 0.999 and 1 both let the eyes be seen; a clear pane is no occluder
    const nearly = see({ occluders: [{ id: 'pane', center: between, radius: 0.15, transmission: 0.999 }] });
    const clearPane = see({ occluders: [{ id: 'pane', center: between, radius: 0.15, transmission: 1 }] });
    expect(nearly.eyes.transmission).toBeCloseTo(0.999, 10);
    expect(clearPane.eyes.state).toBe('visible');
    // invalid occluders are refused, not read as opaque
    for (const t of [1.5, -0.1, Number.NaN]) expect(() => see({ occluders: [{ id: 'bad', center: between, radius: 0.15, transmission: t }] }), String(t)).toThrow(/invalid occluder/);
    expect(() => see({ occluders: [{ id: 'bad', center: between, radius: 0, transmission: 0 }] })).toThrow(/radius/);
    expect(segmentHitsSphere([0, 0, 0], [0, 0, 2], [0, 0, 1], 0.1)).toBe(true);
    expect(segmentHitsSphere([0, 0, 0], [0, 0, 0.5], [0, 0, 1], 0.1)).toBe(false);
    expect(occlusionSamples([0, 0, 0], [0, 2, 0], 0.1, [])).toEqual({ clear: 1, through: 0, blocked: 0, transmission: 1 });
  });

  it('state precedence follows the contract (contained before occluded before back-facing before subpixel)', () => {
    expect(STATE_PRECEDENCE).toEqual(['off-screen', 'contained', 'occluded', 'back-facing', 'subpixel', 'through-transparent', 'partial', 'visible']);
    // far behind, under an opaque helmet: contained wins over back-facing and subpixel
    const v = byComponent(componentVisibility({ camera: cam([0, 300, 0.04]), bones: BONES, hair: { style: 'short' }, items: [{ id: 'h', kind: 'helmet', visor: 'opaque' }] }));
    expect(v.eyes.state).toBe('contained');
    // far behind, no helmet: back-facing wins over subpixel
    const w = byComponent(componentVisibility({ camera: cam([0, 300, 0.04]), bones: BONES, hair: { style: 'short' } }));
    expect(w.eyes.state).toBe('back-facing');
  });

  it('relevance: the caller’s flags are kept; a hidden object between the key light and a visible component shadows it', () => {
    const v = see({ items: [{ id: 'h', kind: 'helmet', visor: 'opaque' }], relevance: { hair: { future: true } } });
    expect(v.hair.relevance).toEqual({ shadow: false, reflection: false, simulation: false, future: true });
    // a lamp shade 1 m above the head, outside the frame, under a light from above
    const shade = { component: 'equipment' as const, part: 'shade', regions: [], bone: 'head', center: [0, 1, 0] as V3, radius: 0.12 };
    const proxies = [...HEAD_PROXIES, shade];
    const lit = byComponent(componentVisibility({ camera: FRONT, bones: BONES, proxies, lightDirection: [0, 0, 1] }));
    expect(lit.equipment.state).toBe('off-screen');
    expect(lit.equipment.relevance.shadow).toBe(true);
    expect(lit.equipment.reasons.join(' ')).toMatch(/approximate/);
    const unlit = byComponent(componentVisibility({ camera: FRONT, bones: BONES, proxies }));
    expect(unlit.equipment.relevance.shadow).toBe(false);
  });

  it('parts enclosed by a cover or by the closed mouth cast no shadow of their own (the cover casts it)', () => {
    // a side light: the hand outside the frame of a head close-up lies between the light and the trunk
    const side = { camera: FRONT, bones: BONES, hair: { style: 'short' as const }, lightDirection: [1, 0, 0] as V3 };
    const bare = byComponent(componentVisibility(side));
    expect(bare.hands.state).toBe('off-screen');
    expect(bare.hands.relevance.shadow).toBe(true);
    const gloved = byComponent(componentVisibility({ ...side, items: [{ id: 'g', kind: 'gloves' }] }));
    expect(gloved.hands.state).toBe('off-screen');
    expect(gloved.hands.relevance.shadow).toBe(false);
    // the closed mouth's interior never casts
    for (const c of ['teeth', 'tongue', 'oral-cavity'] as const) expect(bare[c].relevance.shadow, c).toBe(false);
  });

  it('components without hair are not reported; a missing bone is an error', () => {
    const v = componentVisibility({ camera: FRONT, bones: BONES, hair: null });
    expect(v.some((x) => x.component === 'hair')).toBe(false);
    expect(() => componentVisibility({ camera: FRONT, bones: { head: BONES.head }, components: ['hands'] })).toThrow(/no frame for bone "wrist.L"/);
    // the tongue lives on the jaw bone and falls back to the head frame when only the head is given
    const headOnly = componentVisibility({ camera: FRONT, bones: { head: BONES.head }, components: ['tongue'], jawDeg: 20 })[0];
    const withJaw = componentVisibility({ camera: FRONT, bones: BONES, components: ['tongue'], jawDeg: 20 })[0];
    expect(headOnly.state).toBe(withJaw.state);
    expect(Math.abs(headOnly.visibleFraction - withJaw.visibleFraction)).toBeLessThan(0.05);
  });

  it('every component of the default proxies is reported once, in DETAIL_COMPONENTS order', () => {
    const v = componentVisibility({ camera: cam([0, -4, -0.6], [0, 0, -0.7]), bones: BONES, hair: { style: 'short' }, proxies: DEFAULT_PROXIES });
    const order = v.map((x) => x.component);
    expect(order).toEqual(DETAIL_COMPONENTS.filter((c) => order.includes(c)));
    expect(new Set(order).size).toBe(order.length);
    for (const x of v) {
      expect(x.visibleFraction).toBeGreaterThanOrEqual(0);
      expect(x.visibleFraction).toBeLessThanOrEqual(1);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('visibility proxies against the real head exports (visibility-proxies.json)', () => {
  const fx = fixture<ProxyFixture>('visibility-proxies.json');
  const rows = proxyContainment(fx);

  it('the fixture holds the five e2e head exports, neutral and widest jaw', () => {
    expect(fx.schema).toBe('fae.character-detail.visibility-proxies/1');
    expect(fx.exports.map((e) => e.id)).toEqual(['e2e-01', 'e2e-01-helmet', 'e2e-01-field', 'e2e-02', 'e2e-03']);
    for (const e of fx.exports) expect(e.states.map((s) => s.name)).toEqual(['neutral', 'jaw30']);
    expect(rows.length).toBeGreaterThan(100);
  });

  it('every sampled vertex of e2e-01 (where the proxies were measured) and of e2e-02 (held out, head scale 1.12) lies inside its proxy (1 mm tolerance)', () => {
    const bad = rows.filter((r) => ['e2e-01', 'e2e-01-helmet', 'e2e-01-field', 'e2e-02'].includes(r.export) && r.inside < r.total);
    expect(bad).toEqual([]);
  });

  it('e2e-03 (held out, head scale 0.90): at least 80 % of every part inside, worst point at most 10 mm outside', () => {
    // measured: eyes 26/32 inside (6.8 mm outside at worst), lashes 26/32 (3.4 mm), brows 29/31 (1.4 mm), teeth
    // 31/32 (2.0 mm); the head scale from the eye bone shrinks the eye proxies more than this head's eyes shrink
    const e3 = rows.filter((r) => r.export === 'e2e-03');
    expect(e3.length).toBeGreaterThan(20);
    for (const r of e3) {
      expect(r.inside / r.total, `${r.state} ${r.part}`).toBeGreaterThanOrEqual(0.8);
      expect(r.worstOutsideMm, `${r.state} ${r.part}`).toBeLessThanOrEqual(10);
    }
  });

  it('head scale from the eye bone, and scaled proxies', () => {
    expect(fx.exports.find((e) => e.id === 'e2e-02')!.headScale).toBeCloseTo(1.1157, 3);
    expect(headScaleFromBones(BONES)).toBeCloseTo(1, 3); // the rig fixture is the e2e-01 body
    expect(headScaleFromBones({})).toBe(1);
    const s = scaleHeadProxies(HEAD_PROXIES, 2);
    expect(s[0].radius).toBeCloseTo(HEAD_PROXIES[0].radius * 2, 12);
    expect(scaleHeadProxies(DEFAULT_PROXIES, 2).find((p) => p.component === 'hands')!.radius).toBe(DEFAULT_PROXIES.find((p) => p.component === 'hands')!.radius);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('visibility against the Blender ray-cast ground truth (visibility-groundtruth.json)', () => {
  const gt = fixture<GroundTruthFixture>('visibility-groundtruth.json');
  const r = compareGroundTruth(gt);

  it('the fixture: five exports × nine states × five views, measured components', () => {
    expect(gt.schema).toBe('fae.character-detail.visibility-groundtruth/1');
    expect(gt.exports.length).toBe(5);
    for (const e of gt.exports) {
      expect(e.states.length, e.id).toBe(9);
      for (const s of e.states) {
        expect(s.views.length).toBe(5);
        expect(Object.keys(s.bones).sort()).toEqual(['eye.L', 'eye.R', 'head', 'jaw']);
      }
    }
    expect(gt.exports.find((e) => e.id === 'e2e-01-helmet')!.items).toEqual([{ id: 'helmet', kind: 'helmet', visor: 'clear' }]);
    // the matrices are pose-bone frames: orthonormal axes
    const f = frameFromMatrix(gt.exports[0].states[0].bones.head);
    expect(Math.hypot(...f.x)).toBeCloseTo(1, 6);
  });

  it('agreement rule', () => {
    expect(measuredClass(0.019, 0)).toBe('hidden');
    expect(measuredClass(0.01, 0.3)).toBe('through-transparent');
    expect(measuredClass(0.3, 0.01)).toBe('visible');
    expect(predictedClass(['occluded', 'back-facing'])).toBe('hidden');
    expect(predictedClass(['through-transparent'])).toBe('through-transparent');
    expect(predictedClass(['through-transparent', 'partial'])).toBe('visible');
  });

  it('overall agreement ≥ 98 % and ≥ 90 % per component (measured 1564/1575 = 99.3 %)', () => {
    expect(r.overall.total).toBe(5 * 9 * 5 * GT_COMPONENTS.length);
    expect(r.overall.rate).toBeGreaterThanOrEqual(0.98);
    for (const g of GT_COMPONENTS) expect(r.perComponent[g].rate, g).toBeGreaterThanOrEqual(0.9);
  });

  it('no false hidden above the agreement threshold: hidden is never predicted where the ray cast sees ≥ 2 % of the sampled vertices', () => {
    expect(r.disagreements.filter((d) => d.predicted === 'hidden')).toEqual([]);
    // below the threshold the rule calls both sides hidden: 34 cases on these five exports where the ray cast reaches
    // 1–4 sampled vertices (≤ 1.3 %): the teeth at jaw 0 from the front (lips not quite sealed in the mesh), eyes in
    // profile, skin from the back under the helmet. Detail can be dropped there; that is the stated edge, not a claim
    // that nothing visible is ever dropped. The jaw states are 0, 8, 15, 22 and 30°: the 2–8° ramp has no ground truth.
    expect(r.reachedButHidden.length).toBeLessThanOrEqual(34);
    for (const c of r.reachedButHidden) expect(c.visible + c.through, `${c.export} ${c.state} ${c.view} ${c.component}`).toBeLessThan(AGREEMENT_RULE.hiddenBelow);
    expect(new Set(gt.exports.flatMap((e) => e.states.map((s) => s.jaw)))).toEqual(new Set([0, 8, 15, 22, 30]));
  });

  it('every disagreement is at the edge of visibility (measured below 5 % of the sampled vertices)', () => {
    for (const d of r.disagreements) expect(d.visible + d.through, `${d.export} ${d.state} ${d.view} ${d.component}`).toBeLessThan(0.05);
    // the known ones: eyes in profile while looking up or down (the lids cover the eye from the side), and the tongue
    // of e2e-02 at jaw 30° from three-quarter; a new disagreement elsewhere is a regression
    for (const d of r.disagreements) expect(`${d.component}/${d.view}`, `${d.export} ${d.state}`).toMatch(/^(eyes\/profile|tongue\/three-quarter)$/);
    expect(r.disagreements.length).toBeLessThanOrEqual(11);
  });
});

describe('review regressions (closed mouth, screen size, cover monotonicity, clothing)', () => {
  const teethOf = (vs: Record<DetailComponent, ComponentVisibility>) => (['teeth', 'tongue', 'oral-cavity'] as const).map((c) => vs[c]);

  it('the closed or barely parted mouth interior is sealed: no shadow, no proxy, wherever the camera is', () => {
    // chest framing: the head is outside the frame; key light from above
    const chest = cam([0, -1.2, -0.45], [0, 0, -0.45]);
    for (const jawDeg of [0, 1.9, 2.1, 2.5]) {
      for (const camera of [chest, FRONT]) {
        const v = byComponent(componentVisibility({ camera, bones: BONES, hair: { style: 'short' }, jawDeg, lightDirection: [0, 0, -1] }));
        for (const t of teethOf(v)) {
          expect(t.relevance.shadow, `${t.component} jaw ${jawDeg}`).toBe(false);
          expect(t.enclosed, `${t.component} jaw ${jawDeg}`).toBe(true);
        }
      }
    }
    expect(mouthOpening(2)).toBe(0);
    expect(mouthOpening(2.5)).toBeLessThan(VISIBILITY_DEFAULTS.hiddenBelow);
    // open enough: the interior is no longer sealed (visible from the front)
    const open = byComponent(componentVisibility({ camera: FRONT, bones: BONES, hair: { style: 'short' }, jawDeg: 20 }));
    expect(open.teeth.enclosed).toBeUndefined();
    expect(['visible', 'partial']).toContain(open.teeth.state);
  });

  it('a non-finite jaw opening is refused (never read as an open mouth)', () => {
    for (const jawDeg of [Number.NaN, Number.POSITIVE_INFINITY]) expect(() => see({ jawDeg }), String(jawDeg)).toThrow(/jaw opening/);
  });

  it('the screen size of a component comes from its visible parts: a hidden hand does not set the level of the visible one', () => {
    const handL = BODY_PROXIES.find((p) => p.part === 'hand.L')!;
    const handR = BODY_PROXIES.find((p) => p.part === 'hand.R')!;
    const l = toWorld(BONES[handL.bone], handL.center);
    const r = toWorld(BONES[handR.bone], handR.center);
    // the camera 0.25 m in front of the right hand, looking at the left one: the right hand is beside the camera,
    // outside the frustum, and would project ~1600 px; the visible left hand ~340 px
    const camera: DetailCamera = { position: [r[0], r[1] - 0.25, r[2]], target: l, fovYDeg: 60, width: 1080, height: 1920 };
    const onlyR = byComponent(componentVisibility({ camera, bones: BONES, proxies: [handR] })).hands;
    expect(onlyR.state).toBe('off-screen');
    expect(onlyR.screenPx).toBeGreaterThan(1000);
    const both = byComponent(componentVisibility({ camera, bones: BONES, proxies: [handL, handR] })).hands;
    const onlyL = byComponent(componentVisibility({ camera, bones: BONES, proxies: [handL] })).hands;
    expect(both.state).toBe('partial');
    expect(both.reasons.join(' ')).toMatch(/hand\.R: outside the frustum/);
    expect(both.screenPx).toBeCloseTo(onlyL.screenPx, 9);
    expect(both.screenPx).toBeLessThan(500);
  });

  it('adding a cover never makes a region more visible (mask or hood under a clear visor)', () => {
    const visor = { id: 'h', kind: 'helmet', visor: 'clear' } as const;
    const mask = { id: 'm', kind: 'mask' } as const;
    const both = combineCoverage([mask, visor]);
    expect(both.cheeks).toMatchObject({ state: 'partial', fraction: 0.5 });
    expect(both.cheeks!.transmission).toBeCloseTo(COVERAGE_DEFAULTS.clearVisorTransmission, 12);
    const fr = (items: WornItem[]) => see({ items })['face-skin'].visibleFraction;
    expect(fr([mask, visor])).toBeLessThanOrEqual(fr([mask]) + 1e-12);
    // every pair of the catalogue of kinds: the visible share of every region never rises when an item is added
    const share = (c: RegionCoverage | undefined) =>
      !c ? 1 : c.state === 'covered-opaque' ? 0 : c.state === 'covered-transparent' ? c.transmission : c.state === 'partial' ? (1 - c.fraction) * c.transmission : 1;
    const ITEMS: WornItem[] = [
      { id: 'a', kind: 'helmet', visor: 'clear' },
      { id: 'b', kind: 'helmet', visor: 'none' },
      { id: 'c', kind: 'hood' },
      { id: 'd', kind: 'mask' },
      { id: 'e', kind: 'glasses' },
      { id: 'f', kind: 'hat' },
      { id: 'g', kind: 'garment', covers: ['torso', 'neck'] },
    ];
    for (const x of ITEMS)
      for (const y of ITEMS) {
        if (x === y) continue;
        const one = combineCoverage([x]);
        const two = combineCoverage([x, y]);
        for (const reg of Object.keys(two) as Array<keyof typeof two>) expect(share(two[reg]), `${x.kind}+${y.kind} ${reg}`).toBeLessThanOrEqual(share(one[reg]) + 1e-12);
      }
  });

  it('an opaque occluder beside the line of sight lowers how much is seen through a visor, never the transmission of what is seen', () => {
    // a thin pen halfway to the camera, beside one eye's line of sight: it blocks a quarter of that eye's rays
    const eye = toWorld(BONES.head, [0.0845 - 0.032, 0.0383, 0]);
    const at: V3 = [eye[0] + 0.01, (eye[1] + FRONT.position[1]) / 2, eye[2]];
    const visor: WornItem = { id: 'h', kind: 'helmet', visor: 'clear', transmission: 0.5 };
    const plain = see({ items: [visor] });
    const pen = see({ items: [visor], occluders: [{ id: 'pen', center: at, radius: 0.008, transmission: 0 }] });
    expect(pen.eyes.state).toBe('through-transparent');
    expect(pen.eyes.visibleFraction).toBeLessThan(plain.eyes.visibleFraction - 0.1);
    // before review the transmission was multiplied by the unblocked share (measured 0.417)
    expect(pen.eyes.transmission).toBeCloseTo(0.5, 10);
  });

  it('a transparent cover or stack that lets almost no light through is opaque (before review: covered-transparent at 0)', () => {
    const glass = (t: number): RegionCoverage => ({ state: 'covered-transparent', fraction: 1, transmission: t, contains: false });
    expect(combineRegion([glass(0)])).toEqual({ state: 'covered-opaque', fraction: 1, transmission: 0, contains: false });
    expect(combineRegion([glass(0.1), glass(0.1)]).state).toBe('covered-opaque');
    const two = combineRegion([glass(0.2), glass(0.2)]);
    expect(two.state).toBe('covered-transparent');
    expect(two.transmission).toBeCloseTo(0.04, 12);
    // a partial cover under a dark glass: the uncovered share is seen through the glass alone, so it is opaque too
    const under = combineRegion([{ state: 'partial', fraction: 0.3, transmission: 1, contains: true }, glass(0.01)]);
    expect(under).toEqual({ state: 'covered-opaque', fraction: 1, transmission: 0, contains: true });
    expect(combineRegion([{ state: 'partial', fraction: 0.3, transmission: 1, contains: false }, glass(0.5)])).toMatchObject({ state: 'partial', transmission: 0.5 });
  });

  it('the barely parted mouth is sealed at any distance: occluded and enclosed, not subpixel (before review: subpixel, not enclosed)', () => {
    const far = cam([0, -300, 0.04]);
    const v = byComponent(componentVisibility({ camera: far, bones: BONES, hair: { style: 'short' }, jawDeg: 2.2 }));
    for (const t of teethOf(v)) {
      expect(t.state, t.component).toBe('occluded');
      expect(t.enclosed, t.component).toBe(true);
    }
    // the eyes (larger than the teeth) are subpixel from there: the precedence test is real
    expect(v.eyes.state).toBe('subpixel');
  });

  it('clothing proxies come from the garments worn, once per body part', () => {
    expect(itemProxies([]).filter((p) => p.component === 'clothing')).toEqual([]);
    expect(BODY_PROXIES.some((p) => p.component === 'clothing')).toBe(false);
    const vest = itemProxies([{ id: 'v', kind: 'garment', covers: ['torso'] }]).map((p) => p.part);
    expect(vest).toEqual(['trunk']);
    const trousers = itemProxies([{ id: 't', kind: 'garment', covers: ['thighs', 'shins'] }]).map((p) => p.part);
    expect(trousers).toEqual(['leg.L', 'leg.R']);
    const layered = itemProxies([
      { id: 'shirt', kind: 'garment', covers: ['torso', 'upper-arms'] },
      { id: 'jacket', kind: 'garment', covers: ['torso', 'upper-arms', 'forearms'] },
    ]).map((p) => p.part);
    expect(layered).toEqual(['trunk', 'arm.L', 'arm.R']);
    expect(see({ items: [] }).clothing).toBeUndefined();
  });
});
