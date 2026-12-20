/**
 * Mesh topology helpers for the deformation engine (Stage III Part III, global stage 4): vertex neighbours over polygon
 * edges, fan triangles, and the body part each vertex belongs to (from its dominant bone).
 */

/** Body parts used to scope correctives and contact handling, from the dominant bone of a vertex. */
export const BODY_PARTS = ['torso', 'pelvis', 'head', 'arm.L', 'arm.R', 'hand.L', 'hand.R', 'leg.L', 'leg.R', 'foot.L', 'foot.R'] as const;
export type BodyPart = (typeof BODY_PARTS)[number];

/** The body part of a MakeHuman default-skeleton bone name (e.g. `upperarm02.L` → `arm.L`). */
export function partOfBone(bone: string): BodyPart {
  const [base, side] = bone.split('.');
  const s = side === 'L' || side === 'R' ? side : null;
  if (/^(finger|metacarpal|wrist)/.test(base)) return s === 'L' ? 'hand.L' : 'hand.R';
  if (/^(shoulder01|upperarm|lowerarm)/.test(base)) return s === 'L' ? 'arm.L' : 'arm.R';
  if (/^(upperleg|lowerleg)/.test(base)) return s === 'L' ? 'leg.L' : 'leg.R';
  if (/^(foot|toe)/.test(base)) return s === 'L' ? 'foot.L' : 'foot.R';
  if (base === 'spine05' || base === 'pelvis' || base === 'root') return 'pelvis';
  if (/^(neck|head|jaw|eye|levator|oculi|oris|orbicularis|risorius|special|temporalis|tongue|nose|cheek|brow|ear|mouth|lip|teeth)/.test(base)) return 'head';
  return 'torso';
}

export interface MeshTopology {
  vertexCount: number;
  faces: readonly (readonly number[])[];
  /** fan triangles, 3 indices each */
  tris: Int32Array;
  /** CSR adjacency over polygon edges: neighbours of v are adj[adjStart[v] .. adjStart[v + 1]) */
  adjStart: Int32Array;
  adj: Int32Array;
}

export function meshTopology(vertexCount: number, faces: readonly (readonly number[])[]): MeshTopology {
  const sets: Set<number>[] = Array.from({ length: vertexCount }, () => new Set<number>());
  const tris: number[] = [];
  for (const f of faces) {
    for (let i = 0; i < f.length; i++) {
      const a = f[i],
        b = f[(i + 1) % f.length];
      if (a < 0 || a >= vertexCount || b < 0 || b >= vertexCount) throw new Error(`meshTopology: face index out of range (${a}, ${b})`);
      sets[a].add(b);
      sets[b].add(a);
    }
    for (let i = 1; i < f.length - 1; i++) tris.push(f[0], f[i], f[i + 1]);
  }
  const adjStart = new Int32Array(vertexCount + 1);
  for (let v = 0; v < vertexCount; v++) adjStart[v + 1] = adjStart[v] + sets[v].size;
  const adj = new Int32Array(adjStart[vertexCount]);
  for (let v = 0; v < vertexCount; v++) {
    const sorted = [...sets[v]].sort((x, y) => x - y);
    adj.set(sorted, adjStart[v]);
  }
  return { vertexCount, faces, tris: Int32Array.from(tris), adjStart, adj };
}

/** Area-free (umbrella) Laplacian: x_v − mean of its neighbours, 3 per vertex. */
export function umbrellaLaplacian(topo: MeshTopology, X: ArrayLike<number>): Float64Array {
  const out = new Float64Array(topo.vertexCount * 3);
  for (let v = 0; v < topo.vertexCount; v++) {
    const s = topo.adjStart[v],
      e = topo.adjStart[v + 1];
    if (e === s) continue;
    let mx = 0,
      my = 0,
      mz = 0;
    for (let k = s; k < e; k++) {
      const u = topo.adj[k] * 3;
      mx += X[u];
      my += X[u + 1];
      mz += X[u + 2];
    }
    const n = e - s;
    out[v * 3] = X[v * 3] - mx / n;
    out[v * 3 + 1] = X[v * 3 + 1] - my / n;
    out[v * 3 + 2] = X[v * 3 + 2] - mz / n;
  }
  return out;
}

/** Vertices within `rings` edge steps of the seed set (seeds included), as a 0/1 mask. */
export function dilate(topo: MeshTopology, seeds: Uint8Array, rings: number): Uint8Array {
  let cur = seeds.slice();
  for (let r = 0; r < rings; r++) {
    const next = cur.slice();
    for (let v = 0; v < topo.vertexCount; v++) {
      if (!cur[v]) continue;
      for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) next[topo.adj[k]] = 1;
    }
    cur = next;
  }
  return cur;
}

/** Smooth a per-vertex scalar field by `iterations` steps of neighbour averaging (weight `alpha`). */
export function smoothScalar(topo: MeshTopology, f: Float64Array, iterations: number, alpha = 0.5): Float64Array {
  let cur = f.slice();
  for (let it = 0; it < iterations; it++) {
    const next = new Float64Array(cur.length);
    for (let v = 0; v < topo.vertexCount; v++) {
      const s = topo.adjStart[v],
        e = topo.adjStart[v + 1];
      let m = 0;
      for (let k = s; k < e; k++) m += cur[topo.adj[k]];
      next[v] = e > s ? (1 - alpha) * cur[v] + (alpha * m) / (e - s) : cur[v];
    }
    cur = next;
  }
  return cur;
}
