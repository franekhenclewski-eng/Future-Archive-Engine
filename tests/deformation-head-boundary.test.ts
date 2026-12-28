/**
 * The head and the skin-contact correctives (the Part V safe boundary, docs/deformation/TEMPORAL.md §9.4 and §10.7).
 *
 * The fixture (tests/deformation-head-fixture.ts) presses a forearm into the head, so the head triangles are within
 * contact reach of a moving partner. 3.0.0 and 4.x exclude head vertices by rule (3.0.0: head vertices never test;
 * 4.x: head vertices are not mobile, the head is only a fixed partner); with either rule removed the head moves on
 * this fixture at 0–20 mm of overlap (checked by mutation: 1.5–5.9 mm without 4.x's rule, 20.4–37.3 mm without
 * 3.0.0's), so these tests can fail. 2.0.0 has no such rule: it pushes both triangles of every new intersecting pair,
 * head or not, and moves head vertices here, as the default stack of engine 0.5.0 did (on the sixteen bodies in one C10
 * pose: bench-05 `reach`, 1.85 mm). skin-contact 2.1.0, in the default stack since engine 0.6.0 (ADR-051), is
 * 2.0.0 with the head pinned as in 4.x; it is tested here to keep the head at 0 mm where 2.0.0 moves it, and to give
 * 2.0.0's bits wherever 2.0.0 moves no head vertex (the thigh fixture of the 2.0.0/3.0.0/4.x tests). The pin has two
 * halves, each covered by a test on the connected neck fixture (`neckForearmBody`) that fails without it (checked by
 * mutation): a head vertex never tests, so it gets no need and no need spreads from the head into the torso; and its
 * spread is set to 0 after the ring spread, so a need on the torso next to the head does not move it.
 */
import { describe, expect, it } from 'vitest';
import {
  CORRECTIVE_VERSIONS,
  configFingerprint,
  correctionAt,
  correctiveSpecFromArg,
  deformPose,
  deformationConfig,
  partMask,
  prepareBody,
  regionCorrection,
  selfIntersectingPairs,
  trianglePenetrationDepth,
  type DeformationConfig,
  type PreparedBody,
} from '../src/engines/deformation/index.js';
import { forearmIn, headForearmBody, neckForearmBody, withStackParts } from './deformation-head-fixture.js';
import { legsIn, thighBody } from './deformation-thigh-fixture.js';

const prepared = prepareBody(headForearmBody());
const head = partMask(prepared, ['head']);
const forearm = Uint8Array.from(prepared.body.labels, (l) => (l === 'lowerarm01.L' ? 1 : 0));
const contact = (version: string, before: { id: string; version: string }[] = []) => deformationConfig({ correctives: [...before, { id: 'skin-contact', version }] });
const headMax = (version: string, mm: number, before: { id: string; version: string }[] = []): number =>
  regionCorrection(correctionAt(prepared, contact(version, before), forearmIn(mm)).correction, head).max;
const TR2 = [{ id: 'tension-relax', version: '2.0.0' }];

/** true if a new intersecting pair of the skinned pose with a penetration depth > 0 has a triangle with a vertex in mask */
function deepPairTouches(p: PreparedBody, mm: number, mask: ArrayLike<number>): boolean {
  const X = correctionAt(p, deformationConfig({ correctives: [] }), forearmIn(mm)).skinned;
  const t = p.topo.tris;
  const offs = (k: number) => [t[k * 3] * 3, t[k * 3 + 1] * 3, t[k * 3 + 2] * 3];
  return selfIntersectingPairs(X, t)
    .filter(([a, b]) => !p.bindPairs.has(`${a},${b}`) && trianglePenetrationDepth(X, offs(a), offs(b)) > 0)
    .some(([a, b]) => [a, b].some((k) => [0, 1, 2].some((c) => mask[t[k * 3 + c]] === 1)));
}

describe('the head under skin contact, with a forearm pressed into it', () => {
  it('the forearm is within reach: 4.x corrects it, and the skinned tubes intersect', () => {
    for (const version of ['4.0.0', '4.1.0']) {
      for (const mm of [5, 10]) {
        const s = correctionAt(prepared, contact(version), forearmIn(mm));
        // measured: 4.1–4.7 mm on the forearm at 5 and 10 mm (2.5–4.7 mm over 0–20 mm; its edge guard holds the rest)
        expect(regionCorrection(s.correction, forearm).max).toBeGreaterThan(0.002);
        const detail = s.correctives[0].detail as { pairsBefore: number };
        expect(detail.pairsBefore).toBeGreaterThan(30);
      }
    }
  });

  it('skin-contact 3.0.0, 4.0.0 and 4.1.0 never move a head vertex', () => {
    for (const version of ['3.0.0', '4.0.0', '4.1.0']) for (const mm of [0, 5, 10, 20]) expect(regionCorrection(correctionAt(prepared, contact(version), forearmIn(mm)).correction, head).max).toBe(0);
  });

  it('nor after tension-relax 3.0.0 (the stacks S4 and S4n1), nor with two partner-normal sweeps', () => {
    const tr3 = [{ id: 'tension-relax', version: '3.0.0' }];
    for (const version of ['4.0.0', '4.1.0']) for (const mm of [5, 10]) expect(regionCorrection(correctionAt(prepared, contact(version, tr3), forearmIn(mm)).correction, head).max).toBe(0);
    const n2 = deformationConfig({ correctives: [{ id: 'skin-contact', version: '4.1.0', options: { normalSweeps: 2 } }] });
    expect(regionCorrection(correctionAt(prepared, n2, forearmIn(10)).correction, head).max).toBe(0);
  });

  it('skin-contact 2.0.0 (the default until engine 0.5.0) has no head rule: it moves head vertices here', () => {
    // measured: 7.7 mm at 5 mm of overlap, 12.6 mm at 10 mm
    for (const mm of [5, 10]) expect(headMax('2.0.0', mm)).toBeGreaterThan(0.005);
  });

  it('the default stack moves no head vertex, whether the forearm presses the head itself or the trunk below it', () => {
    const bodies = [headForearmBody(), neckForearmBody('head'), neckForearmBody('torso')].map((b) => prepareBody(withStackParts(b)));
    for (const [i, p] of bodies.entries()) {
      const mask = partMask(p, ['head']);
      const at = (config: DeformationConfig, mm: number) => regionCorrection(correctionAt(p, config, forearmIn(mm)).correction, mask).max;
      for (const mm of [5, 10, 20]) expect(at(deformationConfig({}), mm), `body ${i}, ${mm} mm`).toBe(0);
      // the default of engine 0.5.0 on the same bodies: 7.7, 7.8 and 2.1 mm at 5 mm of overlap
      expect(at(contact('2.0.0', TR2), 5), `body ${i}, 0.5.0`).toBeGreaterThan(0.002);
    }
  });
});

describe('skin-contact 2.1.0: 2.0.0 with the head pinned', () => {
  it('is the contact stage of the default stack, and what the name alone selects', () => {
    expect(Object.keys(CORRECTIVE_VERSIONS['skin-contact'])).toContain('2.1.0');
    expect(deformationConfig({}).correctives.map((c) => `${c.id}@${c.version}`)).toEqual(['tension-relax@2.0.0', 'tension-relax@2.0.0', 'joint-volume@1.1.0', 'skin-contact@2.1.0']);
    expect(correctiveSpecFromArg('skin-contact').version).toBe('2.1.0');
  });

  it('adding the experimental versions (2.1.0, 4.1.0) changes no existing configuration fingerprint', () => {
    // The additions are new corrective versions with fingerprints of their own; the engine and skinning versions are
    // hashed into every configuration fingerprint. Values of engine 0.7.0 with skinning 2.0.0 and the default of ADR-052.
    // This code gives the values of engine 0.6.0 for `s40` and `none` (96cf7fc2099bdfc00beafcdf, 20525582c41d863d2064eaa4)
    // while the manifest says 0.6.0: only the default stack changed.
    expect({
      default: configFingerprint(deformationConfig({})),
      s40: configFingerprint(deformationConfig({ correctives: [{ id: 'skin-contact', version: '4.0.0' }] })),
      none: configFingerprint(deformationConfig({ correctives: [] })),
    }).toEqual({ default: 'a2fc30e2f5607ff07cc5fe78', s40: '2159ab750ab7977828e85e11', none: '95f4c955b73d7ea760782ca5' });
    expect(configFingerprint(contact('2.1.0'))).not.toBe(configFingerprint(contact('2.0.0')));
  });

  it('never moves a head vertex, alone or after tension-relax 2.0.0; 2.0.0 fails the same assertion', () => {
    for (const mm of [0, 5, 10, 20]) {
      expect(headMax('2.1.0', mm)).toBe(0);
      expect(headMax('2.1.0', mm, TR2)).toBe(0);
    }
    // the same assertion on 2.0.0 (no pin) fails: its head moves at 5, 10 and 20 mm, alone and in the default stack of engine 0.5.0
    for (const mm of [5, 10, 20]) {
      expect(headMax('2.0.0', mm)).toBeGreaterThan(0.005);
      expect(headMax('2.0.0', mm, TR2)).toBeGreaterThan(0.005);
    }
  });

  it('still pushes the forearm (only the forearm side of a head pair moves)', () => {
    // measured (forearm, pairs before → after): 5.22 mm, 37 → 28 at 5 mm; 7.64 mm, 54 → 60 at 10 mm; 15.31 mm, 80 → 80
    // at 20 mm. 2.0.0, which also moves the head: 5.26 mm, 37 → 12; 9.84 mm, 54 → 12; 14.14 mm, 80 → 20. Pinning the
    // head leaves more pairs here (as 4.0.0 does: 37 → 45, 54 → 52, 80 → 80); see TEMPORAL.md §10.13.
    for (const mm of [5, 10, 20]) expect(regionCorrection(correctionAt(prepared, contact('2.1.0'), forearmIn(mm)).correction, forearm).max).toBeGreaterThan(0.004);
  });

  it("gives 2.0.0's bits where 2.0.0 moves no head vertex: the thigh fixture (with its head triangle), alone and after tension-relax", () => {
    const thighs = prepareBody(thighBody());
    const thighHead = partMask(thighs, ['head']);
    expect(thighHead.some((x) => x === 1)).toBe(true);
    const stack = (version: string) => deformationConfig({ correctives: [...TR2, { id: 'skin-contact', version }] });
    let corrected = 0;
    for (const deg of [0, 3, 6, 7, 7.5, 8, 9]) {
      for (const [a, b] of [
        [contact('2.0.0'), contact('2.1.0')],
        [stack('2.0.0'), stack('2.1.0')],
      ]) {
        const pa = deformPose(thighs, a, { name: 'x', boneMatrices: legsIn(deg) }).positions;
        const pb = deformPose(thighs, b, { name: 'x', boneMatrices: legsIn(deg) }).positions;
        expect(Buffer.from(pb.buffer, pb.byteOffset, pb.byteLength).equals(Buffer.from(pa.buffer, pa.byteOffset, pa.byteLength))).toBe(true);
      }
      const c = correctionAt(thighs, contact('2.0.0'), legsIn(deg));
      expect(regionCorrection(c.correction, thighHead).max).toBe(0);
      if (
        regionCorrection(
          c.correction,
          Uint8Array.from(thighHead, (x) => 1 - x),
        ).max > 0.001
      )
        corrected++;
    }
    // the comparison is not vacuous: 2.0.0 moves the thighs by more than 1 mm at several of these angles
    expect(corrected).toBeGreaterThanOrEqual(3);
  });

  it('keeps the head at exactly 0 where 2.0.0 moves it only through the spread: a forearm pressed into the torso of a connected neck', () => {
    // the head rings share edges with the torso rings; the forearm intersects only triangles whose three vertices are
    // torso, so no head vertex tests, and 2.0.0 moves the head because the torso's need spreads over 3 rings into it.
    // Fails if the spread of pinned vertices is not set to 0 (contact2.ts), whatever the test of pinned vertices does.
    const neck = prepareBody(neckForearmBody('torso'));
    const neckHead = partMask(neck, ['head']);
    const neckTorso = partMask(neck, ['torso']);
    const at = (version: string, mm: number) => correctionAt(neck, contact(version), forearmIn(mm)).correction;
    for (const mm of [5, 10]) {
      expect(deepPairTouches(neck, mm, neckHead)).toBe(false);
      expect(regionCorrection(at('2.1.0', mm), neckHead).max).toBe(0);
      // measured: 2.0.0 moves the head 2.11 mm at 5 mm of overlap and 3.04 mm at 10 mm; both versions push the torso
      // by 7.6–13.5 mm
      expect(regionCorrection(at('2.0.0', mm), neckHead).max).toBeGreaterThan(0.001);
      expect(regionCorrection(at('2.1.0', mm), neckTorso).max).toBeGreaterThan(0.005);
    }
  });

  it('gives a head vertex no need, so none spreads from the head into the torso: a forearm pressed into the head of a connected neck', () => {
    // the forearm intersects only triangles whose three vertices are head; 2.0.0 moves the head, and the head's need
    // spreads over 3 rings into the torso. 2.1.0 moves only the forearm. Fails if pinned vertices test (contact2.ts):
    // the head then stays at 0 (its spread is set to 0) but its need still spreads into the torso.
    const neck = prepareBody(neckForearmBody('head'));
    const neckHead = partMask(neck, ['head']);
    const neckTorso = partMask(neck, ['torso']);
    const neckArm = Uint8Array.from(neck.body.labels, (l) => (l === 'lowerarm01.L' ? 1 : 0));
    const at = (version: string, mm: number) => correctionAt(neck, contact(version), forearmIn(mm)).correction;
    for (const mm of [5, 10]) {
      expect(deepPairTouches(neck, mm, neckTorso)).toBe(false);
      expect(regionCorrection(at('2.1.0', mm), neckHead).max).toBe(0);
      expect(regionCorrection(at('2.1.0', mm), neckTorso).max).toBe(0);
      expect(regionCorrection(at('2.1.0', mm), neckArm).max).toBeGreaterThan(0.004);
      // measured: 2.0.0 moves the torso 1.76 mm at 5 mm of overlap and 2.11 mm at 10 mm (the head 7.8 and 13.0 mm)
      expect(regionCorrection(at('2.0.0', mm), neckTorso).max).toBeGreaterThan(0.001);
      expect(regionCorrection(at('2.0.0', mm), neckHead).max).toBeGreaterThan(0.005);
    }
  });
});
