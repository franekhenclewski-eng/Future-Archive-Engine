/** The clothes of the procedural figure (src/engines/character/runtime/outfits.ts) while it bends. */
import { describe, expect, it } from 'vitest';
import { characters } from '../src/engines/character/characters.js';
import { THREE } from './helpers/character-harness.js';
import { around, dressed, liftOff, openEdges, pose, shells, standingEdges, tallest, trunkRing } from './helpers/outfit-shells.js';

/** The jackets and coats that are worn over something, and half of the angle that they are open in front (deg). */
const OVER: Record<string, number> = { 'ilse-maren': 0, 'jonah-okafor': 0, 'teodor-vance': 31, 'ana-petrov': 24 };

/** How far the trunk bends: at the waist (0 to 35 degrees forward, 20 to a side), with the chest's share of leanTrunk, and the chest's turn. */
const BENDS = [0, 10, 20, 30, 35].flatMap((x) => [-20, 0, 20].flatMap((z) => [-25, 0, 25].map((y) => ({ spine: [x, 0, z], chest: [(x * 0.25) / 0.6, y, 0] }) as const)));

describe('the jacket of a bent trunk', () => {
  it.each(Object.keys(OVER))('covers what %s wears under it', (id) => {
    const rig = dressed(id);
    const { shoulderL, shoulderR, neck, hipL, hipR } = rig.joints;
    let worst = { share: 0, at: '' };
    for (const bend of BENDS) {
      pose(rig, bend);
      const trunk = shells(rig.joints.pelvis, [shoulderL, shoulderR, neck, hipL, hipR]);
      let [inner, all] = [0, 0];
      for (let y = -0.055; y < 0.231; y += 0.005) {
        const ring = around(trunk, trunkRing(rig, y));
        ring.forEach((hit, k) => {
          const off = Math.min(k, ring.length - k) * (360 / ring.length);
          if (!hit || (OVER[id] && off < OVER[id] + 8)) return;
          all += hit.r;
          if (['legs', 'under'].includes(hit.shell.cloth)) inner += hit.r;
        });
      }
      if (inner / all > worst.share) worst = { share: inner / all, at: JSON.stringify(bend) };
    }
    expect(worst.share, worst.at).toBe(0);
  });

  it.each(Object.keys(characters))('stands at the height that %s was cut for: its bones take their own rest place off again', (id) => {
    const { joints } = dressed(id);
    const still = joints.pelvis.parent!.matrixWorld.clone().invert();
    const [cut, worn] = [new THREE.Vector3(), new THREE.Vector3()];
    let furthest = 0;
    joints.pelvis.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      for (let i = 0; m.isSkinnedMesh && i < m.geometry.attributes.position.count; i++) {
        m.applyBoneTransform(i, worn.copy(cut.fromBufferAttribute(m.geometry.attributes.position, i)));
        furthest = Math.max(furthest, worn.applyMatrix4(m.matrixWorld).applyMatrix4(still).distanceTo(cut));
      }
    });
    // what is left is the step to the side of a person who stands on one leg, 24 to 27 mm; the pelvis is 0.9 to 1.0 m up
    expect(furthest).toBeGreaterThan(0);
    expect(furthest).toBeLessThan(0.03);
  });

  // regression: held by both thighs in full, the hem at the zip stood up over the lap as a flap with its inside in sight
  it.each(['ilse-maren', 'jonah-okafor'])('sinks in between the thighs of %s, who sits or crouches', (id) => {
    const rig = dressed(id);
    const v = new THREE.Vector3();
    for (const hip of [60, 90, 110]) {
      pose(rig, { hipL: [-hip, 0, 6], hipR: [-hip, 0, -6] });
      const [zip, thigh]: Array<Array<{ rest: number; at: THREE.Vector3 }>> = [[], []];
      rig.joints.pelvis.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || !m.visible) return;
        const { position } = m.geometry.attributes;
        const worn = (m.material as THREE.Material).name.split(/[:-]/);
        for (let i = 0; i < position.count; i++) {
          const [x, y, z] = v.fromBufferAttribute(position, i).toArray();
          const at = () => ({ rest: y, at: m.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(m.matrixWorld) });
          if (worn.includes('legs')) thigh.push(at());
          else if ((m as THREE.SkinnedMesh).isSkinnedMesh && worn.includes('main') && Math.abs(x) < 0.01 && z > 0.02) zip.push(at());
        }
      });
      const hem = zip.sort((a, b) => a.rest - b.rest)[0].at;
      const beside = thigh.filter(({ at }) => Math.abs(at.z - hem.z) < 0.03).map(({ at }) => at.y);
      expect(beside.length, 'corners of the trousers beside the hem').toBeGreaterThan(5);
      expect(100 * (Math.max(...beside) - hem.y), `how far the hem is below the tops of the thighs (cm), hip ${hip}`).toBeGreaterThan(2);
    }
  });

  it.each(['ilse-maren', 'jonah-okafor'])('has a hood on the shoulders of %s that is closed all round', (id) => {
    const rig = dressed(id);
    const holes = openEdges(shells(rig.joints.pelvis).filter((s) => s.mesh.name === 'hood'));
    expect(holes.length, 'the hood').toBe(1);
    expect(holes[0]).toBeLessThan(0.001);
  });

  it.each(Object.keys(characters))('ends in no open edge at the shoulders of %s', (id) => {
    const rig = dressed(id);
    let worst = { mm: 0, at: '' };
    for (const arm of [
      [0, 0, 6],
      [-45, 0, 6],
      [-90, 0, 0],
      [-135, 0, 10],
      [0, 0, 60],
    ] as const) {
      const [x, y, z] = arm;
      pose(rig, { spine: [20, 0, 0], chest: [8, 0, 0], shoulderL: arm, shoulderR: [x, -y, -z] });
      const all = shells(rig.joints.pelvis);
      const sleeve = shells(rig.joints.shoulderL, [rig.joints.elbowL]).filter((s) => s.cloth === 'main');
      const mm = 1000 * standingEdges(all, sleeve, rig.joints.shoulderL.getWorldPosition(new THREE.Vector3()), 0.06 * rig.H);
      if (mm > worst.mm) worst = { mm, at: String(arm) };
    }
    expect(worst.mm, worst.at).toBeLessThan(1);
  });
});

describe('what is sewn or strapped on', () => {
  /** What lies flat on the cloth of a trunk: the zip, webbing and cords (by the key of their material). */
  const FLAT = ['zip', 'strap', 'lanyard'];
  const worn = Object.keys(characters).filter((id) => id !== 'ana-petrov'); // (she wears none)

  it.each(worn)('lies on the cloth of %s, however the trunk bends', (id) => {
    const rig = dressed(id);
    const { shoulderL, shoulderR, neck, hipL, hipR } = rig.joints;
    for (const bend of [{}, ...BENDS.filter(({ spine: [x, , z], chest: [, y] }) => x === 35 && z >= 0 && y >= 0)]) {
      pose(rig, bend);
      const trunk = shells(rig.joints.pelvis, [shoulderL, shoulderR, neck, hipL, hipR]);
      const flat = trunk.filter((s) => FLAT.includes(s.cloth) && !(s.mesh.geometry instanceof THREE.TorusGeometry));
      expect(flat.length, 'strips').toBeGreaterThan(0);
      for (const piece of flat) {
        const on = tallest(trunk, piece.cloth === 'lanyard' ? 'under' : 'main');
        const off = liftOff(piece, on).map((m) => 1000 * m);
        expect(Math.max(...off), `${piece.cloth} ${JSON.stringify(bend)}`).toBeLessThanOrEqual(5);
        expect(Math.min(...off), `${piece.cloth} ${JSON.stringify(bend)}`).toBeGreaterThan(-1);
      }
    }
  });

  it.each(worn.filter((id) => characters[id].outfit.base !== 'expedition-parka' && !OVER[id]))('ends the zip of %s over the belt', (id) => {
    const rig = dressed(id);
    const belt = rig.joints.spine.getWorldPosition(new THREE.Vector3()).y;
    const zip = shells(rig.joints.pelvis).find((s) => s.cloth === 'zip')!;
    const lowest = Math.min(...zip.tris.filter((_, i) => i % 3 === 1));
    expect(lowest).toBeGreaterThan(belt);
  });
});
