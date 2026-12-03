import { describe, expect, it } from 'vitest';
import { defaultFStop, dofAperture } from '../src/engines/render/runtime/optics.js';

describe('camera optics', () => {
  it('shallower depth of field with longer lens, wider aperture and closer focus', () => {
    const base = dofAperture(50, 2.8, 1.5);
    expect(dofAperture(85, 2.8, 1.5)).toBeGreaterThan(base);
    expect(dofAperture(50, 8, 1.5)).toBeLessThan(base);
    expect(dofAperture(50, 2.8, 4)).toBeLessThan(base);
  });
  it('matches the thin-lens formula and clamps very close focus', () => {
    // f = 0.05 m, N = 2, s = 1 m: 0.0025 / (2 * 1 * 0.036) * 0.6
    expect(dofAperture(50, 2, 1)).toBeCloseTo((0.0025 / 0.072) * 0.6, 6);
    expect(dofAperture(50, 2, 0.05)).toBe(dofAperture(50, 2, 0.3));
  });
  it('defaults to f/2.8 on close sizes only', () => {
    expect(defaultFStop('close')).toBe(2.8);
    expect(defaultFStop('extreme-close')).toBe(2.8);
    expect(defaultFStop('wide')).toBe(4);
  });
});
