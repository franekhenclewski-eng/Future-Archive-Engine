/**
 * Tension relaxation corrective, version 2.0.0 (Stage III Part IV, fixes H1 for this corrective; global stage 4).
 *
 * Same purpose, mask and solve as 1.0.0 (tension-relax.ts): edge strain drives a smoothstep mask, grown by `rings` with
 * a geometric falloff and limited to the allowed bones; inside the mask each vertex goes to the mean of its neighbours
 * plus its rest umbrella Laplacian rotated by its skinning rotation (Sorkine et al. 2004), outside the skinned position
 * is kept. What changes is the guard, the source of 1.0.0's jumps (docs/deformation/TEMPORAL.md §3):
 *
 * - 1.0.0 split the mask into connected regions (a set that changes with the pose), took each region's worst edge
 *   ratios as limits, and halved the mask in up to six yes-or-no rounds, releasing vertices in the last one. A vertex
 *   could go from fully relaxed to released between two poses an eighth of a frame apart (22.18 mm on e2e-02 `sit`).
 * - 2.0.0 gives every vertex fixed limits: the smallest and largest posed/rest edge ratio of the input within
 *   `limitRings` rings of it (a fixed neighbourhood, so a min/max of continuous functions over a pose-independent set).
 *   After the solve, a mask-weighted projection moves each edge of the active area back inside the stricter of its two
 *   ends' limits, `projectRounds` × `projectIterations` Jacobi sweeps (Müller et al. 2007, "Position Based Dynamics",
 *   distance constraints as inequalities). An edge's correction is shared by the mask weights of its two ends, so a
 *   vertex whose mask fades to zero stops moving continuously.
 *
 * Every step is meant to be a continuous function of the skinned positions with a fixed number of iterations and no
 * decision. Measured: on the 12 interpolated sequences no sub-step down to 1/64 of a frame carries a frame's change
 * (steep ramps remain); on the motion engine's tracks the default stack fails H1 for animation
 * (docs/deformation/TEMPORAL.md §8.9, §9.1): its large steps come from skin-contact 2.0.0, which is continuous at the
 * probed resolution with a gain of up to about 35×; this corrective adds a non-shrinking jump of 1.5–7.7 µm where an
 * edge reaches its limit and the divisor `cnt` of its end vertices changes by one. The bind pose is still a fixed point
 * (zero strain, zero mask). The limits are those skinning gave the neighbourhood, so the projection never makes an
 * edge shorter or longer than its neighbourhood already was; a remaining excess after the last sweep is reported (`violations`, `worstLogExcess`), not hidden.
 */
import { type MeshTopology, umbrellaLaplacian } from '../topology.js';
import { DEFAULT_TENSION_RELAX, vertexStrain } from './tension-relax.js';

export const TENSION_RELAX2_VERSION = '2.0.0';

export interface TensionRelax2Options {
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
  /** rings around a vertex whose input edge ratios set its floor and ceiling */
  limitRings: number;
  /** rounds × sweeps of the edge-limit projection */
  projectRounds: number;
  projectIterations: number;
  /** smallest sum of the two mask weights an edge correction is divided by */
  eps: number;
  /**
   * an edge may lengthen up to its own input ratio or `ceilingFraction` × its neighbourhood ceiling, whichever is larger:
   * below 1 the solve cannot pull the short edges next to the most stretched one up to that edge's ratio, so relaxing
   * lowers the largest stretch instead of moving it to a neighbour (1 = the neighbourhood ceiling alone)
   */
  ceilingFraction: number;
}

export const DEFAULT_TENSION_RELAX2: TensionRelax2Options = {
  strainLow: DEFAULT_TENSION_RELAX.strainLow,
  strainHigh: DEFAULT_TENSION_RELAX.strainHigh,
  rings: DEFAULT_TENSION_RELAX.rings,
  ringFalloff: DEFAULT_TENSION_RELAX.ringFalloff,
  iterations: DEFAULT_TENSION_RELAX.iterations,
  strain: DEFAULT_TENSION_RELAX.strain,
  bones: DEFAULT_TENSION_RELAX.bones,
  limitRings: 4,
  projectRounds: 4,
  projectIterations: 10,
  eps: 1e-3,
  ceilingFraction: 0.95,
};

export interface TensionRelax2Result {
  positions: Float64Array;
  mask: Float64Array;
  /** vertices with a mask above zero */
  activeVertices: number;
  /** edges of the active area still outside their limits after the last sweep, and the largest excess (|ln ratio|) */
  violations: number;
  worstLogExcess: number;
  maxDisplacement: number;
}

function smoothstep(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

const edgeLength = (P: ArrayLike<number>, v: number, u: number): number => Math.hypot(P[v * 3] - P[u * 3], P[v * 3 + 1] - P[u * 3 + 1], P[v * 3 + 2] - P[u * 3 + 2]);

/** Per-vertex floor and ceiling: min and max input edge ratio within `rings` rings (a pose-independent neighbourhood). */
export function neighbourhoodLimits(topo: MeshTopology, rest: ArrayLike<number>, posed: ArrayLike<number>, rings: number): { lo: Float64Array; hi: Float64Array } {
  const nv = topo.vertexCount;
  let lo = new Float64Array(nv).fill(Infinity);
  let hi = new Float64Array(nv);
  for (let v = 0; v < nv; v++)
    for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
      const u = topo.adj[k];
      const r = edgeLength(posed, v, u) / edgeLength(rest, v, u);
      if (r < lo[v]) lo[v] = r;
      if (r > hi[v]) hi[v] = r;
    }
  for (let r = 0; r < rings; r++) {
    const nlo = lo.slice(),
      nhi = hi.slice();
    for (let v = 0; v < nv; v++)
      for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
        const u = topo.adj[k];
        if (lo[u] < nlo[v]) nlo[v] = lo[u];
        if (hi[u] > nhi[v]) nhi[v] = hi[u];
      }
    lo = nlo;
    hi = nhi;
  }
  return { lo, hi };
}

export function tensionRelax2(
  topo: MeshTopology,
  rest: ArrayLike<number>,
  posed: ArrayLike<number>,
  rotations: ArrayLike<number>,
  labels: readonly string[],
  o: TensionRelax2Options,
): TensionRelax2Result {
  return tensionRelaxCore(topo, rest, posed, rotations, labels, o, 0);
}

/**
 * The 2.0.0 solve and projection. `countSoftness` 0 is 2.0.0: each projection sweep divides a vertex's accumulated
 * edge corrections by the number of its edges outside their limits, a count that steps by one when an edge reaches its
 * limit (tension-relax 3.0.0 counts each edge by smoothstep(excess / (countSoftness × rest length)) instead).
 */
export function tensionRelaxCore(
  topo: MeshTopology,
  rest: ArrayLike<number>,
  posed: ArrayLike<number>,
  rotations: ArrayLike<number>,
  labels: readonly string[],
  o: TensionRelax2Options,
  countSoftness: number,
): TensionRelax2Result {
  const nv = topo.vertexCount;
  const allowed = new Set(o.bones);
  const strain = vertexStrain(topo, rest, posed, o.strain === 'stretch');
  let mask = new Float64Array(nv);
  const span = Math.max(o.strainHigh - o.strainLow, 1e-9);
  for (let v = 0; v < nv; v++) mask[v] = smoothstep((strain[v] - o.strainLow) / span);
  for (let r = 0; r < o.rings; r++) {
    const next = mask.slice();
    for (let v = 0; v < nv; v++) {
      let m = next[v];
      for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) m = Math.max(m, mask[topo.adj[k]] * o.ringFalloff);
      next[v] = m;
    }
    mask = next;
  }
  for (let v = 0; v < nv; v++) if (!allowed.has(labels[v].split('.')[0])) mask[v] = 0;
  const { lo, hi } = neighbourhoodLimits(topo, rest, posed, o.limitRings);

  const delta = umbrellaLaplacian(topo, rest);
  const target = new Float64Array(nv * 3);
  const active: number[] = [];
  for (let v = 0; v < nv; v++) {
    if (!(mask[v] > 0)) continue;
    active.push(v);
    const R = v * 9,
      d = v * 3;
    target[d] = rotations[R] * delta[d] + rotations[R + 1] * delta[d + 1] + rotations[R + 2] * delta[d + 2];
    target[d + 1] = rotations[R + 3] * delta[d] + rotations[R + 4] * delta[d + 1] + rotations[R + 5] * delta[d + 2];
    target[d + 2] = rotations[R + 6] * delta[d] + rotations[R + 7] * delta[d + 1] + rotations[R + 8] * delta[d + 2];
  }
  let X = Float64Array.from(posed);
  for (let it = 0; it < o.iterations; it++) {
    const next = X.slice();
    for (const v of active) {
      const s = topo.adjStart[v],
        e = topo.adjStart[v + 1];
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
  const limitsOf = (v: number, u: number): [number, number] => {
    const c = Math.min(hi[v], hi[u]);
    return [Math.max(lo[v], lo[u]), o.ceilingFraction < 1 ? Math.max(edgeLength(posed, v, u) / edgeLength(rest, v, u), c * o.ceilingFraction) : c];
  };
  for (let round = 0; round < o.projectRounds; round++)
    for (let it = 0; it < o.projectIterations; it++) {
      const acc = new Float64Array(nv * 3);
      const cnt = new Float64Array(nv);
      for (const v of active)
        for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
          const u = topo.adj[k];
          if (u < v && mask[u] > 0) continue; // an edge between two active vertices once
          const l = edgeLength(X, v, u),
            l0 = edgeLength(rest, v, u);
          const [f, c] = limitsOf(v, u);
          const want = Math.min(Math.max(l, f * l0), c * l0);
          if (want === l || !(l > 1e-12)) continue;
          const g = (l - want) / l;
          const den = Math.max(mask[v] + mask[u], o.eps);
          const wv = mask[v] / den,
            wu = mask[u] / den;
          for (let c3 = 0; c3 < 3; c3++) {
            const e = X[v * 3 + c3] - X[u * 3 + c3];
            acc[v * 3 + c3] -= g * e * wv;
            acc[u * 3 + c3] += g * e * wu;
          }
          const w = countSoftness > 0 ? smoothstep(Math.abs(l - want) / (countSoftness * l0)) : 1;
          cnt[v] += w;
          cnt[u] += w;
        }
      for (let v = 0; v < nv; v++) {
        if (!cnt[v]) continue;
        const den = countSoftness > 0 ? Math.max(1, cnt[v]) : cnt[v];
        X[v * 3] += acc[v * 3] / den;
        X[v * 3 + 1] += acc[v * 3 + 1] / den;
        X[v * 3 + 2] += acc[v * 3 + 2] / den;
      }
    }
  let violations = 0,
    worstLogExcess = 0,
    maxDisplacement = 0;
  for (const v of active) {
    maxDisplacement = Math.max(maxDisplacement, Math.hypot(X[v * 3] - posed[v * 3], X[v * 3 + 1] - posed[v * 3 + 1], X[v * 3 + 2] - posed[v * 3 + 2]));
    for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
      const u = topo.adj[k];
      if (u < v && mask[u] > 0) continue;
      const r = edgeLength(X, v, u) / edgeLength(rest, v, u);
      const [f, c] = limitsOf(v, u);
      const e = Math.max(Math.log(f) - Math.log(r), Math.log(r) - Math.log(c), 0);
      if (e > 1e-9) violations++;
      if (e > worstLogExcess) worstLogExcess = e;
    }
  }
  return { positions: X, mask, activeVertices: active.length, violations, worstLogExcess, maxDisplacement };
}
