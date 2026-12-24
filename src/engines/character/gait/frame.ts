/**
 * y-up frame helpers of the locomotion plan (spec world: heading h faces (sin h, 0, cos h), left is (cos h, 0, −sin h)).
 * Motion's stance.ts helpers are z-up and Skeleton-bound, so the plan has its own.
 *
 * Sole frame: origin = the ankle joint projected onto the sole plane at rest; +z forward, +y up, +x left. A point of
 * the foot is an [z, y] pair. Pitch θ > 0 = toes up.
 */
import { qMul } from '../../../core/math.js';
import type { Quat, V3 } from './types.js';

export const DEG = Math.PI / 180;

export const fwd = (h: number): V3 => [Math.sin(h), 0, Math.cos(h)];
export const leftOf = (h: number): V3 => [Math.cos(h), 0, -Math.sin(h)];

/** Wrap an angle to (−π, π]. */
export function wrap(a: number): number {
  let d = a % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

/** The angle equal to `a` modulo 2π that is nearest to `ref` (unwrapping). */
export function unwrapNear(a: number, ref: number): number {
  return ref + wrap(a - ref);
}

export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
/**
 * From 0 to 1 with a steady middle: the speed rises over the first share `start` of the way in time and falls over the last
 * share `stop`, with no jump of speed or acceleration.
 */
export function glide(u: number, start: number, stop: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const eased = (x: number, r: number) => (x >= r ? x - r / 2 : r * ((x / r) ** 3 - (x / r) ** 4 / 2));
  const whole = 1 - (start + stop) / 2;
  return u <= 1 - stop ? eased(u, start) / whole : 1 - eased(1 - u, stop) / whole;
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Quintic smootherstep on [0, 1]: zero velocity and acceleration at both ends. */
export function smoother(u: number): number {
  const x = clamp(u, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/** C1 soft maximum of a and b with width k ≥ 0 (k = 0: the plain maximum). Always ≥ max(a, b). */
export function softMax(a: number, b: number, k: number): number {
  return (a + b + Math.sqrt((a - b) * (a - b) + k * k)) / 2;
}

/**
 * Quaternion product a·b for the plan's [x, y, z, w] quaternions: core/math.ts qMul (the one product, [w, x, y, z]) with
 * the components reordered; the same terms in the same order, so the result is bit-identical to a direct xyzw product.
 */
export function qMulXyzw(a: Quat, b: Quat): Quat {
  const [w, x, y, z] = qMul([a[3], a[0], a[1], a[2]], [b[3], b[0], b[1], b[2]]);
  return [x, y, z, w];
}

/** Yaw quaternion (about +y). */
export function qYaw(h: number): Quat {
  return [0, Math.sin(h / 2), 0, Math.cos(h / 2)];
}

/** Pitch quaternion: θ > 0 lifts the toes (+z toward +y), a rotation of −θ about the sole frame's +x (left) axis. */
export function qPitch(theta: number): Quat {
  return [Math.sin(-theta / 2), 0, 0, Math.cos(theta / 2)];
}

/** Rotate v by the unit quaternion q ([x, y, z, w]). */
export function qRotate(q: Quat, v: V3): V3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** World orientation of a sole frame with yaw h and pitch θ. */
export function soleQuat(h: number, theta: number): Quat {
  return qMulXyzw(qYaw(h), qPitch(theta));
}

/** Roll quaternion: φ > 0 lifts the left side (+x toward +y), a rotation of φ about the sole frame's +z (forward) axis. */
export function qRoll(phi: number): Quat {
  return [0, 0, Math.sin(phi / 2), Math.cos(phi / 2)];
}

/** Where a foot stands: its sole-frame origin, yaw and, on open ground, the tilt of the plane it lies in (types.ts Footprint). */
export type Print = { origin: V3; yaw: number; tilt?: readonly [number, number] };

/** World orientation of a foot on a print, pitched by θ about its own lateral axis. The yaw stays that of its forward axis. */
export function printQuat(p: Print, theta: number): Quat {
  if (!p.tilt) return soleQuat(p.yaw, theta);
  return qMulXyzw(qMulXyzw(soleQuat(p.yaw, p.tilt[0]), qRoll(p.tilt[1])), qPitch(theta));
}

/**
 * The way a foot points on the level, from the orientation of its sole: square to the hinge about which its heel rises, so it does
 * not turn as the heel rises, and is the yaw of the print (to 0.6° where a foot stands on ground tilted both ways). The long axis
 * of the sole does turn there: by 11° at a tilt of 8° sideways and a pitch of 55°.
 */
export function soleYaw(q: Quat): number {
  const left = qRotate(q, [1, 0, 0]);
  return Math.atan2(-left[2], left[0]);
}

/** World position of the point (forward f, up u, left x) of a print's own frame. */
export function onPrint(p: Print, f: number, u: number, x = 0): V3 {
  return p.tilt ? add3(p.origin, qRotate(printQuat(p, 0), [x, u, f])) : worldOf(p.origin, p.yaw, f, u, x);
}

/** Height of the plane of a print under or over a place of the ground. */
export function printHeight(p: Print, x: number, z: number): number {
  if (!p.tilt) return p.origin[1];
  const [F, Lv] = [fwd(p.yaw), leftOf(p.yaw)];
  const [dx, dz] = [x - p.origin[0], z - p.origin[2]];
  return p.origin[1] + (dx * F[0] + dz * F[2]) * Math.tan(p.tilt[0]) + ((dx * Lv[0] + dz * Lv[2]) * Math.tan(p.tilt[1])) / Math.cos(p.tilt[0]);
}

/** A sagittal point (z, y) of a frame pitched by θ, in the yawed frame's (forward, up) coordinates. */
export function pitchPoint(z: number, y: number, theta: number): [number, number] {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [z * c - y * s, z * s + y * c];
}

/**
 * The sole frame origin (forward, up) after rotating the foot by θ about the lateral line through the sole-frame point
 * `pivot` (which stays fixed).
 */
export function originAboutPivot(pivot: [number, number], theta: number): [number, number] {
  const [rz, ry] = pitchPoint(-pivot[0], -pivot[1], theta);
  return [pivot[0] + rz, pivot[1] + ry];
}

/** World position of the point (forward f, up u, left x) of a frame at `origin` with yaw h. */
export function worldOf(origin: V3, h: number, f: number, u: number, x = 0): V3 {
  const F = fwd(h);
  const Lv = leftOf(h);
  return [origin[0] + F[0] * f + Lv[0] * x, origin[1] + u, origin[2] + F[2] * f + Lv[2] * x];
}

export const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale3 = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dist3 = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const headingTo = (from: V3, to: V3): number => Math.atan2(to[0] - from[0], to[2] - from[2]);

/** Round to 1e-6 (micrometres, microradians): the plan's grids are stored at this precision (deterministic). */
export const r6 = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;

/**
 * Value of a grid curve at t: C1 cubic Hermite with Catmull-Rom tangents, clamped to the grid ends (held beyond).
 */
export function gridAt(t0: number, dt: number, v: readonly number[], t: number): number {
  const n = v.length;
  if (n === 0) return 0;
  const x = (t - t0) / dt;
  if (x <= 0) return v[0];
  if (x >= n - 1) return v[n - 1];
  const i = Math.floor(x);
  const u = x - i;
  const p0 = v[Math.max(0, i - 1)];
  const p1 = v[i];
  const p2 = v[i + 1];
  const p3 = v[Math.min(n - 1, i + 2)];
  const m1 = (p2 - p0) / 2;
  const m2 = (p3 - p1) / 2;
  const u2 = u * u;
  const u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p1 + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * p2 + (u3 - u2) * m2;
}

/** The fixed plan grid: 240 Hz, anchored at t = 0 (no fps input anywhere). */
export const GRID_DT = 1 / 240;
export function gridCount(horizon: number): number {
  return Math.ceil(horizon / GRID_DT - 1e-9) + 1;
}
