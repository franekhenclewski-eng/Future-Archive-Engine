/**
 * Open ground (FloorSample.slope: dunes, drawn as a mesh of triangles): a foot lies on the plane that fits the ground
 * under its whole sole, and the root of a walk follows the ground under its path.
 *
 * A sole is rigid, so on a crease between two triangles it dips into one side and stands clear of the other. The plane is the
 * one with the smallest largest distance, and its height shares that distance between the limits of the two (FIT). Where
 * they cannot both be met, or the ground is steeper than MAX_TILT, the footprint is refused (floor.ts).
 */
import { fwd, leftOf, r6 } from './frame.js';
import { pathAt } from './path.js';
import type { FloorSampler, FootGeometry, Footprint, GridCurve, PlannedPathPiece } from './types.js';

/** The steepest open ground a foot lies on (degrees). */
export const MAX_TILT = 8;
/** How far the ground may rise into a resting sole, and lie under it (m): the owner's 2 and 3 mm less half a millimetre for the drawing. */
export const FIT = { into: 1.5e-3, over: 2.5e-3 } as const;

/** What is on the ground when a foot stands: from the rearmost to the front-most point of its sole, and half its width (m). */
export interface SoleExtent {
  rear: number;
  front: number;
  half: number;
}

/** The sole of every drawer: they share their footprints. */
export function soleExtent(feet: readonly FootGeometry[]): SoleExtent {
  return { rear: Math.min(...feet.map((g) => g.heelPivot[0])), front: Math.max(...feet.map((g) => g.tip[0])), half: Math.max(...feet.map((g) => g.halfWidth)) };
}

/** Points along and across a sole at which the plane is fitted, and the rounds of the fit. */
const [ALONG, ACROSS, ROUNDS] = [9, 5, 40];

/** Whether open ground is level at a point; also true for a built floor. */
export const isLevel = (slope?: readonly [number, number]): boolean => !slope || (slope[0] === 0 && slope[1] === 0);

/** A footprint laid on the open ground under its sole: unchanged where that is level. */
export function layOnGround(floor: FloorSampler, print: Footprint, sole: SoleExtent): Footprint {
  const [F, Lv] = [fwd(print.yaw), leftOf(print.yaw)];
  const at: Array<[f: number, l: number, y: number]> = [];
  let level = true;
  for (let i = 0; i < ALONG; i++)
    for (let j = 0; j < ACROSS; j++) {
      const f = sole.rear + ((sole.front - sole.rear) * i) / (ALONG - 1);
      const l = sole.half * (-1 + (2 * j) / (ACROSS - 1));
      const s = floor(print.origin[0] + F[0] * f + Lv[0] * l, print.origin[2] + F[2] * f + Lv[2] * l);
      if (s.y === null) return print; // (floor.ts refuses it)
      level &&= isLevel(s.slope);
      at.push([f, l, s.y - print.origin[1]]);
    }
  if (level) return print;
  // the plane with the smallest largest distance: least squares, weighted again and again by the distances (Lawson)
  const w = at.map(() => 1 / at.length);
  let plane: [number, number, number] = [0, 0, 0];
  let best = { range: Infinity, plane, low: 0, high: 0 };
  for (let round = 0; round < ROUNDS; round++) {
    plane = fitPlane(at, w);
    const e = at.map(([f, l, y]) => y - plane[0] - plane[1] * f - plane[2] * l);
    const [low, high] = [Math.min(...e), Math.max(...e)];
    if (high - low < best.range) best = { range: high - low, plane, low, high };
    if (high - low < 1e-6) break;
    const mid = (low + high) / 2;
    let sum = 0;
    e.forEach((x, k) => (sum += w[k] *= Math.abs(x - mid) + 1e-9));
    for (let k = 0; k < w.length; k++) w[k] /= sum;
  }
  const [c, a, b] = best.plane;
  // the distance shared as its two limits are
  const y = c + (FIT.over * best.high + FIT.into * best.low) / (FIT.over + FIT.into);
  const pitch = Math.atan(a);
  return { ...print, origin: [print.origin[0], print.origin[1] + y, print.origin[2]], tilt: [r6(pitch), r6(Math.atan(b * Math.cos(pitch)))] };
}

/** Weighted least squares y = c + a·f + b·l. */
function fitPlane(at: ReadonlyArray<readonly [number, number, number]>, w: readonly number[]): [c: number, a: number, b: number] {
  const m = [0, 0, 0];
  at.forEach((p, k) => p.forEach((v, i) => (m[i] += w[k] * v)));
  let [ff, fl, ll, fy, ly] = [0, 0, 0, 0, 0];
  at.forEach(([f, l, y], k) => {
    const [df, dl, dy] = [f - m[0], l - m[1], y - m[2]];
    ff += w[k] * df * df;
    fl += w[k] * df * dl;
    ll += w[k] * dl * dl;
    fy += w[k] * df * dy;
    ly += w[k] * dl * dy;
  });
  // (weights that gather on one line leave the plane open across it)
  const det = ff * ll - fl * fl + 1e-15;
  const a = (fy * ll - ly * fl) / det;
  const b = (ly * ff - fy * fl) / det;
  return [m[2] - a * m[0] - b * m[1], a, b];
}

/** Spacing of the root's height curve, and half the window over which it rounds the edges of the triangles (m). */
const CURVE_STEP = 0.05;
const ROUNDING = 0.4;

/** Root height over the length of a walk's path: the ground under it, rounded, and exact at both ends. Undefined on a level floor. */
export function groundCurve(floor: FloorSampler, pieces: readonly PlannedPathPiece[], length: number): GridCurve | undefined {
  const n = Math.max(2, Math.ceil(length / CURVE_STEP) + 1);
  const dt = length / (n - 1);
  let level = true;
  const raw = Array.from({ length: n }, (_, i) => {
    const { p } = pathAt(pieces, i * dt);
    const s = floor(p[0], p[2]);
    level &&= isLevel(s.slope);
    return s.y ?? p[1];
  });
  if (level) return undefined;
  const v = raw.map((_, i) => {
    const half = Math.min(Math.round(ROUNDING / dt), i, n - 1 - i);
    let [sum, y] = [0, 0];
    for (let k = -half; k <= half; k++) {
      const h = 1 + Math.cos((Math.PI * k) / (half + 1));
      sum += h;
      y += h * raw[i + k];
    }
    return r6(y / sum);
  });
  return { t0: 0, dt, v };
}
