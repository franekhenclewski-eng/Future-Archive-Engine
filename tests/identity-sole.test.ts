/**
 * The soles and the direction of the knees of an identity, read from its model (cycles/identity-sole.ts): what the
 * foot-contact metrics compare the drawn boot and the drawn knee with, in both renderers.
 */
import { describe, expect, it } from 'vitest';
import { characters } from '../src/engines/character/characters.js';
import { identityGeometry, proceduralGeometry } from '../src/engines/character/gait/index.js';
import { measuredLegFor } from '../src/engines/character/measurements.js';
import { identitySole } from '../src/engines/cycles/identity-sole.js';
import { loadMeasurements } from '../src/pipeline/reference-measurements.js';
import { SKINNED_MEASUREMENTS, skinnedGlb, skinnedModel } from './helpers/skinned-rig.js';

type V = [number, number, number];
const { foot } = SKINNED_MEASUREMENTS;
const read = (change?: (model: ReturnType<typeof skinnedModel>) => void) => {
  const model = skinnedModel();
  change?.(model);
  return identitySole('model.glb', skinnedGlb(model), foot);
};
const all = (s: Record<'heel' | 'foot' | 'toe', V[]>) => [...s.heel, ...s.foot, ...s.toe];

describe('identitySole', () => {
  it('is the corners of both segments of the boot in the sole frame, medial before lateral, rear before front', () => {
    const { sole, kneeOut } = read();
    // the boot of helpers/skinned-rig.ts: five columns 18 mm wide from -73 mm to their own toe joint, and on to 216 mm
    const left = {
      heel: [
        [-0.045, 0, -0.073],
        [0.009, 0, -0.073],
      ],
      foot: [
        [-0.045, 0, -0.073],
        [0.045, 0, -0.073],
        [-0.045, 0, 0.148],
        [0.045, 0, 0.135],
      ],
      toe: [
        [-0.045, 0, 0.148],
        [0.045, 0, 0.135],
        [-0.045, 0, 0.216],
        [0.045, 0, 0.216],
      ],
    };
    const near = (a: V[], b: number[][]) => a.forEach((p, i) => p.forEach((v, c) => expect(v, `${JSON.stringify(a)}`).toBeCloseTo(b[i][c], 4)));
    for (const g of ['foot', 'toe'] as const) {
      near(sole.L[g], left[g]);
      near(
        sole.R[g],
        left[g].map(([x, y, z]) => [-x, y, z]),
      );
    }
    // of the vertices as near to the heel pivot as each other, one on each side
    expect(sole.L.heel.map((p) => [Math.sign(p[0]), p[2]])).toEqual([
      [-1, -0.073],
      [1, -0.073],
    ]);
    expect(kneeOut).toEqual({ L: 0, R: 0 }); // (its legs are straight at rest)
  });

  it('refuses a model without a leg bone or without a boot', () => {
    expect(() => read((m) => (m.getObjectByName('lowerleg01R')!.name = 'shin'))).toThrow(/no mesh is bound to lowerleg01\.R/);
    expect(() => read((m) => [1, 2, 3, 4, 5].forEach((i) => (m.getObjectByName(`toe${i}-1R`)!.name = `tip${i}`)))).toThrow(/the R boot has no sole with four corners per segment/);
  });

  it('is recorded for every measured body, and what is recorded is a boot under its ankle (else: fae characters measure)', () => {
    const { characters: own, generated } = loadMeasurements();
    for (const [id, { metres: m }] of [...Object.entries(own), ...Object.entries(generated)]) {
      const { sole, kneeOut } = m;
      const f = m.foot!;
      expect(sole && kneeOut, id).toBeDefined();
      for (const [side, lateral] of [
        ['L', 1],
        ['R', -1],
      ] as const) {
        const s = sole![side];
        const at = `${id} ${side}`;
        // level, on the sole plane, inside the outline that the plan rolls over the floor
        for (const [x, y, z] of all(s)) {
          expect(Math.abs(y), at).toBeLessThan(1e-3);
          expect(z, at).toBeGreaterThan(f.heelPivot[0] - 1e-3);
          expect(z, at).toBeLessThan(f.tip[0] + 1e-3);
          expect(Math.abs(x), at).toBeLessThan(f.halfWidth * 1.2);
        }
        // the ankle stands over the sole: a boot that is built beside its bone would be its own reference
        for (const g of ['foot', 'toe'] as const)
          for (const k of [0, 2]) {
            expect(s[g][k][0] * lateral, `${at} ${g}: medial`).toBeLessThan(-0.015);
            expect(s[g][k + 1][0] * lateral, `${at} ${g}: lateral`).toBeGreaterThan(0.03);
          }
        expect(s.foot[0][2], at).toBeLessThan(0);
        expect(s.foot[2][2], at).toBeGreaterThan(0.06);
        expect(s.toe[2][2], at).toBeGreaterThan(s.toe[0][2] + 0.05);
        // the big toe is the longer end of a boot: left and right are not exchanged
        expect(s.toe[2][2] - s.toe[3][2], at).toBeGreaterThan(0.015);
        expect(Math.abs(kneeOut![side]), at).toBeLessThan(20);
      }
      // two boots of one pair
      all(sole!.L).forEach((p, i) => {
        const q = all(sole!.R)[i];
        expect(Math.hypot(p[0] + q[0], p[1] - q[1], p[2] - q[2]), `${id} vertex ${i}`).toBeLessThan(3e-3);
      });
    }
  });
});

describe('the sole of the plan', () => {
  const body = proceduralGeometry({ height: 1.8, frame: 1, build: 1, outfitBase: 'biosuit' });

  it('is measured with an identity, and not known for a foot that is estimated or that another body lent', () => {
    const def = Object.values(characters).find((c) => c.cinematic)!;
    const measured = measuredLegFor(def)!;
    const g = identityGeometry(body, measured);
    expect(g.foot).toMatchObject({ source: 'measured', sole: measured.foot!.sole });
    expect(g.leg.kneeOut!.L).toBeCloseTo((loadMeasurements().characters[def.id].metres.kneeOut!.L * Math.PI) / 180, 9);
    expect(body.foot.sole).toBeDefined();
    const { foot: _foot, ...leg } = measured;
    for (const other of [identityGeometry(body, leg), identityGeometry(body, null)]) expect(other.foot.sole).toBeUndefined();
    expect(identityGeometry(body, null).leg.kneeOut).toBeUndefined();
  });
});
