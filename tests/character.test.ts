import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { solveArm } from '../src/engines/character/runtime/ik.js';
import { JOINTS, walkClip, idleClip, operateClip, recoilClip, EXPRESSIONS } from '../src/engines/character/runtime/clips.js';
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
    const miss = solveArm(c, target, 1);
    c.chest.updateMatrixWorld(true);
    const w = wrist.getWorldPosition(new THREE.Vector3());
    expect(miss).toBe(0);
    expect(w.distanceTo(target)).toBeLessThan(0.01);
  });
  it('elbow bends forward-down, never backwards through the arm', () => {
    const { c } = chain(1);
    solveArm(c, new THREE.Vector3(0.4, 1.2, 0.3), 1);
    const e = new THREE.Euler().setFromQuaternion(c.elbow.quaternion, 'YXZ');
    expect(e.x).toBeLessThan(0);
  });
  it('reports how far an unreachable target is', () => {
    const { c } = chain(1);
    expect(solveArm(c, new THREE.Vector3(0, 1.4, 2), 1)).toBeGreaterThan(1);
  });
});

describe('animation clips', () => {
  it('produce finite poses over time', () => {
    for (let t = 0; t < 6; t += 0.37) {
      for (const p of [walkClip(t * 0.8, 1, t), idleClip(t, 3), operateClip(t, 2), recoilClip(t, t)]) {
        for (const j of JOINTS) expect(p.r[j].every(Number.isFinite)).toBe(true);
        expect([...p.handL, ...p.handR].every((v) => Number.isFinite(v) && v >= -0.01 && v <= 1.2)).toBe(true);
      }
    }
  });
  it('walk: legs alternate and the trailing foot rolls onto the toes at push-off', () => {
    const a = walkClip(0.1, 1, 0);
    const b = walkClip(0.6, 1, 0);
    expect(Math.sign(a.r.hipL[0])).toBe(-Math.sign(b.r.hipL[0]));
    const pushOff = [0.45, 0.5, 0.55].map((ph) => walkClip(ph, 1, 0).r.toeL[0]);
    expect(Math.min(...pushOff)).toBeLessThan(-0.1);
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
