import { describe, expect, it } from 'vitest';
import type * as THREE_T from 'three';
import { appearanceIssues, appearanceLayers, appearanceRequest, SKIN_OPTICS, APPEARANCE_CATALOG, type BodyRef } from '../src/engines/character/system/appearance.js';
import { CLASS_PRESETS, ITEM_PRESETS, principledInputs, surfaceAssignment, surfacePreset, threeSurface } from '../src/engines/character/system/surfaces.js';
import { materials } from '../src/core/look/index.js';
import { e2eAppearance } from '../src/pipeline/character-e2e.js';

const BODY: BodyRef = { id: 'b', generatorVersion: '1.4.0', geometryHash: 'g', request: { id: 'b', height: 1.75 }, factors: {} };
const ITEMS = { r: (id: string) => ({ items: { x: { geometryHash: id } } }) as never };

describe('character surfaces (material presets per part, renderer conversions)', () => {
  it('every class and every catalog item resolves to a published look-library preset', () => {
    for (const ref of [...Object.values(CLASS_PRESETS), ...Object.values(ITEM_PRESETS)]) expect(materials.get(ref), ref).toBeDefined();
    for (const c of APPEARANCE_CATALOG) expect(() => surfacePreset(c.kind === 'hair' ? 'hair' : c.kind, c.id)).not.toThrow();
  });

  it('skin preset carries the literature optics of SKIN_OPTICS (one source of the numbers)', () => {
    const p = surfacePreset('skin');
    const v = (n: string) => SKIN_OPTICS.find((x) => x.name === n)!.value;
    expect(p.subsurface!.radiusMm).toEqual([v('subsurfaceRadiusR'), v('subsurfaceRadiusG'), v('subsurfaceRadiusB')]);
    expect(p.ior).toBe(v('ior'));
    expect(p.roughness).toBe(v('roughness'));
  });

  it('Cycles: specular level is half the glTF/Three.js specular intensity; textured surfaces keep their texture colour', () => {
    const hair = surfacePreset('hair');
    const c = principledInputs(hair, true);
    expect(c['Specular IOR Level']).toBeCloseTo((hair.specularIntensity ?? 1) / 2, 6);
    expect(c['Base Color']).toBeUndefined();
    const teeth = principledInputs(surfacePreset('teeth'), false);
    expect(teeth['Base Color']).toHaveLength(4);
    expect(teeth['Subsurface Radius']).toEqual(surfacePreset('teeth').subsurface!.radiusMm);
  });

  it('Three.js: hair cards are alpha-tested, the cornea blends, subsurface is reported as dropped', () => {
    expect(threeSurface(surfacePreset('hair'))).toMatchObject({ alpha: 'cards', alphaTest: 0.4 });
    expect(threeSurface(surfacePreset('eye')).alpha).toBe('blend');
    expect(threeSurface(surfacePreset('skin')).dropped).toContain('subsurface');
    expect(threeSurface(surfacePreset('garment', 'male_worksuit01')).alpha).toBe('opaque');
  });
});

describe('parametric colour and the appearance fingerprint layers', () => {
  const base = { id: 'a', items: ['male_casualsuit02', 'shoes01', 'short02'], skin: 'young_caucasian_male' as const };

  it('validates colours: hex, a hair item for a hair colour, colours only for listed non-hair items, 1-3 regions', () => {
    expect(appearanceIssues({ ...base, colours: { hair: '#3b2a20', items: { male_casualsuit02: ['#222222', '#445566'] } } })).toEqual([]);
    expect(appearanceIssues({ ...base, colours: { hair: 'brown' } }).join()).toMatch(/not #rrggbb/);
    expect(appearanceIssues({ id: 'a', items: ['shoes01'], colours: { hair: '#3b2a20' } }).join()).toMatch(/without a hair item/);
    expect(appearanceIssues({ ...base, colours: { items: { female_sportsuit01: ['#000000'] } } }).join()).toMatch(/not in the items/);
    expect(appearanceIssues({ ...base, colours: { items: { short02: ['#000000'] } } }).join()).toMatch(/colours.hair/);
    expect(appearanceIssues({ ...base, colours: { items: { shoes01: ['#000000', '#111111', '#222222', '#333333'] } } }).join()).toMatch(/1–3 colours/);
    expect(appearanceIssues({ ...base, wear: 2 }).join()).toMatch(/outside 0–1/);
  });

  it('a hair colour tints the hair item and the brows; items get their preset; the request hash changes', () => {
    const plain = appearanceRequest(base, BODY);
    const tinted = appearanceRequest({ ...base, colours: { hair: '#3B2A20' } }, BODY);
    const hair = tinted.items.find((i) => i.id === 'short02')!;
    expect(hair.tint).toEqual({ method: 'luminance', colours: ['#3b2a20'] });
    expect(hair.surface.preset).toBe('hair-cards@1.0.0');
    expect(tinted.surfaces.brows!.tint).toEqual({ method: 'luminance', colours: ['#3b2a20'] });
    expect(plain.items.find((i) => i.id === 'short02')!.tint).toBeUndefined();
    expect(tinted.items.find((i) => i.id === 'male_casualsuit02')!.surface.preset).toBe('fabric-cotton@1.0.0');
    expect(tinted.requestHash).not.toBe(plain.requestHash);
  });

  it('a colour change moves the look layer only; a refit moves the geometry layer', () => {
    const a = appearanceRequest(base, BODY);
    const b = appearanceRequest({ ...base, colours: { hair: '#3b2a20' } }, BODY);
    const la = appearanceLayers(a, ITEMS.r('f1'));
    const lb = appearanceLayers(b, ITEMS.r('f1'));
    expect(lb.geometry).toBe(la.geometry);
    expect(lb.look).not.toBe(la.look);
    expect(appearanceLayers(a, ITEMS.r('f2')).geometry).not.toBe(la.geometry);
    expect(appearanceLayers(a, ITEMS.r('f2')).look).toBe(la.look);
  });

  it('the e2e runner takes the hair colour from the character spec unless the run sets one, and only with a hair item', () => {
    const spec = { head: { face: 'visible', hair: { style: 'short', color: '#3b2a20' } } } as never;
    expect(e2eAppearance(base, spec).colours).toEqual({ hair: '#3b2a20' });
    expect(e2eAppearance({ ...base, colours: { hair: '#101010' } }, spec).colours).toEqual({ hair: '#101010' });
    expect(e2eAppearance({ id: 'a', items: ['shoes01'] }, spec).colours).toBeUndefined();
    expect(surfaceAssignment('hair', { textured: true }).three.alpha).toBe('cards');
  });
});

describe('procedural material record in Three.js (Part V: the held tablet drew white)', () => {
  it('a material without a preset but with fae_spec is drawn from the record; others stay as loaded', async () => {
    const THREE = await import('three');
    const { convertAppearanceMaterials, specMaterial } = await import('../src/engines/character/runtime/appearance-materials.js');
    const spec = { family: 'painted', baseColor: [0.08, 0.085, 0.09] as [number, number, number], roughness: 0.38, metallic: 0, coat: 0.15, coatRoughness: 0.2, albedoScale: 0.9 };
    const m = specMaterial(spec, 'tablet');
    expect(m.color.r).toBeCloseTo(0.072, 5);
    expect(m.roughness).toBe(0.38);
    expect(m.clearcoat).toBe(0.15);
    const screen = specMaterial({ baseColor: [0.25, 0.7, 0.8], roughness: 0.3, emissive: [0.25, 0.7, 0.8], emissiveStrength: 1.2 }, 'screen');
    expect(screen.emissiveIntensity).toBe(1.2);
    expect(screen.emissive.g).toBeCloseTo(0.7, 5);
    const withSpec = new THREE.MeshStandardMaterial({ name: 'tablet' });
    withSpec.userData = { fae_spec: JSON.stringify(spec) };
    const plain = new THREE.MeshStandardMaterial({ name: 'unknown' });
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), withSpec), new THREE.Mesh(new THREE.BoxGeometry(), plain));
    const rep = convertAppearanceMaterials(root, {});
    expect(rep.find((r) => r.name === 'tablet')).toMatchObject({ physical: true, cls: 'spec' });
    expect(rep.find((r) => r.name === 'unknown')).toMatchObject({ physical: false });
    expect(((root.children[0] as THREE_T.Mesh).material as THREE_T.MeshPhysicalMaterial).isMeshPhysicalMaterial).toBe(true);
    expect((root.children[1] as THREE_T.Mesh).material).toBe(plain);
  });
});
