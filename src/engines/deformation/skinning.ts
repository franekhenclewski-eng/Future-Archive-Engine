/**
 * Skeletal skinning (Stage III Part III, global stage 4): linear blend (LBS), dual quaternion (DQS) and a per-vertex
 * blend of the two (hybrid). Pure and renderer-independent.
 *
 * Both reproduce Blender's armature modifier (`armature_deform.cc`) for a rig posed by rotation and translation only:
 * - LBS: x' = x + Σ wᵢ (Dᵢ x − x) / Σ wᵢ, over the bones with wᵢ > 0; a vertex whose weights sum to 1e-4 or less is
 *   not moved (Blender's `contrib > 0.0001`).
 * - DQS ("preserve volume"): each deform matrix Dᵢ = poseᵢ · restᵢ⁻¹ becomes a unit dual quaternion; they are summed
 *   with weights in the vertex's weight order, a quaternion whose dot product with the running sum is negative entering
 *   with the opposite sign (`add_weighted_dq_dq`), and the sum is normalised and applied (`mul_v3m3_dq`).
 *
 * Bone scale and float32 shear take Blender's scale path (see boneDualQuaternions): the residual moves the vertex
 * itself and is then dropped, so DQS output equals Blender's to float precision, scaled bones included.
 */
import { invert4, mat4FromQuat, mul4, orthogonalizeKeepY, quatFromMat4Blender, type Mat4 } from './math.js';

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

/** Linear blend skinning of `positions` (armature space, 3 per vertex). */
export function skinLinear(positions: ArrayLike<number>, w: SkinWeights, D: Float64Array): Float64Array {
  const nv = positions.length / 3;
  const out = new Float64Array(positions.length);
  for (let v = 0; v < nv; v++) {
    const x = positions[v * 3],
      y = positions[v * 3 + 1],
      z = positions[v * 3 + 2];
    let ax = 0,
      ay = 0,
      az = 0,
      sum = 0;
    for (let k = 0; k < w.stride; k++) {
      const b = w.index[v * w.stride + k];
      const wt = w.value[v * w.stride + k];
      if (b < 0 || !(wt > 0)) continue;
      const m = b * 16;
      ax += wt * (D[m] * x + D[m + 1] * y + D[m + 2] * z + D[m + 3] - x);
      ay += wt * (D[m + 4] * x + D[m + 5] * y + D[m + 6] * z + D[m + 7] - y);
      az += wt * (D[m + 8] * x + D[m + 9] * y + D[m + 10] * z + D[m + 11] - z);
      sum += wt;
    }
    if (sum > 1e-4) {
      out[v * 3] = x + ax / sum;
      out[v * 3 + 1] = y + ay / sum;
      out[v * 3 + 2] = z + az / sum;
    } else {
      out[v * 3] = x;
      out[v * 3 + 1] = y;
      out[v * 3 + 2] = z;
    }
  }
  return out;
}

/**
 * Per-bone dual quaternions as Blender's armature modifier builds them (`mat4_to_dquat`), 8 numbers per bone (real
 * [w, x, y, z] then dual [w, x, y, z]), plus the residual "scale" matrix of bones that take Blender's scale path.
 *
 * Blender takes the scale path when the deform matrix's 3×3 block is not orthonormal to 1e-5 (dot products of its
 * columns), has a negative determinant, or the posed bone's column lengths are off 1 by more than 1e-4 (in length of
 * the deviation vector). Float32 rounding alone makes most deform matrices of a posed rig fail the first test, so this
 * path is the ordinary one, not an exception. On it the posed bone matrix P = D · rest is split into a rotation R₀
 * (P with its Y axis kept and the other two re-orthogonalised, then made a quaternion) and a residual S = R₀⁻¹ · P; the
 * quaternion is taken from R = R₀ · rest⁻¹ and the residual becomes `scale` = rest · S · rest⁻¹ in armature space.
 */
export interface BoneDualQuaternions {
  dq: Float64Array;
  /** 16 per bone, row-major; meaningful only where `scaled[b]` is 1 */
  scale: Float64Array;
  scaled: Uint8Array;
}

function columnDot(m: ArrayLike<number>, a: number, b: number): number {
  return m[a] * m[b] + m[4 + a] * m[4 + b] + m[8 + a] * m[8 + b];
}

function isOrthonormal3(m: ArrayLike<number>): boolean {
  for (let i = 0; i < 3; i++) for (let j = 0; j < i; j++) if (Math.abs(columnDot(m, i, j)) > 1e-5) return false;
  for (let i = 0; i < 3; i++) if (Math.abs(columnDot(m, i, i) - 1) > 1e-5) return false;
  return true;
}

function det4(m: ArrayLike<number>): number {
  const a = m;
  const s0 = a[0] * a[5] - a[4] * a[1],
    s1 = a[0] * a[6] - a[4] * a[2],
    s2 = a[0] * a[7] - a[4] * a[3],
    s3 = a[1] * a[6] - a[5] * a[2],
    s4 = a[1] * a[7] - a[5] * a[3],
    s5 = a[2] * a[7] - a[6] * a[3];
  const c5 = a[10] * a[15] - a[14] * a[11],
    c4 = a[9] * a[15] - a[13] * a[11],
    c3 = a[9] * a[14] - a[13] * a[10],
    c2 = a[8] * a[15] - a[12] * a[11],
    c1 = a[8] * a[14] - a[12] * a[10],
    c0 = a[8] * a[13] - a[12] * a[9];
  return s0 * c5 - s1 * c4 + s2 * c3 + s3 * c2 - s4 * c1 + s5 * c0;
}

function writeDual(out: Float64Array, o: number, q: readonly number[], tx: number, ty: number, tz: number): void {
  out[o] = q[0];
  out[o + 1] = q[1];
  out[o + 2] = q[2];
  out[o + 3] = q[3];
  // dual part: ½ (0, t) q
  out[o + 4] = -0.5 * (tx * q[1] + ty * q[2] + tz * q[3]);
  out[o + 5] = 0.5 * (tx * q[0] + ty * q[3] - tz * q[2]);
  out[o + 6] = 0.5 * (-tx * q[3] + ty * q[0] + tz * q[1]);
  out[o + 7] = 0.5 * (tx * q[2] - ty * q[1] + tz * q[0]);
}

/** Dual quaternions of every bone from rest and posed armature-space bone matrices (16 per bone each). */
export function boneDualQuaternions(rig: SkinRig, pose: ArrayLike<number>): BoneDualQuaternions {
  const n = rig.bones.length;
  if (pose.length !== n * 16) throw new Error(`boneDualQuaternions: ${pose.length / 16} pose matrices for ${n} bones`);
  const dq = new Float64Array(n * 8);
  const scale = new Float64Array(n * 16);
  const scaled = new Uint8Array(n);
  for (let b = 0; b < n; b++) {
    const rest = rig.rest.subarray(b * 16, b * 16 + 16);
    const restInv = invert4(rest);
    const D = mul4(Array.prototype.slice.call(pose, b * 16, b * 16 + 16), restInv);
    const P = mul4(D, rest);
    let dev2 = 0;
    for (let c = 0; c < 3; c++) dev2 += (Math.sqrt(columnDot(P, c, c)) - 1) ** 2;
    let R: Mat4 = D;
    if (!isOrthonormal3(D) || det4(D) < 0 || dev2 > 1e-8) {
      const R0 = mat4FromQuat(quatFromMat4Blender(orthogonalizeKeepY(P)));
      R0[3] = P[3];
      R0[7] = P[7];
      R0[11] = P[11];
      R = mul4(R0, restInv);
      const S = mul4(invert4(R0), P);
      scale.set(mul4(mul4(rest, S), restInv), b * 16);
      scaled[b] = 1;
    }
    writeDual(dq, b * 8, quatFromMat4Blender(R), R[3], R[7], R[11]);
  }
  return { dq, scale, scaled };
}

/**
 * Dual quaternion skinning (Blender's "preserve volume"), from boneDualQuaternions(). A bone on the scale path enters
 * with the translation its residual matrix gives the vertex itself (`add_weighted_dq_dq_pivot`), and the residual is
 * then dropped, as in Blender's ordinary (non-crazyspace) evaluation.
 */
export function skinDualQuaternion(positions: ArrayLike<number>, w: SkinWeights, bones: BoneDualQuaternions): Float64Array {
  const { dq, scale, scaled } = bones;
  const nv = positions.length / 3;
  const out = new Float64Array(positions.length);
  for (let v = 0; v < nv; v++) {
    const x = positions[v * 3],
      y = positions[v * 3 + 1],
      z = positions[v * 3 + 2];
    let w0 = 0,
      x0 = 0,
      y0 = 0,
      z0 = 0,
      we = 0,
      xe = 0,
      ye = 0,
      ze = 0,
      sum = 0;
    for (let k = 0; k < w.stride; k++) {
      const b = w.index[v * w.stride + k];
      let wt = w.value[v * w.stride + k];
      if (b < 0 || !(wt > 0)) continue;
      sum += wt;
      const o = b * 8;
      const qw = dq[o],
        qx = dq[o + 1],
        qy = dq[o + 2],
        qz = dq[o + 3];
      let ew = dq[o + 4],
        ex = dq[o + 5],
        ey = dq[o + 6],
        ez = dq[o + 7];
      if (scaled[b]) {
        const m = b * 16;
        const dx = scale[m] * x + scale[m + 1] * y + scale[m + 2] * z + scale[m + 3] - x;
        const dy = scale[m + 4] * x + scale[m + 5] * y + scale[m + 6] * z + scale[m + 7] - y;
        const dz = scale[m + 8] * x + scale[m + 9] * y + scale[m + 10] * z + scale[m + 11] - z;
        // + ½ q (0, d): the residual's displacement of this vertex, applied before the rotation
        ew -= 0.5 * (qx * dx + qy * dy + qz * dz);
        ex += 0.5 * (qw * dx + qy * dz - qz * dy);
        ey += 0.5 * (qw * dy + qz * dx - qx * dz);
        ez += 0.5 * (qw * dz + qx * dy - qy * dx);
      }
      if (qw * w0 + qx * x0 + qy * y0 + qz * z0 < 0) wt = -wt;
      w0 += wt * qw;
      x0 += wt * qx;
      y0 += wt * qy;
      z0 += wt * qz;
      we += wt * ew;
      xe += wt * ex;
      ye += wt * ey;
      ze += wt * ez;
    }
    const len2 = w0 * w0 + x0 * x0 + y0 * y0 + z0 * z0;
    if (!(sum > 1e-4) || !(len2 > 0)) {
      out[v * 3] = x;
      out[v * 3 + 1] = y;
      out[v * 3 + 2] = z;
      continue;
    }
    // rotation from the unnormalised real part over |q|² (mul_v3m3_dq); Blender first divides the sum by the total
    // weight, a factor that cancels between numerator and |q|²
    const r00 = w0 * w0 + x0 * x0 - y0 * y0 - z0 * z0,
      r01 = 2 * (x0 * y0 - w0 * z0),
      r02 = 2 * (x0 * z0 + w0 * y0),
      r10 = 2 * (x0 * y0 + w0 * z0),
      r11 = w0 * w0 + y0 * y0 - x0 * x0 - z0 * z0,
      r12 = 2 * (y0 * z0 - w0 * x0),
      r20 = 2 * (x0 * z0 - w0 * y0),
      r21 = 2 * (y0 * z0 + w0 * x0),
      r22 = w0 * w0 + z0 * z0 - x0 * x0 - y0 * y0;
    // translation 2 · (qe · q̄), vector part
    const tx = 2 * (-we * x0 + xe * w0 - ye * z0 + ze * y0),
      ty = 2 * (-we * y0 + xe * z0 + ye * w0 - ze * x0),
      tz = 2 * (-we * z0 - xe * y0 + ye * x0 + ze * w0);
    out[v * 3] = (r00 * x + r01 * y + r02 * z + tx) / len2;
    out[v * 3 + 1] = (r10 * x + r11 * y + r12 * z + ty) / len2;
    out[v * 3 + 2] = (r20 * x + r21 * y + r22 * z + tz) / len2;
  }
  return out;
}

/**
 * Per-vertex rotation of the skinning, row-major 3×3 (9 per vertex): the rotation of the vertex's blended dual
 * quaternion (its normalised real part). It is the rotation DQS applies to that vertex, and the frame in which a
 * rest-space offset of the vertex moves with the pose; identity for a vertex with no weights, or with weights summing to
 * at most 1e-4, which skinDualQuaternion leaves at its bind position.
 */
export function vertexRotations(w: SkinWeights, bones: BoneDualQuaternions, vertexCount: number): Float64Array {
  const { dq } = bones;
  const out = new Float64Array(vertexCount * 9);
  for (let v = 0; v < vertexCount; v++) {
    let w0 = 0,
      x0 = 0,
      y0 = 0,
      z0 = 0,
      sum = 0;
    for (let k = 0; k < w.stride; k++) {
      const b = w.index[v * w.stride + k];
      let wt = w.value[v * w.stride + k];
      if (b < 0 || !(wt > 0)) continue;
      sum += wt;
      const o = b * 8;
      if (dq[o] * w0 + dq[o + 1] * x0 + dq[o + 2] * y0 + dq[o + 3] * z0 < 0) wt = -wt;
      w0 += wt * dq[o];
      x0 += wt * dq[o + 1];
      y0 += wt * dq[o + 2];
      z0 += wt * dq[o + 3];
    }
    const l = Math.hypot(w0, x0, y0, z0);
    const r = v * 9;
    // the same condition as skinDualQuaternion's: a vertex it does not move keeps its offsets unrotated
    if (!(sum > 1e-4) || !(l > 0)) {
      out[r] = out[r + 4] = out[r + 8] = 1;
      continue;
    }
    const a = w0 / l,
      x = x0 / l,
      y = y0 / l,
      z = z0 / l;
    out[r] = 1 - 2 * (y * y + z * z);
    out[r + 1] = 2 * (x * y - a * z);
    out[r + 2] = 2 * (x * z + a * y);
    out[r + 3] = 2 * (x * y + a * z);
    out[r + 4] = 1 - 2 * (x * x + z * z);
    out[r + 5] = 2 * (y * z - a * x);
    out[r + 6] = 2 * (x * z - a * y);
    out[r + 7] = 2 * (y * z + a * x);
    out[r + 8] = 1 - 2 * (x * x + y * y);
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
