/**
 * Standing: facing toward action targets, and turns in place.
 *
 * Root-turning actions are every clip with a target except look, look-around, walk and sit; `turn` takes 1.1 s, the
 * others 0.8 s. The body turns to one thing at a time (`goalsOf`): to the action that runs until that lets go of it, 0.4 s before
 * its end; in a pause of up to 0.4 s to the next action, and in one of up to 1.2 s (PAUSE) too, unless home is the first part of the
 * way there or a kneel or crouch comes between; else home, to its own heading. Actions at one place are one thing, and a turn that
 * is on its way goes on where the next thing lies further on the same way (`Way`).
 * The authored heading goes toward an action by weight·smoothstep(0, turnTime, u), where u starts no earlier than the last
 * 0.6 s of the preceding walk, and home over 0.4 to 1.1 s (`backTime`). Every turn goes the shorter way from where the body
 * really is: the plan asks again (`Authored.from`) as often as it has laid a piece of the heading, because hips and feet do
 * not always get as far as they were asked to (`facing`).
 *
 * The root follows it as long as the hips can take the difference to the planted feet: at most standTwistMax
 * from their mean yaw and hipTwistMax from either foot; they turn no faster than HIP_RATE, unless a walk or turn steps
 * have set them going. Feet never pivot. A turn beyond that is stepped: pairs of turn steps
 * (reason `turn-step`) with equal shares of the turn, at most maxTurnInPlace each and as many as keep every planted leg
 * within hipTwistMax, and the heading turns at an even rate with the steps, later than authored. An action that ends before
 * they could make its whole turn is turned to as far as the pairs take it for which it has the time (`planTurn`), or the steps go
 * on to what counts after it, when that is on the same way (`stepsAhead`). A turn that lags its authored heading by more than
 * SLOW_TURN is reported (`turn-slow`).
 */
import { seatedLegs, type SeatedLegs } from '../posture.js';
import { smoothstep } from '../../../core/math.js';
import { DEG, GRID_DT, clamp, headingTo, r6, smoother, unwrapNear, wrap } from './frame.js';
import { isStandKind } from './foot.js';
import {
  CARRY,
  FOLLOW_TIMES,
  HIP_TWIST_PLAN,
  RATE_DT,
  carriedTo,
  carryOf,
  evenTurn,
  fadeTime,
  followTime,
  headingAt,
  headingRate,
  openTurn,
  rateToRest,
  release,
  slowerTimes,
  type HeadingPiece,
} from './heading.js';
import { ACTION_BLEND, HEAD_REACH, NON_TURNING_CLIPS, PLAN_WALK, STEP_CLEARANCE, TURN_PAIR_GAPS, actionWeight, turnSwingTime, turnTimeOf } from './params.js';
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

/** Clips during which no foot can take a turn step (acting.ts). */
const FEET_HELD: readonly string[] = ['kneel', 'crouch-inspect'];

/** A body does not turn away from what comes next in a pause of up to this (s): it would come back before it is home, or as it gets there. */
export const PAUSE = 1.2;

/** Time step in which the way that a target goes round the body is followed (s). */
const TARGET_DT = 0.1;

/** A body that has turned round by up to this much more than half a turn goes on, or back, the way it has begun (rad). */
const UNWIND = 10 * DEG;

/** The most (rad) that a body still turns to what has ceased to count, until it rests; in the short time that a walk's end leaves it, a little more. */
const REST_TURN = 5 * DEG;
const SHORT_REST = 8 * DEG;
/** The most (rad/s²) that a turn speeds up on average before it is given up: what is over at once hardly turns the body. */
const SPEED_UP = 400 * DEG;

/** The fastest rate (rad/s) at which a turn may be given up `time` seconds after it had the rate `rate`, for it to come to rest within `turn`. */
const rateAtEnd = (time: number, turn: number, rate = 0): number => Math.min(rateToRest(turn), Math.abs(rate) + SPEED_UP * time);

/**
 * Whether a turn that has the rate `rate` at `from` comes to rest as soon as it should when it is given up at `until`; it need not where what counts then
 * (`next`) lies further on the same way for the body as it is by then.
 */
const restsSoon = (fn: (t: number) => number, from: number, until: number, rate: number, next = NaN): boolean => {
  const rest = carriedTo(fn, until);
  return Math.abs(rest - fn(until)) <= carryOf(rateAtEnd(until - from, REST_TURN, rate)) || (unwrapNear(next, rest) - rest) * Math.sign(rest - fn(until)) >= -REST_TURN;
};

/** A character has its back to a seat when it is no further off it than AT_SEAT (rad); with its own heading, NEAR_SEAT will do. */
const AT_SEAT = 5 * DEG;
const NEAR_SEAT = 15 * DEG;

/** Two targets are in one direction when they are less than this apart (rad): the body does not turn from one to the other. */
const ONE_WAY = 0.5 * DEG;

/** What counts for a body from `from` until the next one does: the target of an action, or (without one) a seat before a sit, or its own heading. */
interface Goal {
  from: number;
  a?: Action;
  /** the heading that has the back to the seat */
  seat?: number;
  /** when the action lets go of the body, and the way to its target (unwrapped, from the shorter way at `from`) */
  fall: number;
  toward: (t: number) => number;
}

/** Whether two seat points are one seat. */
export const sameSeat = (a: V3, b: V3): boolean => a.every((v, i) => Math.abs(v - b[i]) < 0.02);

/** How far the character's place may be from the floor point under its seat: behind it, further ahead than its feet, sideways (m). */
export const REACH = { behind: 0.1, beyond: 0.15, side: 0.2 } as const;

/** Whether a body at `pos` stands over a seat: so near to the floor point under it that its place does not say which way the seat faces. */
export const overSeat = (pos: V3, seat: V3): boolean => Math.hypot(pos[0] - seat[0], pos[2] - seat[2]) < REACH.side;

/** The heading that has the back of a body at `pos` to a seat in front of which it stands. */
export const backTo = (pos: V3, seat: V3): number => headingTo([seat[0], pos[1], seat[2]], pos);

/** How far (rad) a heading is off another one. */
export const offWay = (way: number) => (heading: number) => Math.abs(wrap(heading - way));

/**
 * The one heading that a sit asks for, its `way`, by which alone it is judged (sitting.ts), and the action that says it (`by`; none: the seat does, or the
 * character's own heading, `own`). What the body is led to as the sit begins (`to`), by the action `now` (none: the way home, or to the seat), and the
 * action that was over last before that (`last`).
 */
export interface SitWay {
  way: number;
  by?: Action;
  own: number;
  to: number;
  now?: Action;
  last?: Action;
}

/** The legs of the character on a seat of this height above its floor (m). */
export function legsOnSeat(input: PlanInput, seatHeight: number): SeatedLegs {
  const { leg, foot } = input.drawers.procedural;
  return seatedLegs({ hipHeight: leg.hipHeight, thigh: leg.thigh, shin: leg.shin, ankleHeight: foot.ankle }, seatHeight, input.body.height);
}

/**
 * What counts for a standing body, from `gate` on (its feet stand from `stands` on: a sit that is written for before that begins then): the action that
 * runs, from its start until it lets go (the last one that began, where several run); in a pause the next action, when it begins within ACTION_BLEND of the
 * end of the one before, or within PAUSE of it and the way home does not come first (`homeFirst`), nor something to look at meanwhile for which the body has
 * to come home (`looksFromHome`); else the way home. An action that lets go before the body could begin to turn to it does not count, nor one that has
 * waited for the gate for longer than it has left before that moment, when it has less than ACTION_BLEND left. In a pause during a kneel or a crouch the way
 * home counts: its hips come back between two things that the hands do, and the arms, which go with the hips, pass the raised thigh and the helmet. Before a
 * sit nothing that is over or yet to come turns the character away from its seat: what begins as it sits down, or after that, or up to PAUSE before and goes
 * on through the sit (up to ACTION_BLEND before when it does not), counts from the sit on, unless it says the way of the sit (`wayOf`) or brings the body
 * nearer to that; and in a pause before the sit the body stays as it is when it has its back to the seat (`beforeSit`). The seat holds it so, and the pause
 * to the next action is measured from the moment at which it is up again (`upAt`).
 */
function goalsOf(
  input: PlanInput,
  actions: readonly Action[],
  base: (t: number) => number,
  gate: number,
  stands: number,
  root: (t: number) => V3,
): { goals: Goal[]; way: (sit: number) => { at: number; way: number; by?: Action; now?: Action; last?: Action } | undefined } {
  /** when a sit can begin, and where the character stands then */
  const sitAt = (sit: Action): number => Math.max(sit.start, stands);
  const standAt = (sit: Action) => root(sitAt(sit));
  /** whether a sit has a seat that stays where it is and that the character reaches from there; one without is refused (sitting.ts) */
  const hasSeat = (sit: Action): boolean => {
    const seat = sit.target !== undefined && input.targets[pointKey(sit.target)]?.kind === 'static' && targetPosition(input, sit.target, sit.start);
    if (!seat) return false;
    const pos = standAt(sit);
    return Math.hypot(seat[0] - pos[0], seat[2] - pos[2]) <= legsOnSeat(input, seat[1] - pos[1]).footForward + REACH.beyond;
  };
  // what the character does, in time order; a sit that has no such seat is not among it
  const done = input.placement.actions.filter((a) => a.clip !== 'sit' || hasSeat(a)).sort((a, b) => a.start - b.start);
  const turns: Goal[] = [];
  const seatOf = (sit: Action): V3 => targetPosition(input, sit.target, sit.start)!;
  /** when a character is up from a seat: at the end of the sit, or as it walks off or sits down on another seat (a sit without an end lasts until then) */
  const upAt = (sit: Action): number => {
    const leaves = done.find((a) => a.start > sit.start && (a.clip === 'walk' || (a.clip === 'sit' && !sameSeat(seatOf(a), seatOf(sit)))));
    return Math.min(sit.end ?? Infinity, leaves?.start ?? Infinity);
  };
  const sits = done.filter((a) => a.clip === 'sit' && upAt(a) > stands);
  /** from when on the body can turn to an action: not before the gate, nor before it is up from the seat on which it sits as the action begins */
  const freeFor = (a: Action): number => {
    const start = Math.max(a.start, gate);
    const on = sits.find((x) => sitAt(x) <= start && start < upAt(x));
    return on ? upAt(on) : start;
  };
  /**
   * The way of a sit. In front of a seat the seat says it. Over the seat nothing but the character does: it is what goes on through the sit and was there
   * before it, a `turn` that began before the character can sit down, or else another action that it could turn to for more than PAUSE before that (what
   * begins later is what the hands take up as it sits down); with none its own heading.
   */
  const wayOf = (sit: Action): { way: number; by?: Action } => {
    const [t, pos, seat] = [sitAt(sit), standAt(sit), seatOf(sit)];
    if (!overSeat(pos, seat)) return { way: backTo(pos, seat) };
    const on = actions.filter((a) => a.start < t && (a.end ?? Infinity) - ACTION_BLEND > t && targetPosition(input, a.target, t));
    const by = on.filter((a) => a.clip === 'turn').at(-1) ?? on.filter((a) => freeFor(a) < t - PAUSE - 1e-9).at(-1);
    return by ? { way: headingTo(pos, targetPosition(input, by.target, t)!), by } : { way: base(t) };
  };
  /** how far a heading is off the way of a sit */
  const offOf = (sit: Action) => offWay(wayOf(sit).way);
  /** whether a walk, a kneel or a crouch comes between the thing `x` and a sit */
  const between = (x: Goal, sit: Action): boolean => done.some((a) => a.start < sitAt(sit) && (a.clip === 'walk' ? a.start > x.from : FEET_HELD.includes(a.clip) && (a.end ?? Infinity) > x.fall));
  const toSeats = new Map<Action, Goal>();
  /**
   * What counts before a sit for a body that did `last` before, and stands as `now` has it: it stays so when it has its back to the seat; else its own
   * heading when that has, near enough; else it turns its back to the seat. After a walk, kneel or crouch it is its own heading, and so it is over
   * the seat, where nothing that runs says which way it faces (`wayOf`).
   */
  const beforeSit = (sit: Action, last: Goal, now: Goal): Goal => {
    if (between(last, sit) || overSeat(standAt(sit), seatOf(sit))) return home;
    const off = offOf(sit);
    const still = !now.a || input.targets[pointKey(now.a.target)]?.kind === 'static';
    if (still && off(now.toward(Math.min(sitAt(sit), now.fall))) <= AT_SEAT) return now;
    if (off(base(sitAt(sit))) <= NEAR_SEAT) return home;
    if (!toSeats.has(sit)) {
      const seat = backTo(standAt(sit), seatOf(sit));
      toSeats.set(sit, { from: -Infinity, fall: Infinity, seat, toward: () => seat });
    }
    return toSeats.get(sit)!;
  };
  const home: Goal = { from: -Infinity, fall: Infinity, toward: base };
  const held = (t: number) => done.some((a) => FEET_HELD.includes(a.clip) && a.start <= t && t < (a.end ?? Infinity) - ACTION_BLEND);
  /**
   * Whether the head looks at something in the pause from `rest` to the next action for longer than it takes to get there, which it does not reach from
   * where the body faces at either end (`at`: as the pause begins), and to which its own heading is nearer.
   */
  const looksFromHome = (rest: number, at: number, next: Goal): boolean =>
    done.some((a) => {
      const [from, until] = [Math.max(a.start, rest), Math.min(a.end ?? Infinity, next.from)];
      if (a.clip !== 'look' || until - from <= ACTION_BLEND + GRID_DT / 2) return false;
      const target = targetPosition(input, a.target, from);
      if (!target) return false;
      const off = (h: number) => Math.abs(wrap(headingTo(root(from), target) - h));
      const least = Math.min(off(at), off(next.toward(next.from)));
      return least > HEAD_REACH && off(base(from)) < least;
    });
  /** whether the way home is the first part of the way to the next action (at most UNWIND past half a turn), or a kneel or crouch comes before it */
  const homeFirst = (rest: number, at: number, next: Goal): boolean => {
    if (done.some((a) => FEET_HELD.includes(a.clip) && a.start < next.from && (a.end ?? Infinity) > rest)) return true;
    const [here, then] = [base(next.from), next.toward(next.from)];
    const [back, on] = [wrap(here - at), wrap(then - here)];
    if (Math.abs(wrap(then - at)) <= ONE_WAY) return false;
    return Math.min(Math.abs(back), Math.abs(on)) <= ONE_WAY || (back * on > 0 && Math.abs(back + on) <= Math.PI + UNWIND);
  };
  /** the action that has let go of the body last, at the time t */
  const overLast = (t: number) => turns.filter((x) => x.fall <= t).reduce<Goal | undefined>((l, x) => (l && l.fall > x.fall ? l : x), undefined);
  const counts = (t: number): Goal => {
    const runs = turns.filter((x) => x.from <= t && t < x.fall).at(-1);
    if (runs) return runs;
    const last = overLast(t);
    const next = turns.find((x) => x.from > t);
    if (!last || held(last.fall)) return home;
    // the seat holds the body as it sat down; when it is up again, the pause begins there
    const sat = sits.filter((a) => sitAt(a) <= t && upAt(a) > last.fall).at(-1);
    const now = sat ? counts(sitAt(sat) - GRID_DT / 2) : last;
    if (sat && t < upAt(sat)) return now;
    const sit = sits.find((a) => sitAt(a) > t && sitAt(a) <= (next?.from ?? Infinity) + ACTION_BLEND + 1e-9);
    if (sit) return beforeSit(sit, last, now);
    if (!next) return home;
    const [rest, at] = sat ? [upAt(sat), now.toward(Math.min(sitAt(sat), now.fall))] : [last.fall, last.toward(last.fall)];
    const pause = next.from - Math.max(last.fall + ACTION_BLEND, sat ? rest : -Infinity) - GRID_DT / 2;
    return pause <= ACTION_BLEND || (pause <= PAUSE && !homeFirst(rest, at, next) && !looksFromHome(rest, at, next)) ? next : home;
  };
  /** whether an action that begins at t brings the body nearer to the way of a sit than what counts without it (what is over too late for the turn back does) */
  const nearerSeat = (a: Action, sit: Action, t: number): boolean => {
    const at = targetPosition(input, a.target, t);
    const off = offOf(sit);
    const aside = (g: Goal) => off(g.toward(Math.min(sitAt(sit), g.fall)));
    const without = counts(Math.max(t, sitAt(sit) - backTime(aside(counts(t)))));
    return !!at && off(headingTo(root(t), at)) < aside(without);
  };
  for (const a of actions) {
    const start = Math.max(a.start, gate);
    const free = freeFor(a);
    const fall = (a.end ?? Infinity) - ACTION_BLEND;
    // (one that begins this shortly before a sit and goes on through it is what the hands take up as the character sits down: it counts from the sit on,
    // unless it says the way of the sit or brings the body nearer to that; one that ends as the character sits down only when it begins with the sit)
    const sit = sits.find((x) => sitAt(x) >= free && sitAt(x) <= free + (fall > sitAt(x) ? PAUSE : ACTION_BLEND) + 1e-9);
    const from = sit && wayOf(sit).by !== a && !nearerSeat(a, sit, start) ? sitAt(sit) : start;
    if (fall <= from || fall - from < Math.min(ACTION_BLEND, from - a.start)) continue;
    if (!targetPosition(input, a.target, from)) continue;
    const way = (t: number) => headingTo(root(t), targetPosition(input, a.target, t)!);
    const at = [way(from)];
    const toward = (t: number) => {
      const k = Math.max(0, Math.floor((t - from) / TARGET_DT));
      while (at.length <= k) at.push(unwrapNear(way(from + at.length * TARGET_DT), at[at.length - 1]));
      return unwrapNear(way(t), at[k]);
    };
    turns.push({ from, a, fall, toward });
  }
  /** whether two actions are at one place, or at two in the same direction: to the body they are one thing */
  const same = (a: Action, c: Action, t: number): boolean => {
    if (a === c || pointKey(a.target) === pointKey(c.target)) return true;
    const fixed = [a, c].every((x) => input.targets[pointKey(x.target)]?.kind === 'static');
    return fixed && Math.abs(wrap(headingTo(root(t), targetPosition(input, a.target, t)!) - headingTo(root(t), targetPosition(input, c.target, t)!))) < ONE_WAY;
  };
  const goals = [home];
  const events = [...turns.flatMap((x) => [x.from, x.fall]), ...sits.flatMap((a) => [sitAt(a), upAt(a)]).filter((t) => turns.length && t > turns[0].from)];
  for (const t of events.sort((p, q) => p - q)) {
    if (t === Infinity) break;
    const g = counts(t);
    const last = goals[goals.length - 1];
    if (g.a && last.a ? !same(g.a, last.a, t) : g.a !== last.a || g.seat !== last.seat) goals.push({ ...g, from: t });
  }
  return {
    goals,
    way: (start) => {
      const sit = sits.find((x) => x.start === start);
      if (!sit) return undefined;
      const before = sitAt(sit) - GRID_DT / 2;
      // (two things at one place are one goal; the one that counts is the one that runs, or that was over last)
      return { at: sitAt(sit), now: counts(before).a, last: overLast(before)?.a, ...wayOf(sit) };
    },
  };
}

/** A heading that is at `h` and turns at `rate` at the time `from`, on its way into `then`: it comes to rest over `T` and goes over to it in `slow` times that. */
const fadeInto =
  (then: (t: number) => number, h: number, rate: number, from: number, T: number, slow = 1) =>
  (t: number) => {
    const u = (t - from) / (T * slow);
    if (u >= 1) return then(t);
    const hold = h + rate * T * release((t - from) / T);
    return hold + (then(t) - hold) * smoother(u);
  };

/** A list of actions with the sit at `sit` at `to` instead, for `lasts` seconds at the least, and the actions `along` moved with it. */
export function sitLater(sit: number, to: number, along: readonly Action[], lasts = 0): (list: readonly Action[]) => Action[] {
  // (as an author writes them: what began with the sit still does to the last digit)
  const by = (t: number) => r6(t + to - sit);
  const moved = new Map(along.map((a) => [a, { ...a, start: by(a.start), ...(a.end === undefined ? {} : { end: by(a.end) }) }]));
  const its = (a: Action) => ({ ...a, start: to, ...(a.end === undefined ? {} : { end: Math.max(a.end, r6(to + lasts)) }) });
  return (list) => list.map((a) => (a.clip === 'sit' && a.start === sit ? its(a) : (moved.get(a) ?? a))).sort((p, q) => p.start - q.start);
}

/** A heading, or a share of a turn, at time t. */
type Turn = (t: number) => number;

/** The whole turn to one thing (the heading at time t), and until when it counts. */
interface Ahead {
  to: (t: number) => number;
  until: number;
}

/**
 * An authored heading, as the hips follow it. `until`: until when what it asks for now counts; `home`: whether that is the body's own heading, and not
 * an action's target; `ahead`: what counts now and after it, for turn steps.
 * `from`: the same heading from the time t on, for a body that is at `h` by then; `later`: the one, and the scene, when the sit at `sit` begins at `t` instead, with the actions `along` moved with it; `way`: the
 * way of the sit at `sit` (`SitWay`; none for one without a seat that the character reaches). (A plain function counts all the time.)
 */
export type Authored = ((t: number) => number) & {
  ahead?: readonly Ahead[];
  until?: number;
  home?: boolean;
  from?: (t: number, h: number) => Authored;
  later?: (sit: number, t: number, along: readonly Action[]) => { input: PlanInput; demand: Authored };
  way?: (sit: number) => SitWay | undefined;
};

/**
 * The way of a body to one goal: its heading, where that ends (short of the whole turn when it has no time for it), the whole turn, and the whole
 * turns that its own heading has got more than the authored one.
 */
interface Way {
  heading: (t: number) => number;
  end: (t: number) => number;
  whole: (t: number) => number;
  home: number;
}

/**
 * The facing layer over a base heading: the body turns to what counts (`goalsOf`), one after the other, each from where it is when that begins to count. To
 * an action by its weight × smoothstep(0, turnTime), home over `backTime`. So nothing that is over leads it on: it only comes to rest.
 *
 * Which way round is chosen as it sets off: the shorter way from where it is. `from` says where that is, whenever the plan has laid a piece of the heading,
 * because hips and feet do not always get as far as they were asked to. `stands`: from when on it can sit down. `among`: all actions of which `actions` are
 * the first ones; what begins to count with one of the others is left out.
 */
export function facing(input: PlanInput, actions: readonly Action[], base: (t: number) => number, gate: number, stands: number, root: (t: number) => V3, among = actions): Authored {
  const all = goalsOf(input, among, base, gate, stands, root);
  const goals = all.goals.filter((g) => !g.a || actions.includes(g.a) || g.from < g.a.start);
  const goalAt = (t: number) => goals.filter((g) => g.from <= t).length - 1;

  /** Where `to` is for a body at `at`: on the way that it has begun (at most UNWIND more than the shorter one), else on the shorter one. */
  const round = (to: number, at: number) => (Math.abs(to - at) <= Math.PI + UNWIND ? to : unwrapNear(to, at));

  /**
   * The way to goal k of a body that is at `at` and turns at `rate` (over the base) at the time t; `whole`: the turn that it is on already; `last`: the
   * way that it is on, to the goal before. That one goes on as far as goal k lies on the same way round, and only the rest is a turn of its own.
   */
  const wayTo = (k: number, t: number, at: number, rate: number, home: number, whole?: (t: number) => number, last?: Way): Way => {
    const g = goals[k];
    const off = at - base(t);
    const under = (x: number) => base(x) + off;
    let way: Way;
    let carried = under;
    let slows = rate;
    if (g.a) {
      const more = (whole ? round(whole(t), at) : unwrapNear(g.toward(t), at)) - g.toward(t);
      const start = Math.min(g.a.start, g.from);
      const time = turnTimeOf(g.a.clip);
      const share = (x: number) => actionWeight({ start }, x) * smoothstep(0, time, x - g.from);
      const to = (x: number) => g.toward(x) + more;
      let end = under;
      const left = last ? last.end(t) - at : 0;
      const goesOn = last && Math.abs(left) > ONE_WAY ? clamp((to(t) - at) / left, 0, 1) : 0;
      if (last && goesOn > 0) {
        carried = (x) => under(x) + goesOn * (last.heading(x) - under(x));
        end = (x) => under(x) + goesOn * (last.end(x) - under(x));
        slows = (1 - goesOn) * rate;
      }
      const most = mostOf(k, t, under, carried, end, to, share);
      const turn = (x: number) => clamp(to(x) - end(x), -most, most);
      way = { heading: (x) => carried(x) + turn(x) * share(x), end: (x) => end(x) + turn(x), whole: to, home };
    } else {
      // (hips that still turn the other way need the time in which they lose that rate as well)
      const more = g.seat === undefined ? home : (whole ? round(whole(t), at) : unwrapNear(g.seat, at)) - g.seat;
      const to = (x: number) => g.toward(x) + more;
      const left = g.seat === undefined ? off - home : at - to(t);
      const time = backTime(left) + (rate * left > 0 ? fadeTime(rate) : 0);
      way = { heading: (x) => to(x) + (under(x) - to(x)) * (1 - smoothstep(0, time, x - t)), end: to, whole: to, home };
    }
    if (Math.abs(slows) < 1e-9) return way;
    // (what goes on does so at its rate; the rest of the rate fades)
    const { heading } = way;
    const fade = fadeInto((x) => heading(x) - carried(x), 0, slows, t, fadeTime(slows));
    return { ...way, heading: (x) => carried(x) + fade(x) };
  };

  const untilOf = (k: number) => goals[k + 1]?.from ?? Infinity;

  /**
   * The largest turn to goal k by `share`, on top of `carried` (which ends at `end`; all over the same base), with which the body comes to rest soon
   * after the last goal on this way has ceased to count: a goal that lies further on the same way takes the turn over.
   */
  const mostOf = (k: number, t: number, under: Turn, carried: Turn, end: Turn, to: Turn, share: Turn): number => {
    const from = goals[k].from;
    const side = Math.sign(to(t) - end(t)) || 1;
    let most = Infinity;
    for (let n = k; untilOf(n) < Infinity; n++) {
      const until = untilOf(n);
      const rateOf = (fn: (x: number) => number) => (fn(until) - fn(until - RATE_DT)) / RATE_DT;
      const [part, rate, was, wasRate] = [share(until), Math.max(1e-9, rateOf(share)), side * (carried(until) - under(until)), side * rateOf((x) => carried(x) - under(x))];
      const rests = Math.max(0, (rateAtEnd(until - from, SHORT_REST) - wasRate) / rate);
      const next = goals[n + 1];
      if (!next.a) return Math.min(most, rests);
      let [least, top] = [0, Math.min(most, Math.abs(to(until) - end(until)))];
      // (which way round that is, is a matter of where a body that comes to rest is: one that hurries on would make the long way the shorter one)
      const at = side * unwrapNear(next.toward(until) - under(until), side * (was + Math.min(top, rests) * part));
      const room = at + SHORT_REST;
      // (how far it goes on from where it is by then)
      const far = (m: number) => was + m * part + carryOf(wasRate + m * rate);
      // (nor does it set off faster than for a turn that ends there)
      const whole = side * (end(until) - under(until));
      const given = was + top * part >= at;
      if (Math.max(far(top), whole + top) > room) {
        for (let i = 0; i < 20; i++) {
          const m = (least + top) / 2;
          if (Math.max(far(m), whole + m) > room) top = m;
          else least = m;
        }
        most = Math.min(most, Math.max(rests, least));
      }
      if (given) return Math.min(most, rests);
    }
    return most;
  };

  /** Goal k, to which the whole turn is `whole`, and those after it, each the shorter way from the one before. */
  const aheadOf = (k: number, whole: (t: number) => number): Ahead[] => {
    const ahead: Ahead[] = [{ to: whole, until: untilOf(k) }];
    for (const g of goals.slice(k + 1)) {
      const more = unwrapNear(g.toward(g.from), ahead[ahead.length - 1].to(g.from)) - g.toward(g.from);
      ahead.push({ to: (t) => g.toward(t) + more, until: untilOf(k + ahead.length) });
    }
    return ahead;
  };

  /** From goal k on, to which the body is on `first`; it follows what is asked for until `from` says otherwise. */
  const follow = (k: number, first: Way): Authored => {
    const ways = [first];
    const wayAt = (t: number): Way => {
      const n = Math.max(k, goalAt(t));
      while (ways.length <= n - k) {
        const next = k + ways.length;
        const t0 = goals[next].from;
        const last = ways[ways.length - 1];
        const over = (x: number) => last.heading(x) - base(x);
        ways.push(wayTo(next, t0, last.heading(t0), (over(t0) - over(t0 - RATE_DT)) / RATE_DT, last.home, undefined, last));
      }
      return ways[n - k];
    };
    return Object.assign((t: number) => wayAt(t).heading(t), {
      ahead: aheadOf(k, first.whole),
      until: untilOf(k),
      home: !goals[k].a,
      from: (t: number, at: number) => {
        const n = Math.max(k, goalAt(t));
        const way = wayAt(t);
        const home = round(base(t) + way.home, at) - base(t);
        if (Math.abs(way.heading(t) - at) < 1e-9 && way.home === home) return follow(n, way);
        if (n === k) return follow(n, wayTo(n, t, at, 0, home, first.whole));
        // (hips that are behind what was asked of them are still on their way to the last goal)
        return follow(n, wayTo(n, t, at, 0, home, undefined, wayTo(n - 1, t, at, 0, home, ways[n - 1 - k].whole)));
      },
    });
  };
  const later: Authored['later'] = (sit, t, along) => {
    const move = sitLater(sit, t, along);
    const scene = { ...input, placement: { ...input.placement, actions: move(input.placement.actions) } };
    return { input: scene, demand: facing(scene, move(actions), base, gate, stands, root, move(among)) };
  };
  const way = (sit: number): SitWay | undefined => {
    const its = all.way(sit);
    if (!its) return undefined;
    const { at, ...found } = its;
    return { ...found, own: base(at), to: goals[goalAt(at - GRID_DT / 2)].toward(at) };
  };
  return Object.assign(follow(0, { heading: base, end: base, whole: base, home: 0 }), { later, way });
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

/** The largest turn (rad) of one pair of turn steps. */
const PAIR_TURN = PLAN_WALK.maxTurnInPlace * DEG;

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
 * A turn in steps from ts to the heading `target(end)`: the fewest pairs that keep every planted leg within hipTwistMax. Where they do not fit into
 * `room` seconds, those that do take the body as far as they can. Null when no step is needed, or none fits. `open`: the heading goes on turning at
 * the end (the walk that follows takes the rest of the turn).
 */
function planTurn(
  b: Builder,
  pieces: readonly HeadingPiece[],
  ts: number,
  target: (t: number) => number | null,
  room: number,
  open = false,
  fits = (_fn: (t: number) => number, _end: number) => true,
): SteppedTurn | null {
  const h0 = headingAt(pieces, ts);
  const r0 = headingRate(pieces, ts);
  const yaw = meanFootYaw(b, h0);
  const P = pairDuration(b);
  const now = footYaws(b, h0);
  // (a heading that is already at the limit and still turning cannot stop at once)
  const limit = Math.max(HIP_TWIST_PLAN, Math.max(Math.abs(h0 - now.L), Math.abs(h0 - now.R)) + Math.abs(r0) * FOLLOW_TIMES[FOLLOW_TIMES.length - 1] * CARRY + 1e-9);
  /** n pairs to what is asked for at their end, or to `part` of that */
  const build = (n: number, part?: number): SteppedTurn | null => {
    for (const times of [slowerTimes(r0), FOLLOW_TIMES])
      for (const { wait, lead } of TURN_TIMINGS) {
        const T = (lead + n) * P;
        const goal = T <= room + 1e-9 ? target(ts + T) : null;
        if (goal === null) continue;
        const to = part === undefined ? goal : yaw + (goal - yaw) * part;
        if (Math.abs(to - yaw) > n * PAIR_TURN + 1e-9) continue;
        const w = wait * P;
        const steps = ts + lead * P;
        for (const tau of times) {
          const turn = open ? openTurn : evenTurn;
          const fn = (t: number) => h0 + (to - h0) * turn(t - ts - w, T - w) + r0 * tau * release((t - ts) / tau);
          if (fits(fn, ts + T) && steppedTwist(b, ts, steps, n, yaw, to, fn) <= limit) return { pairs: n, yaw, to, steps, end: ts + T, fn };
        }
      }
    return null;
  };
  const top = Math.min(Math.floor(room / P + 1e-9), MAX_PAIRS);
  let n = 1;
  for (let tries = 0; n <= top && tries <= MORE_PAIRS; n++) {
    const to = target(ts + n * P);
    if (to === null || Math.abs(to - yaw) <= hipRange(b, yaw)) return null;
    if (Math.abs(to - yaw) > n * PAIR_TURN + 1e-9) continue;
    const turn = build(n);
    if (turn) return turn;
    tries++;
  }
  if (open) return null;
  // not enough time for the whole turn: as far as the pairs take the body, and after them the hips alone. The most pairs do not always take it the
  // farthest: fewer leave the hips the time to lead
  let best: SteppedTurn | null = null;
  let most = 0;
  for (n = Math.min(n, top); n >= 1; n--) {
    const goal = target(ts + n * P);
    if (goal === null) continue;
    const whole = Math.abs(goal - yaw);
    const far = (turned: number, end: number) => Math.min(whole, turned + (end + TOO_LATE <= ts + room ? PLAN_WALK.standTwistMax * DEG : 0));
    for (let part = Math.min(1, (n * PAIR_TURN) / whole); part > 0.05 && far(part * whole, ts + n * P) > most + 1 * DEG; part *= 0.9) {
      const turn = build(n, part);
      if (!turn) continue;
      best = turn;
      most = far(part * whole, turn.end);
      break;
    }
  }
  return best;
}

/** Turn in place at `pos` from ts to the heading `to` (the start turn of a walk); returns its end. */
export function turnInPlace(b: Builder, pieces: HeadingPiece[], pos: V3, ts: number, to: number): number {
  const turn = planTurn(b, pieces, ts, () => to, Infinity);
  return turn ? stepTurn(b, pieces, pos, ts, turn) : ts;
}

/** The same turn in `pairs` pairs, ending with the heading still turning, for a walk that goes on with it; null when the hips do not allow it. */
export function turnIntoWalk(b: Builder, pieces: HeadingPiece[], pos: V3, ts: number, to: number, pairs: number): number | null {
  const turn = planTurn(b, pieces, ts, () => to, pairs * pairDuration(b), true);
  return turn && stepTurn(b, pieces, pos, ts, turn);
}

function stepTurn(b: Builder, pieces: HeadingPiece[], pos: V3, ts: number, turn: SteppedTurn): number {
  const P = pairDuration(b);
  for (let k = 1; k <= turn.pairs; k++) turnPair(b, pos, turn.steps + (k - 1) * P, turn.yaw + ((turn.to - turn.yaw) * k) / turn.pairs);
  pieces.push({ t0: ts, fn: turn.fn });
  return turn.end;
}

/**
 * The largest part of the turn that `ref` makes over [ts, until] with which the heading stays within `range` of the foot yaw, also where it comes to
 * rest when it is given up at `until`; at most the share `most` of it. `next`: what counts from then on.
 */
function smallTurn(pieces: readonly HeadingPiece[], ref: (t: number) => number, ts: number, until: number, yaw: number, range: number, most = 1, next = NaN): (t: number) => number {
  const h0 = headingAt(pieces, ts);
  const r0 = headingRate(pieces, ts);
  const from = ref(ts);
  const speed = (ref(ts + RATE_DT) - from) / RATE_DT;
  const turn = (share: number, tau: number) => (t: number) => h0 + (ref(t) - from) * share + (r0 - share * speed) * tau * release((t - ts) / tau);
  const within = (fn: (t: number) => number) => {
    for (let t = ts; t <= until; t += 4 * GRID_DT) if (Math.abs(fn(t) - yaw) > range) return false;
    // (a heading that comes back to the edge of its range as it comes to rest does not leave it for a rounding)
    return Math.abs(carriedTo(fn, until) - yaw) <= range + 0.05 * DEG && restsSoon(fn, ts, until, r0, next);
  };
  const times = [...slowerTimes(r0), ...FOLLOW_TIMES];
  for (const tau of times)
    for (let share = most; share >= 0.1; share *= 0.93) {
      const fn = turn(share, tau);
      if (within(fn)) return fn;
    }
  // no turn: the heading comes to rest where its rate takes it, as gently as the range allows
  const rest = (tau: number) => (t: number) => h0 + r0 * tau * release(Math.min((t - ts) / tau, 0.25));
  return rest(times.find((tau) => within(rest(tau))) ?? FOLLOW_TIMES[FOLLOW_TIMES.length - 1]);
}

/**
 * A hip turn that would start less than this before the next walk or hold, or after turn steps before their target lets go, is not started (s); the
 * way home before a sit is (`stand`).
 */
const TOO_LATE = 0.5;
/** Hips that make a turn alone which they cannot make in full do so for this long before the feet are asked again (s). */
const LOOK = 1.5;
/** Turn steps to something are over this long after that has ceased to count (s): the body turns at most about 5° further by then. */
const REST = 0.17;
/** Lag behind the authored heading (rad) beyond which a turn is reported as slow. */
const SLOW_TURN = (PLAN_WALK.standTwistMax + 15) * DEG;

/**
 * Where steps from `ts` on, at the heading `h`, that are down at t take the body: to what counts then (of `ahead`, one after the other). The body turns
 * evenly, so they go only as far as it does not pass anything that counts before while that still does. Null: something before is on the other way.
 */
function turnAhead(ahead: readonly Ahead[], ts: number, h: number): (t: number) => number | null {
  return (t) => {
    const n = ahead.findIndex((x) => t < x.until);
    const last = n < 0 ? ahead.length - 1 : n;
    let to = ahead[last].to(t);
    const side = Math.sign(to - h);
    for (const { to: way, until } of ahead.slice(0, last)) {
      const left = (way(until) - h) * side;
      if (left <= 0) return null;
      const share = evenTurn(until - ts, t - ts);
      if ((to - h) * side * share > left) to = h + (side * left) / share;
    }
    return to;
  };
}

/** Whether everything of `ahead` that begins to count before `end` is on the shorter way from where the heading `fn` is by then. */
const shorterWay = (ahead: readonly Ahead[], fn: (t: number) => number, end: number): boolean =>
  ahead.every((x, k) => k === 0 || ahead[k - 1].until >= end || Math.abs(x.to(ahead[k - 1].until) - fn(ahead[k - 1].until)) <= Math.PI);

/** A body that goes on to what counts next without a stop may be this much less far round to what counts now when that ceases to count (rad). */
const GO_ON = 10 * DEG;

/**
 * Turn steps from `ts` on toward what counts now, until `end` (the first of `ahead`): down while it counts, or while something after it does, when that is
 * on the same way and the body is by then (nearly) as far round to it. So a body that looks at one thing after the other the same way does not wait for
 * the next one to begin. `stop`: no steps from then on; `alone`: how far the hips come without steps by then.
 */
function stepsAhead(b: Builder, pieces: readonly HeadingPiece[], ts: number, ahead: readonly Ahead[], end: number, stop: number, alone: () => number): SteppedTurn | null {
  const h = headingAt(pieces, ts);
  const goal = ahead[0].to(end);
  // how far the body is from it by then: the hips go on where the steps are down in time
  const left = (turn: SteppedTurn | null) => {
    if (!turn) return Math.abs(goal - alone());
    if (turn.end + ACTION_BLEND > end) return Math.abs(goal - turn.fn(Math.min(end, turn.end)));
    return Math.max(0, Math.abs(goal - turn.to) - PLAN_WALK.standTwistMax * DEG);
  };
  let best: SteppedTurn | null = null;
  for (let n = 1; n <= ahead.length; n++) {
    const some = ahead.slice(0, n);
    const room = Math.min(stop, some[n - 1].until + REST) - ts;
    const turn = planTurn(b, pieces, ts, turnAhead(some, ts, h), room, false, (fn, x) => shorterWay(some, fn, x));
    if (n === 1 || (turn && left(turn) <= left(best) + GO_ON)) best = turn;
    if (some[n - 1].until >= Math.min(stop, ts + MAX_PAIRS * pairDuration(b))) break;
  }
  return best;
}

/** From where the heading is at `from` into the one that is asked for: always between the two, and `slow` times as long as the hips need to lose their rate. */
function followFrom(pieces: readonly HeadingPiece[], demand: (t: number) => number, from: number, slow = 1): (t: number) => number {
  const h = headingAt(pieces, from);
  const rate = headingRate(pieces, from);
  if (slow === 1 && Math.abs(h - demand(from)) < 1e-9 && Math.abs(rate - (demand(from) - demand(from - RATE_DT)) / RATE_DT) < 1e-4) return demand;
  return fadeInto(demand, h, rate, from, followTime(rate), slow);
}

/** The most (rad/s) that the rate of hips which turn without turn steps changes within EVEN_DT, a frame at 30 fps, and how much longer they may take for it. */
const EVEN_RATE = 30 * DEG;
const EVEN_DT = 1 / 30;
const EVEN_TIMES = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.75];

/** The largest change (rad/s) of the rate of a heading within EVEN_DT over [t0, t1). */
function uneven(h: (t: number) => number, t0: number, t1: number): number {
  let most = 1e-9;
  for (let t = t0; t < t1; t += 4 * GRID_DT) most = Math.max(most, Math.abs(h(t + EVEN_DT + GRID_DT) - h(t + EVEN_DT) - h(t + GRID_DT) + h(t)) / GRID_DT);
  return most;
}

/** Fastest hip turn on held feet (rad/s): the whole hip range within the blend of an action. */
const HIP_RATE = (1.5 * PLAN_WALK.standTwistMax * DEG) / ACTION_BLEND;

/** A turn slower than this (rad/s) shows no jump when it is given up. */
const SLOW_RATE = 10 * DEG;

/** How much longer than usual hips on held feet may take into a turn that would be too fast for them (up to 1.5 s), the shortest first. */
const HOLD_TIMES = [1, 1.5, 2, 2.5, 3, 3.75];

/** The largest rate (rad/s) of a heading over [t0, t1). */
function fastest(h: (t: number) => number, t0: number, t1: number): number {
  let most = 1e-9;
  for (let t = t0; t < t1; t += 4 * GRID_DT) most = Math.max(most, Math.abs(h(t + RATE_DT) - h(t)) / RATE_DT);
  return most;
}

/** By how much hips that turn at `rate` at t0 are faster than HIP_RATE, and than they are already, over [t0, t1); at most 1: they are not. */
const tooFast = (h: (t: number) => number, t0: number, t1: number, rate: number): number => fastest(h, t0, t1) / Math.max(HIP_RATE, 1.02 * Math.abs(rate));
/** The same, or by how much their rate changes more within a frame than EVEN_RATE; 1: neither. */
const unevenBy = (h: (t: number) => number, t0: number, t1: number, rate: number): number => Math.max(1, uneven(h, t0, t1) / EVEN_RATE, tooFast(h, t0, t1, rate));

/**
 * The quickest `followFrom` with which the hips turn evenly until then, and no faster than HIP_RATE, or than they do already; where none does, the one
 * that comes closest to it (`over` 1: it does). `made`: what the hips make of it; null: they cannot.
 */
function followEvenly(
  pieces: readonly HeadingPiece[],
  demand: (t: number) => number,
  from: number,
  until: number,
  made: (ref: (t: number) => number) => ((t: number) => number) | null,
): { ref: (t: number) => number; fn: (t: number) => number; over: number } | null {
  const rate = headingRate(pieces, from);
  const span = Math.min(until - from, followTime(rate) * EVEN_TIMES[EVEN_TIMES.length - 1]);
  let best: ReturnType<typeof followEvenly> = null;
  for (const slow of EVEN_TIMES) {
    const ref = followFrom(pieces, demand, from, slow);
    const fn = made(ref);
    if (!fn) continue;
    const over = unevenBy(fn, from, from + span, rate);
    if (!best || over < best.over) best = { ref, fn, over };
    if (over === 1) break;
  }
  return best;
}

/**
 * The heading over [t0, t1), one thing that counts after the other: `plan` lays it from t on, at most until `until`, and returns how far it has.
 * `anew`: something else counts from t on.
 */
function lay(b: Builder, pieces: HeadingPiece[], t0: number, t1: number, authored: Authored, plan: (t: number, until: number, demand: Authored, anew: boolean) => number): void {
  const asked: HeadingPiece[] = [];
  let [t, until, demand] = [t0, t0, authored];
  while (t < t1) {
    const anew = t >= until;
    demand = demand.from?.(t, headingAt(pieces, t)) ?? demand;
    until = Math.min(t1, demand.until ?? Infinity);
    asked.push({ t0: t, fn: demand });
    t = plan(t, until, demand, anew);
  }
  if (asked.length) reportLag(b, pieces, (t) => headingAt(asked, t), t0, t1);
}

/**
 * The heading over [t0, t1) while no foot can take a turn step (acting.ts): the hips follow the authored one as far as they
 * turn and can come to rest again, and in a short stretch they only finish the turn they are in.
 */
export function holdFeet(b: Builder, pieces: HeadingPiece[], t0: number, t1: number, authored: Authored): void {
  const stop = Math.min(t1, b.horizon);
  lay(b, pieces, t0, stop, authored, (t, until, demand) => {
    const here = headingAt(pieces, t);
    const yaw = meanFootYaw(b, here);
    const range = hipRange(b, here, Math.max(Math.abs(here - yaw), Math.abs(here + carryOf(headingRate(pieces, t)) - yaw))) + 1e-9;
    const made = (ref: (t: number) => number, most: number) => smallTurn(pieces, ref, t, until, yaw, range, most);
    const ref = followFrom(pieces, demand, t);
    let fn = made(ref, stop - t0 < TOO_LATE ? 0 : 1);
    // a turn that is too fast for the hips takes longer. Only where that is not enough is it made smaller: it stops short of its target then
    if (stop - t0 >= TOO_LATE && !HOLD_TIMES.some((slow) => fastest((fn = made(followFrom(pieces, demand, t, slow), 1)), t, until) <= HIP_RATE))
      fn = made(ref, Math.min(1, HIP_RATE / fastest(ref, t, until)));
    pieces.push({ t0: t, fn });
    return until;
  });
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
 * steps beyond it. The steps to something are made while it counts, or something after it that is on the same way (`stepsAhead`), and those that do
 * not fit are not begun. `t1` is the start of the next walk (its start turn takes over), of a kneel or crouch (no foot steps from then on) or of a
 * sit (`seat`: how far a heading is off its way, `offWay`; nothing turns the body after that), or the horizon with `open` true. Pushes the heading pieces.
 */
export function stand(b: Builder, pieces: HeadingPiece[], pos: V3, t0: number, t1: number, open: boolean, authored: Authored, seat?: (heading: number) => number): void {
  lay(b, pieces, t0, t1, authored, (t, end, demand, anew) => {
    const here = headingAt(pieces, t);
    const rate = headingRate(pieces, t);
    const yaw = meanFootYaw(b, here);
    const range = hipRange(b, here, Math.max(Math.abs(here - yaw), Math.abs(here + carryOf(rate) - yaw))) + 1e-9;
    // (a heading that is out of the range, and may be so much, is held to it once it has come into it)
    const own = hipRange(b, here) + 1e-9;
    const leaves = (fn: (t: number) => number) => {
      let x = t;
      for (let reach = range; x < end && Math.abs(fn(x) - yaw) <= reach; x += 4 * GRID_DT) if (Math.abs(fn(x) - yaw) <= own) reach = own;
      return x < end ? x : Infinity;
    };
    const next = demand.ahead?.[1]?.to(end);
    const rests = (fn: (t: number) => number) => (open && end === t1) || (Math.abs(carriedTo(fn, end) - yaw) <= range && restsSoon(fn, t, end, rate, next));
    // (nor may they set out on a turn that the next walk or hold cuts short, nor, once their steps are made, on what is left of it when that is soon
    // over; hips that already turn may go on, but not faster than HIP_RATE, and before a sit they may set out as well on their way home or nearer to the
    // way of the sit, since nothing cuts that turn short: it is over by then, or it is not made alone)
    const short = end - t < TOO_LATE && (end === t1 ? !open : !anew);
    const ref = followFrom(pieces, demand, t);
    const sits = !!seat && end === t1 && (!!demand.home || seat(demand(end)) < seat(here));
    const late = short && fastest(ref, t, end) > (Math.abs(rate) < 2 * DEG && !sits ? SLOW_RATE : HIP_RATE);
    const exit = leaves(ref);
    const go = [...pieces, { t0: t, fn: ref }];
    // (they may take longer to come into the turn, to make it evenly; one that is too fast for them even so is for the feet)
    const alone = exit === Infinity && !late && rests(ref) ? followEvenly(pieces, demand, t, end, (fn) => (leaves(fn) === Infinity && rests(fn) ? fn : null)) : null;
    const even = alone && tooFast(alone.fn, t, end, rate) <= 1 ? alone.fn : null;
    // without steps the hips make the same turn, as much smaller as they need to stay in their range and to be even
    const until = Math.min(end, t + LOOK);
    const smaller = () => {
      const less = (most: number) => (fn: (t: number) => number) => smallTurn(pieces, fn, t, until, yaw, range, short && !sits ? 0 : most, until === end ? next : undefined);
      const evenly = ({ ref, fn, over }: { ref: Turn; fn: Turn; over: number }): Turn => {
        for (let most = 0.93; most > 0.1 && over > 1; most *= 0.93) {
          fn = less(most)(ref);
          over = Math.max(uneven(fn, t, until - EVEN_DT) / EVEN_RATE, tooFast(fn, t, until, rate));
        }
        return fn;
      };
      const slower = followEvenly(pieces, demand, t, until, less(1))!;
      const quick = followFrom(pieces, demand, t);
      // (in a short time a smaller turn gets farther than a slower one)
      const far = (fn: Turn) => Math.abs(demand(until) - fn(until));
      const [longer, part] = [evenly(slower), evenly({ ref: quick, fn: slower.fn, over: Infinity })];
      return far(part) < far(longer) ? part : longer;
    };
    let hips: ((t: number) => number) | undefined;
    const steps = (from: number) => stepsAhead(b, go, from, demand.ahead ?? [{ to: demand, until: Infinity }], end, open ? Infinity : t1, () => (hips ??= even ?? smaller())(until));
    // (steps that land after the hips have made their turn to this are not to it alone: they do not wait for what counts next)
    const early = even && demand.ahead && demand.ahead.length > 1 ? steps(t) : null;
    if (even && !(early && early.end > end)) {
      pieces.push({ t0: t, fn: even });
      return end;
    }
    // the steps begin when the heading sets out on the way that leaves the range: the hips, or what is asked for, whichever does so first
    let ts = t;
    if (exit < end) {
      const way = Math.sign(ref(exit) - yaw);
      const setsOut = (h: (t: number) => number) => {
        let [at, least] = [t, Infinity];
        for (let x = t; x < exit; x += GRID_DT) if (h(x) * way <= least + 0.01 * DEG) [at, least] = [x, Math.min(least, h(x) * way)];
        return at;
      };
      ts = Math.min(setsOut(ref), setsOut(demand));
    }
    const turn = early ?? steps(ts);
    if (turn) {
      if (ts > t) pieces.push({ t0: t, fn: ref });
      return stepTurn(b, pieces, pos, ts, turn);
    }
    pieces.push({ t0: t, fn: hips ?? smaller() });
    return until;
  });
}

export function issueMovingTargets(b: Builder, input: PlanInput, actions: readonly Action[]): void {
  for (const a of actions) {
    const r = input.targets[pointKey(a.target)];
    if (r?.kind === 'moving')
      issue(b, { code: 'moving-target', t: a.start, detail: `${a.clip} at ${a.start}s targets ${String(a.target)}, which moves: the root does not turn toward a moving target`, value: 0 });
  }
}
