/**
 * Camera projection without a renderer: where a world point lands in a 9:16 frame for a camera position, a
 * look-at target and a focal length. Same optics as the runtime (36 mm vertical gate, see lensToFov). Used by the
 * story engine to stage characters inside the frame and by tests; the runtime's FAE.inspect stays the authority
 * (it also knows occlusion and animation).
 */
export type Vec3 = [number, number, number];

/** Vertical field of view (degrees) for a focal length on a 36 mm vertical gate (portrait full-frame equivalent). */
export function lensToFov(mm: number): number {
  return (2 * Math.atan(18 / mm) * 180) / Math.PI;
}

/** Horizontal field of view (degrees) of a portrait frame. */
export function horizontalFov(mm: number, aspect = 9 / 16): number {
  return (2 * Math.atan(Math.tan(((lensToFov(mm) / 2) * Math.PI) / 180) * aspect) * 180) / Math.PI;
}

/** Normalised device coordinates (−1…1 inside the frame) and whether the point is in front of the camera. */
export function projectPoint(cam: Vec3, target: Vec3, lens: number, p: Vec3, aspect = 9 / 16): { x: number; y: number; inFront: boolean } {
  const f = norm(sub(target, cam));
  const r = norm(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  const d = sub(p, cam);
  const z = dot(d, f);
  const tanV = Math.tan(((lensToFov(lens) / 2) * Math.PI) / 180);
  if (z <= 0.05) return { x: Infinity, y: Infinity, inFront: false };
  return { x: dot(d, r) / z / (tanV * aspect), y: dot(d, u) / z / tanV, inFront: true };
}

/** Is the point inside the frame, keeping a margin (0.1 = 10 % of the half-frame) from the edges? */
export function inFrame(cam: Vec3, target: Vec3, lens: number, p: Vec3, margin = 0.1, aspect = 9 / 16): boolean {
  const q = projectPoint(cam, target, lens, p, aspect);
  return q.inFront && Math.abs(q.x) <= 1 - margin && Math.abs(q.y) <= 1 - margin;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
