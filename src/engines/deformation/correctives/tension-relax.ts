/**
 * Tension relaxation corrective (Stage III Part III, global stage 4).
 *
 * Skinning concentrates a joint's motion on the few edges where the weights change fastest: in a seated pose some crotch
 * edges of the MakeHuman base stretch to ten times their rest length while the front-of-hip crease collapses to an
 * eighth. This corrective re-solves the strained part of the surface so its local shape matches the rest shape as
 * closely as the surrounding skinned surface allows: inside a mask, each vertex is placed at the mean of its neighbours
 * plus its rest-pose umbrella Laplacian rotated by the vertex's own skinning rotation (Laplacian coordinates, as in
 * Sorkine et al. 2004, "Laplacian Surface Editing"); outside the mask the skinned position is kept. The rest pose is a
 * fixed point, so the corrective is exactly zero in the bind pose.
 *
 * The mask is driven by edge strain, ln(posed length / rest length) (by default its absolute value, so compressed
 * creases count as well as stretched edges; `strain: 'stretch'` uses stretch only), through a smoothstep between
 * `strainLow` and `strainHigh`, grown by `rings` with a geometric falloff and limited to vertices whose dominant bone is
 * in `bones` (base names, side suffix ignored). Strain, mask and solve are continuous in the pose, so the corrective
 * switches on gradually; the Jacobi iterations make the result independent of vertex order. The guard below is not:
 * its rounds and the split of the mask into regions are yes-or-no decisions, so the whole corrective can jump between
 * nearby poses (measured in docs/deformation/TEMPORAL.md).
 *
 * Relaxing a crease spreads its compression, which can push the crease's worst edge shorter than skinning left it;
 * relaxing a stretched band can likewise hand its stretch to an edge at the mask border. A per-region guard prevents
 * both: each connected region of the mask keeps, as a floor and a ceiling, the smallest and the largest posed/rest edge
 * ratio skinning gave it; after a solve, the mask is halved around every vertex of an edge below that floor or above
 * that ceiling and the solve is repeated (up to `guardRounds` times; in the last round those vertices are released
 * entirely). The floor and ceiling are those of the corrective's input, not of plain skinning, and the guard is not a
 * hard guarantee: an edge between a released vertex and a moved neighbour can still cross them, and the result reports
 * the vertices of such edges (`guardViolations`; 0 in all 96 C10 poses of the 16 bodies measured in Part III).
 */
import { type MeshTopology, umbrellaLaplacian } from '../topology.js';

export const TENSION_RELAX_ID = 'tension-relax';
export const TENSION_RELAX_VERSION = '1.0.0';

export interface TensionRelaxOptions {
  /** strain |ln ratio| where the mask starts (ratio e^low) and where it is full */
  strainLow: number;
  strainHigh: number;
  /** rings the mask grows by, each ring keeping `ringFalloff` of the previous */
  rings: number;
  ringFalloff: number;
  /** Jacobi iterations of the Laplacian solve */
  iterations: number;
  /** which strain drives the mask: stretch only, or stretch and compression */
  strain: 'stretch' | 'both';
  /** dominant bones (base names without the .L/.R side) whose vertices the corrective may move */
  bones: readonly string[];
  /** rounds in which the mask is halved where the solve made a region's worst compression or stretch worse */
  guardRounds: number;
}

export const DEFAULT_TENSION_RELAX: TensionRelaxOptions = {
  strainLow: Math.log(1.6),
  strainHigh: Math.log(3),
  rings: 4,
  ringFalloff: 0.75,
  iterations: 120,
  strain: 'both',
  bones: ['spine05', 'pelvis', 'upperleg01', 'root'],
  guardRounds: 6,
};

export interface TensionRelaxResult {
  positions: Float64Array;
  /** per-vertex mask in [0, 1] */
  mask: Float64Array;
  activeVertices: number;
  maxDisplacement: number;
  meanDisplacement: number;
  /** guard rounds used, and vertices of edges still beyond the region's skinned floor or ceiling after the last round */
  guardRoundsUsed: number;
  guardViolations: number;
}

/** Per-vertex strain: the largest |ln(posed / rest)| over the vertex's edges (only ln > 0 when `stretchOnly`). */
export function vertexStrain(topo: MeshTopology, rest: ArrayLike<number>, posed: ArrayLike<number>, stretchOnly = false): Float64Array {
  const out = new Float64Array(topo.vertexCount);
  for (let v = 0; v < topo.vertexCount; v++) {
    let worst = 0;
    for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
      const u = topo.adj[k];
      const l0 = Math.hypot(rest[v * 3] - rest[u * 3], rest[v * 3 + 1] - rest[u * 3 + 1], rest[v * 3 + 2] - rest[u * 3 + 2]);
      const l1 = Math.hypot(posed[v * 3] - posed[u * 3], posed[v * 3 + 1] - posed[u * 3 + 1], posed[v * 3 + 2] - posed[u * 3 + 2]);
      if (!(l0 > 1e-12) || !(l1 > 1e-12)) continue;
      const s = stretchOnly ? Math.log(l1 / l0) : Math.abs(Math.log(l1 / l0));
      if (s > worst) worst = s;
    }
    out[v] = worst;
  }
  return out;
}

function smoothstep(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

/**
 * Relax `posed` (skinned positions, 3 per vertex) towards the rest shape where it is strained. `rotations` are the
 * per-vertex skinning rotations (9 per vertex, from vertexRotations); `labels` gives each vertex's dominant bone.
 */
export function tensionRelax(
  topo: MeshTopology,
  rest: ArrayLike<number>,
  posed: ArrayLike<number>,
  rotations: ArrayLike<number>,
  labels: readonly string[],
  options: TensionRelaxOptions = DEFAULT_TENSION_RELAX,
): TensionRelaxResult {
  const nv = topo.vertexCount;
  const allowed = new Set(options.bones);
  const strain = vertexStrain(topo, rest, posed, options.strain === 'stretch');
  let mask = new Float64Array(nv);
  const span = Math.max(options.strainHigh - options.strainLow, 1e-9);
  for (let v = 0; v < nv; v++) mask[v] = smoothstep((strain[v] - options.strainLow) / span);
  for (let r = 0; r < options.rings; r++) {
    const next = mask.slice();
    for (let v = 0; v < nv; v++) {
      let m = next[v];
      for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) m = Math.max(m, mask[topo.adj[k]] * options.ringFalloff);
      next[v] = m;
    }
    mask = next;
  }
  for (let v = 0; v < nv; v++) if (!allowed.has(labels[v].split('.')[0])) mask[v] = 0;

  const delta = umbrellaLaplacian(topo, rest);
  const len = (P: ArrayLike<number>, v: number, u: number): number => Math.hypot(P[v * 3] - P[u * 3], P[v * 3 + 1] - P[u * 3 + 1], P[v * 3 + 2] - P[u * 3 + 2]);
  // Guard: within each connected region of the mask (each hip, ...), the solve may not make the worst compression or
  // the worst stretch worse: no edge of the region may end with a length / bind length ratio below the region's
  // smallest or above its largest ratio after skinning. Relaxing evens strain out, so single edges may change; the
  // region's extremes may not. Around edges that break this the mask is halved (both ends and their neighbours) and the
  // solve repeated; after the last round those ends are left skinned.
  const region = maskRegions(topo, mask);
  const floor = new Map<number, number>();
  const ceiling = new Map<number, number>();
  for (let v = 0; v < nv; v++) {
    const r = region[v];
    if (r < 0) continue;
    for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
      const u = topo.adj[k];
      const ratio = len(posed, v, u) / len(rest, v, u);
      if (ratio < (floor.get(r) ?? Infinity)) floor.set(r, ratio);
      if (ratio > (ceiling.get(r) ?? 0)) ceiling.set(r, ratio);
    }
  }
  let X = solve(topo, posed, rotations, delta, mask, options.iterations);
  let rounds = 0;
  let violations = 0;
  for (; ; rounds++) {
    const bad = new Set<number>();
    for (let v = 0; v < nv; v++) {
      if (region[v] < 0) continue;
      const f = floor.get(region[v]) ?? 0;
      const c = ceiling.get(region[v]) ?? Infinity;
      for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
        const u = topo.adj[k];
        const l = len(X, v, u);
        const l0 = len(rest, v, u);
        if (l < l0 * f - 1e-12 || l > l0 * c + 1e-12) {
          bad.add(v);
          bad.add(u);
        }
      }
    }
    violations = bad.size;
    if (!bad.size || rounds >= options.guardRounds) break;
    const next = mask.slice();
    for (const v of bad) {
      next[v] *= 0.5;
      for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) next[topo.adj[k]] *= 0.5;
    }
    if (rounds === options.guardRounds - 1) for (const v of bad) next[v] = 0;
    mask = next;
    X = solve(topo, posed, rotations, delta, mask, options.iterations);
  }
  const active: number[] = [];
  for (let v = 0; v < nv; v++) if (mask[v] > 0) active.push(v);
  let maxD = 0,
    sumD = 0;
  for (const v of active) {
    const d = Math.hypot(X[v * 3] - posed[v * 3], X[v * 3 + 1] - posed[v * 3 + 1], X[v * 3 + 2] - posed[v * 3 + 2]);
    if (d > maxD) maxD = d;
    sumD += d;
  }
  return { positions: X, mask, activeVertices: active.length, maxDisplacement: maxD, meanDisplacement: active.length ? sumD / active.length : 0, guardRoundsUsed: rounds, guardViolations: violations };
}

/** Jacobi solve of the masked Laplacian system: x_v ← (1 − m) p_v + m (mean of neighbours + R_v δ_v). */
function solve(topo: MeshTopology, posed: ArrayLike<number>, rotations: ArrayLike<number>, delta: Float64Array, mask: Float64Array, iterations: number): Float64Array {
  const nv = topo.vertexCount;
  const active: number[] = [];
  for (let v = 0; v < nv; v++) if (mask[v] > 0) active.push(v);
  const target = new Float64Array(nv * 3);
  for (const v of active) {
    const R = v * 9,
      d = v * 3;
    target[d] = rotations[R] * delta[d] + rotations[R + 1] * delta[d + 1] + rotations[R + 2] * delta[d + 2];
    target[d + 1] = rotations[R + 3] * delta[d] + rotations[R + 4] * delta[d + 1] + rotations[R + 5] * delta[d + 2];
    target[d + 2] = rotations[R + 6] * delta[d] + rotations[R + 7] * delta[d + 1] + rotations[R + 8] * delta[d + 2];
  }
  let X = Float64Array.from(posed);
  for (let it = 0; it < iterations; it++) {
    const next = X.slice();
    for (const v of active) {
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
      const n = e - s,
        m = mask[v],
        d = v * 3;
      next[d] = (1 - m) * posed[d] + m * (mx / n + target[d]);
      next[d + 1] = (1 - m) * posed[d + 1] + m * (my / n + target[d + 1]);
      next[d + 2] = (1 - m) * posed[d + 2] + m * (mz / n + target[d + 2]);
    }
    X = next;
  }
  return X;
}

/** Connected regions of the vertices with mask > 0 (mesh adjacency), numbered by lowest vertex; −1 outside the mask. */
function maskRegions(topo: MeshTopology, mask: Float64Array): Int32Array {
  const region = new Int32Array(topo.vertexCount).fill(-1);
  let next = 0;
  for (let s = 0; s < topo.vertexCount; s++) {
    if (!(mask[s] > 0) || region[s] >= 0) continue;
    const stack = [s];
    region[s] = next;
    while (stack.length) {
      const v = stack.pop() as number;
      for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
        const u = topo.adj[k];
        if (mask[u] > 0 && region[u] < 0) {
          region[u] = next;
          stack.push(u);
        }
      }
    }
    next++;
  }
  return region;
}
