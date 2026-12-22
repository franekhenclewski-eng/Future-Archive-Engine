/**
 * Standing: facing toward action targets, and turns in place.
 *
 * Root-turning actions are those the legacy `facing()` turns toward: every clip with a target except look,
 * look-around, walk and sit; `turn` takes 1.1 s, the others 0.8 s. The legacy formula (angleLerp toward the target
 * heading by weight·smoothstep(0, turnTime, u), where u starts no earlier than the last 0.6 s of the preceding walk) is
 * the authored heading. The root follows it as long as the hips can take the difference to the planted feet: at most
 * standTwistMax from their mean yaw and hipTwistMax from either foot. Feet never pivot. A turn beyond that is stepped:
 * pairs of turn steps (reason `turn-step`) with equal shares of the turn, at most maxTurnInPlace each and as many as keep
 * every planted leg within hipTwistMax, and the heading turns at an even rate with the steps, later than authored. A
 * turn that lags its authored heading by more than SLOW_TURN is reported (`turn-slow`).
 *
 * Sitting: a `sit` action puts both feet on footprints in front of the seat, where the seated legs of the procedural body
 * reach the floor (posture.ts seatedLegs; both drawers use the same footprints, as everywhere). The seat holds the body:
 * the heading does not turn and no foot steps until the sit ends. Sitting down and standing up are not animated: at a sit
 * that starts or ends inside the shot the pose is cut, and the footprints on both sides of the cut say so (reason
 * `authored-step`, no footstep).
 */
import { smoothstep } from '../../../core/math.js';
import { seatedLegs } from '../posture.js';
import { DEG, GRID_DT, fwd, headingTo, smoother, unwrapNear, wrap } from './frame.js';
import { CARRY, FOLLOW, FOLLOW_TIMES, HIP_TWIST_PLAN, RATE_DT, carriedTo, evenTurn, headingAt, headingRate, openTurn, release, type HeadingPiece } from './heading.js';
import { ACTION_BLEND, NON_TURNING_CLIPS, PLAN_WALK, TURN_PAIR_GAPS, actionWeight, turnSwingTime, turnTimeOf } from './params.js';
import { addStance, footprintAt, issue, liftStance, never, other, riseFrom, standPrint, type Builder, type Seat } from './steps.js';
import type { PlanInput, ResolvedTarget, RootTrack, Side, V3 } from './types.js';
import { pointKey } from './types.js';

type Action = PlanInput['placement']['actions'][number];

/** The walk-end facing gate: facing toward a target may begin this long before a walk comes to rest. */
export const FACING_LEAD = 0.6;

/** Turn-step pitches: a flat lift and landing. */
export const TURN_TOE_OFF = 8 * DEG;
export const TURN_HEEL_STRIKE = 5 * DEG;
export const TURN_ROLL = 0.06;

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
 * The facing layer over a base heading: each root-turning action turns the heading toward its target, by
 * weight·smoothstep(0, turnTime, t − max(start, gate)). The side it turns to is chosen when it begins and then kept, so
 * the heading stays continuous while the heading under it turns too (the shorter side would flip half way).
 */
export function facing(input: PlanInput, actions: readonly Action[], base: (t: number) => number, gate: number, root: (t: number) => V3): (t: number) => number {
  let heading = base;
  for (const a of actions) {
    const under = heading;
    const from = Math.max(a.start, gate);
    const offset = (t: number): number | null => {
      const target = targetPosition(input, a.target, t);
      return target && wrap(headingTo(root(t), target) - under(t));
    };
    let first: number | null = null;
    heading = (t) => {
      const w = actionWeight(a, t) * smoothstep(0, turnTimeOf(a.clip), t - from);
      if (!(t > from && w > 0)) return under(t);
      const off = offset(t);
      if (off === null) return under(t);
      first ??= offset(from) ?? off;
      return under(t) + unwrapNear(off, first) * Math.min(1, w);
    };
  }
  return heading;
}

/** Yaws of the two standing footprints, unwrapped near `ref`. */
function footYaws(b: Builder, ref: number): Record<Side, number> {
  const L = unwrapNear(b.stances[b.last.L].footprint.yaw, ref);
  return { L, R: unwrapNear(b.stances[b.last.R].footprint.yaw, L) };
}

/** Mean yaw of the two standing footprints (unwrapped near `ref`). */
export function meanFootYaw(b: Builder, ref: number): number {
  const y = footYaws(b, ref);
  return (y.L + y.R) / 2;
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
    liftStance(b, i, riseFrom(b, side, lift - TURN_ROLL), lift, TURN_TOE_OFF);
    const hs = lift + sw;
    const fp = standPrint(b, side, pos, to, hs);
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
        swing: { clearance, floorMax: fp.origin[1] },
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
 * How far (rad) the heading may be from the mean yaw of the standing feet: both legs within their limit, and at most
 * standTwistMax unless the heading is already `out` (the closing feet of a walk may be opened toward the coming turn).
 */
function hipRange(b: Builder, ref: number, out = 0): number {
  const y = footYaws(b, ref);
  return Math.min(Math.max(PLAN_WALK.standTwistMax * DEG, out), HIP_TWIST_PLAN - Math.abs(y.L - y.R) / 2);
}

/**
 * Largest number of turn-step pairs in one turn, how many more than its share needs are tried, and how the heading and the
 * first step are timed (× a pair): the heading waits for the feet, or it leads them, when the hips are still behind the
 * feet and have to turn over them first (the first step would open a leg too far). Both ways the body turns evenly.
 */
const MAX_PAIRS = 12;
const MORE_PAIRS = 3;
const TURN_WAITS = [0, 0.25, 0.5, 0.75];
const TURN_LEADS = [0.2, 0.4, 0.6];
const TURN_TIMINGS = [...TURN_WAITS.map((wait) => ({ wait, lead: 0 })), ...TURN_LEADS.map((lead) => ({ wait: 0, lead }))];

interface SteppedTurn {
  pairs: number;
  /** foot yaw before the turn, heading at its end */
  yaw: number;
  to: number;
  fn: (t: number) => number;
  /** the first pair of steps begins, the last one ends */
  steps: number;
  end: number;
}

/** Largest twist (rad) of a planted leg while `n` pairs from `ts` take the feet from their yaws to `to`, with heading `fn`. */
function steppedTwist(b: Builder, ts: number, n: number, yaw: number, to: number, fn: (t: number) => number): number {
  const P = pairDuration(b);
  const sw = turnSwingTime(b.L, PLAN_WALK);
  const first: Side = to > yaw ? 'L' : 'R';
  const now = footYaws(b, yaw);
  const end = ts + n * P;
  let worst = 0;
  for (const side of ['L', 'R'] as const) {
    const lift = side === first ? TURN_ROLL : TURN_ROLL + sw + TURN_PAIR_GAPS[0];
    // the foot stands from the landing of step k (or ts) to its lift in pair k + 1 (or the end)
    for (let k = 0; k <= n; k++) {
      const from = k === 0 ? ts : ts + (k - 1) * P + lift + sw;
      const until = k === n ? end : ts + k * P + lift;
      const foot = k === 0 ? now[side] : yaw + ((to - yaw) * k) / n;
      for (let t = from; t < until; t += GRID_DT) worst = Math.max(worst, Math.abs(fn(t) - foot));
      worst = Math.max(worst, Math.abs(fn(until) - foot));
    }
  }
  return worst;
}

/**
 * A turn in steps from ts to the heading `target(end)`: the fewest pairs that keep every planted leg within hipTwistMax,
 * at most what fits into `room` seconds (then it turns as far as those take it). `back` instead when no step is needed by
 * the time a turn could end: the authored heading is inside the hip range then (its turn is over again, or it has hardly
 * begun). `open`: the heading goes on turning at the end (the walk that follows takes the rest of the turn).
 */
function planTurn(b: Builder, pieces: readonly HeadingPiece[], ts: number, target: (t: number) => number, room: number, open = false): SteppedTurn | { back: number } {
  const h0 = headingAt(pieces, ts);
  const r0 = headingRate(pieces, ts);
  const yaw = meanFootYaw(b, h0);
  const P = pairDuration(b);
  const now = footYaws(b, h0);
  // (a heading that is already at the limit and still turning cannot stop at once)
  const limit = Math.max(HIP_TWIST_PLAN, Math.max(Math.abs(h0 - now.L), Math.abs(h0 - now.R)) + Math.abs(r0) * FOLLOW_TIMES[FOLLOW_TIMES.length - 1] * CARRY + 1e-9);
  const share = PLAN_WALK.maxTurnInPlace * DEG;
  const build = (n: number, to: number): SteppedTurn | null => {
    for (const { wait, lead } of TURN_TIMINGS) {
      const T = (lead + n) * P;
      if (T > room + 1e-9) continue;
      const w = wait * P;
      const steps = ts + lead * P;
      for (const tau of FOLLOW_TIMES) {
        const turn = open ? openTurn : evenTurn;
        const fn = (t: number) => h0 + (to - h0) * turn(t - ts - w, T - w) + r0 * tau * release((t - ts) / tau);
        if (steppedTwist(b, steps, n, yaw, to, fn) <= limit) return { pairs: n, yaw, to, steps, end: ts + T, fn };
      }
    }
    return null;
  };
  const top = Math.min(Math.floor(room / P + 1e-9), MAX_PAIRS);
  let n = 1;
  for (let tries = 0; n <= top && tries <= MORE_PAIRS; n++) {
    const to = target(ts + n * P);
    if (Math.abs(to - yaw) <= hipRange(b, yaw)) return { back: ts + n * P };
    if (Math.abs(to - yaw) > n * share + 1e-9) continue;
    const turn = build(n, to);
    if (turn) return turn;
    tries++;
  }
  if (open) return { back: Infinity };
  // not enough time (the next walk starts) for the whole turn: as far as the pairs take it
  n = Math.min(n, top);
  if (n < 1) return { back: Infinity };
  const want = target(ts + n * P) - yaw;
  for (let part = Math.min(1, (n * share) / Math.abs(want)); part > 0.05; part *= 0.9) {
    const turn = build(n, yaw + want * part);
    if (turn) return turn;
  }
  return { back: Infinity };
}

/** Turn in place at `pos` from ts to the heading `to` (the start turn of a walk); returns its end. */
export function turnInPlace(b: Builder, pieces: HeadingPiece[], pos: V3, ts: number, to: number): number {
  const turn = planTurn(b, pieces, ts, () => to, Infinity);
  return 'back' in turn ? ts : stepTurn(b, pieces, pos, ts, turn);
}

/** The same turn in `pairs` pairs, ending with the heading still turning, for a walk that goes on with it; null when the hips do not allow it. */
export function turnIntoWalk(b: Builder, pieces: HeadingPiece[], pos: V3, ts: number, to: number, pairs: number): number | null {
  const turn = planTurn(b, pieces, ts, () => to, pairs * pairDuration(b), true);
  return 'back' in turn ? null : stepTurn(b, pieces, pos, ts, turn);
}

function stepTurn(b: Builder, pieces: HeadingPiece[], pos: V3, ts: number, turn: SteppedTurn): number {
  const P = pairDuration(b);
  for (let k = 1; k <= turn.pairs; k++) turnPair(b, pos, turn.steps + (k - 1) * P, turn.yaw + ((turn.to - turn.yaw) * k) / turn.pairs);
  pieces.push({ t0: ts, fn: turn.fn });
  return turn.end;
}

/**
 * The largest part of the turn `ref` makes over [ts, until] that keeps the heading within `range` of the foot yaw, with
 * `cut` also where it comes to rest when it is given up at `until` (the next walk starts); at most the share `most` of it.
 */
function smallTurn(ref: (t: number) => number, ts: number, until: number, cut: boolean, h0: number, r0: number, yaw: number, range: number, most = 1): (t: number) => number {
  const from = ref(ts);
  const speed = (ref(ts + RATE_DT) - from) / RATE_DT;
  const turn = (share: number, tau: number) => (t: number) => h0 + (ref(t) - from) * share + (r0 - share * speed) * tau * release((t - ts) / tau);
  const within = (fn: (t: number) => number) => {
    for (let t = ts; t <= until; t += 4 * GRID_DT) if (Math.abs(fn(t) - yaw) > range) return false;
    return !cut || Math.abs(carriedTo(fn, until) - yaw) <= range;
  };
  for (const tau of FOLLOW_TIMES)
    for (let share = cut && until - ts < TOO_LATE ? 0 : most; share >= 0.1; share *= 0.93) {
      const fn = turn(share, tau);
      if (within(fn)) return fn;
    }
  // no turn: the heading comes to rest, as gently as the range allows
  const rest = FOLLOW_TIMES.find((tau) => within(turn(0, tau)));
  return turn(0, rest ?? FOLLOW_TIMES[FOLLOW_TIMES.length - 1]);
}

/** A hip turn that would start less than this before the next walk is not started (s). */
const TOO_LATE = 0.5;
/** Look-ahead for a turn that will pass the hip range (s), and the scan step (grid instants). */
const LOOK = 1.5;
const SCAN = 60;
/** Lag behind the authored heading (rad) beyond which a turn is reported as slow. */
const SLOW_TURN = (PLAN_WALK.standTwistMax + 15) * DEG;

/** From holding still at `from` to the authored heading `demand`: always between the two. */
function followFrom(pieces: readonly HeadingPiece[], demand: (t: number) => number, from: number): (t: number) => number {
  const h = headingAt(pieces, from);
  const rate = headingRate(pieces, from);
  if (Math.abs(h - demand(from)) < 1e-9 && Math.abs(rate - (demand(from) - demand(from - RATE_DT)) / RATE_DT) < 1e-4) return demand;
  return (t) => {
    const u = (t - from) / FOLLOW;
    if (u >= 1) return demand(t);
    const hold = h + rate * FOLLOW * release(u);
    return hold + (demand(t) - hold) * smoother(u);
  };
}

/** Fastest hip turn on held feet (rad/s): the whole hip range within the blend of an action. */
const HIP_RATE = (1.5 * PLAN_WALK.standTwistMax * DEG) / ACTION_BLEND;

/** A turn slower than this (rad/s) shows no jump when it is given up. */
const SLOW_RATE = 10 * DEG;

/** The largest rate (rad/s) of a heading over [t0, t1). */
function fastest(h: (t: number) => number, t0: number, t1: number): number {
  let most = 1e-9;
  for (let t = t0; t < t1; t += 4 * GRID_DT) most = Math.max(most, Math.abs(h(t + RATE_DT) - h(t)) / RATE_DT);
  return most;
}

/**
 * The heading over [t0, t1) while no foot can take a turn step (acting.ts): the hips follow the authored one as far as they
 * turn and can come to rest again at t1, and in a short stretch they only finish the turn they are in.
 */
export function holdFeet(b: Builder, pieces: HeadingPiece[], t0: number, t1: number, demand: (t: number) => number): void {
  const here = headingAt(pieces, t0);
  const rate = headingRate(pieces, t0);
  const yaw = meanFootYaw(b, here);
  const range = hipRange(b, here, Math.max(Math.abs(here - yaw), Math.abs(here + rate * FOLLOW * CARRY - yaw))) + 1e-9;
  const until = Math.min(t1, b.horizon);
  const ref = followFrom(pieces, demand, t0);
  // a turn that would be over again within a moment is not begun
  const end = Math.abs(ref(until) - ref(t0));
  let far = 0;
  for (let t = t0; t < until; t += 4 * GRID_DT) far = Math.max(far, Math.abs(ref(t) - ref(t0)));
  const most = until - t0 < 1 && far > 2 * end ? 0 : Math.min(1, HIP_RATE / fastest(ref, t0, until));
  pieces.push({ t0, fn: smallTurn(ref, t0, until, true, here, rate, yaw, range, most) });
  reportLag(b, pieces, demand, t0, until);
}

/** The lag behind the authored heading over [t0, t1): its largest value, and when it first passes SLOW_TURN. */
function reportLag(b: Builder, pieces: readonly HeadingPiece[], demand: (t: number) => number, t0: number, t1: number): void {
  let worst = 0;
  let at = Infinity;
  for (let t = t0; t < t1; t += 4 * GRID_DT) {
    const lag = Math.abs(demand(t) - headingAt(pieces, t));
    if (lag > SLOW_TURN) at = Math.min(at, t);
    worst = Math.max(worst, lag);
  }
  if (worst > SLOW_TURN)
    issue(b, {
      code: 'turn-slow',
      t: at,
      detail: `from ${at.toFixed(2)}s the root heading falls up to ${(worst / DEG).toFixed(0)}° behind its authored turn (it waits for the turn steps)`,
      value: worst / DEG,
    });
}

/** The seat of a placement: its first `sit` action with a target (one seated posture per shot), for the procedural body. */
export function seatOf(b: Builder, input: PlanInput): Seat | undefined {
  const a = [...input.placement.actions].sort((p, q) => p.start - q.start).find((x) => x.clip === 'sit' && x.target !== undefined);
  const at = a && input.targets[pointKey(a.target)];
  if (!a || !at) return undefined; // (an unresolved target is reported where it is resolved)
  if (at.kind !== 'static') {
    issue(b, { code: 'moving-target', t: a.start, detail: `sit at ${a.start}s targets ${String(a.target)}, which is not a fixed place: a seat does not move`, value: 0 });
    return undefined;
  }
  const { leg, foot } = input.drawers.procedural;
  return { t0: a.start, t1: a.end ?? Infinity, y: at.position[1], leg: { hipHeight: leg.hipHeight, thigh: leg.thigh, shin: leg.shin, ankleHeight: foot.ankle }, height: input.body.height };
}

/** Both feet on new footprints around `pos` from t on, without a step (the start of the plan, or a cut of the pose). */
function placeStanding(b: Builder, pos: V3, yaw: number, t: number, kind: 'stand' | 'seated'): void {
  for (const side of ['L', 'R'] as const) {
    const footprint = footprintAt(b, side, pos, yaw);
    const last = b.last[side];
    if (t <= 0) Object.assign(b.stances[last], { footprint, kind });
    else {
      liftStance(b, last, t, t, 0);
      addStance(b, { side, footprint, hs: t, ff: t, ho: never(b), to: never(b), kind, contact: 'sole', reason: 'authored-step' }, 0);
    }
  }
}

/**
 * Standing or sitting at `pos` over [t0, t1): standFree, except while the character sits (see the head of this file). The
 * character sits in the first stretch of standing that its sit action overlaps; the next walk ends the sit.
 */
export function stand(b: Builder, pieces: HeadingPiece[], pos: V3, t0: number, t1: number, open: boolean, demand: (t: number) => number): void {
  const { seat } = b;
  const from = Math.max(t0, seat?.t0 ?? 0);
  const to = Math.min(t1, seat?.t1 ?? 0);
  if (!seat || seat.placed || to <= from) return standFree(b, pieces, pos, t0, t1, open, demand);
  standFree(b, pieces, pos, t0, from, false, demand);
  const yaw = headingAt(pieces, from);
  const f = fwd(yaw);
  const { footForward } = seatedLegs(seat.leg, seat.y - pos[1], seat.height);
  placeStanding(b, [pos[0] + f[0] * footForward, pos[1], pos[2] + f[2] * footForward], yaw, from, 'seated');
  pieces.push({ t0: from, fn: () => yaw });
  const stays = open && to === t1;
  seat.placed = { t0: from, t1: stays ? never(b) : to };
  if (stays) return;
  placeStanding(b, pos, yaw, to, 'stand');
  standFree(b, pieces, pos, to, t1, open, demand);
}

/**
 * Standing at `pos` over [t0, t1): the heading follows the authored one (`demand`) within the hip range and turns in
 * steps beyond it. `t1` is the start of the next walk (a turn that would not end before it is cut short: the walk's start
 * turn takes over), or the horizon with `open` true. Pushes the heading pieces.
 */
function standFree(b: Builder, pieces: HeadingPiece[], pos: V3, t0: number, t1: number, open: boolean, demand: (t: number) => number): void {
  if (t1 <= t0) return;
  let ref = followFrom(pieces, demand, t0);
  pieces.push({ t0, fn: ref });
  let i = 0;
  for (let t = t0; t < t1; t = t0 + i * GRID_DT) {
    const here = headingAt(pieces, t);
    const yaw = meanFootYaw(b, here);
    const rest = here + headingRate(pieces, t) * FOLLOW * CARRY;
    const range = hipRange(b, here, Math.max(Math.abs(here - yaw), Math.abs(rest - yaw))) + 1e-9;
    const until = Math.min(t1, t + LOOK);
    let exit = t;
    while (exit <= until && Math.abs(ref(exit) - yaw) <= range) exit += 4 * GRID_DT;
    // (nor may it set out on a turn that the next walk or hold cuts short; hips that already turn may go on, but not faster
    // than HIP_RATE)
    const atRest = Math.abs(headingRate(pieces, t)) < 2 * DEG;
    const late = !open && t1 - t < TOO_LATE && fastest(ref, t, t1) > (atRest ? SLOW_RATE : HIP_RATE);
    if (exit > until && !open && until === t1 && (late || Math.abs(carriedTo(ref, t1) - yaw) > range)) exit = t1;
    if (exit > until) {
      i += SCAN;
      continue;
    }
    // the turn begins when the authored heading begins to move out of the range
    let ts = t;
    while (ts < exit && Math.abs(ref(ts + GRID_DT) - ref(t)) < 0.01 * DEG) ts += GRID_DT;
    const turn = planTurn(b, pieces, ts, ref, open ? Infinity : t1 - ts);
    let end: number;
    if ('back' in turn) {
      // no steps: the hips make the same turn, as much smaller as they need to stay in their range
      end = Math.min(t1, turn.back, ts + 4 * LOOK);
      pieces.push({ t0: ts, fn: smallTurn(ref, ts, end, !open && end === t1, headingAt(pieces, ts), headingRate(pieces, ts), yaw, range) });
    } else end = stepTurn(b, pieces, pos, ts, turn);
    ref = followFrom(pieces, demand, end);
    pieces.push({ t0: end, fn: ref });
    i = Math.max(i + 1, Math.ceil((end - t0) / GRID_DT - 1e-9));
  }
  reportLag(b, pieces, demand, t0, t1);
}

export function issueMovingTargets(b: Builder, input: PlanInput, actions: readonly Action[]): void {
  for (const a of actions) {
    const r = input.targets[pointKey(a.target)];
    if (r?.kind === 'moving')
      issue(b, { code: 'moving-target', t: a.start, detail: `${a.clip} at ${a.start}s targets ${String(a.target)}, which moves: the root does not turn toward a moving target`, value: 0 });
  }
}
