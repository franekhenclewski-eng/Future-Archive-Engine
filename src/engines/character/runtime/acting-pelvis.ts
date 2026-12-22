/**
 * The acting pelvis envelope (no THREE): the pelvis offsets — drop, back, side and bob — that the idle and the action
 * clips give the runtime controller at time t, before the walk is blended in. The locomotion plan (character/gait)
 * takes them as its `acting` input, so the contract pelvis already contains them and no renderer adds them twice
 * (docs/production/adr/ADR-050-locomotion-plan.md §1.4.9).
 *
 * The clip layering is the controller's (runtime/character.ts onUpdate): idle, then every action in start order,
 * blended by its weight. The reach lean and the seated layer are not part of the envelope (the plan places the seated
 * pelvis itself).
 */
import type { CharacterAction } from '../../../core/schema.js';
import { ACTION_BLEND, actionWeight } from '../gait/params.js';
import type { PelvisEnvelope } from '../gait/types.js';
import * as C from './clips.js';

/** Blend in and out of an action (s), and an action's weight at t (shared with the planner). */
export const BLEND = ACTION_BLEND;
export const weightOf = (a: Pick<CharacterAction, 'start' | 'end'>, t: number): number => actionWeight(a, t);

/** The clip pose of one action at time t (null: the action has no body clip), as the controller blends it. */
function clipPose(a: CharacterAction, t: number, seed: number): { pose: C.Pose; scale: number } | null {
  const u = t - a.start;
  switch (a.clip) {
    case 'type':
      return { pose: C.typeClip(t), scale: 1 };
    case 'operate':
      return { pose: C.operateClip(t, seed), scale: 1 };
    case 'press':
      return { pose: C.pressClip(u), scale: 1 };
    case 'reach':
      return { pose: C.reachClip(), scale: a.intensity ?? 1 };
    case 'point':
      return { pose: C.pointClip(), scale: 1 };
    case 'recoil':
      return { pose: C.recoilClip(u, t), scale: 1 };
    case 'startle':
      return { pose: C.startleClip(u, t), scale: 1 };
    case 'stare':
      return { pose: C.stareClip(t), scale: 1 };
    case 'crouch-inspect':
      return { pose: C.crouchClip(t), scale: 1 };
    case 'kneel':
      return { pose: C.kneelClip(t), scale: 1 };
    case 'examine':
      return { pose: C.examineClip(t), scale: 1 };
    case 'write':
      return { pose: C.writeClip(t), scale: 1 };
    case 'listen':
      return { pose: C.listenClip(t), scale: 1 };
    case 'shield-eyes':
      return { pose: C.shieldClip(t), scale: 1 };
    case 'look-around':
      return { pose: C.lookAroundClip(u, seed), scale: 1 };
    default:
      return null;
  }
}

/** Pelvis offsets (m) of idle + actions at time t for a character of height H. */
export function actingPelvisOffset(actions: readonly CharacterAction[], t: number, H: number, seed: number): { drop: number; back: number; side: number; bob: number } {
  let pose = C.idleClip(t, seed, 1);
  for (const a of [...actions].sort((x, y) => x.start - y.start)) {
    const w = weightOf(a, t);
    if (w <= 0) continue;
    const c = clipPose(a, t, seed);
    if (c) pose = C.blendPose(pose, c.pose, w * c.scale);
  }
  return { drop: pose.drop * H, back: pose.back * H, side: pose.side * H, bob: pose.bob * H };
}

/** The envelope sampled on a fixed grid anchored at t = 0 (dt seconds) up to the horizon (inclusive). */
export function actingEnvelope(actions: readonly CharacterAction[], horizon: number, H: number, seed: number, dt = 1 / 240): PelvisEnvelope {
  const n = Math.ceil(horizon / dt - 1e-9) + 1;
  const env: PelvisEnvelope = { t0: 0, dt, drop: [], back: [], side: [], bob: [] };
  for (let i = 0; i < n; i++) {
    const o = actingPelvisOffset(actions, i * dt, H, seed);
    env.drop.push(o.drop);
    env.back.push(o.back);
    env.side.push(o.side);
    env.bob.push(o.bob);
  }
  return env;
}

/** The seed the controller derives from a cast id (runtime/character.ts addCharacter). */
export function castSeed(hashOfCast: number): number {
  return (hashOfCast % 997) / 7;
}
