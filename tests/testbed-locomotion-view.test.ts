/**
 * testbed-locomotion-extended is there to look at feet on steps: from the last print before them to the first one after
 * them, every planted foot has its ankle in the picture and nothing drawn in front of it.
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
import { planShot } from '../src/engines/character/index.js';
import { drawnSet } from './helpers/drawn-sets.js';

const file = path.resolve(import.meta.dirname, '..', 'testbeds', 'testbed-locomotion-extended', 'project.json');
const spec = parseProductionSpec(JSON.parse(fs.readFileSync(file, 'utf8')));
/** Height of the ankle over the sole (m). */
const ANKLE = 0.1;

describe('the cameras of testbed-locomotion-extended', () => {
  it.each(spec.shots.map((shot, index) => [shot.id, index] as const))('%s: every foot at the steps is in the picture', { timeout: 120_000 }, async (_id, index) => {
    const shot = spec.shots[index];
    const { rig, lens } = shot.camera;
    if (rig.type !== 'static') throw new Error('the shots of this testbed have static cameras');
    const from = rig.position as Vec3;
    const camera = new THREE.PerspectiveCamera(lensToFov(lens), 9 / 16, 0.05, 200);
    camera.position.set(...from);
    camera.lookAt(...(rig.target as Vec3));
    camera.updateMatrixWorld(true);
    const [plan] = Object.values(planShot(spec, index).plans);
    const set = await drawnSet(shot.environment.template, spec.seed * 1000 + index + 1);
    const prints = [...plan.stances].sort((a, b) => a.hs - b.hs).map((s) => s.footprint.origin);
    const changes = prints.flatMap((p, i) => (i > 0 && p[1] !== prints[i - 1][1] ? [i] : []));
    expect(changes.length).toBeGreaterThan(0);
    const feet = prints.slice(changes[0] - 1, changes[changes.length - 1] + 1);
    const seen = feet.map(([x, y, z]) => {
      const at = new THREE.Vector3(x, y + ANKLE, z).project(camera);
      return Math.max(Math.abs(at.x), Math.abs(at.y)) < 1 ? set.between(from, [x, y + ANKLE, z]) : 'outside the picture';
    });
    expect(seen).toEqual(feet.map(() => null));
  });
});
