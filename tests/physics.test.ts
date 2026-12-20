/**
 * Physics engine (Stage III Part I, global stage 4): contracts, materials, time plan, fingerprints, QC rules, character
 * geometry and diagnostics. Pure code, no solver. The simulations are in physics-sim.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { parseWorld, PHYSICS_CONTRACT } from '../src/engines/physics/contracts.js';
import { CLOTH_MATERIALS, materialIssues, physicalFor, RIGID_MATERIALS, VISUAL_TO_PHYSICAL } from '../src/engines/physics/materials.js';
import { MATERIAL_PRESETS } from '../src/core/look/materials.js';
import { planSteps, samplePath, stepsPerFrame } from '../src/engines/physics/time.js';
import { canonicalJson, inputFingerprint, stateHash } from '../src/engines/physics/fingerprint.js';
import { capsuleRadiusForMass, convexHull, DE_LEVA_MASS, polygonMargin, LIMB_DENSITY } from '../src/engines/physics/character.js';
import { maxStrain } from '../src/engines/physics/simulate.js';
import { physicalQc, QC_THRESHOLDS } from '../src/engines/physics/qc.js';
import { linePlot } from '../src/engines/physics/diagnostics.js';
import { palette } from '../src/core/style.js';
import { cacheEnabled } from '../src/engines/physics/cache.js';
import { approximations, unsupported } from '../src/engines/physics/solver.js';
import { RAPIER_CAPABILITIES } from '../src/engines/physics/adapters/rapier.js';
import type { SimulationResult } from '../src/engines/physics/contracts.js';

const box = (id: string, y: number, material = 'steel', motion: 'dynamic' | 'fixed' = 'dynamic') => ({
  id,
  motion,
  position: [0, y, 0],
  colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material }],
});
const world = (extra: Record<string, unknown> = {}) => ({ id: 'w', time: { durationS: 1 }, bodies: [box('a', 1)], ...extra });

describe('physics contracts', () => {
  it('fills SI defaults: gravity, 240 Hz step, 24 Hz samples, solver settings', () => {
    const s = parseWorld(world());
    expect(s.schema).toBe(PHYSICS_CONTRACT);
    expect(s.units).toBe('SI');
    expect(s.gravity).toEqual([0, -9.80665, 0]);
    expect(s.time.stepHz).toBe(240);
    expect(s.time.sampleHz).toBe(24);
    expect(s.solver).toMatchObject({ id: 'rapier', iterations: 4, contactHz: 120 });
  });

  it('rejects specs the solver would misread', () => {
    const bad = (x: unknown) => () => parseWorld(x);
    expect(bad(world({ bodies: [box('a', 1, 'unobtainium')] }))).toThrow(/unknown rigid material/);
    expect(bad(world({ bodies: [box('a', 1), box('a', 2)] }))).toThrow(/duplicate id a/);
    expect(bad(world({ joints: [{ id: 'j', type: 'revolute', bodyA: 'a', bodyB: 'nope', anchor: [0, 0, 0], axis: [0, 0, 1] }] }))).toThrow(/unknown body nope/);
    expect(bad(world({ bodies: [box('a', 1), box('b', 2)], joints: [{ id: 'j', type: 'revolute', bodyA: 'a', bodyB: 'b', anchor: [0, 0, 0] }] }))).toThrow(/needs an axis/);
    expect(bad(world({ bodies: [{ ...box('a', 1), rotation: [0, 0, 0, 2] }] }))).toThrow(/unit quaternion/);
    expect(bad(world({ cloths: [{ id: 'c', grid: { origin: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1], nu: 3, nv: 3 }, material: 'cotton-woven', pinned: [9] }] }))).toThrow(/outside the 9-particle grid/);
    expect(bad(world({ solver: { contactHz: 200 } }))).toThrow(/above half the step rate/);
  });

  it('rejects a triangle mesh whose indices name no vertex (review of PR #1: Rapier read them as Uint32)', () => {
    const mesh = (indices: number[][]) =>
      world({
        bodies: [
          box('a', 1),
          {
            id: 'floor',
            motion: 'fixed',
            position: [0, 0, 0],
            colliders: [
              {
                shape: {
                  type: 'trimesh',
                  vertices: [
                    [0, 0, 0],
                    [1, 0, 0],
                    [0, 0, 1],
                  ],
                  indices,
                },
                material: 'steel',
              },
            ],
          },
        ],
      });
    expect(parseWorld(mesh([[0, 1, 2]])).bodies[1].colliders[0].shape.type).toBe('trimesh');
    expect(() => parseWorld(mesh([[0, 1, 5]]))).toThrow(/indexes vertex 5 of 3/);
    expect(() => parseWorld(mesh([[0, 1, 3]]))).toThrow(/indexes vertex 3 of 3/);
    expect(() => parseWorld(mesh([[0, -1, 2]]))).toThrow();
  });

  it('motors default to the acceleration model and accept force-based gains', () => {
    const s = parseWorld(
      world({
        bodies: [box('a', 1), box('b', 2)],
        joints: [{ id: 'j', type: 'revolute', bodyA: 'a', bodyB: 'b', anchor: [0, 1.5, 0], axis: [0, 0, 1], motor: { target: 0, stiffness: 1, damping: 1 } }],
      }),
    );
    expect(s.joints[0].motor!.model).toBe('acceleration');
  });

  it('reports what the Rapier adapter cannot do instead of ignoring it', () => {
    const reduced = parseWorld(
      world({
        bodies: [box('a', 1), box('b', 2)],
        joints: [{ id: 'j', type: 'revolute', bodyA: 'a', bodyB: 'b', anchor: [0, 1.5, 0], axis: [0, 0, 1], coordinates: 'reduced', motor: { target: 0, stiffness: 1, damping: 1 } }],
      }),
    );
    expect(unsupported(reduced, RAPIER_CAPABILITIES)).toEqual([]);
    expect(approximations(reduced, RAPIER_CAPABILITIES)).toEqual(['j: motors of revolute joints in reduced coordinates are not applied']);
  });
});

describe('physical materials', () => {
  it('every visual material preset has a physical counterpart, and the tables are plausible', () => {
    expect(materialIssues()).toEqual([]);
    for (const v of MATERIAL_PRESETS) expect(physicalFor(v.id), v.id).toBeDefined();
    expect(Object.keys(VISUAL_TO_PHYSICAL).length).toBe(MATERIAL_PRESETS.length);
  });

  it('keeps physical values apart from look values (a visor is polycarbonate, not glass)', () => {
    expect(VISUAL_TO_PHYSICAL['glass-visor']).toMatchObject({ kind: 'rigid', id: 'polycarbonate' });
    expect(RIGID_MATERIALS.find((m) => m.id === 'steel')!.densityKgM3).toBeGreaterThan(7000);
    for (const c of CLOTH_MATERIALS) expect(c.stretchNPerM[0]).toBeGreaterThan(c.shearNPerM);
  });
});

describe('time and determinism helpers', () => {
  it('plans whole steps and samples on the step grid', () => {
    const p = planSteps({ stepHz: 240, durationS: 1, warmupS: 0.5, sampleHz: 24 });
    expect(p.dt).toBeCloseTo(1 / 240, 15);
    expect(p.steps).toBe(240);
    expect(p.warmupSteps).toBe(120);
    expect(p.sampleSteps.slice(0, 3)).toEqual([0, 10, 20]);
    expect(p.sampleSteps.length).toBe(25);
    expect(p.maxSampleOffset).toBe(0);
    expect(planSteps({ stepHz: 250, durationS: 1, warmupS: 0, sampleHz: 24 }).maxSampleOffset).toBeGreaterThan(0);
    expect(stepsPerFrame(240, 24)).toEqual({ steps: 10, exact: true });
    expect(stepsPerFrame(240, 25).exact).toBe(false);
  });

  it('interpolates kinematic paths linearly and clamps outside them', () => {
    const path = [
      { t: 0, position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
      { t: 1, position: [2, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
    ];
    expect(samplePath(path, 0.5).position).toEqual([1, 0, 0]);
    expect(samplePath(path, 5).position).toEqual([2, 0, 0]);
  });

  it('fingerprints are key-order independent and change with the solver, settings and material values', () => {
    expect(canonicalJson({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe(canonicalJson({ a: [1, { c: 3, d: 2 }], b: 1 }));
    const id = { id: 'rapier', package: 'p', version: '1' };
    const s = parseWorld(world());
    const f = inputFingerprint(s, id);
    expect(f).toMatch(/^[0-9a-f]{24}$/);
    expect(inputFingerprint(parseWorld(world()), id)).toBe(f);
    expect(inputFingerprint(s, { ...id, version: '2' })).not.toBe(f);
    expect(inputFingerprint(parseWorld(world({ solver: { iterations: 8 } })), id)).not.toBe(f);
    expect(inputFingerprint(parseWorld(world({ bodies: [box('a', 1, 'aluminium')] })), id)).not.toBe(f);
  });

  it('state hashes see every bit of a float', () => {
    expect(stateHash([1, 2, 3])).toBe(stateHash(new Float64Array([1, 2, 3])));
    expect(stateHash([1, 2, 3])).not.toBe(stateHash([1, 2, 3 + Number.EPSILON * 4]));
  });
});

describe('cloth strain metric', () => {
  it('measures structural edges in the same index space as the positions', () => {
    // 3 × 2 grid, spacing 1: edges along u and v, all at rest, then one particle moved
    const pos = [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0];
    const edges = new Uint32Array([0, 1, 1, 2, 3, 4, 4, 5, 0, 3, 1, 4, 2, 5]);
    const rest = new Float32Array(7).fill(1);
    expect(maxStrain(pos, edges, rest)).toBeCloseTo(0, 12);
    pos[15] = 2.5; // particle 5 (i = 2, j = 1) moves 0.5 along u
    expect(maxStrain(pos, edges, rest)).toBeCloseTo(0.5, 6);
  });
});

describe('physical QC', () => {
  const result = (over: Partial<SimulationResult> = {}): SimulationResult => ({
    schema: PHYSICS_CONTRACT,
    id: 'w',
    fingerprint: 'f',
    solver: { id: 'rapier', package: 'p', version: '1', settings: {} },
    time: { stepHz: 240, substeps: 1, steps: 240, warmupSteps: 0, sampleHz: 24 },
    samples: [0, 1].map((t) => ({ t, bodies: { a: { p: [0, 1, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0] } }, kinetic: 0, potential: 9.8 })),
    contacts: [],
    events: [],
    cloths: [],
    softBodies: [],
    stateHash: 'h',
    warnings: [],
    perf: { wallMs: 10, msPerStep: 0.04, realtimeFactor: 100, bodies: 1, particles: 0 },
    nonFinite: false,
    ...over,
  });
  const spec = parseWorld(world());

  it('fails a non-finite state and an energy gain, passes a resting body', () => {
    const ok = physicalQc(spec, result(), { expectRest: ['a'] });
    expect(ok.find((c) => c.id === 'P01')!.status).toBe('pass');
    expect(ok.find((c) => c.id === 'P06')!.status).toBe('pass');
    expect(physicalQc(spec, result({ nonFinite: true })).find((c) => c.id === 'P01')!.status).toBe('fail');
    const gain = result();
    gain.samples[1].kinetic = 5;
    expect(physicalQc(spec, gain).find((c) => c.id === 'P03')!.status).toBe('fail');
  });

  it('fails a resting overlap above 5 mm and only warns on a transient one above 20 mm', () => {
    const pair = { a: 'a', b: 'ground', first: 0, last: 1, maxImpulse: 1, steps: 10 };
    expect(physicalQc(spec, result({ contacts: [{ ...pair, maxPenetration: 0.025, lastPenetration: 0.001 }] })).find((c) => c.id === 'P02')!.status).toBe('warn');
    expect(physicalQc(spec, result({ contacts: [{ ...pair, maxPenetration: 0.012, lastPenetration: 0.008 }] })).find((c) => c.id === 'P02')!.status).toBe('fail');
  });

  it('balance: a COM outside the support polygon fails P09', () => {
    expect(physicalQc(spec, result(), { balanceMargin: 0.05 }).find((c) => c.id === 'P09')!.status).toBe('pass');
    expect(physicalQc(spec, result(), { balanceMargin: -0.01 }).find((c) => c.id === 'P09')!.status).toBe('fail');
  });

  it('thresholds are the documented values', () => {
    expect(QC_THRESHOLDS.restingPenetration).toBe(0.005);
    expect(QC_THRESHOLDS.clothStrain).toBe(0.05);
    expect(QC_THRESHOLDS.footSlide).toBe(0.01);
  });
});

describe('character geometry', () => {
  it('de Leva segment masses add up to the whole body', () => {
    for (const t of [DE_LEVA_MASS.male, DE_LEVA_MASS.female]) {
      const k = t as Record<string, number>;
      // trunk (pelvis, abdomen, thorax) + head + 2 × (thigh, shank, foot, upper arm, forearm, hand)
      const sum = k.pelvis + k.abdomen + k.thorax + k.head + 2 * (k.thigh + k.shank + k.foot + k.upperArm + k.forearm + k.hand);
      expect(sum).toBeCloseTo(100, 0);
    }
  });

  it('a capsule sized for a mass has that mass at limb density', () => {
    const r = capsuleRadiusForMass(2, 0.3);
    // cylinder of the bone length plus two hemispherical caps
    const vol = Math.PI * r * r * 0.3 + (4 / 3) * Math.PI * r ** 3;
    expect(vol * LIMB_DENSITY).toBeCloseTo(2, 3);
  });

  it('support polygon and balance margin', () => {
    const hull = convexHull([
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0.5, 0.5],
    ]);
    expect(hull.length).toBe(4);
    expect(polygonMargin(hull, [0.5, 0.5])).toBeCloseTo(0.5, 9);
    expect(polygonMargin(hull, [0.9, 0.5])).toBeCloseTo(0.1, 9);
    expect(polygonMargin(hull, [1.2, 0.5])).toBeCloseTo(-0.2, 9);
  });
});

describe('diagnostics and cache switches', () => {
  it('plots are deterministic SVG in palette colours', () => {
    const a = linePlot('energy', [{ label: 'kinetic', t: [0, 1, 2], y: [0, 1, 0.5] }], { unit: 'J', threshold: { value: 0.8, label: 'limit' } });
    expect(a).toBe(linePlot('energy', [{ label: 'kinetic', t: [0, 1, 2], y: [0, 1, 0.5] }], { unit: 'J', threshold: { value: 0.8, label: 'limit' } }));
    expect(a.startsWith('<svg')).toBe(true);
    expect(a).toContain(palette.phosphorGreen);
    expect(a).toContain(palette.alarmRed);
  });

  it('FAE_PHYSICS_CACHE=off disables reuse', () => {
    expect(cacheEnabled({})).toBe(true);
    expect(cacheEnabled({ FAE_PHYSICS_CACHE: 'off' })).toBe(false);
    expect(cacheEnabled({ FAE_PHYSICS_CACHE: 'OFF' })).toBe(false);
  });
});
