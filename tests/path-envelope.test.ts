/** Displacements in time that never change faster than a budget (src/core/path-envelope.ts). */
import { describe, expect, it } from 'vitest';
import { prng } from '../src/core/math.js';
import { pathEnvelope, type EnvelopeOptions, type EnvelopeTrack } from '../src/core/path-envelope.js';

const OPTIONS: EnvelopeOptions = { share: 0.8, cap: 0.008, reach: 0.05 };
const FRAMES = 40,
  POINTS = 3;

interface Sample {
  own: Float64Array[];
  motion: number[];
}
/**
 * A track with what a contact solver gives: displacements that jump, stay or creep, up to 38 mm long, over steps from
 * standing still (exactly, or by rounding noise) to 12 mm. With `straight` a point's displacements all have one direction.
 */
function sample(seed: number, straight = false): Sample {
  const next = prng(seed);
  const motion = Array.from({ length: FRAMES }, () => (next() < 0.2 ? (next() < 0.5 ? 0 : 7e-16) : 0.012 * next()));
  const own = motion.map(() => new Float64Array(3 * POINTS));
  for (let v = 0; v < POINTS; v++) {
    const axis = [next() - 0.5, next() - 0.5, next() - 0.5],
      spread = straight ? 0 : 1.5 * next();
    let r = 0;
    for (let f = 0; f < FRAMES; f++) {
      if (f > 0 && motion[f] < 1e-12) {
        own[f].set(own[f - 1].subarray(3 * v, 3 * v + 3), 3 * v);
        continue;
      }
      r = next() < 0.35 ? (next() < 0.4 ? 0 : 0.038 * next()) : Math.max(0, r + 0.004 * (next() - 0.5));
      const d = axis.map((x) => x + spread * (next() - 0.5)),
        l = Math.hypot(...d);
      own[f].set(
        d.map((x) => (x / l) * r),
        3 * v,
      );
    }
  }
  return { own, motion };
}
const trackOf = (s: Sample): EnvelopeTrack => ({ first: 0, last: s.own.length - 1, own: (f) => s.own[f], motion: (f) => s.motion[f] });
const run = (s: Sample, o = OPTIONS): Float64Array[] => {
  const at = pathEnvelope(trackOf(s), o);
  return s.own.map((_, f) => at(f).displacement);
};
const budgetsOf = (s: Sample, o = OPTIONS): number[] => s.motion.map((m, f) => (f ? Math.floor(Math.min(o.share * m, o.cap) * 2 ** 40) / 2 ** 40 : 0));
const pathOf = (budgets: readonly number[]): number[] => budgets.reduce<number[]>((p, b, f) => [...p, f ? p[f - 1] + b : 0], []);
const dist = (a: ArrayLike<number>, b: ArrayLike<number>, i: number): number => Math.sqrt((a[i] - b[i]) ** 2 + (a[i + 1] - b[i + 1]) ** 2 + (a[i + 2] - b[i + 2]) ** 2);
const size = (a: ArrayLike<number>, i: number): number => Math.sqrt(a[i] ** 2 + a[i + 1] ** 2 + a[i + 2] ** 2);
const SEEDS = Array.from({ length: 200 }, (_, i) => i + 1);

/** The definition written down again, frame against every frame, without the shortcuts of the code under test. */
function reference(s: Sample, i: number): number[][] {
  const path = pathOf(budgetsOf(s));
  const lead = path.map((x) => path.indexOf(x)); // of frames at the same path, the first
  const stops = [...new Set(lead)];
  const c = (f: number): number[] => Array.from(s.own[f].subarray(i, i + 3));
  const len = (x: number[]): number => Math.sqrt(x[0] * x[0] + x[1] * x[1] + x[2] * x[2]);
  const minus = (x: number[], y: number[]): number[] => x.map((q, k) => q - y[k]);
  const toward = (x: number[], y: number[], w: number): number[] => x.map((q, k) => q + (y[k] - q) * w);
  const anchors = stops.filter((n) =>
    stops.every((m) => {
      const longer = len(c(m)) > len(c(n)) || (len(c(m)) === len(c(n)) && m < n);
      return !longer || len(minus(c(n), c(m))) <= Math.abs(path[m] - path[n]);
    }),
  );
  return lead.map((n) => {
    if (anchors.includes(n)) return c(n);
    const a = anchors.filter((x) => x < n).at(-1),
      b = anchors.find((x) => x > n);
    const inside = stops.filter((x) => (a === undefined || x > a) && (b === undefined || x < b));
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
    const lambda = la + lb - l > 1e-12 ? Math.min(1, Math.max(0, (q - l) / (la + lb - l))) : 1;
    if (sa <= lambda * la) return la > 0 ? toward(A, p, sa / la) : A;
    if (sb <= lambda * lb) return lb > 0 ? toward(B, p, sb / lb) : B;
    return toward(toward(A, p, lambda), toward(B, p, lambda), (sa - lambda * la) / (q - lambda * la - lambda * lb));
  });
}

describe('path envelope', () => {
  it('never changes a displacement by more than the budget of the step, and not at all in a hold', () => {
    let changed = 0,
      held = 0,
      movedInHold = 0,
      excess = -Infinity;
    for (const seed of SEEDS) {
      const s = sample(seed),
        out = run(s),
        budgets = budgetsOf(s);
      for (let f = 1; f < FRAMES; f++)
        for (let i = 0; i < 3 * POINTS; i += 3) {
          const d = dist(out[f], out[f - 1], i);
          if (budgets[f] === 0) {
            held++;
            movedInHold = Math.max(movedInHold, d);
          } else excess = Math.max(excess, d - budgets[f]);
          if (dist(out[f], s.own[f], i) > 0) changed++;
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
    // 10 mm of motion a step: a displacement may change by 8 mm
    const slow: Sample = { motion: new Array(FRAMES).fill(0.01), own: Array.from({ length: FRAMES }, (_, f) => Float64Array.of(0.02 * Math.sin(f / 3), 0.01 * Math.cos(f / 5), 0.001 * f, 0, 0, 0)) };
    const at = pathEnvelope(trackOf(slow), OPTIONS);
    for (let f = 0; f < FRAMES; f++) {
      const r = at(f);
      expect(r.displacement).toEqual(slow.own[f]);
      expect(r.displacement).not.toBe(slow.own[f]);
      expect([r.raised, r.most, r.tooLong]).toEqual([0, 0, []]);
    }
  });

  it('is the smallest that keeps the budgets where the displacements have one direction, and never shorter than the frame’s own', () => {
    let off = 0,
      short = 0;
    for (const seed of SEEDS.slice(0, 60)) {
      const s = sample(seed, true),
        out = run(s),
        path = pathOf(budgetsOf(s));
      for (let i = 0; i < 3 * POINTS; i += 3)
        for (let f = 0; f < FRAMES; f++) {
          const smallest = Math.max(...s.own.map((c, m) => size(c, i) - Math.abs(path[m] - path[f])));
          off = Math.max(off, Math.abs(size(out[f], i) - smallest));
          short = Math.max(short, size(s.own[f], i) - size(out[f], i));
        }
    }
    expect(off).toBeLessThan(1e-15);
    expect(short).toBeLessThan(1e-15);
  });

  it('gives the same bits for a frame alone, in order and backwards, and reads only frames near it', () => {
    for (const seed of SEEDS.slice(0, 20)) {
      const s = sample(seed),
        inOrder = run(s);
      const backwards = pathEnvelope(trackOf(s), OPTIONS);
      for (let f = FRAMES - 1; f >= 0; f--) expect(backwards(f).displacement).toEqual(inOrder[f]);
      for (const f of [0, 17, FRAMES - 1]) expect(pathEnvelope(trackOf(s), OPTIONS)(f).displacement).toEqual(inOrder[f]);
    }
    const asked: number[] = [];
    const fast: EnvelopeTrack = { first: 0, last: 999, own: (f) => (asked.push(f), Float64Array.of(f === 500 ? 0.02 : 0, 0, 0)), motion: () => 0.05 };
    const r = pathEnvelope(fast, OPTIONS)(498);
    // 8 mm a step: the 50 mm of `reach` are 7 frames to each side, and as far from the anchors the frame lies between
    expect(r.displacement[0]).toBeCloseTo(0.004, 11);
    expect(new Set(asked)).toEqual(new Set(r.reads));
    expect(Math.min(...r.reads)).toBeGreaterThan(480);
    expect(Math.max(...r.reads)).toBeLessThan(515);
  });

  it('leads a displacement of one frame in and out, and does not start or end it at once at the ends of the track', () => {
    const tap = (frames: number, where: number): number[] => {
      const at = pathEnvelope({ first: 0, last: frames - 1, own: (f) => Float64Array.of(0, f === where ? 0.02 : 0, 0), motion: () => 0.1 }, OPTIONS);
      return Array.from({ length: frames }, (_, f) => +(at(f).displacement[1] * 1000).toFixed(9));
    };
    expect(tap(9, 4)).toEqual([0, 0, 4, 12, 20, 12, 4, 0, 0]);
    expect(tap(5, 0)).toEqual([20, 12, 4, 0, 0]);
    expect(tap(5, 4)).toEqual([0, 0, 4, 12, 20]);
    expect(tap(2, 1)).toEqual([12, 20]);
    expect(tap(1, 0)).toEqual([20]);
  });

  it('holds one displacement through a still stretch, the one of its first frame', () => {
    // the displacements in the hold differ in their last bits, as those of a pose held by a motion engine do
    const noisy = [0, 0.01, 0.01 + 1e-17, 0.01 - 1e-17, 0.01, 0];
    const at = pathEnvelope({ first: 0, last: 5, own: (f) => Float64Array.of(noisy[f], 0, 0), motion: (f) => (f === 1 || f === 5 ? 0.05 : 6e-16) }, OPTIONS);
    const out = noisy.map((_, f) => at(f).displacement[0]);
    expect(out.slice(1, 5)).toEqual([0.01, 0.01, 0.01, 0.01]);
    expect(out[0]).toBeCloseTo(0.002, 11);
    expect(out[5]).toBeCloseTo(0.002, 11);
  });

  it('names displacements longer than it looks for', () => {
    const at = pathEnvelope({ first: 0, last: 3, own: (f) => Float64Array.of(0, 0, 0, f === 2 ? 0.06 : 0, 0, 0), motion: () => 0.1 }, OPTIONS);
    expect(at(0).tooLong).toEqual([{ frame: 2, points: 1, longest: 0.06 }]);
  });

  it('refuses a frame that is not one of the track, and options without sense', () => {
    const track: EnvelopeTrack = { first: 2, last: 4, own: () => new Float64Array(3), motion: () => 0.01 };
    const at = pathEnvelope(track, OPTIONS);
    for (const f of [1, 5, 2.5, NaN]) expect(() => at(f)).toThrow('is not a whole frame of 2..4');
    expect(() => pathEnvelope({ ...track, last: 1 }, OPTIONS)).toThrow('first ≤ last');
    expect(() => pathEnvelope(track, { ...OPTIONS, reach: 0 })).toThrow('reach must be above 0');
  });
});
