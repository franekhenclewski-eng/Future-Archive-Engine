import { describe, expect, it } from 'vitest';
import { nearMotion } from '../src/core/near-motion.js';

type V3 = [number, number, number];
/** the rotation by `angle` round `axis` (Rodrigues), row by row */
function turn(axis: V3, angle: number): number[] {
  const l = Math.hypot(...axis),
    [x, y, z] = axis.map((v) => v / l),
    c = Math.cos(angle),
    s = Math.sin(angle),
    d = 1 - c;
  return [c + x * x * d, x * y * d - z * s, x * z * d + y * s, y * x * d + z * s, c + y * y * d, y * z * d - x * s, z * x * d - y * s, z * y * d + x * s, c + z * z * d];
}
const apply = (R: ArrayLike<number>, p: V3): V3 => [0, 3, 6].map((r) => R[r] * p[0] + R[r + 1] * p[1] + R[r + 2] * p[2]) as V3;
const point = (P: ArrayLike<number>, v: number): V3 => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
const minus = (p: V3, q: V3): V3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const each = (P: Float64Array, by: (p: V3, v: number) => V3) =>
  Float64Array.from({ length: P.length / 3 }, (_, v) => v).reduce((out, v) => (out.set(by(point(P, v), v), v * 3), out), new Float64Array(P.length));

describe('the motion near each point of a surface', () => {
  let s = 7;
  const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  // two sheets 30 mm apart, some of whose vertices move; the second also slides over the first; and all of it turns
  const n = 400;
  const NEAR = 0.05;
  const a = Float64Array.from({ length: n * 3 }, (_, k) => (k % 3 === 2 ? (k < n * 1.5 ? 0 : 0.03) : random() * 0.4));
  const whole = turn([1, 2, -1], 0.4);
  const b = each(a, (p, v) => apply(whole, [p[0] + (v >= n / 2 ? 0.004 : 0), p[1], p[2] + (v % 11 ? 0 : (random() - 0.5) * 0.02)]));
  const far = (P: Float64Array, v: number, w: number) => Math.hypot(...minus(point(P, v), point(P, w)));
  const near = Array.from({ length: n }, (_, v) => Array.from({ length: n }, (_, w) => w).filter((w) => far(a, v, w) <= NEAR || far(b, v, w) <= NEAR));

  it('is how far anything near a point in either pose moves, seen from the point and turned with its surroundings', () => {
    const { moves, turns } = nearMotion(a, b, NEAR);
    near.forEach((who, v) => {
      const R = turns.subarray(v * 9, v * 9 + 9);
      const seen = who.map((w) => Math.hypot(...minus(apply(R, minus(point(a, w), point(a, v))), minus(point(b, w), point(b, v)))));
      expect(moves[v]).toBeCloseTo(Math.max(...seen), 12);
    });
    expect(Math.max(...moves)).toBeGreaterThan(0.009);
  });

  it('turns with the surroundings: no turn beside it brings them closer to where they go', () => {
    const { turns } = nearMotion(a, b, NEAR);
    near.forEach((who, v) => {
      const R = turns.subarray(v * 9, v * 9 + 9);
      const mean = (P: Float64Array) => [0, 1, 2].map((k) => who.reduce((sum, w) => sum + P[w * 3 + k], 0) / who.length) as V3;
      const [ma, mb] = [mean(a), mean(b)];
      const left = (T: ArrayLike<number>) => who.reduce((sum, w) => sum + minus(apply(T, minus(point(a, w), ma)), minus(point(b, w), mb)).reduce((q, x) => q + x * x, 0), 0);
      // a rotation, not a mirror image
      const [x, y, z] = [0, 1, 2].map((k) => [R[k], R[k + 3], R[k + 6]] as V3);
      expect(x[0] * (y[1] * z[2] - y[2] * z[1]) + x[1] * (y[2] * z[0] - y[0] * z[2]) + x[2] * (y[0] * z[1] - y[1] * z[0])).toBeCloseTo(1, 12);
      const best = left(R);
      for (const axis of [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ] as V3[])
        // prettier-ignore
        for (const angle of [-0.01, 0.01]) {
          const D = turn(axis, angle);
          const T = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => D[r * 3] * R[c] + D[r * 3 + 1] * R[c + 3] + D[r * 3 + 2] * R[c + 6]));
          expect(left(T)).toBeGreaterThanOrEqual(best - 1e-15);
        }
    });
  });

  // Regression (second review of the garment fit): measured in the room, a held pose of a figure that travelled or turned
  // counted as motion, and its cloth flickered
  it('is nothing on a surface that travels and turns as one piece, however far', () => {
    const R = turn([-1, 1, 3], 1.1);
    const { moves, turns } = nearMotion(
      a,
      each(a, (p) => apply(R, [p[0] + 0.7, p[1] - 0.2, p[2] + 1.3])),
      NEAR,
    );
    expect(Math.max(...moves)).toBeLessThan(1e-12);
    // a point with others round it turns as they do; one alone, or two, say nothing about a turn
    near.forEach((who, v) => {
      if (who.filter((w) => far(a, v, w) <= NEAR).length > 5) R.forEach((x, k) => expect(turns[v * 9 + k]).toBeCloseTo(x, 6));
    });
  });

  it('is exactly nothing, and no turn, where nothing near moves, and does not see what moves further away', () => {
    const still = Float64Array.from([0, 0, 0, 0.1, 0, 0, 1, 0, 0]);
    const { moves, turns } = nearMotion(still, Float64Array.from([0, 0, 0, 0.1, 0, 0, 1, 0, 0.01]), 0.5);
    expect(Array.from(moves)).toEqual([0, 0, 0]);
    expect(Array.from(turns)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    // what comes near in the second pose alone counts
    expect(nearMotion(still, Float64Array.from([0, 0, 0, 0.1, 0, 0, 0.3, 0, 0]), 0.5).moves[0]).toBeGreaterThan(0.1);
  });

  it('answers for the points from a number on alone, the same', () => {
    const all = nearMotion(a, b, NEAR),
      some = nearMotion(a, b, NEAR, 150);
    expect(some.moves).toEqual(all.moves.slice(150));
    expect(some.turns).toEqual(all.turns.slice(150 * 9));
  });
});
