/**
 * Tablet grip measurement (docs/TABLET_GRIP.md): how the drawn hand meets the board, from surface points of the hand
 * expressed in the board's own frame (board centre at the origin, x across, y along its height with +y the top edge,
 * z through it with +z the screen / front face).
 *
 * Pure: the Three.js runtime collects the points (procedural capsule vertices or the identity model's skinned
 * vertices, character/runtime/grip-fit.ts); the Blender adapter measures its own way (pads, `FAE_GRIP`).
 *
 * Per digit:
 *   gap  distance from the digit's nearest surface point to the board (m, 0 when touching or inside)
 *   pen  depth of the digit's deepest point inside the board (m, 0 when nothing is inside)
 *   face which board face the nearest point is closest to: back (−z), front (+z), top/bottom edge, side
 */
export type Digit = 'thumb' | 'index' | 'middle' | 'ring' | 'little' | 'palm';
export const DIGITS: Digit[] = ['thumb', 'index', 'middle', 'ring', 'little', 'palm'];

export type BoardFace = 'back' | 'front' | 'top' | 'bottom' | 'side';

export interface DigitContact {
  gap: number;
  pen: number;
  face: BoardFace;
}

export type Vec3 = [number, number, number];

/** Signed distance from point p to a box of half extents h centred at the origin (negative inside). */
export function boxSdf(p: Vec3, h: Vec3): number {
  const q = [Math.abs(p[0]) - h[0], Math.abs(p[1]) - h[1], Math.abs(p[2]) - h[2]];
  const outside = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0));
  return outside + Math.min(Math.max(q[0], q[1], q[2]), 0);
}

/** The face of the box nearest to p (largest normalised excess over the half extent). */
export function nearestFace(p: Vec3, h: Vec3): BoardFace {
  const q = [Math.abs(p[0]) - h[0], Math.abs(p[1]) - h[1], Math.abs(p[2]) - h[2]];
  const k = q[0] >= q[1] && q[0] >= q[2] ? 0 : q[1] >= q[2] ? 1 : 2;
  if (k === 0) return 'side';
  if (k === 1) return p[1] > 0 ? 'top' : 'bottom';
  return p[2] > 0 ? 'front' : 'back';
}

/** Contact of one digit's surface points with the board (half extents h), or null without points. */
export function digitContact(points: Vec3[], h: Vec3): DigitContact | null {
  if (!points.length) return null;
  let min = Infinity;
  let nearest = points[0];
  for (const p of points) {
    const d = boxSdf(p, h);
    if (d < min) {
      min = d;
      nearest = p;
    }
  }
  return { gap: Math.max(0, min), pen: Math.max(0, -min), face: nearestFace(nearest, h) };
}

export type GripContacts = Partial<Record<Digit, DigitContact>>;

/** Contacts of every digit that has points. */
export function gripContacts(points: Partial<Record<Digit, Vec3[]>>, h: Vec3): GripContacts {
  const out: GripContacts = {};
  for (const d of DIGITS) {
    const c = digitContact(points[d] ?? [], h);
    if (c) out[d] = c;
  }
  return out;
}

/** One frame of the grip measurement of a character (src/cli/grip.ts). Distances in m, angles in degrees. */
export interface GripSample {
  frame: number;
  grip: 'read' | 'carry';
  /** the grip was fitted to the board (the spec names `grip`); false: the legacy placement */
  fitted: boolean;
  contacts: GripContacts;
  /** board centre and screen normal (world), for framing and checks */
  board: { centre: Vec3; normal: Vec3 };
  /** elbow flexion of the holding arm (0 = straight) */
  elbowFlexDeg: number;
  /** cosine of the screen normal with world up (read: screen up → 1) */
  screenUp: number;
  /** cosine of the screen normal with the horizontal direction from the hand to the body's axis (carry: → 1) */
  screenInward: number;
}

/** How a grip sample meets the contract (TABLET_GRIPS): which contacts are touching within `tol` (m). */
export function gripVerdict(s: GripSample, tol = 0.003): { touching: Digit[]; penetrating: Digit[]; thumbOnFront: boolean } {
  const touching: Digit[] = [];
  const penetrating: Digit[] = [];
  for (const d of DIGITS) {
    const c = s.contacts[d];
    if (!c) continue;
    if (c.pen > tol) penetrating.push(d);
    else if (c.gap <= tol) touching.push(d);
  }
  const t = s.contacts.thumb;
  return { touching, penetrating, thumbOnFront: !!t && t.gap <= tol && t.face === 'front' };
}
