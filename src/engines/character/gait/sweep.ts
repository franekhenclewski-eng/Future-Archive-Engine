/**
 * What a foot passes over: a scan of the floor in a region, and the underside of a posed foot as a height profile, so
 * that a floor point under the foot gives its depth in the foot directly.
 *
 * The check runs from the floor to the foot, not only from points of the foot to the floor: a post between two sampled
 * points of a sole, or under a foot between two sampled instants of a swing, is still a point of the floor that the
 * foot has to clear. The scan finds every raised part (or hole) that holds a disc of 15 mm; its edges are then
 * followed to 2 mm.
 */
import { add3, fwd, leftOf, qMulXyzw, qPitch, qRotate } from './frame.js';
import type { FootOutline } from './foot.js';
import { isLevel } from './ground.js';
import type { FloorSampler, FootGeometry, FootPose, V3 } from './types.js';

/** Height differences up to this are one level (m). */
export const LEVEL_EPS = 1e-3;
/** Spacing of the scan (m): a disc wider than its diagonal (14.1 mm) always holds a node. */
const SCAN = 0.01;
/** Cells with an edge in them are scanned again this many times finer (2 mm), and each crossing is bisected. */
const REFINE = 5;
const BISECT = 6;
/** Spacing of the profile's heights along the foot (m). */
const STEP = 0.002;

export interface FloorPoint {
  x: number;
  z: number;
  /** null: no floor here */
  y: number | null;
  single: boolean;
  /** open ground (types.ts FloorSample) */
  slope?: [number, number];
}

/** A rectangle of the floor: forward [f0, f1] and left [l0, l1] of the frame at (x, z) with yaw `yaw`. */
export interface Region {
  x: number;
  z: number;
  yaw: number;
  f0: number;
  f1: number;
  l0: number;
  l1: number;
}

export interface FloorScan {
  /** the height of the region when it is one level (nodes and edges are then empty); null when it is not (levels, stairs, a place without floor) */
  flat: number | null;
  nodes: FloorPoint[];
  /** points on both sides of every edge between two levels, and between floor and no floor */
  edges: FloorPoint[];
}

const sameLevel = (a: FloorPoint, b: FloorPoint): boolean =>
  a.single === b.single && isLevel(a.slope) && isLevel(b.slope) && (a.y === null || b.y === null ? a.y === b.y : Math.abs(a.y - b.y) <= LEVEL_EPS);

export function scanFloor(floor: FloorSampler, r: Region): FloorScan {
  const F = fwd(r.yaw);
  const Lv = leftOf(r.yaw);
  const at = (f: number, l: number): FloorPoint => {
    const x = r.x + F[0] * f + Lv[0] * l;
    const z = r.z + F[2] * f + Lv[2] * l;
    const p = floor(x, z);
    return { x, z, y: p.y, single: p.single, slope: p.slope };
  };
  const nf = Math.max(1, Math.ceil((r.f1 - r.f0) / SCAN));
  const nl = Math.max(1, Math.ceil((r.l1 - r.l0) / SCAN));
  const df = (r.f1 - r.f0) / nf;
  const dl = (r.l1 - r.l0) / nl;
  const first = at(r.f0, r.l0);
  let flat = first.y !== null && first.single && isLevel(first.slope);
  for (let i = 0; flat && i <= nf; i++) for (let j = 0; flat && j <= nl; j++) flat = sameLevel(at(r.f0 + i * df, r.l0 + j * dl), first);
  if (flat) return { flat: first.y, nodes: [], edges: [] };
  const nodes: FloorPoint[] = [];
  for (let i = 0; i <= nf; i++) for (let j = 0; j <= nl; j++) nodes.push(at(r.f0 + i * df, r.l0 + j * dl));
  const edges: FloorPoint[] = [];
  /** the crossing between two places of different height: a point on each side of it */
  const cross = (a: [number, number], pa: FloorPoint, b: [number, number], pb: FloorPoint) => {
    for (let k = 0; k < BISECT; k++) {
      const m: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const pm = at(m[0], m[1]);
      if (sameLevel(pm, pa)) [a, pa] = [m, pm];
      else [b, pb] = [m, pm];
    }
    edges.push(pa, pb);
  };
  const node = (i: number, j: number) => nodes[i * (nl + 1) + j];
  for (let i = 0; i < nf; i++)
    for (let j = 0; j < nl; j++) {
      const c = [node(i, j), node(i + 1, j), node(i, j + 1), node(i + 1, j + 1)];
      // stairs and open ground have no edges to follow: their nodes say what they are
      if (c.every((p) => sameLevel(p, c[0])) || c.some((p) => !p.single || p.slope)) continue;
      const place = (u: number, v: number): [number, number] => [r.f0 + (i + u / REFINE) * df, r.l0 + (j + v / REFINE) * dl];
      const fine: FloorPoint[][] = [];
      for (let u = 0; u <= REFINE; u++) fine.push(Array.from({ length: REFINE + 1 }, (_, v) => at(...place(u, v))));
      for (let u = 0; u <= REFINE; u++)
        for (let v = 0; v <= REFINE; v++) {
          if (u < REFINE && !sameLevel(fine[u][v], fine[u + 1][v])) cross(place(u, v), fine[u][v], place(u + 1, v), fine[u + 1][v]);
          if (v < REFINE && !sameLevel(fine[u][v], fine[u][v + 1])) cross(place(u, v), fine[u][v], place(u, v + 1), fine[u][v + 1]);
        }
    }
  return { flat: null, nodes, edges };
}

/** The underside of a posed foot: its lowest height at every STEP along the foot, and its rise across it (only a foot on open ground leans). */
export interface FootProfile {
  x: number;
  z: number;
  /** forward and left of the foot on the floor, as [x, z] */
  forward: [number, number];
  left: [number, number];
  half: number;
  /** rise per metre to the left; absent for a foot that stands upright */
  lean?: number;
  /** place along the foot of low[0] (m from the sole origin) */
  start: number;
  low: Float64Array;
}

/**
 * The profile of a pose. `grow` (m) lengthens and widens the foot on the floor: by half of what it moves between two
 * sampled instants, so that nothing it passes over is missed between them.
 */
export function footProfile(pose: Pick<FootPose, 'sole' | 'toe'>, g: FootGeometry, outline: FootOutline, grow: { length: number; width: number } = { length: 0, width: 0 }): FootProfile {
  const q = pose.sole.quat;
  const o = pose.sole.origin;
  const left = qRotate(q, [1, 0, 0]);
  // (a foot that leans: its directions on the floor, and what one metre of the floor to the left is on the foot)
  const across = Math.abs(left[1]) > 1e-9 ? Math.hypot(left[0], left[2]) : 1;
  if (across !== 1) for (const k of [0, 2]) left[k] /= across;
  const forward: [number, number] = [-left[2], left[0]];
  const qt = qMulXyzw(q, qPitch(pose.toe));
  const mtp = qRotate(q, [0, g.mtp[1], g.mtp[0]]);
  const flat = (w: V3): [number, number] => [w[0] * forward[0] + w[2] * forward[1], o[1] + w[1]];
  const segments = [outline.foot.map(([z, y]) => flat(qRotate(q, [0, y, z]))), outline.toe.map(([z, y]) => flat(add3(mtp, qRotate(qt, [0, y - g.mtp[1], z - g.mtp[0]]))))];
  let f0 = Infinity;
  let f1 = -Infinity;
  for (const s of segments)
    for (const [f] of s) {
      f0 = Math.min(f0, f);
      f1 = Math.max(f1, f);
    }
  const pad = grow.length + STEP / 2;
  const start = f0 - pad;
  const low = new Float64Array(Math.ceil((f1 - f0 + 2 * pad) / STEP) + 1).fill(Infinity);
  for (const s of segments)
    for (let i = 0; i < s.length; i++) {
      const p = s[i];
      const r = s[(i + 1) % s.length];
      const [a, b] = p[0] <= r[0] ? [p, r] : [r, p];
      const slope = b[0] - a[0] > 1e-9 ? (b[1] - a[1]) / (b[0] - a[0]) : null;
      for (let k = Math.max(0, Math.ceil((a[0] - pad - start) / STEP - 1e-9)); k < low.length; k++) {
        const f = start + k * STEP;
        if (f > b[0] + pad + 1e-9) break;
        const y = slope === null ? Math.min(a[1], b[1]) : Math.min(a[1] + slope * (Math.max(a[0], f - pad) - a[0]), a[1] + slope * (Math.min(b[0], f + pad) - a[0]));
        if (y < low[k]) low[k] = y;
      }
    }
  return { x: o[0], z: o[2], forward, left: [left[0], left[2]], half: g.halfWidth + grow.width, ...(across === 1 ? {} : { lean: left[1] / across }), start, low };
}

/** Height of the foot's underside over a place of the floor; Infinity where the foot is not over it. */
export function undersideOver(p: FootProfile, x: number, z: number): number {
  const dx = x - p.x;
  const dz = z - p.z;
  const l = dx * p.left[0] + dz * p.left[1];
  if (Math.abs(l) > p.half) return Infinity;
  const k = Math.round((dx * p.forward[0] + dz * p.forward[1] - p.start) / STEP);
  if (!(k >= 0 && k < p.low.length)) return Infinity;
  return p.lean ? p.low[k] + l * p.lean : p.low[k];
}

/** Places across the foot under each of its lowest lines (heel, ball, tip): where a level floor is met first. */
export function lowestPlaces(p: FootProfile): Array<[number, number]> {
  const at: number[] = [];
  for (let i = 0; i < p.low.length;) {
    let e = i;
    while (e + 1 < p.low.length && Math.abs(p.low[e + 1] - p.low[i]) < 1e-9) e++;
    if (Number.isFinite(p.low[i]) && (i === 0 || p.low[i - 1] > p.low[i]) && (e === p.low.length - 1 || p.low[e + 1] > p.low[i])) at.push(...new Set([i, (i + e) >> 1, e]));
    i = e + 1;
  }
  const n = Math.max(1, Math.ceil((2 * p.half) / SCAN));
  const out: Array<[number, number]> = [];
  for (const k of at)
    for (let i = 0; i <= n; i++) {
      const f = p.start + k * STEP;
      // a hair inside the edge lines, so that rounding does not put a place off the foot
      const l = (-1 + (2 * i) / n) * (p.half - 1e-9);
      out.push([p.x + p.forward[0] * f + p.left[0] * l, p.z + p.forward[1] * f + p.left[1] * l]);
    }
  return out;
}

/** Places under the whole of a foot, two centimetres apart along it, at both edges and in the middle: where open ground may meet it. */
export function placesUnder(p: FootProfile): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let k = 0; k < p.low.length; k += 10)
    for (const l of [-p.half + 1e-9, 0, p.half - 1e-9]) out.push([p.x + p.forward[0] * (p.start + k * STEP) + p.left[0] * l, p.z + p.forward[1] * (p.start + k * STEP) + p.left[1] * l]);
  return out;
}

/** The region under all of the given profiles, in the frame at (x, z) with yaw `yaw`, widened by `pad`. */
export function regionOf(profiles: readonly FootProfile[], x: number, z: number, yaw: number, pad: number): Region {
  const F = fwd(yaw);
  const Lv = leftOf(yaw);
  const r: Region = { x, z, yaw, f0: Infinity, f1: -Infinity, l0: Infinity, l1: -Infinity };
  for (const p of profiles)
    for (const f of [p.start, p.start + (p.low.length - 1) * STEP])
      for (const l of [-p.half, p.half]) {
        const dx = p.x + p.forward[0] * f + p.left[0] * l - x;
        const dz = p.z + p.forward[1] * f + p.left[1] * l - z;
        const a = dx * F[0] + dz * F[2];
        const c = dx * Lv[0] + dz * Lv[2];
        r.f0 = Math.min(r.f0, a - pad);
        r.f1 = Math.max(r.f1, a + pad);
        r.l0 = Math.min(r.l0, c - pad);
        r.l1 = Math.max(r.l1, c + pad);
      }
  return r;
}
