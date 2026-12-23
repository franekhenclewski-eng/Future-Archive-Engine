/**
 * The last step of the garment fit (fit.ts): what a height above the skin cannot clear.
 *
 * The fit gives every particle one unknown, its height along its own skin's normal. A collar that must move sideways
 * past a neck, or a fold whose two sheets lie over one another, has no height that clears it. Here the particles move
 * in all three directions, and only where the measurement of internal Stage 2 (global stage 3) itself finds a defect:
 *
 *  - a covered vertex (skin, or a garment worn under this one) that is outside its nearest face: the face moves out
 *    along its own normal until the vertex is inside it;
 *  - a covered vertex that is inside its own sheet, but nearer to the back of another sheet of the same garment (a fold):
 *    the two sheets share the way, the own one towards the vertex, the other one away from it;
 *  - a cloth edge that cuts through skin the garment does not cover to the last corner (the chord of a hem over a round
 *    arm): the edge moves out of the skin; a face that such skin stands through moves over it, or back from it where the
 *    skin belongs to another part of the body and faces the cloth (an arm beside a jacket).
 *
 * A face moves by the smallest displacement of its three particles that moves the point in question by what is missing
 * (position-based dynamics, Müller et al. 2007, with equal masses: Δk = c · bk / Σ b²); a particle that several faces
 * ask for takes the mean. The displacement is spread over the rest of the garment with the energy of the height fit.
 *
 * Every round is measured before the next one starts and the best state is kept: the fewest failing checks (the C5
 * fraction of what is covered, and no crossing of skin that is not), then the fewest counted defects, then the fewest
 * corrections left. A state in which a check fails that passed at the start is never kept, so this step cannot make a
 * check worse than the height fit left it.
 */
import type { BodySurface } from './body-surface.js';
import { C5_FRACTION_LIMIT, openSkin } from './measure.js';
import { MeshBvh, edgeHits, edgesOf, triNormal, vertexNormals, type Nearest } from './mesh.js';

/** What a garment covers in the bind pose: the vertices the C5 measurement looks at. */
export interface GarmentCover {
  /** body vertices under the garment */
  skin: ArrayLike<number>;
  /** garment worn under this one -> its vertices under this one */
  garments?: Record<string, ArrayLike<number>>;
}

export interface ProjectionOptions {
  /** the most rounds; 0 switches the step off: the height fit is the result */
  rounds: number;
  /** a covered vertex is brought this far inside the face over it, m */
  insideM: number;
  /** cloth and skin it does not cover are parted by this, m */
  clearM: number;
  /** the signed distance above which the C5 measurement counts a vertex, m */
  toleranceM: number;
  /** a vertex further outside than this is not a contact of this face but another part of the body, m */
  reachM: number;
  /** a vertex further beyond the border of a face than this is not covered by it any more, m */
  lateralM: number;
  /** a face covers a vertex when their normals agree by more than this cosine, and faces it when they disagree by more */
  facingCos: number;
  /** how far under its contact offset a particle may be pushed over its own skin, m (the cloth–body check allows 2 mm) */
  underOffsetM: number;
  /** sweeps that spread a round's displacement over the garment */
  sweeps: number;
}

export const DEFAULT_PROJECTION: ProjectionOptions = {
  rounds: 60,
  insideM: 5e-4,
  clearM: 5e-4,
  toleranceM: 0.002,
  reachM: 0.012,
  lateralM: 0.03,
  facingCos: 0.03,
  underOffsetM: 0.0015,
  sweeps: 12,
};

/** One garment of the projection. `x` is read and written; `bvh` is built over `x`. */
export interface ProjectionSheet {
  id: string;
  solved: boolean;
  tris: Uint32Array;
  x: Float64Array;
  bvh: MeshBvh;
  /** skinned positions, and how far a particle may be from its own, m */
  target: Float64Array;
  maxDistanceM: number;
  /** neighbours over edges (CSR), their weights and the pull back to no displacement (fit.ts) */
  nbStart: Uint32Array;
  nb: Uint32Array;
  nbW: Float64Array;
  kappa: Float64Array;
  /** particles that must not move */
  held: ArrayLike<number>;
  /** written: particles that ended lower than their skin allows, because another part of the body lies under that skin there */
  overlap: Uint8Array;
  /** the skin frame of each particle that has one (fit.ts): normal, height of the skinned position, contact offset */
  framed: ArrayLike<number>;
  n: Float64Array;
  h0: Float64Array;
  off: Float64Array;
  cover?: GarmentCover;
}

export interface ProjectionStats {
  /** rounds that moved something, and the round whose state was kept (0: the height fit itself) */
  rounds: number;
  kept: number;
  /** vertices the C5 measurement counts, and pairs of skin and cloth triangles that cross (`skinCrossing`, measure.ts) */
  countedBefore: number;
  countedAfter: number;
  crossingsBefore: number;
  crossingsAfter: number;
}

interface Work {
  s: ProjectionSheet;
  start: Float64Array;
  /** the lowest each particle may stand over its own skin, m; lower where another part of the body lies under that skin */
  floor: Float64Array;
  skinFloor: Float64Array;
  /** displacement from the height fit, and the particles a correction has moved (the others follow them) */
  u: Float64Array;
  led: Uint8Array;
  sum: Float64Array;
  n: Uint32Array;
  edges: ReturnType<typeof edgesOf>;
  /** skin triangles that may not cross this garment (openSkin, measure.ts), and their edges */
  skinEdges: ReturnType<typeof edgesOf>;
  bare: Uint8Array;
  /** how deep the corners of such a triangle lie under the skin of another part of the body, m */
  sunk: Map<number, number>;
}

/** Corrections below 20 µm are not worth another round (the same as in the height fit). */
const SMALL = 2e-5;

const edgeKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

/** The height of a particle above its own skin, along the normal of its frame. */
function heightOf(s: ProjectionSheet, i: number): number {
  let h = s.h0[i];
  for (let a = i * 3; a < i * 3 + 3; a++) h += (s.x[a] - s.target[a]) * s.n[a];
  return h;
}

/** Barycentric coordinates of a point seen along the normal `n` of a triangle; below 0 beyond the edge opposite that corner. */
function baryOf(X: ArrayLike<number>, i: number, j: number, k: number, n: ArrayLike<number>, p: ArrayLike<number>): number[] {
  const area = [
    [j, k],
    [k, i],
    [i, j],
  ].map(([a, b]) => {
    const [ax, ay, az] = [X[a * 3] - p[0], X[a * 3 + 1] - p[1], X[a * 3 + 2] - p[2]];
    const [bx, by, bz] = [X[b * 3] - p[0], X[b * 3 + 1] - p[1], X[b * 3 + 2] - p[2]];
    return (ay * bz - az * by) * n[0] + (az * bx - ax * bz) * n[1] + (ax * by - ay * bx) * n[2];
  });
  const all = area[0] + area[1] + area[2];
  return all > 0 ? area.map((a) => a / all) : [0, 0, 0];
}

/** Move the point `bary` of a triangle by `by` along `dir`: the smallest displacement of its particles that does it. */
function push(w: Work, tri: number, bary: ArrayLike<number>, dir: ArrayLike<number>, by: number): void {
  let bb = 0;
  for (let k = 0; k < 3; k++) if (!w.s.held[w.s.tris[tri * 3 + k]]) bb += bary[k] * bary[k];
  if (bb < 1e-6) return;
  for (let k = 0; k < 3; k++) {
    const i = w.s.tris[tri * 3 + k];
    if (w.s.held[i] || bary[k] < 1e-9) continue;
    const f = (by * bary[k]) / bb;
    for (let a = 0; a < 3; a++) w.sum[i * 3 + a] += f * dir[a];
    w.n[i]++;
  }
}

/** The covered vertices of one garment that are outside it: counts them as C5 does, and collects what moves the faces. */
function covered(
  w: Work,
  which: ArrayLike<number>,
  P: ArrayLike<number>,
  N: ArrayLike<number>,
  visible: ArrayLike<number> | null,
  o: ProjectionOptions,
): { covered: number; counted: number; asked: number } {
  const T = w.s.tris,
    X = w.s.x;
  let n = 0,
    counted = 0,
    asked = 0;
  for (let j = 0; j < which.length; j++) {
    const v = which[j];
    if (visible && !visible[v]) continue;
    n++;
    const x = P[v * 3],
      y = P[v * 3 + 1],
      z = P[v * 3 + 2];
    const q = w.s.bvh.nearest(x, y, z);
    if (!q) continue;
    if (q.signed > o.toleranceM) counted++;
    if (q.signed <= -o.insideM) continue;
    const cos = q.normal[0] * N[v * 3] + q.normal[1] * N[v * 3 + 1] + q.normal[2] * N[v * 3 + 2];
    if (cos > o.facingCos) {
      const out = (x - q.point[0]) * q.normal[0] + (y - q.point[1]) * q.normal[1] + (z - q.point[2]) * q.normal[2];
      if (out + o.insideM <= SMALL || out > o.reachM || q.lateral > o.lateralM) continue;
      // under its skin there on purpose (makeRoom): the vertex counts, the face stays
      if ([0, 1, 2].some((k) => w.floor[T[q.tri * 3 + k]] < w.skinFloor[T[q.tri * 3 + k]])) continue;
      asked++;
      push(w, q.tri, q.bary, q.normal, out + o.insideM);
    } else if (cos < -o.facingCos && q.lateral <= o.toleranceM) {
      // nearer to the back of another sheet than to its own
      const own: Nearest | null = w.s.bvh.nearest(x, y, z, 2 * o.reachM, (t) => {
        const m = triNormal(X, T[t * 3], T[t * 3 + 1], T[t * 3 + 2]);
        return m[0] * N[v * 3] + m[1] * N[v * 3 + 1] + m[2] * N[v * 3 + 2] > o.facingCos;
      });
      if (!own || own.signed > 0) continue;
      const way = own.distance - q.distance + o.clearM;
      if (way <= SMALL) continue;
      asked++;
      push(w, own.tri, own.bary, own.normal, -way / 2);
      push(w, q.tri, q.bary, q.normal, -way / 2);
    }
  }
  return { covered: n, counted, asked };
}

/**
 * Two parts of the body can lie in one another (an upper arm in the side of the chest). The cloth between them then has
 * no place above its own skin: it goes as far under it as the other part does, or that part is cut by the cloth.
 */
function makeRoom(w: Work, body: BodySurface, o: ProjectionOptions, skin: number, face: number): void {
  const T = w.s.tris,
    P = body.mesh.positions,
    BT = body.mesh.tris;
  let sunk = w.sunk.get(skin);
  if (sunk === undefined) {
    const n = triNormal(w.s.x, T[face * 3], T[face * 3 + 1], T[face * 3 + 2]);
    sunk = 0;
    for (let k = 0; k < 3; k++) {
      const v = BT[skin * 3 + k] * 3;
      // the skin under the cloth faces the way the cloth does, the other part the other way
      const q = body.signed(P[v], P[v + 1], P[v + 2], o.reachM, (t) => {
        const m = triNormal(P, BT[t * 3], BT[t * 3 + 1], BT[t * 3 + 2]);
        return m[0] * n[0] + m[1] * n[1] + m[2] * n[2] > 0;
      });
      if (q && -q.signed > sunk) sunk = -q.signed;
    }
    w.sunk.set(skin, sunk);
  }
  if (sunk <= SMALL) return;
  for (let k = 0; k < 3; k++) {
    const i = T[face * 3 + k];
    w.floor[i] = Math.min(w.floor[i], -(sunk + o.clearM));
  }
}

/** Where skin crosses a garment (`skinCrossing`, measure.ts): counts the pairs of triangles, and collects what moves the cloth out. */
function crossing(w: Work, body: BodySurface, o: ProjectionOptions): { pairs: number; asked: number } {
  const T = w.s.tris,
    X = w.s.x,
    P = body.mesh.positions,
    N = body.vertexNormals;
  const BT = body.mesh.tris;
  const skinNormal = (t: number) => triNormal(P, BT[t * 3], BT[t * 3 + 1], BT[t * 3 + 2]);
  const pairs = new Set<string>();
  let asked = 0;
  // cloth edges through skin: the part of the edge inside the skin moves out by its depth
  const cut = new Map<string, { e: (typeof w.edges)[number]; way: [number, number, number] }>();
  // skin that faces the cloth is that of another part of the body (an arm beside a jacket)
  const faces = (skin: number, face: number) => {
    const m = skinNormal(skin),
      n = triNormal(X, T[face * 3], T[face * 3 + 1], T[face * 3 + 2]);
    if (m[0] * n[0] + m[1] * n[1] + m[2] * n[2] < 0) makeRoom(w, body, o, skin, face);
  };
  for (const h of edgeHits(X, w.edges, body.bvh, (t) => w.bare[t] === 1)) {
    for (const t of h.own) {
      pairs.add(`${h.tri},${t}`);
      faces(h.tri, t);
    }
    const key = edgeKey(h.a, h.b);
    const c = cut.get(key) ?? { e: { a: h.a, b: h.b, own: h.own }, way: [0, 0, 0] };
    const m = skinNormal(h.tri);
    for (let k = 0; k < 3; k++) c.way[k] += m[k];
    cut.set(key, c);
  }
  for (const { e, way } of cut.values()) {
    // where the edge enters and leaves the body, through covered skin too
    const ends = [
      0,
      ...edgeHits(X, [e], body.bvh)
        .map((h) => h.t)
        .sort((p, q) => p - q),
      1,
    ];
    let deep: { t: number; depth: number; normal: [number, number, number] } | null = null;
    for (let i = 0; i + 1 < ends.length; i++) {
      const t = (ends[i] + ends[i + 1]) / 2;
      const p = [0, 1, 2].map((k) => X[e.a * 3 + k] * (1 - t) + X[e.b * 3 + k] * t);
      // under the skin it cuts through, not under that of another part close by (a finger on a hip)
      const q = body.signed(p[0], p[1], p[2], o.reachM, (tri) => {
        const m = skinNormal(tri);
        return m[0] * way[0] + m[1] * way[1] + m[2] * way[2] > 0;
      });
      if (q && q.signed < 0 && (!deep || -q.signed > deep.depth)) deep = { t, depth: -q.signed, normal: q.normal };
    }
    if (!deep) continue;
    asked++;
    const tri = e.own[0];
    push(
      w,
      tri,
      [0, 1, 2].map((k) => (T[tri * 3 + k] === e.a ? 1 - deep.t : T[tri * 3 + k] === e.b ? deep.t : 0)),
      deep.normal,
      deep.depth + o.clearM,
    );
  }
  // skin edges through cloth, with no cloth edge in the skin: the face moves over a skin vertex that stands through it,
  // or, where the skin belongs to another part of the body and faces the cloth (an arm beside a jacket), back from it
  for (const h of edgeHits(P, w.skinEdges, w.s.bvh)) {
    for (const t of h.own) {
      pairs.add(`${t},${h.tri}`);
      faces(t, h.tri);
    }
    const [i, j, k] = [T[h.tri * 3], T[h.tri * 3 + 1], T[h.tri * 3 + 2]];
    if ([edgeKey(i, j), edgeKey(j, k), edgeKey(k, i)].some((c) => cut.has(c))) continue;
    const n = triNormal(X, i, j, k);
    const height = (v: number) => (P[v * 3] - X[i * 3]) * n[0] + (P[v * 3 + 1] - X[i * 3 + 1]) * n[1] + (P[v * 3 + 2] - X[i * 3 + 2]) * n[2];
    const [low, high] = height(h.a) < height(h.b) ? [h.a, h.b] : [h.b, h.a];
    const cos = (v: number) => n[0] * N[v * 3] + n[1] * N[v * 3 + 1] + n[2] * N[v * 3 + 2];
    // an end can stand beside the face: only the part of the edge over it counts, from where it goes through the face to
    // that end or to the border of the face
    const from = baryOf(
      X,
      i,
      j,
      k,
      n,
      [0, 1, 2].map((a) => P[h.a * 3 + a] + h.t * (P[h.b * 3 + a] - P[h.a * 3 + a])),
    );
    let move: { bary: number[]; by: number } | null = null;
    for (const v of [high, low]) {
      if (v === high ? cos(v) <= o.facingCos : cos(v) >= -o.facingCos) continue;
      const to = baryOf(X, i, j, k, n, [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
      const share = Math.min(1, ...from.map((b, m) => (to[m] < 0 ? Math.max(0, b) / (Math.max(0, b) - to[m]) : 1)));
      const way = share * height(v);
      // both ends: the shorter way
      if (Math.abs(way) <= o.reachM && (!move || Math.abs(way) < Math.abs(move.by) - o.clearM))
        move = { bary: from.map((b, m) => Math.max(0, b + share * (to[m] - b))), by: v === high ? way + o.clearM : way - o.clearM };
    }
    if (!move) continue;
    asked++;
    push(w, h.tri, move.bary, n, move.by);
  }
  return { pairs: pairs.size, asked };
}

/**
 * Correct the solved garments of one pose in place. `sheets` are in order from the innermost to the outermost; the ones
 * that are not solved are obstacles only through what they cover. `visible`: the body vertices that count (the skin that
 * is seen and that garments collide with).
 */
export function projectGarments(sheets: ProjectionSheet[], body: BodySurface, visible: ArrayLike<number>, o: ProjectionOptions): ProjectionStats {
  const stats: ProjectionStats = { rounds: 0, kept: 0, countedBefore: 0, countedAfter: 0, crossingsBefore: 0, crossingsAfter: 0 };
  const byId = new Map(sheets.map((s) => [s.id, s]));
  const BT = body.mesh.tris;
  // edges that cannot meet the other surface while the cloth moves by at most twice the reach are left out
  const close = (P: ArrayLike<number>, e: { a: number; b: number }, other: MeshBvh, accept?: (tri: number) => boolean): boolean => {
    const [a, b] = [e.a * 3, e.b * 3];
    const half = Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]) / 2;
    return other.nearest((P[a] + P[b]) / 2, (P[a + 1] + P[b + 1]) / 2, (P[a + 2] + P[b + 2]) / 2, half + 2 * o.reachM, accept) !== null;
  };
  const work: Work[] = sheets
    .filter((s) => s.solved && s.cover)
    .map((s) => {
      const open = openSkin(BT, visible, Array.from(s.cover!.skin));
      const bare = Uint8Array.from({ length: BT.length / 3 }, (_, t) => (open(t) ? 1 : 0));
      const skinFloor = Float64Array.from(s.h0, (_, i) => (s.framed[i] ? Math.min(heightOf(s, i), s.off[i] - o.underOffsetM) : -Infinity));
      return {
        s,
        start: Float64Array.from(s.x),
        floor: skinFloor.slice(),
        skinFloor,
        u: new Float64Array(s.x.length),
        led: new Uint8Array(s.x.length / 3),
        sum: new Float64Array(s.x.length),
        n: new Uint32Array(s.x.length / 3),
        edges: edgesOf(s.tris).filter((e) => close(s.x, e, body.bvh, (t) => bare[t] === 1)),
        skinEdges: edgesOf(BT, (t) => bare[t] === 1).filter((e) => close(body.mesh.positions, e, s.bvh)),
        bare,
        sunk: new Map(),
      };
    });
  if (!work.length) return stats;

  let best: { score: number[]; x: Float64Array[] } | null = null;
  let passed: boolean[] = [];
  for (let round = 0; ; round++) {
    // measure this state; the same pass collects what the next round moves
    const fails: boolean[] = [];
    let counted = 0,
      pairs = 0,
      asked = 0;
    for (const w of work) {
      w.sum.fill(0);
      w.n.fill(0);
      const add = (r: { covered: number; counted: number; asked: number }) => {
        fails.push(r.covered > 0 && r.counted / r.covered > C5_FRACTION_LIMIT);
        counted += r.counted;
        asked += r.asked;
      };
      add(covered(w, w.s.cover!.skin, body.mesh.positions, body.vertexNormals, visible, o));
      for (const [id, which] of Object.entries(w.s.cover!.garments ?? {})) {
        const inner = byId.get(id);
        if (inner) add(covered(w, which, inner.x, vertexNormals({ positions: inner.x, tris: inner.tris }), null, o));
      }
      const c = crossing(w, body, o);
      // one pair is a failing check (G12), however few vertices are counted for it
      fails.push(c.pairs > 0);
      pairs += c.pairs;
      asked += c.asked;
    }
    const score = [fails.filter(Boolean).length, counted + pairs, asked];
    if (!best) {
      passed = fails.map((f) => !f);
      stats.countedBefore = counted;
      stats.crossingsBefore = pairs;
    }
    const broken = fails.some((f, i) => f && passed[i]);
    const less = best ? score.findIndex((v, i) => v !== best!.score[i]) : 0;
    if (!best || (!broken && less >= 0 && score[less] < best.score[less])) {
      best = { score, x: work.map((w) => Float64Array.from(w.s.x)) };
      stats.kept = round;
      stats.countedAfter = counted;
      stats.crossingsAfter = pairs;
    }
    if (!asked || round >= o.rounds) break;
    stats.rounds = round + 1;
    for (const w of work) apply(w, o);
  }
  work.forEach((w, i) => {
    w.s.x.set(best!.x[i]);
    w.s.bvh.refit();
    for (let k = 0; k < w.skinFloor.length; k++) if (heightOf(w.s, k) < w.skinFloor[k] - SMALL) w.s.overlap[k] = 1;
  });
  return stats;
}

/** Move the particles by the mean of what was asked of them and let the rest of the garment follow. */
function apply(w: Work, o: ProjectionOptions): void {
  const s = w.s;
  const nv = s.x.length / 3;
  let any = false;
  for (let i = 0; i < nv; i++) {
    if (!w.n[i]) continue;
    any = true;
    w.led[i] = 1;
    for (let a = 0; a < 3; a++) w.u[i * 3 + a] += w.sum[i * 3 + a] / w.n[i];
  }
  if (!any) return;
  for (let sweep = 0; sweep < o.sweeps; sweep++)
    for (let k = 0; k < nv; k++) {
      const i = sweep % 2 ? nv - 1 - k : k;
      if (w.led[i] || s.held[i]) continue;
      let den = s.kappa[i],
        x = 0,
        y = 0,
        z = 0;
      for (let p = s.nbStart[i]; p < s.nbStart[i + 1]; p++) {
        const j = s.nb[p] * 3,
          wt = s.nbW[p];
        den += wt;
        x += wt * w.u[j];
        y += wt * w.u[j + 1];
        z += wt * w.u[j + 2];
      }
      if (den <= 0) continue;
      w.u[i * 3] = x / den;
      w.u[i * 3 + 1] = y / den;
      w.u[i * 3 + 2] = z / den;
    }
  const from = (P: ArrayLike<number>, i: number) => Math.hypot(P[i * 3] - s.target[i * 3], P[i * 3 + 1] - s.target[i * 3 + 1], P[i * 3 + 2] - s.target[i * 3 + 2]);
  for (let i = 0; i < nv; i++) {
    for (let a = i * 3; a < i * 3 + 3; a++) s.x[a] = w.start[a] + w.u[a];
    // not into its own skin
    const low = w.floor[i] - heightOf(s, i);
    if (low > 0) for (let a = i * 3; a < i * 3 + 3; a++) s.x[a] += s.n[a] * low;
    // not further from the skinned position than the garment may be, or than the height fit already put it
    const limit = Math.max(s.maxDistanceM, from(w.start, i));
    const d = from(s.x, i);
    if (d > limit) for (let a = i * 3; a < i * 3 + 3; a++) s.x[a] = s.target[a] + ((s.x[a] - s.target[a]) * limit) / d;
    for (let a = i * 3; a < i * 3 + 3; a++) w.u[a] = s.x[a] - w.start[a];
  }
  s.bvh.refit();
}
