import { describe, expect, it } from 'vitest';
import {
  SOCKETS,
  APPEARANCE_POSES,
  APPEARANCE_VERSION,
  EQUIPMENT_DEFAULT_PRESET,
  VISOR_DEFAULT_PRESET,
  appearanceChecks,
  appearanceIssues,
  appearanceLayers,
  appearanceRequest,
  type AppearanceResult,
  type BodyRef,
} from '../src/engines/character/system/appearance.js';
import { surfaceAssignment, threeSurface, surfacePreset } from '../src/engines/character/system/surfaces.js';
import { appearanceMaterials } from '../src/engines/character/system/artifacts.js';
import { clothingStatus } from '../src/pipeline/character-e2e.js';

const BODY: BodyRef = { id: 'e2e-01', generatorVersion: '1.4.0', geometryHash: 'abc', request: { id: 'e2e-01' }, factors: {} };
const ITEMS = ['male_worksuit01', 'shoes02', 'short02'];
const KIT = [
  { id: 'helmet', shape: 'helmet' as const },
  { id: 'radio', shape: 'box' as const, socket: 'belt-left', size: [0.06, 0.11, 0.035] as [number, number, number], preset: 'polymer-glossy@1.0.0' },
];

describe('equipment in the appearance spec (0.4.x)', () => {
  it('accepts a helmet and socket parts, and refuses what cannot be built', () => {
    expect(appearanceIssues({ id: 'x', items: ITEMS, equipment: KIT })).toEqual([]);
    const bad = (e: object) => appearanceIssues({ id: 'x', items: ITEMS, equipment: [e as never] }).join('; ');
    expect(bad({ id: 'a', shape: 'box', socket: 'nowhere', size: [0.1, 0.1, 0.1] })).toMatch(/unknown socket nowhere/);
    expect(bad({ id: 'a', shape: 'box', socket: 'belt-left', size: [0.1, 0.1, 2] })).toMatch(/outside/);
    expect(bad({ id: 'a', shape: 'box', socket: 'belt-left' })).toMatch(/size is/);
    expect(bad({ id: 'a', shape: 'cone' })).toMatch(/unknown shape/);
    expect(bad({ id: 'a', shape: 'helmet', preset: 'no-such@1.0.0' })).toMatch(/unknown material preset/);
    expect(bad({ id: 'a', shape: 'helmet', socket: 'head-top' })).toMatch(/fitted to the head/);
    expect(bad({ id: 'A b', shape: 'helmet' })).toMatch(/lower-case/);
    expect(bad({ id: 'a', shape: 'box', socket: 'belt-left', size: [0.1, 0.1, 0.1], visorPreset: 'glass-visor@1.0.0' })).toMatch(/only a helmet/);
    expect(appearanceIssues({ id: 'x', items: [...ITEMS, 'fedora01'], equipment: [{ id: 'h', shape: 'helmet' }] }).join()).toMatch(/helmet and a headwear/);
    expect(appearanceIssues({ id: 'x', items: ITEMS, equipment: [KIT[0]!, { id: 'h2', shape: 'helmet' }] }).join()).toMatch(/more than one helmet/);
  });

  it('puts the presets and both conversions in the request, only when there is equipment', () => {
    const plain = appearanceRequest({ id: 'x', items: ITEMS }, BODY);
    expect(plain.equipment).toBeUndefined();
    expect(plain.version).toBe(APPEARANCE_VERSION);
    const r = appearanceRequest({ id: 'x', items: ITEMS, equipment: KIT }, BODY);
    expect(r.equipment!.map((e) => e.surface.preset)).toEqual([EQUIPMENT_DEFAULT_PRESET, 'polymer-glossy@1.0.0']);
    expect(r.equipment![0]!.visor!.preset).toBe(VISOR_DEFAULT_PRESET);
    expect(r.equipment![1]!.visor).toBeUndefined();
    expect(r.requestHash).not.toBe(plain.requestHash);
    // the equipment's presets are dependencies of the appearance record; parts added move both layers
    expect(appearanceMaterials(r).map((m) => `${m.id}@${m.version}`)).toEqual(expect.arrayContaining([EQUIPMENT_DEFAULT_PRESET, VISOR_DEFAULT_PRESET, 'polymer-glossy@1.0.0']));
    const items = { male_worksuit01: { geometryHash: 'g' } } as never;
    expect(appearanceLayers(r, { items }).geometry).not.toBe(appearanceLayers(plain, { items }).geometry);
    expect(appearanceLayers(r, { items }).look).not.toBe(appearanceLayers(plain, { items }).look);
  });

  it('a part of another shape, size or socket is another geometry with the same look; another preset is the reverse', () => {
    const result = { items: { male_worksuit01: { geometryHash: 'g' } } } as never;
    const layers = (change: object, i = 1) => appearanceLayers(appearanceRequest({ id: 'x', items: ITEMS, equipment: KIT.map((e, k) => (k === i ? { ...e, ...change } : e)) }, BODY), result);
    const kit = layers({});
    for (const change of [{ shape: 'cylinder' }, { size: [0.07, 0.11, 0.035] }, { socket: 'belt-right' }]) {
      expect(layers(change).geometry, JSON.stringify(change)).not.toBe(kit.geometry);
      expect(layers(change).look, JSON.stringify(change)).toBe(kit.look);
    }
    for (const [change, i] of [
      [{ preset: EQUIPMENT_DEFAULT_PRESET }, 1],
      [{ preset: 'polymer-glossy@1.0.0' }, 0],
    ] as const) {
      expect(layers(change, i).geometry, JSON.stringify(change)).toBe(kit.geometry);
      expect(layers(change, i).look, JSON.stringify(change)).not.toBe(kit.look);
    }
  });

  it('checks the presentation pose too', () => {
    expect(APPEARANCE_POSES).toContain('present');
  });
});

describe('visor optics in both conversions', () => {
  it('the visor preset carries transmission and IOR to Cycles and Three.js, and says what Three.js drops', () => {
    const v = surfaceAssignment('equipment', { textured: false, preset: 'glass-visor@1.0.0' });
    const p = surfacePreset('equipment', undefined, 'glass-visor@1.0.0');
    expect(v.cycles['Transmission Weight']).toBe(p.transmission);
    expect(v.cycles.IOR).toBe(p.ior);
    expect(v.three.transmission).toBe(p.transmission);
    expect(v.three.ior).toBe(p.ior);
    expect(v.three.thickness).toBe(p.thickness);
    expect(v.three.dropped.join()).toMatch(/screen-space transmission/);
    // an opaque preset has none of it
    expect(threeSurface(surfacePreset('equipment')).transmission).toBeUndefined();
  });

  it('the thin-sheet visor (1.1.0) passes straight through in both, with no refraction and no shadow; 1.0.0 stays the default as it was', async () => {
    const v = surfaceAssignment('equipment', { textured: false, preset: 'glass-visor@1.1.0' });
    expect(v.cycles).toMatchObject({ Alpha: 0.06, Metallic: 1 });
    expect(v.cycles['Transmission Weight']).toBeUndefined();
    expect(v.three).toMatchObject({ alpha: 'blend', opacity: 0.06, dropped: [] });
    expect(v.three.transmission).toBeUndefined();
    expect(VISOR_DEFAULT_PRESET).toBe('glass-visor@1.0.0');
    const old = surfaceAssignment('equipment', { textured: false, preset: VISOR_DEFAULT_PRESET });
    expect(old.cycles.Alpha).toBeUndefined();
    expect(old.three).toMatchObject({ alpha: 'opaque' });
    expect(old.three.opacity).toBeUndefined();

    const THREE = await import('three');
    const { castsShadow, convertAppearanceMaterials } = await import('../src/engines/character/runtime/appearance-materials.js');
    const mesh = (preset: string) => {
      const m = new THREE.MeshStandardMaterial({ name: preset });
      m.userData = { fae_surface: preset, fae_class: 'equipment' };
      return new THREE.Mesh(new THREE.BoxGeometry(), m);
    };
    const root = new THREE.Group().add(mesh('glass-visor@1.1.0'), mesh('glass-visor@1.0.0'));
    convertAppearanceMaterials(root, { 'glass-visor@1.1.0': v.three, 'glass-visor@1.0.0': old.three });
    const [sheet, solid] = root.children as Array<InstanceType<typeof THREE.Mesh>>;
    expect(sheet!.material).toMatchObject({ opacity: 0.06, transparent: true, depthWrite: false, transmission: 0 });
    expect(solid!.material).toMatchObject({ opacity: 1, transparent: false, transmission: 0.25 });
    expect([castsShadow(sheet!), castsShadow(solid!)]).toEqual([false, true]);
  });
});

describe('equipment checks', () => {
  const req = appearanceRequest({ id: 'x', items: ['male_worksuit01'], equipment: [KIT[1]!] }, BODY);
  const base = (equipment: AppearanceResult['equipment']): AppearanceResult => ({
    version: APPEARANCE_VERSION,
    body: { geometryHash: 'abc', generatorVersion: '1.4.0', unchanged: true },
    items: {
      male_worksuit01: {
        kind: 'garment',
        layer: 'outer',
        vertices: 10,
        layerResolve: { before: { inside: 0, withinClearance: 0, maxDepthMm: 0 }, after: { inside: 0, withinClearance: 0, maxDepthMm: 0 }, moved: 0, maxMoveMm: 0 },
        coveredSkinVertices: 0,
        geometryHash: 'g',
      },
    },
    poses: {},
    sockets: {},
    equipment,
  });

  it('passes a part clear of everything where it was fitted, whatever posed contact is reported', () => {
    const c = appearanceChecks(req, base({ radio: { shape: 'box', poses: { bind: { penetrating: {} }, sit: { penetrating: { male_worksuit01: { vertices: 3, maxDepthMm: 4 } } } } } }));
    expect(c.filter((x) => x.id.startsWith('equipment.')).map((x) => [x.id, x.pass])).toEqual([
      ['equipment.radio.present', true],
      ['equipment.radio.bind.penetrating', true],
    ]);
  });

  it('fails a missing part and one inside a garment where it was fitted', () => {
    expect(appearanceChecks(req, base({ radio: { error: 'socket belt-left not found on the outermost surface' } })).find((x) => x.id === 'equipment.radio.present')!.pass).toBe(false);
    expect(appearanceChecks(req, base(undefined)).find((x) => x.id === 'equipment.radio.present')!.pass).toBe(false);
    const c = appearanceChecks(req, base({ radio: { shape: 'box', poses: { bind: { penetrating: { body: { vertices: 2, maxDepthMm: 1 } } } } } }));
    expect(c.find((x) => x.id === 'equipment.radio.bind.penetrating')).toMatchObject({ measured: 2, pass: false });
  });
});

describe('clothing status with the presentation pose', () => {
  it('counts a failure in `present` as a skinned-pose failure, not a fitting failure', () => {
    const s = clothingStatus([{ id: 'male_worksuit01.present.pokeThrough', pass: false }]);
    expect(s.status).toBe('limitation');
    expect(s.skinned).toEqual(['male_worksuit01.present.pokeThrough']);
  });
});

describe('belt sockets (Part V F4)', () => {
  it('sit at the back of the hip, out of the plane the hanging arm swings in', () => {
    for (const id of ['belt-left', 'belt-right']) {
      const s = SOCKETS.find((x) => x.id === id)!;
      const [x, y, z] = s.direction;
      const n = Math.hypot(x, y, z);
      // behind the side (towards +Y, the character faces -Y), about 45°: straight sideways the arm went through the
      // radio, towards the front the thigh did in sit
      expect(y / n).toBeGreaterThan(0.5);
      expect(Math.abs(x / n)).toBeGreaterThan(0.5);
      expect(Math.sign(x)).toBe(id === 'belt-left' ? 1 : -1);
    }
  });
});
