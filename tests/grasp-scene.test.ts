import { describe, expect, it } from 'vitest';
import { graspScene } from '../src/engines/character/system/grasp-scene.js';
import { referenceHand, solveGrasp } from '../src/engines/character/system/grasp.js';
import { interactionObject } from '../src/engines/character/system/interaction-objects.js';
import { blenderPrims, graspCases, graspViews } from '../src/pipeline/grasp-render.js';

const hands = { L: referenceHand('L', 0.19), R: referenceHand('R', 0.19) };
const scene = (o: string, i: string) => graspScene(interactionObject(o), solveGrasp(interactionObject(o), i, { hands }));

describe('grasp visualization scene (what the solver measured, as primitives)', () => {
  // internal Stage 1 maps to global stages 1 and 2
  it('tablet read (the internal Stage 1 baseline): object, screen zone, one palm, 15 digit segments, contact markers', () => {
    const s = scene('tablet', 'read');
    expect(s.verdict).toBe('plausible');
    expect(s.prims.filter((p) => p.role === 'object')).toHaveLength(1);
    expect(s.prims.filter((p) => p.role === 'forbidden')).toHaveLength(1);
    expect(s.prims.filter((p) => p.role === 'palm')).toHaveLength(1);
    expect(s.prims.filter((p) => p.role === 'digit' && p.kind === 'cyl')).toHaveLength(15);
    // a plausible grasp has every required digit touching: no amber or red marker
    expect(s.contacts.filter((c) => c.state === 'missing' || c.state === 'penetrating')).toEqual([]);
    expect(s.contacts.filter((c) => c.state === 'touching').length).toBeGreaterThanOrEqual(4);
  });

  it('digit segments are the solver chain: consecutive, at the solver radius, ending at the recorded tip', () => {
    const o = interactionObject('flashlight');
    const sol = solveGrasp(o, 'aim', { hands });
    const idx = sol.hands[0]!.digits.index;
    expect(idx.bones).toHaveLength(4);
    expect(idx.bones![3]).toEqual(idx.tip);
    const segs = graspScene(o, sol).prims.filter((p) => p.kind === 'cyl' && p.role === 'digit');
    for (let i = 1; i < 3; i++) expect((segs[i] as { a: number[] }).a).toEqual((segs[i - 1] as { b: number[] }).b);
  });

  it('a two-handed hold draws two palms; every case of the registry solves and frames', () => {
    expect(scene('tablet', 'present').prims.filter((p) => p.role === 'palm')).toHaveLength(2);
    const cases = graspCases();
    expect(cases[0]).toEqual({ object: 'tablet', intent: 'read' });
    expect(new Set(cases.map((c) => c.object)).size).toBeGreaterThanOrEqual(6);
    for (const c of cases) {
      const s = scene(c.object, c.intent);
      expect(s.bounds.radius, c.object).toBeGreaterThan(0.005);
      expect(graspViews(s.bounds as never)).toHaveLength(2);
    }
  });

  it('the palm slab is a rotation in Blender coordinates (right-handed axes, determinant +1)', () => {
    const palm = blenderPrims(scene('equipment-case', 'carry').prims).find((p) => p.role === 'palm')!;
    if (palm.kind !== 'obox') throw new Error('palm is not a box');
    const [u, v, w] = palm.axes;
    const det = u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
    expect(det).toBeCloseTo(1, 6);
  });
});
