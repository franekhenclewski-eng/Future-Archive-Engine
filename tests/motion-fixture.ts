// Shared fixture loader for the motion engine tests: the CC0 MakeHuman rig of tests/fixtures/motion (see its README).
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

export function loadRigFixture(): RigFixture {
  return JSON.parse(fs.readFileSync(path.join(here, 'fixtures/motion/makehuman-rig.json'), 'utf8')) as RigFixture;
}

export function fixtureSkeleton(): { skel: Skeleton; ground: number; rig: RigFixture } {
  const rig = loadRigFixture();
  return { skel: buildSkeleton(rig, MAKEHUMAN_MAPPING), ground: rig.ground, rig };
}
