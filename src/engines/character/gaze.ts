/**
 * How far the head turns towards a target, the same rule in both renderers (src/engines/cycles/blender/gaze.py).
 * Angles are yaws from the way the body faces, > 0 to the character's left.
 *
 * A head turns less far than a target can lie, so the turn stops at a limit on either side. Straight behind, the two
 * limits meet: a head that took the nearer one changed shoulders whenever the target, or the body under the head,
 * crossed that line, by up to 160 degrees in one frame, and on a character with its back to the target in every frame.
 * So an action looks behind over one shoulder, chosen once (gazeSide): the head stays on that limit while the target
 * passes behind and comes round to the other one while the target comes forward on the far side, as far as TURN_FROM to
 * TURN_TO. The turn is a continuous function of the target's direction: it needs no frame before it. The shoulder is the
 * one where the target first lies behind, unless the face would come to look away from it there and would not over the
 * other one: a body that turns through its back to a target almost straight behind brings it forward on the other side.
 */
import { clamp, smoothstep } from '../../core/math.js';
import { rootAt, type CharacterPlan } from './gait/index.js';
import { HEAD_REACH } from './gait/params.js';

const RAD = Math.PI / 180;

export const GAZE = {
  /** beyond this much to a side the target counts as behind it (rad): the first time it is there is the shoulder it is looked at over */
  BESIDE: 90 * RAD,
  /** a face that is farther than this off its target looks away from it, for a head that turns REACH to a side (rad) */
  AWAY: 150 * RAD,
  REACH: HEAD_REACH,
  /** nearer than this to straight behind it is on neither side (rad) */
  STRAIGHT: 1 * RAD,
  /** on the far side the head comes round while the target goes from TURN_FROM to TURN_TO (rad from straight ahead) */
  TURN_FROM: 170 * RAD,
  TURN_TO: 90 * RAD,
  /** a target above or below the eyes has no side: the turn comes in over this horizontal distance (m) */
  NEAR: 0.3,
} as const;

/** The angle in [-π, π). */
const wrapPi = (a: number): number => a - 2 * Math.PI * Math.floor((a + Math.PI) / (2 * Math.PI));

/** The shoulder (1 left, -1 right) over which an action looks behind: `yaws` are the target's directions over its time, evenly spaced. */
export function gazeSide(yaws: readonly number[]): 1 | -1 {
  const first = yaws.map(wrapPi).find((y) => Math.abs(y) > GAZE.BESIDE && Math.abs(y) < Math.PI - GAZE.STRAIGHT);
  if (first === undefined) return 1;
  const side = first > 0 ? 1 : -1;
  const other = side === 1 ? -1 : 1;
  const off = (over: 1 | -1) => yaws.map((y) => Math.abs(wrapPi(y - gazeTurn(y, over, GAZE.REACH))));
  const [here, there] = [off(side), off(other)];
  const away = (o: readonly number[]) => o.some((x) => x > GAZE.AWAY);
  const sum = (o: readonly number[]) => o.reduce((a, x) => a + x, 0);
  return away(here) && !away(there) && sum(there) < sum(here) ? other : side;
}

/** The turn of a head that reaches `limit` to either side, towards a target at `yaw` and `distance` m away on the floor. */
export function gazeTurn(yaw: number, side: 1 | -1, limit: number, distance = Infinity): number {
  const y = wrapPi(yaw) * side;
  const turn = y < -GAZE.TURN_TO ? limit * (1 - 2 * smoothstep(-GAZE.TURN_FROM, -GAZE.TURN_TO, y)) : clamp(y, -limit, limit);
  return side * turn * smoothstep(0, GAZE.NEAR, distance);
}

/** gazeSide of an action whose target is at `at(t)` ([x, z] in the world), as the plan has the character stand and turn. */
export function gazeOver(plan: CharacterPlan, action: { start: number; end?: number }, at: (t: number) => readonly [number, number]): 1 | -1 {
  const yaws: number[] = [];
  for (let t = Math.max(0, action.start); t <= Math.min(action.end ?? plan.horizon, plan.horizon); t += 1 / 30) {
    const { position, heading } = rootAt(plan, t);
    const [x, z] = at(t);
    yaws.push(Math.atan2(x - position[0], z - position[2]) - heading);
  }
  return gazeSide(yaws);
}
