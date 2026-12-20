/**
 * Geometric measures of the hair representations (Stage III Part V, §8; round B2; global stage 4): numbers for what the
 * renders showed, so a change can be judged before and after without rendering.
 *
 * Envelope (L3) — envelopeMeasures, in direction space around the cranium centre (azimuth 0 = front, +90° = the
 * character's left; elevation from the horizontal), the mesh drawn into a 0.5° grid where its vertex alpha is ≥ 0.5:
 *   hairline   per azimuth over the forehead (|az| ≤ 45°) the lowest elevation of the covered run that reaches 60°;
 *              stepMaxDeg = the largest change between azimuths 1° apart (a 5° × 3.75° cell grid gives steps of one
 *              cell row, 3.75°), roughnessDeg = RMS deviation from its ±5° moving mean, offsetDeg = mean (envelope −
 *              scalp hairline) (< 0: the envelope comes down over the forehead).
 *   sides      the same beside the face: per elevation −30°…25° (1° rows) the first covered azimuth from the front on
 *              each side; stepMaxDeg between rows 1° apart (cell steps: 5° of azimuth), roughnessDeg from a ±3° mean.
 *   seeThrough directions over the scalp where the envelope is missing or more than 1 mm inside the skin: the scalp shows
 *              through. Solid-angle share of the scalp, and the count of 0.5° cells in the parting area (|az| ≤ 30°,
 *              el ≥ 20°).
 *   lumpiness  RMS (mm) of the envelope radius minus its ±10° box mean, over the covered cap (el ≥ 0) away from its
 *              edge (the whole box covered; the edge closes towards the head by design).
 *
 * Strands (L0) — strandZoneCoverage: what a camera sees of the scalp through the strands. The scalp and the strands are
 * projected orthographically along a view direction onto 0.5 mm pixels; each strand piece in front of the scalp adds
 * width × length / pixel area of optical depth τ to its pixel; coverage = 1 − e^−τ (strands as randomly placed
 * fibres). Per scalp zone: the mean coverage of its visible pixels and the share of pixels with coverage < 0.5 (bare).
 * Zones (by the direction of a scalp triangle from the cranium centre and its distance along the scalp from the
 * hairline): front band (|az| ≤ 50°, ≤ 30 mm from the hairline), side band, back band (|az| ≥ 130°), crown (el ≥ 55°)
 * and the rest. Also roots per cm² per zone.
 *
 * Pure functions of meshes and strands in the hair head frame (pass `frame` for world positions).
 */
import type { RigidFrame, V3 } from '../contracts.js';
import { frameToLocal } from './collision.js';
import type { MeshLevel, StrandLevel } from './representations.js';
import type { ScalpMesh } from './scalp.js';

export const HAIR_MEASURES_VERSION = '1.0.0';

const DEG = 180 / Math.PI;
const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: ArrayLike<number>): number => Math.hypot(a[0], a[1], a[2]);
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: ArrayLike<number>): V3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const local = (P: ArrayLike<number>, frame?: RigidFrame): Float64Array => {
  if (!frame) return Float64Array.from(P);
  const out = new Float64Array(P.length);
  for (let i = 0; i < P.length; i += 3) out.set(frameToLocal(frame, [P[i], P[i + 1], P[i + 2]]), i);
  return out;
};

/** Azimuth (0 = front −y, +π/2 = the character's left +x) and elevation of a direction (hair head frame). */
export function azEl(d: ArrayLike<number>): [number, number] {
  const r = len(d) || 1;
  return [Math.atan2(d[0], -d[1]), Math.asin(Math.max(-1, Math.min(1, d[2] / r)))];
}

// ---------------------------------------------------------------------------------------------------------------
// Direction-space raster

export interface DirectionRaster {
  /** cells per degree */
  perDeg: number;
  /** columns (azimuth −180°…180°) and rows (elevation −90°…90°) */
  width: number;
  height: number;
  /** 1 where a triangle covers the cell centre (with alpha ≥ 0.5 when the mesh has alpha) */
  covered: Uint8Array;
  /** largest radius from the centre among the covering triangles (m) */
  radius: Float32Array;
}

/** Draws a mesh (head frame) into an azimuth × elevation grid around `center` (0.5° cells by default). */
export function directionRaster(P: ArrayLike<number>, T: ArrayLike<number>, center: ArrayLike<number>, opts: { alpha?: ArrayLike<number>; perDeg?: number } = {}): DirectionRaster {
  const perDeg = opts.perDeg ?? 2;
  const W = 360 * perDeg,
    H = 180 * perDeg;
  const covered = new Uint8Array(W * H);
  const radius = new Float32Array(W * H);
  const nv = P.length / 3;
  const az = new Float64Array(nv),
    el = new Float64Array(nv),
    r = new Float64Array(nv);
  for (let v = 0; v < nv; v++) {
    const d = sub([P[3 * v], P[3 * v + 1], P[3 * v + 2]], center);
    [az[v], el[v]] = azEl(d);
    r[v] = len(d);
  }
  const alpha = opts.alpha;
  const put = (cell: number, ids: number[], w: number[]): void => {
    if (alpha && w[0] * alpha[ids[0]] + w[1] * alpha[ids[1]] + w[2] * alpha[ids[2]] < 0.5) return;
    covered[cell] = 1;
    radius[cell] = Math.max(radius[cell], w[0] * r[ids[0]] + w[1] * r[ids[1]] + w[2] * r[ids[2]]);
  };
  // rows within CAP of a pole: rays from the centre (a triangle around the pole spans every azimuth, which the planar
  // rasterisation below cannot draw; 1.0.0 left the crown empty)
  const CAP = 25;
  const capRow = (y: number): boolean => Math.abs((y + 0.5) / perDeg - 90) >= 90 - CAP;
  for (let t = 0; t < T.length; t += 3) {
    const ids = [T[t], T[t + 1], T[t + 2]];
    const e = ids.map((v) => el[v] * DEG);
    const q = ids.map((v) => sub([P[3 * v], P[3 * v + 1], P[3 * v + 2]], center));
    const n = cross(sub(q[1], q[0]), sub(q[2], q[0]));
    const poleHit = (s: number): boolean => {
      // does the ray along ±z cross the triangle?
      const d: V3 = [0, 0, s];
      const w = bary(q, d, n);
      return w !== null;
    };
    let lo = Math.min(...e),
      hi = Math.max(...e);
    // the edges seen from the centre are great-circle arcs, which can rise above both ends: sample them
    for (let k = 0; k < 3; k++)
      for (let f = 1; f < 16; f++) {
        const a = q[k],
          b = q[(k + 1) % 3];
        const m = [a[0] + (f / 16) * (b[0] - a[0]), a[1] + (f / 16) * (b[1] - a[1]), a[2] + (f / 16) * (b[2] - a[2])];
        const ee = azEl(m)[1] * DEG;
        lo = Math.min(lo, ee);
        hi = Math.max(hi, ee);
      }
    if (poleHit(1)) hi = 90;
    if (poleHit(-1)) lo = -90;
    if (hi < 90 - CAP - 1 && lo > -90 + CAP + 1) continue;
    const y0 = Math.max(0, Math.floor((lo + 90) * perDeg) - 1),
      y1 = Math.min(H - 1, Math.ceil((hi + 90) * perDeg) + 1);
    for (let y = y0; y <= y1; y++) {
      if (!capRow(y)) continue;
      const elr = ((y + 0.5) / perDeg - 90) / DEG;
      for (let x = 0; x < W; x++) {
        const azr = ((x + 0.5) / perDeg - 180) / DEG;
        const d: V3 = [Math.sin(azr) * Math.cos(elr), -Math.cos(azr) * Math.cos(elr), Math.sin(elr)];
        const w = bary(q, d, n);
        if (w) put(y * W + x, ids, w);
      }
    }
  }
  for (let t = 0; t < T.length; t += 3) {
    const ids = [T[t], T[t + 1], T[t + 2]];
    const a = ids.map((v) => az[v] * DEG),
      e = ids.map((v) => el[v] * DEG);
    // a vertex at a pole takes the azimuth of the others
    const atPole = e.map((x) => Math.abs(x) > 89.5);
    const others = a.filter((_, k) => !atPole[k]);
    if (!others.length) continue;
    for (let k = 0; k < 3; k++) if (atPole[k]) a[k] = others.reduce((x, y) => x + y, 0) / others.length;
    // across the ±180° seam: unwrap
    if (Math.max(...a) - Math.min(...a) > 180) for (let k = 0; k < 3; k++) if (a[k] < 0) a[k] += 360;
    if (Math.max(...a) - Math.min(...a) > 180) continue;
    const ax = a.map((x) => (x + 180) * perDeg - 0.5),
      ey = e.map((x) => (x + 90) * perDeg - 0.5);
    const det = (ax[1] - ax[0]) * (ey[2] - ey[0]) - (ax[2] - ax[0]) * (ey[1] - ey[0]);
    if (Math.abs(det) < 1e-12) continue;
    const x0 = Math.ceil(Math.min(...ax)),
      x1 = Math.floor(Math.max(...ax)),
      y0 = Math.max(0, Math.ceil(Math.min(...ey))),
      y1 = Math.min(H - 1, Math.floor(Math.max(...ey)));
    for (let y = y0; y <= y1; y++) {
      if (capRow(y)) continue;
      for (let x = x0; x <= x1; x++) {
        const w1 = ((x - ax[0]) * (ey[2] - ey[0]) - (ax[2] - ax[0]) * (y - ey[0])) / det;
        const w2 = ((ax[1] - ax[0]) * (y - ey[0]) - (x - ax[0]) * (ey[1] - ey[0])) / det;
        const w0 = 1 - w1 - w2;
        if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue;
        put(y * W + (((x % W) + W) % W), ids, [w0, w1, w2]);
      }
    }
  }
  return { perDeg, width: W, height: H, covered, radius };
}

/** Barycentric weights where the ray from the origin along d crosses triangle q (normal n), or null. */
function bary(q: V3[], d: V3, n: V3): [number, number, number] | null {
  const dn = dot(d, n);
  if (Math.abs(dn) < 1e-15) return null;
  const t = dot(q[0], n) / dn;
  if (t <= 0) return null;
  const p: V3 = [d[0] * t, d[1] * t, d[2] * t];
  const nn = dot(n, n);
  const w1 = dot(cross(sub(p, q[0]), sub(q[2], q[0])), n) / nn;
  const w2 = dot(cross(sub(q[1], q[0]), sub(p, q[0])), n) / nn;
  const w0 = 1 - w1 - w2;
  if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) return null;
  return [w0, w1, w2];
}

// ---------------------------------------------------------------------------------------------------------------
// Envelope

export interface EnvelopeMeasures {
  hairline: { azimuths: number; stepMaxDeg: number; roughnessDeg: number; offsetDeg: number };
  /** the hair's edge beside the face: per elevation −30°…25° (1° rows) the first covered azimuth from the front, each side */
  sides: { rows: number; stepMaxDeg: number; roughnessDeg: number };
  seeThrough: { share: number; partingCells: number; cells: number };
  lumpinessMm: number;
}

/** Lowest elevation (degrees) of the covered run that contains 60°, per column; NaN where 60° is not covered. */
function hairlineProfile(r: DirectionRaster, columns: number[]): number[] {
  const top = Math.round((60 + 90) * r.perDeg);
  return columns.map((x) => {
    if (!r.covered[top * r.width + x]) return NaN;
    let y = top;
    while (y > 0 && r.covered[(y - 1) * r.width + x]) y--;
    return (y + 0.5) / r.perDeg - 90;
  });
}

/** Envelope measures (see the module doc) of an L3 mesh against its scalp. */
export function envelopeMeasures(env: MeshLevel, scalp: ScalpMesh, frame?: RigidFrame): EnvelopeMeasures {
  const c = scalp.cranium.center;
  const E = directionRaster(local(env.positions, frame), env.triangles, c, env.alpha ? { alpha: env.alpha } : {});
  const S = directionRaster(scalp.positions, scalp.triangles, c);
  const { width: W, height: H, perDeg } = E;
  const col = (azDeg: number): number => Math.round((azDeg + 180) * perDeg - 0.5);
  const azs = Array.from({ length: 91 }, (_, k) => k - 45);
  const columns = azs.map(col);
  const he = hairlineProfile(E, columns),
    hs = hairlineProfile(S, columns);
  let stepMax = 0;
  for (let k = 1; k < he.length; k++) if (Number.isFinite(he[k]) && Number.isFinite(he[k - 1])) stepMax = Math.max(stepMax, Math.abs(he[k] - he[k - 1]));
  let rough = 0,
    nr = 0,
    off = 0,
    no = 0;
  for (let k = 0; k < he.length; k++) {
    if (!Number.isFinite(he[k])) continue;
    const win = he.slice(Math.max(0, k - 5), k + 6).filter(Number.isFinite);
    const m = win.reduce((x, y) => x + y, 0) / win.length;
    rough += (he[k] - m) ** 2;
    nr++;
    if (Number.isFinite(hs[k])) {
      off += he[k] - hs[k];
      no++;
    }
  }
  // the edges beside the face: first covered azimuth from the front, per row, on each side
  const sideProfiles = [1, -1].map((side) =>
    Array.from({ length: 56 }, (_, k) => {
      const y = Math.round((k - 30 + 90) * perDeg);
      if (E.covered[y * W + col(0)]) return NaN;
      for (let a = 0; a <= 90 * perDeg; a++) {
        const azDeg = (side * a) / perDeg;
        if (E.covered[y * W + col(azDeg)]) return azDeg * side;
      }
      return NaN;
    }),
  );
  let sStep = 0,
    sRough = 0,
    sn = 0;
  for (const pr of sideProfiles)
    for (let k = 0; k < pr.length; k++) {
      if (!Number.isFinite(pr[k])) continue;
      if (k && Number.isFinite(pr[k - 1])) sStep = Math.max(sStep, Math.abs(pr[k] - pr[k - 1]));
      const win = pr.slice(Math.max(0, k - 3), k + 4).filter(Number.isFinite);
      const m = win.reduce((x, y) => x + y, 0) / win.length;
      sRough += (pr[k] - m) ** 2;
      sn++;
    }
  // see-through: scalp directions without envelope (or with the envelope inside the skin)
  let scalpW = 0,
    holeW = 0,
    holes = 0,
    parting = 0;
  for (let y = 0; y < H; y++) {
    const elDeg = (y + 0.5) / perDeg - 90;
    const w = Math.cos(elDeg / DEG);
    for (let x = 0; x < W; x++) {
      const cell = y * W + x;
      if (!S.covered[cell]) continue;
      scalpW += w;
      if (E.covered[cell] && E.radius[cell] >= S.radius[cell] - 0.001) continue;
      holeW += w;
      holes++;
      const azDeg = (x + 0.5) / perDeg - 180;
      if (Math.abs(azDeg) <= 30 && elDeg >= 20) parting++;
    }
  }
  // lumpiness: radius minus its ±10° box mean (normalised over covered cells), separable
  const half = 10 * perDeg;
  const val = new Float64Array(W * H),
    wt = new Float64Array(W * H);
  for (let k = 0; k < W * H; k++)
    if (E.covered[k]) {
      val[k] = E.radius[k];
      wt[k] = 1;
    }
  const boxRows = (src: Float64Array): Float64Array => {
    const out = new Float64Array(W * H);
    for (let y = 0; y < H; y++) {
      let acc = 0;
      for (let x = -half; x <= half; x++) acc += src[y * W + ((x + W) % W)];
      for (let x = 0; x < W; x++) {
        out[y * W + x] = acc;
        acc += src[y * W + ((x + half + 1) % W)] - src[y * W + ((x - half + W) % W)];
      }
    }
    return out;
  };
  const boxCols = (src: Float64Array): Float64Array => {
    const out = new Float64Array(W * H);
    for (let x = 0; x < W; x++)
      for (let y = 0; y < H; y++) {
        let acc = 0;
        for (let q = Math.max(0, y - half); q <= Math.min(H - 1, y + half); q++) acc += src[q * W + x];
        out[y * W + x] = acc;
      }
    return out;
  };
  const sv = boxCols(boxRows(val)),
    sw = boxCols(boxRows(wt));
  let lump = 0,
    nl = 0;
  const full = (2 * half + 1) ** 2 - 0.5;
  for (let y = Math.round(90 * perDeg); y < H; y++)
    for (let x = 0; x < W; x++) {
      const k = y * W + x;
      // interior only: the whole ±10° box covered (the edge closes towards the head by design)
      if (!E.covered[k] || sw[k] < full) continue;
      lump += (E.radius[k] - sv[k] / sw[k]) ** 2;
      nl++;
    }
  return {
    hairline: { azimuths: nr, stepMaxDeg: stepMax, roughnessDeg: nr ? Math.sqrt(rough / nr) : NaN, offsetDeg: no ? off / no : NaN },
    sides: { rows: sn, stepMaxDeg: sStep, roughnessDeg: sn ? Math.sqrt(sRough / sn) : NaN },
    seeThrough: { share: scalpW > 0 ? holeW / scalpW : 0, partingCells: parting, cells: holes },
    lumpinessMm: nl ? Math.sqrt(lump / nl) * 1000 : NaN,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Strand coverage by scalp zone

export const SCALP_ZONES = ['front', 'sides', 'back', 'crown', 'rest'] as const;
export type ScalpZone = (typeof SCALP_ZONES)[number];

/** Zone of a scalp point from its direction (from the cranium centre) and its distance from the hairline (m). */
export function scalpZone(d: ArrayLike<number>, fromHairline: number): ScalpZone {
  const [a, e] = azEl(d);
  const az = Math.abs(a * DEG),
    el = e * DEG;
  if (el >= 55) return 'crown';
  if (az >= 130) return 'back';
  if (fromHairline > 0.03) return 'rest';
  return az <= 50 ? 'front' : 'sides';
}

/** Zone of every scalp triangle (by its centroid; distance from the hairline = mean of its vertices'). */
export function scalpTriangleZones(scalp: ScalpMesh, fromHairline: ArrayLike<number>): ScalpZone[] {
  const P = scalp.positions,
    T = scalp.triangles,
    c = scalp.cranium.center;
  const out: ScalpZone[] = [];
  for (let t = 0; t < T.length; t += 3) {
    const m: V3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) for (let q = 0; q < 3; q++) m[q] += P[3 * T[t + k] + q] / 3;
    const dist = (fromHairline[T[t]] + fromHairline[T[t + 1]] + fromHairline[T[t + 2]]) / 3;
    out.push(scalpZone(sub(m, c), dist));
  }
  return out;
}

/** A view direction (from the head towards the camera) from azimuth and elevation in degrees (HAIR_VIEWS). */
export function viewDirection(azDeg: number, elDeg: number): V3 {
  const a = azDeg / DEG,
    e = elDeg / DEG;
  return [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)];
}

export interface ZoneCoverage {
  /** visible scalp pixels of the zone (0.5 mm) */
  pixels: number;
  /** mean coverage 1 − e^−τ over them */
  coverage: number;
  /** share of them with coverage < 0.5 */
  bare: number;
}

/**
 * Coverage of the scalp zones by strands seen along `view` (see the module doc). `zones` per scalp triangle
 * (scalpTriangleZones); `pixel` in metres.
 */
export function strandZoneCoverage(
  s: Pick<StrandLevel, 'count' | 'points' | 'positions' | 'width'>,
  scalp: ScalpMesh,
  zones: readonly ScalpZone[],
  view: ArrayLike<number>,
  opts: { frame?: RigidFrame; pixel?: number } = {},
): Record<ScalpZone, ZoneCoverage> {
  const px = opts.pixel ?? 0.0005;
  const v = norm(view);
  const u1 = norm(Math.abs(v[2]) > 0.9 ? cross([1, 0, 0], v) : cross([0, 0, 1], v));
  const u2 = cross(v, u1);
  const P = scalp.positions,
    T = scalp.triangles;
  const half = 0.3;
  const N = Math.ceil((2 * half) / px);
  const ix = (p: ArrayLike<number>): [number, number] => [(dot(p, u1) + half) / px, (dot(p, u2) + half) / px];
  const depth = new Float32Array(N * N).fill(-Infinity);
  const zoneOf = new Int8Array(N * N).fill(-1);
  for (let t = 0; t < T.length; t += 3) {
    const q = [0, 1, 2].map((k) => [P[3 * T[t + k]], P[3 * T[t + k] + 1], P[3 * T[t + k] + 2]] as V3);
    // only triangles facing the camera
    if (dot(cross(sub(q[1], q[0]), sub(q[2], q[0])), v) * Math.sign(dot(sub(q[0], scalp.cranium.center), cross(sub(q[1], q[0]), sub(q[2], q[0])))) <= 0) continue;
    const xy = q.map(ix),
      d = q.map((p) => dot(p, v));
    const det = (xy[1][0] - xy[0][0]) * (xy[2][1] - xy[0][1]) - (xy[2][0] - xy[0][0]) * (xy[1][1] - xy[0][1]);
    if (Math.abs(det) < 1e-12) continue;
    const x0 = Math.max(0, Math.ceil(Math.min(xy[0][0], xy[1][0], xy[2][0]) - 0.5)),
      x1 = Math.min(N - 1, Math.floor(Math.max(xy[0][0], xy[1][0], xy[2][0]) - 0.5)),
      y0 = Math.max(0, Math.ceil(Math.min(xy[0][1], xy[1][1], xy[2][1]) - 0.5)),
      y1 = Math.min(N - 1, Math.floor(Math.max(xy[0][1], xy[1][1], xy[2][1]) - 0.5));
    const zi = SCALP_ZONES.indexOf(zones[t / 3]);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const X = x + 0.5,
          Y = y + 0.5;
        const w1 = ((X - xy[0][0]) * (xy[2][1] - xy[0][1]) - (xy[2][0] - xy[0][0]) * (Y - xy[0][1])) / det;
        const w2 = ((xy[1][0] - xy[0][0]) * (Y - xy[0][1]) - (X - xy[0][0]) * (xy[1][1] - xy[0][1])) / det;
        const w0 = 1 - w1 - w2;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * d[0] + w1 * d[1] + w2 * d[2];
        const k = y * N + x;
        if (z > depth[k]) {
          depth[k] = z;
          zoneOf[k] = zi;
        }
      }
  }
  const tau = new Float32Array(N * N);
  const S = local(s.positions, opts.frame);
  const np = s.points;
  for (let i = 0; i < s.count; i++) {
    const w = s.width[i];
    for (let k = 0; k + 1 < np; k++) {
      const a = 3 * (i * np + k),
        b = a + 3;
      const seg = [S[b] - S[a], S[b + 1] - S[a + 1], S[b + 2] - S[a + 2]];
      const L = len(seg);
      const steps = Math.max(1, Math.ceil(L / (0.5 * px)));
      const piece = (w * (L / steps)) / (px * px);
      for (let q = 0; q < steps; q++) {
        const f = (q + 0.5) / steps;
        const p: V3 = [S[a] + f * seg[0], S[a + 1] + f * seg[1], S[a + 2] + f * seg[2]];
        const [X, Y] = ix(p);
        const x = Math.floor(X),
          y = Math.floor(Y);
        if (x < 0 || y < 0 || x >= N || y >= N) continue;
        const kk = y * N + x;
        if (zoneOf[kk] < 0 || dot(p, v) <= depth[kk] + 0.0005) continue;
        tau[kk] += piece;
      }
    }
  }
  const out = Object.fromEntries(SCALP_ZONES.map((z) => [z, { pixels: 0, coverage: 0, bare: 0 }])) as Record<ScalpZone, ZoneCoverage>;
  for (let k = 0; k < N * N; k++) {
    if (zoneOf[k] < 0) continue;
    const z = out[SCALP_ZONES[zoneOf[k]]];
    const cov = 1 - Math.exp(-tau[k]);
    z.pixels++;
    z.coverage += cov;
    if (cov < 0.5) z.bare++;
  }
  for (const z of Object.values(out))
    if (z.pixels) {
      z.coverage /= z.pixels;
      z.bare /= z.pixels;
    }
  return out;
}

/** Strand roots per cm² of each zone (roots = the first point of each strand; zone area = its scalp triangles). */
export function zoneRootDensity(s: Pick<StrandLevel, 'count' | 'points' | 'positions'>, scalp: ScalpMesh, fromHairline: ArrayLike<number>, frame?: RigidFrame): Record<ScalpZone, number> {
  const zones = scalpTriangleZones(scalp, fromHairline);
  const area = Object.fromEntries(SCALP_ZONES.map((z) => [z, 0])) as Record<ScalpZone, number>;
  zones.forEach((z, t) => (area[z] += scalp.triangleArea[t]));
  // a root's zone: that of the nearest scalp vertex's distance and its own direction
  const count = Object.fromEntries(SCALP_ZONES.map((z) => [z, 0])) as Record<ScalpZone, number>;
  const P = scalp.positions;
  const nv = P.length / 3;
  for (let i = 0; i < s.count; i++) {
    const o = 3 * i * s.points;
    const p = frame ? frameToLocal(frame, [s.positions[o], s.positions[o + 1], s.positions[o + 2]]) : [s.positions[o], s.positions[o + 1], s.positions[o + 2]];
    let best = 0,
      bd = Infinity;
    for (let v = 0; v < nv; v++) {
      const d = (P[3 * v] - p[0]) ** 2 + (P[3 * v + 1] - p[1]) ** 2 + (P[3 * v + 2] - p[2]) ** 2;
      if (d < bd) {
        bd = d;
        best = v;
      }
    }
    count[scalpZone(sub(p, scalp.cranium.center), fromHairline[best])]++;
  }
  return Object.fromEntries(SCALP_ZONES.map((z) => [z, area[z] > 0 ? count[z] / (area[z] * 1e4) : 0])) as Record<ScalpZone, number>;
}
