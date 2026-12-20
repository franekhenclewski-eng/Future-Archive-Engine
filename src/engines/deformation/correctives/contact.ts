/**
 * Skin contact corrective (Stage III Part III, global stage 4): an anatomical space constraint for skin against skin.
 *
 * Linear and dual quaternion skinning move each body part rigidly about its joints and know nothing about the
 * neighbouring part, so a hanging upper arm of a broad-torso body sinks into the ribcage and a flexed thigh into the
 * lower belly. Real soft tissue flattens on contact instead. This corrective:
 *
 * 1. finds the triangle pairs that intersect in the pose and did not in the bind pose, including finger against finger
 *    inside one hand (parts listed in `ignoreWithin` are left alone; none by default, docs/deformation/C10_DIAGNOSIS.md);
 * 2. for each vertex of such a triangle that lies behind, or less than `margin` in front of, the partner triangle's
 *    plane, and whose normal faces the partner (two surfaces pressed together, not one surface folding on), computes
 *    the inward step along its own normal that clears the plane by `margin`, each side taking `share` of the depth
 *    (both sides are soft tissue that compresses under the contact);
 * 3. spreads those steps over `smoothing` neighbour-averaging steps, and
 * 4. splits the moved vertices into connected clusters (each armpit, each hip crease, ...) and tries each cluster's
 *    step on its own. A step may not fold a face that was not folded (turn it more than 90° away from the orientation
 *    skinning gives it — the C10 criterion — so already collapsed slivers in a pinch do not block it); shorten an
 *    edge below `minEdgeRatio` of its length before the step; take an edge's length / bind length ratio below the
 *    smallest or above the largest ratio the input has among the edges of its body parts (a hand's, an arm's, ...);
 *    leave an edge that ends below `compressionFloor` of its bind length (compressed skin) more than
 *    `compressedShrink` shorter than it was in the input; or leave an edge that ends above `stretchCeiling` times its
 *    bind length (stretched skin) more than `stretchedGrow` longer than it was in the input. Vertices that would do so
 *    are held in place (up to `maskRounds` times); then the step is accepted only if the cluster's intersecting pairs
 *    decrease. Otherwise the step is halved (down to a quarter). It stops when no cluster improves.
 *
 * The result is never worse than the input by those measures: no newly folded face, no edge compressed or stretched
 * beyond the limits above, every body part's extreme edge ratios (and so the mesh's) unchanged or better, never more
 * intersecting pairs. Clusters are visited in order of their lowest vertex index, so the result is deterministic. It
 * is a visual approximation of soft-tissue contact, not a physical simulation: no material, mass, volume preservation
 * or dynamics.
 */
import { selfIntersectingPairs } from '../tri-intersect.js';
import type { BodyPart, MeshTopology } from '../topology.js';

export const CONTACT_ID = 'skin-contact';
export const CONTACT_VERSION = '1.0.0';

export interface ContactOptions {
  /** clearance a pushed vertex ends at, m */
  margin: number;
  /** fraction of the depth each side takes */
  share: number;
  maxIterations: number;
  /** neighbour-averaging steps that spread a push */
  smoothing: number;
  /** body parts whose internal contacts are ignored */
  ignoreWithin: readonly BodyPart[];
  /** cosine below which a vertex normal and the partner triangle's normal count as facing each other */
  facingCos: number;
  /** deepest penetration handled, m */
  maxDepth: number;
  /** an accepted step leaves every edge at least this fraction of its length before the step */
  minEdgeRatio: number;
  /** an edge shorter than this fraction of its bind length counts as compressed */
  compressionFloor: number;
  /** a compressed edge may end at most this fraction shorter than it was in the input */
  compressedShrink: number;
  /** an edge longer than this multiple of its bind length counts as stretched */
  stretchCeiling: number;
  /** a stretched edge may end at most this fraction longer than it was in the input */
  stretchedGrow: number;
  /** how many times vertices that would damage the surface are held in place before the step is halved */
  maskRounds: number;
}

export const DEFAULT_CONTACT: ContactOptions = {
  margin: 2e-4,
  share: 0.5,
  maxIterations: 12,
  smoothing: 3,
  ignoreWithin: [],
  facingCos: -0.3,
  maxDepth: 0.06,
  minEdgeRatio: 0.5,
  compressionFloor: 0.5,
  compressedShrink: 0.05,
  stretchCeiling: 2,
  stretchedGrow: 0.05,
  maskRounds: 4,
};

export interface ContactResult {
  positions: Float64Array;
  /** relevant intersecting pairs before and after */
  pairsBefore: number;
  pairsAfter: number;
  /** accepted steps */
  iterations: number;
  movedVertices: number;
  maxDisplacement: number;
  /** pairs before, by sorted body-part pair, e.g. "arm.L / torso" */
  byParts: Record<string, number>;
  /** why it stopped */
  stop: 'resolved' | 'no-improving-step' | 'max-iterations';
  /** every cluster step tried: iteration, cluster size, step fraction, vertices held, local pairs before/after, accepted */
  steps: ContactStep[];
}

export interface ContactStep {
  iteration: number;
  vertices: number;
  lambda: number;
  held: number;
  before: number;
  after: number;
  accepted: boolean;
}

function triPart(tris: Int32Array, t: number, parts: readonly BodyPart[]): BodyPart {
  const a = parts[tris[t * 3]],
    b = parts[tris[t * 3 + 1]],
    c = parts[tris[t * 3 + 2]];
  return b === c && b !== a ? b : a;
}

function faceNormals(X: ArrayLike<number>, tris: Int32Array): Float64Array {
  const nt = tris.length / 3;
  const out = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const a = tris[t * 3] * 3,
      b = tris[t * 3 + 1] * 3,
      c = tris[t * 3 + 2] * 3;
    const ux = X[b] - X[a],
      uy = X[b + 1] - X[a + 1],
      uz = X[b + 2] - X[a + 2];
    const vx = X[c] - X[a],
      vy = X[c + 1] - X[a + 1],
      vz = X[c + 2] - X[a + 2];
    out[t * 3] = uy * vz - uz * vy;
    out[t * 3 + 1] = uz * vx - ux * vz;
    out[t * 3 + 2] = ux * vy - uy * vx;
  }
  return out;
}

/** Area-weighted vertex normals (unit) from unnormalised face normals. */
function vertexNormals(nv: number, tris: Int32Array, fn: Float64Array): Float64Array {
  const out = new Float64Array(nv * 3);
  const nt = tris.length / 3;
  for (let t = 0; t < nt; t++)
    for (let c = 0; c < 3; c++) {
      const v = tris[t * 3 + c] * 3;
      out[v] += fn[t * 3];
      out[v + 1] += fn[t * 3 + 1];
      out[v + 2] += fn[t * 3 + 2];
    }
  for (let v = 0; v < nv; v++) {
    const l = Math.hypot(out[v * 3], out[v * 3 + 1], out[v * 3 + 2]) || 1;
    out[v * 3] /= l;
    out[v * 3 + 1] /= l;
    out[v * 3 + 2] /= l;
  }
  return out;
}

interface Push {
  D: Float64Array;
  moved: number[];
}

/**
 * One push field. Every vertex of an intersecting triangle that lies less than `margin` in front of the partner
 * triangle's plane (or behind it) is pushed into its own body along its own inward vertex normal (the soft tissue
 * under it compresses) by its share of the depth, measured along the partner's normal; neighbours follow through
 * `smoothing` averaging steps.
 */
function pushField(topo: MeshTopology, X: Float64Array, pairs: Array<[number, number]>, o: ContactOptions): Push {
  const nv = topo.vertexCount;
  const tris = topo.tris;
  const fn = faceNormals(X, tris);
  const vn = vertexNormals(nv, tris, fn);
  const need = new Float64Array(nv);
  for (const [a, b] of pairs) {
    for (const [t, other] of [
      [a, b],
      [b, a],
    ]) {
      const nl = Math.hypot(fn[other * 3], fn[other * 3 + 1], fn[other * 3 + 2]);
      if (!(nl > 0)) continue;
      const nx = fn[other * 3] / nl,
        ny = fn[other * 3 + 1] / nl,
        nz = fn[other * 3 + 2] / nl;
      const o0 = tris[other * 3] * 3;
      for (let c = 0; c < 3; c++) {
        const v = tris[t * 3 + c];
        const s = (X[v * 3] - X[o0]) * nx + (X[v * 3 + 1] - X[o0 + 1]) * ny + (X[v * 3 + 2] - X[o0 + 2]) * nz;
        if (s >= o.margin || -s > o.maxDepth) continue;
        // own inward normal against the partner's outward normal: how much of an inward step clears the plane
        const along = -(vn[v * 3] * nx + vn[v * 3 + 1] * ny + vn[v * 3 + 2] * nz);
        if (along < -o.facingCos) continue;
        const d = ((o.margin - s) * o.share) / along;
        if (d > need[v]) need[v] = d;
      }
    }
  }
  const D = new Float64Array(nv * 3);
  const fixed = new Uint8Array(nv);
  for (let v = 0; v < nv; v++) {
    if (!(need[v] > 0)) continue;
    D[v * 3] = -vn[v * 3] * need[v];
    D[v * 3 + 1] = -vn[v * 3 + 1] * need[v];
    D[v * 3 + 2] = -vn[v * 3 + 2] * need[v];
    fixed[v] = 1;
  }
  let F = D;
  for (let it = 0; it < o.smoothing; it++) {
    const next = F.slice();
    for (let v = 0; v < nv; v++) {
      if (fixed[v]) continue;
      const b = topo.adjStart[v],
        e = topo.adjStart[v + 1];
      let mx = 0,
        my = 0,
        mz = 0,
        any = false;
      for (let k = b; k < e; k++) {
        const u = topo.adj[k] * 3;
        if (F[u] !== 0 || F[u + 1] !== 0 || F[u + 2] !== 0) any = true;
        mx += F[u];
        my += F[u + 1];
        mz += F[u + 2];
      }
      if (!any) continue;
      next[v * 3] = mx / (e - b);
      next[v * 3 + 1] = my / (e - b);
      next[v * 3 + 2] = mz / (e - b);
    }
    F = next;
  }
  const moved: number[] = [];
  for (let v = 0; v < nv; v++) if (F[v * 3] !== 0 || F[v * 3 + 1] !== 0 || F[v * 3 + 2] !== 0) moved.push(v);
  return { D: F, moved };
}

/**
 * Whether triangle t of P is folded: its normal points away (more than 90°) from its bind normal turned by the mean
 * skinning rotation of its vertices, the orientation skinning gives it. This is the C10 folded-face criterion per triangle.
 */
function folded(P: ArrayLike<number>, tris: Int32Array, t: number, bindNormals: Float64Array, rotations: ArrayLike<number>): boolean {
  const a = tris[t * 3] * 3,
    b = tris[t * 3 + 1] * 3,
    c = tris[t * 3 + 2] * 3;
  const ux = P[b] - P[a],
    uy = P[b + 1] - P[a + 1],
    uz = P[b + 2] - P[a + 2];
  const vx = P[c] - P[a],
    vy = P[c + 1] - P[a + 1],
    vz = P[c + 2] - P[a + 2];
  const nx = uy * vz - uz * vy,
    ny = uz * vx - ux * vz,
    nz = ux * vy - uy * vx;
  const bx = bindNormals[t * 3],
    by = bindNormals[t * 3 + 1],
    bz = bindNormals[t * 3 + 2];
  let ex = 0,
    ey = 0,
    ez = 0;
  for (let k = 0; k < 3; k++) {
    const R = tris[t * 3 + k] * 9;
    ex += rotations[R] * bx + rotations[R + 1] * by + rotations[R + 2] * bz;
    ey += rotations[R + 3] * bx + rotations[R + 4] * by + rotations[R + 5] * bz;
    ez += rotations[R + 6] * bx + rotations[R + 7] * by + rotations[R + 8] * bz;
  }
  return nx * ex + ny * ey + nz * ez < 0;
}

interface DamageContext {
  topo: MeshTopology;
  rest: ArrayLike<number>;
  input: ArrayLike<number>;
  rotations: ArrayLike<number>;
  bindNormals: Float64Array;
  vertexTris: Int32Array[];
  o: ContactOptions;
  /**
   * body part index of each vertex, and the smallest and largest posed / bind edge length ratio of the input over the
   * edges touching each part: no step may take an edge beyond the range of either of its two parts
   */
  partOf: Int32Array;
  partMinRatio: Float64Array;
  partMaxRatio: Float64Array;
  /** polygon faces of each vertex, bind polygon normals and each polygon's expected rotation (when given) */
  vertexFaces?: Int32Array[];
  bindFaceNormals?: Float64Array;
  faceRotations?: ArrayLike<number>;
}

/** Sum of a polygon's fan-triangle cross products (its area-weighted normal, as the C10 measure computes it). */
function polygonNormal(P: ArrayLike<number>, f: readonly number[], out: Float64Array, o: number): void {
  let nx = 0,
    ny = 0,
    nz = 0;
  const a = f[0] * 3;
  for (let i = 1; i < f.length - 1; i++) {
    const b = f[i] * 3,
      c = f[i + 1] * 3;
    const ux = P[b] - P[a],
      uy = P[b + 1] - P[a + 1],
      uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a],
      vy = P[c + 1] - P[a + 1],
      vz = P[c + 2] - P[a + 2];
    nx += uy * vz - uz * vy;
    ny += uz * vx - ux * vz;
    nz += ux * vy - uy * vx;
  }
  out[o] = nx;
  out[o + 1] = ny;
  out[o + 2] = nz;
}

const scratch = new Float64Array(3);

/** The C10 fold test of polygon `k`: its normal more than 90° from its expected rotation of the bind normal. */
function polygonFolded(P: ArrayLike<number>, faces: readonly (readonly number[])[], k: number, bindFaceNormals: Float64Array, faceRotations: ArrayLike<number>): boolean {
  polygonNormal(P, faces[k], scratch, 0);
  const R = k * 9,
    bx = bindFaceNormals[k * 3],
    by = bindFaceNormals[k * 3 + 1],
    bz = bindFaceNormals[k * 3 + 2];
  const ex = faceRotations[R] * bx + faceRotations[R + 1] * by + faceRotations[R + 2] * bz;
  const ey = faceRotations[R + 3] * bx + faceRotations[R + 4] * by + faceRotations[R + 5] * bz;
  const ez = faceRotations[R + 6] * bx + faceRotations[R + 7] * by + faceRotations[R + 8] * bz;
  return scratch[0] * ex + scratch[1] * ey + scratch[2] * ez < 0;
}

/**
 * Vertices whose move from X to Y folds one of their faces or polygons that was not folded in X (see `folded`,
 * `polygonFolded`), shortens one of their edges below `minEdgeRatio` of its length in X, takes an edge's length / bind
 * length ratio outside the input's range for the body parts of its ends, or leaves a compressed edge (below `compressionFloor` of
 * its bind length) more than `compressedShrink` shorter, or a stretched edge (above `stretchCeiling`) more than
 * `stretchedGrow` longer, than in the input. Only vertices that moved are returned.
 */
function damagedVertices(ctx: DamageContext, X: Float64Array, Y: Float64Array, cluster: number[], movedNow: Uint8Array): number[] {
  const { topo, rest, input, rotations, bindNormals, vertexTris, o } = ctx;
  const tris = topo.tris;
  const bad = new Set<number>();
  const faces = new Set<number>();
  for (const v of cluster) if (movedNow[v]) for (const t of vertexTris[v]) faces.add(t);
  for (const t of faces)
    if (folded(Y, tris, t, bindNormals, rotations) && !folded(X, tris, t, bindNormals, rotations)) for (let c = 0; c < 3; c++) if (movedNow[tris[t * 3 + c]]) bad.add(tris[t * 3 + c]);
  if (ctx.vertexFaces && ctx.bindFaceNormals && ctx.faceRotations) {
    const polys = new Set<number>();
    for (const v of cluster) if (movedNow[v]) for (const k of ctx.vertexFaces[v]) polys.add(k);
    for (const k of polys)
      if (polygonFolded(Y, topo.faces, k, ctx.bindFaceNormals, ctx.faceRotations) && !polygonFolded(X, topo.faces, k, ctx.bindFaceNormals, ctx.faceRotations))
        for (const v of topo.faces[k]) if (movedNow[v]) bad.add(v);
  }
  const len = (P: ArrayLike<number>, v: number, u: number): number => Math.hypot(P[v * 3] - P[u * 3], P[v * 3 + 1] - P[u * 3 + 1], P[v * 3 + 2] - P[u * 3 + 2]);
  for (const v of cluster) {
    if (!movedNow[v]) continue;
    for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
      const u = topo.adj[k];
      const l0 = len(X, v, u),
        l1 = len(Y, v, u);
      if (l1 === l0) continue;
      const lr = len(rest, v, u);
      const pv = ctx.partOf[v],
        pu = ctx.partOf[u];
      const damaged =
        l1 < l0
          ? l1 < l0 * o.minEdgeRatio || l1 < lr * Math.max(ctx.partMinRatio[pv], ctx.partMinRatio[pu]) || (l1 < lr * o.compressionFloor && l1 < len(input, v, u) * (1 - o.compressedShrink))
          : l1 > lr * Math.min(ctx.partMaxRatio[pv], ctx.partMaxRatio[pu]) || (l1 > lr * o.stretchCeiling && l1 > len(input, v, u) * (1 + o.stretchedGrow));
      if (damaged) {
        bad.add(v);
        if (movedNow[u]) bad.add(u);
      }
    }
  }
  return [...bad].sort((a, b) => a - b);
}

/** Connected clusters of the vertices in `moved` (mesh adjacency), each sorted, ordered by their lowest vertex. */
function clustersOf(topo: MeshTopology, moved: number[]): number[][] {
  const inMoved = new Uint8Array(topo.vertexCount);
  for (const v of moved) inMoved[v] = 1;
  const seen = new Uint8Array(topo.vertexCount);
  const out: number[][] = [];
  for (const s of moved) {
    if (seen[s]) continue;
    const comp: number[] = [];
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const v = stack.pop() as number;
      comp.push(v);
      for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
        const u = topo.adj[k];
        if (inMoved[u] && !seen[u]) {
          seen[u] = 1;
          stack.push(u);
        }
      }
    }
    out.push(comp.sort((a, b) => a - b));
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * Resolve skin–skin penetration in `posed`. `rest` is the bind pose; `rotations` the per-vertex skinning rotations
 * (9 per vertex, from vertexRotations); `bindPairs` are "i,j" keys of triangle pairs that already intersect in the bind
 * pose (left alone); `parts` gives each vertex's body part.
 */
export function resolveContacts(
  topo: MeshTopology,
  rest: ArrayLike<number>,
  posed: ArrayLike<number>,
  rotations: ArrayLike<number>,
  parts: readonly BodyPart[],
  bindPairs: ReadonlySet<string>,
  options: ContactOptions = DEFAULT_CONTACT,
  faceRotations?: ArrayLike<number>,
): ContactResult {
  const nv = topo.vertexCount;
  const tris = topo.tris;
  const nt = tris.length / 3;
  const ignore = new Set(options.ignoreWithin);
  const vertexTris: number[][] = Array.from({ length: nv }, () => []);
  for (let t = 0; t < nt; t++) for (let c = 0; c < 3; c++) vertexTris[tris[t * 3 + c]].push(t);
  const vt = vertexTris.map((l) => Int32Array.from(l));
  // each body part's range of edge ratios in the input (an edge counts for the parts of both its ends)
  const partNames = [...new Set(parts)].sort();
  const partOf = Int32Array.from(parts, (p) => partNames.indexOf(p));
  const partMinRatio = new Float64Array(partNames.length).fill(Infinity);
  const partMaxRatio = new Float64Array(partNames.length);
  for (let v = 0; v < nv; v++)
    for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
      const u = topo.adj[k];
      if (u < v) continue;
      const l0 = Math.hypot(rest[v * 3] - rest[u * 3], rest[v * 3 + 1] - rest[u * 3 + 1], rest[v * 3 + 2] - rest[u * 3 + 2]);
      if (!(l0 > 1e-12)) continue;
      const r = Math.hypot(posed[v * 3] - posed[u * 3], posed[v * 3 + 1] - posed[u * 3 + 1], posed[v * 3 + 2] - posed[u * 3 + 2]) / l0;
      for (const p of [partOf[v], partOf[u]]) {
        if (r < partMinRatio[p]) partMinRatio[p] = r;
        if (r > partMaxRatio[p]) partMaxRatio[p] = r;
      }
    }
  const ctx: DamageContext = { topo, rest, input: posed, rotations, bindNormals: faceNormals(rest, tris), vertexTris: vt, o: options, partOf, partMinRatio, partMaxRatio };
  if (faceRotations) {
    if (faceRotations.length !== topo.faces.length * 9) throw new Error(`skin-contact: ${faceRotations.length / 9} face rotations for ${topo.faces.length} faces`);
    const vf: number[][] = Array.from({ length: nv }, () => []);
    topo.faces.forEach((f, k) => {
      for (const v of f) vf[v].push(k);
    });
    ctx.vertexFaces = vf.map((l) => Int32Array.from(l));
    ctx.bindFaceNormals = new Float64Array(topo.faces.length * 3);
    topo.faces.forEach((f, k) => polygonNormal(rest, f, ctx.bindFaceNormals as Float64Array, k * 3));
    ctx.faceRotations = faceRotations;
  }
  const relevant = (P: Float64Array, only?: Uint8Array): Array<[number, number]> =>
    selfIntersectingPairs(P, tris, only).filter(([a, b]) => {
      if (bindPairs.has(`${a},${b}`)) return false;
      const pa = triPart(tris, a, parts),
        pb = triPart(tris, b, parts);
      return !(pa === pb && ignore.has(pa));
    });
  let X = Float64Array.from(posed);
  let pairs = relevant(X);
  const pairsBefore = pairs.length;
  const byParts: Record<string, number> = {};
  for (const [a, b] of pairs) {
    const k = [triPart(tris, a, parts), triPart(tris, b, parts)].sort().join(' / ');
    byParts[k] = (byParts[k] ?? 0) + 1;
  }
  const steps: ContactStep[] = [];
  let accepted = 0;
  let stop: ContactResult['stop'] = pairs.length ? 'max-iterations' : 'resolved';
  for (let it = 0; it < options.maxIterations && pairs.length > 0; it++) {
    const { D, moved } = pushField(topo, X, pairs, options);
    let improved = false;
    for (const cluster of clustersOf(topo, moved)) {
      const flags = new Uint8Array(nt);
      for (const v of cluster) for (const t of vt[v]) flags[t] = 1;
      const before = relevant(X, flags).length;
      if (!before) continue;
      for (const lambda of [1, 0.5, 0.25]) {
        const movedNow = new Uint8Array(nv);
        for (const v of cluster) movedNow[v] = 1;
        let Y = X;
        let damaged = true;
        let held = 0;
        for (let round = 0; round <= options.maskRounds; round++) {
          Y = X.slice();
          for (const v of cluster)
            if (movedNow[v]) {
              Y[v * 3] += lambda * D[v * 3];
              Y[v * 3 + 1] += lambda * D[v * 3 + 1];
              Y[v * 3 + 2] += lambda * D[v * 3 + 2];
            }
          const bad = damagedVertices(ctx, X, Y, cluster, movedNow);
          if (!bad.length) {
            damaged = false;
            break;
          }
          for (const v of bad) movedNow[v] = 0;
          held += bad.length;
        }
        if (damaged) {
          steps.push({ iteration: it, vertices: cluster.length, lambda, held, before, after: before, accepted: false });
          continue;
        }
        const after = relevant(Y, flags).length;
        const ok = after < before;
        steps.push({ iteration: it, vertices: cluster.length, lambda, held, before, after, accepted: ok });
        if (!ok) continue;
        X = Y;
        improved = true;
        break;
      }
    }
    if (!improved) {
      stop = 'no-improving-step';
      break;
    }
    accepted++;
    pairs = relevant(X);
    if (!pairs.length) stop = 'resolved';
  }
  let maxD = 0,
    count = 0;
  for (let v = 0; v < nv; v++) {
    const d = Math.hypot(X[v * 3] - posed[v * 3], X[v * 3 + 1] - posed[v * 3 + 1], X[v * 3 + 2] - posed[v * 3 + 2]);
    if (d > 0) count++;
    if (d > maxD) maxD = d;
  }
  return { positions: X, pairsBefore, pairsAfter: pairs.length, iterations: accepted, movedVertices: count, maxDisplacement: maxD, byParts, stop, steps };
}
