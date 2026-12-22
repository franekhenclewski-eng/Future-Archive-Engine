/**
 * Small linear-algebra helpers for the deformation engine (Stage III Part III, global stage 4). Matrices are 4×4,
 * row-major, in a flat array of 16 (`m[r * 4 + c]`), the layout `numpy.array(mathutils.Matrix)` produces: the
 * translation is in the last column. Quaternions are [w, x, y, z]. Everything is float64.
 */

export type Mat4 = Float64Array;
export type Quat = [number, number, number, number];

export function mat4(values?: ArrayLike<number>): Mat4 {
  const m = new Float64Array(16);
  if (values) m.set(values);
  else m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

/** a · b */
export function mul4(a: ArrayLike<number>, b: ArrayLike<number>, out: Mat4 = new Float64Array(16)): Mat4 {
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[r * 4 + k] * b[k * 4 + c];
      out[r * 4 + c] = s;
    }
  return out;
}

/** Inverse of a rigid or affine 4×4 (general inverse by cofactors; throws on a singular matrix). */
export function invert4(m: ArrayLike<number>): Mat4 {
  const a = Array.from(m);
  const inv = new Float64Array(16);
  inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10];
  inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10];
  inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9];
  inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9];
  inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10];
  inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10];
  inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9];
  inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9];
  inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6];
  inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6];
  inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5];
  inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5];
  inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6];
  inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6];
  inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5];
  inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5];
  const det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-300) throw new Error('invert4: singular matrix');
  for (let i = 0; i < 16; i++) inv[i] /= det;
  return inv;
}

/** Rotation part of a 4×4 as a unit quaternion [w, x, y, z] (Shepperd's method; the 3×3 block is assumed orthonormal). */
export function quatFromMat4(m: ArrayLike<number>): Quat {
  const m00 = m[0],
    m01 = m[1],
    m02 = m[2],
    m10 = m[4],
    m11 = m[5],
    m12 = m[6],
    m20 = m[8],
    m21 = m[9],
    m22 = m[10];
  const tr = m00 + m11 + m22;
  let w: number, x: number, y: number, z: number;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const l = Math.hypot(w, x, y, z) || 1;
  return [w / l, x / l, y / l, z / l];
}

/**
 * Quaternion [w, x, y, z] of a 4×4's 3×3 block the way Blender's armature modifier extracts it (`mat4_to_quat`), so
 * that the engine's dual quaternion skinning matches Blender's to float precision.
 *
 * Provenance. The four cases, their tests on the diagonal and their terms are Mike Day's published method, as quoted
 * at https://math.stackexchange.com/a/3183435. The rest follows `mat4_to_quat` and the functions it calls in
 * Blender 5.0's source step for step: columns normalised (not orthogonalised), the identity for a non-finite
 * determinant, a negative determinant negated, the sign that keeps w non-negative, the order of the operations and
 * their operands, and a renormalisation only when |q|² is off 1 by 6e-4 or more. For a slightly non-orthogonal block
 * (float32 rounding) the result is therefore the same not-quite-unit quaternion Blender gets. So this is not an
 * independent implementation of the published method.
 */
export function quatFromMat4Blender(m: ArrayLike<number>): Quat {
  // a[i][j] = column i, row j (Blender's float[3][3] layout), from the row-major 4×4
  const a = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const l = Math.hypot(m[c], m[4 + c], m[8 + c]);
    const k = l > 0 ? 1 / l : 0;
    a[c * 3] = m[c] * k;
    a[c * 3 + 1] = m[4 + c] * k;
    a[c * 3 + 2] = m[8 + c] * k;
  }
  const det = a[0] * (a[4] * a[8] - a[5] * a[7]) - a[3] * (a[1] * a[8] - a[2] * a[7]) + a[6] * (a[1] * a[5] - a[2] * a[4]);
  if (!Number.isFinite(det)) a.splice(0, 9, 1, 0, 0, 0, 1, 0, 0, 0, 1);
  else if (det < 0) for (let i = 0; i < 9; i++) a[i] = -a[i];
  const A = (i: number, j: number): number => a[i * 3 + j];
  let w = 0,
    x = 0,
    y = 0,
    z = 0;
  if (A(2, 2) < 0) {
    if (A(0, 0) > A(1, 1)) {
      let s = 2 * Math.sqrt(1 + A(0, 0) - A(1, 1) - A(2, 2));
      if (A(1, 2) < A(2, 1)) s = -s;
      x = 0.25 * s;
      s = 1 / s;
      w = (A(1, 2) - A(2, 1)) * s;
      y = (A(0, 1) + A(1, 0)) * s;
      z = (A(2, 0) + A(0, 2)) * s;
    } else {
      let s = 2 * Math.sqrt(1 - A(0, 0) + A(1, 1) - A(2, 2));
      if (A(2, 0) < A(0, 2)) s = -s;
      y = 0.25 * s;
      s = 1 / s;
      w = (A(2, 0) - A(0, 2)) * s;
      x = (A(0, 1) + A(1, 0)) * s;
      z = (A(1, 2) + A(2, 1)) * s;
    }
  } else if (A(0, 0) < -A(1, 1)) {
    let s = 2 * Math.sqrt(1 - A(0, 0) - A(1, 1) + A(2, 2));
    if (A(0, 1) < A(1, 0)) s = -s;
    z = 0.25 * s;
    s = 1 / s;
    w = (A(0, 1) - A(1, 0)) * s;
    x = (A(2, 0) + A(0, 2)) * s;
    y = (A(1, 2) + A(2, 1)) * s;
  } else {
    let s = 2 * Math.sqrt(1 + A(0, 0) + A(1, 1) + A(2, 2));
    w = 0.25 * s;
    s = 1 / s;
    x = (A(1, 2) - A(2, 1)) * s;
    y = (A(2, 0) - A(0, 2)) * s;
    z = (A(0, 1) - A(1, 0)) * s;
  }
  const l2 = w * w + x * x + y * y + z * z;
  if (Math.abs(l2 - 1) >= 6e-4) {
    const l = Math.sqrt(l2) || 1;
    return [w / l, x / l, y / l, z / l];
  }
  return [w, x, y, z];
}

/** Rotation matrix (row-major 4×4, translation 0) of a unit quaternion [w, x, y, z]. */
export function mat4FromQuat(q: Quat): Mat4 {
  const [w, x, y, z] = q;
  return mat4([
    1 - 2 * (y * y + z * z),
    2 * (x * y - w * z),
    2 * (x * z + w * y),
    0,
    2 * (x * y + w * z),
    1 - 2 * (x * x + z * z),
    2 * (y * z - w * x),
    0,
    2 * (x * z - w * y),
    2 * (y * z + w * x),
    1 - 2 * (x * x + y * y),
    0,
    0,
    0,
    0,
    1,
  ]);
}

/**
 * Orthogonalise a 4×4's 3×3 block keeping the direction of the Y column (a bone's axis), each column keeping its
 * length: Z = normalise(X × Y), X = Y × Z (Blender's `orthogonalize_m4(m, 1)` for the non-degenerate case).
 */
export function orthogonalizeKeepY(m: ArrayLike<number>): Mat4 {
  const out = mat4(m);
  const col = (c: number): number[] => [out[c], out[4 + c], out[8 + c]];
  const len = (v: number[]): number => Math.hypot(v[0], v[1], v[2]);
  const cross = (a: number[], b: number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const size = [len(col(0)), len(col(1)), len(col(2))];
  const yl = size[1] || 1;
  const Y = col(1).map((v) => v / yl);
  let X = col(0);
  let Z: number[];
  const unit = (v: number[]): number[] => {
    const l = len(v) || 1;
    return v.map((e) => e / l);
  };
  if (X[0] * Y[0] + X[1] * Y[1] + X[2] * Y[2] < 1) {
    Z = unit(cross(X, Y));
    X = cross(Y, Z);
  } else {
    Z = col(2);
    if (Z[0] * Y[0] + Z[1] * Y[1] + Z[2] * Y[2] < 1) {
      X = unit(cross(Y, Z));
      Z = cross(X, Y);
    } else {
      X = unit(cross(Y, [Y[1], Y[2], Y[0]]));
      Z = cross(X, Y);
    }
  }
  const cols = [X, Y, Z];
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) out[r * 4 + c] = cols[c][r] * size[c];
  return out;
}

/** Apply a 4×4 to a point. */
export function transformPoint(m: ArrayLike<number>, x: number, y: number, z: number, out: number[] | Float64Array, o = 0): void {
  out[o] = m[0] * x + m[1] * y + m[2] * z + m[3];
  out[o + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
  out[o + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
}

/** Columns of the 3×3 block normalised (mathutils `Matrix.to_3x3().normalized()`), row-major 9. */
export function rotation3Normalized(m: ArrayLike<number>): Float64Array {
  const r = new Float64Array(9);
  for (let c = 0; c < 3; c++) {
    const l = Math.hypot(m[c], m[4 + c], m[8 + c]) || 1;
    r[c] = m[c] / l;
    r[3 + c] = m[4 + c] / l;
    r[6 + c] = m[8 + c] / l;
  }
  return r;
}
