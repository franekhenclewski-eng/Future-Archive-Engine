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

/**
 * Unit eigenvector of the largest eigenvalue of a symmetric 4×4 matrix, by the cyclic Jacobi method (Jacobi 1846;
 * Golub & Van Loan, "Matrix Computations", section on Jacobi methods). `s` is overwritten.
 *
 * One step turns the basis vectors p and q by an angle θ, p' = c·p − s·q and q' = s·p + c·q, chosen so that the entry
 * between them vanishes. That entry becomes c·s·(a_pp − a_qq) + (c² − s²)·a_pq; dividing by c² gives, for t = tan θ,
 * t² + 2τt − 1 = 0 with τ = (a_qq − a_pp) / (2·a_pq). The root of smaller magnitude (|θ| ≤ 45°) makes the sweeps
 * converge, quadratically once the matrix is nearly diagonal. Repeated eigenvalues are no obstacle.
 */
function largestEigenvector4(s: Float64Array): Quat {
  const basis = mat4(); // columns: the current basis
  let norm = 0;
  for (let i = 0; i < 16; i++) norm += s[i] * s[i];
  const negligible = Math.sqrt(norm) * 2 ** -54;

  for (let sweep = 0, turned = true; turned && sweep < 32; sweep++) {
    turned = false;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 4; q++) {
        const apq = s[p * 4 + q];
        if (Math.abs(apq) <= negligible) continue;
        turned = true;
        const tau = (s[q * 5] - s[p * 5]) / (2 * apq);
        const tan = (tau < 0 ? -1 : 1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
        const cos = 1 / Math.sqrt(1 + tan * tan);
        const sin = tan * cos;
        turnColumns(s, p, q, cos, sin);
        turnRows(s, p, q, cos, sin);
        s[p * 4 + q] = s[q * 4 + p] = 0;
        turnColumns(basis, p, q, cos, sin);
      }
  }

  let top = 0;
  for (let i = 1; i < 4; i++) if (s[i * 5] > s[top * 5]) top = i;
  return [basis[top], basis[4 + top], basis[8 + top], basis[12 + top]];
}

/** Columns p, q of a 4×4 replaced by cos·p − sin·q and sin·p + cos·q. */
function turnColumns(m: Float64Array, p: number, q: number, cos: number, sin: number): void {
  for (let r = 0; r < 16; r += 4) {
    const a = m[r + p];
    const b = m[r + q];
    m[r + p] = cos * a - sin * b;
    m[r + q] = sin * a + cos * b;
  }
}

/** The same for rows p, q. */
function turnRows(m: Float64Array, p: number, q: number, cos: number, sin: number): void {
  for (let c = 0; c < 4; c++) {
    const a = m[p * 4 + c];
    const b = m[q * 4 + c];
    m[p * 4 + c] = cos * a - sin * b;
    m[q * 4 + c] = sin * a + cos * b;
  }
}

/**
 * The rotation nearest to the 3×3 block A of a 4×4, as a unit quaternion [w, x, y, z] with w ≥ 0: the rotation R that
 * minimises ‖A − R‖ in the Frobenius norm. For det A > 0 it is the orthogonal factor of the polar decomposition
 * A = R·S with S symmetric positive definite (Higham 1986, "Computing the polar decomposition"; Shoemake & Duff 1992,
 * "Matrix animation and polar decomposition"), so it does not depend on the coordinate axes.
 *
 * It is found directly as a quaternion, the eigenvector method of Horn (1987) and Bar-Itzhack (2000, "New method for
 * extracting the quaternion from a rotation matrix"). ‖A − R‖² = ‖A‖² + 3 − 2·tr(RᵀA), so R maximises tr(RᵀA). With
 * q = w + r a unit quaternion, R = (w² − |r|²)·I + 2·r·rᵀ + 2w·[r]ₓ, hence
 *
 *   tr(RᵀA) = (w² − |r|²)·tr A + 2·rᵀAr + 2w·(r·c),   c = (a₂₁ − a₁₂, a₀₂ − a₂₀, a₁₀ − a₀₁)
 *           = qᵀKq,   K = | tr A        cᵀ         |
 *                         |  c    A + Aᵀ − tr A · I |
 *
 * and the maximum over unit q is the eigenvector of the largest eigenvalue of K. For an exact rotation K = 4qqᵀ − I,
 * whose eigenvalues are 3, −1, −1, −1: the eigenvector is well separated for every angle, half turns included, and no
 * case distinction on the largest component is needed. Where the nearest rotation is not unique (a block of rank one
 * or zero) one of them is returned, always the same; a zero block gives the identity.
 */
export function nearestRotationQuat(m: ArrayLike<number>): Quat {
  const [a00, a01, a02, a10, a11, a12, a20, a21, a22] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const trace = a00 + a11 + a22;
  const cx = a21 - a12;
  const cy = a02 - a20;
  const cz = a10 - a01;
  const xy = a01 + a10;
  const xz = a02 + a20;
  const yz = a12 + a21;
  const [w, x, y, z] = largestEigenvector4(mat4([trace, cx, cy, cz, cx, 2 * a00 - trace, xy, xz, cy, xy, 2 * a11 - trace, yz, cz, xz, yz, 2 * a22 - trace]));
  // q and −q are the same rotation: the first component that is not zero is made positive.
  const lead = w || x || y || z;
  const l = Math.hypot(w, x, y, z) * (lead < 0 ? -1 : 1);
  return [w / l, x / l, y / l, z / l];
}

/**
 * Rotation matrix (row-major 3×3, written at out[o…o+8]) of a quaternion of any non-zero length: the factor 2/|q|²
 * takes the place of normalising q first.
 */
export function rotation3FromQuat(w: number, x: number, y: number, z: number, out: Float64Array, o = 0): void {
  const k = 2 / (w * w + x * x + y * y + z * z);
  out[o] = 1 - k * (y * y + z * z);
  out[o + 1] = k * (x * y - w * z);
  out[o + 2] = k * (x * z + w * y);
  out[o + 3] = k * (x * y + w * z);
  out[o + 4] = 1 - k * (x * x + z * z);
  out[o + 5] = k * (y * z - w * x);
  out[o + 6] = k * (x * z - w * y);
  out[o + 7] = k * (y * z + w * x);
  out[o + 8] = 1 - k * (x * x + y * y);
}
