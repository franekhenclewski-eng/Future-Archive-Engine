/**
 * Skin contact corrective, version 4.0.0 (Stage III, H1 follow-up): contact against the partner's skinned surface,
 * without a find–push loop.
 *
 * Why a fourth version. 2.0.0 is effective (C10 mirror 379 of 384) but on the motion engine's tracks its correction
 * changes up to 35 × faster than the skin: it finds contact as intersecting triangle pairs, which exist only along the
 * line where two surfaces cross, so a vertex deep inside the other limb is in no pair and its find–push iterations
 * march the crossing line inward, each amplifying the change of the one before (docs/deformation/TEMPORAL.md §9.1).
 * 3.0.0 removed the loop and is continuous, but it pushes against a kernel-mean radius of a limb segment, not the other
 * surface, so it leaves many pairs (C10 mirror 337 of 384, §9.2). 4.0.0 measures every vertex's depth behind the
 * partner's actual skinned surface, so one measurement reaches the deepest vertex, and pushes both sides apart in a
 * fixed number of passes (TEMPORAL.md §10).
 *
 * 1. Segments and partners. Every vertex and triangle belongs to a contact segment (`contact4Segment`: head, torso,
 *    and per side hand, upper arm, forearm, thigh, shin, foot), by its dominant bone. A vertex v tests against the
 *    triangles of the other segments only, with weights that are fixed per pair or continuous in the pose:
 *    - junction cut: v does not test against a segment it is skinned to by `junctionCut` or more, and a triangle
 *      skinned that much to v's own segment is not its partner (1 − smoothstep(weight / cut)); between a thigh and the
 *      torso the cut is `hipCut`, so the hip crease of a sitting body, skin of both, is corrected;
 *    - triangles incident to v are left out;
 *    - facing: smoothstep((−n_v · n_t − `facing0`) / (`facing1` − `facing0`)) on the current vertex and face normals:
 *      surfaces pressed into each other face each other;
 *    - far side in the bind pose (fixed per pair): a triangle that faced v in the bind pose with v behind it by
 *      `bindBehind0` → `bindBehind1` is the far side of the same limb or trunk (a wrist's from the forearm), not a
 *      partner;
 *    - fixed partners: head triangles (`headPartner`) and the `fixedSegments` (the hands) never move and act as
 *      partners; head vertices never test, so the head region is never moved.
 * 2. Depth. For each partner triangle t within `reach`: the closest point c_t (exact point–triangle distance d_t) and
 *    the signed distance s_t = (x_v − c_t) · n_t. The surface estimate is a soft closest-point blend
 *    S = Σ w_t s_t / Σ w_t, w_t = (weights of 1.) × (1 − d_t²/reach²)³ × exp(−d_t²/`sigma`²): the nearest triangles
 *    dominate, and neighbours blend where the closest point crosses an edge, so neither the depth nor the direction
 *    switches there. Depth = −S, less v's depth in the bind pose if it was already inside there. A confidence
 *    smoothstep(Σ support / `confidenceMass`) fades the push where a partner enters the reach, and a window (full up
 *    to `depth0`, none beyond `depth1`) ignores depths that are not skin pressed on skin.
 * 3. Push. Each side moves a share of (depth + clearance): `share` against a partner that also moves, 1 against a fixed
 *    one, blended by the partner's mobility; the clearance is `clearance` against a fixed partner and `mobileClearance`
 *    against a moving one, and fades to 0 for a vertex skinned by `clearanceCut` or more to its partners' segments
 *    (crease skin is pushed only once it is inside). A C¹ onset ramp (width `onset`), a smooth saturation at `maxPush`
 *    (tanh). The direction (`direction`, default 'mixed') is the mean of the partner's blended normal and v's bind
 *    normal turned by its skinning rotation (inward), not renormalised: it turns with neither side alone, which keeps
 *    the gain below the skin's motion where a deep contact slides past.
 * 4. Smoothing: the displacement field is averaged with its neighbours `smoothSweeps` times (linear, gain ≤ 1).
 * 5. Guards, one evaluation each, smooth hold factors (a minimum of smooth functions): the fold guard (a face's cosine
 *    against its input), and the edge guard of 2.0.0 (an edge may not leave its body parts' input edge-ratio range or
 *    the compression and stretch limits, with `edgeSoftness`).
 * Steps 1–5 run `passes` times (fixed; each pass measures the surface the previous one left, so the next pass sees only
 * the residual and the passes do not multiply each other's response the way 2.0.0's iterations do). Everything is a
 * composition of a fixed number of continuous functions of the skinned positions, with no yes-or-no decision: a
 * triangle enters a vertex's blend at the edge of the reach, of the facing ramp or of a cut, all with weight 0. No
 * state is kept between calls.
 *
 * What it gives up: it does not correct a segment against itself (a fold of the torso at the groin or the belly, which
 * 2.0.0's pair push reaches), nor a hand against itself or against another fixed segment; the surface estimate is a
 * blend of flat triangles, so pairs remain where the onset, the guards or the window hold a vertex back. All of this is
 * measured (`pairsBefore`, `pairsAfter`, `newFolds`). It is a visual approximation of soft tissue flattening on
 * contact, not a simulation. Opt-in by version: the default stack keeps 2.0.0 (TEMPORAL.md §10, ADR-028 amendment).
 *
 * Version 4.1.0 (EXPERIMENTAL, opt-in, never a default; TEMPORAL.md §10.11–10.12) is 4.0.0 with one more option,
 * `normalSweeps`: the partner's normal at the closest point c_t, used for the signed distance s_t and the push
 * direction of step 2, is the barycentric blend at c_t of the triangle's corner vertex normals, each averaged with its
 * neighbours `normalSweeps` times and renormalised, instead of the flat face normal n_t. A crumpled crease (the hip
 * crease of a walking body) then presents one smooth normal field, so the blended depth does not turn with every small
 * triangle. The facing ramp keeps the face normals. With `normalSweeps` 0, 4.1.0 is 4.0.0 bit for bit (tested). Measured
 * (Round C): with `tension-relax` 3.0.0 it passes the H1 criterion at every probed step, but leaves more intersecting
 * pairs than 2.0.0 on every track and adds `sit` folds in the C10 mirror, so it is not a candidate default.
 */
import { selfIntersectingPairs } from '../tri-intersect.js';
import { partOfBone, type BodyPart, type MeshTopology } from '../topology.js';
import type { SkinWeights } from '../skinning.js';

export const CONTACT4_VERSION = '4.0.0';
/** skin-contact 4.1.0: 4.0.0 plus smoothed partner normals (`normalSweeps`); experimental, opt-in only */
export const CONTACT41_VERSION = '4.1.0';
/** the largest `normalSweeps` 4.1.0 accepts (each sweep is one pass over the mesh's edges) */
export const CONTACT41_MAX_NORMAL_SWEEPS = 16;

export interface Contact4Options {
  /** fixed number of measure–push passes */
  passes: number;
  /**
   * push direction: 'skinned' moves a vertex into its own body along its bind normal turned by its skinning rotation
   * (rotates with its own bones only); 'own' along its current inward vertex normal (turns fast where the skin is
   * crumpled); 'partner' along the partner's blended normal (rotates with the partner: a deep contact sliding past turns
   * a large push with it); 'mixed' along the mean of the skinned inward normal and the partner's normal (shorter where they disagree)
   */
  direction: 'skinned' | 'own' | 'partner' | 'mixed';
  /** share of the depth a vertex moves when its partner also moves */
  share: number;
  /**
   * clearance the push aims for beyond a fixed partner's surface (a hand, the head), and beyond a partner that moves
   * too (blended by the partner's mobility), m. Against a moving partner a clearance pushes skin that only comes near
   * (a groin crease standing still) and folds it onto its neighbours, so it is smaller there
   */
  clearance: number;
  mobileClearance: number;
  /**
   * no clearance for a vertex skinned this much or more to its partners' segments (smoothstep from 0; 0 disables):
   * skin of a crease (the groin standing still) only comes near its partner and is pushed only once it is inside
   */
  clearanceCut: number;
  /** width of the C¹ onset of the push, m */
  onset: number;
  /** smooth saturation of one vertex's push, m */
  maxPush: number;
  /** depth window, m: full weight up to depth0, none beyond depth1 */
  depth0: number;
  depth1: number;
  /** support radius of a partner triangle's weight, m */
  reach: number;
  /** width of the Gaussian that makes the nearest triangles dominate the surface estimate, m */
  sigma: number;
  /** summed facing × junction × support weight at which the estimate is fully trusted */
  confidenceMass: number;
  /** facing ramp on −n_v · n_t */
  facing0: number;
  facing1: number;
  /**
   * far side in the bind pose, fixed per pair: a triangle that faced the vertex in the bind pose (facing ramp of the
   * bind normals) with the vertex behind it by bindBehind0 → bindBehind1 or more is the far side of the same limb or
   * trunk, not a partner, m; bindBehind1 = 0 disables
   */
  bindBehind0: number;
  bindBehind1: number;
  /**
   * bind-pose neighbourhood, fixed per pair: no partner closer than bindNear0 to the vertex in the bind pose, full
   * partner from bindNear1, m (skin that lay next to the vertex is its own neighbourhood folding in a crease, not a
   * surface pressed onto it); bindNear1 = 0 disables
   */
  bindNear0: number;
  bindNear1: number;
  /**
   * junction exclusion: a vertex does not test against a segment it is skinned to by this much or more, and a triangle
   * skinned this much to the vertex's own segment is not its partner (smoothstep from 0); 0 disables. It keeps the far
   * side of a thin limb across its joint (a wrist's from the hand) out of the depth window. `hipCut` is the same between
   * a thigh and the torso, whose far side lies beyond the window: the hip crease of a sitting body is skin of both
   */
  junctionCut: number;
  hipCut: number;
  /** head triangles act as fixed partners (never moved); head vertices never test either way */
  headPartner: boolean;
  /**
   * further segments whose vertices never move and act as fixed partners (as the head): the other side takes the
   * whole push. A hand pushed off a thigh vertex by vertex bends its fingers into each other; a fixed hand dents the
   * thigh instead
   */
  fixedSegments: readonly string[];
  /**
   * edge guard (as 2.0.0's single guard): a push may not take an edge below minEdgeRatio × its length before the
   * push or outside its body parts' edge-ratio range in the input, nor compress an edge below compressionFloor × its
   * bind length (or the input's length less compressedShrink) or stretch it beyond stretchCeiling × (or the input's
   * plus stretchedGrow); the hold factor is smooth in the violation, as the fold guard's
   */
  edgeGuard: boolean;
  minEdgeRatio: number;
  compressionFloor: number;
  compressedShrink: number;
  stretchCeiling: number;
  stretchedGrow: number;
  /** the edge violation (relative to the length before the push) at which a vertex is fully held */
  edgeSoftness: number;
  /** averaging sweeps of the displacement field, and the weight of the neighbours' mean */
  smoothSweeps: number;
  smoothAlpha: number;
  /** fold guard: cosine below which a face counts as folding, and the violation at which a vertex is fully held */
  foldCos: number;
  guardSoftness: number;
  /** count new intersecting triangle pairs before and after (diagnostics only; pairs inside one hand are not counted, as 2.0.0) */
  countPairs: boolean;
}

export const DEFAULT_CONTACT4: Contact4Options = {
  passes: 3,
  direction: 'mixed',
  share: 0.5,
  clearance: 0.003,
  mobileClearance: 0.003,
  clearanceCut: 0.3,
  onset: 0.001,
  maxPush: 0.06,
  depth0: 0.045,
  depth1: 0.06,
  reach: 0.07,
  sigma: 0.012,
  confidenceMass: 0.3,
  facing0: 0.1,
  facing1: 0.4,
  bindBehind0: 0.002,
  bindBehind1: 0.008,
  bindNear0: 0,
  bindNear1: 0,
  junctionCut: 0.15,
  hipCut: 0.5,
  headPartner: true,
  fixedSegments: ['hand.L', 'hand.R'],
  edgeGuard: true,
  minEdgeRatio: 0.5,
  compressionFloor: 0.5,
  compressedShrink: 0.05,
  stretchCeiling: 2,
  stretchedGrow: 0.05,
  edgeSoftness: 0.05,
  smoothSweeps: 2,
  smoothAlpha: 0.5,
  foldCos: 0.05,
  guardSoftness: 0.1,
  countPairs: true,
};

/** Options of skin-contact 4.1.0: 4.0.0's plus the partner-normal smoothing. */
export interface Contact41Options extends Contact4Options {
  /**
   * sweeps of the umbrella average (each vertex normal plus its neighbours', renormalised) applied to the partner's
   * vertex normals; the partner normal at a closest point is the barycentric blend of its triangle's smoothed corner
   * normals. 0 is 4.0.0's flat face normal. A whole number from 0 to CONTACT41_MAX_NORMAL_SWEEPS
   */
  normalSweeps: number;
}

/**
 * 4.1.0's defaults: 4.0.0's with one sweep (Round C's S4n1: H1 PASS at all seven probed steps, C10 mirror 379 of 384,
 * one new `sit` fold; two sweeps, S4n2, also pass H1, C10 378).
 */
export const DEFAULT_CONTACT41: Contact41Options = { ...DEFAULT_CONTACT4, normalSweeps: 1 };

/**
 * The partner-normal sweeps an option set asks for: 0 for 4.0.0's options (no `normalSweeps`), else 4.1.0's value,
 * refused unless it is a whole number from 0 to CONTACT41_MAX_NORMAL_SWEEPS.
 */
export function contact4NormalSweeps(o: Contact4Options): number {
  if (!('normalSweeps' in o)) return 0;
  const n = (o as Contact41Options).normalSweeps;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > CONTACT41_MAX_NORMAL_SWEEPS)
    throw new Error(`skin-contact ${CONTACT41_VERSION}: normalSweeps must be a whole number from 0 to ${CONTACT41_MAX_NORMAL_SWEEPS} (got ${String(n)})`);
  return n;
}

/**
 * Contact segments of the MakeHuman default skeleton, by bone name: each hand, forearm, upper arm (with the shoulder
 * bone), thigh, shin and foot per side, the head (with the neck; never tests, never moves), and the torso (every other
 * bone: spine, pelvis, root, clavicles, breasts). A vertex belongs to the segment of its dominant bone.
 */
export function contact4Segment(bone: string): string {
  const [b, s] = bone.split('.');
  const side = s === 'L' || s === 'R' ? `.${s}` : '';
  if (partOfBone(bone) === 'head') return 'head';
  if (/^(finger|metacarpal|wrist)/.test(b)) return `hand${side}`;
  if (/^(shoulder01|upperarm)/.test(b)) return `upperarm${side}`;
  if (/^lowerarm/.test(b)) return `forearm${side}`;
  if (/^upperleg/.test(b)) return `thigh${side}`;
  if (/^lowerleg/.test(b)) return `shin${side}`;
  if (/^(foot|toe)/.test(b)) return `foot${side}`;
  return 'torso';
}

export interface Contact4Body {
  topo: MeshTopology;
  weights: SkinWeights;
  /** dominant bone of each vertex, and the rig's bone names (skin weights index them) */
  labels: readonly string[];
  bones: readonly string[];
  /** body part of each vertex (partOfBone of its dominant bone), for the hand rule of the pair count */
  parts: readonly BodyPart[];
  bind: ArrayLike<number>;
}

/** Pose-independent data of one body, cached per body and options (deform.ts). */
export interface Contact4Prepared {
  /** segment names, each vertex's and each triangle's segment (a triangle: the segment two of its corners share) */
  segments: string[];
  vertexSeg: Int32Array;
  triSeg: Int32Array;
  /** vertices that test and move (not head) */
  mobile: Uint8Array;
  /** triangles that can be partners, and each one's mobility (share of its corners that move) */
  partner: Uint8Array;
  triMobility: Float64Array;
  /** bind positions (the partner rule of the options is measured there) */
  bind: Float64Array;
  /** per vertex: skin weight on each segment (segments × vertices) */
  segWeight: Float64Array;
  /** body part index of each triangle (as 2.0.0), and whether pairs within it are left out of the pair count */
  triPart: Int32Array;
  countIgnored: Uint8Array;
  /** depth of each vertex behind a partner in the bind pose (−Infinity: no partner in reach) */
  bindDepth: Float64Array;
  vertexTris: Int32Array[];
  bindNormals: Float64Array;
  bindVertexNormals: Float64Array;
}

function smoothstep(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

/** C¹ ramp: 0 below −w/2, x above w/2, a parabola between. */
function onsetRamp(x: number, w: number): number {
  if (w <= 0) return Math.max(0, x);
  const h = w / 2;
  if (x <= -h) return 0;
  if (x >= h) return x;
  return ((x + h) * (x + h)) / (2 * w);
}

function faceNormals(X: ArrayLike<number>, tris: Int32Array, unit: boolean): Float64Array {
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
    let nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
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

/** Area-weighted vertex normals (unit). */
function vertexNormals(nv: number, tris: Int32Array, X: ArrayLike<number>): Float64Array {
  const area = faceNormals(X, tris, false);
  const out = new Float64Array(nv * 3);
  const nt = tris.length / 3;
  for (let t = 0; t < nt; t++)
    for (let c = 0; c < 3; c++) {
      const v = tris[t * 3 + c] * 3;
      out[v] += area[t * 3];
      out[v + 1] += area[t * 3 + 1];
      out[v + 2] += area[t * 3 + 2];
    }
  for (let v = 0; v < nv; v++) {
    const l = Math.hypot(out[v * 3], out[v * 3 + 1], out[v * 3 + 2]) || 1;
    out[v * 3] /= l;
    out[v * 3 + 1] /= l;
    out[v * 3 + 2] /= l;
  }
  return out;
}

/**
 * Closest point on triangle (a, b, c) to p (Ericson, "Real-Time Collision Detection" §5.1.5), written into out;
 * returns the squared distance.
 */
export function closestPointOnTriangle(p: ArrayLike<number>, X: ArrayLike<number>, ia: number, ib: number, ic: number, out: Float64Array): number {
  const ax = X[ia],
    ay = X[ia + 1],
    az = X[ia + 2];
  const abx = X[ib] - ax,
    aby = X[ib + 1] - ay,
    abz = X[ib + 2] - az;
  const acx = X[ic] - ax,
    acy = X[ic + 1] - ay,
    acz = X[ic + 2] - az;
  const apx = p[0] - ax,
    apy = p[1] - ay,
    apz = p[2] - az;
  const set = (x: number, y: number, z: number): number => {
    out[0] = x;
    out[1] = y;
    out[2] = z;
    return (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2;
  };
  const d1 = abx * apx + aby * apy + abz * apz,
    d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return set(ax, ay, az);
  const bpx = p[0] - X[ib],
    bpy = p[1] - X[ib + 1],
    bpz = p[2] - X[ib + 2];
  const d3 = abx * bpx + aby * bpy + abz * bpz,
    d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return set(X[ib], X[ib + 1], X[ib + 2]);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return set(ax + v * abx, ay + v * aby, az + v * abz);
  }
  const cpx = p[0] - X[ic],
    cpy = p[1] - X[ic + 1],
    cpz = p[2] - X[ic + 2];
  const d5 = abx * cpx + aby * cpy + abz * cpz,
    d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return set(X[ic], X[ic + 1], X[ic + 2]);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return set(ax + w * acx, ay + w * acy, az + w * acz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return set(X[ib] + w * (X[ic] - X[ib]), X[ib + 1] + w * (X[ic + 1] - X[ib + 1]), X[ib + 2] + w * (X[ic + 2] - X[ib + 2]));
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom,
    w = vc * denom;
  return set(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

const HAND_PARTS: readonly BodyPart[] = ['hand.L', 'hand.R'];

/** Pose-independent preparation: segments, mobility, bind-pose depths. */
export function prepareContact4(body: Contact4Body, o: Contact4Options = DEFAULT_CONTACT4): Contact4Prepared {
  const { topo, weights, labels, bones, parts, bind } = body;
  const nv = topo.vertexCount;
  const tris = topo.tris;
  const nt = tris.length / 3;
  const segOfBone = bones.map(contact4Segment);
  const segments = [...new Set([...labels.map(contact4Segment), ...segOfBone])].sort();
  const segIndex = new Map(segments.map((s, i) => [s, i] as [string, number]));
  const vertexSeg = Int32Array.from(labels, (l) => segIndex.get(contact4Segment(l)) as number);
  const head = segIndex.get('head') ?? -1;
  const segWeight = new Float64Array(segments.length * nv);
  for (let v = 0; v < nv; v++)
    for (let k = 0; k < weights.stride; k++) {
      const w = weights.value[v * weights.stride + k];
      if (w > 0) segWeight[(segIndex.get(segOfBone[weights.index[v * weights.stride + k]]) as number) * nv + v] += w;
    }
  const fixed = new Set(o.fixedSegments.map((s) => segIndex.get(s)).filter((s): s is number => s !== undefined));
  const mobile = Uint8Array.from(vertexSeg, (s) => (s === head || fixed.has(s) ? 0 : 1));
  const partNames = [...new Set<BodyPart>([...parts, ...HAND_PARTS])].sort();
  const vertexPart = Int32Array.from(parts, (q) => partNames.indexOf(q));
  const countIgnored = Uint8Array.from(partNames, (q) => (HAND_PARTS.includes(q) ? 1 : 0));
  const triSeg = new Int32Array(nt);
  const triPart = new Int32Array(nt);
  const partner = new Uint8Array(nt);
  const triMobility = new Float64Array(nt);
  for (let t = 0; t < nt; t++) {
    const a = tris[t * 3],
      b = tris[t * 3 + 1],
      c = tris[t * 3 + 2];
    triSeg[t] = vertexSeg[b] === vertexSeg[c] && vertexSeg[b] !== vertexSeg[a] ? vertexSeg[b] : vertexSeg[a];
    triPart[t] = vertexPart[b] === vertexPart[c] && vertexPart[b] !== vertexPart[a] ? vertexPart[b] : vertexPart[a];
    const m = (mobile[a] + mobile[b] + mobile[c]) / 3;
    triMobility[t] = m;
    partner[t] = m > 0 || o.headPartner || triSeg[t] !== head ? 1 : 0;
  }
  const vt: number[][] = Array.from({ length: nv }, () => []);
  for (let t = 0; t < nt; t++) for (let c = 0; c < 3; c++) vt[tris[t * 3 + c]].push(t);
  const prepared: Contact4Prepared = {
    segments,
    vertexSeg,
    triSeg,
    mobile,
    partner,
    triMobility,
    bind: Float64Array.from(bind),
    segWeight,
    triPart,
    countIgnored,
    bindDepth: new Float64Array(nv),
    vertexTris: vt.map((l) => Int32Array.from(l)),
    bindNormals: faceNormals(bind, tris, true),
    bindVertexNormals: vertexNormals(nv, tris, bind),
  };
  const field = surfaceField(topo, prepared, bind, o);
  for (let v = 0; v < nv; v++) prepared.bindDepth[v] = field.weight[v] > 0 ? field.depth[v] : -Infinity;
  return prepared;
}

export interface SurfaceField {
  /** depth behind the partner surface (−S), m; push direction (unit, out of the partner); partner mobility */
  depth: Float64Array;
  dir: Float64Array;
  mobility: Float64Array;
  /** confidence (0–1); 0 where no partner triangle is in reach */
  weight: Float64Array;
  /** the vertex's skin weight on its partners' segments, blended as the depth */
  junction: Float64Array;
  /** the partner triangle with the largest weight (−1: none), for diagnostics */
  nearest: Int32Array;
}

/**
 * The soft closest-point estimate of every mobile vertex's depth behind its partners (step 2 of the header), on
 * positions X.
 */
export function surfaceField(topo: MeshTopology, p: Contact4Prepared, X: ArrayLike<number>, o: Contact4Options): SurfaceField {
  const nv = topo.vertexCount;
  const tris = topo.tris;
  const nt = tris.length / 3;
  const ns = p.segments.length;
  const fn = faceNormals(X, tris, true);
  const vn = vertexNormals(nv, tris, X);
  // 4.1.0: the partner's vertex normals averaged with their neighbours (umbrella sweeps, renormalised); null for 4.0.0
  const sweeps = contact4NormalSweeps(o);
  let sn: Float64Array | null = null;
  if (sweeps > 0) {
    sn = Float64Array.from(vn);
    for (let k = 0; k < sweeps; k++) {
      const next = new Float64Array(nv * 3);
      for (let v = 0; v < nv; v++) {
        let ax = sn[v * 3],
          ay = sn[v * 3 + 1],
          az = sn[v * 3 + 2];
        for (let j = topo.adjStart[v]; j < topo.adjStart[v + 1]; j++) {
          const u = topo.adj[j];
          ax += sn[u * 3];
          ay += sn[u * 3 + 1];
          az += sn[u * 3 + 2];
        }
        const l = Math.hypot(ax, ay, az) || 1;
        next[v * 3] = ax / l;
        next[v * 3 + 1] = ay / l;
        next[v * 3 + 2] = az / l;
      }
      sn = next;
    }
  }
  // 4.1.0: the partner normal at the closest point c of triangle t, the barycentric blend of its smoothed corner normals
  const nrm = new Float64Array(3);
  const smoothNormalAt = (S: Float64Array, t: number, c: Float64Array): void => {
    const ia = tris[t * 3] * 3,
      ib = tris[t * 3 + 1] * 3,
      ic = tris[t * 3 + 2] * 3;
    const e0x = X[ib] - X[ia],
      e0y = X[ib + 1] - X[ia + 1],
      e0z = X[ib + 2] - X[ia + 2];
    const e1x = X[ic] - X[ia],
      e1y = X[ic + 1] - X[ia + 1],
      e1z = X[ic + 2] - X[ia + 2];
    const px = c[0] - X[ia],
      py = c[1] - X[ia + 1],
      pz = c[2] - X[ia + 2];
    const d00 = e0x * e0x + e0y * e0y + e0z * e0z,
      d01 = e0x * e1x + e0y * e1y + e0z * e1z,
      d11 = e1x * e1x + e1y * e1y + e1z * e1z;
    const d20 = px * e0x + py * e0y + pz * e0z,
      d21 = px * e1x + py * e1y + pz * e1z;
    const den = d00 * d11 - d01 * d01;
    let bv = den > 0 ? (d11 * d20 - d01 * d21) / den : 1 / 3,
      bw = den > 0 ? (d00 * d21 - d01 * d20) / den : 1 / 3;
    bv = Math.min(1, Math.max(0, bv));
    bw = Math.min(1 - bv, Math.max(0, bw));
    const bu = 1 - bv - bw;
    const x = bu * S[ia] + bv * S[ib] + bw * S[ic],
      y = bu * S[ia + 1] + bv * S[ib + 1] + bw * S[ic + 1],
      z = bu * S[ia + 2] + bv * S[ib + 2] + bw * S[ic + 2];
    const l = Math.hypot(x, y, z) || 1;
    nrm[0] = x / l;
    nrm[1] = y / l;
    nrm[2] = z / l;
  };
  const H = o.reach,
    H2 = H * H,
    s2 = o.sigma * o.sigma;
  const B = p.bind;
  const behind = o.bindBehind1 - o.bindBehind0;
  const near = o.bindNear1 - o.bindNear0;
  const bn = p.bindNormals,
    bvn = p.bindVertexNormals;
  const torso = p.segments.indexOf('torso');
  const thigh = p.segments.map((n) => n.startsWith('thigh'));
  const cutOf = (s1: number, s2: number): number => ((s1 === torso && thigh[s2]) || (s2 === torso && thigh[s1]) ? o.hipCut : o.junctionCut);
  // uniform grid over the partner triangles' bounding boxes (cell = reach / 2), each cell's triangles grouped by
  // segment so a vertex skips its own segment's triangles as a block; the grid only lists candidates, the weights
  // decide (every triangle within reach of x lies in a cell within reach of x)
  const cell = H / 2;
  const key = (i: number, j: number, k: number): number => ((i + 1024) * 2048 + (j + 1024)) * 2048 + (k + 1024);
  const lists = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) {
    if (!p.partner[t]) continue;
    let x0 = Infinity,
      y0 = Infinity,
      z0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity,
      z1 = -Infinity;
    for (let c = 0; c < 3; c++) {
      const q = tris[t * 3 + c] * 3;
      x0 = Math.min(x0, X[q]);
      x1 = Math.max(x1, X[q]);
      y0 = Math.min(y0, X[q + 1]);
      y1 = Math.max(y1, X[q + 1]);
      z0 = Math.min(z0, X[q + 2]);
      z1 = Math.max(z1, X[q + 2]);
    }
    for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i++)
      for (let j = Math.floor(y0 / cell); j <= Math.floor(y1 / cell); j++)
        for (let k = Math.floor(z0 / cell); k <= Math.floor(z1 / cell); k++) {
          const kk = key(i, j, k);
          let list = lists.get(kk);
          if (!list) lists.set(kk, (list = []));
          list.push(t);
        }
  }
  // per cell: triangles sorted by segment, and the start of each segment's block (ns + 1 offsets)
  const grid = new Map<number, { tris: Int32Array; start: Int32Array }>();
  for (const [kk, list] of lists) {
    const sorted = Int32Array.from(list).sort((a, b) => p.triSeg[a] - p.triSeg[b] || a - b);
    const start = new Int32Array(ns + 1);
    for (const t of sorted) start[p.triSeg[t] + 1]++;
    for (let s = 0; s < ns; s++) start[s + 1] += start[s];
    grid.set(kk, { tris: sorted, start });
  }
  const depth = new Float64Array(nv),
    dir = new Float64Array(nv * 3),
    mobility = new Float64Array(nv),
    weight = new Float64Array(nv);
  const junction = new Float64Array(nv);
  const nearest = new Int32Array(nv).fill(-1);
  const stamp = new Int32Array(nt).fill(-1);
  const cp = new Float64Array(3);
  const x = new Float64Array(3);
  const xb = new Float64Array(3);
  const cb = new Float64Array(3);
  // each triangle's skin weight on a segment (mean of its corners), for the junction exclusion
  const triSegW = (t: number, s: number): number => (p.segWeight[s * nv + tris[t * 3]] + p.segWeight[s * nv + tris[t * 3 + 1]] + p.segWeight[s * nv + tris[t * 3 + 2]]) / 3;
  // the vertex's exclusion of each segment (1: tests fully against it)
  const keepSeg = new Float64Array(ns);
  for (let v = 0; v < nv; v++) {
    if (!p.mobile[v]) continue;
    x[0] = X[v * 3];
    x[1] = X[v * 3 + 1];
    x[2] = X[v * 3 + 2];
    const nx = vn[v * 3],
      ny = vn[v * 3 + 1],
      nz = vn[v * 3 + 2];
    const vs = p.vertexSeg[v];
    xb[0] = B[v * 3];
    xb[1] = B[v * 3 + 1];
    xb[2] = B[v * 3 + 2];
    for (let s = 0; s < ns; s++) {
      const cs = cutOf(vs, s);
      keepSeg[s] = s === vs ? 0 : cs > 0 ? 1 - smoothstep(p.segWeight[s * nv + v] / cs) : 1;
    }
    let W = 0,
      S = 0,
      Nx = 0,
      Ny = 0,
      Nz = 0,
      M = 0,
      J = 0,
      C = 0,
      best = 0,
      bestT = -1;
    const i0 = Math.floor((x[0] - H) / cell),
      i1 = Math.floor((x[0] + H) / cell);
    const j0 = Math.floor((x[1] - H) / cell),
      j1 = Math.floor((x[1] + H) / cell);
    const k0 = Math.floor((x[2] - H) / cell),
      k1 = Math.floor((x[2] + H) / cell);
    for (let i = i0; i <= i1; i++) {
      const dx = Math.max(i * cell - x[0], 0, x[0] - (i + 1) * cell);
      for (let j = j0; j <= j1; j++) {
        const dy = Math.max(j * cell - x[1], 0, x[1] - (j + 1) * cell);
        for (let k = k0; k <= k1; k++) {
          const dz = Math.max(k * cell - x[2], 0, x[2] - (k + 1) * cell);
          if (dx * dx + dy * dy + dz * dz >= H2) continue;
          const g = grid.get(key(i, j, k));
          if (!g) continue;
          for (let s = 0; s < ns; s++) {
            const keep = keepSeg[s];
            if (!(keep > 0)) continue;
            for (let q = g.start[s]; q < g.start[s + 1]; q++) {
              const t = g.tris[q];
              if (stamp[t] === v) continue;
              stamp[t] = v;
              const tx = fn[t * 3],
                ty = fn[t * 3 + 1],
                tz = fn[t * 3 + 2];
              const facing = smoothstep((-(nx * tx + ny * ty + nz * tz) - o.facing0) / (o.facing1 - o.facing0));
              if (!(facing > 0)) continue;
              const a = tris[t * 3],
                b = tris[t * 3 + 1],
                c = tris[t * 3 + 2];
              if (a === v || b === v || c === v) continue;
              const d2 = closestPointOnTriangle(x, X, a * 3, b * 3, c * 3, cp);
              if (!(d2 < H2)) continue;
              const ct = cutOf(vs, s);
              const back = ct > 0 ? 1 - smoothstep(triSegW(t, vs) / ct) : 1;
              if (!(back > 0)) continue;
              let bindW = 1;
              if (behind > 0 || near > 0) {
                // the bind-pose rules (fixed per pair): the far side, and the vertex's own neighbourhood
                const fb = behind > 0 ? smoothstep((-(bvn[v * 3] * bn[t * 3] + bvn[v * 3 + 1] * bn[t * 3 + 1] + bvn[v * 3 + 2] * bn[t * 3 + 2]) - o.facing0) / (o.facing1 - o.facing0)) : 0;
                if (fb > 0 || near > 0) {
                  const db2 = closestPointOnTriangle(xb, B, a * 3, b * 3, c * 3, cb);
                  if (near > 0) bindW = smoothstep((Math.sqrt(db2) - o.bindNear0) / near);
                  if (fb > 0) {
                    const sdb = (xb[0] - cb[0]) * bn[t * 3] + (xb[1] - cb[1]) * bn[t * 3 + 1] + (xb[2] - cb[2]) * bn[t * 3 + 2];
                    bindW *= 1 - fb * smoothstep((-sdb - o.bindBehind0) / behind);
                  }
                  if (!(bindW > 0)) continue;
                }
              }
              const r = 1 - d2 / H2;
              const support = keep * back * bindW * facing * r * r * r;
              const w = support * Math.exp(-d2 / s2);
              C += support;
              if (!(w > 0)) continue;
              // the partner normal: the flat face normal (4.0.0) or the smoothed one at the closest point (4.1.0)
              let ux = tx,
                uy = ty,
                uz = tz;
              if (sn) {
                smoothNormalAt(sn, t, cp);
                ux = nrm[0];
                uy = nrm[1];
                uz = nrm[2];
              }
              const sd = (x[0] - cp[0]) * ux + (x[1] - cp[1]) * uy + (x[2] - cp[2]) * uz;
              W += w;
              S += w * sd;
              Nx += w * ux;
              Ny += w * uy;
              Nz += w * uz;
              M += w * p.triMobility[t];
              J += w * p.segWeight[s * nv + v];
              if (w > best) {
                best = w;
                bestT = t;
              }
            }
          }
        }
      }
    }
    if (!(W > 0)) continue;
    depth[v] = -S / W;
    const l = Math.hypot(Nx, Ny, Nz);
    if (l > 0) {
      dir[v * 3] = Nx / l;
      dir[v * 3 + 1] = Ny / l;
      dir[v * 3 + 2] = Nz / l;
    }
    mobility[v] = M / W;
    junction[v] = J / W;
    weight[v] = smoothstep(C / o.confidenceMass);
    nearest[v] = bestT;
  }
  return { depth, dir, mobility, weight, junction, nearest };
}

export interface Contact4Result {
  positions: Float64Array;
  /** new intersecting triangle pairs (not in the bind pose, ignoreWithin applied) before and after; −1 when not counted */
  pairsBefore: number;
  pairsAfter: number;
  /** per pass: vertices pushed, largest push before smoothing, largest effective depth found */
  byPass: { pushed: number; maxPush: number; maxDepth: number }[];
  /** vertices whose displacement the fold guard reduced */
  guarded: number;
  /** faces folded (against their bind orientation turned by the vertices' skinning rotation) after, not before */
  newFolds: number;
}

export function resolveContacts4(
  body: Contact4Body,
  prepared: Contact4Prepared,
  posed: ArrayLike<number>,
  rotations: ArrayLike<number>,
  bindPairs: ReadonlySet<string> | null,
  o: Contact4Options,
): Contact4Result {
  const { topo } = body;
  const nv = topo.vertexCount;
  const tris = topo.tris;
  const nt = tris.length / 3;
  const p = prepared;
  // expected orientation of each face: its bind normal turned by the mean skinning rotation of its corners (as 2.0.0)
  const expected = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const bx = p.bindNormals[t * 3],
      by = p.bindNormals[t * 3 + 1],
      bz = p.bindNormals[t * 3 + 2];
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
  const cosOf = (P: ArrayLike<number>, t: number): number => {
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
    const l = Math.hypot(nx, ny, nz);
    if (!(l > 0)) return 0;
    return (nx * expected[t * 3] + ny * expected[t * 3 + 1] + nz * expected[t * 3 + 2]) / l;
  };
  const relevant = (X: ArrayLike<number>): number =>
    bindPairs ? selfIntersectingPairs(X, tris).filter(([a, b]) => !bindPairs.has(`${a},${b}`) && !(p.triPart[a] === p.triPart[b] && p.countIgnored[p.triPart[a]] === 1)).length : -1;
  const pairsBefore = o.countPairs ? relevant(posed) : -1;
  const len = (P: ArrayLike<number>, v: number, u: number): number => Math.hypot(P[v * 3] - P[u * 3], P[v * 3 + 1] - P[u * 3 + 1], P[v * 3 + 2] - P[u * 3 + 2]);
  const bind = p.bind;
  // the edge guard's limits of the input (as 2.0.0): each body part's smallest and largest edge ratio
  const partNames = [...new Set(body.parts)].sort();
  const partOf = Int32Array.from(body.parts, (q) => partNames.indexOf(q));
  const pMin = new Float64Array(partNames.length).fill(Infinity),
    pMax = new Float64Array(partNames.length);
  if (o.edgeGuard)
    for (let v = 0; v < nv; v++)
      for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
        const u = topo.adj[k];
        if (u < v) continue;
        const r = len(posed, v, u) / len(bind, v, u);
        for (const q of [partOf[v], partOf[u]]) {
          if (r < pMin[q]) pMin[q] = r;
          if (r > pMax[q]) pMax[q] = r;
        }
      }
  if (!['skinned', 'own', 'partner', 'mixed'].includes(o.direction))
    throw new Error(`skin-contact ${'normalSweeps' in o ? CONTACT41_VERSION : CONTACT4_VERSION}: direction must be skinned, own, partner or mixed (got ${o.direction})`);
  contact4NormalSweeps(o);
  // each vertex's bind normal turned by its skinning rotation
  const skinnedNormals = new Float64Array(nv * 3);
  for (let v = 0; v < nv; v++) {
    const bx = p.bindVertexNormals[v * 3],
      by = p.bindVertexNormals[v * 3 + 1],
      bz = p.bindVertexNormals[v * 3 + 2];
    const R = v * 9;
    const x = rotations[R] * bx + rotations[R + 1] * by + rotations[R + 2] * bz,
      y = rotations[R + 3] * bx + rotations[R + 4] * by + rotations[R + 5] * bz,
      z = rotations[R + 6] * bx + rotations[R + 7] * by + rotations[R + 8] * bz;
    const l = Math.hypot(x, y, z) || 1;
    skinnedNormals[v * 3] = x / l;
    skinnedNormals[v * 3 + 1] = y / l;
    skinnedNormals[v * 3 + 2] = z / l;
  }
  let X = Float64Array.from(posed);
  const byPass: Contact4Result['byPass'] = [];
  const guardedSet = new Uint8Array(nv);
  for (let pass = 0; pass < o.passes; pass++) {
    const f = surfaceField(topo, p, X, o);
    const own = o.direction === 'own' ? vertexNormals(nv, tris, X) : o.direction === 'skinned' ? skinnedNormals : null;
    const D = new Float64Array(nv * 3);
    let maxPush = 0,
      maxDepth = 0;
    for (let v = 0; v < nv; v++) {
      if (!(f.weight[v] > 0)) continue;
      const base = p.bindDepth[v];
      const depth = f.depth[v] - Math.max(0, Number.isFinite(base) ? base : 0);
      const clear = (o.clearance * (1 - f.mobility[v]) + o.mobileClearance * f.mobility[v]) * (o.clearanceCut > 0 ? 1 - smoothstep(f.junction[v] / o.clearanceCut) : 1);
      const ramp = onsetRamp(depth + clear, o.onset);
      if (!(ramp > 0)) continue;
      const window = 1 - smoothstep((f.depth[v] - o.depth0) / (o.depth1 - o.depth0));
      const share = o.share + (1 - o.share) * (1 - f.mobility[v]);
      const raw = share * ramp * f.weight[v] * window;
      if (!(raw > 0)) continue;
      const m = o.maxPush * Math.tanh(raw / o.maxPush);
      if (depth > maxDepth) maxDepth = depth;
      if (m > maxPush) maxPush = m;
      if (o.direction === 'mixed') {
        const x = f.dir[v * 3] - skinnedNormals[v * 3],
          y = f.dir[v * 3 + 1] - skinnedNormals[v * 3 + 1],
          z = f.dir[v * 3 + 2] - skinnedNormals[v * 3 + 2];
        // the mean of the two unit vectors (not renormalised): shorter where they disagree, continuous everywhere
        D[v * 3] = (m * x) / 2;
        D[v * 3 + 1] = (m * y) / 2;
        D[v * 3 + 2] = (m * z) / 2;
        continue;
      }
      const dir = own ?? f.dir,
        sg = own ? -1 : 1;
      D[v * 3] = sg * m * dir[v * 3];
      D[v * 3 + 1] = sg * m * dir[v * 3 + 1];
      D[v * 3 + 2] = sg * m * dir[v * 3 + 2];
    }
    // smoothing: a linear average with the neighbours (gain ≤ 1); vertices that do not move stay at zero
    let S = D;
    for (let k = 0; k < o.smoothSweeps; k++) {
      const next = new Float64Array(nv * 3);
      for (let v = 0; v < nv; v++) {
        if (!p.mobile[v]) continue;
        const s0 = topo.adjStart[v],
          s1 = topo.adjStart[v + 1];
        let mx = 0,
          my = 0,
          mz = 0;
        for (let j = s0; j < s1; j++) {
          const u = topo.adj[j];
          mx += S[u * 3];
          my += S[u * 3 + 1];
          mz += S[u * 3 + 2];
        }
        const n = s1 - s0;
        const al = n ? o.smoothAlpha : 0;
        next[v * 3] = (1 - al) * S[v * 3] + (n ? (al * mx) / n : 0);
        next[v * 3 + 1] = (1 - al) * S[v * 3 + 1] + (n ? (al * my) / n : 0);
        next[v * 3 + 2] = (1 - al) * S[v * 3 + 2] + (n ? (al * mz) / n : 0);
      }
      S = next;
    }
    let pushed = 0;
    const Y = Float64Array.from(X);
    for (let v = 0; v < nv; v++) {
      if (S[v * 3] === 0 && S[v * 3 + 1] === 0 && S[v * 3 + 2] === 0) continue;
      pushed++;
      Y[v * 3] += S[v * 3];
      Y[v * 3 + 1] += S[v * 3 + 1];
      Y[v * 3 + 2] += S[v * 3 + 2];
    }
    // fold guard, one evaluation
    const scale = new Float64Array(nv).fill(1);
    const seen = new Uint8Array(nt);
    for (let v = 0; v < nv; v++) {
      if (Y[v * 3] === X[v * 3] && Y[v * 3 + 1] === X[v * 3 + 1] && Y[v * 3 + 2] === X[v * 3 + 2]) continue;
      for (const t of p.vertexTris[v]) {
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
    }
    if (o.edgeGuard)
      for (let v = 0; v < nv; v++) {
        if (Y[v * 3] === X[v * 3] && Y[v * 3 + 1] === X[v * 3 + 1] && Y[v * 3 + 2] === X[v * 3 + 2]) continue;
        for (let j = topo.adjStart[v]; j < topo.adjStart[v + 1]; j++) {
          const u = topo.adj[j];
          const l0 = len(X, v, u),
            l1 = len(Y, v, u),
            lr = len(bind, v, u),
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
          const kk = 1 - smoothstep(violation / o.edgeSoftness);
          if (kk < scale[v]) scale[v] = kk;
          if (kk < scale[u]) scale[u] = kk;
        }
      }
    for (let v = 0; v < nv; v++) {
      const k = scale[v];
      if (k === 1) continue;
      guardedSet[v] = 1;
      for (let c = 0; c < 3; c++) Y[v * 3 + c] = X[v * 3 + c] + k * (Y[v * 3 + c] - X[v * 3 + c]);
    }
    byPass.push({ pushed, maxPush, maxDepth });
    X = Y;
  }
  let guarded = 0,
    newFolds = 0;
  for (let v = 0; v < nv; v++) if (guardedSet[v]) guarded++;
  for (let t = 0; t < nt; t++) if (cosOf(X, t) < 0 && cosOf(posed, t) >= 0) newFolds++;
  return { positions: X, pairsBefore, pairsAfter: o.countPairs ? relevant(X) : -1, byPass, guarded, newFolds };
}
