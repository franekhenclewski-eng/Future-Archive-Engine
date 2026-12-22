/**
 * Helpers of tests/deformation-skinning.test.ts: seeded random rigs, and slow reference versions of the skinning methods
 * that share no code with src/engines/deformation/skinning.ts.
 */
import { invert4, mul4, type Mat4, type Quat } from '../src/engines/deformation/math.js';
import type { SkinRig, SkinWeights } from '../src/engines/deformation/skinning.js';

export type Random = () => number;

/** Uniform numbers in (0, 1): the "minimal standard" generator of Park & Miller 1988. */
export function random(seed: number): Random {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export const between = (r: Random, lo: number, hi: number): number => lo + (hi - lo) * r();

export function randomAxis(r: Random): [number, number, number] {
  for (;;) {
    const v = [between(r, -1, 1), between(r, -1, 1), between(r, -1, 1)];
    const l = Math.hypot(v[0], v[1], v[2]);
    if (l > 0.1 && l < 1) return [v[0] / l, v[1] / l, v[2] / l];
  }
}

/** 4×4 from three rows of a 3×3 block and a translation. */
export function affine(a: number[], t: number[] = [0, 0, 0]): Mat4 {
  return Float64Array.from([a[0], a[1], a[2], t[0], a[3], a[4], a[5], t[1], a[6], a[7], a[8], t[2], 0, 0, 0, 1]);
}

/** Rotation by `angle` about a unit axis (Rodrigues' formula), then a translation. */
export function rigid(axis: number[], angle: number, t: number[] = [0, 0, 0]): Mat4 {
  const [x, y, z] = axis;
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const d = 1 - c;
  return affine([c + d * x * x, d * x * y - s * z, d * x * z + s * y, d * x * y + s * z, c + d * y * y, d * y * z - s * x, d * x * z - s * y, d * y * z + s * x, c + d * z * z], t);
}

export const translation = (t: number[]): Mat4 => affine([1, 0, 0, 0, 1, 0, 0, 0, 1], t);

export function randomRigid(r: Random, reach = 2): Mat4 {
  return rigid(randomAxis(r), between(r, -Math.PI, Math.PI), [between(r, -reach, reach), between(r, -reach, reach), between(r, -reach, reach)]);
}

export function det3(m: ArrayLike<number>): number {
  return m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);
}

/** Scale and shear with a positive determinant, translation zero. */
export function randomStretch(r: Random): Mat4 {
  return affine([between(r, 0.3, 3), between(r, -0.4, 0.4), between(r, -0.4, 0.4), 0, between(r, 0.3, 3), between(r, -0.4, 0.4), 0, 0, between(r, 0.3, 3)]);
}

export function rigOf(rest: Mat4[]): SkinRig {
  const flat = new Float64Array(rest.length * 16);
  rest.forEach((m, i) => flat.set(m, i * 16));
  return { bones: rest.map((_, i) => `b${i}`), parents: rest.map((_, i) => i - 1), rest: flat };
}

export function flat(ms: Mat4[]): Float64Array {
  const out = new Float64Array(ms.length * 16);
  ms.forEach((m, i) => out.set(m, i * 16));
  return out;
}

/** Weights from [bone, weight] lists; missing slots are unused (−1). */
export function weightsOf(vertices: [number, number][][], stride = Math.max(1, ...vertices.map((v) => v.length))): SkinWeights {
  const index = new Int32Array(vertices.length * stride).fill(-1);
  const value = new Float64Array(vertices.length * stride);
  vertices.forEach((slots, v) =>
    slots.forEach(([b, x], k) => {
      index[v * stride + k] = b;
      value[v * stride + k] = x;
    }),
  );
  return { stride, index, value };
}

export function randomPoints(r: Random, n: number, reach = 1): Float64Array {
  return Float64Array.from({ length: n * 3 }, () => between(r, -reach, reach));
}

export function apply(m: ArrayLike<number>, p: ArrayLike<number>, v = 0): [number, number, number] {
  const [x, y, z] = [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];
  return [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
}

export function maxDifference(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) throw new Error(`lengths ${a.length} and ${b.length}`);
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (!(d <= m)) m = d; // keeps NaN visible
  }
  return m;
}

/**
 * Orthogonal polar factor by Higham's Newton iteration, X ← (X + X⁻ᵀ)/2 (Higham 1986): a second way to the nearest
 * rotation, for det > 0.
 */
export function polarByNewton(m: ArrayLike<number>): Mat4 {
  let x = Float64Array.from(m);
  x[3] = x[7] = x[11] = 0;
  for (let i = 0; i < 100; i++) {
    const inv = invert4(x);
    const next = Float64Array.from(x);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) next[r * 4 + c] = (x[r * 4 + c] + inv[c * 4 + r]) / 2;
    const change = maxDifference(next, x);
    x = next;
    if (change < 1e-15) break;
  }
  return x;
}

// --- Dual quaternions as in the paper's appendix A, with full normalisation: slow, literal, for comparison only. ---

export interface DualQuat {
  real: Quat;
  dual: Quat;
}

const qmul = (p: Quat, q: Quat): Quat => [
  p[0] * q[0] - p[1] * q[1] - p[2] * q[2] - p[3] * q[3],
  p[0] * q[1] + p[1] * q[0] + p[2] * q[3] - p[3] * q[2],
  p[0] * q[2] - p[1] * q[3] + p[2] * q[0] + p[3] * q[1],
  p[0] * q[3] + p[1] * q[2] - p[2] * q[1] + p[3] * q[0],
];
const qadd = (p: Quat, q: Quat): Quat => [p[0] + q[0], p[1] + q[1], p[2] + q[2], p[3] + q[3]];
const qscale = (p: Quat, s: number): Quat => [p[0] * s, p[1] * s, p[2] * s, p[3] * s];
export const qdot = (p: Quat, q: Quat): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3];

const dmul = (p: DualQuat, q: DualQuat): DualQuat => ({ real: qmul(p.real, q.real), dual: qadd(qmul(p.real, q.dual), qmul(p.dual, q.real)) });

/** "Turn about `axis`, then translate": t̂ · q₀ with t̂ = 1 + ε·½t. */
export function screw(axis: number[], angle: number, t: number[]): DualQuat {
  const s = Math.sin(angle / 2);
  return dmul({ real: [1, 0, 0, 0], dual: [0, t[0] / 2, t[1] / 2, t[2] / 2] }, { real: [Math.cos(angle / 2), axis[0] * s, axis[1] * s, axis[2] * s], dual: [0, 0, 0, 0] });
}

/** Equation 11 with algorithm 2 (pivot: the first), the dual norm of equation 22, and the sandwich q̂ v̂ (dual conj. q̂*). */
export function blendByDefinition(parts: { q: DualQuat; weight: number }[], v: ArrayLike<number>): [number, number, number] {
  let real: Quat = [0, 0, 0, 0];
  let dual: Quat = [0, 0, 0, 0];
  for (const { q, weight } of parts) {
    const s = qdot(q.real, parts[0].q.real) < 0 ? -weight : weight;
    real = qadd(real, qscale(q.real, s));
    dual = qadd(dual, qscale(q.dual, s));
  }
  const n0 = Math.hypot(...real);
  const ne = qdot(real, dual) / n0;
  // (real + ε·dual) · (1/n0 − ε·ne/n0²), the inverse of a dual number (lemma 7)
  const u: DualQuat = { real: qscale(real, 1 / n0), dual: qadd(qscale(dual, 1 / n0), qscale(real, -ne / (n0 * n0))) };
  const both: DualQuat = { real: [u.real[0], -u.real[1], -u.real[2], -u.real[3]], dual: [-u.dual[0], u.dual[1], u.dual[2], u.dual[3]] };
  const moved = dmul(dmul(u, { real: [1, 0, 0, 0], dual: [0, v[0], v[1], v[2]] }), both);
  return [moved.dual[1], moved.dual[2], moved.dual[3]];
}

export { mul4 };
