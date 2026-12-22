/**
 * The skinning functions (src/engines/deformation/skinning.ts and the rotation helpers of math.ts), Stage III
 * (global stage 4). The numbered describes hold what the header of skinning.ts promises, item by item, on random rigs with
 * rotation, scale, shear and float32 noise, against slow reference versions that evaluate the published formulas
 * literally (tests/deformation-skinning-fixture.ts). The last describe compares the engine with the positions Blender
 * computed for every stored rig export; it is SKIPPED where no rig export exists (CI).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../src/core/paths.js';
import { invert4, mat4, mat4FromQuat, mul4, nearestRotationQuat, rotation3FromQuat, type Quat } from '../src/engines/deformation/math.js';
import { RIG_EXPORT_SCHEMA, readRigExport } from '../src/engines/deformation/rig-export.js';
import { boneDualQuaternions, deformMatrices, skin, skinDualQuaternion, skinLinear, vertexRotations, type SkinRig, type SkinWeights } from '../src/engines/deformation/skinning.js';
import {
  affine,
  apply,
  between,
  blendByDefinition,
  det3,
  flat,
  maxDifference,
  polarByNewton,
  qdot,
  random,
  randomAxis,
  randomPoints,
  randomRigid,
  randomStretch,
  rigid,
  rigOf,
  screw,
  translation,
  weightsOf,
  type Random,
} from './deformation-skinning-fixture.js';

const frobenius = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let s = 0;
  for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
};

describe('invert4', () => {
  it('undoes an affine matrix from both sides: rigid, scaled, sheared, mirrored', () => {
    const r = random(7);
    for (let i = 0; i < 2000; i++) {
      let m = randomRigid(r, 5);
      if (i % 3 > 0) m = mul4(m, randomStretch(r));
      if (i % 4 === 3) m = mul4(m, affine([-1, 0, 0, 0, 1, 0, 0, 0, 1]));
      const inv = invert4(m);
      expect(maxDifference(mul4(m, inv), mat4())).toBeLessThan(1e-13);
      expect(maxDifference(mul4(inv, m), mat4())).toBeLessThan(1e-13);
      expect([...inv.subarray(12)]).toEqual([0, 0, 0, 1]);
    }
  });

  it('refuses a matrix without an inverse and one that is not affine', () => {
    expect(() => invert4(affine([1, 2, 3, 2, 4, 6, 0, 0, 1]))).toThrow(/singular/);
    expect(() => invert4(affine([1, 0, 0, 0, Number.NaN, 0, 0, 0, 1]))).toThrow(/singular/);
    const projective = mat4();
    projective[14] = 0.5;
    expect(() => invert4(projective)).toThrow(/last row/);
  });
});

describe('nearestRotationQuat', () => {
  it('returns the rotation itself for a rotation matrix, at every angle', () => {
    const r = random(11);
    for (let i = 0; i < 500; i++) {
      const axis = randomAxis(r);
      const angle = i % 5 === 0 ? Math.PI : i % 5 === 1 ? Math.PI - 1e-9 * r() : between(r, -Math.PI, Math.PI);
      const m = rigid(axis, angle);
      const q = nearestRotationQuat(m);
      expect(Math.abs(Math.hypot(...q) - 1)).toBeLessThan(1e-15);
      expect(maxDifference(mat4FromQuat(q), m)).toBeLessThan(2e-15);
    }
  });

  it('handles half turns about the axes and the diagonals exactly', () => {
    const h = Math.SQRT1_2;
    const cases: [number[], Quat][] = [
      [
        [1, 0, 0, 0, -1, 0, 0, 0, -1],
        [0, 1, 0, 0],
      ],
      [
        [-1, 0, 0, 0, 1, 0, 0, 0, -1],
        [0, 0, 1, 0],
      ],
      [
        [-1, 0, 0, 0, -1, 0, 0, 0, 1],
        [0, 0, 0, 1],
      ],
      [
        [0, 1, 0, 1, 0, 0, 0, 0, -1],
        [0, h, h, 0],
      ],
      [
        [0, 0, -1, 0, -1, 0, -1, 0, 0],
        [0, h, 0, -h],
      ],
    ];
    for (const [m, q] of cases) expect(1 - Math.abs(qdot(nearestRotationQuat(affine(m)), q))).toBeLessThan(1e-15);
  });

  it('is the polar factor of a scaled and sheared matrix (Higham 1986 iteration as the second opinion)', () => {
    const r = random(12);
    for (let i = 0; i < 300; i++) {
      const m = mul4(randomRigid(r, 0), randomStretch(r));
      expect(maxDifference(mat4FromQuat(nearestRotationQuat(m)), polarByNewton(m))).toBeLessThan(1e-13);
    }
  });

  it('is nearer than any other rotation tried, near and far', () => {
    const r = random(13);
    for (let i = 0; i < 100; i++) {
      const m = mul4(randomRigid(r, 0), randomStretch(r));
      const best = mat4FromQuat(nearestRotationQuat(m));
      const d = frobenius(m, best);
      for (const angle of [1e-3, 0.05, 1, 3]) expect(frobenius(m, mul4(rigid(randomAxis(r), angle), best))).toBeGreaterThan(d);
    }
  });

  it('does not depend on the size of the matrix', () => {
    const r = random(14);
    const m = mul4(randomRigid(r, 0), randomStretch(r));
    const q = nearestRotationQuat(m);
    for (const s of [1e-9, 1e-3, 1e6]) expect(maxDifference(nearestRotationQuat(m.map((x) => x * s)), q)).toBeLessThan(1e-14);
  });

  it('gives a finite unit quaternion where the nearest rotation is not unique', () => {
    expect(nearestRotationQuat(new Float64Array(16))).toEqual([1, 0, 0, 0]);
    for (const m of [affine([1, 0, 0, 0, 0, 0, 0, 0, 0]), affine([-1, 0, 0, 0, -1, 0, 0, 0, -1]), affine([1, 0, 0, 0, 1, 0, 0, 0, -1])])
      expect(Math.abs(Math.hypot(...nearestRotationQuat(m)) - 1)).toBeLessThan(1e-15);
  });
});

describe('rotation3FromQuat', () => {
  it('needs no unit quaternion and writes where it is told', () => {
    const r = random(15);
    for (let i = 0; i < 50; i++) {
      const axis = randomAxis(r);
      const angle = between(r, -Math.PI, Math.PI);
      const l = between(r, 0.01, 50);
      const s = Math.sin(angle / 2) * l;
      const out = new Float64Array(12).fill(7);
      rotation3FromQuat(Math.cos(angle / 2) * l, axis[0] * s, axis[1] * s, axis[2] * s, out, 2);
      const m = rigid(axis, angle);
      expect(maxDifference(out, [7, 7, m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10], 7])).toBeLessThan(1e-14);
    }
  });
});

const IDENTITY3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

const dqs = (rig: SkinRig, pose: Float64Array, x: ArrayLike<number>, w: SkinWeights): Float64Array => skinDualQuaternion(x, w, boneDualQuaternions(rig, pose));

/** `n` vertices with 1…stride random influences of positive weight that do not sum to one. */
function randomWeights(r: Random, n: number, bones: number, stride: number): [number, number][][] {
  return Array.from({ length: n }, () => {
    const free = Array.from({ length: bones }, (_, i) => i);
    return Array.from({ length: 1 + Math.floor(r() * stride) }, (): [number, number] => [free.splice(Math.floor(r() * free.length), 1)[0], between(r, 0.02, 1)]);
  });
}

/** A rig whose bones are posed with rotation, translation, scale and shear. */
function stretchedRig(r: Random, bones: number): { rig: SkinRig; pose: Float64Array } {
  return { rig: rigOf(Array.from({ length: bones }, () => randomRigid(r))), pose: flat(Array.from({ length: bones }, () => mul4(randomRigid(r), randomStretch(r)))) };
}

/** Every unit dual quaternion within a quarter turn of the others, so that the signs are unambiguous. */
function gentleScrews(r: Random, bones: number) {
  return Array.from({ length: bones }, () => ({ axis: randomAxis(r), angle: between(r, -1.5, 1.5), t: [between(r, -1, 1), between(r, -1, 1), between(r, -1, 1)] }));
}

describe('1. linear blend skinning', () => {
  it('is the weighted mean of the bones acting on the vertex', () => {
    const r = random(21);
    const { rig, pose } = stretchedRig(r, 12);
    const D = deformMatrices(rig, pose);
    const slots = randomWeights(r, 200, 12, 6);
    const x = randomPoints(r, 200);
    const got = skinLinear(x, weightsOf(slots, 6), D);
    slots.forEach((s, v) => {
      const total = s.reduce((a, [, w]) => a + w, 0);
      const want = [0, 0, 0];
      for (const [b, w] of s) apply(D.subarray(b * 16), x, v).forEach((c, k) => (want[k] += (w / total) * c));
      expect(maxDifference(got.subarray(v * 3, v * 3 + 3), want)).toBeLessThan(1e-13);
    });
  });

  it('does not depend on a common factor of the weights, nor does dual quaternion skinning', () => {
    const r = random(22);
    const { rig, pose } = stretchedRig(r, 10);
    const slots = randomWeights(r, 100, 10, 5);
    const x = randomPoints(r, 100);
    const D = deformMatrices(rig, pose);
    const bones = boneDualQuaternions(rig, pose);
    const w = weightsOf(slots);
    for (const factor of [0.01, 0.37, 250]) {
      const scaled = { ...w, value: w.value.map((a) => a * factor) };
      expect(maxDifference(skinLinear(x, scaled, D), skinLinear(x, w, D))).toBeLessThan(1e-13);
      expect(maxDifference(skinDualQuaternion(x, scaled, bones), skinDualQuaternion(x, w, bones))).toBeLessThan(1e-13);
      expect(maxDifference(vertexRotations(scaled, bones, 100), vertexRotations(w, bones, 100))).toBeLessThan(1e-14);
    }
  });
});

describe('2. dual quaternion skinning', () => {
  it('puts a vertex with one influence where D puts it: rigid, float32 noise, scale, shear, half turns', () => {
    const r = random(31);
    const kinds: ((r: Random) => Float64Array)[] = [
      (q) => randomRigid(q),
      (q) => Float64Array.from(Float32Array.from(randomRigid(q))),
      (q) => randomRigid(q).map((a, i) => (i < 12 && i % 4 < 3 ? a + between(q, -1e-5, 1e-5) : a)),
      (q) => mul4(randomRigid(q), affine([between(q, 0.01, 100), 0, 0, 0, between(q, 0.01, 100), 0, 0, 0, between(q, 0.01, 100)])),
      (q) => mul4(randomRigid(q), randomStretch(q)),
      (q) => mul4(rigid(randomAxis(q), Math.PI, [1, -2, 0.5]), randomStretch(q)),
      (q) => {
        // any matrix with a positive determinant, however skewed
        for (;;) {
          const m = affine(
            Array.from({ length: 9 }, () => between(q, -2, 2)),
            [between(q, -3, 3), 0, 1],
          );
          if (det3(m) > 1e-3) return m;
        }
      },
    ];
    for (const kind of kinds) {
      const n = 60;
      const rig = rigOf(Array.from({ length: n }, () => Float64Array.from(Float32Array.from(randomRigid(r)))));
      const pose = flat(Array.from({ length: n }, () => kind(r)));
      const D = deformMatrices(rig, pose);
      const x = randomPoints(r, n, 2);
      const got = dqs(rig, pose, x, weightsOf(Array.from({ length: n }, (_, b): [number, number][] => [[b, between(r, 0.1, 1)]])));
      for (let v = 0; v < n; v++) {
        expect(det3(D.subarray(v * 16))).toBeGreaterThan(0);
        expect(maxDifference(got.subarray(v * 3, v * 3 + 3), apply(D.subarray(v * 16), x, v))).toBeLessThan(1e-11);
      }
    }
  });

  it('is exact for one influence even where the determinant is zero or negative', () => {
    const rig = rigOf([translation([0.2, 0.1, 0]), translation([0, 1, 0]), translation([0, 0, 1])]);
    const pose = flat([affine([1, 0, 0, 0, 1, 0, 0, 0, -1], [1, 2, 3]), affine([1, 0, 0, 0, 1, 0, 0, 0, 0]), affine([0, 0, 0, 0, 0, 0, 0, 0, 0], [4, 5, 6])]);
    const x = randomPoints(random(32), 3);
    const D = deformMatrices(rig, pose);
    const got = dqs(rig, pose, x, weightsOf([[[0, 1]], [[1, 1]], [[2, 1]]]));
    for (let v = 0; v < 3; v++) expect(maxDifference(got.subarray(v * 3, v * 3 + 3), apply(D.subarray(v * 16), x, v))).toBeLessThan(1e-14);
  });

  it('moves the vertices of a rigid bone rigidly', () => {
    const r = random(33);
    const rig = rigOf([randomRigid(r)]);
    const x = randomPoints(r, 40);
    const got = dqs(rig, randomRigid(r), x, weightsOf(Array.from({ length: 40 }, (): [number, number][] => [[0, 1]])));
    const gap = (p: Float64Array, a: number, b: number) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
    for (let a = 0; a < 40; a++) for (let b = 0; b < a; b++) expect(Math.abs(gap(got, a, b) - gap(x, a, b))).toBeLessThan(1e-14);
  });

  it('is the normalised sum of unit dual quaternions (paper, equation 11), evaluated by its definition', () => {
    const r = random(34);
    const screws = gentleScrews(r, 10);
    const rest = screws.map(() => randomRigid(r));
    const rig = rigOf(rest);
    const pose = flat(screws.map(({ axis, angle, t }, b) => mul4(rigid(axis, angle, t), rest[b])));
    const slots = randomWeights(r, 300, 10, 6);
    const x = randomPoints(r, 300);
    const got = dqs(rig, pose, x, weightsOf(slots));
    slots.forEach((s, v) => {
      const parts = s.map(([b, weight]) => ({ q: screw(screws[b].axis, screws[b].angle, screws[b].t), weight }));
      expect(maxDifference(got.subarray(v * 3, v * 3 + 3), blendByDefinition(parts, x.subarray(v * 3)))).toBeLessThan(1e-13);
    });
  });

  it('blends scale and shear in a first phase about each bone’s joint (paper, section 4.2)', () => {
    const r = random(35);
    const motions = gentleScrews(r, 8);
    const rest = motions.map(() => randomRigid(r));
    // D = M · (h + S (x − h)) with S symmetric positive definite, so that M is the rigid part by construction.
    const S = motions.map(() => {
      const u = randomRigid(r, 0);
      const scale = affine([between(r, 0.4, 2), 0, 0, 0, between(r, 0.4, 2), 0, 0, 0, between(r, 0.4, 2)]);
      const transposed = affine([u[0], u[4], u[8], u[1], u[5], u[9], u[2], u[6], u[10]]);
      return mul4(mul4(u, scale), transposed);
    });
    const joint = rest.map((m) => [m[3], m[7], m[11]]);
    const E = S.map((s, b) => mul4(mul4(translation(joint[b]), s), translation(joint[b].map((c) => -c))));
    const pose = flat(motions.map(({ axis, angle, t }, b) => mul4(mul4(rigid(axis, angle, t), E[b]), rest[b])));
    const slots = randomWeights(r, 200, 8, 4);
    const x = randomPoints(r, 200);
    const got = dqs(rigOf(rest), pose, x, weightsOf(slots));
    slots.forEach((s, v) => {
      const total = s.reduce((a, [, w]) => a + w, 0);
      const first = [0, 0, 0];
      for (const [b, w] of s) apply(E[b], x, v).forEach((c, k) => (first[k] += (w / total) * c));
      const parts = s.map(([b, weight]) => ({ q: screw(motions[b].axis, motions[b].angle, motions[b].t), weight }));
      expect(maxDifference(got.subarray(v * 3, v * 3 + 3), blendByDefinition(parts, first))).toBeLessThan(1e-12);
    });
  });

  it('applies D when all influences share it, whatever their joints, scale and shear included', () => {
    const r = random(36);
    const rest = Array.from({ length: 6 }, () => randomRigid(r));
    const D = mul4(randomRigid(r), randomStretch(r));
    const slots = randomWeights(r, 50, 6, 6);
    const x = randomPoints(r, 50);
    const got = dqs(rigOf(rest), flat(rest.map((m) => mul4(D, m))), x, weightsOf(slots));
    for (let v = 0; v < 50; v++) expect(maxDifference(got.subarray(v * 3, v * 3 + 3), apply(D, x, v))).toBeLessThan(1e-13);
  });

  it('does not depend on where the armature stands: moving everything moves the result, scale and shear included', () => {
    const r = random(37);
    const { rig, pose } = stretchedRig(r, 8);
    const bonesOf = (m: Float64Array) => Array.from({ length: 8 }, (_, b) => m.slice(b * 16, b * 16 + 16));
    const w = weightsOf(randomWeights(r, 100, 8, 5));
    const x = randomPoints(r, 100);
    const G = randomRigid(r, 5);
    const movedX = Float64Array.from(Array.from({ length: 100 }, (_, v) => apply(G, x, v)).flat());
    const here = dqs(rig, pose, x, w);
    const there = dqs(rigOf(bonesOf(rig.rest).map((m) => mul4(G, m))), flat(bonesOf(pose).map((m) => mul4(G, m))), movedX, w);
    for (let v = 0; v < 100; v++) expect(maxDifference(there.subarray(v * 3, v * 3 + 3), apply(G, here, v))).toBeLessThan(1e-12);
  });

  it('keeps the radius of a twisted limb, where linear blending collapses it', () => {
    const rig = rigOf([translation([0, 0, 0]), translation([1, 0, 0])]);
    for (const angle of [Math.PI / 2, 3, Math.PI]) {
      const pose = flat([translation([0, 0, 0]), rigid([1, 0, 0], angle, [1, 0, 0])]);
      const w = weightsOf([
        [
          [0, 0.5],
          [1, 0.5],
        ],
      ]);
      const x = [1, 0.1, 0];
      const d = dqs(rig, pose, x, w);
      const l = skinLinear(x, w, deformMatrices(rig, pose));
      expect(Math.hypot(d[1], d[2])).toBeCloseTo(0.1, 14);
      expect(Math.hypot(l[1], l[2])).toBeCloseTo(0.1 * Math.cos(angle / 2), 14);
      expect(Math.abs(Math.atan2(d[2], d[1]))).toBeCloseTo(angle / 2, 12);
    }
  });
});

describe('3. vertex rotations', () => {
  it('is the rotation nearest to D for one influence, and always a rotation', () => {
    const r = random(41);
    const { rig, pose } = stretchedRig(r, 20);
    const D = deformMatrices(rig, pose);
    const bones = boneDualQuaternions(rig, pose);
    const single = vertexRotations(weightsOf(Array.from({ length: 20 }, (_, b): [number, number][] => [[b, 0.7]])), bones, 20);
    for (let b = 0; b < 20; b++) {
      const p = polarByNewton(D.subarray(b * 16, b * 16 + 16));
      expect(maxDifference(single.subarray(b * 9, b * 9 + 9), [p[0], p[1], p[2], p[4], p[5], p[6], p[8], p[9], p[10]])).toBeLessThan(1e-12);
    }
    const blended = vertexRotations(weightsOf(randomWeights(r, 100, 20, 8)), bones, 100);
    for (let v = 0; v < 100; v++) {
      const m = blended.subarray(v * 9, v * 9 + 9);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) expect(Math.abs(m[i * 3] * m[j * 3] + m[i * 3 + 1] * m[j * 3 + 1] + m[i * 3 + 2] * m[j * 3 + 2] - (i === j ? 1 : 0))).toBeLessThan(1e-14);
      expect(det3(affine(Array.from(m)))).toBeCloseTo(1, 13);
    }
  });

  it('is the rotation the vertices undergo: for rigid bones, neighbours with equal weights differ by it', () => {
    const r = random(42);
    const rest = Array.from({ length: 5 }, () => randomRigid(r));
    const rig = rigOf(rest);
    const pose = flat(rest.map(() => randomRigid(r)));
    const slots = randomWeights(r, 60, 5, 4);
    const x = randomPoints(r, 60);
    const step = randomPoints(r, 60);
    const bones = boneDualQuaternions(rig, pose);
    const w = weightsOf(slots);
    const a = skinDualQuaternion(x, w, bones);
    const b = skinDualQuaternion(
      x.map((c, i) => c + step[i]),
      w,
      bones,
    );
    const R = vertexRotations(w, bones, 60);
    for (let v = 0; v < 60; v++) {
      const turned = apply(affine(Array.from(R.subarray(v * 9, v * 9 + 9))), step, v);
      expect(
        maxDifference(
          b.subarray(v * 3, v * 3 + 3).map((c, k) => c - a[v * 3 + k]),
          turned,
        ),
      ).toBeLessThan(1e-13);
    }
  });
});

describe('4. vertices without a meaningful influence', () => {
  const rig = rigOf([translation([0, 0, 0]), translation([0, 0, 1])]);
  const turn = rigid([0, 0, 1], 1, [5, 0, 0]);
  const pose = flat([turn, mul4(turn, translation([0, 0, 1]))]); // both bones deform by `turn`

  it('stay at the bind position with the identity rotation, for tiny, zero, negative and missing weights', () => {
    const w = weightsOf(
      [
        [[0, 1e-4]],
        [
          [0, 5e-5],
          [1, 5e-5],
        ],
        [
          [0, 1e-9],
          [1, 1e-12],
        ],
        [
          [0, 0],
          [1, -3],
        ],
        [],
        [[0, 1e-300]],
        [
          [0, 9e-5],
          [1, -1],
        ],
      ],
      2,
    );
    const x = randomPoints(random(51), 7);
    const bones = boneDualQuaternions(rig, pose);
    expect(skinLinear(x, w, deformMatrices(rig, pose))).toEqual(x);
    expect(skinDualQuaternion(x, w, bones)).toEqual(x);
    const R = vertexRotations(w, bones, 7);
    for (let v = 0; v < 7; v++) expect(Array.from(R.subarray(v * 9, v * 9 + 9))).toEqual(IDENTITY3);
  });

  it('move with their bones just above the limit', () => {
    const w = weightsOf([
      [[0, 1.0001e-4]],
      [
        [0, 5.1e-5],
        [1, 5e-5],
      ],
    ]);
    const x = randomPoints(random(52), 2);
    const bones = boneDualQuaternions(rig, pose);
    const R = vertexRotations(w, bones, 2);
    for (const got of [skinLinear(x, w, deformMatrices(rig, pose)), skinDualQuaternion(x, w, bones)])
      for (let v = 0; v < 2; v++) expect(maxDifference(got.subarray(v * 3, v * 3 + 3), apply(turn, x, v))).toBeLessThan(1e-14);
    for (let v = 0; v < 2; v++) expect(R[v * 9]).toBeCloseTo(Math.cos(1), 14);
  });
});

describe('5. ignored slots', () => {
  it('unused slots and weights that are not positive change nothing, wherever they stand', () => {
    const r = random(61);
    const { rig, pose } = stretchedRig(r, 6);
    const D = deformMatrices(rig, pose);
    const bones = boneDualQuaternions(rig, pose);
    const slots = randomWeights(r, 80, 6, 4);
    const x = randomPoints(r, 80);
    const junk: [number, number][] = [
      [-1, 0.8],
      [2, 0],
      [3, -0.5],
      [4, NaN],
      [-1, NaN],
      [999, 0],
    ];
    const padded = slots.map((s) => {
      const out = [...s];
      for (const j of junk) out.splice(Math.floor(r() * (out.length + 1)), 0, j);
      return out;
    });
    const clean = weightsOf(slots);
    const dirty = weightsOf(padded);
    expect(skinLinear(x, dirty, D)).toEqual(skinLinear(x, clean, D));
    expect(skinDualQuaternion(x, dirty, bones)).toEqual(skinDualQuaternion(x, clean, bones));
    expect(vertexRotations(dirty, bones, 80)).toEqual(vertexRotations(clean, bones, 80));
  });

  it('the order of the slots does not matter, even where no signs suit every pair of bones', () => {
    const r = random(62);
    const { rig, pose } = stretchedRig(r, 12);
    const slots = randomWeights(r, 300, 12, 8);
    const x = randomPoints(r, 300);
    const bones = boneDualQuaternions(rig, pose);
    const forward = weightsOf(slots, 8);
    const backward = weightsOf(
      slots.map((s) => [...s].reverse()),
      8,
    );
    expect(maxDifference(skinDualQuaternion(x, backward, bones), skinDualQuaternion(x, forward, bones))).toBeLessThan(1e-11);
  });

  it('the order of the slots does not matter for equal largest weights either', () => {
    const r = random(31);
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (let i = 0; i < 300; i++) {
      const rig = rigOf([translation([0, 0, 0]), translation([0.2, 0, 0]), translation([0, 0.2, 0])]);
      const bones = boneDualQuaternions(rig, flat([randomRigid(r), randomRigid(r), randomRigid(r)]));
      const p = randomPoints(r, 1);
      const [first, ...others] = orders.map((o) => skinDualQuaternion(p, weightsOf([o.map((b): [number, number] => [b, 1 / 3])]), bones));
      for (const x of others) expect(maxDifference(x, first)).toBeLessThan(1e-12);
    }
  });

  it('refuses weights that do not fit the rig or the positions', () => {
    const rig = rigOf([translation([0, 0, 0])]);
    const bones = boneDualQuaternions(rig, rig.rest);
    expect(() => skinDualQuaternion([0, 0, 0], weightsOf([[[1, 1]]]), bones)).toThrow(/bone 1 of 1/);
    expect(() => skinLinear([0, 0, 0, 1, 1, 1], weightsOf([[[0, 1]]]), deformMatrices(rig, rig.rest))).toThrow(/fewer than 2/);
    expect(() => skinLinear([0, 0], weightsOf([[[0, 1]]]), deformMatrices(rig, rig.rest))).toThrow(/3 numbers per vertex/);
  });
});

describe('6. opposite signs of one rotation', () => {
  it('a negated dual quaternion blends as the same motion', () => {
    const r = random(71);
    const { rig, pose } = stretchedRig(r, 8);
    const w = weightsOf(randomWeights(r, 100, 8, 5));
    const x = randomPoints(r, 100);
    const bones = boneDualQuaternions(rig, pose);
    for (let i = 0; i < 20; i++) {
      const flips = Array.from({ length: 8 }, () => r() < 0.5);
      const negated = { ...bones, rigid: bones.rigid.map((q, k) => (flips[k >> 3] ? -q : q)) };
      expect(maxDifference(skinDualQuaternion(x, w, negated), skinDualQuaternion(x, w, bones))).toBeLessThan(1e-13);
      expect(maxDifference(vertexRotations(w, negated, 100), vertexRotations(w, bones, 100))).toBeLessThan(1e-13);
    }
  });

  it('two bones a hair’s breadth either side of a half turn blend to the half turn, not to no turn', () => {
    const r = random(72);
    const rig = rigOf([translation([0, 0, 0]), translation([0, 0, 0])]);
    const w = weightsOf([
      [
        [0, 0.5],
        [1, 0.5],
      ],
    ]);
    let opposite = 0;
    for (let i = 0; i < 50; i++) {
      const axis = randomAxis(r);
      const bones = boneDualQuaternions(rig, flat([rigid(axis, Math.PI - 1e-6), rigid(axis, Math.PI + 1e-6)]));
      let dot = 0;
      for (let k = 0; k < 4; k++) dot += bones.rigid[k] * bones.rigid[8 + k];
      if (dot < 0) opposite++;
      const m = rigid(axis, Math.PI);
      expect(maxDifference(vertexRotations(w, bones, 1), [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]])).toBeLessThan(1e-14);
    }
    expect(opposite).toBe(50); // the case really occurs
  });
});

describe('7. determinism, inputs and NaN', () => {
  it('gives the same bits twice and leaves its inputs alone', () => {
    const r = random(81);
    const { rig, pose } = stretchedRig(r, 10);
    const w = weightsOf(randomWeights(r, 100, 10, 6));
    const x = randomPoints(r, 100);
    const before = JSON.stringify([Array.from(rig.rest), Array.from(pose), Array.from(w.index), Array.from(w.value), Array.from(x)]);
    const run = () => {
      const bones = boneDualQuaternions(rig, pose);
      const stored = JSON.stringify([Array.from(bones.rigid), Array.from(bones.stretch)]);
      const out = [skinLinear(x, w, deformMatrices(rig, pose)), skinDualQuaternion(x, w, bones), vertexRotations(w, bones, 100)];
      expect(JSON.stringify([Array.from(bones.rigid), Array.from(bones.stretch)])).toBe(stored);
      return out;
    };
    expect(run()).toEqual(run());
    expect(JSON.stringify([Array.from(rig.rest), Array.from(pose), Array.from(w.index), Array.from(w.value), Array.from(x)])).toBe(before);
  });

  it('stays finite for relative half turns, identities and collapsed bones in every mix', () => {
    const r = random(82);
    const poses = [
      ...[[1, 0, 0], [0, 1, 0], [0, 0, 1], randomAxis(r), randomAxis(r)].map((a) => rigid(a, Math.PI, [0.1, 0.2, 0.3])),
      affine([1, 0, 0, 0, -1, 0, 0, 0, -1]),
      affine([-1, 0, 0, 0, -1, 0, 0, 0, 1]),
      translation([0, 0, 0]),
      affine([0, 0, 0, 0, 0, 0, 0, 0, 0], [1, 1, 1]),
    ];
    const rig = rigOf(poses.map(() => translation([0, 0, 0])));
    const bones = boneDualQuaternions(rig, flat(poses));
    const n = 400;
    const w = weightsOf(Array.from({ length: n }, (_, v): [number, number][] => poses.map((_, b) => [b, (v >> (b % 9)) & 1 ? (v % 2 ? 0.25 : between(r, 0.001, 1)) : 0])));
    const x = randomPoints(r, n);
    for (const out of [skinLinear(x, w, deformMatrices(rig, flat(poses))), skinDualQuaternion(x, w, bones), vertexRotations(w, bones, n)]) {
      expect(out.every(Number.isFinite)).toBe(true);
      expect(out.every((c) => Math.abs(c) < 5)).toBe(true);
    }
  });

  it('rest pose in, bind positions out', () => {
    const r = random(83);
    const rig = rigOf(Array.from({ length: 6 }, () => Float64Array.from(Float32Array.from(randomRigid(r)))));
    const x = randomPoints(r, 50);
    expect(maxDifference(dqs(rig, rig.rest, x, weightsOf(randomWeights(r, 50, 6, 4))), x)).toBeLessThan(1e-14);
  });
});

describe('skin()', () => {
  it('chooses the mode, and the hybrid lies between the two', () => {
    const r = random(91);
    const { rig, pose } = stretchedRig(r, 5);
    const w = weightsOf(randomWeights(r, 3, 5, 3));
    const x = randomPoints(r, 3);
    const l = skin('linear', rig, pose, x, w);
    const d = skin('dual-quaternion', rig, pose, x, w);
    expect(l).toEqual(skinLinear(x, w, deformMatrices(rig, pose)));
    expect(d).toEqual(dqs(rig, pose, x, w));
    const h = skin('hybrid', rig, pose, x, w, [0, 1, 0.25]);
    for (let k = 0; k < 3; k++) {
      expect(h[k]).toBe(l[k]);
      expect(h[3 + k]).toBe(d[3 + k]);
      expect(h[6 + k]).toBeCloseTo(0.75 * l[6 + k] + 0.25 * d[6 + k], 14);
    }
    expect(() => skin('hybrid', rig, pose, x, w)).toThrow(/alpha/);
  });
});

describe('8. speed', () => {
  it('skins 13,380 vertices with 8 influences and 160 bones in less than 50 ms of processor time', () => {
    const r = random(101);
    const n = 13380;
    const { rig, pose } = stretchedRig(r, 160);
    const w: SkinWeights = { stride: 8, index: Int32Array.from({ length: n * 8 }, () => Math.floor(r() * 160)), value: Float64Array.from({ length: n * 8 }, () => between(r, 0.01, 1)) };
    const x = randomPoints(r, n);
    // Processor time, not the clock: at load 30 on 4 vCPUs the clock says 75 to 172 ms for 10 to 17 ms of work, because
    // the process waits for a core. The best of several runs leaves out the first ones, before the code is compiled.
    let best = Infinity;
    for (let i = 0; i < 8; i++) {
      const start = process.cpuUsage();
      const bones = boneDualQuaternions(rig, pose);
      skinDualQuaternion(x, w, bones);
      vertexRotations(w, bones, n);
      const { user, system } = process.cpuUsage(start);
      best = Math.min(best, (user + system) / 1000);
    }
    expect(best).toBeLessThan(50);
  });
});

/**
 * How close can dual quaternion skinning come to the stored positions? For a vertex with ONE influence there is no
 * choice to make: item 2 says it lands where D puts it, which is also what linear skinning gives. On those vertices the
 * stored dual quaternion positions are up to 0.023 mm away from the stored linear ones, so this much difference is in
 * the stored data and no implementation of item 2 can remove it. The test therefore also checks those vertices against
 * the stored linear positions, where the agreement is at the level of float32 rounding.
 */
const exportsDir = path.join(paths.output, '_deformation');
const withRig = fs.existsSync(exportsDir) ? fs.readdirSync(exportsDir).filter((id) => fs.existsSync(path.join(exportsDir, id, 'rig', 'rig.json'))) : [];
/** An export in this directory can be older than the format, and `readRigExport` refuses it: it says nothing about skinning. */
const namesFormat = (id: string) => (JSON.parse(fs.readFileSync(path.join(exportsDir, id, 'rig', 'rig.json'), 'utf8')) as { schema?: unknown }).schema === RIG_EXPORT_SCHEMA;
const stored = withRig.filter(namesFormat);
const older = withRig.filter((id) => !stored.includes(id));
const leftOut = older.length ? ` (left out, older than ${RIG_EXPORT_SCHEMA}, export again: ${older.join(', ')})` : '';

describe.skipIf(!stored.length)(`9. the positions Blender computed, on every stored rig export${leftOut}`, () => {
  it('all poses of the generated and the reference body: linear within 0.001 mm, dual quaternion within 0.05 mm and 0.003 mm of what the stored data disagree about', () => {
    for (const id of stored.sort()) {
      const ex = readRigExport(path.join(exportsDir, id, 'rig'));
      for (const which of ['generated', 'reference'] as const) {
        const { rig, weights, bind, poses } = ex[which];
        const { stride, index, value } = weights;
        const single: number[] = [];
        for (let v = 0; v < bind.length / 3; v++) {
          let used = 0;
          for (let k = v * stride; k < (v + 1) * stride; k++) if (index[k] >= 0 && value[k] > 0) used++;
          if (used === 1) single.push(v * 3, v * 3 + 1, v * 3 + 2);
        }
        const at = (p: Float64Array) => single.map((i) => p[i]);
        const mm = { dq: 0, linear: 0, singleToLinear: 0, storedSingle: 0 };
        expect(Object.keys(poses)).toHaveLength(6);
        for (const pose of Object.values(poses)) {
          const dq = skinDualQuaternion(bind, weights, boneDualQuaternions(rig, pose.boneMatrices));
          const linear = skinLinear(bind, weights, deformMatrices(rig, pose.boneMatrices));
          mm.dq = Math.max(mm.dq, 1000 * maxDifference(dq, pose.blenderDqs));
          mm.linear = Math.max(mm.linear, 1000 * maxDifference(linear, pose.blenderLbs));
          mm.singleToLinear = Math.max(mm.singleToLinear, 1000 * maxDifference(at(dq), at(pose.blenderLbs)));
          mm.storedSingle = Math.max(mm.storedSingle, 1000 * maxDifference(at(pose.blenderDqs), at(pose.blenderLbs)));
        }
        const name = `${id} ${which} ${JSON.stringify(mm)}`;
        expect(single.length, name).toBeGreaterThan(0);
        expect(mm.linear, name).toBeLessThan(0.001);
        expect(mm.singleToLinear, name).toBeLessThan(0.001);
        expect(mm.dq, name).toBeLessThan(0.05);
        // Beyond what the stored data disagree about on one-influence vertices, blending adds very little.
        expect(mm.dq, name).toBeLessThan(mm.storedSingle + 0.003);
      }
    }
  }, 240_000);
});
