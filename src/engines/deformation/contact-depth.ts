/**
 * How deep the skin of a posed body lies inside itself (Stage III Part VI, global stage 4; TEMPORAL.md §11). A measure,
 * not a corrective: it knows nothing of the correctives and is the same for every stack.
 *
 * A vertex is inside another part of the body where the winding number of the closed skin around it, without the
 * triangles that touch it, passes 1: on an outer surface it lies between 0 and 1 (½ where the skin is flat) and each
 * further layer around the vertex adds 1. Its depth is the distance to the nearest triangle that it is behind and that
 * is skin it has sunk into: one that faces it, or one that crosses a triangle of its own (in a tight fold those need not
 * face each other). Other triangles behind which it lies are its own surroundings. The search starts at the vertices of
 * the crossing triangle pairs and spreads over mesh edges as long as it finds vertices inside, so a patch that has sunk
 * in as a whole is counted, not only its rim, which is all that a count of crossing pairs sees.
 *
 * Solid angle of a triangle: van Oosterom and Strackee, "The solid angle of a plane triangle", 1983; the winding number
 * of a mesh as its sum: Jacobson, Kavan and Sorkine-Hornung, "Robust inside-outside segmentation using generalized
 * winding numbers", 2013; closest point: Ericson, "Real-Time Collision Detection" §5.1.5.
 */
import { closestPointOnTriangle } from './correctives/contact4.js';
import { vertexNormals } from './correctives/joint-volume.js';
import type { MeshTopology } from './topology.js';

/** Winding number of the mesh about vertex v, without the triangles that touch v. */
export function windingAt(X: ArrayLike<number>, tris: Int32Array, v: number): number {
  const px = X[3 * v],
    py = X[3 * v + 1],
    pz = X[3 * v + 2];
  let half = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const i = tris[t],
      j = tris[t + 1],
      k = tris[t + 2];
    if (i === v || j === v || k === v) continue;
    const ax = X[3 * i] - px,
      ay = X[3 * i + 1] - py,
      az = X[3 * i + 2] - pz;
    const bx = X[3 * j] - px,
      by = X[3 * j + 1] - py,
      bz = X[3 * j + 2] - pz;
    const cx = X[3 * k] - px,
      cy = X[3 * k + 1] - py,
      cz = X[3 * k + 2] - pz;
    const la = Math.sqrt(ax * ax + ay * ay + az * az),
      lb = Math.sqrt(bx * bx + by * by + bz * bz),
      lc = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    half += Math.atan2(det, la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb);
  }
  return half / (2 * Math.PI);
}

export interface ContactDepth {
  /** vertices inside another part of the body */
  inside: number;
  /** the deepest of them (m), and its vertex (−1: none) */
  max: number;
  vertex: number;
  /** summed depth of all of them (m) */
  sum: number;
}

/** Depth of the skin inside itself around the crossing triangle pairs `pairs` of positions X. */
export function contactDepth(topo: MeshTopology, X: ArrayLike<number>, pairs: Iterable<readonly [number, number]>): ContactDepth {
  const { tris, adj, adjStart, vertexCount } = topo;
  const seen = new Uint8Array(vertexCount);
  const queue: number[] = [];
  const add = (v: number): void => {
    if (seen[v]) return;
    seen[v] = 1;
    queue.push(v);
  };
  const crossing = new Map<number, Set<number>>();
  for (const [a, b] of pairs)
    for (const [t, other] of [
      [a, b],
      [b, a],
    ])
      for (let c = 0; c < 3; c++) {
        const v = tris[3 * t + c];
        add(v);
        const set = crossing.get(v);
        if (set) set.add(other);
        else crossing.set(v, new Set([other]));
      }
  const out: ContactDepth = { inside: 0, max: 0, vertex: -1, sum: 0 };
  if (!queue.length) return out;
  const N = vertexNormals(X, tris, vertexCount);
  const closest = new Float64Array(3);
  for (let q = 0; q < queue.length; q++) {
    const v = queue[q];
    if (!(windingAt(X, tris, v) > 1)) continue;
    out.inside++;
    for (let k = adjStart[v]; k < adjStart[v + 1]; k++) add(adj[k]);
    const own = crossing.get(v);
    const p = [X[3 * v], X[3 * v + 1], X[3 * v + 2]];
    let best = Infinity;
    for (let t = 0; t < tris.length; t += 3) {
      const i = tris[t] * 3,
        j = tris[t + 1] * 3,
        k = tris[t + 2] * 3;
      if (i === 3 * v || j === 3 * v || k === 3 * v) continue;
      const ux = X[j] - X[i],
        uy = X[j + 1] - X[i + 1],
        uz = X[j + 2] - X[i + 2];
      const wx = X[k] - X[i],
        wy = X[k + 1] - X[i + 1],
        wz = X[k + 2] - X[i + 2];
      const nx = uy * wz - uz * wy,
        ny = uz * wx - ux * wz,
        nz = ux * wy - uy * wx;
      if (nx * N[3 * v] + ny * N[3 * v + 1] + nz * N[3 * v + 2] >= 0 && !own?.has(t / 3)) continue; // its own surroundings
      if ((p[0] - X[i]) * nx + (p[1] - X[i + 1]) * ny + (p[2] - X[i + 2]) * nz >= 0) continue; // v is not behind it
      best = Math.min(best, closestPointOnTriangle(p, X, i, j, k, closest));
    }
    if (best === Infinity) continue;
    const d = Math.sqrt(best);
    out.sum += d;
    if (d > out.max) {
      out.max = d;
      out.vertex = v;
    }
  }
  return out;
}
