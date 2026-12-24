import { describe, expect, it } from 'vitest';
import { motionNear } from '../src/core/near-motion.js';

describe('the motion near each point of a surface', () => {
  let s = 7;
  const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  // two sheets 30 mm apart, some of whose vertices move; the second also slides over the first
  const n = 400;
  const a = Float64Array.from({ length: n * 3 }, (_, k) => (k % 3 === 2 ? (k < n * 1.5 ? 0 : 0.03) : random() * 0.4));
  const b = a.map((x, k) => x + (Math.floor(k / 3) % 11 ? 0 : (random() - 0.5) * 0.02) + (k >= n * 1.5 && k % 3 === 0 ? 0.004 : 0));
  const far = (P: Float64Array, v: number, w: number) => Math.hypot(P[v * 3] - P[w * 3], P[v * 3 + 1] - P[w * 3 + 1], P[v * 3 + 2] - P[w * 3 + 2]);
  const moved = Array.from({ length: n }, (_, v) => Math.hypot(b[v * 3] - a[v * 3], b[v * 3 + 1] - a[v * 3 + 1], b[v * 3 + 2] - a[v * 3 + 2]));
  const search = (near: number) => moved.map((_, v) => Math.max(...moved.filter((_, w) => far(a, v, w) <= near || far(b, v, w) <= near)));

  it('is the largest of every vertex near it in either of the two poses, as a search over all of them finds it', () => {
    for (const near of [0.01, 0.05]) expect(Array.from(motionNear(a, b, near))).toEqual(search(near).map((x) => expect.closeTo(x, 15)));
  });

  it('may stop at any motion that is enough, and never says less than that', () => {
    const enough = 0.005;
    const whole = search(0.05);
    motionNear(a, b, 0.05, enough).forEach((x, v) => {
      expect(x).toBeLessThanOrEqual(whole[v] + 1e-15);
      expect(x).toBeGreaterThanOrEqual(Math.min(enough, whole[v]) - 1e-15);
    });
  });

  it('is zero where nothing near moves', () => {
    const still = Float64Array.from([0, 0, 0, 1, 0, 0]);
    expect(Array.from(motionNear(still, Float64Array.from([0, 0, 0, 1, 0, 0.01]), 0.5))).toEqual([0, 0.01]);
  });
});
