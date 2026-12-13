// Shared fixture loader for the motion engine tests: the CC0 MakeHuman rigs of tests/fixtures/motion (see its README).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAKEHUMAN_MAPPING, buildSkeleton, type MotionRig, type Skeleton } from '../src/engines/motion/skeleton.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface RigFixture extends MotionRig {
  ground: number;
  bones: string[];
  parents: number[];
  rest: number[];
}

/** The rig fixtures: e2e-01 (the default, `makehuman-rig.json`) and the two other end-to-end bodies. */
export const RIG_FIXTURES = {
  'e2e-01-standard': 'makehuman-rig.json',
  'e2e-02-tall-heavy': 'e2e-02-tall-heavy-rig.json',
  'e2e-03-senior-petite': 'e2e-03-senior-petite-rig.json',
} as const;
export type RigFixtureId = keyof typeof RIG_FIXTURES;

export function loadRigFixture(id: RigFixtureId = 'e2e-01-standard'): RigFixture {
  return JSON.parse(fs.readFileSync(path.join(here, 'fixtures/motion', RIG_FIXTURES[id]), 'utf8')) as RigFixture;
}

export function fixtureSkeleton(id: RigFixtureId = 'e2e-01-standard'): { skel: Skeleton; ground: number; rig: RigFixture } {
  const rig = loadRigFixture(id);
  return { skel: buildSkeleton(rig, MAKEHUMAN_MAPPING), ground: rig.ground, rig };
}
