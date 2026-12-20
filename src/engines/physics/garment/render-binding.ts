/**
 * Binding of a display (render) or collision mesh to a garment's simulation mesh (Stage III Part II, global stage 4).
 * The three meshes of a garment may have different resolutions; the solver moves only the simulation mesh. Each vertex
 * of the other mesh is bound, in the reference pose, to the nearest simulation triangle by its barycentric coordinates
 * and its offset along that triangle's normal, and follows it afterwards.
 */
import { MeshBvh, triNormal, type TriMesh } from './mesh.js';

export interface MeshBinding {
  /** simulation triangle per bound vertex */
  tri: Uint32Array;
  /** barycentric coordinates, 3 per bound vertex */
  bary: Float64Array;
  /** offset along the triangle's normal, m */
  offset: Float64Array;
  /** largest distance from a bound vertex to the simulation surface in the reference pose, m */
  maxDistance: number;
}

export function bindMesh(simulation: TriMesh, positions: ArrayLike<number>): MeshBinding {
  const bvh = new MeshBvh(simulation);
  const n = positions.length / 3;
  const b: MeshBinding = { tri: new Uint32Array(n), bary: new Float64Array(n * 3), offset: new Float64Array(n), maxDistance: 0 };
  for (let v = 0; v < n; v++) {
    const q = bvh.nearest(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
    if (!q) throw new Error('bindMesh: the simulation mesh has no triangles');
    b.tri[v] = q.tri;
    b.bary.set(q.bary, v * 3);
    // offset along the face normal only: the lateral remainder (beside an open edge) is dropped
    b.offset[v] = q.signed;
    if (q.distance > b.maxDistance) b.maxDistance = q.distance;
  }
  return b;
}

/** Positions of the bound vertices for the simulation mesh's current positions. */
export function applyBinding(binding: MeshBinding, simTris: ArrayLike<number>, simPositions: ArrayLike<number>): Float64Array {
  const n = binding.tri.length;
  const out = new Float64Array(n * 3);
  for (let v = 0; v < n; v++) {
    const t = binding.tri[v];
    const a = simTris[t * 3],
      b = simTris[t * 3 + 1],
      c = simTris[t * 3 + 2];
    const nrm = triNormal(simPositions, a, b, c);
    for (let k = 0; k < 3; k++)
      out[v * 3 + k] =
        binding.bary[v * 3] * simPositions[a * 3 + k] + binding.bary[v * 3 + 1] * simPositions[b * 3 + k] + binding.bary[v * 3 + 2] * simPositions[c * 3 + k] + nrm[k] * binding.offset[v];
  }
  return out;
}
