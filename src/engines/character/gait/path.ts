/**
 * Walk paths: the authored polyline → an arc-length path of lines and fillet arcs (walking turns).
 *
 * A corner of turning angle Δ ≤ 90° gets a fillet of radius r = stepLength(v′)/maxTurnWalking (the root turns at
 * most maxTurnWalking per step: ω_max = maxTurnWalking·cadence). When the tangent r·tan(Δ/2) exceeds half of an
 * adjacent segment, or the room beside a flight of steps (flight.ts), r shrinks to fit and the walk goes round the corner so
 * slowly that it is still taken at ω_max (`slow`; the straights keep their speed). A smaller fillet would let the straights
 * be walked faster and still arrive later: the arc takes more than they save. Corners above 90° are corner stops, and so
 * are those whose fillet could only be walked below minSpeed (`cornerStops`; walks.ts splits the walk there). A walk with
 * several speeds has a radius per corner, for the faster of the speeds on its two sides.
 */
import { DEG, gridAt, headingTo, unwrapNear, wrap } from './frame.js';
import { PLAN_WALK, slowWalk, type PlanWalkParams } from './params.js';
import type { SpeedZone } from './profile.js';
import type { GridCurve, PlannedPathPiece, V3 } from './types.js';

const G = 9.81;

/** Points with segments shorter than 0.1 mm dropped. */
export function cleanPolyline(points: readonly V3[]): V3[] {
  const out: V3[] = [];
  for (const p of points) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[2] - prev[2]) > 1e-4) out.push([p[0], p[1], p[2]]);
  }
  return out;
}

/** Polyline length in the ground plane. */
export function polylineLength(points: readonly V3[]): number {
  let d = 0;
  for (let i = 1; i < points.length; i++) d += Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]);
  return d;
}

/** Turning angle at each interior vertex (signed: > 0 turns left, i.e. the heading increases). */
export function cornerAngles(points: readonly V3[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < points.length - 1; i++) out.push(wrap(headingTo(points[i], points[i + 1]) - headingTo(points[i - 1], points[i])));
  return out;
}

/** The speed whose step length is `sl` for leg length L, in a walk of the speed `steady` (inverse of params.stepLength). */
export function speedForStep(sl: number, L: number, steady: number, gait: PlanWalkParams = PLAN_WALK): number {
  return Math.sqrt(gait.froude * G * L * Math.pow(sl / (gait.stepRatio * L * slowWalk(steady, L)), 1 / gait.stepExponent));
}

/**
 * Whether the walk stops at each interior vertex and turns on the spot: the corner is sharper than cornerStopAbove, or its
 * segments are so short that the largest fillet that fits (tangents up to half of each, and up to `room[i]` at the interior
 * vertex i) is too tight for minSpeed in a walk of the speed `steady`.
 */
export function cornerStops(points: readonly V3[], L: number, steady: number, room: readonly number[] = [], gait: PlanWalkParams = PLAN_WALK): boolean[] {
  return cornerAngles(points).map((angle, i) => {
    if (Math.abs(angle) > gait.cornerStopAbove * DEG) return true;
    if (Math.abs(angle) < 1e-6) return false;
    const [a, p, b] = points.slice(i, i + 3);
    const tangent = Math.min(Math.hypot(p[0] - a[0], p[2] - a[2]) / 2, Math.hypot(b[0] - p[0], b[2] - p[2]) / 2, room[i] ?? Infinity);
    const radius = tangent / Math.tan(Math.abs(angle) / 2);
    return speedForStep(radius * gait.maxTurnWalking * DEG, L, steady, gait) < gait.minSpeed;
  });
}

export interface PathPlan {
  pieces: PlannedPathPiece[];
  length: number;
  cornerCutMax: number;
  /** the arcs of the fillets that had to shrink, with the speed at which each is taken at ω_max */
  slow: SpeedZone[];
  /** path length at each input point (at a fillet: its middle) */
  at: number[];
  /** per segment between two input points: the path length at its straight part, less the distance from its first point */
  offset: number[];
}

/**
 * Filleted path through `points` (all corners ≤ 90°) for fillet radius `radius`, or `radius(i)` at point i; the tangents at
 * the interior vertex i (points[i + 1]) are at most `room[i]` long. y is the walk's floor height at its start, `steady` its speed.
 */
export function filletPath(
  points: readonly V3[],
  radius: number | ((i: number) => number),
  y: number,
  L: number,
  steady: number,
  room: readonly number[] = [],
  gait: PlanWalkParams = PLAN_WALK,
): PathPlan {
  const pts = cleanPolyline(points);
  const pieces: PlannedPathPiece[] = [];
  let s = 0;
  let cornerCutMax = 0;
  const slow: SpeedZone[] = [];
  let cur: V3 = [pts[0][0], y, pts[0][2]];
  const at = [0];
  const offset: number[] = [];
  const line = (to: V3) => {
    const len = Math.hypot(to[0] - cur[0], to[2] - cur[2]);
    if (len > 1e-9) pieces.push({ kind: 'line', s0: s, length: len, from: cur, to: [to[0], y, to[2]] });
    s += len;
    cur = [to[0], y, to[2]];
  };
  for (let i = 1; i < pts.length - 1; i++) {
    const P = pts[i];
    const segIn = Math.hypot(P[0] - pts[i - 1][0], P[2] - pts[i - 1][2]);
    const segOut = Math.hypot(pts[i + 1][0] - P[0], pts[i + 1][2] - P[2]);
    const dIn = [(P[0] - pts[i - 1][0]) / segIn, (P[2] - pts[i - 1][2]) / segIn];
    const dOut = [(pts[i + 1][0] - P[0]) / segOut, (pts[i + 1][2] - P[2]) / segOut];
    const delta = Math.abs(wrap(Math.atan2(dOut[0], dOut[1]) - Math.atan2(dIn[0], dIn[1])));
    offset.push(s - (cur[0] - pts[i - 1][0]) * dIn[0] - (cur[2] - pts[i - 1][2]) * dIn[1]);
    if (delta < 1e-6) {
      at.push(s + Math.hypot(P[0] - cur[0], P[2] - cur[2]));
      continue;
    }
    const tanHalf = Math.tan(delta / 2);
    // the tangent may use at most half of each adjacent segment (minus what the previous fillet used)
    const usedIn = Math.hypot(P[0] - cur[0], P[2] - cur[2]);
    const tMax = Math.min(usedIn, segIn / 2, segOut / 2, room[i - 1] ?? Infinity);
    let r = typeof radius === 'number' ? radius : radius(i);
    const shrunken = r * tanHalf > tMax;
    if (shrunken) r = tMax / tanHalf;
    const T = r * tanHalf;
    const A: V3 = [P[0] - dIn[0] * T, y, P[2] - dIn[1] * T];
    const B: V3 = [P[0] + dOut[0] * T, y, P[2] + dOut[1] * T];
    line(A);
    // centre: on the turn side of the incoming direction
    const n1: [number, number] = [dIn[1], -dIn[0]];
    const side = n1[0] * dOut[0] + n1[1] * dOut[1] > 0 ? 1 : -1;
    const C: [number, number] = [A[0] + side * n1[0] * r, A[2] + side * n1[1] * r];
    const a0 = Math.atan2(A[0] - C[0], A[2] - C[1]);
    const a1 = Math.atan2(B[0] - C[0], B[2] - C[1]);
    const sweep = wrap(a1 - a0);
    const len = r * Math.abs(sweep);
    pieces.push({ kind: 'arc', s0: s, length: len, center: C, radius: r, a0, sweep, y });
    at.push(s + len / 2);
    if (shrunken) slow.push({ s0: s, s1: s + len, v: speedForStep(r * gait.maxTurnWalking * DEG, L, steady, gait) });
    s += len;
    cur = B;
    cornerCutMax = Math.max(cornerCutMax, r * (1 / Math.cos(delta / 2) - 1));
  }
  const end = pts[pts.length - 1];
  const before = pts[pts.length - 2];
  if (before) offset.push(s - Math.hypot(end[0] - before[0], end[2] - before[2]) + Math.hypot(end[0] - cur[0], end[2] - cur[2]));
  line(end);
  return { pieces, length: s, cornerCutMax, slow, at: [...at, s], offset };
}

/** The ramp max(0, x) averaged over a Hann window of half-width w: its slope rises from 0 to 1 over [−w, w], smoothly. */
function easedRamp(x: number, w: number): number {
  if (x <= -w) return 0;
  if (x >= w) return x;
  const u = x / w;
  return w * ((1 + u) ** 2 / 4 - (1 + Math.cos(Math.PI * u)) / (2 * Math.PI ** 2));
}

/**
 * The heading of a body that walks the path, unwrapped, from the one nearest to `ref` at s = 0: the path tangent, but eased
 * into and out of every arc over ±`ease(s)` m around its ends (less where the path starts or ends nearer). The tangent
 * itself turns at a constant rate on an arc, so its rate would step at both ends of it.
 */
export function bodyTurn(pieces: readonly PlannedPathPiece[], ref: number, ease: (s: number) => number): (s: number) => number {
  const h0 = unwrapNear(pathAt(pieces, 0).heading, ref);
  const last = pieces[pieces.length - 1];
  const end = last.s0 + last.length;
  const arcs = pieces.flatMap((pc) => {
    if (pc.kind === 'line' || pc.length <= 0) return [];
    const s1 = pc.s0 + pc.length;
    const w = ease(pc.s0 + pc.length / 2);
    return [{ s0: pc.s0, s1, rate: pc.sweep / pc.length, in: Math.min(w, pc.s0), out: Math.min(w, end - s1) }];
  });
  return (s) => arcs.reduce((h, a) => h + a.rate * (easedRamp(s - a.s0, a.in) - easedRamp(s - a.s1, a.out)), h0);
}

/** Root position at arc length s of a walk; its height on open ground is that of `ground` (gait/ground.ts). */
export function rootOn(pieces: readonly PlannedPathPiece[], ground: GridCurve | undefined, s: number): V3 {
  const { p } = pathAt(pieces, s);
  return ground ? [p[0], gridAt(ground.t0, ground.dt, ground.v, s), p[2]] : p;
}

/** Root position and travel heading at arc length s (clamped to the path). */
export function pathAt(pieces: readonly PlannedPathPiece[], s: number): { p: V3; heading: number } {
  let piece = pieces[pieces.length - 1];
  for (const pc of pieces)
    if (s <= pc.s0 + pc.length) {
      piece = pc;
      break;
    }
  const u = Math.min(Math.max(s - piece.s0, 0), piece.length);
  if (piece.kind === 'line') {
    const k = piece.length > 0 ? u / piece.length : 0;
    const p: V3 = [piece.from[0] + (piece.to[0] - piece.from[0]) * k, piece.from[1], piece.from[2] + (piece.to[2] - piece.from[2]) * k];
    return { p, heading: headingTo(piece.from, piece.to) };
  }
  const a = piece.a0 + (piece.sweep * u) / piece.length;
  const sg = Math.sign(piece.sweep);
  return {
    p: [piece.center[0] + piece.radius * Math.sin(a), piece.y, piece.center[1] + piece.radius * Math.cos(a)],
    heading: Math.atan2(sg * Math.cos(a), -sg * Math.sin(a)),
  };
}
