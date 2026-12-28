/**
 * testbed-locomotion-extended is there to look at feet on steps: from the last print before them to the first one after
 * them, every planted foot has its ankle in the picture and nothing drawn in front of it. The same holds for a run, from the
 * last walking print before it to the first one after it.
 *
 * Regression: the cameras of S01 and S02 stood 15 cm over the desk top of an operator's console, which hid the feet on the
 * tread and on the floor below it.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type Vec3 } from '../src/core/schema.js';
import { lensToFov } from '../src/core/framing.js';
import { planShot, rootAt } from '../src/engines/character/index.js';
import { drawnSet } from './helpers/drawn-sets.js';

const file = path.resolve(import.meta.dirname, '..', 'testbeds', 'testbed-locomotion-extended', 'project.json');
const spec = parseProductionSpec(JSON.parse(fs.readFileSync(file, 'utf8')));
/** Height of the ankle over the sole (m). */
const ANKLE = 0.1;

describe('the cameras of testbed-locomotion-extended', () => {
  it.each(spec.shots.map((shot, index) => [shot.id, index] as const))('%s: every foot at the steps or in the run is in the picture', { timeout: 120_000 }, async (_id, index) => {
    const shot = spec.shots[index];
    const { rig, lens } = shot.camera;
    const [plan] = Object.values(planShot(spec, index).plans);
    const camera = new THREE.PerspectiveCamera(lensToFov(lens), 9 / 16, 0.05, 200);
    /** Puts the camera where it is at time t; returns its position. */
    const aim = (t: number): Vec3 => {
      let [from, target] = rig.type === 'static' ? [rig.position as Vec3, rig.target as Vec3] : [];
      if (rig.type === 'track') {
        const root = rootAt(plan, t).position;
        [from, target] = [rig.offset, rig.targetOffset].map((o) => root.map((v, i) => v + o[i]) as Vec3);
      }
      if (!from || !target) throw new Error('the shots of this testbed have static cameras and tracking ones');
      camera.position.set(...from);
      camera.lookAt(...target);
      camera.updateMatrixWorld(true);
      return from;
    };
    const set = await drawnSet(shot.environment.template, spec.seed * 1000 + index + 1);
    const stances = [...plan.stances].sort((a, b) => a.hs - b.hs);
    const changes = stances.flatMap((s, i) => (i > 0 && (s.footprint.origin[1] !== stances[i - 1].footprint.origin[1] || s.kind === 'run') ? [i] : []));
    expect(changes.length).toBeGreaterThan(0);
    const feet = stances.slice(changes[0] - 1, changes[changes.length - 1] + 2);
    const seen = feet.map(({ hs, to, footprint }) => {
      const [x, y, z] = footprint.origin;
      const from = aim(Math.min((hs + to) / 2, shot.duration));
      const at = new THREE.Vector3(x, y + ANKLE, z).project(camera);
      return Math.max(Math.abs(at.x), Math.abs(at.y)) < 1 ? set.between(from, [x, y + ANKLE, z]) : 'outside the picture';
    });
    expect(seen).toEqual(feet.map(() => null));
  });
});
