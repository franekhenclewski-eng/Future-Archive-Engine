// Shared fixture loader for the motion engine tests: the CC0 MakeHuman rigs of tests/fixtures/motion (see its README).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { surfacePoint, type Surface } from '../src/engines/motion/objects.js';
import { referenceCupSpec, type CupScenarioSpec } from '../src/engines/motion/scenario.js';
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

/**
 * The three cup scenarios every end-to-end body runs: the reference, the same with the surfaces moved, turned and at
 * other heights (the second one a 0.95 m shelf) from another start, and the reference mirrored for the left hand.
 */
export const CUP_SPECS = {
  reference: () => referenceCupSpec(),
  moved: (): CupScenarioSpec => {
    const desk: Surface = { id: 'desk', kind: 'table', centre: [-0.8, -1.2], size: [1.0, 0.6], height: 0.76, yaw: 0.4 };
    const shelf: Surface = { id: 'shelf', kind: 'counter', centre: [0.9, 0.6], size: [0.5, 0.9], height: 0.95, yaw: -0.2 };
    return { id: 'moved', start: { x: 0.2, y: 0.2, heading: 2.0 }, pickFrom: desk, cupAt: surfacePoint(desk, [-0.15, 0.18]), cupYaw: -0.6, placeOn: shelf };
  },
  left: (): CupScenarioSpec => ({ ...referenceCupSpec('left'), hand: 'L' }),
} as const;
export type CupSpecId = keyof typeof CUP_SPECS;
