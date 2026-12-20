/**
 * Tension relaxation corrective, version 3.0.0 (Stage III, H1 follow-up; global stage 4): 2.0.0 with a continuous
 * projection count.
 *
 * 2.0.0's edge-limit projection (tension-relax2.ts) is a Jacobi sweep: each vertex adds up the corrections of its edges
 * outside their limits and divides the sum by how many there are. That count steps by one when an edge reaches its
 * limit; the new edge's own correction is 0 at that moment, but the other edges' sum is divided by one more, so the
 * vertex jumps (micrometres per sweep on the motion engine's tracks, docs/deformation/TEMPORAL.md §9.1 and §10).
 * 3.0.0 counts each edge by smoothstep(excess / (`countSoftness` × its rest length)), 0 when it reaches its limit and 1
 * once it is `countSoftness` beyond, and divides by max(1, the count): a continuous function of the positions. Nothing
 * else changes (mask, solve, limits, sweeps). Opt-in by version; the default stack keeps 2.0.0.
 */
import type { MeshTopology } from '../topology.js';
import { DEFAULT_TENSION_RELAX2, tensionRelaxCore, type TensionRelax2Options, type TensionRelax2Result } from './tension-relax2.js';

export const TENSION_RELAX3_VERSION = '3.0.0';

export interface TensionRelax3Options extends TensionRelax2Options {
  /** relative edge excess (of its rest length) at which an edge counts fully in the projection's divisor */
  countSoftness: number;
}

export const DEFAULT_TENSION_RELAX3: TensionRelax3Options = { ...DEFAULT_TENSION_RELAX2, countSoftness: 0.01 };

export function tensionRelax3(
  topo: MeshTopology,
  rest: ArrayLike<number>,
  posed: ArrayLike<number>,
  rotations: ArrayLike<number>,
  labels: readonly string[],
  o: TensionRelax3Options,
): TensionRelax2Result {
  if (!(o.countSoftness > 0)) throw new Error(`tension-relax 3.0.0: countSoftness must be > 0 (got ${o.countSoftness})`);
  return tensionRelaxCore(topo, rest, posed, rotations, labels, o, o.countSoftness);
}
