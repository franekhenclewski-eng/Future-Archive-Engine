/**
 * Triangle–triangle intersection and a self-overlap broad phase (Stage III Part III, global stage 4).
 *
 * `trianglesIntersect` is the interval-overlap test on the line where the two triangle planes meet (Möller 1997,
 * "A Fast Triangle-Triangle Intersection Test"), in float64, written for this engine. Its conventions follow what the C10
 * measurement in Blender counts (`BVHTree.overlap`, `isect_tri_tri_v3`): coplanar pairs are not counted, and touching
 * intervals count as intersecting.
 *
 * `selfIntersectingPairs` finds every pair of triangles of one mesh that share no vertex and intersect, using a
 * uniform grid over triangle bounding boxes as the broad phase; the result does not depend on the grid.
 */

type V3 = [number, number, number];

function sub(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number): V3 {
  return [a[ao] - b[bo], a[ao + 1] - b[bo + 1], a[ao + 2] - b[bo + 2]];
}
function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Signed distances (times |n|) of three points from the plane through p0 with normal n. */
function sides(n: V3, P: ArrayLike<number>, p0: number, X: ArrayLike<number>, i0: number, i1: number, i2: number): V3 {
  const d = -(n[0] * P[p0] + n[1] * P[p0 + 1] + n[2] * P[p0 + 2]);
  const s = (o: number): number => n[0] * X[o] + n[1] * X[o + 1] + n[2] * X[o + 2] + d;
  return [s(i0), s(i1), s(i2)];
}

function oneSide(s: V3): boolean {
  return (s[0] > 0 && s[1] > 0 && s[2] > 0) || (s[0] < 0 && s[1] < 0 && s[2] < 0);
}

/** Interval of a triangle (projected vertex coordinates p, plane distances s) on the planes' intersection line. */
function interval(p: V3, s: V3): [number, number] | null {
  // the vertex alone on its side of the other plane
  let lone: number;
  if (s[0] * s[1] > 0) lone = 2;
  else if (s[0] * s[2] > 0) lone = 1;
  else if (s[1] * s[2] > 0 || s[0] !== 0) lone = 0;
  else if (s[1] !== 0) lone = 1;
  else if (s[2] !== 0) lone = 2;
  else return null;
  const a = (lone + 1) % 3,
    b = (lone + 2) % 3;
  const t = (o: number): number => (s[lone] === s[o] ? p[o] : p[lone] + ((p[o] - p[lone]) * s[lone]) / (s[lone] - s[o]));
  const t1 = t(a),
    t2 = t(b);
  return t1 <= t2 ? [t1, t2] : [t2, t1];
}

/**
 * Whether triangles (a0, a1, a2) and (b0, b1, b2) intersect; arguments are offsets (vertex index × 3) into X.
 * Coplanar triangles are reported as not intersecting.
 */
export function trianglesIntersect(X: ArrayLike<number>, a0: number, a1: number, a2: number, b0: number, b1: number, b2: number): boolean {
  const nA = cross(sub(X, a1, X, a0), sub(X, a2, X, a0));
  const sB = sides(nA, X, a0, X, b0, b1, b2);
  if (sB[0] === 0 && sB[1] === 0 && sB[2] === 0) return false;
  if (oneSide(sB)) return false;
  const nB = cross(sub(X, b1, X, b0), sub(X, b2, X, b0));
  const sA = sides(nB, X, b0, X, a0, a1, a2);
  if (sA[0] === 0 && sA[1] === 0 && sA[2] === 0) return false;
  if (oneSide(sA)) return false;
  const L = cross(nA, nB);
  // project on the largest axis of L (same order of intervals as projecting on L itself)
  const ax = Math.abs(L[0]) >= Math.abs(L[1]) && Math.abs(L[0]) >= Math.abs(L[2]) ? 0 : Math.abs(L[1]) >= Math.abs(L[2]) ? 1 : 2;
  if (L[ax] === 0) return false;
  const pa: V3 = [X[a0 + ax], X[a1 + ax], X[a2 + ax]];
  const pb: V3 = [X[b0 + ax], X[b1 + ax], X[b2 + ax]];
  const ia = interval(pa, sA);
  const ib = interval(pb, sB);
  if (!ia || !ib) return false;
  return !(ia[0] > ib[1] || ib[0] > ia[1]);
}

/**
 * Pairs [i, j] (i < j, sorted) of triangles that share no vertex and intersect. `tris` holds 3 vertex indices per
 * triangle; X holds 3 coordinates per vertex. With `only` (one flag per triangle), only pairs with at least one flagged
 * triangle are tested and returned.
 */
export function selfIntersectingPairs(X: ArrayLike<number>, tris: ArrayLike<number>, only?: Uint8Array): Array<[number, number]> {
  const nt = tris.length / 3;
  const lo = new Float64Array(nt * 3);
  const hi = new Float64Array(nt * 3);
  let sizeSum = 0;
  const gmin = [Infinity, Infinity, Infinity];
  const gmax = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      let mn = Infinity,
        mx = -Infinity;
      for (let c = 0; c < 3; c++) {
        const v = X[tris[t * 3 + c] * 3 + k];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      lo[t * 3 + k] = mn;
      hi[t * 3 + k] = mx;
      sizeSum += mx - mn;
      if (mn < gmin[k]) gmin[k] = mn;
      if (mx > gmax[k]) gmax[k] = mx;
    }
  }
  const cell = Math.max((sizeSum / Math.max(nt * 3, 1)) * 2, 1e-9);
  // integer cell ranges per triangle; a cell's key is a number (i + nx·(j + ny·k)), not a string (Part IV: the string
  // keys and a set of seen pairs took most of skin-contact's time, docs/deformation/PERFORMANCE.md "Part IV")
  const cLo = new Int32Array(nt * 3),
    cHi = new Int32Array(nt * 3);
  for (let t = 0; t < nt; t++)
    for (let k = 0; k < 3; k++) {
      cLo[t * 3 + k] = Math.floor((lo[t * 3 + k] - gmin[k]) / cell);
      cHi[t * 3 + k] = Math.floor((hi[t * 3 + k] - gmin[k]) / cell);
    }
  const nx = nt ? Math.floor((gmax[0] - gmin[0]) / cell) + 1 : 1,
    ny = nt ? Math.floor((gmax[1] - gmin[1]) / cell) + 1 : 1;
  const grid = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) {
    for (let i = cLo[t * 3]; i <= cHi[t * 3]; i++)
      for (let j = cLo[t * 3 + 1]; j <= cHi[t * 3 + 1]; j++)
        for (let k = cLo[t * 3 + 2]; k <= cHi[t * 3 + 2]; k++) {
          const kk = i + nx * (j + ny * k);
          const list = grid.get(kk);
          if (list) list.push(t);
          else grid.set(kk, [t]);
        }
  }
  const out: Array<[number, number]> = [];
  for (const [kk, list] of grid) {
    const ci = kk % nx,
      cj = Math.floor(kk / nx) % ny,
      ck = Math.floor(kk / (nx * ny));
    for (let p = 0; p < list.length; p++) {
      const a = list[p];
      for (let q = p + 1; q < list.length; q++) {
        const b = list[q];
        if (only && !only[a] && !only[b]) continue;
        // test a pair once: in the cell holding the low corner of the overlap of its two cell ranges (both triangles
        // cover that cell), instead of keeping a set of pairs seen
        if (Math.max(cLo[a * 3], cLo[b * 3]) !== ci || Math.max(cLo[a * 3 + 1], cLo[b * 3 + 1]) !== cj || Math.max(cLo[a * 3 + 2], cLo[b * 3 + 2]) !== ck) continue;
        const i = a < b ? a : b,
          j = a < b ? b : a;
        let overlap = true;
        for (let k = 0; k < 3 && overlap; k++) if (lo[i * 3 + k] > hi[j * 3 + k] || lo[j * 3 + k] > hi[i * 3 + k]) overlap = false;
        if (!overlap) continue;
        const i0 = tris[i * 3],
          i1 = tris[i * 3 + 1],
          i2 = tris[i * 3 + 2];
        const j0 = tris[j * 3],
          j1 = tris[j * 3 + 1],
          j2 = tris[j * 3 + 2];
        if (i0 === j0 || i0 === j1 || i0 === j2 || i1 === j0 || i1 === j1 || i1 === j2 || i2 === j0 || i2 === j1 || i2 === j2) continue;
        if (trianglesIntersect(X, i0 * 3, i1 * 3, i2 * 3, j0 * 3, j1 * 3, j2 * 3)) out.push([i, j]);
      }
    }
  }
  out.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  return out;
}
