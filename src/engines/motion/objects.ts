/**
 * Objects and surfaces of the motion engine's validation scenarios (Stage III Part IV §9, §15; global stage 4). They
 * are defined here rather than in the character engine's object library (whose fingerprints are snapshot-locked by
 * internal Stage 2 Part II, global stage 3).
 *
 * Interaction objects use the character engine's InteractionObject contract (object frame: +Y is the object's up,
 * origin at its centre), so the grasp solver takes them unchanged. Surfaces are boxes standing on the floor (world
 * frame: +Z up), described by the centre of their top face's footprint, its size, height and yaw.
 */
import { add, clamp, DEG, dot, normalize, qAxisAngle, qMul, qRotate, scale, sub, type Q, type V3, type Xform } from './math.js';
import type { InteractionObject } from './grasp.js';
import type { ObjectTrack } from './track.js';

export const MOTION_OBJECTS_VERSION = '1.1.0';

/** Rotation taking the object frame (+Y up) to the world frame (+Z up) at a yaw about the world vertical. */
export function uprightRotation(yaw: number): Q {
  return qMul(qAxisAngle([0, 0, 1], yaw), qAxisAngle([1, 0, 0], 90 * DEG));
}

/** World pose of an upright object whose centre is at `centre`. */
export const uprightPose = (centre: V3, yaw: number): Xform => ({ q: uprightRotation(yaw), t: [...centre] as V3 });

const CUP_RADIUS = 0.035;
const CUP_HEIGHT = 0.12;

/**
 * A plain cylindrical cup (a tumbler) without a handle, 70 mm across and 120 mm tall, 0.3 kg with its contents (estimate). The
 * body affordances put the palm on the cup's side with the fingers wrapping round it horizontally (+Z of the object
 * frame), one per hand; the cup is axially symmetric, so a scenario turns the affordance about the cup's axis toward
 * the hand (affordanceVariant) instead of turning the cup.
 *
 * 1.1.0 adds the character engine's large-diameter wrap after the two power grasps: a hand for which the cup is
 * 0.4–0.5 hand lengths across (a small hand) takes it with the palm on it and the fingers spread round it. The solver
 * tries the strategies in order, so a hand that could take the cup before takes it the same way.
 */
export const MOTION_CUP: InteractionObject = {
  id: 'motion-cup',
  version: '1.1.0',
  description: 'Plain cylindrical cup without a handle (motion engine validation object, Part IV reference scenario)',
  shape: { kind: 'cylinder', radius: CUP_RADIUS, length: CUP_HEIGHT, axis: 'y' },
  mass: 0.3,
  massSource: 'estimate',
  affordances: [
    {
      id: 'body-R',
      strategies: ['cylindrical', 'wrap', 'large-diameter'],
      frame: { position: [-CUP_RADIUS, 0.03, 0], palmNormal: [1, 0, 0], fingerAxis: [0, 0, 1] },
      aperture: 2 * CUP_RADIUS,
      hands: 'R',
    },
    {
      id: 'body-L',
      strategies: ['cylindrical', 'wrap', 'large-diameter'],
      frame: { position: [CUP_RADIUS, 0.03, 0], palmNormal: [-1, 0, 0], fingerAxis: [0, 0, 1] },
      aperture: 2 * CUP_RADIUS,
      hands: 'L',
    },
  ],
  forbidden: [],
  controls: [],
  intents: [
    { id: 'carry', hands: 1, affordances: ['body-R', 'body-L'], up: [0, 1, 0] },
    { id: 'carry-R', hands: 1, affordances: ['body-R'], up: [0, 1, 0] },
    { id: 'carry-L', hands: 1, affordances: ['body-L'], up: [0, 1, 0] },
  ],
};

/** Objects whose shape is unchanged by a turn about their own +Y axis (their affordances may be turned instead). */
export const AXIALLY_SYMMETRIC = new Set<string>(['motion-cup']);

/**
 * A copy of an object with one affordance turned: by `yaw` about the object's +Y axis (only for axially symmetric
 * objects: the shape does not change) and its finger axis tilted by `tilt` about the palm normal toward the object's
 * −Y (fingers pointing down; negative tilts up), and moved by `lift` metres along +Y (higher or lower on the object;
 * the shape is unchanged, so the solver re-checks the placement). Angles in radians. The object's id and version are kept and
 * `description` notes the variant, so the solution's fingerprint differs from the base object's.
 */
export function affordanceVariant(obj: InteractionObject, affordance: string, yaw: number, tilt: number, lift = 0): InteractionObject {
  if (yaw !== 0 && !AXIALLY_SYMMETRIC.has(obj.id)) throw new Error(`${obj.id} is not axially symmetric: its affordances cannot be turned about +Y`);
  const R = qAxisAngle([0, 1, 0], yaw);
  return {
    ...obj,
    description: `${obj.description} [${affordance} yaw ${(yaw / DEG).toFixed(1)}°, tilt ${(tilt / DEG).toFixed(1)}°, lift ${(lift * 1000).toFixed(0)} mm]`,
    affordances: obj.affordances.map((a) => {
      if (a.id !== affordance) return a;
      const n = normalize(qRotate(R, a.frame.palmNormal));
      let f = normalize(qRotate(R, a.frame.fingerAxis));
      if (tilt !== 0) {
        const down = normalize(sub([0, -1, 0], add(scale(f, dot([0, -1, 0], f)), scale(n, dot([0, -1, 0], n)))));
        if (Number.isFinite(down[0])) f = normalize(add(scale(f, Math.cos(tilt)), scale(down, Math.sin(tilt))));
      }
      const p = qRotate(R, a.frame.position);
      return { ...a, frame: { position: [p[0], p[1] + lift, p[2]], palmNormal: n, fingerAxis: f } };
    }),
  };
}

/** A box standing on the floor: a table, a cabinet, a shelf top. */
export interface Surface {
  id: string;
  kind: 'table' | 'cabinet' | 'counter';
  /** centre of the footprint (world x, y), metres */
  centre: [number, number];
  /** footprint size along its own x and y, metres */
  size: [number, number];
  /** top height above the floor, metres */
  height: number;
  /** yaw of the footprint about +Z, radians */
  yaw: number;
}

/** Signed distance of a world point to a surface's box (floor to top), negative inside. */
export function surfaceSdf(s: Surface, p: readonly number[], floor = 0): number {
  const c = Math.cos(-s.yaw),
    si = Math.sin(-s.yaw);
  const dx = p[0] - s.centre[0],
    dy = p[1] - s.centre[1];
  const lx = c * dx - si * dy,
    ly = si * dx + c * dy;
  const h = (s.height - floor) / 2;
  const q = [Math.abs(lx) - s.size[0] / 2, Math.abs(ly) - s.size[1] / 2, Math.abs(p[2] - (floor + h)) - h];
  const out = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0));
  return out + Math.min(Math.max(q[0], q[1], q[2]), 0);
}

/** A surface as a static object track (box shape centred on the box, constant pose). */
export function surfaceTrack(s: Surface, frames: number, floor = 0): ObjectTrack {
  const pose: Xform = { q: qAxisAngle([0, 0, 1], s.yaw), t: [s.centre[0], s.centre[1], floor + (s.height - floor) / 2] };
  return {
    id: s.id,
    shape: { kind: 'box', size: [s.size[0], s.size[1], s.height - floor] },
    poses: Array.from({ length: frames }, () => pose),
    supportTop: { height: s.height, halfSize: [s.size[0] / 2, s.size[1] / 2], centre: s.centre },
  };
}

/** Footprint point of a surface in world coordinates from local (x, y) in its frame. */
export function surfacePoint(s: Surface, local: readonly [number, number]): [number, number] {
  const c = Math.cos(s.yaw),
    si = Math.sin(s.yaw);
  return [s.centre[0] + c * local[0] - si * local[1], s.centre[1] + si * local[0] + c * local[1]];
}

/** Local footprint coordinates of a world point. */
export function surfaceLocal(s: Surface, p: readonly number[]): [number, number] {
  const c = Math.cos(-s.yaw),
    si = Math.sin(-s.yaw);
  const dx = p[0] - s.centre[0],
    dy = p[1] - s.centre[1];
  return [c * dx - si * dy, si * dx + c * dy];
}

/** Upright pose of a cylinder-like object (object +Y up) standing on a surface at a footprint point. */
export function restingOn(s: Surface, xy: readonly [number, number], halfHeight: number, yaw: number): Xform {
  return uprightPose([xy[0], xy[1], s.height + halfHeight], yaw);
}

/**
 * The point of a surface's top nearest a world point, kept `margin` inside the edges: where an object brought from
 * that point is set down.
 */
export function nearestTopPoint(s: Surface, p: readonly number[], margin: number): [number, number] {
  const [lx, ly] = surfaceLocal(s, p);
  const hx = Math.max(0, s.size[0] / 2 - margin),
    hy = Math.max(0, s.size[1] / 2 - margin);
  return surfacePoint(s, [clamp(lx, -hx, hx), clamp(ly, -hy, hy)]);
}

export interface SupportCheck {
  /** the object's footprint lies inside the top (with its radius), and it stands upright on it */
  supported: boolean;
  /** gap between the lowest point of the object's base and the top (negative: sunk in), metres */
  gap: number;
  /** tilt of the object's up axis from vertical, degrees */
  tiltDeg: number;
  /** smallest distance from the footprint to the top's edge (negative: overhangs), metres */
  edgeMargin: number;
  reason: string;
}

/** Is an upright cylinder (object +Y up, radius r, half height h) standing on the surface? Geometric check only. */
export function supportCheck(s: Surface, pose: Xform, radius: number, halfHeight: number, tolerance = 0.003): SupportCheck {
  const up = qRotate(pose.q, [0, 1, 0]);
  const tiltDeg = Math.acos(clamp(up[2], -1, 1)) / DEG;
  const base = sub(pose.t, scale(up, halfHeight));
  const gap = base[2] - radius * Math.hypot(up[0], up[1]) - s.height;
  const [lx, ly] = surfaceLocal(s, base);
  const edgeMargin = Math.min(s.size[0] / 2 - Math.abs(lx), s.size[1] / 2 - Math.abs(ly)) - radius;
  const supported = Math.abs(gap) <= tolerance && tiltDeg <= 5 && edgeMargin >= 0;
  const reason = supported
    ? `on ${s.id}: gap ${(gap * 1000).toFixed(1)} mm, tilt ${tiltDeg.toFixed(1)}°, ${(edgeMargin * 1000).toFixed(0)} mm from the edge`
    : [
        Math.abs(gap) > tolerance ? `base ${(gap * 1000).toFixed(1)} mm from the top` : '',
        tiltDeg > 5 ? `tilted ${tiltDeg.toFixed(1)}°` : '',
        edgeMargin < 0 ? `overhangs the edge by ${(-edgeMargin * 1000).toFixed(0)} mm` : '',
      ]
        .filter(Boolean)
        .join(', ');
  return { supported, gap, tiltDeg, edgeMargin, reason };
}
