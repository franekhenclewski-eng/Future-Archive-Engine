import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { solveTwoBone } from '../src/engines/character/runtime/skinned.js';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

describe('two-bone IK (shared identity model legs and arms)', () => {
  it('keeps the knee on the side it already bends to (regression: knees bent backwards)', () => {
    // hip at 1 m, knee bent forward (+z), ankle below the hip
    const A = v(0, 1, 0);
    const B = v(0, 0.55, 0.1);
    const C = v(0, 0.1, 0);
    const target = v(0, 0.5, 0.35); // a seated foot: forward and up
    const { knee, end } = solveTwoBone(A, B, C, target);
    expect(knee.z).toBeGreaterThan(A.z + 0.2); // forward of the hip, not behind
    expect(knee.distanceTo(A)).toBeCloseTo(A.distanceTo(B), 6);
    expect(end.distanceTo(knee)).toBeCloseTo(B.distanceTo(C), 6);
    expect(end.distanceTo(target)).toBeLessThan(1e-6);
  });

  it('bends a straight chain towards the hint', () => {
    const A = v(0, 1, 0);
    const B = v(0, 0.55, 0);
    const C = v(0, 0.1, 0);
    expect(solveTwoBone(A, B, C, v(0, 0.3, 0), v(0, 0, 1)).knee.z).toBeGreaterThan(0.1);
    expect(solveTwoBone(A, B, C, v(0, 0.3, 0), v(0, 0, -1)).knee.z).toBeLessThan(-0.1);
  });

  it('reaches as far as the chain allows for an unreachable target', () => {
    const { end } = solveTwoBone(v(0, 1, 0), v(0, 0.55, 0.05), v(0, 0.1, 0), v(0, -2, 0));
    expect(end.y).toBeGreaterThan(0.09);
    expect(end.y).toBeLessThan(0.11);
  });
});
