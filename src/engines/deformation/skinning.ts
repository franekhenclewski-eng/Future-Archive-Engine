/**
 * Skeletal skinning (Stage III Part III, global stage 4): linear blend (LBS), dual quaternion (DQS) and a per-vertex
 * blend of the two (hybrid). Pure and renderer-independent. The measured distance from Blender's positions is in
 * docs/deformation/adr/ADR-016-skinning.md.
 *
 * Common to every function: bone matrices come from float32 data, so a bone meant to be a rotation and a translation
 * is orthonormal only to about 1e-5; a rig may also pose a bone with a scale or a shear. The weights of a vertex need
 * not sum to one; unused slots (index −1) and weights that are not positive are ignored. A vertex whose used weights
 * sum to 1e-4 or less has no meaningful influence and stays at its bind position. Results are deterministic and the
 * inputs are not changed (tests/deformation-skinning.test.ts, item by item).
 *
 * Published methods:
 * - Linear blend skinning, v' = Σ wᵢ Dᵢ v: the standard method, as stated in section 2 of [K].
 * - Dual quaternion skinning, [K]: L. Kavan, S. Collins, J. Žára, C. O'Sullivan, "Geometric Skinning with Approximate
 *   Dual Quaternion Blending", ACM Transactions on Graphics 27(4), 2008. Blend: equation 11; signs: section 4.1;
 *   normalisation and point transform: section 4, lemma 4; scale and shear in a first, linear phase: section 4.2.
 * - The rigid part of a bone: polar decomposition, which [K] section 4.2 names for matrices without a joint hierarchy
 *   (Shoemake & Duff 1992), computed as an eigenvector (see `nearestRotationQuat`).
 */
import { invert4, mul4, nearestRotationQuat, rotation3FromQuat, transformPoint, type Mat4 } from './math.js';

export const SKINNING_MODES = ['linear', 'dual-quaternion', 'hybrid'] as const;
export type SkinningMode = (typeof SKINNING_MODES)[number];

/** Per-vertex bone influences: `stride` slots per vertex, bone index −1 for an unused slot. */
export interface SkinWeights {
  stride: number;
  index: Int32Array;
  value: Float64Array;
}

/** Bones in armature space: rest matrices (`bone.matrix_local`), 16 per bone, row-major. */
export interface SkinRig {
  bones: readonly string[];
  /** parent index, −1 for a root */
  parents: ArrayLike<number>;
  rest: Float64Array;
}

/** Deform matrices Dᵢ = poseᵢ · restᵢ⁻¹ (16 per bone) from posed armature-space bone matrices. */
export function deformMatrices(rig: SkinRig, pose: ArrayLike<number>): Float64Array {
  const n = rig.bones.length;
  if (pose.length !== n * 16) throw new Error(`deformMatrices: ${pose.length / 16} pose matrices for ${n} bones`);
  const out = new Float64Array(n * 16);
  const tmp = new Float64Array(16);
  for (let b = 0; b < n; b++) {
    const inv = invert4(rig.rest.subarray(b * 16, b * 16 + 16));
    mul4(Array.prototype.slice.call(pose, b * 16, b * 16 + 16), inv, tmp);
    out.set(tmp, b * 16);
  }
  return out;
}

/**
 * A vertex whose used weights sum to this or less has no meaningful influence: it stays where it is. The weights of a skin
 * sum to about one (the smallest sum in the sixteen rig exports is 0.954), so a sum this small is a remainder of painting
 * or rounding, and scaling it up to one would hand the vertex to whichever bone left it.
 */
const MIN_TOTAL_WEIGHT = 1e-4;

/** The used influences of one vertex: `count` entries of `bone` and `weight`, the weights scaled to sum to one. */
interface Influences {
  count: number;
  bone: Int32Array;
  weight: Float64Array;
  /** the entry with the largest weight (of equals, the bone with the lowest index) */
  dominant: number;
}

function newInfluences(stride: number): Influences {
  return { count: 0, bone: new Int32Array(stride), weight: new Float64Array(stride), dominant: 0 };
}

/**
 * Read the influences of vertex `v`. This is the only place that decides what counts: slots without a bone and weights
 * that are not positive (NaN included) are skipped, and `count` is 0 for a vertex without a meaningful influence.
 */
function readInfluences(w: SkinWeights, v: number, boneCount: number, into: Influences): void {
  let n = 0;
  let total = 0;
  into.dominant = 0;
  for (let slot = v * w.stride, end = slot + w.stride; slot < end; slot++) {
    const bone = w.index[slot];
    const weight = w.value[slot];
    if (bone < 0 || !(weight > 0)) continue;
    if (bone >= boneCount) throw new Error(`skinning: vertex ${v} refers to bone ${bone} of ${boneCount}`);
    into.bone[n] = bone;
    into.weight[n] = weight;
    const best = into.weight[into.dominant];
    if (weight > best || (weight === best && bone < into.bone[into.dominant])) into.dominant = n;
    total += weight;
    n++;
  }
  into.count = total > MIN_TOTAL_WEIGHT ? n : 0;
  for (let i = 0; i < into.count; i++) into.weight[i] /= total;
}

function checkWeights(w: SkinWeights, vertexCount: number): void {
  const slots = vertexCount * w.stride;
  if (!Number.isInteger(vertexCount)) throw new Error('skinning: positions must hold 3 numbers per vertex');
  if (w.index.length < slots || w.value.length < slots) throw new Error(`skinning: weights for fewer than ${vertexCount} vertices`);
}

/** Linear blend skinning of `positions` (armature space, 3 per vertex): v' = Σ wᵢ Dᵢ v / Σ wᵢ. */
export function skinLinear(positions: ArrayLike<number>, w: SkinWeights, D: Float64Array): Float64Array {
  const out = Float64Array.from(positions);
  const vertexCount = positions.length / 3;
  checkWeights(w, vertexCount);
  const inf = newInfluences(w.stride);
  for (let v = 0; v < vertexCount; v++) {
    readInfluences(w, v, D.length / 16, inf);
    if (inf.count > 0) blendAffine(D, 16, inf, positions, v * 3, out);
  }
  return out;
}

/** out = Σ wᵢ Mᵢ x for the point x at `at`, where Mᵢ is the 3×4 at the start of each `size` numbers of `matrices`. */
function blendAffine(matrices: Float64Array, size: number, inf: Influences, x: ArrayLike<number>, at: number, out: Float64Array, o = at): void {
  const px = x[at];
  const py = x[at + 1];
  const pz = x[at + 2];
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < inf.count; i++) {
    const m = inf.bone[i] * size;
    const weight = inf.weight[i];
    sx += weight * (matrices[m] * px + matrices[m + 1] * py + matrices[m + 2] * pz + matrices[m + 3]);
    sy += weight * (matrices[m + 4] * px + matrices[m + 5] * py + matrices[m + 6] * pz + matrices[m + 7]);
    sz += weight * (matrices[m + 8] * px + matrices[m + 9] * py + matrices[m + 10] * pz + matrices[m + 11]);
  }
  out[o] = sx;
  out[o + 1] = sy;
  out[o + 2] = sz;
}

/**
 * Per-bone transforms for DQS. The deform matrix of each bone is split as D = M · E: first E, what D holds beyond a
 * rotation and a translation, acting on the bind pose; then the rigid motion M.
 */
export interface BoneDualQuaternions {
  count: number;
  /** M as a unit dual quaternion q₀ + ε·qε, 8 per bone: q₀ [w, x, y, z], then qε [w, x, y, z] */
  rigid: Float64Array;
  /** E as an affine 3×4, row-major, 12 per bone; the identity for a bone that is exactly rigid */
  stretch: Float64Array;
}

/**
 * The per-bone transforms from rest and posed armature-space bone matrices (16 per bone each).
 *
 * M turns by the rotation nearest to D's 3×3 block and carries the joint (the origin h of the rest matrix) to where D
 * carries it. With D x = A x + d and A = R·S this makes E x = h + S (x − h): a stretch about the bone's own joint,
 * which is the local scale of the paper's first phase (section 4.2: rest · S · rest⁻¹). The joint is the natural
 * centre, because any fixed one, such as the armature origin, would make the skin of a scaled or noisy bone depend on
 * where that origin happens to be; this split moves with the rig.
 *
 * E is computed as M⁻¹ · D with the M that is stored, not from S. M · E = D therefore holds to rounding whatever the
 * rotation is, and nothing in D is lost.
 */
export function boneDualQuaternions(rig: SkinRig, pose: ArrayLike<number>): BoneDualQuaternions {
  const D = deformMatrices(rig, pose);
  const count = rig.bones.length;
  const bones: BoneDualQuaternions = { count, rigid: new Float64Array(count * 8), stretch: new Float64Array(count * 12) };
  const R = new Float64Array(9);
  const joint = new Float64Array(3);
  const t = new Float64Array(3);
  for (let b = 0; b < count; b++) {
    const d = D.subarray(b * 16, b * 16 + 16);
    const [w, x, y, z] = nearestRotationQuat(d);
    rotation3FromQuat(w, x, y, z, R);

    // Translation of M: t = D h − R h.
    const hx = rig.rest[b * 16 + 3];
    const hy = rig.rest[b * 16 + 7];
    const hz = rig.rest[b * 16 + 11];
    transformPoint(d, hx, hy, hz, joint);
    for (let r = 0; r < 3; r++) t[r] = joint[r] - (R[r * 3] * hx + R[r * 3 + 1] * hy + R[r * 3 + 2] * hz);

    // Unit dual quaternion of "rotate by q₀, then translate by t": q₀ + ε·½·t·q₀, t a pure quaternion ([K] eq. 25).
    const [tx, ty, tz] = t;
    bones.rigid.set([w, x, y, z, -(tx * x + ty * y + tz * z) / 2, (tx * w + ty * z - tz * y) / 2, (ty * w + tz * x - tx * z) / 2, (tz * w + tx * y - ty * x) / 2], b * 8);

    // E = M⁻¹ · D = [Rᵀ A | Rᵀ (d − t)].
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let k = 0; k < 3; k++) sum += R[k * 3 + r] * (c < 3 ? d[k * 4 + c] : d[k * 4 + 3] - t[k]);
        bones.stretch[b * 12 + r * 4 + c] = sum;
      }
  }
  return bones;
}

/**
 * b̂ = Σ ± wᵢ q̂ᵢ, the sum of [K] equation 11, not normalised (8 numbers in `out`).
 *
 * q̂ and −q̂ are the same motion but blend differently, so each influence takes the sign that makes the dot product of
 * its q₀ with a pivot's non-negative ([K] section 4.1, algorithm 2). The proof of the paper's lemma 5 holds for any
 * pivot: if signs exist that suit every pair, these are such signs. The pivot here is the influence with the largest
 * weight (of equals, the bone with the lowest index), not the first slot, so the order of the slots does not matter, and
 * where no signs suit every pair the bone that matters most decides. |b₀| cannot vanish either: b₀ · q₀(pivot) is at least the pivot's weight.
 */
function blendRigid(bones: BoneDualQuaternions, inf: Influences, out: Float64Array): void {
  const { rigid } = bones;
  const p = inf.bone[inf.dominant] * 8;
  out.fill(0);
  for (let i = 0; i < inf.count; i++) {
    const q = inf.bone[i] * 8;
    const dot = rigid[p] * rigid[q] + rigid[p + 1] * rigid[q + 1] + rigid[p + 2] * rigid[q + 2] + rigid[p + 3] * rigid[q + 3];
    const weight = dot < 0 ? -inf.weight[i] : inf.weight[i];
    for (let k = 0; k < 8; k++) out[k] += weight * rigid[q + k];
  }
}

/**
 * Dual quaternion skinning in two phases: the blended stretch, then the blended rigid motion. A bone that is rigid moves
 * its vertices rigidly, and a vertex with one influence lands where that bone's D puts it, scale, shear and float32
 * noise included.
 */
export function skinDualQuaternion(positions: ArrayLike<number>, w: SkinWeights, bones: BoneDualQuaternions): Float64Array {
  const out = Float64Array.from(positions);
  const vertexCount = positions.length / 3;
  checkWeights(w, vertexCount);
  const inf = newInfluences(w.stride);
  const blended = new Float64Array(8);
  const x = new Float64Array(3);
  for (let v = 0; v < vertexCount; v++) {
    readInfluences(w, v, bones.count, inf);
    if (inf.count === 0) continue;
    blendAffine(bones.stretch, 12, inf, positions, v * 3, x, 0);
    blendRigid(bones, inf, blended);
    moveRigid(blended, x, out, v * 3);
  }
  return out;
}

/**
 * Move a point by the rigid motion of b̂ / ‖b̂‖ for a dual quaternion b̂ = b₀ + ε·bε that is not normalised.
 *
 * With b₀ = a + r and bε = e + s (scalar and vector parts) and n² = |b₀|²:
 *   rotation     x + (2/n²) · r × (r × x + a x)                 ([K] lemma 4)
 *   translation  (2/n²) · vec(bε b₀*) = (2/n²) · (a s − e r + r × s)
 * Dividing by the dual norm only changes the scalar part of bε b₀*, which a translation does not use ([K] section 4).
 */
function moveRigid(b: Float64Array, x: Float64Array, out: Float64Array, o: number): void {
  // Indexed rather than destructured: this runs once per vertex, and destructuring a typed array goes through an iterator.
  const a = b[0];
  const rx = b[1];
  const ry = b[2];
  const rz = b[3];
  const e = b[4];
  const sx = b[5];
  const sy = b[6];
  const sz = b[7];
  const px = x[0];
  const py = x[1];
  const pz = x[2];
  const k = 2 / (a * a + rx * rx + ry * ry + rz * rz);
  // r × u + (a s − e r) with u = r × x + a x + s gathers both lines under one cross product.
  const ux = ry * pz - rz * py + a * px + sx;
  const uy = rz * px - rx * pz + a * py + sy;
  const uz = rx * py - ry * px + a * pz + sz;
  out[o] = px + k * (ry * uz - rz * uy + a * sx - e * rx);
  out[o + 1] = py + k * (rz * ux - rx * uz + a * sy - e * ry);
  out[o + 2] = pz + k * (rx * uy - ry * ux + a * sz - e * rz);
}

/**
 * Per-vertex rotation of the skinning, row-major 3×3 (9 per vertex): that of the blended dual quaternion, without the
 * stretch of the first phase. The identity for a vertex without a meaningful influence.
 */
export function vertexRotations(w: SkinWeights, bones: BoneDualQuaternions, vertexCount: number): Float64Array {
  checkWeights(w, vertexCount);
  const out = new Float64Array(vertexCount * 9);
  const inf = newInfluences(w.stride);
  const b = new Float64Array(8);
  for (let v = 0; v < vertexCount; v++) {
    readInfluences(w, v, bones.count, inf);
    if (inf.count === 0) out[v * 9] = out[v * 9 + 4] = out[v * 9 + 8] = 1;
    else {
      blendRigid(bones, inf, b);
      rotation3FromQuat(b[0], b[1], b[2], b[3], out, v * 9);
    }
  }
  return out;
}

/**
 * Hybrid: per vertex, (1 − αᵥ) · LBS + αᵥ · DQS. α = 1 everywhere is DQS, α = 0 is LBS. The blend is of positions,
 * so it is continuous in α and in the pose.
 */
export function skinHybrid(lbs: Float64Array, dqs: Float64Array, alpha: ArrayLike<number>): Float64Array {
  const out = new Float64Array(lbs.length);
  const nv = lbs.length / 3;
  for (let v = 0; v < nv; v++) {
    const a = alpha[v];
    for (let k = 0; k < 3; k++) out[v * 3 + k] = (1 - a) * lbs[v * 3 + k] + a * dqs[v * 3 + k];
  }
  return out;
}

/** Skin with one mode from rest and posed bone matrices. `alpha` is required for 'hybrid'. */
export function skin(mode: SkinningMode, rig: SkinRig, pose: ArrayLike<number>, positions: ArrayLike<number>, w: SkinWeights, alpha?: ArrayLike<number>): Float64Array {
  const D = deformMatrices(rig, pose);
  if (mode === 'linear') return skinLinear(positions, w, D);
  const dqs = skinDualQuaternion(positions, w, boneDualQuaternions(rig, pose));
  if (mode === 'dual-quaternion') return dqs;
  if (!alpha) throw new Error('hybrid skinning needs a per-vertex alpha');
  return skinHybrid(skinLinear(positions, w, D), dqs, alpha);
}

export type { Mat4 };
