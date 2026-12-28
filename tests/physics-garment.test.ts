/**
 * Garment–body contact engine (Stage III Part II, global stage 4) on the synthetic reference case (tubes with known
 * defects): the fit against the body surface, layers, confined zones, hems, materials, measurements, QC and
 * determinism. Runs everywhere: it needs no character data.
 */
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import {
  BODY_REGIONS,
  BodyCollisionSchema,
  BodySurface,
  C5_FRACTION_LIMIT,
  DEFAULT_BODY_COLLISION,
  FootContactSchema,
  GARMENT_MATERIALS,
  GARMENT_QC_THRESHOLDS,
  GarmentFit,
  GarmentSchema,
  LAYER_CLASSES,
  LayerRelationSchema,
  MeshBvh,
  QC_THRESHOLDS,
  RegionParamsSchema,
  SYNTHETIC,
  applyBinding,
  bindMesh,
  bodyRegions,
  buildDressedSystem,
  c5Checks,
  garmentMaterial,
  garmentMaterialIssues,
  garmentQc,
  garmentQcSummary,
  hashNumbers,
  measurePose,
  regionOfBone,
  regionParams,
  resolveLayers,
  solveDressedPose,
  syntheticDressed,
  toMesh,
  toRenderer,
  type DressedPoses,
  type FitOptions,
} from '../src/engines/physics/index.js';

const one = syntheticDressed({ layers: false, arm: false });
const full = syntheticDressed();
const check = (list: ReturnType<typeof c5Checks>, id: string) => list.find((c) => c.id === id)!;
/** values as plain numbers (−0 as 0) */
const nums = (a: ArrayLike<number>) => Array.from(a, (v) => v + 0);
/** signed distance of every vertex of `positions` to a mesh; negative: inside */
const signed = (d: DressedPoses, pose: string, positions: ArrayLike<number>) => {
  const bvh = new MeshBvh(toMesh(d.body.tris, d.body.positions[pose]));
  const out: number[] = [];
  for (let i = 0; i < positions.length; i += 3) out.push(bvh.nearest(positions[i], positions[i + 1], positions[i + 2], 0.1)!.signed);
  return out;
};

describe('contracts', () => {
  it('names the anatomical regions the brief lists, each with parameters of its own', () => {
    for (const r of ['chest', 'abdomen', 'back', 'pelvis', 'hips', 'shoulders', 'upperArms', 'forearms', 'elbows', 'wrists', 'neck', 'head', 'thighs', 'knees', 'calves', 'ankles', 'feet'])
      expect(BODY_REGIONS).toContain(r);
    const spec = BodyCollisionSchema.parse({ ...DEFAULT_BODY_COLLISION, regions: { wrists: { skinOffsetM: 0.002 } } });
    expect(regionParams(spec, 'wrists').skinOffsetM).toBe(0.002);
    expect(regionParams(spec, 'chest').skinOffsetM).not.toBe(0.002);
  });

  it('keeps penetration tolerance, margin, thickness, contact offset and render separation apart', () => {
    const spec = BodyCollisionSchema.parse(DEFAULT_BODY_COLLISION);
    const p = regionParams(spec, 'chest');
    // contact offset (skin offset), render separation, deepest penetration resolved: per region; collision margin: of the body
    for (const k of ['skinOffsetM', 'renderSeparationM', 'maxDepthM'] as const) expect(typeof p[k]).toBe('number');
    expect(spec.marginM).toBeGreaterThan(p.skinOffsetM);
    // thickness belongs to the material of a garment, the penetration tolerance to the measurement
    expect(garmentMaterial('cotton')!.thicknessM).toBeGreaterThan(0);
    expect(one.pokeTolerance).toBe(0.002);
    expect(regionParams(spec, 'wrists').intentionalContact).toBe(true);
    expect(p.intentionalContact).toBe(false);
  });

  // Each of these fields was in contract 1 and no code read it: a caller that set one got the default back without a word
  it.each([
    ['body region', RegionParamsSchema, {}, { friction: 0.4 }],
    ['body', BodyCollisionSchema, {}, { regions: { wrists: { friction: 0.4 } } }],
    ['garment', GarmentSchema, { id: 'g', layer: 'shirt', material: 'cotton' }, { kind: 'shoes' }],
    ['garment', GarmentSchema, { id: 'g', layer: 'shirt', material: 'cotton' }, { clearanceM: 0.003 }],
    ['garment', GarmentSchema, { id: 'g', layer: 'shirt', material: 'cotton' }, { selfCollision: false }],
    ['garment', GarmentSchema, { id: 'g', layer: 'shirt', material: 'cotton' }, { meshes: { simulation: { positions: [0, 0, 0], tris: [] } } }],
    ['garment', GarmentSchema, { id: 'g', layer: 'shirt', material: 'cotton' }, { simulation: 'kinematic' }],
    ['layer relation', LayerRelationSchema, { inner: 'a', outer: 'b' }, { friction: 0.4 }],
    ['foot contact', FootContactSchema, {}, { release: { pullFraction: 0.2 } }],
  ])('refuses a field that nothing reads: %s %#', (_name, schema: ZodType, good: object, more: object) => {
    expect(schema.safeParse(good).success).toBe(true);
    expect(schema.safeParse({ ...good, ...more }).success).toBe(false);
  });

  it('maps bones to regions deterministically', () => {
    expect(regionOfBone('spine02')).toBe('chest');
    expect(regionOfBone('upperarm02.L')).toBe('upperArms');
    expect(regionOfBone('lowerleg01.R')).toBe('calves');
    const a = bodyRegions(one.body.dom, one.body.positions.bind, one.body.tris.flat());
    const b = bodyRegions(one.body.dom, one.body.positions.bind, one.body.tris.flat());
    expect(Array.from(a.region)).toEqual(Array.from(b.region));
  });

  it('has the eight fabric presets with every physical value and labels what is approximate', () => {
    for (const id of ['cotton', 'denim', 'wool', 'polyester', 'nylon', 'leather', 'technical', 'stretch']) {
      const m = garmentMaterial(id)!;
      expect(m, id).toBeTruthy();
      for (const k of ['arealDensityKgM2', 'shearNPerM', 'bendNm', 'dampingRatio', 'thicknessM', 'friction'] as const) expect(m[k], `${id}.${k}`).toBeGreaterThan(0);
      expect(Math.min(...m.stretchNPerM), `${id}.stretchNPerM`).toBeGreaterThan(0);
      expect(m.basis, `${id} says its values are an approximation`).toMatch(/calibrated approximation/);
    }
    expect(garmentMaterialIssues()).toEqual([]);
    expect(GARMENT_MATERIALS).toHaveLength(8);
  });
});

describe('body surface', () => {
  it('measures signed distance to the posed skin and follows a pose without being rebuilt', () => {
    const s = new BodySurface(one.body.tris.flat(), one.body.positions.bind);
    const R = SYNTHETIC.torsoRadiusM;
    const out = s.signed(0, -(R + 0.01), 1.2, 0.05)!;
    expect(out.signed).toBeGreaterThan(0.009);
    expect(out.signed).toBeLessThan(0.0105);
    expect(s.signed(0, -(R - 0.01), 1.2, 0.05)!.signed).toBeLessThan(-0.009);
    expect(s.signed(0, -(R + 0.004), 1.2, 0.05)!.signed).toBeGreaterThan(0);
    s.update(one.body.positions.bulge);
    // the same point is now inside the swollen skin
    expect(s.signed(0, -(R + 0.004), 1.2, 0.05)!.signed).toBeLessThan(0);
  });

  // Regression: the area-weighted sum was used as it is, about 2π long, so every cosine measured with it was that much
  // too large and the thresholds of the fit meant other angles than they said
  it('has vertex normals of length one', () => {
    const s = new BodySurface(one.body.tris.flat(), one.body.positions.bulge);
    for (let v = 0; v < s.vertexNormals.length; v += 3) expect(Math.hypot(s.vertexNormals[v], s.vertexNormals[v + 1], s.vertexNormals[v + 2])).toBeCloseTo(1, 9);
  });

  // Regression (Graphify review of pull request 1): a triangle exactly `maxDistance` away was not found. The search
  // keeps a box at the limit, but the first triangle there lost the tie-break against "no triangle yet" (index -1).
  it('finds a triangle exactly maxDistance away, the lower index of two such, and none beyond the limit', () => {
    // two triangles that share the vertex (1, 0, 0), the point of both nearest to the origin, one metre away
    const bvh = new MeshBvh(
      toMesh(
        [
          [0, 1, 2],
          [0, 3, 4],
        ],
        [1, 0, 0, 2, 1, 0, 2, 0, 1, 2, -1, 0, 2, 0, -1],
      ),
    );
    expect(bvh.nearest(0, 0, 0)).toMatchObject({ tri: 0, distance: 1, point: [1, 0, 0] });
    expect(bvh.nearest(0, 0, 0, 1)).toMatchObject({ tri: 0, distance: 1, point: [1, 0, 0] });
    expect(bvh.nearest(0, 0, 0, 1, (t) => t === 1)).toMatchObject({ tri: 1, distance: 1 });
    expect(bvh.nearest(0, 0, 0, 0.999)).toBeNull();
  });
});

describe('body–cloth collision', () => {
  const sys = buildDressedSystem(one);

  it('reproduces the defect: the swollen torso stands through the shirt beyond the C5 gate', () => {
    const before = c5Checks(measurePose(one, 'bulge'));
    const c = check(before, 'shirt.bulge.pokeThrough');
    expect(c.limit).toBe(C5_FRACTION_LIMIT);
    expect(c.measured).toBeGreaterThan(C5_FRACTION_LIMIT);
    expect(c.pass).toBe(false);
  });

  it('removes it: no covered skin through the cloth, no particle under its contact offset', () => {
    const r = solveDressedPose(one, sys, 'bulge');
    expect(check(r.c5After, 'shirt.bulge.pokeThrough').measured).toBe(0);
    const g = r.stats.garments.shirt;
    expect(g.insideBefore).toBeGreaterThan(20);
    expect(g.maxDepthBeforeM).toBeGreaterThan(0.004);
    expect(g.insideAfter).toBe(0);
    expect(g.converged && g.settled).toBe(true);
    // thickness-aware: the cloth's middle surface is off the skin by at least the skin offset and half its thickness
    const need = regionParams(BodyCollisionSchema.parse(DEFAULT_BODY_COLLISION), 'pelvis').skinOffsetM + garmentMaterial('cotton')!.thicknessM / 2;
    expect(Math.min(...signed(one, 'bulge', r.positions.shirt))).toBeGreaterThan(need - 1e-4);
  });

  it('leaves a pose with nothing to correct exactly as it was skinned', () => {
    const r = solveDressedPose(one, sys, 'still');
    expect(r.stats.garments.shirt.movedParticles).toBe(0);
    expect(nums(r.positions.shirt)).toEqual(nums(one.items.shirt.positions.still));
    expect(r.stats.contacts).toBe(0);
  });

  it('releases a contact: after the bulge the next pose is the skinned shape again (no hysteresis)', () => {
    solveDressedPose(one, sys, 'bulge');
    const r = solveDressedPose(one, sys, 'still');
    expect(nums(r.positions.shirt)).toEqual(nums(one.items.shirt.positions.still));
  });

  it('keeps the hems stable: a border particle moves no further than the cloth beside it', () => {
    const r = solveDressedPose(one, sys, 'bulge');
    const P = r.positions.shirt;
    const T = one.items.shirt.positions.bulge;
    const disp = (v: number) => Math.hypot(P[v * 3] - T[v * 3], P[v * 3 + 1] - T[v * 3 + 1], P[v * 3 + 2] - T[v * 3 + 2]);
    const n = P.length / 3;
    const seg = 32;
    const border = [...Array(seg).keys(), ...Array.from({ length: seg }, (_, j) => n - seg + j)];
    const inner = Array.from({ length: n }, (_, v) => v).filter((v) => !border.includes(v));
    expect(Math.max(...border.map(disp))).toBeLessThanOrEqual(Math.max(...inner.map(disp)));
    expect(r.stats.garments.shirt.maxDisplacementM).toBeLessThan(0.008);
  });

  it('does not tunnel: a bulge several times the cloth offset is still resolved, up to the garment’s largest distance', () => {
    const big = syntheticDressed({ layers: false, arm: false, bulgeM: 0.03 });
    const r = solveDressedPose(big, buildDressedSystem(big), 'bulge');
    expect(r.stats.garments.shirt.maxDepthBeforeM).toBeGreaterThan(0.02);
    expect(r.stats.garments.shirt.insideAfter).toBe(0);
    expect(check(r.c5After, 'shirt.bulge.pokeThrough').measured).toBe(0);
    // and a bulge beyond the largest distance is cut there and reported, not hidden
    const cut = solveDressedPose(big, buildDressedSystem(big, { maxDistanceM: { shirt: 0.01 } }), 'bulge');
    expect(cut.stats.garments.shirt.cutAtMaxDistance).toBeGreaterThan(0);
    expect(cut.stats.garments.shirt.insideAfter).toBeGreaterThan(0);
  });

  it('gives every contact a location, region, depth before and after, normal and garment', () => {
    const r = solveDressedPose(one, buildDressedSystem(one), 'bulge');
    expect(r.diagnostics.length).toBeGreaterThan(20);
    // Regression: a particle raised with a face that skin stood through was called a layer contact, in a character with one
    // garment too. Such a particle was itself clear of the skin (depth 0 before)
    expect(new Set(r.diagnostics.map((d) => d.kind))).toEqual(new Set(['body-garment']));
    expect(r.diagnostics.some((d) => d.depthBeforeM === 0)).toBe(true);
    for (const d of r.diagnostics.filter((x) => x.depthBeforeM > 0).slice(0, 10)) {
      expect(d.garment).toBe('shirt');
      expect(BODY_REGIONS).toContain(d.bodyRegion);
      expect(d.durationSteps).toBe(1);
      expect(d.position).toHaveLength(3);
      expect(d.normal).toHaveLength(3);
      expect(Math.hypot(...d.normal)).toBeCloseTo(1, 3);
      expect(d.depthBeforeM).toBeGreaterThan(0);
      expect(d.depthAfterM).toBeLessThanOrEqual(0.0001);
      expect(typeof d.exceedsTolerance).toBe('boolean');
      expect(typeof d.intentional).toBe('boolean');
    }
  });

  it('counts how long a contact persists over consecutive solves and starts again after a release', () => {
    const fresh = buildDressedSystem(one);
    const steps = (pose: string) => Math.max(0, ...solveDressedPose(one, fresh, pose).diagnostics.map((d) => d.durationSteps));
    expect(steps('bulge')).toBe(1);
    expect(steps('bulge')).toBe(2);
    expect(steps('bulge')).toBe(3);
    expect(steps('still')).toBe(0);
    expect(steps('bulge')).toBe(1);
  });

  it('is repeatable: the same input twice gives the same positions bit for bit, in a new solver too', () => {
    const a = solveDressedPose(one, sys, 'bulge');
    const b = solveDressedPose(one, sys, 'bulge');
    const c = solveDressedPose(one, buildDressedSystem(one), 'bulge');
    expect(Array.from(b.positions.shirt)).toEqual(Array.from(a.positions.shirt));
    expect(Array.from(c.positions.shirt)).toEqual(Array.from(a.positions.shirt));
  });

  it('ends in the recorded state: another fit, contract default or arithmetic shows here', () => {
    // recorded on x64 Linux; no other CPU architecture has been measured (as in tests/physics-sim.test.ts)
    const p = solveDressedPose(full, buildDressedSystem(full), 'bulge').positions;
    expect(Object.fromEntries(Object.entries(p).map(([id, x]) => [id, hashNumbers(x)]))).toEqual({ shirt: '9dafbbb33f73387834716479', jacket: 'a56222ba5a54cc7a1bbad883' });
  });

  it('a stiffer fabric spreads a correction over more of the cloth than a soft one', () => {
    const moved = (material: string) => solveDressedPose(one, buildDressedSystem(one, { materials: { shirt: material } }), 'bulge').stats.garments.shirt.movedParticles;
    expect(moved('leather')).toBeGreaterThan(moved('stretch'));
  });
});

describe('layers', () => {
  it('orders garments by explicit relations and by class, never by where the meshes are', () => {
    const plan = resolveLayers(
      [
        { id: 'coat', layer: 'coat' },
        { id: 'tee', layer: 't-shirt' },
        { id: 'jumper', layer: 'sweater' },
      ],
      [],
    );
    expect(plan.order).toEqual(['tee', 'jumper', 'coat']);
    expect(plan.issues).toEqual([]);
    // an explicit relation wins over the classes and is reported as going against them
    const flipped = resolveLayers(
      [
        { id: 'tee', layer: 't-shirt' },
        { id: 'jumper', layer: 'sweater' },
      ],
      [{ inner: 'jumper', outer: 'tee' }],
    );
    expect(flipped.order).toEqual(['jumper', 'tee']);
    expect(flipped.issues.map((i) => i.kind)).toEqual(['class-contradiction']);
  });

  it('refuses to guess: two garments of one class with no relation, a cycle, an unknown garment', () => {
    const same = resolveLayers(
      [
        { id: 'a', layer: 'shirt' },
        { id: 'b', layer: 'shirt' },
      ],
      [],
    );
    expect(same.issues.map((i) => i.kind)).toEqual(['ambiguous-order']);
    const cyc = resolveLayers(
      [
        { id: 'a', layer: 'shirt' },
        { id: 'b', layer: 'jacket' },
      ],
      [
        { inner: 'a', outer: 'b' },
        { inner: 'b', outer: 'a' },
      ],
    );
    expect(cyc.issues.some((i) => i.kind === 'cycle')).toBe(true);
    expect(resolveLayers([{ id: 'a', layer: 'shirt' }], [{ inner: 'a', outer: 'ghost' }]).issues.map((i) => i.kind)).toEqual(['unknown-garment']);
    for (const c of ['base', 'underwear', 'shirt', 't-shirt', 'sweater', 'jacket', 'coat', 'trousers', 'outer-protective', 'accessory']) expect(LAYER_CLASSES).toContain(c);
  });

  const sys = buildDressedSystem(full);

  it('takes the order of the dressed character from its stated relations', () => {
    expect(sys.layerOrder).toEqual(['shirt', 'jacket']);
    expect(sys.relations.map((r) => `${r.inner}<${r.outer}:${r.source}`)).toEqual(['shirt<jacket:explicit']);
  });

  it('reproduces the defect: the shirt stands through the jacket beyond the gate', () => {
    const c = check(c5Checks(measurePose(full, 'bulge')), 'shirt.under.jacket.bulge');
    expect(c.measured).toBeGreaterThan(C5_FRACTION_LIMIT);
  });

  it('removes it: the jacket is raised over the shirt and the shirt over the skin', () => {
    const r = solveDressedPose(full, sys, 'bulge');
    expect(check(r.c5After, 'shirt.under.jacket.bulge').measured).toBe(0);
    expect(check(r.c5After, 'shirt.bulge.pokeThrough').measured).toBe(0);
    expect(check(r.c5After, 'jacket.bulge.pokeThrough').measured).toBe(0);
    expect(r.stats.garments.jacket.raisedByLayer).toBeGreaterThan(0);
    // a layer contact is one with another garment: a shirt particle raised with a face over the skin is none
    const layer = (id: string) => r.diagnostics.filter((d) => d.kind === 'layer' && d.garment === id).length;
    expect(layer('jacket')).toBeGreaterThan(0);
    expect(layer('shirt')).toBeLessThanOrEqual(r.stats.garments.shirt.raisedByLayer);
    // every shirt vertex the jacket covers is under the jacket
    const jacket = new MeshBvh({ positions: r.positions.jacket, tris: Uint32Array.from(full.items.jacket.tris.flat()) });
    const S = r.positions.shirt;
    let through = 0;
    for (const v of full.items.jacket.coverItems.shirt) {
      const q = jacket.nearest(S[v * 3], S[v * 3 + 1], S[v * 3 + 2], 0.04);
      if (q && q.lateral <= full.coverLateral && q.signed > full.pokeTolerance) through++;
    }
    expect(through).toBe(0);
  });

  it('where an arm leaves less room than the cloth needs, the cloth stays out of both and the zone is reported', () => {
    const r = solveDressedPose(full, sys, 'squeeze');
    expect(r.stats.garments.shirt.gapLimited + r.stats.garments.jacket.gapLimited).toBeGreaterThan(0);
    // no garment particle inside the arm or the torso
    for (const id of ['shirt', 'jacket']) expect(Math.min(...signed(full, 'squeeze', r.positions[id])), id).toBeGreaterThan(-QC_THRESHOLDS.clothPenetration);
    // away from the arm nothing is held: no false contact between neighbouring faces of one sheet
    const alone = solveDressedPose(one, buildDressedSystem(one), 'still');
    expect(alone.stats.garments.shirt.gapLimited).toBe(0);
    expect(alone.stats.contacts).toBe(0);
  });

  it('the collision margin and the swept test of the body contract are inputs of the solve', () => {
    const solve = (collision: object) => {
      const sys = buildDressedSystem(full, { collision });
      const r = solveDressedPose(full, sys, 'squeeze');
      return { limited: r.stats.garments.shirt.gapLimited + r.stats.garments.jacket.gapLimited, fingerprint: sys.fingerprint };
    };
    const base = solve({});
    expect(base.limited).toBeGreaterThan(0);
    // without the swept test no particle's line of travel is tested against the arm ahead: no gap bound at all
    expect(solve({ swept: false }).limited).toBe(0);
    // the arm lies 3 mm off the torso at its nearest and curves away: a 5 mm margin finds only the nearest of it, and
    // past the default 30 mm there is nothing more that limits a garment 9 mm off the skin
    expect(solve({ marginM: 0.005 }).limited).toBeGreaterThan(0);
    expect(solve({ marginM: 0.005 }).limited).toBeLessThan(base.limited);
    expect(solve({ marginM: 0.06 }).limited).toBe(base.limited);
    // and every change is another input: another fingerprint
    const prints = [{}, { swept: false }, { marginM: 0.005 }, { marginM: 0.06 }].map((c) => solve(c).fingerprint);
    expect(new Set(prints).size).toBe(4);
  });

  it('a collar-like edge and a cuff-like edge: the open ends of both layers end up in order', () => {
    const r = solveDressedPose(full, sys, 'bulge');
    const top = (id: string) => {
      const P = r.positions[id];
      const zMax = Math.max(...Array.from({ length: P.length / 3 }, (_, v) => P[v * 3 + 2]));
      return Array.from({ length: P.length / 3 }, (_, v) => v)
        .filter((v) => P[v * 3 + 2] > zMax - 1e-6)
        .map((v) => Math.hypot(P[v * 3], P[v * 3 + 1]));
    };
    // the jacket's upper edge is outside the skin and the shirt's upper edge is too
    expect(Math.min(...top('jacket'))).toBeGreaterThan(SYNTHETIC.torsoRadiusM);
    expect(Math.min(...top('shirt'))).toBeGreaterThan(SYNTHETIC.torsoRadiusM);
  });
});

describe('the options of a layer relation and of a body region', () => {
  // `full` in the pose `bulge`: the shirt is pushed out through the jacket at the back, around z = 1.2 m, where the
  // region pelvis ends and the region back begins; the shirt itself lies 4 mm above the skin there
  const solve = (d: DressedPoses, o: Parameters<typeof buildDressedSystem>[1] = {}) => solveDressedPose(d, buildDressedSystem(d, o), 'bulge');
  const related = (more: object) => solve(full, { relations: [{ inner: 'shirt', outer: 'jacket', ...more }] });
  /** largest displacement of a garment at the back, m */
  const moved = (r: ReturnType<typeof solve>, id: string) => {
    const [P, T] = [r.positions[id], full.items[id].positions.bulge];
    let far = 0;
    for (let i = 0; i < P.length; i += 3) if (T[i + 1] > 0.1) far = Math.max(far, Math.hypot(P[i] - T[i], P[i + 1] - T[i + 1], P[i + 2] - T[i + 2]));
    return far;
  };
  /** covered vertices of `inner` that are outside `outer` by more than the tolerance, over and up to z = 1.2 m, and the signed distance of the outermost one */
  const through = (r: ReturnType<typeof solve>, d = full, inner = 'shirt', outer = 'jacket') => {
    const bvh = new MeshBvh({ positions: r.positions[outer], tris: Uint32Array.from(d.items[outer].tris.flat()) });
    const S = r.positions[inner];
    const out = { above: 0, below: 0, nearest: -Infinity };
    for (const v of d.items[outer].coverItems[inner]) {
      const q = bvh.nearest(S[v * 3], S[v * 3 + 1], S[v * 3 + 2], 0.04)!;
      if (q.lateral > d.coverLateral) continue;
      out.nearest = Math.max(out.nearest, q.signed);
      if (q.signed > d.pokeTolerance) out[S[v * 3 + 2] > 1.21 ? 'above' : 'below']++;
    }
    return out;
  };
  const layer = (r: ReturnType<typeof solve>) => check(r.c5After, 'shirt.under.jacket.bulge');

  it('priority: the layer that yields is the one that moves, and shared moves both', () => {
    const outer = related({ priority: 'outer-yields' });
    const inner = related({ priority: 'inner-yields' });
    const shared = related({ priority: 'shared' });
    for (const r of [outer, inner, shared]) expect(layer(r).measured).toBe(0);
    // the overlap is about 4 mm: with outer-yields the jacket takes all of it, with inner-yields the shirt has the room to
    expect(moved(outer, 'jacket')).toBeGreaterThan(0.002);
    expect(moved(outer, 'shirt')).toBeLessThan(0.0005);
    expect(moved(inner, 'shirt')).toBeGreaterThan(0.002);
    expect(moved(inner, 'jacket')).toBeLessThan(0.0005);
    expect(moved(shared, 'shirt')).toBeGreaterThan(0.001);
    expect(moved(shared, 'jacket')).toBeGreaterThan(0.001);
    expect(moved(shared, 'jacket')).toBeLessThan(moved(outer, 'jacket'));
  });

  it('collide false: the two pass through each other, and the check says so', () => {
    const r = related({ collide: false });
    expect(r.stats.garments.jacket.raisedByLayer).toBe(0);
    expect(layer(r).measured).toBe(check(r.c5Before, 'shirt.under.jacket.bulge').measured);
    expect(layer(r).pass).toBe(false);
  });

  it('regions: the relation holds where it is stated, and only there', () => {
    // pushed further than in the other tests, so that the half that is corrected does not carry the other with it
    const far = syntheticDressed({ layerPushM: 0.02 });
    const at = (more: object) => through(solve(far, { relations: [{ inner: 'shirt', outer: 'jacket', ...more }] }), far);
    const all = at({ collide: false });
    expect(all.above).toBeGreaterThan(0);
    expect(all.below).toBeGreaterThan(0);
    const upper = at({ regions: ['back'] });
    expect(upper.above).toBe(0);
    expect(upper.below).toBeGreaterThan(0);
    const lower = at({ regions: ['pelvis'] });
    expect(lower.below).toBe(0);
    expect(lower.above).toBeGreaterThan(0);
  });

  it('gapM: the layers keep the stated room between them', () => {
    const close = through(related({})).nearest;
    const wide = through(related({ gapM: 0.003 })).nearest;
    // negative: under the jacket. Without a gap the layers stand their two half thicknesses apart (0.5 mm here)
    expect(close).toBeLessThan(0);
    expect(close).toBeGreaterThan(-0.001);
    expect(wide).toBeLessThan(-0.003);
    expect(wide).toBeGreaterThan(-0.004);
  });

  /** a sheet over a triangle; a face `over` it lies 0.3 mm too low there, and only its far corner, with `weight` at the overlap, is free to lift it */
  const farCorner = (weight: number, options?: Partial<FitOptions>) => {
    const n = 24;
    const skin: number[] = [];
    const tris: number[] = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) skin.push(i * 0.005 - 0.02, j * 0.005 - 0.02, 0);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        tris.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
      }
    }
    const material = garmentMaterial('cotton')!;
    const gapM = 0.004;
    const triangle = (id: string, xy: [number, number][], z: number, pinned?: number[]) => ({
      id,
      simulation: 'cloth' as const,
      material,
      tris: Uint32Array.of(0, 1, 2),
      bind: Float64Array.from(xy.flatMap(([x, y]) => [x, y, z])),
      maxDistanceM: 0.05,
      pinned,
    });
    const inner = triangle(
      'inner',
      [
        [0.04, weight * 0.08],
        [0.035, -0.01],
        [0.045, -0.01],
      ],
      0.004,
    );
    const outer = triangle(
      'outer',
      [
        [0, 0],
        [0.08, 0],
        [0.04, 0.08],
      ],
      0.004 + material.thicknessM + gapM - 0.0003,
      [1, 1, 0],
    );
    const fit = new GarmentFit({
      body: { tris: Uint32Array.from(tris), bind: Float64Array.from(skin) },
      collision: BodyCollisionSchema.parse({}),
      garments: [inner, outer],
      relations: [LayerRelationSchema.parse({ inner: 'inner', outer: 'outer', gapM })],
      order: ['inner', 'outer'],
      options,
    });
    return { fit, skin, inner: inner.bind, outer: outer.bind };
  };

  // Regression (motions of e2e-02): single poses were still 0.104 mm (at 24 rounds) and 0.136 mm (at 48, a frame of the
  // motion engine) from settled when their rounds ran out, which failed G02 in the seven frames each decides. Every round
  // takes the weight of what is missing, until a round corrects less than 0.1 mm or the corner is at its cap (9.5 mm: the
  // second one, as in that frame)
  it.each([
    [0.03, 38],
    [0.0175, 54],
  ])('a face that only a corner far from the overlap can lift, with %s of the weight, is lifted until it settles', (weight, expected) => {
    const { fit, skin, inner, outer } = farCorner(weight);
    const { settled, rounds, lastCorrectionM } = fit.solve(skin, { inner, outer }).stats.garments.outer;
    expect(settled).toBe(true);
    expect(rounds).toBe(expected);
    expect(lastCorrectionM).toBeLessThan(1e-4);
  });

  it('a frame that has not settled says by how much, whichever pose of its blend it is', () => {
    // Regression: four of the seven frames failed G02 with "last 0.00 mm" or less than the tolerance, the number of their own pose
    const { fit, skin, inner, outer } = farCorner(0.03, { maxRounds: 10 });
    const clear = outer.map((v, i) => (i % 3 === 2 ? v + 0.001 : v));
    const solve = fit.motion({ first: 0, last: 2, at: (f) => ({ body: skin, targets: { inner, outer: f === 1 ? outer : clear }, colliders: [] }) });
    for (const f of [0, 1, 2]) {
      const { settled, lastCorrectionM } = solve(f).stats.garments.outer;
      expect(settled).toBe(false);
      expect(lastCorrectionM).toBeGreaterThan(1e-4);
    }
  });

  describe('the skin a particle lies over, between a flat trunk and a bar that passes over it', () => {
    /** 8 round, 24 mm thick, along y; its axis `cx`, `cz` */
    const bar = (cx: number, cz = 0.016) => Array.from({ length: 32 }, (_, v) => [cx + 0.012 * Math.cos((v * Math.PI) / 8), v < 16 ? -0.06 : 0.06, cz + 0.012 * Math.sin((v * Math.PI) / 8)]).flat();
    const trunk = Array.from({ length: 49 }, (_, v) => [((v % 7) - 3) * 0.02, (Math.floor(v / 7) - 3) * 0.02, 0]).flat();
    const tris: number[] = [];
    for (let v = 0; v < 42; v++) if (v % 7 < 6) tris.push(v, v + 1, v + 8, v, v + 8, v + 7);
    for (let v = 49; v < 65; v++) {
      const next = v === 64 ? 49 : v + 1;
      tris.push(v, v + 16, next, next, v + 16, next + 16);
    }
    /** a small patch of cloth, 18 mm over the trunk at `x` */
    const patch = (x: number) => Float64Array.of(x - 0.001, -0.001, 0.018, x + 0.001, -0.001, 0.018, x, 0.001, 0.018);
    const tri = patch(0);
    /** the patch put at `x`, solved with the bar at each place it goes through; the regions of the flat part and of the bar */
    const solve = (
      bars: number[][],
      x = 0,
      parts: [string, number][] = [
        ['chest', 0],
        ['upperArms', 1],
      ],
    ) => {
      const [flat, round] = parts.map(([name, side]) => ({ region: BODY_REGIONS.indexOf(name as (typeof BODY_REGIONS)[number]), side }));
      const of = (what: 'region' | 'side') => Uint8Array.from({ length: 81 }, (_, v) => (v < 49 ? flat : round)[what]);
      const fit = new GarmentFit({
        body: { tris: Uint32Array.from(tris), bind: Float64Array.from([...trunk, ...bar(0.045)]), regions: { region: of('region'), side: of('side'), counts: {} as never } },
        collision: BodyCollisionSchema.parse({}),
        garments: [{ id: 'patch', simulation: 'cloth', material: garmentMaterial('cotton')!, tris: Uint32Array.of(0, 1, 2), bind: tri, maxDistanceM: 0.05 }],
        relations: [],
        order: ['patch'],
      });
      return bars.map((at) => fit.solve(Float64Array.from([...trunk, ...at]), { patch: patch(x) }).positions.patch);
    };
    const through = Array.from({ length: 17 }, (_, i) => bar((8 - i) / 1000));

    // Regression (review of the motion solve, a particle of the armpit of e2e-03): the nearest skin that could be its own was
    // that of the arm, so it left the arm by the nearest side, and by the other side once the arm had moved on by a
    // millimetre. Here the bar passes sideways through the patch, and leaves 4 mm under it
    it.each<[string, [string, number][]]>([
      [
        'an arm over the trunk',
        [
          ['chest', 0],
          ['upperArms', 1],
        ],
      ],
      [
        'a leg over the trunk',
        [
          ['hips', 0],
          ['thighs', 2],
        ],
      ],
      [
        'the left arm over the right one',
        [
          ['forearms', 2],
          ['forearms', 1],
        ],
      ],
      [
        'the right leg over the left one',
        [
          ['calves', 1],
          ['calves', 2],
        ],
      ],
      [
        'an arm over a leg',
        [
          ['thighs', 1],
          ['forearms', 1],
        ],
      ],
    ])('cloth that another part of the body has gone through stays on its own side of it, whichever side is nearer: %s', (_, parts) => {
      solve(through, 0, parts).forEach((at, k) => {
        for (let i = 0; i < 9; i += 3) {
          const where = `${8 - k} mm`;
          expect(Math.hypot(at[i] - tri[i], at[i + 1] - tri[i + 1]), where).toBeLessThan(1e-9);
          expect(at[i + 2], where).toBeGreaterThan(0);
          // under the bar: 4 mm at its lowest, 9.5 mm at the particle furthest from there
          expect(at[i + 2], where).toBeLessThan(0.0095 / 2);
        }
      });
    });

    it('within one limb the nearest skin stays its own: cloth leaves it by the nearest side', () => {
      // the joints of one arm, and the trunk with the hips: a fold of one part, not another one that has come through
      const near = (parts: [string, number][]) => solve([bar(0, 0.0065)], 0, parts)[0][8];
      expect(
        near([
          ['upperArms', 1],
          ['forearms', 1],
        ]),
      ).toBeGreaterThan(0.018);
      expect(
        near([
          ['chest', 0],
          ['hips', 0],
        ]),
      ).toBeGreaterThan(0.018);
      expect(
        near([
          ['chest', 0],
          ['forearms', 1],
        ]),
      ).toBeLessThan(0.001);
    });

    it('beside an arm that has not come through it, cloth keeps to the skin of that arm', () => {
      // 0.1 to 1.3 mm off the upper side of the bar, 60 degrees over its middle, with the bar between it and the trunk
      const [a, r] = [Math.PI / 3, 0.0125];
      const [at] = solve([bar(-r * Math.cos(a), 0.018 - r * Math.sin(a))]);
      for (let i = 0; i < 9; i++) expect(Math.abs(at[i] - tri[i])).toBeLessThan(0.002);
    });

    it('where the trunk ends beside a particle and not under it, cloth leaves the arm by the nearest side', () => {
      // 40 mm past the border of the trunk: its nearest skin there is no floor under the particle
      const x = 0.1;
      const [at] = solve([bar(x, 0.0085)], x);
      for (let i = 2; i < 9; i += 3) expect(at[i]).toBeGreaterThan(0.0205);
    });
  });

  it('a masked region is left alone: its skin stands through the shirt as before, and the check says so', () => {
    // the bulge at the front is centred on the same height; a high one, so that the cloth raised over the lower half of it
    // does not carry the upper half with it
    const high = syntheticDressed({ layers: false, arm: false, bulgeM: 0.016 });
    const poke = (r: ReturnType<typeof solve>) => {
      const bvh = new MeshBvh({ positions: r.positions.shirt, tris: Uint32Array.from(high.items.shirt.tris.flat()) });
      const P = high.body.positions.bulge;
      const out = { chest: 0, pelvis: 0 };
      for (const v of high.items.shirt.cover) if (bvh.nearest(P[v * 3], P[v * 3 + 1], P[v * 3 + 2], 0.04)!.signed > high.pokeTolerance) out[P[v * 3 + 2] > 1.2 ? 'chest' : 'pelvis']++;
      return out;
    };
    expect(poke(solve(high))).toEqual({ chest: 0, pelvis: 0 });
    const r = solve(high, { collision: { ...DEFAULT_BODY_COLLISION, regions: { ...DEFAULT_BODY_COLLISION.regions, chest: { enabled: false } } } });
    const masked = poke(r);
    expect(masked.pelvis).toBe(0);
    // 63 as skinned; the cloth is one sheet, so the half that is corrected lifts part of it clear
    expect(masked.chest).toBeGreaterThan(10);
    expect(check(r.c5After, 'shirt.bulge.pokeThrough').measured).toBeGreaterThan(0.01);
    expect(r.diagnostics.some((x) => x.unresolved === 'masked' && x.bodyRegion === 'chest')).toBe(true);
  });

  it('three layers: a coat over the jacket over the shirt, each over the one below it', () => {
    // the jacket's own shape 4 mm further out, less than the shirt is pushed
    const wider = (P: number[]) => P.map((v, k) => (k % 3 === 2 ? v : v * (1 + 0.004 / Math.hypot(P[k - (k % 3)], P[k - (k % 3) + 1]))));
    const jacket = full.items.jacket;
    const three: DressedPoses = {
      ...full,
      items: {
        ...full.items,
        coat: {
          ...jacket,
          under: ['shirt', 'jacket'],
          covers: ['shirt', 'jacket'],
          coverItems: { shirt: jacket.coverItems.shirt, jacket: Array.from({ length: jacket.positions.bind.length / 3 }, (_, v) => v) },
          positions: Object.fromEntries(Object.entries(jacket.positions).map(([pose, P]) => [pose, wider(P)])),
        },
      },
    };
    const sys = buildDressedSystem(three);
    expect(sys.layerOrder).toEqual(['shirt', 'jacket', 'coat']);
    expect(sys.layerIssues).toEqual([]);
    const r = solveDressedPose(three, sys, 'bulge');
    expect(r.c5Before.filter((c) => !c.pass).map((c) => c.id)).toEqual(expect.arrayContaining(['shirt.under.jacket.bulge']));
    for (const c of r.c5After) expect(c.measured, c.id).toBe(0);
    expect(through(r, three, 'jacket', 'coat')).toMatchObject({ above: 0, below: 0 });
    expect(through(r, three, 'shirt', 'coat')).toMatchObject({ above: 0, below: 0 });
    // the coat moves because the jacket does: the shirt alone would not reach it everywhere it rises
    expect(r.stats.garments.jacket.raisedByLayer).toBeGreaterThan(0);
    expect(r.stats.garments.coat.raisedByLayer).toBeGreaterThan(0);
  });
});

describe('simulation and render meshes', () => {
  it('binds a finer render mesh to a coarser simulation mesh and carries a correction over', () => {
    const fine = syntheticDressed({ layers: false, arm: false, shirt: { rings: 32, segments: 64 } });
    const sim = toMesh(one.items.shirt.tris, one.items.shirt.positions.bind);
    const binding = bindMesh(sim, fine.items.shirt.positions.bind);
    // unchanged simulation mesh: the render mesh comes back where it was
    const same = applyBinding(binding, sim.tris, sim.positions);
    let worst = 0;
    for (let i = 0; i < same.length; i++) worst = Math.max(worst, Math.abs(same[i] - fine.items.shirt.positions.bind[i]));
    expect(worst).toBeLessThan(1e-9);
    // a solved simulation mesh moves the render mesh with it
    const r = solveDressedPose(one, buildDressedSystem(one), 'bulge');
    const moved = applyBinding(binding, sim.tris, r.positions.shirt);
    let far = 0;
    for (let i = 0; i < moved.length; i += 3) far = Math.max(far, Math.hypot(moved[i] - fine.items.shirt.positions.bind[i], moved[i + 1] - fine.items.shirt.positions.bind[i + 1]));
    expect(far).toBeGreaterThan(0.003);
    expect(far).toBeLessThan(0.008);
  });
});

describe('garment QC', () => {
  const sys = buildDressedSystem(full);

  it('uses the existing thresholds, unchanged', () => {
    expect(GARMENT_QC_THRESHOLDS.clothPenetrationM).toBe(QC_THRESHOLDS.clothPenetration);
    expect(GARMENT_QC_THRESHOLDS.c5Fraction).toBe(0.02);
    expect(QC_THRESHOLDS).toMatchObject({ restingPenetration: 0.005, transientPenetration: 0.02, footSlide: 0.01, clothStrain: 0.05, clothPenetration: 0.002 });
  });

  it('never counts what it did not measure as a pass', () => {
    const qc = garmentQc(solveDressedPose(full, sys, 'bulge'));
    const by = Object.fromEntries(qc.map((q) => [q.id, q.status]));
    expect(by.G10).toBe('not-measured');
    expect(by.G11).toBe('not-measured');
    expect(by.G13).toBe('not-measured');
    expect(by.G09).toBe('experimental');
    expect(by.G05).toBe('pass');
    expect(by.G06).toBe('pass');
    const s = garmentQcSummary(qc);
    expect(s.pass + s.fail + s.experimental + s['not-measured'] + s['not-applicable']).toBe(qc.length);
    expect(s.pass).toBeLessThan(qc.length);
    expect(qc.map((q) => q.id)).toEqual(['G01', 'G02', 'G03', 'G04', 'G05', 'G06', 'G07', 'G08', 'G09', 'G10', 'G11', 'G12', 'G13']);
  });

  it('fails when the solve is switched off and the defect stays', () => {
    const off = buildDressedSystem(full, { fit: { enable: { body: false, gaps: false, layers: false, faces: false, equipment: false } } });
    const qc = garmentQc(solveDressedPose(full, off, 'bulge'));
    const by = Object.fromEntries(qc.map((q) => [q.id, q.status]));
    expect(by.G05).toBe('fail');
    expect(by.G06).toBe('fail');
    expect(garmentQcSummary(qc).failed).toEqual(expect.arrayContaining(['G05', 'G06']));
  });

  it('reports G03 for a solve with more diagnostics than a call takes arguments (review of PR #1)', () => {
    const s = solveDressedPose(full, sys, 'bulge');
    const n = 300_000;
    const diagnostics = Array.from({ length: n }, (_, i) => ({
      position: [0, 0, 0] as [number, number, number],
      kind: 'body-garment' as const,
      garment: 'shirt',
      normal: [0, 0, 1] as [number, number, number],
      depthBeforeM: i === n - 1 ? 0.004 : 0.001,
      depthAfterM: i === n - 2 ? 0.003 : 0.0005,
      durationSteps: 1,
      intentional: false,
      exceedsTolerance: false,
    }));
    const g03 = garmentQc({ ...s, diagnostics }).find((q) => q.id === 'G03')!;
    expect(g03.status).toBe('fail');
    expect(g03.measured).toBe('deepest after 3.00 mm (before 4.00 mm)');
  });

  // Regression (review of the crossing check): G08 lost the count of skin inside an opening when G12 got its own check
  it('G08 reports every count that rose, skin inside an opening included; none of them fails', () => {
    const s = solveDressedPose(full, sys, 'bulge');
    const g08 = (change: (shirt: (typeof s.after.items)[string]) => object) => {
      const items = { ...s.after.items, shirt: { ...s.after.items.shirt, ...change(s.before.items.shirt) } };
      return garmentQc({ ...s, after: { ...s.after, items } }).find((q) => q.id === 'G08')!;
    };
    expect(g08(() => ({})).status).toBe('pass');
    for (const kind of ['contactInside', 'skinCrossing'] as const) {
      const key = kind === 'skinCrossing' ? 'pairs' : 'vertices';
      const more = g08((before) => ({ [kind]: { ...before[kind], [key]: ((before[kind] as Record<string, unknown>)[key] as number) + 1 } }));
      expect(more.status, kind).toBe('experimental');
      expect(more.measured, kind).toContain('shirt');
    }
  });

  it('a repeated solve is checked, and a different second state fails', () => {
    const s = solveDressedPose(full, sys, 'bulge');
    expect(garmentQc(s, { repeat: { first: 'a', second: 'a' } }).find((q) => q.id === 'G13')!.status).toBe('pass');
    expect(garmentQc(s, { repeat: { first: 'a', second: 'b' } }).find((q) => q.id === 'G13')!.status).toBe('fail');
  });
});

describe('renderer conversion', () => {
  it('keeps the result renderer-independent and converts in one place', () => {
    const r = solveDressedPose(one, buildDressedSystem(one), 'bulge');
    const result = { garments: { shirt: { positions: r.positions.shirt } }, equipment: {} };
    const three = toRenderer(result, 'three');
    const blender = toRenderer(result, 'blender');
    const cycles = toRenderer(result, 'cycles');
    expect(three.up).toBe('+Y');
    expect(blender.up).toBe('+Z');
    // rig (x, y, z) with +Z up becomes (x, z, −y) with +Y up
    expect(three.garments.shirt[1]).toBeCloseTo(r.positions.shirt[2], 6);
    expect(three.garments.shirt[2]).toBeCloseTo(-r.positions.shirt[1], 6);
    expect(Array.from(blender.garments.shirt)).toEqual(Array.from(cycles.garments.shirt));
    expect(blender.garments.shirt[2]).toBeCloseTo(r.positions.shirt[2], 6);
  });
});
