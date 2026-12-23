/**
 * The acting pelvis envelope (no THREE): the pelvis offsets — drop, back, side and bob — that the idle and the action
 * clips give the runtime controller at time t, before the walk is blended in. The locomotion plan (character/gait)
 * takes them as its `acting` input, so the contract pelvis already contains them and no renderer adds them twice.
 *
 * The clip layering is the controller's (runtime/character.ts onUpdate): idle, then every action in start order,
 * blended by its weight, but a kneel and a crouch keep the hips from the actions of the hands (POSTURES). The reach lean and the seated
 * layer are not part of the envelope (the plan places the seated pelvis itself).
 */
import { lerp } from '../../../core/math.js';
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

/**
 * The postures that say where the hips are. What the hands and the head do meanwhile leaves them there (their clips are those
 * of a standing body: a press in a crouch stood the character up and sat it down again, and one in a kneel pulled the knee
 * 15 mm over the floor). Only a recoil throws the body out of them.
 * Into them and out of them the hips go more slowly at the standing end than the weight of the action: the knee of a straight leg bends with
 * the square root of the way of the hips, and it would be thrown forward in one frame.
 */
const POSTURES: ReadonlySet<CharacterAction['clip']> = new Set(['kneel', 'crouch-inspect']);
const POSTURE_EASE = 1.5;
/**
 * How much further than in their clips the hips go down into them (share of the height). The clips were made for a body that stands with 22 degrees
 * in its knees; the plan stands it on straighter legs (gait/params.ts STAND_REACH), 12 to 14 mm higher, and it kneels and crouches as low as before.
 */
const POSTURE_DEEPER = 0.0073;

/** The casts whose idle offsets are kept: every plan of a cast member samples the same ones, and they took half of its time. */
const IDLE_KEPT = 64;
const idles = new Map<string, C.PelvisOffsets[]>();

/** The idle offsets at 0, dt, 2 dt, … (at least n of them). */
function idleOffsets(seed: number, dt: number, n: number): readonly C.PelvisOffsets[] {
  const key = `${seed} ${dt}`;
  let kept = idles.get(key);
  if (!kept) {
    if (idles.size >= IDLE_KEPT) idles.clear();
    idles.set(key, (kept = []));
  }
  for (let i = kept.length; i < n; i++) {
    const { drop, back, side, bob } = C.idleClip(i * dt, seed, 1);
    kept.push({ drop, back, side, bob });
  }
  return kept;
}

/**
 * The pelvis offsets (m) of idle + actions for a character of height H, sampled on a fixed grid anchored at t = 0
 * (dt seconds) up to the horizon (inclusive).
 */
export function actingEnvelope(actions: readonly CharacterAction[], horizon: number, H: number, seed: number, dt = 1 / 240): PelvisEnvelope {
  const n = Math.ceil(horizon / dt - 1e-9) + 1;
  const env: PelvisEnvelope = { t0: 0, dt, drop: [], back: [], side: [], bob: [] };
  const idle = idleOffsets(seed, dt, n);
  const inOrder = [...actions].sort((x, y) => x.start - y.start);
  for (let i = 0; i < n; i++) {
    let o = idle[i];
    let held = 0;
    for (const a of inOrder) {
      const w = weightOf(a, i * dt);
      if (w <= 0) continue;
      const c = clipPose(a, i * dt, seed);
      if (!c) continue;
      const own = POSTURES.has(a.clip);
      const part = w * c.scale * (own || a.clip === 'recoil' ? 1 : 1 - held);
      const drop = own ? lerp(o.drop, c.pose.drop + POSTURE_DEEPER, Math.pow(w, POSTURE_EASE)) : lerp(o.drop, c.pose.drop, part);
      o = { ...C.blendOffsets(o, c.pose, part), drop };
      if (own) held = Math.max(held, w);
    }
    env.drop.push(o.drop * H);
    env.back.push(o.back * H);
    env.side.push(o.side * H);
    env.bob.push(o.bob * H);
  }
  return env;
}

/** The seed the controller derives from a cast id (runtime/character.ts addCharacter). */
export function castSeed(hashOfCast: number): number {
  return (hashOfCast % 997) / 7;
}
