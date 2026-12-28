/** The blend in time of values given at whole film frames (src/core/key-blend.ts). */
import { describe, expect, it } from 'vitest';
import { blendKeys, keySupport, keyTrack, type KeyTrack } from '../src/core/key-blend.js';
import { prng } from '../src/core/math.js';

const FRAMES = 12,
  VALUES = 30;

/** keys with values that no weighted sum gives back exactly */
function noise(seed: number, frames = FRAMES, values = VALUES): Float64Array[] {
  const next = prng(seed);
  return Array.from({ length: frames }, () => Float64Array.from({ length: values }, () => (next() - 0.5) * 0.37));
}

const bytes = (a: Float64Array | Float32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('hex');
const worst = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.max(...Array.from(a, (v, i) => Math.abs(v - b[i])));
const TIMES = Array.from({ length: (FRAMES - 1) * 8 + 1 }, (_, i) => i / 8);

describe('key blend: the kernel', () => {
  it('is 1/6, 2/3, 1/6 of the keys around a whole frame', () => {
    expect(keySupport({ first: 0, last: 11 }, 5)).toEqual([
      { frame: 4, weight: 1 / 6 },
      { frame: 5, weight: 4 / 6 },
      { frame: 6, weight: 1 / 6 },
    ]);
    const keys = noise(1);
    const expected = keys[5].map((v, i) => keys[4][i] / 6 + (2 * v) / 3 + keys[6][i] / 6);
    expect(worst(blendKeys(keyTrack(keys), 5), expected)).toBeLessThan(1e-15);
  });

  it('has weights that sum to 1 at any time, and gives a straight line back', () => {
    const line = keyTrack(Array.from({ length: FRAMES }, (_, f) => Float64Array.of(0.4 - 0.07 * f)));
    for (const t of TIMES) {
      const support = keySupport(line, t);
      expect(support.reduce((s, k) => s + k.weight, 0)).toBeCloseTo(1, 14);
      expect(support.every((k) => k.weight > 0)).toBe(true);
      if (t >= 1 && t <= FRAMES - 2) expect(blendKeys(line, t)[0]).toBeCloseTo(0.4 - 0.07 * t, 14);
    }
  });

  it('stays inside the values of the keys it uses', () => {
    const keys = noise(2);
    for (const t of TIMES) {
      const used = keySupport({ first: 0, last: FRAMES - 1 }, t).map((k) => keys[k.frame]);
      blendKeys(keyTrack(keys), t).forEach((v, i) => {
        expect(v).toBeGreaterThanOrEqual(Math.min(...used.map((k) => k[i])) - 1e-15);
        expect(v).toBeLessThanOrEqual(Math.max(...used.map((k) => k[i])) + 1e-15);
      });
    }
  });

  it('is smooth through a whole frame: value, speed and acceleration agree from both sides', () => {
    const track = keyTrack(noise(3));
    const h = 1e-3;
    for (let f = 0; f < FRAMES; f++) {
      const [a2, a1, c, b1, b2] = [-2, -1, 0, 1, 2].map((k) => blendKeys(track, f + k * h));
      c.forEach((v, i) => {
        expect(Math.abs(b1[i] - a1[i])).toBeLessThan(2 * h);
        expect(Math.abs((b1[i] - v) / h - (v - a1[i]) / h)).toBeLessThan(3 * h);
        expect(Math.abs((b2[i] - 2 * b1[i] + v) / h ** 2 - (v - 2 * a1[i] + a2[i]) / h ** 2)).toBeLessThan(10 * h);
      });
    }
  });

  it('takes a jump of one frame down to two thirds of it', () => {
    const track = keyTrack([0, 0, 0, 0, 1, 1, 1, 1].map((v) => Float64Array.of(v)));
    const at = Array.from({ length: 8 }, (_, f) => blendKeys(track, f)[0]);
    const steps = at.slice(1).map((v, f) => v - at[f]);
    expect(Math.max(...steps)).toBeCloseTo(2 / 3, 14);
  });
});

describe('key blend: the spacing', () => {
  /** the cubic B-spline by its definition, a sum over the distance to each key: shares no code with keySupport */
  const kernel = (x: number) => {
    const d = Math.abs(x);
    return d >= 2 ? 0 : d >= 1 ? (2 - d) ** 3 / 6 : 2 / 3 - d * d + (d * d * d) / 2;
  };

  it('stretches the kernel: the weight of a key is that of its distance over the spacing', () => {
    for (const spacing of [1, 2, 3])
      for (const t of TIMES) {
        const support = keySupport({ first: -20, last: 40 }, t, spacing);
        expect(support.map((k) => k.frame)).toEqual([...support.map((k) => k.frame)].sort((a, b) => a - b));
        expect(support.reduce((s, k) => s + k.weight, 0)).toBeCloseTo(1, 14);
        for (let f = -20; f <= 40; f++) expect(support.find((k) => k.frame === f)?.weight ?? 0).toBeCloseTo(kernel((f - t) / spacing) / spacing, 14);
        if (Number.isInteger(t)) expect(support).toHaveLength(4 * spacing - 1);
      }
  });

  it('is 1 unless it is given, to the bit', () => {
    const track = keyTrack(noise(11));
    for (const t of TIMES) expect(bytes(blendKeys(track, t, 1))).toBe(bytes(blendKeys(track, t)));
  });

  it('spreads a jump over more frames, keeps equal keys to the bit and holds the ends', () => {
    const jump = keyTrack(Array.from({ length: 20 }, (_, f) => Float64Array.of(f < 10 ? 0 : 1, 0.1)));
    const largest = (spacing: number) => {
      const at = Array.from({ length: 20 }, (_, f) => blendKeys(jump, f, spacing));
      expect(at.every((k) => k[1] === 0.1)).toBe(true);
      expect([at[0][0], at[19][0]]).toEqual([0, 1]);
      return Math.max(...at.slice(1).map((k, f) => k[0] - at[f][0]));
    };
    expect(largest(1)).toBeCloseTo(2 / 3, 14);
    expect(largest(2)).toBeCloseTo(1 / 3, 14);
    expect(largest(3)).toBeCloseTo(2 / 9, 14);
  });
});

describe('key blend: equal neighbours', () => {
  it('returns the key bit for bit, at whole frames and between them', () => {
    // the values are ones that 1/6 a + 2/3 a + 1/6 a misses, so a plain weighted sum fails here
    const key = noise(4)[0];
    expect(key.some((v) => v / 6 + (2 * v) / 3 + v / 6 !== v)).toBe(true);
    key[0] = -0;
    key[1] = Number.MIN_VALUE;
    const track = keyTrack(Array.from({ length: FRAMES }, () => key.slice()));
    for (const t of [-3.5, ...TIMES, FRAMES + 2.25]) expect(bytes(blendKeys(track, t))).toBe(bytes(key));
  });

  it('does so for each component alone, and for Float32Array keys', () => {
    const keys = noise(5).map((k) => Float32Array.from(k));
    for (const k of keys) k.set(keys[0].subarray(0, 10));
    for (const t of TIMES) {
      const out = blendKeys(keyTrack(keys), t);
      expect(out).toBeInstanceOf(Float32Array);
      expect(bytes(out.slice(0, 10))).toBe(bytes(keys[0].slice(0, 10)));
      expect(out[20]).not.toBe(keys[Math.floor(t)][20]);
    }
  });

  it('gives a new array and leaves the keys as they are', () => {
    const keys = noise(6);
    const before = keys.map(bytes);
    const track = keyTrack(keys);
    for (const t of [0, 4, 4.5, 99]) blendKeys(track, t).fill(7);
    expect(keys.map(bytes)).toEqual(before);
  });
});

describe('key blend: no state and no lag', () => {
  it('gives the same bits in any order of frames, twice, and from a cold start', () => {
    const forward = keyTrack(noise(7));
    const reference = TIMES.map((t) => bytes(blendKeys(forward, t)));
    const next = prng(8);
    const shuffled = TIMES.map((t, i) => ({ t, i, r: next() })).sort((a, b) => a.r - b.r);
    for (const { t, i } of [...shuffled, ...[...shuffled].reverse()]) expect(bytes(blendKeys(forward, t))).toBe(reference[i]);
    TIMES.forEach((t, i) => {
      if (i % 9 === 0) expect(bytes(blendKeys(keyTrack(noise(7)), t))).toBe(reference[i]);
    });
  });

  it('gives the mirrored result on the mirrored track: neither side of a frame weighs more', () => {
    const keys = noise(9);
    const track = keyTrack(keys),
      mirrored = keyTrack([...keys].reverse());
    for (const t of TIMES) {
      const a = blendKeys(track, t),
        b = blendKeys(mirrored, FRAMES - 1 - t);
      if (Number.isInteger(t)) expect(bytes(a)).toBe(bytes(b));
      else expect(worst(a, b)).toBeLessThan(1e-15);
    }
  });

  it('asks only for the keys it uses, each once', () => {
    const keys = noise(10);
    const asked: number[] = [];
    const track: KeyTrack = {
      first: 0,
      last: FRAMES - 1,
      at: (f) => {
        asked.push(f);
        return keys[f];
      },
    };
    const askedAt = (t: number) => {
      asked.length = 0;
      blendKeys(track, t);
      return [...asked].sort((a, b) => a - b);
    };
    expect(askedAt(5)).toEqual([4, 5, 6]);
    expect(askedAt(5.5)).toEqual([4, 5, 6, 7]);
    expect(askedAt(0)).toEqual([0, 1]);
    expect(askedAt(FRAMES - 1)).toEqual([FRAMES - 2, FRAMES - 1]);
    expect(askedAt(-9)).toEqual([0]);
  });
});

describe('key blend: the ends of a track', () => {
  it('holds the first and the last key outside the track', () => {
    const keys = noise(11);
    const track = keyTrack(keys, 100);
    const last = 100 + FRAMES - 1;
    const held = (a: Float64Array, b: Float64Array) => a.map((v, i) => (5 * v + b[i]) / 6);
    expect(worst(blendKeys(track, 100), held(keys[0], keys[1]))).toBeLessThan(1e-15);
    expect(worst(blendKeys(track, last), held(keys[FRAMES - 1], keys[FRAMES - 2]))).toBeLessThan(1e-15);
    for (const t of [99, 98.5, -4]) expect(bytes(blendKeys(track, t))).toBe(bytes(keys[0]));
    for (const t of [last + 1, last + 1.5, 9999]) expect(bytes(blendKeys(track, t))).toBe(bytes(keys[FRAMES - 1]));
  });

  it('is the same as a longer track whose end keys are repeated', () => {
    const keys = noise(12);
    const long = keyTrack([keys[0], keys[0], keys[0], ...keys, keys[FRAMES - 1], keys[FRAMES - 1], keys[FRAMES - 1]], -3);
    for (const t of [-0.75, -0.5, 0, 0.25, 1, FRAMES - 1.5, FRAMES - 1, FRAMES - 0.5]) expect(worst(blendKeys(keyTrack(keys), t), blendKeys(long, t))).toBeLessThan(1e-15);
  });

  it('gives the only key of a track of one frame', () => {
    const [key] = noise(13);
    for (const t of [0, 0.5, 3]) expect(bytes(blendKeys(keyTrack([key]), t))).toBe(bytes(key));
  });
});

describe('key blend: refusals', () => {
  it('refuses keys of different lengths, in a list and when they are asked for', () => {
    const keys = [new Float64Array(6), new Float64Array(6), new Float64Array(9)];
    expect(() => keyTrack(keys)).toThrow(/frames 0 and 2 have 6 and 9 values/);
    const lazy: KeyTrack = { first: 0, last: 2, at: (f) => keys[f] };
    expect(() => blendKeys(lazy, 1)).toThrow(/frames 1 and 2 have 6 and 9 values/);
  });

  it('refuses keys of different kinds', () => {
    expect(() => keyTrack<Float64Array | Float32Array>([new Float64Array(3), new Float32Array(3)])).toThrow(/Float64Array and Float32Array/);
  });

  it('refuses a track without keys, a range that is not one and a time that is not a number', () => {
    expect(() => keyTrack([])).toThrow(/at least one key/);
    expect(() => keySupport({ first: 3, last: 2 }, 2)).toThrow(/first ≤ last/);
    expect(() => keySupport({ first: 0.5, last: 2.5 }, 1)).toThrow(/whole frames/);
    for (const t of [NaN, Infinity, -Infinity]) expect(() => keySupport({ first: 0, last: 2 }, t)).toThrow(/finite/);
    for (const spacing of [0, 1.5, -1, NaN]) expect(() => keySupport({ first: 0, last: 2 }, 1, spacing)).toThrow(/spacing/);
  });
});
