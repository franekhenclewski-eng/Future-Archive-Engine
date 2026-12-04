import { describe, expect, it } from 'vitest';
import { horizontalFov, inFrame, lensToFov, projectPoint } from '../src/core/framing.js';

describe('pure camera projection', () => {
  it('portrait optics: 32 mm sees ~59° vertically but only ~35° horizontally', () => {
    expect(lensToFov(32)).toBeCloseTo(58.7, 1);
    expect(horizontalFov(32)).toBeCloseTo(35.0, 0);
  });

  it('reproduces the ARCHIVE 001 S08 root cause: the tech stood ~46° off axis, outside a ±17.5° frame', () => {
    const cam: [number, number, number] = [-1.55, 1.6, -2.15];
    const target: [number, number, number] = [-3.3, 1.2, -0.5];
    const oldTech: [number, number, number] = [-1.6, 1.3, 0.5];
    expect(inFrame(cam, target, 32, oldTech, 0)).toBe(false);
    // the corrected position lands in the left third, as FAE.inspect measured (head NDC x ≈ −0.65 … −0.77)
    const q = projectPoint(cam, target, 32, [-3.23, 1.62, 0.19]);
    expect(q.inFront).toBe(true);
    expect(q.x).toBeGreaterThan(-0.85);
    expect(q.x).toBeLessThan(-0.55);
  });

  it('points behind the camera are never in frame', () => {
    expect(inFrame([0, 1.6, 0], [0, 1.6, -5], 35, [0, 1.6, 2])).toBe(false);
    expect(inFrame([0, 1.6, 0], [0, 1.6, -5], 35, [0, 1.6, -3])).toBe(true);
  });
});
