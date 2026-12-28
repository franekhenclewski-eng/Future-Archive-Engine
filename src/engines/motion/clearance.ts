/**
 * The whole body against the surfaces it works between (Stage III Part VI, global stage 4). The working hand plans its
 * way around them (scenario.ts); this module measures everything else that may not be inside one, and holds the free arm
 * in front of the body where its swing or its rest would take it into one.
 *
 * A skeleton has no skin: the digits are capsules of their model radius (grasp.ts), the feet the points of their soles
 * (balance.ts), and the palm, the forearm, the upper arm, the leg and the trunk the lines between their joints. A line
 * outside a surface may still have skin inside it, so the free arm is held `lines` away from it and not at its edge.
 */
import { jointAxes, setJoint, type JointAxes } from './anatomy.js';
import { solePoints, type FootSole } from './balance.js';
import { crossfade } from './blend.js';
import { FINGERS, type RigHand } from './grasp.js';
import { clamp, lerp3, smootherstep, xApply, xInverse, type V3, type Xform } from './math.js';
import { clonePose, jointBone, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';

export type Obstacle = (p: V3) => number;

/** An upright cylinder (its axis the pose's y): signed distance of a point to it. */
export const cylinderObstacle = (pose: Xform, radius: number, halfHeight: number): Obstacle => {
  const inv = xInverse(pose);
  return (p) => {
    const [x, y, z] = xApply(inv, p);
    const q = [Math.hypot(x, z) - radius, Math.abs(y) - halfHeight];
    return Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0)) + Math.min(Math.max(q[0], q[1]), 0);
  };
};

/** How deep something is in the nearest obstacle, metres (negative: how far outside), what it is and which obstacle. */
export interface Depth {
  m: number;
  part: string;
  obstacle: number;
}
const NOWHERE: Depth = { m: -Infinity, part: '', obstacle: -1 };
const deeper = (a: Depth, b: Depth): Depth => (b.m > a.m ? b : a);

const pointDepth = (p: V3, part: string, obstacles: readonly Obstacle[]): Depth => obstacles.reduce((out, sdf, obstacle) => deeper(out, { m: -sdf(p), part, obstacle }), NOWHERE);

/** Depth of a line of radius r. The distance to a box is convex, so its least along the line is found by thirds. */
function lineDepth(a: V3, b: V3, r: number, part: string, obstacles: readonly Obstacle[]): Depth {
  let out = NOWHERE;
  obstacles.forEach((sdf, obstacle) => {
    const at = (u: number) => sdf(lerp3(a, b, u));
    let lo = 0,
      hi = 1;
    for (let k = 0; k < 14; k++) {
      const x = lo + (hi - lo) / 3,
        y = hi - (hi - lo) / 3;
      if (at(x) < at(y)) hi = y;
      else lo = x;
    }
    out = deeper(out, { m: r - Math.min(at(0), at(1), at((lo + hi) / 2)), part, obstacle });
  });
  return out;
}

const SIDE_NAME: Record<Side, string> = { L: 'left', R: 'right' };

/** Depth of an arm: its digits (`digits`), and the lines of palm, forearm and upper arm (`lines`). */
export function armDepth(skel: Skeleton, world: readonly Xform[], hand: RigHand, obstacles: readonly Obstacle[]): { digits: Depth; lines: Depth } {
  const name = SIDE_NAME[hand.side];
  const at = (j: CanonicalJoint): V3 => world[jointBone(skel, j)].t;
  const elbow = at(`forearm.${hand.side}`),
    wrist = world[hand.wrist].t;
  let digits = NOWHERE,
    lines = deeper(lineDepth(at(`upperarm.${hand.side}`), elbow, 0, `${name} upper arm`, obstacles), lineDepth(elbow, wrist, 0, `${name} forearm`, obstacles));
  for (const d of FINGERS) {
    const bones = hand.digits[d];
    lines = deeper(lines, lineDepth(wrist, world[bones[0]].t, 0, `${name} palm`, obstacles));
    for (const b of bones)
      digits = deeper(digits, lineDepth(world[b].t, xApply(world[b], [0, skel.lengths[b], 0]), hand.model.digits[d].radius, `${name} ${d === 'thumb' ? 'thumb' : `${d} finger`}`, obstacles));
  }
  return { digits, lines };
}

/** Depth of the legs, the feet and the trunk. */
export function standingDepth(skel: Skeleton, world: readonly Xform[], soles: Record<Side, FootSole>, obstacles: readonly Obstacle[]): Depth {
  const at = (j: CanonicalJoint): V3 => world[jointBone(skel, j)].t;
  let out = lineDepth(at('pelvis'), at('neck'), 0, 'trunk', obstacles);
  for (const s of ['L', 'R'] as const) {
    out = deeper(out, lineDepth(at(`thigh.${s}`), at(`shin.${s}`), 0, `${SIDE_NAME[s]} thigh`, obstacles));
    out = deeper(out, lineDepth(at(`shin.${s}`), at(`foot.${s}`), 0, `${SIDE_NAME[s]} shank`, obstacles));
    for (const p of solePoints(skel, world, soles[s])) out = deeper(out, pointDepth(p, `${SIDE_NAME[s]} foot`, obstacles));
  }
  return out;
}

/** Depth of everything: both arms, the legs, the feet and the trunk. */
export function bodyDepth(skel: Skeleton, world: readonly Xform[], hands: Record<Side, RigHand>, soles: Record<Side, FootSole>, obstacles: readonly Obstacle[]): Depth {
  let out = standingDepth(skel, world, soles, obstacles);
  for (const s of ['L', 'R'] as const) {
    const { digits, lines } = armDepth(skel, world, hands[s], obstacles);
    out = deeper(deeper(out, digits), lines);
  }
  return out;
}

export interface HeldArm {
  /** shoulder and elbow (anatomical degrees, anatomy.ts) of the arm held in front of the body, tried in this order */
  poses: ReadonlyArray<{ flex: number; abd: number; twist: number; elbow: number }>;
  /** the digits (their skin) and the lines of the arm keep this far from a surface, metres */
  clear: { digits: number; lines: number };
  /** the arm comes in and goes out again over this time, seconds */
  ease: number;
}

export interface HeldIn {
  frames: MotionPose[];
  /** which of `poses` holds the arm, the largest share of the way to it, and the frames that are not as they were */
  pose: number;
  most: number;
  changed: number;
}

/**
 * Hold an arm in where it would come nearer to an obstacle than `clear`: every frame goes the least share of the way to
 * the arm held in front of the body that keeps it clear, eased in before and out after. Frames in which the arm is clear
 * and no such frame is near stay exactly as they are; null when that is every frame. Where no pose keeps the arm clear in
 * every frame, the one that leaves it least deep is taken (the caller measures).
 */
export function holdArmIn(
  skel: Skeleton,
  frames: readonly MotionPose[],
  fps: number,
  hand: RigHand,
  obstacles: (frame: number) => readonly Obstacle[],
  held: HeldArm,
  axes: Map<CanonicalJoint, JointAxes> = jointAxes(skel),
): HeldIn | null {
  /** how much nearer than asked the arm is in a pose of frame f, metres */
  const over = (pose: MotionPose, f: number): number => {
    const { digits, lines } = armDepth(skel, worldTransforms(skel, pose), hand, obstacles(f));
    return Math.max(digits.m + held.clear.digits, lines.m + held.clear.lines);
  };
  if (frames.every((p, f) => over(p, f) <= 0)) return null;
  const STEPS = 20;
  const span = Math.max(1, Math.round(held.ease * fps));
  let best: (HeldIn & { over: number }) | null = null;
  held.poses.forEach((shape, pose) => {
    const inFront = frames.map((p) => {
      const q = clonePose(p);
      setJoint(skel, q, axes.get(`upperarm.${hand.side}`)!, { flex: shape.flex, abd: shape.abd, twist: shape.twist });
      setJoint(skel, q, axes.get(`forearm.${hand.side}`)!, { flex: shape.elbow, abd: 0, twist: 0 });
      return q;
    });
    /** the least share from `from` on that keeps frame f clear, else the one that leaves it nearest to that */
    const least = (f: number, from: number): number => {
      let share = from,
        o = Infinity;
      for (let k = Math.ceil(from * STEPS - 1e-9); k <= STEPS; k++) {
        const v = over(crossfade(frames[f], inFront[f], k / STEPS), f);
        if (v < o - 1e-9) [share, o] = [k / STEPS, v];
        if (v <= 0) break;
      }
      return share;
    };
    const need = frames.map((_, f) => least(f, 0));
    const eased = (): number[] =>
      frames.map((_, f) => {
        let w = 0;
        for (let g = Math.max(0, f - span); g <= Math.min(frames.length - 1, f + span); g++) if (need[g] > 0) w = Math.max(w, need[g] * smootherstep(1 - Math.abs(f - g) / span));
        return clamp(w, 0, 1);
      });
    // a frame that is clear at its own share may not be at the larger one its neighbours ask for
    let share = eased(),
      out: MotionPose[] = [],
      worst = Infinity;
    for (let round = 0; round < STEPS; round++) {
      out = frames.map((p, f) => (share[f] > 0 ? crossfade(p, inFront[f], share[f]) : p));
      const by = out.map(over);
      worst = Math.max(...by);
      const bad = by.flatMap((v, f) => (v > 0 && share[f] < 1 ? [f] : []));
      if (!bad.length) break;
      for (const f of bad) need[f] = Math.max(need[f], least(f, Math.min(1, share[f] + 1 / STEPS)));
      share = eased();
    }
    if (!best || (best.over > 0 && worst < best.over - 1e-9)) best = { frames: out, pose, most: Math.max(...share), changed: share.filter((w) => w > 0).length, over: worst };
  });
  return best;
}
