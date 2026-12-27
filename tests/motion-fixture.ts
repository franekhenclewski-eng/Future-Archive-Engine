// Shared fixture loader for the motion engine tests: the CC0 MakeHuman rigs of tests/fixtures/motion (see its README).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { surfacePoint, type Surface } from '../src/engines/motion/objects.js';
import { FINGERS, rigHand } from '../src/engines/motion/grasp.js';
import { lerp3, qAngle, qConj, qMul, qRotate, add, sub, type V3 } from '../src/engines/motion/math.js';
import { referenceCupSpec, type CupScenarioResult, type CupScenarioSpec } from '../src/engines/motion/scenario.js';
import { MAKEHUMAN_MAPPING, buildSkeleton, jointBone, worldTransforms, type CanonicalJoint, type MotionRig, type Skeleton } from '../src/engines/motion/skeleton.js';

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

/**
 * What the arms do in a cup run, measured here apart from the engine. `inCupMm`: the deepest any part of the working arm (the
 * digits as capsules of their model radius, the palm, the forearm and the upper arm as lines) is in the cup while the hand has
 * nothing to do with it, before `contact` and after `release`; `releasedMm`: the same as the hand has let go of it, for an
 * opened hand may still be up to 3 mm in the cup. `turnDeg`: the largest turn of a shoulder, an elbow or a wrist of either arm
 * in 1/30 s.
 */
export function armsOf(skel: Skeleton, r: CupScenarioResult, side: 'L' | 'R' = 'R'): { inCupMm: number; inCupAt: string; releasedMm: number; turnDeg: number; turnAt: string } {
  const { frames, objects, stages, fps } = r.track;
  const cup = objects.find((o) => o.shape.kind === 'cylinder')!;
  const { radius, length } = cup.shape as { radius: number; length: number };
  const hand = rigHand(skel, side);
  const inCup = (f: number): { mm: number; part: string } => {
    const w = worldTransforms(skel, frames[f]);
    // a cylinder is convex: the least distance along a line is found by thirds
    const depth = (a: V3, b: V3, r: number): number => {
      const at = (u: number): number => {
        const local = qRotate(qConj(cup.poses[f].q), sub(lerp3(a, b, u), cup.poses[f].t));
        const [out, over] = [Math.hypot(local[0], local[2]) - radius, Math.abs(local[1]) - length / 2];
        return out > 0 && over > 0 ? Math.hypot(out, over) : Math.max(out, over);
      };
      let [lo, hi] = [0, 1];
      for (let k = 0; k < 40; k++) {
        const [x, y] = [lo + (hi - lo) / 3, hi - (hi - lo) / 3];
        if (at(x) <= at(y)) hi = y;
        else lo = x;
      }
      return (r - Math.min(at(0), at(1), at((lo + hi) / 2))) * 1000;
    };
    const joint = (j: string): V3 => w[jointBone(skel, `${j}.${side}` as CanonicalJoint)].t;
    const parts: Array<[string, number]> = [
      ['upper arm', depth(joint('upperarm'), joint('forearm'), 0)],
      ['forearm', depth(joint('forearm'), w[hand.wrist].t, 0)],
    ];
    for (const d of FINGERS) {
      parts.push(['palm', depth(w[hand.wrist].t, w[hand.digits[d][0]].t, 0)]);
      for (const b of hand.digits[d]) parts.push([d, depth(w[b].t, add(w[b].t, qRotate(w[b].q, [0, skel.lengths[b], 0])), hand.model.digits[d].radius)]);
    }
    const [part, mm] = parts.reduce((a, b) => (b[1] > a[1] ? b : a));
    return { mm, part };
  };
  const span = (name: string): [number, number] => stages.find((s) => s.name === name)!.frames!;
  const [from, to] = [span('contact')[0], span('release')[1]];
  const out = { inCupMm: -Infinity, inCupAt: '', releasedMm: inCup(to).mm, turnDeg: 0, turnAt: '' };
  const back = Math.max(1, Math.round(fps / 30));
  for (let f = 0; f < frames.length; f++) {
    if (f < from || f > to) {
      const { mm, part } = inCup(f);
      if (mm > out.inCupMm) Object.assign(out, { inCupMm: mm, inCupAt: `${part}, frame ${f}` });
    }
    if (f < back) continue;
    for (const j of ['upperarm.L', 'forearm.L', 'hand.L', 'upperarm.R', 'forearm.R', 'hand.R'] as const) {
      const b = jointBone(skel, j);
      const deg = (qAngle(qMul(qConj(frames[f - back].local[b]), frames[f].local[b])) * 180) / Math.PI;
      if (deg > out.turnDeg) Object.assign(out, { turnDeg: deg, turnAt: `${j}, frame ${f}` });
    }
  }
  return out;
}
