/**
 * Triangle meshes and nearest-surface queries (Stage III Part II, global stage 4). A bounding-volume hierarchy over the
 * triangles answers: the nearest surface point to a query point, the triangle it lies on with its barycentric
 * coordinates, the triangle's normal, the signed distance (positive on the side the normal points to) and the lateral
 * offset (how far the query point is from the normal line through the nearest point: ~0 over the surface, large beside
 * an open edge).
 *
 * This is the same query as Blender's BVHTree.find_nearest that the internal Stage 2 (global stage 3) measurements use
 * (appearance_gen `signed_to`): the sign comes from the normal of the nearest triangle, not from an angle-weighted
 * pseudo-normal, so the measurements reproduce internal Stage 2's definition. Positions are flat arrays
 * [x0, y0, z0, x1, …] in metres.
 */

export interface TriMesh {
  /** vertex positions, 3 per vertex */
  positions: Float64Array;
  /** triangle vertex indices, 3 per triangle */
  tris: Uint32Array;
}

export interface Nearest {
  /** triangle index */
  tri: number;
  /** barycentric coordinates of the nearest point on that triangle */
  bary: [number, number, number];
  /** nearest point */
  point: [number, number, number];
  /** unit normal of the triangle (winding order) */
  normal: [number, number, number];
  /** unsigned distance, m */
  distance: number;
  /** signed distance: positive on the normal's side, m */
  signed: number;
  /** offset of the query point from the normal line through the nearest point, m */
  lateral: number;
}

const LEAF = 4;

/** A static BVH over a mesh's triangles. Rebuild (or `refit`) when the positions change. */
export class MeshBvh {
  readonly mesh: TriMesh;
  /** node bounds: 6 per node (min xyz, max xyz) */
  private bounds: Float64Array;
  /** node children / leaf ranges: left, right (internal) or -start-1, count (leaf) */
  private nodes: Int32Array;
  private order: Uint32Array;
  private count = 0;

  constructor(mesh: TriMesh) {
    this.mesh = mesh;
    const n = mesh.tris.length / 3;
    this.order = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.order[i] = i;
    const maxNodes = Math.max(1, 2 * Math.ceil(n / LEAF) + 1) * 2;
    this.bounds = new Float64Array(maxNodes * 6);
    this.nodes = new Int32Array(maxNodes * 2);
    if (n === 0) return;
    const cent = new Float64Array(n * 3);
    const P = mesh.positions;
    const T = mesh.tris;
    for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) cent[t * 3 + k] = (P[T[t * 3] * 3 + k] + P[T[t * 3 + 1] * 3 + k] + P[T[t * 3 + 2] * 3 + k]) / 3;
    this.build(0, n, cent);
    this.refit();
  }

  private build(start: number, end: number, cent: Float64Array): number {
    const id = this.count++;
    const n = end - start;
    if (n <= LEAF) {
      this.nodes[id * 2] = -start - 1;
      this.nodes[id * 2 + 1] = n;
      return id;
    }
    // split on the widest centroid axis at the median
    let lo = [Infinity, Infinity, Infinity];
    let hi = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) {
      const t = this.order[i];
      for (let k = 0; k < 3; k++) {
        const c = cent[t * 3 + k];
        if (c < lo[k]) lo[k] = c;
        if (c > hi[k]) hi[k] = c;
      }
    }
    const axis = hi[0] - lo[0] >= hi[1] - lo[1] && hi[0] - lo[0] >= hi[2] - lo[2] ? 0 : hi[1] - lo[1] >= hi[2] - lo[2] ? 1 : 2;
    const sub = Array.from(this.order.subarray(start, end));
    sub.sort((a, b) => cent[a * 3 + axis] - cent[b * 3 + axis] || a - b);
    this.order.set(sub, start);
    const mid = start + (n >> 1);
    const l = this.build(start, mid, cent);
    const r = this.build(mid, end, cent);
    this.nodes[id * 2] = l;
    this.nodes[id * 2 + 1] = r;
    return id;
  }

  /** Recompute node bounds after the positions moved (topology unchanged). */
  refit(): void {
    const P = this.mesh.positions;
    const T = this.mesh.tris;
    for (let id = this.count - 1; id >= 0; id--) {
      const a = this.nodes[id * 2];
      const b = this.nodes[id * 2 + 1];
      const o = id * 6;
      if (a < 0) {
        let x0 = Infinity,
          y0 = Infinity,
          z0 = Infinity,
          x1 = -Infinity,
          y1 = -Infinity,
          z1 = -Infinity;
        for (let i = -a - 1; i < -a - 1 + b; i++) {
          const t = this.order[i];
          for (let k = 0; k < 3; k++) {
            const v = T[t * 3 + k] * 3;
            const x = P[v],
              y = P[v + 1],
              z = P[v + 2];
            if (x < x0) x0 = x;
            if (y < y0) y0 = y;
            if (z < z0) z0 = z;
            if (x > x1) x1 = x;
            if (y > y1) y1 = y;
            if (z > z1) z1 = z;
          }
        }
        this.bounds.set([x0, y0, z0, x1, y1, z1], o);
      } else {
        for (let k = 0; k < 3; k++) {
          this.bounds[o + k] = Math.min(this.bounds[a * 6 + k], this.bounds[b * 6 + k]);
          this.bounds[o + 3 + k] = Math.max(this.bounds[a * 6 + 3 + k], this.bounds[b * 6 + 3 + k]);
        }
      }
    }
  }

  private boxDist2(id: number, x: number, y: number, z: number): number {
    const o = id * 6;
    const B = this.bounds;
    const dx = x < B[o] ? B[o] - x : x > B[o + 3] ? x - B[o + 3] : 0;
    const dy = y < B[o + 1] ? B[o + 1] - y : y > B[o + 4] ? y - B[o + 4] : 0;
    const dz = z < B[o + 2] ? B[o + 2] - z : z > B[o + 5] ? z - B[o + 5] : 0;
    return dx * dx + dy * dy + dz * dz;
  }

  /**
   * The nearest surface point within `maxDistance` (default: anywhere; a point exactly that far is within it), or null.
   * Of triangles equally near, the one with the lowest index. `accept`, when given, limits the search to the triangles
   * it returns true for (self-collision uses it to skip a vertex's own neighbourhood).
   */
  nearest(x: number, y: number, z: number, maxDistance = Infinity, accept?: (tri: number) => boolean): Nearest | null {
    if (this.count === 0) return null;
    let best2 = maxDistance === Infinity ? Infinity : maxDistance * maxDistance;
    let bestTri = -1;
    const q = [0, 0, 0];
    const bestB: [number, number, number] = [0, 0, 0];
    const tmpB: [number, number, number] = [0, 0, 0];
    const stack: number[] = [0];
    const P = this.mesh.positions;
    const T = this.mesh.tris;
    while (stack.length) {
      const id = stack.pop()!;
      if (this.boxDist2(id, x, y, z) > best2) continue;
      const a = this.nodes[id * 2];
      const b = this.nodes[id * 2 + 1];
      if (a < 0) {
        for (let i = -a - 1; i < -a - 1 + b; i++) {
          const t = this.order[i];
          if (accept && !accept(t)) continue;
          const d2 = closestOnTriangle(P, T[t * 3], T[t * 3 + 1], T[t * 3 + 2], x, y, z, q, tmpB);
          // (a first triangle exactly at the limit is taken too: there is none yet to have the lower index)
          if (d2 < best2 || (d2 === best2 && (bestTri < 0 || t < bestTri))) {
            best2 = d2;
            bestTri = t;
            bestB[0] = tmpB[0];
            bestB[1] = tmpB[1];
            bestB[2] = tmpB[2];
          }
        }
      } else {
        const da = this.boxDist2(a, x, y, z);
        const db = this.boxDist2(b, x, y, z);
        // visit the nearer child first (pushed last)
        if (da < db) {
          stack.push(b, a);
        } else {
          stack.push(a, b);
        }
      }
    }
    if (bestTri < 0) return null;
    const i0 = T[bestTri * 3] * 3,
      i1 = T[bestTri * 3 + 1] * 3,
      i2 = T[bestTri * 3 + 2] * 3;
    const px = bestB[0] * P[i0] + bestB[1] * P[i1] + bestB[2] * P[i2];
    const py = bestB[0] * P[i0 + 1] + bestB[1] * P[i1 + 1] + bestB[2] * P[i2 + 1];
    const pz = bestB[0] * P[i0 + 2] + bestB[1] * P[i1 + 2] + bestB[2] * P[i2 + 2];
    const n = triNormal(P, T[bestTri * 3], T[bestTri * 3 + 1], T[bestTri * 3 + 2]);
    const vx = x - px,
      vy = y - py,
      vz = z - pz;
    const along = vx * n[0] + vy * n[1] + vz * n[2];
    const dist = Math.sqrt(best2);
    const lx = vx - n[0] * along,
      ly = vy - n[1] * along,
      lz = vz - n[2] * along;
    return {
      tri: bestTri,
      bary: [bestB[0], bestB[1], bestB[2]],
      point: [px, py, pz],
      normal: n,
      distance: dist,
      signed: along >= 0 ? dist : -dist,
      lateral: Math.sqrt(lx * lx + ly * ly + lz * lz),
    };
  }
  /**
   * The first triangle hit by the segment from `o` to `o + d` (parameter t in [0, 1]), or null. Used for swept
   * (continuous) tests: a particle that would pass through the surface within one step is caught here even when its
   * end point is already far on the other side.
   */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, accept?: (tri: number) => boolean): { t: number; tri: number; normal: [number, number, number] } | null {
    if (this.count === 0) return null;
    const P = this.mesh.positions;
    const T = this.mesh.tris;
    const B = this.bounds;
    let bestT = 1;
    let bestTri = -1;
    const stack: number[] = [0];
    const inv = [dx !== 0 ? 1 / dx : Infinity, dy !== 0 ? 1 / dy : Infinity, dz !== 0 ? 1 / dz : Infinity];
    const o = [ox, oy, oz];
    while (stack.length) {
      const id = stack.pop()!;
      let t0 = 0;
      let t1 = bestT;
      let miss = false;
      for (let k = 0; k < 3 && !miss; k++) {
        const lo = B[id * 6 + k];
        const hi = B[id * 6 + 3 + k];
        if (inv[k] === Infinity) {
          if (o[k] < lo || o[k] > hi) miss = true;
          continue;
        }
        let a = (lo - o[k]) * inv[k];
        let b = (hi - o[k]) * inv[k];
        if (a > b) [a, b] = [b, a];
        if (a > t0) t0 = a;
        if (b < t1) t1 = b;
        if (t0 > t1) miss = true;
      }
      if (miss) continue;
      const a = this.nodes[id * 2];
      const b = this.nodes[id * 2 + 1];
      if (a >= 0) {
        stack.push(a, b);
        continue;
      }
      for (let i = -a - 1; i < -a - 1 + b; i++) {
        const t = this.order[i];
        if (accept && !accept(t)) continue;
        const i0 = T[t * 3] * 3,
          i1 = T[t * 3 + 1] * 3,
          i2 = T[t * 3 + 2] * 3;
        // Möller–Trumbore
        const e1x = P[i1] - P[i0],
          e1y = P[i1 + 1] - P[i0 + 1],
          e1z = P[i1 + 2] - P[i0 + 2];
        const e2x = P[i2] - P[i0],
          e2y = P[i2 + 1] - P[i0 + 1],
          e2z = P[i2 + 2] - P[i0 + 2];
        const px = dy * e2z - dz * e2y,
          py = dz * e2x - dx * e2z,
          pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-18) continue;
        const f = 1 / det;
        const sx = ox - P[i0],
          sy = oy - P[i0 + 1],
          sz = oz - P[i0 + 2];
        const u = f * (sx * px + sy * py + sz * pz);
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y,
          qy = sz * e1x - sx * e1z,
          qz = sx * e1y - sy * e1x;
        const v = f * (dx * qx + dy * qy + dz * qz);
        if (v < 0 || u + v > 1) continue;
        const tt = f * (e2x * qx + e2y * qy + e2z * qz);
        if (tt >= 0 && (tt < bestT || (tt === bestT && t < bestTri))) {
          bestT = tt;
          bestTri = t;
        }
      }
    }
    if (bestTri < 0) return null;
    return { t: bestT, tri: bestTri, normal: triNormal(P, T[bestTri * 3], T[bestTri * 3 + 1], T[bestTri * 3 + 2]) };
  }
}

/** Unit normal of triangle (a, b, c) by winding order; zero for a degenerate triangle. */
export function triNormal(P: ArrayLike<number>, a: number, b: number, c: number): [number, number, number] {
  const ax = P[a * 3],
    ay = P[a * 3 + 1],
    az = P[a * 3 + 2];
  const ux = P[b * 3] - ax,
    uy = P[b * 3 + 1] - ay,
    uz = P[b * 3 + 2] - az;
  const vx = P[c * 3] - ax,
    vy = P[c * 3 + 1] - ay,
    vz = P[c * 3 + 2] - az;
  const nx = uy * vz - uz * vy,
    ny = uz * vx - ux * vz,
    nz = ux * vy - uy * vx;
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
  return l > 0 ? [nx / l, ny / l, nz / l] : [0, 0, 0];
}

/**
 * Squared distance from (x, y, z) to triangle (a, b, c); writes the closest point to `out` and its barycentric
 * coordinates to `bary` (Ericson, Real-Time Collision Detection, 5.1.5).
 */
export function closestOnTriangle(P: ArrayLike<number>, a: number, b: number, c: number, x: number, y: number, z: number, out: number[], bary: [number, number, number]): number {
  const ax = P[a * 3],
    ay = P[a * 3 + 1],
    az = P[a * 3 + 2];
  const bx = P[b * 3],
    by = P[b * 3 + 1],
    bz = P[b * 3 + 2];
  const cx = P[c * 3],
    cy = P[c * 3 + 1],
    cz = P[c * 3 + 2];
  const abx = bx - ax,
    aby = by - ay,
    abz = bz - az;
  const acx = cx - ax,
    acy = cy - ay,
    acz = cz - az;
  const apx = x - ax,
    apy = y - ay,
    apz = z - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let u = 1,
    v = 0,
    w = 0;
  if (d1 <= 0 && d2 <= 0) {
    u = 1;
    v = 0;
    w = 0;
  } else {
    const bpx = x - bx,
      bpy = y - by,
      bpz = z - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) {
      u = 0;
      v = 1;
      w = 0;
    } else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const t = d1 / (d1 - d3);
        u = 1 - t;
        v = t;
        w = 0;
      } else {
        const cpx = x - cx,
          cpy = y - cy,
          cpz = z - cz;
        const d5 = abx * cpx + aby * cpy + abz * cpz;
        const d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) {
          u = 0;
          v = 0;
          w = 1;
        } else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const t = d2 / (d2 - d6);
            u = 1 - t;
            v = 0;
            w = t;
          } else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const t = (d4 - d3) / (d4 - d3 + (d5 - d6));
              u = 0;
              v = 1 - t;
              w = t;
            } else {
              const den = 1 / (va + vb + vc);
              v = vb * den;
              w = vc * den;
              u = 1 - v - w;
            }
          }
        }
      }
    }
  }
  const px = u * ax + v * bx + w * cx;
  const py = u * ay + v * by + w * cy;
  const pz = u * az + v * bz + w * cz;
  out[0] = px;
  out[1] = py;
  out[2] = pz;
  bary[0] = u;
  bary[1] = v;
  bary[2] = w;
  const dx = x - px,
    dy = y - py,
    dz = z - pz;
  return dx * dx + dy * dy + dz * dz;
}

/** Unique undirected edges of a triangle mesh, as pairs [a0, b0, a1, b1, …] with a < b, in sorted order. */
export function meshEdges(tris: ArrayLike<number>): Uint32Array {
  const set = new Set<number>();
  const out: number[] = [];
  const n = tris.length / 3;
  let maxV = 0;
  for (let i = 0; i < tris.length; i++) if (tris[i] > maxV) maxV = tris[i];
  const M = maxV + 1;
  for (let t = 0; t < n; t++)
    for (let k = 0; k < 3; k++) {
      const a = tris[t * 3 + k];
      const b = tris[t * 3 + ((k + 1) % 3)];
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const key = lo * M + hi;
      if (!set.has(key)) {
        set.add(key);
        out.push(lo, hi);
      }
    }
  const pairs: [number, number][] = [];
  for (let i = 0; i < out.length; i += 2) pairs.push([out[i], out[i + 1]]);
  pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return Uint32Array.from(pairs.flat());
}

/** Area-weighted vertex normals (winding order). */
export function vertexNormals(mesh: TriMesh): Float64Array {
  const P = mesh.positions;
  const T = mesh.tris;
  const N = new Float64Array(P.length);
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t],
      b = T[t + 1],
      c = T[t + 2];
    const ux = P[b * 3] - P[a * 3],
      uy = P[b * 3 + 1] - P[a * 3 + 1],
      uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3],
      vy = P[c * 3 + 1] - P[a * 3 + 1],
      vz = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      N[v * 3] += nx;
      N[v * 3 + 1] += ny;
      N[v * 3 + 2] += nz;
    }
  }
  for (let v = 0; v < N.length; v += 3) {
    const l = Math.hypot(N[v], N[v + 1], N[v + 2]);
    if (l > 0) {
      N[v] /= l;
      N[v + 1] /= l;
      N[v + 2] /= l;
    }
  }
  return N;
}

/** One edge a → b of a mesh through a triangle of another: `t` is how far along the edge (0…1). */
export interface EdgeHit {
  a: number;
  b: number;
  /** the triangles of the edge's own mesh that share the edge */
  own: number[];
  t: number;
  tri: number;
}

/** The edges of the triangles `accept` lets in, each once, with the triangles of `accept` that share it. */
export function edgesOf(tris: ArrayLike<number>, accept?: (tri: number) => boolean): Array<{ a: number; b: number; own: number[] }> {
  const at = new Map<number, number>();
  const out: Array<{ a: number; b: number; own: number[] }> = [];
  let M = 1;
  for (let i = 0; i < tris.length; i++) if (tris[i] >= M) M = tris[i] + 1;
  for (let t = 0; t < tris.length / 3; t++) {
    if (accept && !accept(t)) continue;
    for (let k = 0; k < 3; k++) {
      const a = tris[t * 3 + k],
        b = tris[t * 3 + ((k + 1) % 3)];
      const key = Math.min(a, b) * M + Math.max(a, b);
      const i = at.get(key);
      if (i === undefined) {
        at.set(key, out.length);
        out.push({ a: Math.min(a, b), b: Math.max(a, b), own: [t] });
      } else out[i].own.push(t);
    }
  }
  return out;
}

/** Every triangle of `other` that each of the edges (of a mesh with these positions) passes through. */
export function edgeHits(positions: ArrayLike<number>, edges: ReturnType<typeof edgesOf>, other: MeshBvh, accept?: (tri: number) => boolean): EdgeHit[] {
  const out: EdgeHit[] = [];
  const seen = new Set<number>();
  for (const e of edges) {
    const ox = positions[e.a * 3],
      oy = positions[e.a * 3 + 1],
      oz = positions[e.a * 3 + 2];
    const dx = positions[e.b * 3] - ox,
      dy = positions[e.b * 3 + 1] - oy,
      dz = positions[e.b * 3 + 2] - oz;
    seen.clear();
    // a triangle already hit is left out of the next cast, so two triangles at one distance are both found
    for (;;) {
      const h = other.raycast(ox, oy, oz, dx, dy, dz, (t) => !seen.has(t) && (!accept || accept(t)));
      if (!h) break;
      seen.add(h.tri);
      out.push({ a: e.a, b: e.b, own: e.own, t: h.t, tri: h.tri });
    }
  }
  return out;
}

/**
 * The pairs [triangle of A, triangle of B] that cross: an edge of one passes through the other. Two triangles that are
 * not in one plane cross only in this way (Möller, A Fast Triangle-Triangle Intersection Test, 1997, uses the same
 * fact); two that lie in one plane are not counted. Sorted, each pair once. `acceptA` limits the triangles of A.
 */
export function crossingTriangles(a: MeshBvh, b: MeshBvh, acceptA?: (tri: number) => boolean): Array<[number, number]> {
  const pairs = new Map<string, [number, number]>();
  const add = (x: number, y: number) => pairs.set(`${x},${y}`, [x, y]);
  for (const h of edgeHits(a.mesh.positions, edgesOf(a.mesh.tris, acceptA), b)) for (const t of h.own) add(t, h.tri);
  for (const h of edgeHits(b.mesh.positions, edgesOf(b.mesh.tris), a, acceptA)) for (const t of h.own) add(h.tri, t);
  return [...pairs.values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
}
