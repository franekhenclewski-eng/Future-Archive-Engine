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
 *  - b(f) is the point's budget of the step f − 1 → f, rounded down to a multiple of 2^-40 (1e-12 m). Sums of such numbers
 *    are exact, so the path d(f, g) = Σ b between two frames has the same bits from wherever it is counted;
 *  - a step on which every point's budget is 0 stands still: its frame has the displacements of the frame before and is not
 *    asked for its own. (A held pose still moves by the last bits of its arithmetic, some 1e-16 m; its budget is 0.);
 *  - an anchor is a frame n that keeps its own c(n): |c(n) − c(m)| ≤ d(n, m) for every frame m with a longer
 *    displacement; of two equally long ones the earlier counts as the longer. So of frames with no budget between them the
 *    longest displacement stands for all;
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
 *  - a point that keeps its budget on every step has its own displacement on every frame, bit for bit;
 *  - displacements along one direction: the result is the smallest function that keeps the budgets and is nowhere shorter
 *    than a frame's own, max over m of |c(m)| − d(f, m). Where the direction turns it can fall short of the frame's own;
 *  - no lag, and no order: the result depends on the track alone. A budget can be so small for so long that a frame far
 *    away counts, so the whole track is read once, when the first frame is asked for.
 *
 * `first` and `last` belong to the track (the whole motion), not to the frames that happen to be rendered.
 */
import type { KeyRange } from './key-blend.js';

export interface EnvelopeTrack extends KeyRange {
  /** the displacements of whole frame f, 3 numbers a point (m); asked at most once a frame, in order, and not kept */
  own(f: number): ArrayLike<number>;
  /** each point's budget of the step f − 1 → f (m); asked once a step, before `own(f)`, and not kept */
  budget(f: number): ArrayLike<number>;
}

export interface EnvelopeFrame {
  /** a new array for every call */
  displacement: Float64Array;
  /** the frame whose own displacements this one starts from: itself, or the last before it that does not stand still */
  standsFor: number;
  /** points that do not have their own displacement, and the largest distance from it (m) */
  raised: number;
  most: number;
}

const GRID = 2 ** 40;

type Vec3 = [number, number, number];
const length = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);
const apart = (a: Vec3, b: Vec3): number => length(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mix = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];

/** The way through a gap: at path s from anchor A and u from anchor B, by way of p. One anchor is missing at an end of the track. */
function gapPoint(A: Vec3 | null, B: Vec3 | null, p: Vec3, s: number, u: number): Vec3 {
  if (A && s === 0) return A;
  if (B && u === 0) return B;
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

/** One point over the whole track: its own displacements and the path up to each frame. A frame that keeps its own gives the same array back. */
function pointEnvelope(own: readonly Vec3[], path: Float64Array): Vec3[] {
  const frames = own.length,
    size = own.map((c) => length(...c)),
    longest = Math.max(...size);
  const isAnchor = (n: number): boolean => {
    for (const side of [-1, 1])
      for (let m = n + side; m >= 0 && m < frames; m += side) {
        const d = Math.abs(path[m] - path[n]);
        // from here on no displacement is long enough to be out of reach
        if (d >= size[n] + longest) break;
        if (size[m] < size[n] || (size[m] === size[n] && m > n)) continue;
        if (apart(own[n], own[m]) > d) return false;
      }
    return true;
  };
  const out: Vec3[] = [];
  let before = -1;
  while (out.length < frames) {
    let next = out.length;
    while (next < frames && !isAnchor(next)) next++;
    if (next > out.length) {
      let shortest = out.length;
      for (let n = shortest + 1; n < next; n++) if (size[n] < size[shortest]) shortest = n;
      for (let n = out.length; n < next; n++)
        out.push(gapPoint(before < 0 ? null : own[before], next < frames ? own[next] : null, own[shortest], before < 0 ? 0 : path[n] - path[before], next < frames ? path[next] - path[n] : 0));
    }
    if (next < frames) out.push(own[next]);
    before = next;
  }
  return out;
}

/** The displacements of a frame that are not 0: points in ascending order, 3 values each. */
interface Sparse {
  points: number[];
  values: number[];
}

/** The function f → displacements at whole frame f of the track. */
export function pathEnvelope(track: EnvelopeTrack): (frame: number) => EnvelopeFrame {
  const { first, last } = track;
  if (!Number.isInteger(first) || !Number.isInteger(last) || last < first) throw new Error(`path envelope: the track needs whole frames first ≤ last, got ${first}..${last}`);

  const read = (): { size: number; standsFor: number[]; own: Sparse[]; raised: Sparse[] } => {
    const standsFor: number[] = [],
      own: Sparse[] = [],
      budgets: Float64Array[] = [],
      over = new Set<number>();
    let before = new Float64Array(0);
    for (let f = first; f <= last; f++) {
      const i = f - first;
      const budget = f > first ? Float64Array.from(track.budget(f), (b) => Math.floor(b * GRID) / GRID) : new Float64Array(0);
      budgets.push(budget);
      if (f > first && budget.every((b) => b === 0)) {
        standsFor.push(standsFor[i - 1]);
        own.push(own[i - 1]);
        continue;
      }
      standsFor.push(f);
      const now = Float64Array.from(track.own(f));
      if (f > first && 3 * budget.length !== now.length) throw new Error(`path envelope: frame ${f} has ${now.length / 3} points and ${budget.length} budgets`);
      const points: number[] = [],
        values: number[] = [];
      for (let k = 0; k < now.length; k += 3) {
        if (now[k] !== 0 || now[k + 1] !== 0 || now[k + 2] !== 0) {
          points.push(k / 3);
          values.push(now[k], now[k + 1], now[k + 2]);
        }
        if (f > first && length(now[k] - before[k], now[k + 1] - before[k + 1], now[k + 2] - before[k + 2]) > budget[k / 3]) over.add(k / 3);
      }
      own.push({ points, values });
      before = now;
    }
    // Only a point with a step over its budget can have a frame that is no anchor: along steps that keep their budgets the
    // triangle inequality keeps the budget between any two frames.
    const work = [...over].sort((a, b) => a - b);
    const raised: Sparse[] = own.map(() => ({ points: [], values: [] }));
    const tracks = own.map((o) => {
      const at = new Map(o.points.map((p, k) => [p, k]));
      return work.map((p): Vec3 => {
        const k = at.get(p);
        return k === undefined ? [0, 0, 0] : [o.values[3 * k], o.values[3 * k + 1], o.values[3 * k + 2]];
      });
    });
    work.forEach((p, w) => {
      const path = new Float64Array(own.length);
      for (let i = 1; i < path.length; i++) path[i] = path[i - 1] + budgets[i][p];
      const mine = tracks.map((t) => t[w]);
      pointEnvelope(mine, path).forEach((x, i) => {
        if (apart(x, mine[i]) === 0) return;
        raised[i].points.push(p);
        raised[i].values.push(...x);
      });
    });
    return { size: before.length, standsFor, own, raised };
  };

  let known: ReturnType<typeof read> | undefined;
  return (frame) => {
    if (!Number.isInteger(frame) || frame < first || frame > last) throw new Error(`path envelope: frame ${frame} is not a whole frame of ${first}..${last}`);
    const { size, standsFor, own, raised } = (known ??= read()),
      i = frame - first,
      displacement = new Float64Array(size);
    const set = (s: Sparse): void => s.points.forEach((p, k) => displacement.set(s.values.slice(3 * k, 3 * k + 3), 3 * p));
    set(own[i]);
    let most = 0;
    raised[i].points.forEach((p, k) => {
      const v = raised[i].values;
      most = Math.max(most, length(v[3 * k] - displacement[3 * p], v[3 * k + 1] - displacement[3 * p + 1], v[3 * k + 2] - displacement[3 * p + 2]));
    });
    set(raised[i]);
    return { displacement, standsFor: standsFor[i], raised: raised[i].points.length, most };
  };
}
