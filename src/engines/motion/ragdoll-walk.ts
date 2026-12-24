/**
 * A walk of this engine driving the pose-holding ragdoll of the physics engine (validation only): the measurement the
 * foot anchors and worn parts were still missing (docs/physics/FOOT_ANCHORING.md, docs/motion/README.md "The walk on
 * the ragdoll").
 *
 * What is driven and what is simulated: the pelvis, the thighs and the shanks follow the walk (kinematic bodies), and
 * the ankle holds the hindfoot, a body of its own, where the walk has it. Everything above the pelvis stays the ragdoll
 * with its joint motors, and a part hangs on the belt. The feet therefore feel the ground, the anchors and the walk,
 * but not the body's weight, which the kinematic pelvis carries.
 *
 * The foot of the ragdoll is one box from heel to toe tip. A foot that rolls over its ball would push such a box into
 * the floor, so here it is two: the hindfoot up to the ball line of the walk's own sole (`footSoles`), and the toes,
 * which a hinge at that line and a weak spring join to it. Nothing tells the toes what the walk does with them: the
 * ground and the anchors hold them flat while the heel rises, and the spring straightens them in the air. The toes are
 * the foot the anchors hold and the checks F01–F03 judge: they are on the ground from the moment the foot is flat until
 * it is lifted.
 *
 * Coordinates: this engine is Z up and faces −Y, the physics engine is Y up and faces +Z: (x, y, z) → (x, z, −y),
 * with the floor at y = 0.
 */
import type { FootBodies, FootTracks, FootTrackSample, PhysicsWorldInput } from '../physics/index.js';
import { add, lerp3, qMul, qRotate, qSlerp, sub, xApply, xInverse, xMul, type Q, type V3, type Xform } from './math.js';
import { jointBone, worldTransforms, type CanonicalJoint, type Side, type Skeleton } from './skeleton.js';
import type { FootSole } from './balance.js';
import type { LocomotionFrame } from './locomotion.js';

type Body = NonNullable<PhysicsWorldInput['bodies']>[number];
type P4 = [number, number, number, number];
type Key = { t: number; position: V3; rotation: P4 };

const SIDES = ['L', 'R'] as const;
/** the segments of the ragdoll that follow the walk, and the joint of the rig each belongs to */
const DRIVEN: Record<string, CanonicalJoint> = { pelvis: 'pelvis', 'thigh.L': 'thigh.L', 'thigh.R': 'thigh.R', 'shank.L': 'shin.L', 'shank.R': 'shin.R' };

/**
 * The toes: share of the foot's mass, thickness (m), and the spring at the ball (N·m/rad, N·m·s/rad): design values. A
 * spring is fastest just after the lift, when the walk's own toes have hardly begun to straighten (WALK_LEGS.toeRelease),
 * and pushes the tip onto the floor, which the foot then drags along: 21 mm at a damping of 0.16, 15 mm at 0.34 and 14 mm
 * at 0.5. From 0.6 to 1 the tip leaves the floor with the walk's (F02 at most 7.1 mm on walks of 0.7 to 2 m).
 */
const TOES = { mass: 0.2, height: 0.024, stiffness: 2, damping: 0.7 };

/** the physics position of a point of the motion world, and a rotation */
const toP = (v: V3, floor: number): V3 => [v[0], v[2] - floor, -v[1]];
const fromP = (v: readonly number[], floor: number): V3 => [v[0], -v[2], v[1] + floor];
const rotP = (q: Q): P4 => [q[1], q[3], -q[2], q[0]];

export interface RagdollWalk {
  world: PhysicsWorldInput;
  /** what the walk asks of the feet, at the world's sample rate */
  tracks: FootTracks;
  feet: FootBodies;
  /** the worn part and the body it is on, with the mount in each one's frame */
  part: { id: string; on: string; mount: V3; mountOnBody: V3 };
}

export interface RagdollWalkOptions {
  id?: string;
  /** frames per second of the walk */
  fps: number;
  /** mass of the part on the belt, kg */
  partMassKg?: number;
  /** still time after the walk, s */
  settleS?: number;
  sampleHz?: number;
}

/**
 * The world of a walk on a ragdoll. `hold` is the standing pose-holding ragdoll of the same body in its rest pose
 * (`ragdollWorld(…, { holdPose: true })`), `ground` the height of the floor the rest skeleton stands on and `floor`
 * the height of the floor the walk was made on (0).
 */
export function ragdollWalk(skel: Skeleton, ground: number, soles: Record<Side, FootSole>, frames: readonly LocomotionFrame[], hold: PhysicsWorldInput, o: RagdollWalkOptions, floor = 0): RagdollWalk {
  const sampleHz = o.sampleHz ?? 240;
  const walkS = (frames.length - 1) / o.fps;
  const durationS = walkS + (o.settleS ?? 0.5);
  const rest = new Map((hold.bodies ?? []).map((b) => [b.id, b]));
  const world = frames.map((f) => worldTransforms(skel, f.pose));
  /** keys that end in standing still */
  const still = (keys: Key[]): Key[] => [...keys, { ...keys[keys.length - 1], t: durationS }];
  /** what the walk does to a segment: from the rest pose to frame f */
  const move = (f: number, joint: CanonicalJoint): Xform => {
    const b = jointBone(skel, joint);
    return xMul(world[f][b], xInverse(skel.restWorld[b]));
  };
  const carry = (f: number, joint: CanonicalJoint, p: readonly number[]): V3 => toP(xApply(move(f, joint), fromP(p, ground)), floor);
  const path = (joint: CanonicalJoint, p: readonly number[], turn: P4 = [0, 0, 0, 1]) => {
    return still(frames.map((_, f) => ({ t: f / o.fps, position: carry(f, joint, p), rotation: mulP(rotP(move(f, joint).q), turn) })));
  };

  const bodies: Body[] = [];
  const joints: NonNullable<PhysicsWorldInput['joints']> = [];
  const above = move(0, 'pelvis');
  for (const b of rest.values()) {
    if (b.id === 'ground') bodies.push(b);
    else if (DRIVEN[b.id]) {
      const keys = path(DRIVEN[b.id], b.position);
      bodies.push({ ...b, motion: 'kinematic', massKg: undefined, position: keys[0].position, rotation: keys[0].rotation, path: keys });
    } else if (!b.id.startsWith('foot.')) bodies.push({ ...b, position: carry(0, 'pelvis', b.position), rotation: rotP(above.q) });
  }
  const driven = (id: string): boolean => !!DRIVEN[id] || id.startsWith('foot.');
  const turnAbove = rotP(above.q);
  for (const j of hold.joints ?? []) if (!driven(j.bodyB)) joints.push({ ...j, anchor: carry(0, 'pelvis', j.anchor), ...(j.axis ? { axis: rotV(turnAbove, j.axis as V3) } : {}) });

  const tracks: FootTracks = { L: [], R: [] };
  for (const s of SIDES) {
    const old = rest.get(`foot.${s}`)!;
    const ankle = (hold.joints ?? []).find((j) => j.bodyB === `foot.${s}`)!;
    const shape = old.colliders[0].shape;
    if (shape.type !== 'box') throw new Error(`ragdoll walk: foot.${s} needs a box collider`);
    // the sole of the walk on the floor under the rest skeleton: middle of the heel pair, of the ball pair, the toe tip
    const fb = jointBone(skel, `foot.${s}`),
      tb = jointBone(skel, `toes.${s}`);
    const [hi, ho, bi, bo] = soles[s].local.slice(0, 4).map((p) => toP(xApply(skel.restWorld[fb], p), ground));
    const heel = lerp3(hi, ho, 0.5),
      ball = lerp3(bi, bo, 0.5),
      tip = toP(xApply(skel.restWorld[tb], soles[s].local[4]), ground);
    const width = Math.hypot(bi[0] - bo[0], bi[2] - bo[2]) / 2;
    const along = (a: V3, b: V3): { turn: P4; length: number } => {
      const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
      return { turn: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], length: Math.hypot(b[0] - a[0], b[2] - a[2]) };
    };
    const layer = { layer: 'character' as const, material: old.colliders[0].material };
    const box = (half: V3) => ({ shape: { type: 'box' as const, halfExtents: half }, ...layer });
    const touches = { collidesWith: old.colliders[0].collidesWith };

    const back = along(heel, ball);
    const backHalf: V3 = [width, shape.halfExtents[1], back.length / 2];
    const backKeys = path(`foot.${s}`, [(heel[0] + ball[0]) / 2, backHalf[1], (heel[2] + ball[2]) / 2], back.turn);
    bodies.push({ id: `walk.${s}`, motion: 'kinematic', position: backKeys[0].position, rotation: backKeys[0].rotation, path: backKeys, colliders: [{ ...box(backHalf), collidesWith: [] }] });
    bodies.push({
      id: `foot.${s}`,
      motion: 'dynamic',
      position: backKeys[0].position,
      rotation: backKeys[0].rotation,
      massKg: old.massKg! * (1 - TOES.mass),
      colliders: [{ ...box(backHalf), ...touches }],
      group: old.group,
    });
    joints.push({ id: `ankle.${s}`, type: 'fixed', bodyA: `walk.${s}`, bodyB: `foot.${s}`, anchor: carry(0, `foot.${s}`, ankle.anchor) });

    // where the walk has the toes: from the ball line of its foot, turned as it turns the toe bone
    const front = along(ball, tip);
    const frontHalf: V3 = [width, TOES.height / 2, front.length / 2];
    const middle: V3 = [(tip[0] - ball[0]) / 2, frontHalf[1], (tip[2] - ball[2]) / 2];
    const frontKeys = still(
      frames.map((_, f) => {
        const q = rotP(xMul(world[f][tb], xInverse(skel.restWorld[tb])).q);
        return { t: f / o.fps, position: add(carry(f, `foot.${s}`, ball), rotV(q, middle)), rotation: mulP(q, front.turn) };
      }),
    );
    bodies.push({
      id: `toes.${s}`,
      motion: 'dynamic',
      position: frontKeys[0].position,
      rotation: frontKeys[0].rotation,
      massKg: old.massKg! * TOES.mass,
      colliders: [{ ...box(frontHalf), ...touches }],
      group: old.group,
    });
    const q0 = rotP(move(0, `foot.${s}`).q);
    joints.push({
      id: `ball.${s}`,
      type: 'revolute',
      bodyA: `foot.${s}`,
      bodyB: `toes.${s}`,
      anchor: carry(0, `foot.${s}`, ball),
      axis: rotV(q0, rotV(back.turn, [1, 0, 0])),
      motor: { target: 0, model: 'force', stiffness: TOES.stiffness, damping: TOES.damping },
    });
    // the same path at the sample rate, interpolated as the solver interpolates a kinematic body's
    for (let i = 0; i <= Math.round(durationS * sampleHz); i++) tracks[s].push(footSample(frontKeys, frontHalf, i / sampleHz, frames, s, o.fps));
  }

  // the part: on the belt, at the right front of the hips
  const pelvis = rest.get('pelvis')!;
  const box = pelvis.colliders[0].shape;
  if (box.type !== 'box') throw new Error('ragdoll walk: the pelvis needs a box collider');
  const mountOnBody: V3 = [-box.halfExtents[0], box.halfExtents[1] * 0.5, 0];
  const start = bodies.find((b) => b.id === 'pelvis')!;
  const at = add(start.position as V3, rotV(start.rotation as P4, mountOnBody));
  const half: V3 = [0.02, 0.055, 0.03];
  const mount: V3 = [half[0], 0, 0];
  bodies.push({
    id: 'belt-part',
    motion: 'dynamic',
    position: sub(at, rotV(start.rotation as P4, mount)),
    rotation: start.rotation,
    massKg: o.partMassKg ?? 0.25,
    linearDamping: 0.05,
    angularDamping: 0.5,
    colliders: [{ shape: { type: 'box', halfExtents: half }, material: 'polycarbonate', layer: 'equipment', collidesWith: [] }],
  });
  joints.push({ id: 'belt', type: 'fixed', bodyA: 'pelvis', bodyB: 'belt-part', anchor: at });

  return {
    world: {
      id: o.id ?? `${hold.id ?? 'ragdoll'}-walk`,
      description: `Ragdoll above a walking pelvis and legs, the feet and a ${o.partMassKg ?? 0.25} kg part simulated`,
      time: { ...hold.time, durationS, sampleHz },
      solver: hold.solver,
      bodies,
      joints,
    },
    tracks,
    feet: { L: 'toes.L', R: 'toes.R', ground: 'ground' },
    part: { id: 'belt-part', on: 'pelvis', mount, mountOnBody },
  };
}

/** Largest distance (m) between the part's mount and the place on the body it is mounted on, over a run. */
export function partDrift(part: RagdollWalk['part'], samples: ReadonlyArray<{ bodies: Record<string, { p: readonly number[]; q: readonly number[] }> }>): number {
  let drift = 0;
  for (const s of samples) {
    const a = s.bodies[part.on],
      b = s.bodies[part.id];
    const pa = add(a.p as V3, rotV(a.q as P4, part.mountOnBody)),
      pb = add(b.p as V3, rotV(b.q as P4, part.mount));
    drift = Math.max(drift, Math.hypot(...sub(pa, pb)));
  }
  return drift;
}

/** The walk's foot at time t: its lowest sole corner, the middle of its sole and whether it stands. */
function footSample(keys: Key[], half: V3, t: number, frames: readonly LocomotionFrame[], side: Side, fps: number): FootTrackSample {
  let i = 0;
  while (i + 1 < keys.length - 1 && keys[i + 1].t <= t) i++;
  const a = keys[i],
    b = keys[i + 1];
  const u = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
  const p = lerp3(a.position, b.position, u);
  const q = qSlerp(wFirst(a.rotation), wFirst(b.rotation), u);
  const corner = (x: number, z: number): V3 => add(p, qRotate(q, [x * half[0], -half[1], z * half[2]]));
  const centre = corner(0, 0);
  return {
    t,
    heightM: Math.min(...[-1, 1].flatMap((x) => [-1, 1].map((z) => corner(x, z)[1]))),
    position: [centre[0], centre[2]],
    loadFraction: frames[Math.min(frames.length - 1, Math.round(t * fps))].feet[side].step === null ? 0.5 : 0,
  };
}

const wFirst = (q: P4): Q => [q[3], q[0], q[1], q[2]];
const wLast = (q: Q): P4 => [q[1], q[2], q[3], q[0]];
const mulP = (a: P4, b: P4): P4 => wLast(qMul(wFirst(a), wFirst(b)));
const rotV = (q: P4, v: V3): V3 => qRotate(wFirst(q), v);
