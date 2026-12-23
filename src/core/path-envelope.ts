/**
 * Displacements in time that never change faster than a budget (Stage III Part VI, global stage 4).
 *
 * A solver that treats every film frame alone (the contact correction of the skin) can give two neighbouring frames two
 * displacements that are far apart: the change shows as a pop. Here a frame keeps its own displacement, bit for bit,
 * unless a neighbour's longer one could not be reached from it (or left again) within the budget of the steps between
 * them. Only there the longer one is led in and out, along the shortest way that the budgets allow.
 *
 * Every point on its own, c(f) being its own displacement at whole frame f:
 *
 *  - budget of the step f − 1 → f: b(f) = min(share · motion(f), cap), rounded down to a multiple of 2^-40 (1e-12 m).
 *    Sums of such numbers are exact, so the path d(f, g) = Σ b between two frames has the same bits from wherever it is
 *    counted;
 *  - frames joined by budgets of 0 stand still: they are one frame, the first of them. (A held pose still moves by the
 *    last bits of its arithmetic, some 1e-16 m; its budget is 0.);
 *  - an anchor is a frame n that keeps its own c(n): |c(n) − c(m)| ≤ d(n, m) for every frame m with a longer
 *    displacement; of two equally long ones the earlier counts as the longer. A frame at d ≥ |c(n)| + reach cannot break
 *    this, because no displacement is longer than `reach`; one that is, in a frame read, is reported in `tooLong`;
 *  - a gap is what lies between two neighbouring anchors A and B, with q the path between them and p the shortest own
 *    displacement in the gap (the first of equals). The displacement walks from A towards p for a length λ·|A − p| at one
 *    unit of length for a unit of path, arrives at B in the same way over λ·|B − p|, and takes the straight line between
 *    those two points at an even speed; λ = (q − |A − B|) / (|A − p| + |B − p| − |A − B|), between 0 and 1, is as far
 *    towards p as the path allows;
 *  - at an end of the track a gap has one anchor: from it towards p at one unit of length for a unit of path, then p.
 *
 * What a caller can rely on:
 *  - no step changes a displacement by more than its budget (to rounding, 1e-17 m). Two anchors keep it because the
 *    shorter was tested against the longer, and no part of the way through a gap is faster than its path;
 *  - no change at all where the budget is 0;
 *  - where every step within reach keeps its budget, the result is the frame's own displacement bit for bit;
 *  - displacements along one direction: the result is the smallest function that keeps the budgets and is nowhere shorter
 *    than a frame's own, max over m of |c(m)| − d(f, m). Where the direction turns it can fall short of the frame's own;
 *  - no state and no lag: the result depends on the track alone, so frames can be made in any order and one at a time.
 *
 * `first` and `last` belong to the track (the whole motion), not to the frames that happen to be rendered.
 */
import type { KeyRange } from './key-blend.js';

export interface EnvelopeTrack extends KeyRange {
  /** the displacements of whole frame f, 3 numbers a point (m); the same values whenever it is asked, never written to */
  own(f: number): Float64Array;
  /** the motion that the budget of the step f − 1 → f is a share of (m) */
  motion(f: number): number;
}

export interface EnvelopeOptions {
  share: number;
  /** largest budget of a step (m) */
  cap: number;
  /** no displacement is longer than this (m); how far a frame looks depends on it */
  reach: number;
}

export interface EnvelopeFrame {
  displacement: Float64Array;
  /** the frame whose own displacements this one starts from: itself, or the first of the run it stands still in */
  standsFor: number;
  /** points that do not have their own displacement, and the largest distance from it (m) */
  raised: number;
  most: number;
  /** the frames whose own displacements were read, ascending */
  reads: number[];
  /** frames read that hold displacements longer than `reach`: how many points, and the longest (m) */
  tooLong: Array<{ frame: number; points: number; longest: number }>;
}

const GRID = 2 ** 40;

type Vec3 = [number, number, number];
const at = (c: Float64Array, i: number): Vec3 => [c[i], c[i + 1], c[i + 2]];
const length = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);
const apart = (a: Vec3, b: Vec3): number => length(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mix = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];

/** The way through a gap: at path s from anchor A and u from anchor B, by way of p. One anchor is missing at an end of the track. */
function gapPoint(A: Vec3 | null, B: Vec3 | null, p: Vec3, s: number, u: number): Vec3 {
  if (!A || !B) {
    const only = (A ?? B) as Vec3,
      walked = A ? s : u,
      way = apart(only, p);
    return walked >= way ? p : mix(only, p, walked / way);
  }
  const a = apart(A, p),
    b = apart(B, p),
    straight = apart(A, B),
    path = s + u,
    detour = a + b - straight;
  const lambda = detour > 1e-12 ? Math.min(1, Math.max(0, (path - straight) / detour)) : 1;
  if (s <= lambda * a) return a > 0 ? mix(A, p, s / a) : A;
  if (u <= lambda * b) return b > 0 ? mix(B, p, u / b) : B;
  return mix(mix(A, p, lambda), mix(B, p, lambda), (s - lambda * a) / (path - lambda * a - lambda * b));
}

/** A frame that others are compared with (of a run that stands still, its first), and its signed path from the frame asked for. */
interface Stop {
  frame: number;
  path: number;
}

/** The function f → displacements at whole frame f of the track. */
export function pathEnvelope(track: EnvelopeTrack, options: EnvelopeOptions): (frame: number) => EnvelopeFrame {
  const { first, last } = track,
    { share, cap, reach } = options;
  if (!Number.isInteger(first) || !Number.isInteger(last) || last < first) throw new Error(`path envelope: the track needs whole frames first ≤ last, got ${first}..${last}`);
  if (!(share >= 0) || !(cap >= 0) || !(reach > 0)) throw new Error(`path envelope: share and cap must not be negative and reach must be above 0, got ${share}, ${cap} and ${reach}`);
  // numbers of the track, remembered; nothing kept from one frame to the next shapes a result
  const budgets = new Map<number, number>();
  const budget = (f: number): number => {
    let b = budgets.get(f);
    if (b === undefined) budgets.set(f, (b = Math.floor(Math.min(share * track.motion(f), cap) * GRID) / GRID));
    return b;
  };
  const standsFor = (f: number): number => {
    while (f > first && budget(f) === 0) f--;
    return f;
  };

  return (frame) => {
    if (!Number.isInteger(frame) || frame < first || frame > last) throw new Error(`path envelope: frame ${frame} is not a whole frame of ${first}..${last}`);
    const read = new Map<number, Float64Array>();
    const own = (f: number): Float64Array => {
      let c = read.get(f);
      if (!c) read.set(f, (c = track.own(f)));
      return c;
    };
    const here: Stop = { frame: standsFor(frame), path: 0 };
    const before: Stop[] = [here],
      after: Stop[] = [here];
    /** stop n counted from the frame asked for: 0 is itself, negative before it, positive after it; null beyond the track */
    const stop = (n: number): Stop | null => {
      const list = n < 0 ? before : after;
      while (list.length <= Math.abs(n)) {
        const from = list[list.length - 1];
        if (n < 0) {
          if (from.frame <= first) return null;
          list.push({ frame: standsFor(from.frame - 1), path: from.path - budget(from.frame) });
        } else {
          let f = from.frame + 1;
          while (f <= last && budget(f) === 0) f++;
          if (f > last) return null;
          list.push({ frame: f, path: from.path + budget(f) });
        }
      }
      return list[Math.abs(n)];
    };
    const isAnchor = (n: number, i: number): boolean => {
      const me = stop(n) as Stop,
        c = own(me.frame),
        mine = length(c[i], c[i + 1], c[i + 2]);
      for (const side of [-1, 1])
        for (let m = n + side; ; m += side) {
          const other = stop(m);
          if (!other) break;
          const d = Math.abs(other.path - me.path);
          if (d >= mine + reach) break;
          const o = own(other.frame),
            theirs = length(o[i], o[i + 1], o[i + 2]);
          if (theirs < mine || (theirs === mine && m > n)) continue;
          if (length(c[i] - o[i], c[i + 1] - o[i + 1], c[i + 2] - o[i + 2]) > d) return false;
        }
      return true;
    };

    const mine = own(here.frame);
    // Only a point with a step over its budget among the stops in reach can be no anchor here: along steps that keep their
    // budgets the triangle inequality keeps the budget between any two of them.
    const work = new Uint8Array(mine.length / 3);
    let longest = 0;
    for (let i = 0; i < mine.length; i += 3) longest = Math.max(longest, length(mine[i], mine[i + 1], mine[i + 2]));
    for (const side of [-1, 1])
      for (let n = side, from = here; ; n += side) {
        const to = stop(n);
        if (!to || Math.abs(to.path) >= longest + reach) break;
        const a = own(from.frame),
          b = own(to.frame),
          d = Math.abs(to.path - from.path);
        for (let i = 0; i < mine.length; i += 3) if (length(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]) > d) work[i / 3] = 1;
        from = to;
      }

    const displacement = mine.slice();
    let raised = 0,
      most = 0;
    for (let i = 0; i < mine.length; i += 3) {
      if (!work[i / 3] || isAnchor(0, i)) continue;
      let l = -1,
        r = 1;
      while (stop(l) && !isAnchor(l, i)) l--;
      while (stop(r) && !isAnchor(r, i)) r++;
      let shortest = Infinity,
        p: Vec3 = [0, 0, 0];
      for (let n = l + 1; n < r; n++) {
        const c = at(own((stop(n) as Stop).frame), i),
          s = length(...c);
        if (s < shortest) {
          shortest = s;
          p = c;
        }
      }
      const A = stop(l),
        B = stop(r);
      const x = gapPoint(A && at(own(A.frame), i), B && at(own(B.frame), i), p, A ? -A.path : 0, B ? B.path : 0);
      displacement.set(x, i);
      raised++;
      most = Math.max(most, apart(x, at(mine, i)));
    }
    const reads = [...read.keys()].sort((a, b) => a - b);
    const tooLong: EnvelopeFrame['tooLong'] = [];
    for (const f of reads) {
      const c = own(f);
      let points = 0,
        top = 0;
      for (let i = 0; i < c.length; i += 3) {
        const s = length(c[i], c[i + 1], c[i + 2]);
        if (s > reach) points++;
        if (s > top) top = s;
      }
      if (points) tooLong.push({ frame: f, points, longest: top });
    }
    return { displacement, standsFor: here.frame, raised, most, reads, tooLong };
  };
}
