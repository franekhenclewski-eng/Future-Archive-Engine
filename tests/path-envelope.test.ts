/** Displacements in time that never change faster than a budget (src/core/path-envelope.ts). */
import { describe, expect, it } from 'vitest';
import { prng } from '../src/core/math.js';
import { pathEnvelope, type EnvelopeTrack } from '../src/core/path-envelope.js';

const CAP = 0.008,
  FRAMES = 40,
  POINTS = 3;

interface Sample {
  own: Float64Array[];
  /** per frame, per point: the budget of the step into it */
  budget: Float64Array[];
}
/**
 * A track with what a contact solver gives: displacements that jump, stay or creep, up to 38 mm long, over steps from
 * standing still (exactly, or by rounding noise) to the cap. Some steps stand still for every point, some for one point
 * only, whose own displacements go on changing. With `straight` a point's displacements all have one direction.
 */
function sample(seed: number, straight = false): Sample {
  const next = prng(seed);
  const noise = (): number => (next() < 0.5 ? 0 : 7e-16);
  const budget = Array.from({ length: FRAMES }, () => {
    const all = next() < 0.2;
    return Float64Array.from({ length: POINTS }, () => (all || next() < 0.2 ? noise() : Math.min(CAP, 0.01 * next())));
  });
  const own = budget.map(() => new Float64Array(3 * POINTS));
  for (let v = 0; v < POINTS; v++) {
    const axis = [next() - 0.5, next() - 0.5, next() - 0.5],
      spread = straight ? 0 : 1.5 * next();
    let r = 0;
    for (let f = 0; f < FRAMES; f++) {
      if (f > 0 && budget[f].every((b) => b < 1e-12)) {
        own[f].set(own[f - 1].subarray(3 * v, 3 * v + 3), 3 * v);
        continue;
      }
      r = next() < 0.35 ? (next() < 0.4 ? 0 : 0.038 * next()) : Math.max(0, r + 0.004 * (next() - 0.5));
      const d = axis.map((x) => x + spread * (next() - 0.5)),
        l = Math.hypot(...d);
      own[f].set(
        d.map((x) => (x / l) * r + 0), // + 0: no negative zero
        3 * v,
      );
    }
  }
  return { own, budget };
}
const trackOf = (s: Sample): EnvelopeTrack => ({ first: 0, last: s.own.length - 1, own: (f) => s.own[f], budget: (f) => s.budget[f] });
const run = (s: Sample): Float64Array[] => {
  const at = pathEnvelope(trackOf(s));
  return s.own.map((_, f) => at(f).displacement);
};
/** a point's budgets as the envelope uses them, and its path up to each frame */
const budgetsOf = (s: Sample, v: number): number[] => s.budget.map((b, f) => (f ? Math.floor(b[v] * 2 ** 40) / 2 ** 40 : 0));
const pathOf = (budgets: readonly number[]): number[] => budgets.reduce<number[]>((p, b, f) => [...p, f ? p[f - 1] + b : 0], []);
const dist = (a: ArrayLike<number>, b: ArrayLike<number>, i: number): number => Math.sqrt((a[i] - b[i]) ** 2 + (a[i + 1] - b[i + 1]) ** 2 + (a[i + 2] - b[i + 2]) ** 2);
const size = (a: ArrayLike<number>, i: number): number => Math.sqrt(a[i] ** 2 + a[i + 1] ** 2 + a[i + 2] ** 2);
const SEEDS = Array.from({ length: 200 }, (_, i) => i + 1);
/** one budget for every step of a one-point track */
const even = (own: number[][], budget: number): EnvelopeTrack => ({ first: 0, last: own.length - 1, own: (f) => own[f], budget: () => own[0].filter((_, k) => k % 3 === 0).map(() => budget) });

/** The definition written down again, frame against every frame, without the shortcuts of the code under test. */
function reference(s: Sample, i: number): number[][] {
  const path = pathOf(budgetsOf(s, i / 3));
  const frames = path.map((_, f) => f);
  const c = (f: number): number[] => Array.from(s.own[f].subarray(i, i + 3));
  const len = (x: number[]): number => Math.sqrt(x[0] * x[0] + x[1] * x[1] + x[2] * x[2]);
  const minus = (x: number[], y: number[]): number[] => x.map((q, k) => q - y[k]);
  const toward = (x: number[], y: number[], w: number): number[] => x.map((q, k) => q + (y[k] - q) * w);
  const anchors = frames.filter((n) =>
    frames.every((m) => {
      const longer = len(c(m)) > len(c(n)) || (len(c(m)) === len(c(n)) && m < n);
      return !longer || len(minus(c(n), c(m))) <= Math.abs(path[m] - path[n]);
    }),
  );
  return frames.map((n) => {
    if (anchors.includes(n)) return c(n);
    const a = anchors.filter((x) => x < n).at(-1),
      b = anchors.find((x) => x > n);
    if (a !== undefined && path[a] === path[n]) return c(a);
    if (b !== undefined && path[b] === path[n]) return c(b);
    const inside = frames.filter((x) => (a === undefined || x > a) && (b === undefined || x < b));
    const p = c(inside.reduce((x, y) => (len(c(y)) < len(c(x)) ? y : x)));
    if (a === undefined || b === undefined) {
      const X = c((a ?? b) as number),
        walked = Math.abs(path[(a ?? b) as number] - path[n]),
        way = len(minus(X, p));
      return walked >= way ? p : toward(X, p, walked / way);
    }
    const A = c(a),
      B = c(b),
      la = len(minus(A, p)),
      lb = len(minus(B, p)),
      l = len(minus(A, B)),
      q = path[b] - path[a],
      sa = path[n] - path[a],
      sb = path[b] - path[n];
    const lambda = la + lb - l > 1e-12 ? Math.min(1, Math.max(0, (sa + sb - l) / (la + lb - l))) : 1;
    if (sa <= lambda * la) return la > 0 ? toward(A, p, sa / la) : A;
    if (sb <= lambda * lb) return lb > 0 ? toward(B, p, sb / lb) : B;
    expect(q).toBe(sa + sb);
    return toward(toward(A, p, lambda), toward(B, p, lambda), (sa - lambda * la) / (sa + sb - lambda * la - lambda * lb));
  });
}

describe('path envelope', () => {
  it('never changes a displacement by more than the budget of its point in the step, and not at all where that is 0', () => {
    let changed = 0,
      held = 0,
      movedInHold = 0,
      excess = -Infinity;
    for (const seed of SEEDS) {
      const s = sample(seed),
        out = run(s);
      for (let v = 0; v < POINTS; v++) {
        const budgets = budgetsOf(s, v);
        for (let f = 1; f < FRAMES; f++) {
          const d = dist(out[f], out[f - 1], 3 * v);
          if (budgets[f] === 0) {
            held++;
            movedInHold = Math.max(movedInHold, d);
          } else excess = Math.max(excess, d - budgets[f]);
          if (dist(out[f], s.own[f], 3 * v) > 0) changed++;
        }
      }
    }
    expect(movedInHold).toBe(0);
    expect(excess).toBeLessThan(1e-16);
    // the tracks are hard ones: most frames could not keep their own displacement
    expect(changed).toBeGreaterThan(10_000);
    expect(held).toBeGreaterThan(3_000);
  });

  it('gives the bits of the definition written down again without shortcuts', () => {
    for (const seed of SEEDS.slice(0, 60)) {
      const s = sample(seed, seed % 3 === 0),
        out = run(s);
      for (let i = 0; i < 3 * POINTS; i += 3) {
        const want = reference(s, i);
        const got = out.map((c) => Array.from(c.subarray(i, i + 3)));
        expect(got, `seed ${seed}, point ${i / 3}`).toEqual(want);
      }
    }
  });

  it('keeps the frame’s own displacement, bit for bit, where every step keeps its budget', () => {
    const slow = Array.from({ length: FRAMES }, (_, f) => [0.02 * Math.sin(f / 3), 0.01 * Math.cos(f / 5), 0.001 * f, 0, 0, 0]);
    const at = pathEnvelope(even(slow, CAP));
    for (let f = 0; f < FRAMES; f++) {
      const r = at(f);
      expect(Array.from(r.displacement)).toEqual(slow[f]);
      expect([r.raised, r.most, r.standsFor]).toEqual([0, 0, f]);
    }
  });

  it('is the smallest that keeps the budgets where the displacements have one direction, and never shorter than the frame’s own', () => {
    let off = 0,
      short = 0;
    for (const seed of SEEDS.slice(0, 60)) {
      const s = sample(seed, true),
        out = run(s);
      for (let i = 0; i < 3 * POINTS; i += 3) {
        const path = pathOf(budgetsOf(s, i / 3));
        for (let f = 0; f < FRAMES; f++) {
          const smallest = Math.max(...s.own.map((c, m) => size(c, i) - Math.abs(path[m] - path[f])));
          off = Math.max(off, Math.abs(size(out[f], i) - smallest));
          short = Math.max(short, size(s.own[f], i) - size(out[f], i));
        }
      }
    }
    expect(off).toBeLessThan(1e-15);
    expect(short).toBeLessThan(1e-15);
  });

  it('gives the same bits in any order and for a frame alone, reads the track once and in order, and hands out arrays of its own', () => {
    for (const seed of SEEDS.slice(0, 20)) {
      const s = sample(seed),
        inOrder = run(s);
      const backwards = pathEnvelope(trackOf(s));
      for (let f = FRAMES - 1; f >= 0; f--) expect(backwards(f).displacement).toEqual(inOrder[f]);
      for (const f of [0, 17, FRAMES - 1]) expect(pathEnvelope(trackOf(s))(f).displacement).toEqual(inOrder[f]);
      backwards(17).displacement.fill(5);
      for (const f of [16, 17, 18]) expect(backwards(f).displacement).toEqual(inOrder[f]);
    }
    const asked: string[] = [];
    const at = pathEnvelope({ first: 2, last: 6, own: (f) => (asked.push(`own ${f}`), [0, 0, 0.001 * f]), budget: (f) => (asked.push(`budget ${f}`), [f === 4 || f === 5 ? 0 : 0.01]) });
    expect(asked).toEqual([]);
    // frames 4 and 5 stand still: they are not solved, they have what frame 3 has
    expect([6, 5, 2, 4, 3].map((f) => [f, at(f).standsFor, at(f).displacement[2]])).toEqual([
      [6, 6, 0.006],
      [5, 3, 0.003],
      [2, 2, 0.002],
      [4, 3, 0.003],
      [3, 3, 0.003],
    ]);
    expect(asked).toEqual(['own 2', 'budget 3', 'own 3', 'budget 4', 'budget 5', 'budget 6', 'own 6']);
  });

  it('leads a displacement of one frame in and out, and does not start or end it at once at the ends of the track', () => {
    const tap = (frames: number, where: number): number[] => {
      const at = pathEnvelope(
        even(
          Array.from({ length: frames }, (_, f) => [0, f === where ? 0.02 : 0, 0]),
          CAP,
        ),
      );
      return Array.from({ length: frames }, (_, f) => +(at(f).displacement[1] * 1000).toFixed(6));
    };
    expect(tap(9, 4)).toEqual([0, 0, 4, 12, 20, 12, 4, 0, 0]);
    expect(tap(5, 0)).toEqual([20, 12, 4, 0, 0]);
    expect(tap(5, 4)).toEqual([0, 0, 4, 12, 20]);
    expect(tap(2, 1)).toEqual([12, 20]);
    expect(tap(1, 0)).toEqual([20]);
  });

  it('gives each point its own way: one that has little budget lets go slowly while its neighbour lets go at once', () => {
    // the displacements of frame 1 are gone at frame 2; the first point may change by 8 mm a step, the second by 1 mm
    const own = [0, 0.004, 0, 0, 0, 0].map((x) => [x, 0, 0, x, 0, 0]);
    const at = pathEnvelope({ first: 0, last: 5, own: (f) => own[f], budget: () => [CAP, 0.001] });
    const mm = (k: number): number[] => own.map((_, f) => +(1000 * at(f).displacement[k]).toFixed(6));
    expect([mm(0), mm(3)]).toEqual([
      [0, 4, 0, 0, 0, 0],
      [3, 4, 3, 2, 1, 0],
    ]);
    expect([at(1), at(2)].map((r) => [r.raised, +(1000 * r.most).toFixed(6)])).toEqual([
      [0, 0],
      [1, 3],
    ]);
  });

  it('holds one displacement through a stretch with no budget: the longest of a point that stands still while others move', () => {
    // point 0 has no budget from frame 1 to 4 and its own displacements creep; point 1 moves all the time
    const creep = [0, 0.01, 0.011, 0.012, 0.01, 0];
    const at = pathEnvelope({ first: 0, last: 5, own: (f) => [creep[f], 0, 0, 0, 0, 0], budget: (f) => [f === 1 || f === 5 ? CAP : 6e-16, CAP] });
    const out = creep.map((_, f) => at(f).displacement[0]);
    expect(out.slice(1, 5)).toEqual([0.012, 0.012, 0.012, 0.012]);
    expect(out[0]).toBeCloseTo(0.004, 11);
    expect(out[5]).toBeCloseTo(0.004, 11);
  });

  it('refuses a frame that is not one of the track, a track without frames and budgets for other points', () => {
    const track: EnvelopeTrack = { first: 2, last: 4, own: () => new Float64Array(3), budget: () => [0.01] };
    const at = pathEnvelope(track);
    for (const f of [1, 5, 2.5, NaN]) expect(() => at(f)).toThrow('is not a whole frame of 2..4');
    expect(() => pathEnvelope({ ...track, last: 1 })).toThrow('first ≤ last');
    expect(() => pathEnvelope({ ...track, budget: () => [0.01, 0.01] })(2)).toThrow('1 points and 2 budgets');
  });
});
