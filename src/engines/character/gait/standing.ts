/**
 * Standing: facing toward action targets, and turns in place.
 *
 * Root-turning actions are every clip with a target except look, look-around, walk and sit; `turn` takes 1.1 s, the
 * others 0.8 s. The authored heading is angleLerp toward the target heading by weight·smoothstep(0, turnTime, u), where u
 * starts no earlier than the last 0.6 s of the preceding walk; as the action ends it goes back, in the hips over 0.4 to
 * 1.1 s (`backTime`). The root follows it as long as the hips can take the difference to the planted feet: at most standTwistMax
 * from their mean yaw and hipTwistMax from either foot. Feet never pivot. A turn beyond that is stepped: pairs of turn steps
 * (reason `turn-step`) with equal shares of the turn, at most maxTurnInPlace each and as many as keep every planted leg
 * within hipTwistMax, and the heading turns at an even rate with the steps, later than authored. A turn that lags its
 * authored heading by more than SLOW_TURN is reported (`turn-slow`).
 */
import { smoothstep } from '../../../core/math.js';
import { DEG, GRID_DT, headingTo, smoother, unwrapNear, wrap } from './frame.js';
import { isStandKind } from './foot.js';
import {
  CARRY,
  FOLLOW_TIMES,
  HIP_TWIST_PLAN,
  RATE_DT,
  carriedTo,
  carryOf,
  evenTurn,
  followTime,
  headingAt,
  headingRate,
  hipTwist,
  openTurn,
  release,
  slowerTimes,
  type HeadingPiece,
} from './heading.js';
import { ACTION_BLEND, NON_TURNING_CLIPS, PLAN_WALK, STEP_CLEARANCE, TURN_PAIR_GAPS, actionWeight, turnSwingTime, turnTimeOf } from './params.js';
import { addStance, issue, liftStance, other, riseFrom, standPrint, type Builder } from './steps.js';
import { pointKey, type Action, type PlanInput, type ResolvedTarget, type RootTrack, type Side, type V3 } from './types.js';

/** The walk-end facing gate: facing toward a target may begin this long before a walk comes to rest. */
export const FACING_LEAD = 0.6;

/** Turn-step pitches: a flat lift and landing. */
export const TURN_TOE_OFF = 8 * DEG;
export const TURN_HEEL_STRIKE = 5 * DEG;
export const TURN_ROLL = 0.06;

/**
 * Fastest mean rate (rad/s) at which a heel rises before a step in place: that of a turn step. A heel that has to rise further
 * takes longer (leadHeels); it does not snap off the floor. A walk times its own push-offs, as shares of its stances.
 */
const HEEL_RATE = TURN_TOE_OFF / TURN_ROLL;

/**
 * A heel takes at least this long (s) to rise before a step in place, where its stance has the time, and it goes on turning through the lift like
 * that of a walk. Risen in TURN_ROLL, from rest to rest, it kicks the knee of a straight leg forward by 7 cm and stops it again before the
 * foot has left the floor.
 */
const HEEL_LEAD = 0.16;

/** Since when stance i stands flat, or down on its heel again, before it lifts; null when it lifts into a walk or never. */
function flatBeforeStep(b: Builder, i: number): number | null {
  const st = b.stances[i];
  const next = st.next === null ? null : b.stances[st.next].kind;
  if (next === null || !isStandKind(next) || next === 'closing') return null;
  return Math.min(st.ho, Math.max(st.ff, ...(st.raise ?? []).map((r) => r.t3)));
}

/**
 * The least share of its rise in which the heel of stance i may double its `pitch` before a step in place, so that it turns through the lift no
 * faster than a turn step's heel; 0: it has too little time to rise, and goes from rest to rest with the quintic (foot.ts). Null: no step in place.
 */
export function heelHalfInPlace(b: Builder, i: number, pitch: number): number | null {
  if (flatBeforeStep(b, i) === null) return null;
  const time = b.stances[i].to - b.stances[i].ho;
  return time < HEEL_LEAD / 2 ? 0 : (Math.LN2 * pitch) / (1.2 * HEEL_RATE * time);
}

/** The highest push-off pitch (rad) that the heel of stance i has time to rise to. */
export function highestHeel(b: Builder, i: number): number {
  const flat = flatBeforeStep(b, i);
  return flat === null ? Infinity : HEEL_RATE * (b.stances[i].to - flat);
}

/** The heels of the steps in place begin to rise early enough for their pitch (pelvis.ts pushOffOf; `pitch`: per drawer), for both drawers at once. */
export function leadHeels(b: Builder, pitch: ReadonlyArray<readonly number[]>): void {
  b.stances.forEach((st, i) => {
    const up = Math.max(...pitch.map((p) => p[i]));
    const flat = flatBeforeStep(b, i);
    if (flat !== null && st.to > st.ho) st.ho = Math.max(flat, Math.min(st.ho, st.to - Math.max(HEEL_LEAD, up / HEEL_RATE)));
  });
}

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

/** The largest turn (rad) that the hips take back within the blend of an action without a jerk; a larger one takes them longer (`backTime`). */
const EVEN_BACK = 25 * DEG;

/** How long the hips take back a turn of `off`: at least the blend of the action. (A walk that starts before that takes the heading from there.) */
const backTime = (off: number): number => ACTION_BLEND * Math.max(1, Math.sqrt(Math.abs(off) / EVEN_BACK));

/**
 * An authored heading, as the hips follow it. `steps`: the one that turn steps are planned for, where an action that ends gives its turn back
 * within its blend. Feet take the turn back in steps of their own; a slower return would only send them out toward a turn that is over.
 */
export type Authored = ((t: number) => number) & { steps?: (t: number) => number };

/**
 * The facing layer over a base heading: each root-turning action turns the heading toward its target, by its weight
 * × smoothstep(0, turnTime, t − max(start, gate)), and back from the moment its weight begins to fall (for the hips over `backTime`). An action
 * that has waited for the gate for longer than it has left before that moment, and has less than ACTION_BLEND left, does not turn it at all: the
 * body would swing round for an action that has ended. The side it turns to is chosen when it begins and then kept, so the heading stays
 * continuous while the heading under it turns too (the shorter side would flip half way).
 */
export function facing(input: PlanInput, actions: readonly Action[], base: (t: number) => number, gate: number, root: (t: number) => V3): Authored {
  const layered = (time: (off: number) => number) => {
    let heading = base;
    for (const a of actions) {
      const under = heading;
      const from = Math.max(a.start, gate);
      const fall = (a.end ?? Infinity) - ACTION_BLEND;
      if (from > a.start && fall - from < Math.min(ACTION_BLEND, from - a.start)) continue;
      const toward = (t: number): number | null => {
        const target = targetPosition(input, a.target, t);
        return target && headingTo(root(t), target);
      };
      let first: { to: number; under: number; off: number } | null = null;
      // the turn at t: the shorter way round as it begins, and from there on as far as the target and the heading under it have moved since
      const turned = (t: number, h: number): number | null => {
        const to = toward(t);
        if (to === null) return null;
        if (!first) {
          const start = toward(from);
          const at = start === null ? { to, under: h } : { to: start, under: under(from) };
          first = { ...at, off: wrap(at.to - at.under) };
        }
        return unwrapNear(wrap(to - h), first.off + unwrapNear(to, first.to) - first.to - (h - first.under));
      };
      let back: number | null = null;
      heading = (t) => {
        const h = under(t);
        const off = t > from ? turned(t, h) : null;
        if (off === null) return h;
        let out = 1;
        if (t > fall) {
          back ??= time(turned(fall, under(fall)) ?? off);
          out = 1 - smoothstep(0, back, t - fall);
        }
        return h + off * actionWeight({ start: a.start }, t) * smoothstep(0, turnTimeOf(a.clip), t - from) * out;
      };
    }
    return heading;
  };
  return Object.assign(layered(backTime), { steps: layered(() => ACTION_BLEND) });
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
  const clearance = 0.5 * STEP_CLEARANCE * b.L;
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

/** Largest twist (rad) of a planted leg with heading `fn` from t0 on, while `n` pairs from `ts` take the feet from their yaws to `to`. */
function steppedTwist(b: Builder, t0: number, ts: number, n: number, yaw: number, to: number, fn: (t: number) => number): number {
  const P = pairDuration(b);
  const sw = turnSwingTime(b.L, PLAN_WALK);
  const first: Side = to > yaw ? 'L' : 'R';
  const now = footYaws(b, yaw);
  const end = ts + n * P;
  let worst = 0;
  for (const side of ['L', 'R'] as const) {
    const lift = side === first ? TURN_ROLL : TURN_ROLL + sw + TURN_PAIR_GAPS[0];
    // the foot stands from the landing of step k (or t0) to its lift in pair k + 1 (or the end)
    for (let k = 0; k <= n; k++) {
      const from = k === 0 ? t0 : ts + (k - 1) * P + lift + sw;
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
 * begun), or when the steps would lead to the other side of the feet than `side`, the one (< 0 or > 0) to which the heading turns now:
 * the feet go back once the turn is over, not instead of it. `open`: the heading goes on turning at the end (the walk that follows takes
 * the rest of the turn).
 */
function planTurn(b: Builder, pieces: readonly HeadingPiece[], ts: number, target: (t: number) => number, room: number, open = false, side = 0): SteppedTurn | { back: number } {
  const h0 = headingAt(pieces, ts);
  const r0 = headingRate(pieces, ts);
  const yaw = meanFootYaw(b, h0);
  const P = pairDuration(b);
  const now = footYaws(b, h0);
  // (a heading that is already at the limit and still turning cannot stop at once)
  const limit = Math.max(HIP_TWIST_PLAN, Math.max(Math.abs(h0 - now.L), Math.abs(h0 - now.R)) + Math.abs(r0) * FOLLOW_TIMES[FOLLOW_TIMES.length - 1] * CARRY + 1e-9);
  const share = PLAN_WALK.maxTurnInPlace * DEG;
  const build = (n: number, to: number): SteppedTurn | null => {
    for (const times of [slowerTimes(r0), FOLLOW_TIMES])
      for (const { wait, lead } of TURN_TIMINGS) {
        const T = (lead + n) * P;
        if (T > room + 1e-9) continue;
        const w = wait * P;
        const steps = ts + lead * P;
        for (const tau of times) {
          const turn = open ? openTurn : evenTurn;
          const fn = (t: number) => h0 + (to - h0) * turn(t - ts - w, T - w) + r0 * tau * release((t - ts) / tau);
          if (steppedTwist(b, ts, steps, n, yaw, to, fn) <= limit) return { pairs: n, yaw, to, steps, end: ts + T, fn };
        }
      }
    return null;
  };
  const top = Math.min(Math.floor(room / P + 1e-9), MAX_PAIRS);
  let n = 1;
  for (let tries = 0; n <= top && tries <= MORE_PAIRS; n++) {
    const to = target(ts + n * P);
    if (Math.abs(to - yaw) <= hipRange(b, yaw) || (to - yaw) * side < 0) return { back: ts + n * P };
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
  const times = [...slowerTimes(r0), ...FOLLOW_TIMES];
  for (const tau of times)
    for (let share = cut && until - ts < TOO_LATE ? 0 : most; share >= 0.1; share *= 0.93) {
      const fn = turn(share, tau);
      if (within(fn)) return fn;
    }
  // no turn: the heading comes to rest, as gently as the range allows
  const rest = times.find((tau) => within(turn(0, tau)));
  return turn(0, rest ?? FOLLOW_TIMES[FOLLOW_TIMES.length - 1]);
}

/** A hip turn that would start less than this before the next walk is not started (s). */
const TOO_LATE = 0.5;
/** Look-ahead for a turn that will pass the hip range (s), and the scan step (grid instants). */
const LOOK = 1.5;
const SCAN = 60;
/** Lag behind the authored heading (rad) beyond which a turn is reported as slow. */
const SLOW_TURN = (PLAN_WALK.standTwistMax + 15) * DEG;

/** From holding still at `from` to the authored heading `demand`: always between the two, and `slow` times as long as the hips need to lose their rate. */
function followFrom(pieces: readonly HeadingPiece[], demand: (t: number) => number, from: number, slow = 1): (t: number) => number {
  const h = headingAt(pieces, from);
  const rate = headingRate(pieces, from);
  if (Math.abs(h - demand(from)) < 1e-9 && Math.abs(rate - (demand(from) - demand(from - RATE_DT)) / RATE_DT) < 1e-4) return demand;
  const T = followTime(rate);
  return (t) => {
    const u = (t - from) / (T * slow);
    if (u >= 1) return demand(t);
    const hold = h + rate * T * release((t - from) / T);
    return hold + (demand(t) - hold) * smoother(u);
  };
}

/** The most (rad/s) that the rate of hips which turn without turn steps changes within EVEN_DT, a frame at 30 fps, and how much longer they may take for it. */
const EVEN_RATE = 30 * DEG;
const EVEN_DT = 1 / 30;
const EVEN_TIMES = [1, 1.25, 1.5, 1.75, 2, 2.5];

/** The largest change (rad/s) of the rate of a heading within EVEN_DT over [t0, t1). */
function uneven(h: (t: number) => number, t0: number, t1: number): number {
  let most = 1e-9;
  for (let t = t0; t < t1; t += 4 * GRID_DT) most = Math.max(most, Math.abs(h(t + EVEN_DT + GRID_DT) - h(t + EVEN_DT) - h(t + GRID_DT) + h(t)) / GRID_DT);
  return most;
}

/** The quickest `followFrom` with which the hips turn evenly; where none does, the one that comes closest to it. `made`: what the hips make of it. */
function followEvenly(pieces: readonly HeadingPiece[], demand: (t: number) => number, from: number, made = (ref: (t: number) => number) => ref): (t: number) => number {
  const span = followTime(headingRate(pieces, from)) * EVEN_TIMES[EVEN_TIMES.length - 1];
  let best = { ref: demand, most: Infinity };
  for (const slow of EVEN_TIMES) {
    const ref = followFrom(pieces, demand, from, slow);
    const most = uneven(made(ref), from, from + span);
    if (most < best.most) best = { ref, most };
    if (most <= EVEN_RATE) break;
  }
  return best.ref;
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
  const range = hipRange(b, here, Math.max(Math.abs(here - yaw), Math.abs(here + carryOf(rate) - yaw))) + 1e-9;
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

/**
 * Standing at `pos` over [t0, t1): the heading follows the authored one (`demand`) within the hip range and turns in
 * steps beyond it. `t1` is the start of the next walk (a turn that would not end before it is cut short: the walk's start
 * turn takes over), or the horizon with `open` true. Pushes the heading pieces.
 */
export function stand(b: Builder, pieces: HeadingPiece[], pos: V3, t0: number, t1: number, open: boolean, demand: Authored): void {
  if (t1 <= t0) return;
  let ref = followFrom(pieces, demand, t0);
  pieces.push({ t0, fn: ref });
  // since when `ref` is followed, until it is known whether the feet step
  let begun: number | null = t0;
  let i = 0;
  for (let t = t0; t < t1; t = t0 + i * GRID_DT) {
    const here = headingAt(pieces, t);
    const yaw = meanFootYaw(b, here);
    const rest = here + carryOf(headingRate(pieces, t));
    // (where the piece began, up to a grid step ago, is in the range too: a slower return leaves it later)
    const began = begun === null ? here : headingAt(pieces, begun);
    const range = hipRange(b, here, Math.max(...[here, rest, began].map((h) => Math.abs(h - yaw)))) + 1e-9;
    const until = Math.min(t1, t + LOOK);
    // (a heading that is out of the range, and may be so much, is held to it once it has come into it)
    const own = hipRange(b, here) + 1e-9;
    const leaves = (fn: (t: number) => number) => {
      let x = t;
      for (let reach = range; x <= until && Math.abs(fn(x) - yaw) <= reach; x += 4 * GRID_DT) if (Math.abs(fn(x) - yaw) <= own) reach = own;
      return x;
    };
    let exit = leaves(ref);
    // (nor may it set out on a turn that the next walk or hold cuts short; hips that already turn may go on, but not faster
    // than HIP_RATE)
    const atRest = Math.abs(headingRate(pieces, t)) < 2 * DEG;
    const late = !open && t1 - t < TOO_LATE && fastest(ref, t, t1) > (atRest ? SLOW_RATE : HIP_RATE);
    if (exit > until && !open && until === t1 && (late || Math.abs(carriedTo(ref, t1) - yaw) > range)) exit = t1;
    if (exit > until) {
      // the hips make this turn alone: they may take longer to come into it
      if (begun !== null) {
        const even = followEvenly(pieces, demand, begun);
        if (leaves(even) > until && (open || until < t1 || Math.abs(carriedTo(even, t1) - yaw) <= range)) pieces[pieces.length - 1] = { t0: begun, fn: (ref = even) };
        begun = null;
      }
      i += SCAN;
      continue;
    }
    // the turn begins when the authored heading begins to move out of the range
    let ts = t;
    while (ts < exit && Math.abs(ref(ts + GRID_DT) - ref(t)) < 0.01 * DEG) ts += GRID_DT;
    // the side of the feet to which the heading turns: where it leaves the range, or, out of it already, where it is on its way to
    const side = exit > until || exit >= t1 ? 0 : (exit > t ? ref(exit) : demand(t)) - yaw;
    const turn = planTurn(b, pieces, ts, demand.steps ?? demand, open ? Infinity : t1 - ts, false, side);
    let end: number;
    if ('back' in turn) {
      // no steps: the hips make the same turn, as much smaller as they need to stay in their range
      const last = Math.min(t1, ts + 4 * LOOK);
      let over = Math.min(last, turn.back, side ? Math.max(exit, ts + SCAN * GRID_DT) : Infinity);
      while (over < last && (demand(over) - yaw) * Math.sign(side) > hipRange(b, yaw)) over = Math.min(last, over + GRID_DT);
      // (over [ts, until], following `fn`)
      const alone =
        (until: number, cut = !open && until === t1, most = 1) =>
        (fn: (t: number) => number) => {
          const own = begun === null ? pieces : [...pieces.slice(0, -1), { t0: begun, fn }];
          return smallTurn(fn, ts, until, cut, headingAt(own, ts), headingRate(own, ts), yaw, range, most);
        };
      // whether hips that turn by themselves until then can rest in their range, or turn steps go on evenly with their turn
      const holds = (until: number) => {
        const fn = alone(until)(ref);
        if (Math.abs(carriedTo(fn, until) - yaw) <= range) return true;
        const then = [...pieces, { t0: ts, fn }];
        const rate = headingRate(then, until);
        if (hipTwist(b.stances, () => fn(until) + rate * FOLLOW_TIMES[FOLLOW_TIMES.length - 1] * CARRY, until, until).angle > HIP_TWIST_PLAN) return false;
        const next = planTurn(b, then, until, demand.steps ?? demand, open ? Infinity : t1 - until, false, rate);
        return !('back' in next) && uneven(next.fn, until, next.end) <= EVEN_RATE;
      };
      const far = (until: number) => {
        const fn = alone(until)(ref);
        let most = 0;
        for (let x = ts; x <= over; x += 4 * GRID_DT) most = Math.max(most, Math.abs(fn(x) - here));
        return most;
      };
      // until no step would be needed, or the authored heading is back in the range. A turn that is over by then may end outside it, on
      // the other side: the last of its way back is left for steps, if keeping it in the range would take more than half of the turn
      end = Math.min(last, Math.max(over, turn.back));
      if (end > over) for (const full = far(over); end > over && (far(end) < full / 2 || !holds(end));) end = Math.max(over, end - 12 * GRID_DT);
      // (they come to rest at the start of the next walk, and where nothing goes on with their turn)
      let cut = (!open && end === t1) || !holds(end);
      // (at the start of a piece they may take longer to come into it)
      if (begun !== null) pieces[pieces.length - 1] = { t0: begun, fn: (ref = followEvenly(pieces, demand, begun, alone(end, cut))) };
      cut ||= !holds(end);
      // (a turn there and back, or back and out again, that has no time for all of its way is as much smaller as it needs to be even)
      let fn = alone(end, cut)(ref);
      for (let most = 0.85; most > 0.1 && uneven(fn, ts, end - EVEN_DT) > EVEN_RATE; most *= 0.85) fn = alone(end, cut, most)(ref);
      pieces.push({ t0: ts, fn });
    } else end = stepTurn(b, pieces, pos, ts, turn);
    ref = followFrom(pieces, demand, end);
    pieces.push({ t0: end, fn: ref });
    begun = end;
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
