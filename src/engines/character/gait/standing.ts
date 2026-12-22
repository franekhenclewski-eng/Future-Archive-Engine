/**
 * Standing: facing toward action targets and turn steps.
 *
 * Root-turning actions are those the legacy `facing()` turns toward: every clip with a target except look,
 * look-around, walk and sit; `turn` takes 1.1 s, the others 0.8 s. The root heading follows the legacy formula
 * (angleLerp toward the target heading by weight·smoothstep(0, turnTime, u)), but u starts no earlier than a gate: the
 * last 0.6 s of the preceding walk, so the closing step can already yaw toward the target (walk-end facing) and the
 * heading never jumps at arrival. Feet never pivot: whenever the root would twist more than standTwistMax (20°) from
 * the mean footprint yaw, a pair of turn steps (reason `turn-step`) re-plants both feet; up to 20° stays in the hips.
 */
import { smoothstep } from '../../../core/math.js';
import { DEG, headingTo, unwrapNear, wrap } from './frame.js';
import { NON_TURNING_CLIPS, PLAN_WALK, TURN_PAIR_GAPS, actionWeight, turnSwingTime, turnTimeOf } from './params.js';
import { addStance, footprintAt, issue, liftStance, other, type Builder } from './steps.js';
import type { PlanInput, ResolvedTarget, RootTrack, Side, V3 } from './types.js';
import { pointKey } from './types.js';

type Action = PlanInput['placement']['actions'][number];

/** The walk-end facing gate: facing toward a target may begin this long before a walk comes to rest. */
export const FACING_LEAD = 0.6;

/** Turn-step pitches: a flat lift and landing. */
export const TURN_TOE_OFF = 8 * DEG;
export const TURN_HEEL_STRIKE = 5 * DEG;
const TURN_ROLL = 0.06;

/** Root-turning actions of a placement with a target (sorted by start). */
export function turningActions(input: PlanInput): Action[] {
  return [...input.placement.actions].filter((a) => a.target !== undefined && !NON_TURNING_CLIPS.includes(a.clip)).sort((a, b) => a.start - b.start);
}

function trackAt(tr: RootTrack, t: number): V3 | null {
  if (!tr.xz.length) return null;
  const x = Math.min(Math.max((t - tr.t0) / tr.dt, 0), tr.xz.length - 1);
  const i = Math.min(Math.floor(x), tr.xz.length - 2);
  if (i < 0) return [tr.xz[0][0], 0, tr.xz[0][1]];
  const u = x - i;
  return [tr.xz[i][0] + (tr.xz[i + 1][0] - tr.xz[i][0]) * u, 0, tr.xz[i][1] + (tr.xz[i + 1][1] - tr.xz[i][1]) * u];
}

/** Where a target is at time t (null: unknown in this pass, or moving — moving targets never turn the root). */
export function targetPosition(input: PlanInput, ref: unknown, t: number): V3 | null {
  const r: ResolvedTarget | undefined = input.targets[pointKey(ref)];
  if (!r) return null;
  if (r.kind === 'static') return r.position;
  if (r.kind === 'cast') {
    const tr = input.others[r.cast];
    return tr ? trackAt(tr, t) : null;
  }
  return null;
}

/**
 * The facing layer over a base heading at time t: each root-turning action turns the heading toward its target, by
 * weight·smoothstep(0, turnTime, t − max(start, gate)).
 */
export function facing(input: PlanInput, actions: readonly Action[], base: number, t: number, gate: number, root: V3): number {
  let h = base;
  for (const a of actions) {
    const w = actionWeight(a, t);
    if (w <= 0) continue;
    const u = t - Math.max(a.start, gate);
    if (u <= 0) continue;
    const tg = targetPosition(input, a.target, t);
    if (!tg) continue;
    h = h + wrap(headingTo(root, tg) - h) * Math.min(1, Math.max(0, w * smoothstep(0, turnTimeOf(a.clip), u)));
  }
  return h;
}

/** Mean yaw of the two standing footprints (unwrapped near `ref`). */
export function meanFootYaw(b: Builder, ref: number): number {
  const l = unwrapNear(b.stances[b.last.L].footprint.yaw, ref);
  const r = unwrapNear(b.stances[b.last.R].footprint.yaw, l);
  return (l + r) / 2;
}

/** Duration of one turn-step pair (s), as scheduled by `turnPair`. */
export function pairDuration(b: Builder): number {
  const sw = turnSwingTime(b.L, PLAN_WALK);
  return TURN_ROLL + sw + TURN_PAIR_GAPS[0] + sw + TURN_PAIR_GAPS[1];
}

/**
 * A pair of turn steps from t around the standing root `pos`: the foot on the turn side opens to yaw `to`, the other
 * closes. Returns the end of the pair.
 */
export function turnPair(b: Builder, pos: V3, t: number, to: number): number {
  const from = meanFootYaw(b, to);
  const first: Side = wrap(to - from) > 0 ? 'L' : 'R';
  const sw = turnSwingTime(b.L, PLAN_WALK);
  const clearance = 0.5 * PLAN_WALK.clearance * b.L;
  let lift = t + TURN_ROLL;
  for (const side of [first, other(first)]) {
    const i = b.last[side];
    // never lift a foot before it is flat (a closing step that has just landed)
    lift = Math.max(lift, b.stances[i].ff + TURN_ROLL);
    liftStance(b, i, lift - TURN_ROLL, lift, TURN_TOE_OFF);
    const hs = lift + sw;
    const fp = footprintAt(b, side, pos, to, hs);
    addStance(
      b,
      {
        side,
        footprint: fp,
        hs,
        ff: hs + TURN_ROLL,
        ho: b.horizon + 1,
        to: b.horizon + 1,
        kind: 'turn',
        contact: 'sole',
        reason: 'turn-step',
        swing: { clearance, floorMax: Math.max(fp.origin[1], b.stances[i].footprint.origin[1]) },
      },
      TURN_HEEL_STRIKE,
    );
    lift = hs + TURN_PAIR_GAPS[0];
  }
  const end = t + pairDuration(b);
  b.windows.push({ t0: t, t1: end, kind: 'turn', reason: 'turn-step' });
  return end;
}

/**
 * Turn steps while standing at `pos` over [t0, t1): whenever the heading `h(t)` is about to twist the hips more than
 * standTwistMax from the mean footprint yaw within the next 1.5 s, a pair re-plants the feet at the heading the root
 * will have when the pair ends (at most maxTurnInPlace per pair). A pair that would not end before t1 is not started
 * (the next walk's start turn takes over).
 */
export function standingTurns(b: Builder, pos: V3, t0: number, t1: number, h: (t: number) => number, onPair?: (start: number, end: number) => void): void {
  const dt = 1 / 240;
  const look = 1.5;
  const dur = pairDuration(b);
  const maxTwist = PLAN_WALK.standTwistMax * DEG;
  const maxPair = PLAN_WALK.maxTurnInPlace * DEG;
  for (let i = 0; ; i++) {
    const t = t0 + i * dt;
    if (t >= t1 || t + dur > t1) break;
    const ht = h(t);
    const yaw = meanFootYaw(b, ht);
    // the heading has started to move away from the feet: will the twist pass standTwistMax soon?
    if (Math.abs(wrap(ht - yaw)) < 2 * DEG) continue;
    let worst = 0;
    for (let tau = t; tau <= Math.min(t1, t + look); tau += 1 / 60) worst = Math.max(worst, Math.abs(wrap(h(tau) - yaw)));
    if (worst <= maxTwist) {
      i += 59; // the look-ahead covered the next 0.25 s
      continue;
    }
    const want = unwrapNear(h(t + dur), yaw);
    const to = yaw + Math.max(-maxPair, Math.min(maxPair, want - yaw));
    const end = turnPair(b, pos, t, to);
    onPair?.(t, end);
    i = Math.ceil((end - t0) / dt) - 1;
  }
}

export function issueMovingTargets(b: Builder, input: PlanInput, actions: readonly Action[]): void {
  for (const a of actions) {
    const r = input.targets[pointKey(a.target)];
    if (r?.kind === 'moving')
      issue(b, { code: 'moving-target', t: a.start, detail: `${a.clip} at ${a.start}s targets ${String(a.target)}, which moves: the root does not turn toward a moving target`, value: 0 });
  }
}
