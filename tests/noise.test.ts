import { describe, expect, it } from 'vitest';
import { fidelity } from '../src/engines/qc/noise.js';

const img = (w: number, h: number, f: (i: number) => number) => ({ width: w, height: h, data: Uint8Array.from({ length: w * h * 3 }, (_, i) => f(Math.floor(i / 3))) });

describe('fidelity against a reference', () => {
  it('is infinite PSNR and ratio 1 for an identical image', () => {
    const a = img(4, 4, (i) => i * 10);
    expect(fidelity(a, a)).toEqual({ psnr: Infinity, rmse: 0, meanRatio: 1 });
  });

  it('measures a uniform offset as bias: rmse = offset, PSNR from it', () => {
    const ref = img(8, 8, () => 100);
    const f = fidelity(
      img(8, 8, () => 110),
      ref,
    );
    expect(f.rmse).toBeCloseTo(10, 6);
    expect(f.psnr).toBeCloseTo(10 * Math.log10((255 * 255) / 100), 2);
    expect(f.meanRatio).toBeCloseTo(1.1, 3);
  });

  it('measures zero-mean noise as error without bias', () => {
    const ref = img(8, 8, () => 100);
    const f = fidelity(
      img(8, 8, (i) => (i % 2 ? 105 : 95)),
      ref,
    );
    expect(f.rmse).toBeCloseTo(5, 6);
    expect(f.meanRatio).toBe(1);
  });

  it('refuses images of different sizes', () => {
    expect(() =>
      fidelity(
        img(2, 2, () => 0),
        img(2, 3, () => 0),
      ),
    ).toThrow(/size/);
  });
});
