/**
 * Skin contact corrective, version 2.0.0 (Stage III Part IV, fixes H1 for this corrective; global stage 4).
 *
 * Same purpose as 1.0.0 (contact.ts): where skinning drives two skin surfaces into each other (a hanging upper arm into
 * the ribcage, a flexed thigh into the lower belly, finger into finger), push both sides back along their normals so
 * the tissue flattens on contact. 1.0.0 is not continuous in the pose (docs/deformation/TEMPORAL.md §3): it pushes by
 * the depth of a vertex behind the partner triangle's plane, which is already large when two triangles start to
 * intersect, and it accepts or rejects whole cluster steps by whether a pair count decreases. 2.0.0 removes both causes:
 *
 * 1. Pairs: the triangle pairs that intersect in the pose and did not in the bind pose (as 1.0.0).
 * 2. Pair depth: the penetration depth of the two triangles, the smallest overlap of their projections over the 11
 *    separating axes (2 face normals, 9 edge × edge directions). It is 0 when the triangles first touch and grows with
 *    the interpenetration; being a minimum of overlaps over all directions (the axes include the minimiser), it changes
 *    at most twice as fast as the vertices move, unlike the length of the intersection segment, which sweeps across
 *    nearly parallel facing triangles (finger against finger, thigh against belly) and changes much faster than they move.
 * 3. Need: a vertex of either triangle behind (or less than `margin` in front of) the partner's plane needs to move by
 *    min(its plane depth, `satCap` × pair depth), times a smooth facing weight (its normal against the partner's) and a
 *    smooth depth window (`depth0`–`depth1`, beyond which a pair is not skin pressed on skin), × `share`, divided by
 *    max(facing, `alongFloor`) because it moves along its own normal. A vertex takes the largest need over its pairs.
 * 4. Spread: the need grows by `spreadRings` rings, each keeping `spreadFalloff` (max with falloff).
 * 5. Guard (`guardMode: 'single'`, the default): one evaluation at the full step. A vertex's scale λ is the smallest
 *    hold factor 1 − smoothstep(violation / `guardSoftness`) over the faces the step would fold (cosine to the
 *    orientation skinning gives the face, its bind normal turned by the mean skinning rotation of its corners, below
 *    min(its cosine before the step, `foldCos`)) and over the edges it would take outside the limits of 1.0.0
 *    (`minEdgeRatio` of the length before the step, its body parts' input ratio range, the compression floor and stretch
 *    ceiling rules). A minimum of smooth functions: continuous. (`'compound'`, as first written, multiplied λ by the hold
 *    factor over `guardIterations` sweeps re-evaluated at the scaled step; the product behaved like a switch.)
 * 6. Step: each vertex moves along its inward vertex normal by λ × need. With `normals: 'current'` (the default) the
 *    normals are recomputed from the partly corrected surface at each iteration.
 * 7. Projection (`projection: 'gauss-seidel'`, the default): `projectIterations` sweeps over the edges of the moved
 *    vertices, each edge put back between fixed limits (functions of the rest and input lengths only) in a fixed order;
 *    each end moves by its mobility smoothstep(need / `mobilityRef`), so a vertex whose need fades to 0 stops moving
 *    continuously.
 * 8. Post-guard (`postGuard`, on by default): each moved vertex's displacement of the iteration is scaled by the
 *    smallest fold hold factor of its faces at the projected positions (one evaluation: continuous), which catches
 *    folds made by the projection.
 * Steps 1–8 repeat `iterations` times (fixed). Pairs inside one hand are ignored by default (`ignoreWithin`): finger
 * against finger was the largest remaining source of jumps and of C10 hand pairs that the solver made worse, and it is
 * reported as such in docs/deformation/TEMPORAL.md §8. The benefit test of the first drafts (`benefitRings` > 0) is off.
 *
 * No step depends on a yes-or-no decision: the pair set is meant to change only where a pair's depth is 0, and
 * everything else is a smooth or min/max function of the positions with a fixed number of iterations. That was the
 * design argument for continuity in the pose. On the 12 interpolated sequences no sub-step down to 1/64 of a frame
 * carries a frame's change (steep ramps remain, TEMPORAL.md §8.3), but on the motion engine's tracks the correction
 * still jumps within 1/256 of a frame, and a pair entering at a non-zero depth is one candidate cause
 * (docs/deformation/TEMPORAL.md §8.9: H1 FAIL for animation, cause not established). What 2.0.0 gives up is 1.0.0's
 * guarantee that the result never has more intersecting pairs than the input and never a newly folded face: the guard
 * limits those smoothly instead of refusing a step, and both are measured and reported
 * (`pairsBefore`, `pairsAfter`, `newFolds`). It is a visual approximation of soft-tissue contact, not a simulation.
 *
 * 2.0.0 has no head rule: it pushes both triangles of every new intersecting pair, so a limb pressed into the head
 * moves head vertices (docs/deformation/TEMPORAL.md §10.13). Version 2.1.0 (opt-in, selected by version only; the
 * default stack keeps 2.0.0) is this code with the head pinned as in 3.0.0 and 4.x: a vertex whose dominant bone's body
 * part is `head` (neck, head, jaw, eyes, face bones; `partOfBone`) never tests, so it gets no need, and never moves
 * (its spread is 0 after the ring spread, so it is not a moving vertex and has mobility 0 in the projection); head
 * triangles still act as partners, so the other side of a head pair is pushed out. Wherever 2.0.0 gives no head vertex
 * a need or a spread, 2.1.0 runs the same operations in the same order and returns the same bits.
 */
import { selfIntersectingPairs } from '../tri-intersect.js';
import type { BodyPart, MeshTopology } from '../topology.js';

export const CONTACT2_VERSION = '2.0.0';
/** 2.0.0 with head vertices pinned (header); experimental, opt-in by version only */
export const CONTACT21_VERSION = '2.1.0';

export interface Contact2Options {
  /** clearance a pushed vertex ends at, m */
  margin: number;
  /** share of the depth each side moves */
  share: number;
  /** fixed number of find–push iterations */
  iterations: number;
  /** a vertex moves at most satCap × the pair's penetration depth */
  satCap: number;
  /** plane depth window, m: full weight up to depth0, none beyond depth1 */
  depth0: number;
  depth1: number;
  /** facing ramp on −n_vertex · n_partner */
  facing0: number;
  facing1: number;
  /** floor of the facing term the push is divided by */
  alongFloor: number;
  /** rings the need spreads by, and the share each ring keeps */
  spreadRings: number;
  spreadFalloff: number;
  /** body parts within which pairs are ignored */
  ignoreWithin: readonly BodyPart[];
  /** guard limits (as 1.0.0) */
  minEdgeRatio: number;
  compressionFloor: number;
  compressedShrink: number;
  stretchCeiling: number;
  stretchedGrow: number;
  foldCos: number;
  /** guard sweeps and the violation (fraction of the edge, or of the cosine) at which a vertex is fully held */
  guardIterations: number;
  /**
   * 'single': λ is the smallest hold factor over a vertex's faces and edges at the full step (one evaluation, a min of
   * smooth functions: continuous); 'compound': λ is multiplied by that factor over `guardIterations` sweeps,
   * re-evaluated at the scaled step (as first written; the product behaves like a switch, see TEMPORAL.md)
   */
  guardMode: 'single' | 'compound';
  /**
   * after the projection, scale each moved vertex's displacement of the iteration by the smallest fold hold factor of
   * its faces at the projected positions (one evaluation: continuous); catches folds the projection makes
   */
  postGuard: boolean;
  guardSoftness: number;
  /**
   * benefit scaling: the step of a vertex is scaled by 1 − smoothstep(−b / benefitSoftness), b the relative decrease of
   * the summed penetration depth over its `benefitRings`-ring neighbourhood (depths below `benefitFloor` m count as
   * that floor in the denominator); 0 rings turns it off
   */
  benefitRings: number;
  benefitSoftness: number;
  benefitFloor: number;
  /**
   * 'relative': b = (before − after) / max(before, benefitFloor) (1.0/2.0.0 behaviour: the division makes g steep where
   * little depth is present, a near-switch between frames); 'absolute': b = (before − after) / benefitScale, metres.
   */
  benefitMode: 'relative' | 'absolute';
  benefitScale: number;
  /** sweeps of the edge-limit projection after each step (moved vertices only); 0 turns it off */
  projectIterations: number;
  /**
   * 'gauss-seidel': edges projected one after another in a fixed order, each vertex moving by its mobility
   * (smoothstep(spread / `mobilityRef`)) over max(1, the two mobilities' sum); 'jacobi': as first written, corrections
   * averaged over the violating edges of a vertex, split 1/0 or ½/½ by whether the other end moves
   */
  projection: 'gauss-seidel' | 'jacobi';
  mobilityRef: number;
  /**
   * normals the push follows and the facing weight uses: 'input' (the skinned pose's, fixed over the iterations) or
   * 'current' (recomputed from the partly corrected surface each iteration)
   */
  normals: 'input' | 'current';
}

export const DEFAULT_CONTACT2: Contact2Options = {
  margin: 2e-4,
  share: 0.5,
  iterations: 8,
  satCap: 1.5,
  depth0: 0.02,
  depth1: 0.03,
  facing0: 0.2,
  facing1: 0.4,
  alongFloor: 0.5,
  spreadRings: 3,
  spreadFalloff: 0.6,
  ignoreWithin: ['hand.L', 'hand.R'],
  minEdgeRatio: 0.5,
  compressionFloor: 0.5,
  compressedShrink: 0.05,
  stretchCeiling: 2,
  stretchedGrow: 0.05,
  foldCos: 0.05,
  guardIterations: 8,
  guardMode: 'single',
  postGuard: true,
  guardSoftness: 0.3,
  benefitRings: 0,
  benefitSoftness: 0.5,
  benefitFloor: 1e-4,
  benefitMode: 'relative',
  benefitScale: 1e-3,
  projectIterations: 10,
  projection: 'gauss-seidel',
  mobilityRef: 1e-3,
  normals: 'current',
};

export interface Contact2Result {
  positions: Float64Array;
  /** new intersecting pairs (not in the bind pose) before and after, and at the start of each iteration */
  pairsBefore: number;
  pairsAfter: number;
  pairsByIteration: number[];
  movedVertices: number;
  maxDisplacement: number;
  /** moved vertices the guard held back (λ < 0.999) in some iteration */
  guarded: number;
  /** moved vertices whose step the benefit scaling reduced in some iteration */
  held: number;
  /** faces folded (cosine to the skinning orientation < 0) after the corrective that were not before */
  newFolds: number;
}

function smoothstep(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

/**
 * Penetration depth of two triangles given as vertex offsets (vertex index × 3) into X: the smallest overlap of their
 * projections over the 11 separating axes, 0 when they are separated or only touch.
 */
export function trianglePenetrationDepth(X: ArrayLike<number>, a: readonly number[], b: readonly number[]): number {
  const P = (i: number): number[] => [X[i], X[i + 1], X[i + 2]];
  const A = a.map(P),
    B = b.map(P);
  const sub = (p: number[], q: number[]) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const cr = (p: number[], q: number[]) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const eA = [sub(A[1], A[0]), sub(A[2], A[1]), sub(A[0], A[2])];
  const eB = [sub(B[1], B[0]), sub(B[2], B[1]), sub(B[0], B[2])];
  const axes = [cr(eA[0], eA[1]), cr(eB[0], eB[1])];
  for (const x of eA) for (const y of eB) axes.push(cr(x, y));
  let size = 0;
  for (const e of [...eA, ...eB]) size = Math.max(size, Math.hypot(e[0], e[1], e[2]));
  let best = Infinity;
  for (const u of axes) {
    const l = Math.hypot(u[0], u[1], u[2]);
    // a degenerate axis (parallel edges) is skipped; any axis only bounds the depth from above, the minimiser is a
    // non-degenerate one
    if (!(l > 1e-9 * size * size)) continue;
    const ux = u[0] / l,
      uy = u[1] / l,
      uz = u[2] / l;
    let a0 = Infinity,
      a1 = -Infinity,
      b0 = Infinity,
      b1 = -Infinity;
    for (const p of A) {
      const d = p[0] * ux + p[1] * uy + p[2] * uz;
      if (d < a0) a0 = d;
      if (d > a1) a1 = d;
    }
    for (const p of B) {
      const d = p[0] * ux + p[1] * uy + p[2] * uz;
      if (d < b0) b0 = d;
      if (d > b1) b1 = d;
    }
    const overlap = Math.min(a1 - b0, b1 - a0);
    if (overlap <= 0) return 0;
    if (overlap < best) best = overlap;
  }
  return best === Infinity ? 0 : best;
}

/** Face `t`'s area normal in `X`, (b − a) × (c − a) of its corners (twice its area long), into `out` at `o`. */
function faceCross(X: ArrayLike<number>, tris: Int32Array, t: number, out: Float64Array, o: number): void {
  const a = tris[t * 3] * 3,
    b = tris[t * 3 + 1] * 3,
    c = tris[t * 3 + 2] * 3;
  const ux = X[b] - X[a],
    uy = X[b + 1] - X[a + 1],
    uz = X[b + 2] - X[a + 2];
  const vx = X[c] - X[a],
    vy = X[c + 1] - X[a + 1],
    vz = X[c + 2] - X[a + 2];
  out[o] = uy * vz - uz * vy;
  out[o + 1] = uz * vx - ux * vz;
  out[o + 2] = ux * vy - uy * vx;
}

export function faceNormals(X: ArrayLike<number>, tris: Int32Array, unit: boolean): Float64Array {
  const nt = tris.length / 3;
  const out = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    faceCross(X, tris, t, out, t * 3);
    let nx = out[t * 3],
      ny = out[t * 3 + 1],
      nz = out[t * 3 + 2];
    if (unit) {
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
    }
    out[t * 3] = nx;
    out[t * 3 + 1] = ny;
    out[t * 3 + 2] = nz;
  }
  return out;
}

/**
 * The orientation skinning gives each face (unit, 3 per face): its bind normal (`bindNormals`, unit) turned by the mean
 * skinning rotation of its three corners (`rotations`, row-major 3 × 3 per vertex). The fold reference of 2.x and 4.x.
 */
export function expectedFaceNormals(bindNormals: ArrayLike<number>, tris: Int32Array, rotations: ArrayLike<number>): Float64Array {
  const nt = tris.length / 3;
  const expected = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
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
    const l = Math.hypot(ex, ey, ez) || 1;
    expected[t * 3] = ex / l;
    expected[t * 3 + 1] = ey / l;
    expected[t * 3 + 2] = ez / l;
  }
  return expected;
}

const cosCross = new Float64Array(3);

/**
 * Cosine between face `t`'s normal in `P` and its expected orientation (`expectedFaceNormals`): below 0 the face is
 * folded. 0 for a degenerate face. The fold guards and `newFolds` of 2.x and 4.x.
 */
export function faceCos(P: ArrayLike<number>, tris: Int32Array, expected: ArrayLike<number>, t: number): number {
  faceCross(P, tris, t, cosCross, 0);
  const nx = cosCross[0],
    ny = cosCross[1],
    nz = cosCross[2];
  const l = Math.hypot(nx, ny, nz);
  if (!(l > 0)) return 0;
  return (nx * expected[t * 3] + ny * expected[t * 3 + 1] + nz * expected[t * 3 + 2]) / l;
}

function vertexNormals(nv: number, tris: Int32Array, areaNormals: Float64Array): Float64Array {
  const out = new Float64Array(nv * 3);
  const nt = tris.length / 3;
  for (let t = 0; t < nt; t++)
    for (let c = 0; c < 3; c++) {
      const v = tris[t * 3 + c] * 3;
      out[v] += areaNormals[t * 3];
      out[v + 1] += areaNormals[t * 3 + 1];
      out[v + 2] += areaNormals[t * 3 + 2];
    }
  for (let v = 0; v < nv; v++) {
    const l = Math.hypot(out[v * 3], out[v * 3 + 1], out[v * 3 + 2]) || 1;
    out[v * 3] /= l;
    out[v * 3 + 1] /= l;
    out[v * 3 + 2] /= l;
  }
  return out;
}

const pairKey = (a: number, b: number): string => `${a},${b}`;

export function resolveContacts2(
  topo: MeshTopology,
  rest: ArrayLike<number>,
  posed: ArrayLike<number>,
  rotations: ArrayLike<number>,
  parts: readonly BodyPart[],
  bindPairs: ReadonlySet<string>,
  o: Contact2Options,
  /** per vertex, 1 where it never tests and never moves (2.1.0: the `head` part); omitted: none (2.0.0) */
  pinned?: ArrayLike<number>,
): Contact2Result {
  const nv = topo.vertexCount;
  const tris = topo.tris;
  const nt = tris.length / 3;
  const ignore = new Set(o.ignoreWithin);
  const triPart = (t: number): BodyPart => {
    const pa = parts[tris[t * 3]],
      pb = parts[tris[t * 3 + 1]],
      pc = parts[tris[t * 3 + 2]];
    return pb === pc && pb !== pa ? pb : pa;
  };
  const relevant = (X: ArrayLike<number>) => selfIntersectingPairs(X, tris).filter(([a, b]) => !bindPairs.has(pairKey(a, b)) && !(ignore.size && triPart(a) === triPart(b) && ignore.has(triPart(a))));
  const len = (P: ArrayLike<number>, v: number, u: number): number => Math.hypot(P[v * 3] - P[u * 3], P[v * 3 + 1] - P[u * 3 + 1], P[v * 3 + 2] - P[u * 3 + 2]);

  // limits of the input, as 1.0.0: each body part's smallest and largest edge ratio (min/max over a fixed set)
  const partNames = [...new Set(parts)].sort();
  const partOf = Int32Array.from(parts, (q) => partNames.indexOf(q));
  const pMin = new Float64Array(partNames.length).fill(Infinity),
    pMax = new Float64Array(partNames.length);
  for (let v = 0; v < nv; v++)
    for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
      const u = topo.adj[k];
      if (u < v) continue;
      const r = len(posed, v, u) / len(rest, v, u);
      for (const q of [partOf[v], partOf[u]]) {
        if (r < pMin[q]) pMin[q] = r;
        if (r > pMax[q]) pMax[q] = r;
      }
    }
  // the orientation skinning gives each face: its bind normal rotated by the mean skinning rotation of its vertices
  const bindFn = faceNormals(rest, tris, true);
  const vertexTris: number[][] = Array.from({ length: nv }, () => []);
  for (let t = 0; t < nt; t++) for (let c = 0; c < 3; c++) vertexTris[tris[t * 3 + c]].push(t);
  const expected = expectedFaceNormals(bindFn, tris, rotations);
  const cosOf = (P: ArrayLike<number>, t: number): number => faceCos(P, tris, expected, t);

  // fixed edge limits of the projection (functions of the rest and input lengths only): the guard's rules with the
  // input in place of the step's start, and never stricter than the input itself
  const projLimits = (v: number, u: number): [number, number] => {
    const lr = len(rest, v, u),
      li = len(posed, v, u);
    let lo = lr * Math.max(pMin[partOf[v]], pMin[partOf[u]]);
    lo = Math.max(lo, Math.min(li * (1 - o.compressedShrink), lr * o.compressionFloor));
    let hi = lr * Math.min(pMax[partOf[v]], pMax[partOf[u]]);
    hi = Math.min(hi, Math.max(li * (1 + o.stretchedGrow), lr * o.stretchCeiling));
    return [Math.min(lo, li), Math.max(hi, li)];
  };
  const depthOf = (P: ArrayLike<number>, A: number, B: number): number =>
    trianglePenetrationDepth(P, [tris[A * 3] * 3, tris[A * 3 + 1] * 3, tris[A * 3 + 2] * 3], [tris[B * 3] * 3, tris[B * 3 + 1] * 3, tris[B * 3 + 2] * 3]);
  // summed penetration depth of the pairs at each vertex (each pair counts at its six vertices), then over rings
  const depthField = (pairs: ReadonlyArray<readonly [number, number]>, depths: ArrayLike<number>): Float64Array => {
    let e = new Float64Array(nv);
    pairs.forEach(([A, B], i) => {
      const d = depths[i];
      if (!(d > 0)) return;
      for (let c = 0; c < 3; c++) {
        e[tris[A * 3 + c]] += d;
        e[tris[B * 3 + c]] += d;
      }
    });
    for (let r = 0; r < o.benefitRings; r++) {
      const next = e.slice();
      for (let v = 0; v < nv; v++) for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) next[v] += e[topo.adj[k]];
      e = next;
    }
    return e;
  };

  let X = Float64Array.from(posed);
  const pairsByIteration: number[] = [];
  const guardedSet = new Uint8Array(nv);
  const heldSet = new Uint8Array(nv);
  const fnInput = faceNormals(posed, tris, true);
  const vnInput = vertexNormals(nv, tris, faceNormals(posed, tris, false));
  for (let it = 0; it < o.iterations; it++) {
    const fn = o.normals === 'input' ? fnInput : faceNormals(X, tris, true);
    const vn = o.normals === 'input' ? vnInput : vertexNormals(nv, tris, faceNormals(X, tris, false));
    const need = new Float64Array(nv);
    const pairs = relevant(X);
    pairsByIteration.push(pairs.length);
    const depthsX = new Float64Array(pairs.length);
    for (let pi = 0; pi < pairs.length; pi++) {
      const [A, B] = pairs[pi];
      const depth = depthOf(X, A, B);
      depthsX[pi] = depth;
      if (!(depth > 0)) continue;
      for (const [t, other] of [
        [A, B],
        [B, A],
      ]) {
        const mx = fn[other * 3],
          my = fn[other * 3 + 1],
          mz = fn[other * 3 + 2];
        const o0 = tris[other * 3] * 3;
        for (let c = 0; c < 3; c++) {
          const v = tris[t * 3 + c];
          if (pinned && pinned[v]) continue;
          const s = (X[v * 3] - X[o0]) * mx + (X[v * 3 + 1] - X[o0 + 1]) * my + (X[v * 3 + 2] - X[o0 + 2]) * mz;
          const pen = o.margin - s;
          if (!(pen > 0)) continue;
          const window = 1 - smoothstep((pen - o.depth0) / (o.depth1 - o.depth0));
          const along = -(vn[v * 3] * mx + vn[v * 3 + 1] * my + vn[v * 3 + 2] * mz);
          const facingWeight = smoothstep((along - o.facing0) / (o.facing1 - o.facing0));
          const d = (facingWeight * window * Math.min(pen, o.satCap * depth) * o.share) / Math.max(along, o.alongFloor);
          if (d > need[v]) need[v] = d;
        }
      }
    }
    let spread = need;
    for (let r = 0; r < o.spreadRings; r++) {
      const next = spread.slice();
      for (let v = 0; v < nv; v++) {
        let m = next[v];
        for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) m = Math.max(m, spread[topo.adj[k]] * o.spreadFalloff);
        next[v] = m;
      }
      spread = next;
    }
    if (pinned) for (let v = 0; v < nv; v++) if (pinned[v]) spread[v] = 0;
    const moving: number[] = [];
    for (let v = 0; v < nv; v++) if (spread[v] > 0) moving.push(v);
    const lambda = new Float64Array(nv).fill(1);
    const Y = new Float64Array(X.length);
    const apply = () => {
      Y.set(X);
      for (const v of moving) {
        const d = spread[v] * lambda[v];
        Y[v * 3] = X[v * 3] - vn[v * 3] * d;
        Y[v * 3 + 1] = X[v * 3 + 1] - vn[v * 3 + 1] * d;
        Y[v * 3 + 2] = X[v * 3 + 2] - vn[v * 3 + 2] * d;
      }
    };
    for (let g = 0; g < (o.guardMode === 'single' ? 1 : o.guardIterations); g++) {
      apply();
      const scale = new Float64Array(nv).fill(1);
      const seen = new Uint8Array(nt);
      for (const v of moving)
        for (const t of vertexTris[v]) {
          if (seen[t]) continue;
          seen[t] = 1;
          const limit = Math.min(cosOf(X, t), o.foldCos);
          const cy = cosOf(Y, t);
          if (cy >= limit) continue;
          const k = 1 - smoothstep((limit - cy) / o.guardSoftness);
          for (let c = 0; c < 3; c++) {
            const u = tris[t * 3 + c];
            if (k < scale[u]) scale[u] = k;
          }
        }
      for (const v of moving)
        for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
          const u = topo.adj[k];
          const l0 = len(X, v, u),
            l1 = len(Y, v, u),
            lr = len(rest, v, u),
            li = len(posed, v, u);
          if (l1 === l0) continue;
          let lo = Math.max(l0 * o.minEdgeRatio, lr * Math.max(pMin[partOf[v]], pMin[partOf[u]]));
          if (l1 < lr * o.compressionFloor) lo = Math.max(lo, Math.min(li * (1 - o.compressedShrink), lr * o.compressionFloor));
          let hi = lr * Math.min(pMax[partOf[v]], pMax[partOf[u]]);
          if (l1 > lr * o.stretchCeiling) hi = Math.min(hi, Math.max(li * (1 + o.stretchedGrow), lr * o.stretchCeiling));
          lo = Math.min(lo, l0);
          hi = Math.max(hi, l0);
          const violation = l1 < lo ? (lo - l1) / Math.max(l0, 1e-12) : l1 > hi ? (l1 - hi) / Math.max(l0, 1e-12) : 0;
          if (!(violation > 0)) continue;
          const kk = 1 - smoothstep(violation / o.guardSoftness);
          if (kk < scale[v]) scale[v] = kk;
          if (kk < scale[u]) scale[u] = kk;
        }
      for (const v of moving) lambda[v] *= scale[v];
    }
    apply();
    for (const v of moving) if (lambda[v] < 0.999) guardedSet[v] = 1;
    // edge-limit projection over the edges of moved vertices, a fixed number of sweeps
    if (o.projectIterations > 0 && moving.length && o.projection === 'gauss-seidel') {
      const mob = new Float64Array(nv);
      for (const v of moving) mob[v] = smoothstep(spread[v] / o.mobilityRef);
      for (let sweep = 0; sweep < o.projectIterations; sweep++)
        for (const v of moving)
          for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
            const u = topo.adj[k];
            if (u < v && mob[u] > 0) continue;
            const l = len(Y, v, u);
            if (!(l > 1e-12)) continue;
            const [lo, hi] = projLimits(v, u);
            const want = Math.min(Math.max(l, lo), hi);
            if (want === l) continue;
            const g = (l - want) / l / Math.max(1, mob[v] + mob[u]);
            for (let c3 = 0; c3 < 3; c3++) {
              const e = Y[v * 3 + c3] - Y[u * 3 + c3];
              Y[v * 3 + c3] -= g * e * mob[v];
              Y[u * 3 + c3] += g * e * mob[u];
            }
          }
    } else if (o.projectIterations > 0 && moving.length) {
      const isMoving = new Uint8Array(nv);
      for (const v of moving) isMoving[v] = 1;
      for (let sweep = 0; sweep < o.projectIterations; sweep++) {
        const acc = new Float64Array(nv * 3);
        const cnt = new Float64Array(nv);
        for (const v of moving)
          for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
            const u = topo.adj[k];
            if (u < v && isMoving[u]) continue;
            const l = len(Y, v, u);
            if (!(l > 1e-12)) continue;
            const [lo, hi] = projLimits(v, u);
            const want = Math.min(Math.max(l, lo), hi);
            if (want === l) continue;
            const g = (l - want) / l;
            const wv = isMoving[u] ? 0.5 : 1,
              wu = isMoving[u] ? 0.5 : 0;
            for (let c3 = 0; c3 < 3; c3++) {
              const e = Y[v * 3 + c3] - Y[u * 3 + c3];
              acc[v * 3 + c3] -= g * e * wv;
              acc[u * 3 + c3] += g * e * wu;
            }
            cnt[v] += 1;
            if (wu) cnt[u] += 1;
          }
        for (const v of moving) {
          if (!cnt[v]) continue;
          Y[v * 3] += acc[v * 3] / cnt[v];
          Y[v * 3 + 1] += acc[v * 3 + 1] / cnt[v];
          Y[v * 3 + 2] += acc[v * 3 + 2] / cnt[v];
        }
      }
    }
    if (o.postGuard && moving.length) {
      const scaleP = new Float64Array(nv).fill(1);
      const seenP = new Uint8Array(nt);
      for (const v of moving)
        for (const t of vertexTris[v]) {
          if (seenP[t]) continue;
          seenP[t] = 1;
          const limit = Math.min(cosOf(X, t), o.foldCos);
          const cy = cosOf(Y, t);
          if (cy >= limit) continue;
          const k = 1 - smoothstep((limit - cy) / o.guardSoftness);
          for (let c = 0; c < 3; c++) {
            const u = tris[t * 3 + c];
            if (k < scaleP[u]) scaleP[u] = k;
          }
        }
      for (const v of moving) {
        const k = scaleP[v];
        if (k === 1) continue;
        guardedSet[v] = 1;
        for (let c = 0; c < 3; c++) Y[v * 3 + c] = X[v * 3 + c] + k * (Y[v * 3 + c] - X[v * 3 + c]);
      }
    }
    // benefit scaling: where the step raises the summed penetration depth around a vertex, scale its step down smoothly
    if (o.benefitRings > 0 && moving.length) {
      const pairsY = relevant(Y);
      const depthsY = Float64Array.from(pairsY, ([A, B]) => depthOf(Y, A, B));
      const before = depthField(pairs, depthsX),
        after = depthField(pairsY, depthsY);
      for (const v of moving) {
        const b = (before[v] - after[v]) / (o.benefitMode === 'absolute' ? o.benefitScale : Math.max(before[v], o.benefitFloor));
        const g = 1 - smoothstep(-b / o.benefitSoftness);
        if (g < 0.999) heldSet[v] = 1;
        if (g === 1) continue;
        Y[v * 3] = X[v * 3] + g * (Y[v * 3] - X[v * 3]);
        Y[v * 3 + 1] = X[v * 3 + 1] + g * (Y[v * 3 + 1] - X[v * 3 + 1]);
        Y[v * 3 + 2] = X[v * 3 + 2] + g * (Y[v * 3 + 2] - X[v * 3 + 2]);
      }
    }
    X = Float64Array.from(Y);
  }
  const pairsAfter = relevant(X).length;
  let movedVertices = 0,
    maxDisplacement = 0,
    guarded = 0,
    held = 0,
    newFolds = 0;
  for (let v = 0; v < nv; v++) {
    const d = Math.hypot(X[v * 3] - posed[v * 3], X[v * 3 + 1] - posed[v * 3 + 1], X[v * 3 + 2] - posed[v * 3 + 2]);
    if (d > 0) movedVertices++;
    if (d > maxDisplacement) maxDisplacement = d;
    if (guardedSet[v]) guarded++;
    if (heldSet[v]) held++;
  }
  for (let t = 0; t < nt; t++) if (cosOf(X, t) < 0 && cosOf(posed, t) >= 0) newFolds++;
  return { positions: X, pairsBefore: pairsByIteration[0] ?? pairsAfter, pairsAfter, pairsByIteration, movedVertices, maxDisplacement, guarded, held, newFolds };
}
