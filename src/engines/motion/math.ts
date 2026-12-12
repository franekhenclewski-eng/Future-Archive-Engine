/**
 * Small vector and quaternion helpers for the motion engine (Stage III Part IV). Quaternions are (w, x, y, z) like the
 * deformation engine's `Quat`; vectors are plain [x, y, z] in metres. All functions are pure and allocate their result,
 * so evaluation is deterministic and order-independent.
 */
export type V3 = [number, number, number];
export type Q = [number, number, number, number];

export const v3 = (x = 0, y = 0, z = 0): V3 => [x, y, z];
export const add = (a: readonly number[], b: readonly number[]): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: readonly number[], k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: readonly number[]): number => Math.hypot(a[0], a[1], a[2]);
export const dist = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const lerp3 = (a: readonly number[], b: readonly number[], t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export function normalize(a: readonly number[]): V3 {
  const l = length(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}
export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const smoothstep = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
/** Smootherstep (C2): zero first and second derivative at both ends. */
export const smootherstep = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};
export const DEG = Math.PI / 180;

export const qIdentity = (): Q => [1, 0, 0, 0];
export function qMul(a: Q, b: Q): Q {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}
export const qConj = (q: Q): Q => [q[0], -q[1], -q[2], -q[3]];
export function qNormalize(q: Q): Q {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}
/** Quaternion for a rotation of `angle` radians about the unit `axis`. */
export function qAxisAngle(axis: readonly number[], angle: number): Q {
  const a = normalize(axis);
  const s = Math.sin(angle / 2);
  return [Math.cos(angle / 2), a[0] * s, a[1] * s, a[2] * s];
}
export function qRotate(q: Q, v: readonly number[]): V3 {
  const [w, x, y, z] = q;
  // t = 2 q.xyz × v; v' = v + w t + q.xyz × t
  const tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}
/** Shortest-arc rotation taking unit-free direction `a` onto `b`. */
export function qFromTo(a: readonly number[], b: readonly number[]): Q {
  const u = normalize(a),
    v = normalize(b);
  const d = dot(u, v);
  if (d < -1 + 1e-12) {
    // opposite: any axis perpendicular to u
    const p = Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]);
    return qAxisAngle(p, Math.PI);
  }
  const c = cross(u, v);
  return qNormalize([1 + d, c[0], c[1], c[2]]);
}
/** Spherical linear interpolation along the shorter arc. */
export function qSlerp(a: Q, b: Q, t: number): Q {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bb = b;
  if (d < 0) {
    d = -d;
    bb = [-b[0], -b[1], -b[2], -b[3]];
  }
  if (d > 0.9995) return qNormalize([a[0] + (bb[0] - a[0]) * t, a[1] + (bb[1] - a[1]) * t, a[2] + (bb[2] - a[2]) * t, a[3] + (bb[3] - a[3]) * t]);
  const th = Math.acos(Math.min(1, d));
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s,
    wb = Math.sin(t * th) / s;
  return [a[0] * wa + bb[0] * wb, a[1] * wa + bb[1] * wb, a[2] * wa + bb[2] * wb, a[3] * wa + bb[3] * wb];
}
/** Rotation vector (axis × angle) of a unit quaternion, taking the shorter arc. */
export function qLog(q: Q): V3 {
  const w = q[0] < 0 ? -q[0] : q[0];
  const sg = q[0] < 0 ? -1 : 1;
  const s = Math.hypot(q[1], q[2], q[3]);
  if (s < 1e-12) return [0, 0, 0];
  const angle = 2 * Math.atan2(s, w);
  return [((sg * q[1]) / s) * angle, ((sg * q[2]) / s) * angle, ((sg * q[3]) / s) * angle];
}
export function qExp(v: readonly number[]): Q {
  const angle = Math.hypot(v[0], v[1], v[2]);
  if (angle < 1e-12) return [1, 0, 0, 0];
  const s = Math.sin(angle / 2) / angle;
  return [Math.cos(angle / 2), v[0] * s, v[1] * s, v[2] * s];
}
/** Angle of a rotation, radians, in [0, π]. */
export const qAngle = (q: Q): number => 2 * Math.acos(Math.min(1, Math.abs(q[0])));

/** 3×3 rotation (row-major) of a unit quaternion. */
export function qToMat3(q: Q): number[] {
  const [w, x, y, z] = q;
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y - w * z),
    2 * (x * z + w * y),
    2 * (x * y + w * z),
    1 - 2 * (x * x + z * z),
    2 * (y * z - w * x),
    2 * (x * z - w * y),
    2 * (y * z + w * x),
    1 - 2 * (x * x + y * y),
  ];
}
/** Unit quaternion of a 3×3 rotation given row-major (Shepperd's method). */
export function qFromMat3(m: readonly number[]): Q {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = m;
  const tr = m00 + m11 + m22;
  let q: Q;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [0.25 * s, (m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [(m21 - m12) / s, 0.25 * s, (m01 + m10) / s, (m02 + m20) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m02 - m20) / s, (m01 + m10) / s, 0.25 * s, (m12 + m21) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m10 - m01) / s, (m02 + m20) / s, (m12 + m21) / s, 0.25 * s];
  }
  q = qNormalize(q);
  return q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

/** A rigid transform: rotation then translation. */
export interface Xform {
  q: Q;
  t: V3;
}
export const xIdentity = (): Xform => ({ q: [1, 0, 0, 0], t: [0, 0, 0] });
export const xApply = (x: Xform, p: readonly number[]): V3 => add(qRotate(x.q, p), x.t);
export const xMul = (a: Xform, b: Xform): Xform => ({ q: qNormalize(qMul(a.q, b.q)), t: add(qRotate(a.q, b.t), a.t) });
export function xInverse(a: Xform): Xform {
  const qi = qConj(a.q);
  return { q: qi, t: scale(qRotate(qi, a.t), -1) };
}
export const xLerp = (a: Xform, b: Xform, t: number): Xform => ({ q: qSlerp(a.q, b.q, t), t: lerp3(a.t, b.t, t) });

/** 4×4 row-major matrix (as the rig export stores it) of a transform. */
export function xToMat4(x: Xform): Float64Array {
  const r = qToMat3(x.q);
  return Float64Array.from([r[0], r[1], r[2], x.t[0], r[3], r[4], r[5], x.t[1], r[6], r[7], r[8], x.t[2], 0, 0, 0, 1]);
}
/** Transform of a 4×4 row-major rigid matrix (scale removed by normalising the columns). */
export function xFromMat4(m: ArrayLike<number>, o = 0): Xform {
  const c = (j: number): V3 => normalize([m[o + j], m[o + 4 + j], m[o + 8 + j]]);
  const x = c(0),
    y = c(1),
    z = c(2);
  return { q: qFromMat3([x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]]), t: [m[o + 3], m[o + 7], m[o + 11]] };
}

/**
 * Heading (radians) of a horizontal direction in the rig's frame: Z up, rest facing −Y, the character's left at +X.
 * 0 = facing −Y; positive = a turn to the character's left (counter-clockwise seen from above, the sense of qHeading).
 */
export const headingOf = (d: readonly number[]): number => Math.atan2(d[0], -d[1]);
/** Unit horizontal direction for a heading: qHeading(h) applied to the rest facing [0, −1, 0] (inverse of headingOf). */
export const facing = (h: number): V3 => [Math.sin(h), -Math.cos(h), 0];
/** Rotation about +Z by a heading. */
export const qHeading = (h: number): Q => [Math.cos(h / 2), 0, 0, Math.sin(h / 2)];
/** Wrap an angle to (−π, π]. */
export function wrapAngle(a: number): number {
  let x = a % (2 * Math.PI);
  if (x <= -Math.PI) x += 2 * Math.PI;
  if (x > Math.PI) x -= 2 * Math.PI;
  return x;
}
