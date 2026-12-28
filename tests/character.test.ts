import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { layArm } from '../src/engines/character/runtime/ik.js';
import { JOINTS, RUN_UPPER, runClip, walkClip, idleClip, operateClip, recoilClip, EXPRESSIONS } from '../src/engines/character/runtime/clips.js';
import { GRIPS } from '../src/engines/character/runtime/hand.js';
import { characters, OUTFIT_BASES, HEADGEAR, GEAR } from '../src/engines/character/characters.js';

function chain(side: 1 | -1) {
  const chest = new THREE.Group();
  chest.position.set(0, 1.4, 0);
  chest.rotation.y = 0.4; // the solver must work in the chest frame
  const shoulder = new THREE.Group();
  shoulder.position.set(side * 0.19, 0.0, 0);
  chest.add(shoulder);
  const elbow = new THREE.Group();
  elbow.position.y = -0.31;
  shoulder.add(elbow);
  const wrist = new THREE.Group();
  wrist.position.y = -0.26;
  elbow.add(wrist);
  chest.updateMatrixWorld(true);
  return { c: { chest, shoulder, elbow, upper: 0.31, fore: 0.26, side }, wrist };
}

describe('arm IK', () => {
  it.each([
    [1, [0.4, 1.1, 0.3]],
    [-1, [-0.1, 1.0, 0.45]],
    [1, [0.25, 1.55, 0.3]],
    [-1, [-0.35, 0.9, 0.15]],
  ] as Array<[1 | -1, [number, number, number]]>)('wrist reaches a target in range (side %i → %j)', (side, p) => {
    const { c, wrist } = chain(side);
    const target = new THREE.Vector3(...p);
    const miss = layArm(c, target, 1);
    c.chest.updateMatrixWorld(true);
    const w = wrist.getWorldPosition(new THREE.Vector3());
    expect(miss).toBe(0);
    expect(w.distanceTo(target)).toBeLessThan(0.01);
  });
  // regression: an arm lets go of what is behind the body (GIVE_UP), and must not do so to anything in front of it
  it('reaches everything in front of the body, across it and up', () => {
    for (const side of [1, -1] as const)
      for (let across = -80; across <= 40; across += 20)
        for (let up = -60; up <= 60; up += 20)
          for (const far of [0.3, 0.42, 0.55]) {
            const { c, wrist } = chain(side);
            const [a, u] = [THREE.MathUtils.degToRad(-side * across), THREE.MathUtils.degToRad(up)];
            const target = c.chest.localToWorld(new THREE.Vector3(Math.sin(a) * Math.cos(u), Math.sin(u), Math.cos(a) * Math.cos(u)).multiplyScalar(far).add(c.shoulder.position));
            layArm(c, target, 1);
            c.chest.updateMatrixWorld(true);
            expect(wrist.getWorldPosition(new THREE.Vector3()).distanceTo(target)).toBeLessThan(0.001);
          }
  });
  it('elbow bends forward-down, never backwards through the arm', () => {
    const { c } = chain(1);
    layArm(c, new THREE.Vector3(0.4, 1.2, 0.3), 1);
    const e = new THREE.Euler().setFromQuaternion(c.elbow.quaternion, 'YXZ');
    expect(e.x).toBeLessThan(0);
  });
  it('reports how far an unreachable target is', () => {
    const { c } = chain(1);
    expect(layArm(c, new THREE.Vector3(0, 1.4, 2), 1)).toBeGreaterThan(1);
  });
});

describe('animation clips', () => {
  it('produce finite poses over time', () => {
    for (let t = 0; t < 6; t += 0.37) {
      for (const p of [walkClip(t * 0.8, 1, t), runClip(t * 1.3, t), idleClip(t, 3), operateClip(t, 2), recoilClip(t, t)]) {
        for (const j of JOINTS) expect(p.r[j].every(Number.isFinite)).toBe(true);
        expect([...p.handL, ...p.handR].every((v) => Number.isFinite(v) && v >= -0.01 && v <= 1.2)).toBe(true);
      }
    }
  });
  it('run: each arm swings 30 degrees to both sides of the trunk against the leg of its side, on elbows bent 70 to 95 degrees', () => {
    const deg = (rad: number) => (rad * 180) / Math.PI;
    // phase 0 is a left heel strike: the left leg and the right arm are in front (x < 0 swings a limb forward)
    const [left, right] = [runClip(0, 0), runClip(0.5, 0)];
    expect([left, right].map((p) => deg(p.r.shoulderR[0]))).toEqual([expect.closeTo(-30, 6), expect.closeTo(30, 6)]);
    expect([left, right].map((p) => deg(p.r.shoulderL[0]))).toEqual([expect.closeTo(30, 6), expect.closeTo(-30, 6)]);
    expect([left, right].map((p) => -deg(p.r.elbowR[0]))).toEqual([expect.closeTo(RUN_UPPER.elbow[1], 6), expect.closeTo(RUN_UPPER.elbow[0], 6)]);
    expect(deg(left.r.spine[0])).toBeCloseTo(RUN_UPPER.lean, 6);
    // regression: half closed fingers beside the thumb, which stands up, made a thumbs-up of every forward swing
    for (const hand of [left.handL, left.handR, right.handL, right.handR]) expect(hand).toEqual(GRIPS.relaxed);
    // the arms of the walk swing on the same side at the same phase, so the blend over a change of gait does not turn them round
    expect(Math.sign(walkClip(0, 1.4, 0).r.shoulderR[0] - 0.04)).toBe(-1);
  });
  it('grips and expressions stay in range', () => {
    for (const g of Object.values(GRIPS)) expect(g.every((v) => v >= 0 && v <= 1)).toBe(true);
    for (const e of Object.values(EXPRESSIONS)) expect(e.every((v) => v >= 0 && v <= 1)).toBe(true);
  });
});

describe('character library', () => {
  it('every character uses known outfit parts and plausible proportions', () => {
    for (const c of Object.values(characters)) {
      expect(OUTFIT_BASES[c.outfit.base]).toBeTruthy();
      expect(HEADGEAR[c.outfit.headgear]).toBeTruthy();
      for (const g of c.outfit.gear) expect(GEAR[g]).toBeTruthy();
      expect(c.height).toBeGreaterThan(1.5);
      expect(c.height).toBeLessThan(2.0);
      if (c.outfit.headgear === 'helmet-visor') expect(c.outfit.visor).toBeTruthy();
    }
  });
});
