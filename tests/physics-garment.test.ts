/**
 * Garment–body contact engine (Stage III Part II, global stage 4) on the synthetic reference case (tubes with known
 * defects): the fit against the body surface, layers, confined zones, hems, materials, measurements, QC and
 * determinism. Runs everywhere: it needs no character data.
 */
import { describe, expect, it } from 'vitest';
import {
  BODY_REGIONS,
  BodyCollisionSchema,
  BodySurface,
  C5_FRACTION_LIMIT,
  DEFAULT_BODY_COLLISION,
  GARMENT_MATERIALS,
  GARMENT_QC_THRESHOLDS,
  GarmentSchema,
  LAYER_CLASSES,
  MeshBvh,
  QC_THRESHOLDS,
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
  measurePose,
  regionOfBone,
  regionParams,
  resolveLayers,
  solveDressedPose,
  syntheticDressed,
  toMesh,
  toRenderer,
  type DressedPoses,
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

  it('keeps penetration tolerance, margin, thickness, contact offset, render separation and clearance apart', () => {
    const spec = BodyCollisionSchema.parse(DEFAULT_BODY_COLLISION);
    const p = regionParams(spec, 'chest');
    // contact offset (skin offset), render separation, deepest penetration resolved: per region; collision margin: of the body
    for (const k of ['skinOffsetM', 'renderSeparationM', 'maxDepthM'] as const) expect(typeof p[k]).toBe('number');
    expect(spec.marginM).toBeGreaterThan(p.skinOffsetM);
    // intentional clearance belongs to the garment, thickness to its material, the penetration tolerance to the measurement
    const g = GarmentSchema.parse({ id: 'g', layer: 'shirt', material: 'cotton' });
    expect(g.clearanceM).toBeGreaterThan(0);
    expect(garmentMaterial('cotton')!.thicknessM).toBeGreaterThan(0);
    expect(one.pokeTolerance).toBe(0.002);
    expect(regionParams(spec, 'wrists').intentionalContact).toBe(true);
    expect(p.intentionalContact).toBe(false);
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
      for (const k of ['arealDensityKgM2', 'shearNPerM', 'bendNm', 'dampingRatio', 'thicknessM', 'friction', 'compressedThicknessFraction', 'compressionRatio'] as const)
        expect(m[k], `${id}.${k}`).toBeGreaterThan(0);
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
    for (const d of r.diagnostics.slice(0, 10)) {
      expect(d.garment).toBe('shirt');
      expect(d.kind).toBe('body-garment');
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
    // the arm lies within 5 mm of the cloth here: a 5 mm or a 60 mm margin sees what the default 30 mm sees
    expect(solve({ marginM: 0.005 }).limited).toBe(base.limited);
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

describe('simulation, render and collision meshes', () => {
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
    expect(
      GarmentSchema.parse({ id: 'g', layer: 'shirt', material: 'cotton', meshes: { simulation: { positions: [0, 0, 0], tris: [] }, render: { positions: [0, 0, 0], tris: [] } } }).meshes?.render,
    ).toBeTruthy();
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
