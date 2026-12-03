import { describe, expect, it } from 'vitest';
import { ease, fbm1, hashString, prng, sampleTrack } from '../src/core/math.js';

describe('math', () => {
  it('sampleTrack holds before the first key and after the last', () => {
    const tr = [
      [1, 10],
      [2, 20],
    ] as never;
    expect(sampleTrack(tr, 0)).toBe(10);
    expect(sampleTrack(tr, 3)).toBe(20);
    expect(sampleTrack(tr, 1.5)).toBeCloseTo(15, 6);
  });

  it('sampleTrack applies the easing of the destination key', () => {
    const tr = [
      [0, 0],
      [1, 1, 'easeInOutCubic'],
    ] as never;
    expect(sampleTrack(tr, 0.5)).toBeCloseTo(ease('easeInOutCubic', 0.5), 6);
    expect(sampleTrack(tr, 0.25)).toBeLessThan(0.25);
  });

  it('easings map 0→0 and 1→1', () => {
    for (const e of ['linear', 'easeInQuad', 'easeOutCubic', 'easeInOutSine', 'easeInOutCubic', 'easeOutExpo'] as const) {
      expect(ease(e, 0)).toBeCloseTo(0, 6);
      expect(ease(e, 1)).toBeCloseTo(1, 6);
    }
  });

  it('prng and noise are deterministic', () => {
    const a = prng(42);
    const b = prng(42);
    for (let i = 0; i < 5; i++) expect(a()).toBe(b());
    expect(fbm1(3.3, 7)).toBe(fbm1(3.3, 7));
    expect(hashString('signal')).toBe(hashString('signal'));
    expect(hashString('signal')).not.toBe(hashString('signals'));
  });
});
