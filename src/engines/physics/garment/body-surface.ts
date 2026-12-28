/**
 * The body's collision surface (Stage III Part II, global stage 4): the posed skin triangles with a hierarchy for
 * nearest-point and ray queries. Unlike the internal Stage 2 (global stage 3) measurement (sign from the nearest
 * triangle's normal), the sign here comes from the angle-weighted pseudo-normal of the nearest feature (face, edge or
 * vertex), which is correct at creases and convex edges where the nearest triangle's own normal is not (Bærentzen &
 * Aanæs 2005). The surface is updated in place when the pose changes: nothing is rebuilt.
 */
import { MeshBvh, type TriMesh } from './mesh.js';

export interface SurfaceHit {
  tri: number;
  bary: [number, number, number];
  point: [number, number, number];
  /** unit pseudo-normal of the nearest feature */
  normal: [number, number, number];
  distance: number;
  /** positive outside */
  signed: number;
}

export class BodySurface {
  readonly mesh: TriMesh;
  readonly bvh: MeshBvh;
  private faceN: Float64Array;
  private vertN: Float64Array;
  private edgeN: Float64Array;
  /** per triangle corner k: index of the edge (k, k+1) */
  private triEdge: Int32Array;
  readonly vertexCount: number;

  constructor(tris: ArrayLike<number>, positions: ArrayLike<number>) {
    this.mesh = { positions: Float64Array.from(positions), tris: Uint32Array.from(tris) };
    this.vertexCount = this.mesh.positions.length / 3;
    const nt = this.mesh.tris.length / 3;
    this.faceN = new Float64Array(nt * 3);
    this.vertN = new Float64Array(this.mesh.positions.length);
    this.triEdge = new Int32Array(nt * 3);
    const key = new Map<number, number>();
    const M = this.vertexCount;
    const T = this.mesh.tris;
    for (let t = 0; t < nt; t++)
      for (let k = 0; k < 3; k++) {
        const a = T[t * 3 + k],
          b = T[t * 3 + ((k + 1) % 3)];
        const id = Math.min(a, b) * M + Math.max(a, b);
        let e = key.get(id);
        if (e === undefined) key.set(id, (e = key.size));
        this.triEdge[t * 3 + k] = e;
      }
    this.edgeN = new Float64Array(key.size * 3);
    this.bvh = new MeshBvh(this.mesh);
    this.normals();
  }

  /** Move the surface to a new pose (same topology). */
  update(positions: ArrayLike<number>): void {
    this.mesh.positions.set(positions);
    this.bvh.refit();
    this.normals();
  }

  private normals(): void {
    const P = this.mesh.positions;
    const T = this.mesh.tris;
    const nt = T.length / 3;
    this.vertN.fill(0);
    this.edgeN.fill(0);
    for (let t = 0; t < nt; t++) {
      const i = [T[t * 3] * 3, T[t * 3 + 1] * 3, T[t * 3 + 2] * 3];
      const ux = P[i[1]] - P[i[0]],
        uy = P[i[1] + 1] - P[i[0] + 1],
        uz = P[i[1] + 2] - P[i[0] + 2];
      const vx = P[i[2]] - P[i[0]],
        vy = P[i[2] + 1] - P[i[0] + 1],
        vz = P[i[2] + 2] - P[i[0] + 2];
      let nx = uy * vz - uz * vy,
        ny = uz * vx - ux * vz,
        nz = ux * vy - uy * vx;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (l > 0) {
        nx /= l;
        ny /= l;
        nz /= l;
      }
      this.faceN[t * 3] = nx;
      this.faceN[t * 3 + 1] = ny;
      this.faceN[t * 3 + 2] = nz;
      for (let k = 0; k < 3; k++) {
        // angle at corner k
        const a = i[k],
          b = i[(k + 1) % 3],
          c = i[(k + 2) % 3];
        const e1x = P[b] - P[a],
          e1y = P[b + 1] - P[a + 1],
          e1z = P[b + 2] - P[a + 2];
        const e2x = P[c] - P[a],
          e2y = P[c + 1] - P[a + 1],
          e2z = P[c + 2] - P[a + 2];
        const l1 = Math.sqrt(e1x * e1x + e1y * e1y + e1z * e1z),
          l2 = Math.sqrt(e2x * e2x + e2y * e2y + e2z * e2z);
        const ang = l1 > 0 && l2 > 0 ? Math.acos(Math.max(-1, Math.min(1, (e1x * e2x + e1y * e2y + e1z * e2z) / (l1 * l2)))) : 0;
        this.vertN[a] += nx * ang;
        this.vertN[a + 1] += ny * ang;
        this.vertN[a + 2] += nz * ang;
        const e = this.triEdge[t * 3 + k] * 3;
        this.edgeN[e] += nx;
        this.edgeN[e + 1] += ny;
        this.edgeN[e + 2] += nz;
      }
    }
    // the sums have the length of the angle around the vertex (2π on a flat piece): the callers take cosines of them
    for (let v = 0; v < this.vertN.length; v += 3) {
      const l = Math.hypot(this.vertN[v], this.vertN[v + 1], this.vertN[v + 2]);
      if (l > 0) for (let k = v; k < v + 3; k++) this.vertN[k] /= l;
    }
  }

  /** Angle-weighted unit normals of the vertices in the current pose (xyz per vertex; do not write to it). */
  get vertexNormals(): Float64Array {
    return this.vertN;
  }

  vertexNormal(v: number, out: number[]): void {
    const x = this.vertN[v * 3],
      y = this.vertN[v * 3 + 1],
      z = this.vertN[v * 3 + 2];
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    out[0] = x / l;
    out[1] = y / l;
    out[2] = z / l;
  }

  /**
   * Signed distance to the surface within `maxDistance`, or null. `accept` limits the triangles looked at (a
   * garment collides with the part of the body it covers).
   */
  signed(x: number, y: number, z: number, maxDistance = Infinity, accept?: (tri: number) => boolean): SurfaceHit | null {
    const q = this.bvh.nearest(x, y, z, maxDistance, accept);
    if (!q) return null;
    const T = this.mesh.tris;
    const t = q.tri;
    const EPS = 1e-7;
    const zero = [q.bary[0] < EPS, q.bary[1] < EPS, q.bary[2] < EPS];
    const nz = (zero[0] ? 1 : 0) + (zero[1] ? 1 : 0) + (zero[2] ? 1 : 0);
    let nx: number, ny: number, nzz: number;
    if (nz === 0) {
      nx = this.faceN[t * 3];
      ny = this.faceN[t * 3 + 1];
      nzz = this.faceN[t * 3 + 2];
    } else if (nz === 1) {
      // on the edge opposite the zero corner: corner k zero -> edge (k+1, k+2), stored at corner k+1
      const k = zero[0] ? 0 : zero[1] ? 1 : 2;
      const e = this.triEdge[t * 3 + ((k + 1) % 3)] * 3;
      nx = this.edgeN[e];
      ny = this.edgeN[e + 1];
      nzz = this.edgeN[e + 2];
    } else {
      const k = !zero[0] ? 0 : !zero[1] ? 1 : 2;
      const v = T[t * 3 + k] * 3;
      nx = this.vertN[v];
      ny = this.vertN[v + 1];
      nzz = this.vertN[v + 2];
    }
    let l = Math.sqrt(nx * nx + ny * ny + nzz * nzz);
    if (l === 0) {
      nx = this.faceN[t * 3];
      ny = this.faceN[t * 3 + 1];
      nzz = this.faceN[t * 3 + 2];
      l = 1;
    }
    nx /= l;
    ny /= l;
    nzz /= l;
    const dx = x - q.point[0],
      dy = y - q.point[1],
      dz = z - q.point[2];
    const s = dx * nx + dy * ny + dz * nzz >= 0 ? 1 : -1;
    return { tri: t, bary: q.bary, point: q.point, normal: [nx, ny, nzz], distance: q.distance, signed: s * q.distance };
  }
}
