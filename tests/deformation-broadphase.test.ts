import { describe, expect, it } from 'vitest';
import { selfIntersectingPairs, trianglesIntersect } from '../src/engines/deformation/tri-intersect.js';
import { seededRandom } from '../src/engines/deformation/experiments.js';

/** Every pair of triangles sharing no vertex, tested directly: the reference the grid broad phase must reproduce. */
function bruteForce(X: ArrayLike<number>, tris: ArrayLike<number>, only?: Uint8Array): Array<[number, number]> {
  const nt = tris.length / 3;
  const out: Array<[number, number]> = [];
  for (let i = 0; i < nt; i++)
    for (let j = i + 1; j < nt; j++) {
      if (only && !only[i] && !only[j]) continue;
      const a = [tris[i * 3], tris[i * 3 + 1], tris[i * 3 + 2]];
      const b = [tris[j * 3], tris[j * 3 + 1], tris[j * 3 + 2]];
      if (a.some((v) => b.includes(v))) continue;
      if (trianglesIntersect(X, a[0] * 3, a[1] * 3, a[2] * 3, b[0] * 3, b[1] * 3, b[2] * 3)) out.push([i, j]);
    }
  return out;
}

describe('self-intersection broad phase (Part IV: numeric grid keys, each pair tested once)', () => {
  it('finds exactly the pairs a brute-force test finds, with and without a triangle filter', () => {
    const rnd = seededRandom(7);
    for (let trial = 0; trial < 6; trial++) {
      // random small triangles in a unit box, some large ones spanning many cells, and shared vertices
      const nv = 240;
      const X = new Float64Array(nv * 3);
      for (let i = 0; i < nv * 3; i++) X[i] = rnd();
      const tris: number[] = [];
      for (let t = 0; t < 70; t++) {
        const a = Math.floor(rnd() * nv);
        const near = (o: number) => {
          // a vertex near a: copy a's position with a small offset (small triangles), or any vertex (large ones)
          const v = (a + 1 + o + Math.floor(rnd() * 3)) % nv;
          if (t % 5) for (let k = 0; k < 3; k++) X[v * 3 + k] = X[a * 3 + k] + (rnd() - 0.5) * 0.25;
          return v;
        };
        tris.push(a, near(0), near(4));
      }
      const T = Int32Array.from(tris);
      const ref = bruteForce(X, T);
      expect(selfIntersectingPairs(X, T)).toEqual(ref);
      const only = Uint8Array.from({ length: T.length / 3 }, (_, i) => (i % 3 === 0 ? 1 : 0));
      expect(selfIntersectingPairs(X, T, only)).toEqual(bruteForce(X, T, only));
      if (trial === 0) expect(ref.length).toBeGreaterThan(5);
    }
    expect(selfIntersectingPairs(new Float64Array(0), new Int32Array(0))).toEqual([]);
  });
});
