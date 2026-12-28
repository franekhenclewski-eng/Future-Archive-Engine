/**
 * Sitting down, sitting and getting up: every `sit` action of a character with a fixed seat.
 *
 * The seated body: the hips rest on the seat (posture.ts HIP_ABOVE_SEAT), both feet stand flat in front of it, as far as
 * the seated legs of the procedural body reach (seatedLegs; both drawers use the same footprints, as everywhere), and
 * the heading does not turn. Which way it sits is one heading for every sit (standing.ts `SitWay`), and it sits down within
 * ASKEW of that or not at all. The motion around it keeps every foot on its footprint:
 *
 * - **Sitting down** begins with the action. The hips go down and back onto the seat over SIT_BLEND while both feet stand
 *   in front of it. A character that does not stand there yet (its place is the floor point under the seat, or a balance
 *   step holds a foot back) steps there first, one foot after the other, the hips with them.
 * - **Getting up** ends with the action: over the last SIT_BLEND the hips come forward and up over the same feet. Then the
 *   feet step back under the character's place, if they had left it; they wait there when it sits down again too soon.
 * - A short sit goes down and up faster, over SIT_BLEND_FAST at the least.
 * - The next walk, or the next sit on another seat, ends a sit too. The character gets up early enough to walk off in time.
 *
 * A character that stands just in front of its seat (STAND of the seated footprints) sits down and gets up without a step.
 * The root never moves: it is the character's place, and the hips' way from there is part of the pelvis curve. A sit that is
 * running at t = 0 has the character on the seat; one without `end`, or with an `end` at the end of the shot, keeps it there.
 *
 * What cannot be done is a `sit-room` issue and is not drawn: a sit too short to sit down and get up, a walk or another
 * sit that leaves no time for it, a seat that is not behind the character, a character that has not come round to the way
 * of the sit (the message names the action at fault, and the first start that works). A sit that a walk delays or cuts short is a
 * `sit-shift` issue. A kneel or crouch that overlaps a sit is an `acting-walk` issue: the seat holds the body.
 */
import { standActing } from './acting.js';
import { DEG, fwd, leftOf, unwrapNear } from './frame.js';
import { CARRY, FOLLOW_TIMES, HIP_TWIST_PLAN, headingAt, headingRate, release, type HeadingPiece } from './heading.js';
import { ACTION_BLEND, PLAN_WALK, SIT_BLEND, SIT_BLEND_FAST, STEP_CLEARANCE, turnSwingTime } from './params.js';
import { REACH, TURN_HEEL_STRIKE, TURN_ROLL, TURN_TOE_OFF, backTo, legsOnSeat, offWay, overSeat, sameSeat, type Authored, type SitWay } from './standing.js';
import { addStance, footprintAt, issue, liftStance, never, restore, riseFrom, snapshot, type Builder } from './steps.js';
import { pointKey, type Action, type Footprint, type PlanInput, type Side, type V3 } from './types.js';

type XZ = [number, number];

/** A `sit` action that waits for its place in the plan. */
export interface Sit {
  start: number;
  /** Infinity: to the end of the shot */
  end: number;
  /** the seat point (its height is the sitting surface) */
  seat: V3;
  /** planned, or refused with an issue */
  done: boolean;
}

/** The character is still on its seat for at least this long (s). */
const SIT_REST = 0.2;
/** A foot stays where it stands when it is this near its seated footprint: closer to the seat, further from it, sideways (m). */
const STAND = { back: 0.15, ahead: 0.08, side: 0.06 } as const;
/** A character may sit down this far off the way of the sit (rad; standing.ts `SitWay`), about what `side` allows where the seated feet stand. */
const ASKEW = 28 * DEG;
/** Two places closer than this are one (m). */
const SAME = 0.02;
const SIDES = ['L', 'R'] as const satisfies readonly Side[];

const isPosture = (a: Action): boolean => a.clip === 'kneel' || a.clip === 'crouch-inspect';
const s2 = (t: number): string => `${t.toFixed(2)}s`;
const the = (a: Action): string => `the \`${a.clip}\` at ${a.start}s`;

/** The sits of a placement in time order; sits on one seat that touch or overlap are one. */
export function sitsOf(b: Builder, input: PlanInput): Sit[] {
  const sits: Sit[] = [];
  for (const a of [...input.placement.actions].sort((p, q) => p.start - q.start)) {
    if (a.clip !== 'sit' || a.start >= b.horizon) continue;
    if (a.target === undefined) {
      issue(b, { code: 'sit-room', t: a.start, detail: `sit at ${a.start}s has no seat: give its target the seat point (the height of the sitting surface)`, value: 0 });
      continue;
    }
    const at = input.targets[pointKey(a.target)];
    if (!at) continue; // (an unresolved target is reported where it is resolved)
    if (at.kind !== 'static') {
      issue(b, { code: 'moving-target', t: a.start, detail: `sit at ${a.start}s targets ${String(a.target)}, which is not a fixed place: a seat does not move`, value: 0 });
      continue;
    }
    const end = a.end === undefined || a.end >= (input.shotDuration ?? Infinity) - 1e-3 ? Infinity : a.end;
    const last = sits[sits.length - 1];
    if (last && a.start <= last.end + 1e-9 && sameSeat(last.seat, at.position)) last.end = Math.max(last.end, end);
    else sits.push({ start: a.start, end, seat: at.position, done: false });
  }
  return sits;
}

/** The sits that no stretch of standing took: the character walked all the time they had. */
export function reportUnplanned(b: Builder, sits: readonly Sit[], cursor: number): void {
  for (const s of sits)
    if (!s.done)
      issue(b, {
        code: 'sit-room',
        t: s.start,
        detail: `sit at ${s.start}s is over before the character stands: it walks until ${s2(cursor)}; start the sit there, or end the walk earlier`,
        value: cursor - s.end,
      });
}

/** A step of `side` to a footprint. */
interface Step {
  side: Side;
  print: Footprint;
  lift: number;
  hs: number;
}

/** The steps to `prints` from `t` on, one foot after the other, each when the other is flat; the foot with the longest way first. */
function stepsTo(b: Builder, prints: readonly Footprint[], t: number): Step[] {
  const way = (f: Footprint) => {
    const o = b.stances[b.last[f.side]].footprint.origin;
    return Math.hypot(f.origin[0] - o[0], f.origin[2] - o[2]);
  };
  let from = Math.max(t, ...SIDES.map((side) => b.stances[b.last[side]].ff));
  return [...prints]
    .sort((p, q) => way(q) - way(p) || (p.side < q.side ? -1 : 1))
    .map((print) => {
      const lift = from + TURN_ROLL;
      const hs = lift + turnSwingTime(b.L, PLAN_WALK);
      from = hs + TURN_ROLL;
      return { side: print.side, print, lift, hs };
    });
}

/** How long the steps of `n` feet take until the last one is flat (stepsTo). */
const stepTime = (b: Builder, n: number): number => n * (2 * TURN_ROLL + turnSwingTime(b.L, PLAN_WALK));

function lay(b: Builder, steps: readonly Step[], kind: 'seated' | 'balance', strike: number): void {
  if (!steps.length) return;
  for (const { side, print, lift, hs } of steps) {
    liftStance(b, b.last[side], riseFrom(b, side, lift - TURN_ROLL), lift, TURN_TOE_OFF);
    addStance(
      b,
      {
        side,
        footprint: print,
        hs,
        ff: hs + TURN_ROLL,
        ho: never(b),
        to: never(b),
        kind,
        contact: 'sole',
        reason: 'authored-step',
        swing: { clearance: STEP_CLEARANCE * b.L, floorMax: print.origin[1] },
      },
      strike,
    );
  }
  b.windows.push({ t0: steps[0].lift - TURN_ROLL, t1: steps[steps.length - 1].hs + TURN_ROLL, kind: 'acting', reason: 'authored-step' });
}

/** From the first lift to the last landing: the time the hips take with the steps. */
const span = (steps: readonly Step[]): [number, number] | null => (steps.length ? [steps[0].lift, steps[steps.length - 1].hs] : null);

/**
 * Standing at `pos` over [t0, t1) as acting.ts `standActing` plans it, with the sits that begin there. `t1` is the start of
 * the next walk, or the horizon with `open` true.
 */
export function standSitting(b: Builder, pieces: HeadingPiece[], input: PlanInput, sits: readonly Sit[], pos: V3, t0: number, t1: number, open: boolean, demand: Authored): void {
  /** planned up to here; where the hips are then, off the root: over feet that still stand in front of the last seat */
  let t = t0;
  let hips: XZ = [0, 0];
  const spans: Array<{ from: number; to: number }> = [];

  const away = () => Math.hypot(...hips) > SAME;
  /** the footprints under the character's place that its feet are not on; `feet`: where they are */
  const homePrints = (yaw: number, feet: Partial<Record<Side, Footprint>> = {}): Footprint[] =>
    SIDES.map((side) => footprintAt(b, side, pos, yaw)).filter((p) => {
      const o = (feet[p.side] ?? b.stances[b.last[p.side]].footprint).origin;
      return Math.hypot(p.origin[0] - o[0], p.origin[2] - o[2]) > SAME;
    });
  /** the feet back under the character's place, and the hips with them */
  const goHome = () => {
    const steps = stepsTo(b, homePrints(headingAt(pieces, t)), t);
    lay(b, steps, 'balance', 0);
    const last = b.sits[b.sits.length - 1];
    [last.home, last.to, hips] = [span(steps) ?? [t, t + ACTION_BLEND], [0, 0], [0, 0]];
    t = Math.max(t, ...steps.map((s) => s.hs + TURN_ROLL));
  };
  /** the way of the sit `s` when it begins at x, as `by` has it then */
  const wayOf = (s: Sit, x: number, by: Authored): SitWay => {
    const way = overSeat(pos, s.seat) ? headingAt(pieces, t) : backTo(pos, s.seat);
    return by.way?.(x) ?? { way, to: way };
  };
  /** standing up to x, where `sit` begins (none: the end); a kneel or crouch that a sit holds down is left out (it is reported with the sit) */
  const standTo = (x: number, sit?: Sit, asked = demand) => {
    const last = !sit;
    if (x <= t && !last) return;
    const held = (a: Action) => isPosture(a) && (spans.some((s) => a.start < s.to && (a.end ?? Infinity) > s.from) || (!last && a.start < x && (a.end ?? Infinity) > x));
    const actions = input.placement.actions.filter((a) => !held(a));
    const all = actions.length === input.placement.actions.length ? input : { ...input, placement: { ...input.placement, actions } };
    standActing(b, pieces, all, pos, t, x, last && open, asked, sit && offWay(wayOf(sit, x, asked).way));
    // (a step that an action began just before x still lands)
    t = Math.max(x, pieces[pieces.length - 1].t0, ...SIDES.map((side) => b.stances[b.last[side]].ff));
  };

  /**
   * The first start of the sit `s` after its own, in tenths of a second, at which `works` has it: [that start, how long it stays so for later ones, at
   * most a second]; null when there is none before `until`. What the character faces depends on when it sits down (standing.ts `goalsOf`), so each start is
   * planned by itself, from the plan that `undo` takes back.
   */
  const laterStart = (s: Sit, until: number, undo: () => void, works: (x: number, by: Authored) => boolean): [number, number] | null => {
    let first: number | null = null;
    for (let n = Math.floor(s.start * 10 + 1e-6) + 1; n / 10 < until; n++) {
      undo();
      const by = demand.later?.(s.start, n / 10) ?? demand;
      standTo(n / 10, s, by);
      const fits = t <= n / 10 + 1e-9 && works(n / 10, by);
      if (first !== null && (!fits || n >= first + 10)) return [first / 10, (fits ? n - first : n - 1 - first) / 10];
      if (fits) first ??= n;
    }
    return first === null ? null : [first / 10, 1];
  };

  sits.forEach((s, k) => {
    if (s.done || s.start >= t1 || s.end <= t) return;
    s.done = true;
    if (away()) {
      // (the feet wait in front of the seat when there is no time to step away, or then to step back and sit)
      const steps = stepTime(b, homePrints(headingAt(pieces, t)).length);
      const seated = s.end - s.start - 2 * SIT_BLEND_FAST - SIT_REST;
      if (s.start - t >= steps && seated >= stepTime(b, 2)) goHome();
    }
    // (a sit that is refused leaves the character standing as if there were none)
    const before = { ...snapshot(b), kneels: [...b.kneels], behind: [...b.behind], pieces: pieces.length, t };
    const undo = () => {
      restore(b, before);
      Object.assign(b, { kneels: [...before.kneels], behind: [...before.behind] });
      pieces.length = before.pieces;
      t = before.t;
    };
    const refuse = (why: string, value: number) => {
      undo();
      issue(b, { code: 'sit-room', t: s.start, detail: `sit at ${s.start}s: ${why}`, value });
    };
    if (!away()) standTo(s.start, s);
    const from = Math.max(t, s.start);
    const atStart = from <= 0;

    // the seat, as the character stands: how far it is in front of the seat, and to its left
    const yaw = headingAt(pieces, from);
    const [f, l] = [fwd(yaw), leftOf(yaw)];
    const seat: XZ = [s.seat[0] - pos[0], s.seat[2] - pos[2]];
    const { hipY, footForward } = legsOnSeat(input, s.seat[1] - pos[1]);
    /** how far the seat is behind a character with this heading, whether it is behind it at all, and whether that is the way of the sit */
    const behind = (h: number) => -(seat[0] * fwd(h)[0] + seat[1] * fwd(h)[2]);
    const reaches = (h: number) => behind(h) >= -REACH.behind && behind(h) <= footForward + REACH.beyond && Math.abs(seat[0] * leftOf(h)[0] + seat[1] * leftOf(h)[2]) <= REACH.side;
    const sitsBack = (h: number, way: number) => reaches(h) && offWay(way)(h) <= ASKEW;
    const its = wayOf(s, s.start, demand);
    // when it has to be up again: by its own end, the next sit on another seat, or in time for the next walk
    const next = sits.slice(k + 1).find((x) => !x.done && x.start < t1);
    if (!sitsBack(yaw, its.way)) {
      const far = Math.hypot(...seat);
      const off = (offWay(its.way)(yaw) / DEG).toFixed(0);
      const is = overSeat(pos, s.seat)
        ? `the character stands ${far < SAME ? 'on' : `${far.toFixed(2)} m from`} the floor point under the seat and still has ${off}° to turn`
        : `the character stands ${far.toFixed(2)} m from the seat with its back ${off}° off it`;
      // what is at fault: the place or the own heading, or an action that the body has not come round to, or from, or that keeps it from its way
      const led = offWay(its.way)(its.to) > ASKEW;
      const seen = its.by ?? its.now;
      if (!reaches(its.way) || (led && !its.now) || !(seen ?? its.last))
        return refuse(
          `${is}; let it stand (its \`at\`, or the end of its walk) ${footForward.toFixed(2)} m in front of the seat or on the floor point under it, and turn its back to the seat before it sits (a \`turn\` without an end)`,
          far,
        );
      const why = led ? `${the(its.now!)} goes on through the sit and turns it away` : seen ? `it has not come round to ${the(seen)} yet` : `it has not turned back yet from ${the(its.last!)}`;
      const works = (x: number, by: Authored) => {
        const then = wayOf(s, x, by);
        return then.by === its.by && sitsBack(headingAt(pieces, x), then.way);
      };
      const back = away() ? null : laterStart(s, Math.min(next?.start ?? Infinity, t1, b.horizon), undo, works);
      const advice = back
        ? `start the sit at ${s2(back[0])}${back[1] >= 1 ? ' or later' : back[1] > 0 ? ` or up to ${back[1].toFixed(1)} s later` : ''}`
        : led
          ? 'end that 0.4 s or more before the sit, or start it with the sit'
          : 'leave it more time before the sit';
      return refuse(`${is}: ${why}; ${advice}`, far);
    }

    // the feet that have to step, and where the hips are above them
    const front: V3 = [s.seat[0] + f[0] * footForward, pos[1], s.seat[2] + f[2] * footForward];
    const prints = SIDES.map((side) => footprintAt(b, side, front, yaw)).filter((p) => {
      const o = b.stances[b.last[p.side]].footprint;
      const [dx, dz] = [o.origin[0] - p.origin[0], o.origin[2] - p.origin[2]];
      const on = dx * f[0] + dz * f[2];
      return on < -STAND.back || on > STAND.ahead || Math.abs(dx * l[0] + dz * l[2]) > STAND.side || Math.abs(unwrapNear(o.yaw, yaw) - yaw) > PLAN_WALK.standTwistMax * DEG;
    });
    const over: XZ = prints.length ? [front[0] - pos[0], front[2] - pos[2]] : hips;
    const steps = atStart ? [] : stepsTo(b, prints, from);
    const down0 = atStart ? -1 : (span(steps)?.[1] ?? from);

    const back = Math.hypot(...over) > SAME ? stepTime(b, homePrints(yaw, Object.fromEntries(prints.map((p) => [p.side, p]))).length) : 0;
    const limit = next ? next.start : open ? Infinity : t1 - back;
    const end = Math.min(s.end, limit);
    // (the time it has, over what one way takes and the other way too)
    const ways = atStart ? 1 : 2;
    const blend = Math.min(SIT_BLEND, (end - Math.max(0, down0) - SIT_REST) / ways);
    if (blend < SIT_BLEND_FAST - 1e-9) {
      const need = Math.max(0, down0) + ways * SIT_BLEND_FAST + SIT_REST;
      const nearer = steps.length || back ? `; it needs no steps when the character stands ${footForward.toFixed(2)} m in front of the seat` : '';
      const time = `${atStart ? 'getting up takes' : `sitting down and getting up again take${steps.length ? ', with the steps to the seat,' : ''}`} ${(need - Math.max(0, from)).toFixed(2)} s`;
      if (s.end <= limit) return refuse(`${time}: let it end at ${s2(need)} or later${steps.length ? nearer : ''}, or leave its end out to stay seated`, need - end);
      const event = next ? `sit at ${next.start}s on another seat` : `walk at ${s2(t1)}`;
      return refuse(
        `${time}${back && !next ? ` and the steps back from the seat ${back.toFixed(2)} s` : ''}, too long before the ${event}: start that at ${s2(need + (next ? 0 : back))} or later${nearer}`,
        need - end,
      );
    }
    const down1 = atStart ? -1 : down0 + blend;
    const up0 = end - blend;
    const stays = up0 >= b.horizon;
    const up1 = stays ? never(b) : end;

    const late = from - s.start;
    if (late > 1e-6 && from > 0) issue(b, { code: 'sit-shift', t: s.start, detail: `sit at ${s.start}s begins at ${s2(from)}, when the character stands still`, value: late });
    const early = Math.min(s.end, open ? Infinity : t1) - end;
    if (s.end < Infinity && early > 1e-6)
      issue(b, {
        code: 'sit-shift',
        t: end,
        detail: `sit at ${s.start}s ends at ${s2(end)} so that the character can ${next ? 'sit down again' : 'step back from its seat and walk'} in time; let it stand ${footForward.toFixed(2)} m in front of the seat, or walk later`,
        value: early,
      });

    // the heading comes to rest and stays
    const rate = headingRate(pieces, from);
    const near = Math.max(...SIDES.map((side) => Math.abs(unwrapNear(b.stances[b.last[side]].footprint.yaw, yaw) - yaw)));
    const tau = FOLLOW_TIMES.find((x) => near + Math.abs(rate) * CARRY * x <= HIP_TWIST_PLAN) ?? FOLLOW_TIMES[FOLLOW_TIMES.length - 1];
    pieces.push({ t0: from, fn: atStart ? () => yaw : (x) => yaw + rate * tau * release((x - from) / tau) });
    if (atStart) for (const side of SIDES) Object.assign(b.stances[b.last[side]], { kind: 'seated', ...(prints.length ? { footprint: footprintAt(b, side, front, yaw) } : {}) });
    lay(b, steps, 'seated', TURN_HEEL_STRIKE);
    b.sits.push({
      start: s.start,
      hipY: pos[1] + hipY,
      step: span(steps) ?? [down0, down0],
      down: [down0, down1],
      up: stays ? [never(b), never(b)] : [up0, up1],
      home: [never(b), never(b)],
      from: hips,
      front: over,
      seat,
      to: over,
    });
    b.windows.push({ t0: Math.max(0, down0), t1: Math.min(up1, b.horizon), kind: 'seated' });
    hips = over;
    t = up1;
    spans.push({ from, to: up1 + (next ? 0 : back) });
    for (const a of input.placement.actions.filter(isPosture)) {
      const { from: a0, to: a1 } = spans[spans.length - 1];
      const [x0, x1] = [Math.max(a.start, a0), Math.min(a.end ?? Infinity, a1)];
      if (x0 < x1) issue(b, { code: 'acting-walk', t: x0, detail: `${a.clip} at ${a.start}s overlaps a sit: the seat holds the body`, value: Math.min(x1, b.horizon) - x0 });
    }
  });
  if (t >= b.horizon) return;
  if (away()) goHome();
  if (!spans.length || t < t1 - 1e-9) standTo(t1);
}
