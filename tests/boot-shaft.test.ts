/**
 * The boot of the procedural character holds together at the ankle (runtime/outfits.ts shoe): the shaft goes with the
 * shin and stays closed at the foot, on steps, in a run and in a kneel. Rigid with the foot, it stood up empty while the
 * shin left it at the front by up to 54 degrees. Measured on the vertices of the drawn cylinder.
 */
import { describe, expect, it } from 'vitest';
import { shotEndSeconds } from '../src/core/timeline.js';
import { CASES, casesNamed, specFor } from '../src/cli/foot-contact.js';
import { characters, planShot } from '../src/engines/character/index.js';
import { build, buildShot, THREE } from './helpers/character-harness.js';

const SIDES = ['L', 'R'] as const;
type Joints = Record<string, import('three').Object3D>;

/** The shaft of one boot: the only cylinder on the leg below the knee. */
function shaftOf(J: Joints, side: 'L' | 'R') {
  const found = [...J[`knee${side}`].children, ...J[`ankle${side}`].children].filter((o) => (o as InstanceType<typeof THREE.Mesh>).geometry?.type === 'CylinderGeometry');
  expect(found).toHaveLength(1);
  return found[0] as InstanceType<typeof THREE.Mesh>;
}

/** World positions of the upper and the lower edge of the shaft. */
function edgesOf(shaft: InstanceType<typeof THREE.Mesh>) {
  shaft.updateWorldMatrix(true, false);
  const { height } = (shaft.geometry as InstanceType<typeof THREE.CylinderGeometry>).parameters;
  const pos = shaft.geometry.attributes.position;
  const edge = (y: number) => {
    const out: Array<InstanceType<typeof THREE.Vector3>> = [];
    for (let i = 0; i < pos.count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(pos, i);
      if (Math.abs(p.y - y) > 1e-6 || Math.hypot(p.x, p.z) < 1e-6) continue; // (the middle of a lid)
      p.applyMatrix4(shaft.matrixWorld);
      if (!out.some((q) => q.distanceTo(p) < 1e-6)) out.push(p); // (once: the seam and the lid repeat them)
    }
    return out;
  };
  return { top: edge(height / 2), bottom: edge(-height / 2) };
}

/** How far the edge of the shaft is off a circle around the shin (mm), and its angle to the shin (degrees). */
function offShin(J: Joints, side: 'L' | 'R') {
  const at = (n: string) => J[`${n}${side}`].getWorldPosition(new THREE.Vector3());
  const [knee, ankle] = [at('knee'), at('ankle')];
  const shin = knee.clone().sub(ankle).normalize();
  const { top, bottom } = edgesOf(shaftOf(J, side));
  const mean = (ps: typeof top) => ps.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(ps.length);
  const centre = mean(top).sub(ankle);
  const aside = centre.clone().addScaledVector(shin, -centre.dot(shin)).length();
  const angle = (mean(top).sub(mean(bottom)).angleTo(shin) * 180) / Math.PI;
  return { aside: aside * 1000, angle, ankle, bottom };
}

/** The drawn ball on the ankle joint that closes the shaft: its radius (0: none). */
function ballOf(J: Joints, side: 'L' | 'R'): number {
  const balls = J[`ankle${side}`].children.filter((o) => (o as InstanceType<typeof THREE.Mesh>).geometry?.type === 'SphereGeometry' && o.position.length() < 1e-9);
  return Math.max(0, ...balls.map((o) => ((o as InstanceType<typeof THREE.Mesh>).geometry as InstanceType<typeof THREE.SphereGeometry>).parameters.radius));
}

describe('the shaft of the procedural boot', () => {
  for (const name of ['steps up, 3 × 200 mm', 'steps down, 2 × 175 mm', 'run 3 m/s', 'kneel']) {
    it(`goes with the shin and is closed at the ankle: ${name}`, { timeout: 60_000 }, () => {
      const c = name === 'kneel' ? CASES.find((x) => x.name === 'kneel')! : casesNamed(name)[0];
      const spec = specFor(c);
      const [shot] = spec.shots;
      const { plans } = planShot(spec, 0, { pins: [] });
      const end = shotEndSeconds(spec, 0);
      const chars = shot.characters.map((p) => ({ character: spec.cast.find((m) => m.id === p.cast)!.character, placement: p }));
      const s = buildShot(chars, { envId: shot.environment.template, plans, horizon: end + 1, fps: 30 });
      const J = s.rigs[0].joints as unknown as Joints;
      let bend = 0;
      for (let f = 0; f <= end * 30; f++) {
        s.step(f / 30);
        s.rigs[0].root.updateMatrixWorld(true);
        for (const side of SIDES) {
          const at = `${name} ${side} at ${(f / 30).toFixed(2)} s`;
          const { aside, angle, ankle, bottom } = offShin(J, side);
          expect(angle, `${at}: angle between shaft and shin`).toBeLessThan(0.1);
          expect(aside, `${at}: the shaft's opening off the shin (mm)`).toBeLessThan(0.1);
          // its lower edge is the equator of the ball on the ankle joint: nothing opens there, however the foot turns
          const r = ballOf(J, side);
          for (const p of bottom) expect(Math.abs(p.distanceTo(ankle) - r) * 1000, `${at}: gap between the shaft and the ankle (mm)`).toBeLessThan(0.1);
          const up = new THREE.Vector3(0, 1, 0).applyQuaternion(J[`ankle${side}`].getWorldQuaternion(new THREE.Quaternion()));
          const shin = J[`knee${side}`].getWorldPosition(new THREE.Vector3()).sub(ankle);
          bend = Math.max(bend, (up.angleTo(shin) * 180) / Math.PI);
        }
      }
      expect(bend, 'the case bends the ankle').toBeGreaterThan(20);
    });
  }

  it('reaches as high as before in every outfit, and the leg of the trousers goes into it', () => {
    for (const [id, def] of Object.entries(characters)) {
      const s = build({ character: id, placement: { cast: 'c', at: [0, 0, 0], actions: [] } }, { horizon: 1 });
      const J = s.rig.joints as unknown as Joints;
      s.rig.root.updateMatrixWorld(true);
      const ankle = J.ankleL.getWorldPosition(new THREE.Vector3());
      const top = Math.max(...edgesOf(shaftOf(J, 'L')).top.map((p) => p.y)) - ankle.y;
      const tall = !['lab-coat', 'civilian'].includes(def.outfit.base);
      expect(top / def.height, id).toBeCloseTo(tall ? 0.0715 : 0.0215, 3);
    }
  });
});
