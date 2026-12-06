import { describe, expect, it } from 'vitest';
import { flickerIndex, temporalAgainstReference, type ImageLike } from '../src/engines/qc/index.js';

const W = 32;
const H = 16;
/** grey frame from a per-pixel function */
const frame = (f: (x: number, y: number) => number): ImageLike => {
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const v = Math.max(0, Math.min(255, Math.round(f(x, y))));
      data.set([v, v, v], (y * W + x) * 3);
    }
  return { width: W, height: H, data };
};
/** a bright bar moving one pixel per frame across a mid-grey background (left half static) */
const moving = (t: number, noise = 0, seed = 1) =>
  frame((x, y) => {
    const base = x >= W / 2 && x - W / 2 === t ? 220 : 100;
    const r = Math.sin((x * 12.9898 + y * 78.233 + t * 37.719 + seed) * 43758.5453) % 1;
    return base + noise * r;
  });

describe('temporal metrics against a reference', () => {
  it('a sequence equal to its reference has no temporal error and no flicker, whatever moves', () => {
    const ref = [0, 1, 2, 3, 4].map((t) => moving(t));
    const m = temporalAgainstReference(ref, ref);
    expect(m.temporalError).toBe(0);
    expect(m.staticFlicker).toBe(0);
    expect(m.psnrMean).toBe(Infinity);
    expect(m.staticFraction).toBeGreaterThan(0.4);
  });

  it('a constant bias lowers the still PSNR but is not temporal error', () => {
    const ref = [0, 1, 2, 3].map((t) => moving(t));
    const biased = [0, 1, 2, 3].map((t) => frame((x, y) => (x >= W / 2 && x - W / 2 === t ? 220 : 100) + 6 + 0 * y));
    const m = temporalAgainstReference(biased, ref);
    expect(m.psnrMean).toBeLessThan(40);
    expect(m.temporalError).toBe(0);
    expect(m.staticFlicker).toBe(0);
  });

  it('per-frame noise that changes every frame shows as temporal error and static flicker', () => {
    const ref = [0, 1, 2, 3, 4, 5].map((t) => moving(t));
    const noisy = [0, 1, 2, 3, 4, 5].map((t) => moving(t, 8, t * 7 + 3));
    const quiet = [0, 1, 2, 3, 4, 5].map((t) => moving(t, 2, t * 7 + 3));
    const a = temporalAgainstReference(noisy, ref);
    const b = temporalAgainstReference(quiet, ref);
    expect(a.temporalError).toBeGreaterThan(b.temporalError);
    expect(a.staticFlicker).toBeGreaterThan(b.staticFlicker);
    expect(a.staticFlicker).toBeGreaterThan(1);
    expect(a.staticFlickerReference).toBe(0);
  });

  it('a frame that pumps exposure shows as mean drift', () => {
    const ref = [0, 1, 2, 3].map((t) => moving(t));
    const pump = [0, 1, 2, 3].map((t) => frame((x) => (x >= W / 2 && x - W / 2 === t ? 220 : 100) * (t === 2 ? 1.2 : 1)));
    expect(temporalAgainstReference(pump, ref).meanDrift).toBeGreaterThan(0.05);
  });

  it('refuses sequences that do not match', () => {
    expect(() => temporalAgainstReference([moving(0)], [moving(0), moving(1)])).toThrow(/frames/);
    expect(() => temporalAgainstReference([], [])).toThrow(/empty/);
  });
});

describe('no-reference flicker index', () => {
  it('is zero for a still and for a steady linear fade, high for alternating frames', () => {
    const still = [0, 0, 0, 0].map(() => moving(0));
    expect(flickerIndex(still).secondDifference).toBe(0);
    const fade = [0, 1, 2, 3, 4].map((t) => frame(() => 80 + 10 * t));
    expect(flickerIndex(fade).secondDifference).toBe(0);
    const blink = [0, 1, 2, 3, 4].map((t) => frame(() => (t % 2 ? 110 : 90)));
    const f = flickerIndex(blink);
    expect(f.secondDifference).toBeGreaterThan(30);
    expect(f.maxMeanJump).toBe(20);
  });
});
