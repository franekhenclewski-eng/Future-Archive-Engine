/**
 * Units and axes of the physics engine.
 *
 * Every quantity in a physics spec, result or preset is SI. Field names say the unit when it is not obvious from
 * the quantity (`arealDensityKgM2`, `youngModulusPa`); the aliases below document intent in signatures and are not
 * enforced by the compiler.
 *
 * Axes: right-handed, +Y up, metres. This is the convention of glTF and Three.js. Adapters for Z-up tools (Blender,
 * PyBullet, MuJoCo) convert at their boundary with `toZUp` / `fromZUp`; nothing inside FAE stores Z-up data.
 */
export const UNITS = {
  length: 'm',
  mass: 'kg',
  time: 's',
  angle: 'rad',
  force: 'N',
  pressure: 'Pa',
  density: 'kg/m³',
  arealDensity: 'kg/m²',
  axes: 'right-handed, +Y up',
} as const;

export type Metres = number;
export type Kilograms = number;
export type Seconds = number;
export type Radians = number;
export type Newtons = number;
export type Pascals = number;
export type KgPerM3 = number;
export type Vec3 = [number, number, number];
/** unit quaternion, scalar last (x, y, z, w) — glTF order */
export type Quat = [number, number, number, number];

/** standard gravity, m/s² (CGPM 1901) */
export const STANDARD_GRAVITY = 9.80665;

export const deg = (d: number): Radians => (d * Math.PI) / 180;
export const toDeg = (r: Radians): number => (r * 180) / Math.PI;

/** Y-up (FAE) → Z-up (Blender, PyBullet, MuJoCo): (x, y, z) → (x, −z, y) */
export const toZUp = ([x, y, z]: Vec3): Vec3 => [x, -z, y];
/** Z-up → Y-up (FAE): inverse of `toZUp` */
export const fromZUp = ([x, y, z]: Vec3): Vec3 => [x, z, -y];

/* small vector helpers used across the engine (kept local: the engine has no math dependency) */
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const dist = (a: Vec3, b: Vec3): number => length(sub(a, b));
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l > 0 ? scale(a, 1 / l) : [0, 0, 0];
};
export const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** rotate v by unit quaternion q (x, y, z, w) */
export function rotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}

/** quaternion rotating unit vector a onto unit vector b */
export function quatFromTo(a: Vec3, b: Vec3): Quat {
  const c = dot(a, b);
  if (c < -0.999999) {
    const axis = normalize(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a));
    return [axis[0], axis[1], axis[2], 0];
  }
  const v = cross(a, b);
  const s = Math.sqrt((1 + c) * 2);
  return [v[0] / s, v[1] / s, v[2] / s, s / 2];
}

export function quatAxisAngle(axis: Vec3, angle: Radians): Quat {
  const n = normalize(axis);
  const s = Math.sin(angle / 2);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(angle / 2)];
}

export function quatMul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export const quatConj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
