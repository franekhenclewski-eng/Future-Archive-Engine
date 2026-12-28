/**
 * What the feet do when an action takes the body off them (standing only):
 *
 * - **Balance step.** An action that carries the pelvis back over the heels (a recoil: 0.2 of the height) makes one foot
 *   step back under it, right at its start; when the body comes forward again the foot returns beside the other. Turn
 *   steps in between keep the feet apart (`behind` of steps.ts).
 * - **Kneel.** The right foot steps back onto its toes and the pelvis moves back between the feet, so that the right
 *   thigh stands over its knee, the knee rests on the floor and the left foot stays flat under a leg that it can carry.
 *   The rear footprint follows from the leg chain; the pelvis height puts each drawer's own knee on the floor (pelvis.ts).
 * - **Crouch.** Both feet stay; the heels rise about the ball line as far as the ankles need to stay within
 *   maxDorsiflexion.
 *
 * While a foot steps, and during a whole kneel or crouch, the heading turns only as far as the hips allow: no foot can
 * step then. Every step has the reason `authored-step` (balance) or `kneel-transition`.
 *
 * This is for a character on its feet: a sit (sitting.ts) holds the body, and no action moves the feet then.
 */
import { DEG, GRID_DT, clamp, fwd, leftOf, onPrint, originAboutPivot, pitchPoint, worldOf } from './frame.js';
import { HIP_TWIST_PLAN, headingAt, type HeadingPiece } from './heading.js';
import { ACTION_BLEND, STEP_CLEARANCE, actionWeight } from './params.js';
import { envAt, hipJoints, kneeOf, standingHeight } from './pelvis.js';
import { TURN_ROLL, TURN_TOE_OFF, holdFeet, stand, type Authored } from './standing.js';
import { addStance, footprintAt, issue, liftStance, never, other, riseFrom, type Builder } from './steps.js';
import { DRAWERS, type Action, type FootGeometry, type Footprint, type PlanInput, type PlannedWalk, type ReasonCode, type Side, type V3 } from './types.js';

/** The foot that steps back (the clips kneel on the right knee). */
const REAR: Side = 'R';
/** The pelvis may pass the heels by this much before a foot steps (m). */
const BALANCE_SLACK = 0.01;
/** The pelvis stays this far inside the support of the stepped feet (m). */
const BALANCE_MARGIN = 0.02;
/** Flight of a balance step and of a kneel step (s); both feet must be down 0.35 s after a recoil starts. */
const BALANCE_SWING = 0.27;
const KNEEL_SWING = 0.34;
/**
 * The rear foot stands on its toes this long (s) before the knee is down. The heel still comes up in the last moment of the step and takes a
 * knee that comes down with it along: up to 1.3 mm with the acting of a shot, up to 10 mm in a plan without it (no shot is drawn so).
 */
const KNEE_AFTER = 0.02;
/** Back of the pelvis between the feet of a kneel, share of the height. */
const KNEEL_BACK = 0.15;
/** Largest dorsiflexion of a planted ankle in a crouch (degrees): beyond it the heel rises. */
export const MAX_DORSIFLEXION = 35;
/** How often per second a crouch is looked at for the ankle that bends most. */
const CROUCH_HZ = 30;

/** Signed distance (m) of a ground point from the edge of the support of two flat soles: positive inside. */
export function supportMargin(prints: readonly Footprint[], foot: FootGeometry, p: V3): number {
  const pts: Array<[number, number]> = [];
  for (const f of prints)
    for (const z of [foot.heelPivot[0], foot.tip[0]])
      for (const x of [-foot.halfWidth, foot.halfWidth]) {
        const w = worldOf(f.origin, f.yaw, z, 0, x);
        pts.push([w[0], w[2]]);
      }
  // the convex hull (monotone chain), counter-clockwise
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], c: [number, number]) => (a[0] - o[0]) * (c[1] - o[1]) - (a[1] - o[1]) * (c[0] - o[0]);
  const chain = (list: Array<[number, number]>) => {
    const h: Array<[number, number]> = [];
    for (const q of list) {
      while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop();
      h.push(q);
    }
    return h.slice(0, -1);
  };
  const hull = [...chain(pts), ...chain([...pts].reverse())];
  let inside = Infinity;
  let outside = Infinity;
  hull.forEach((a, i) => {
    const c = hull[(i + 1) % hull.length];
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    inside = Math.min(inside, cross(a, c, [p[0], p[2]]) / len);
    const u = clamp(((p[0] - a[0]) * (c[0] - a[0]) + (p[2] - a[1]) * (c[1] - a[1])) / (len * len), 0, 1);
    outside = Math.min(outside, Math.hypot(p[0] - a[0] - u * (c[0] - a[0]), p[2] - a[1] - u * (c[1] - a[1])));
  });
  return inside >= 0 ? inside : -outside;
}

/** A stretch of standing in which the feet answer an action. */
type Balance = { kind: 'balance'; t0: number; t1: number; back: number; /** from here on the body comes forward again */ rise: number };
type Posture = { kind: 'kneel' | 'crouch'; t0: number; t1: number; action: Action };
type Hold = Balance | Posture;

/** The kneel and crouch actions and the balance windows of the acting envelope that begin inside [t0, t1), in time order. */
function holdsIn(input: PlanInput, t0: number, t1: number): Hold[] {
  const { actions } = input.placement;
  const holds: Hold[] = [];
  for (const a of actions)
    if ((a.clip === 'kneel' || a.clip === 'crouch-inspect') && a.start < t1 && (a.end ?? Infinity) > t0)
      holds.push({ kind: a.clip === 'kneel' ? 'kneel' : 'crouch', t0: a.start, t1: a.end ?? Infinity, action: a });
  // the pelvis is over no foot: longer than the slack behind the heels
  const env = input.acting;
  const heel = Math.min(...DRAWERS.map((d) => -input.drawers[d].foot.heelPivot[0]));
  const busy = (t: number) => holds.some((h) => h.kind !== 'balance' && t >= h.t0 && t < h.t1);
  let open: Balance | null = null;
  for (let i = Math.max(0, Math.ceil((t0 - env.t0) / env.dt)); i < env.back.length; i++) {
    const t = env.t0 + i * env.dt;
    if (t >= t1) break;
    if (env.back[i] - heel <= BALANCE_SLACK || busy(t)) continue;
    if (!open || t - open.t1 > ACTION_BLEND) {
      // the step belongs to the action that begins the movement
      const cause = Math.max(t - ACTION_BLEND, ...actions.filter((a) => a.clip !== 'walk' && a.start <= t).map((a) => a.start));
      open = { kind: 'balance', t0: cause, t1: t, back: 0, rise: t };
      holds.push(open);
    }
    open.t1 = t + env.dt;
    open.back = Math.max(open.back, env.back[i]);
    // (the first instant of the way back already belongs to the hold: the heading returns with the pose)
    if (env.back[i] >= open.back - 1e-6) open.rise = t;
  }
  return holds.sort((a, b) => a.t0 - b.t0);
}

/** When a foot that begins to step at `t` leaves the floor: never before it is flat. */
const liftAt = (b: Builder, side: Side, t: number): number => Math.max(t, b.stances[b.last[side]].ff) + TURN_ROLL;

/** One step of `side` onto `print`: off the floor at `lift`, down at `hs`; `toes` > 0: onto the toes, heel up by that pitch. */
function step(b: Builder, side: Side, print: Footprint, lift: number, hs: number, kind: 'balance' | 'kneel', reason: ReasonCode, toes = 0): void {
  const from = b.stances[b.last[side]];
  if (from.contact === 'toes' && from.raise) {
    // a foot on its toes leaves from there
    from.raise = from.raise.map((r) => ({ ...r, t2: lift, t3: lift }));
    liftStance(b, b.last[side], lift, lift, from.raise[0].pitch);
  } else liftStance(b, b.last[side], riseFrom(b, side, lift - TURN_ROLL), lift, TURN_TOE_OFF);
  const end = never(b);
  addStance(
    b,
    {
      side,
      footprint: print,
      hs,
      ff: hs,
      ho: end,
      to: end,
      kind,
      contact: toes > 0 ? 'toes' : 'sole',
      reason,
      swing: { clearance: 0.5 * STEP_CLEARANCE * b.L, floorMax: print.origin[1] },
      ...(toes > 0 ? { raise: [{ t0: hs, t1: hs, t2: end, t3: end, pitch: toes }] } : {}),
    },
    0,
  );
}

/** Whether the floor under a footprint is one level at the height of `y`, or open ground (floor.ts checks every part of it at the end). */
function level(b: Builder, f: Footprint, foot: FootGeometry, y: number): boolean {
  return [foot.heelPivot[0], 0, foot.tip[0]].every((z) =>
    [-foot.halfWidth, foot.halfWidth].every((x) => {
      const p = worldOf(f.origin, f.yaw, z, 0, x);
      const s = b.floor(p[0], p[2]);
      return s.y !== null && s.single && (!!s.slope || Math.abs(s.y - y) < 1e-3);
    }),
  );
}

/** A standing footprint `by` behind the root. */
const behind = (b: Builder, side: Side, pos: V3, yaw: number, by: number): Footprint => {
  const f = fwd(yaw);
  return footprintAt(b, side, [pos[0] - f[0] * by, pos[1], pos[2] - f[2] * by], yaw);
};

/** The balance step for a pelvis `back` behind the root at heading `yaw`: the shortest one that supports it (null: no floor for it). */
function balanceStep(b: Builder, input: PlanInput, pos: V3, yaw: number, back: number): { side: Side; by: number } | null {
  const f = fwd(yaw);
  const pelvis: V3 = [pos[0] - f[0] * back, pos[1], pos[2] - f[2] * back];
  for (const side of [REAR, other(REAR)]) {
    const front = b.stances[b.last[other(side)]].footprint;
    for (let by = back; by < back + 0.3; by += 0.01) {
      const print = behind(b, side, pos, yaw, by);
      if (DRAWERS.some((d) => supportMargin([front, print], input.drawers[d].foot, pelvis) < BALANCE_MARGIN)) continue;
      if (DRAWERS.every((d) => level(b, print, input.drawers[d].foot, pos[1]))) return { side, by };
      break;
    }
  }
  return null;
}

/** The rear footprint of a kneel at heading `yaw` and the pitch of that foot, from the procedural leg (both drawers use it). */
function kneelPrint(b: Builder, input: PlanInput, pos: V3, yaw: number, full: number): { print: Footprint; pitch: number } {
  const { leg, foot } = input.drawers.procedural;
  const H = input.body.height;
  const pitch = Math.min(...DRAWERS.map((d) => input.drawers[d].foot.toeLimit));
  const [oz, oy] = originAboutPivot(foot.mtp, -pitch);
  const [az, ay] = pitchPoint(0, foot.ankle, -pitch);
  const rise = standingHeight(input.drawers.procedural, b.hw) - envAt(input.acting, 'drop', full) - leg.knee;
  // the thigh from the hip down to the knee on the floor (a little forward), the shin from there back and up to the ankle
  const thigh = Math.sqrt(Math.max(0, leg.thigh ** 2 - rise ** 2));
  const shin = Math.sqrt(Math.max(0, leg.shin ** 2 - (oy + ay - leg.knee) ** 2));
  return { print: behind(b, REAR, pos, yaw, KNEEL_BACK * H - thigh + shin + oz + az), pitch };
}

/** The heel raise (rad), `need` at least, that a crouch needs at time `t` so that no ankle bends beyond MAX_DORSIFLEXION: the largest of both feet and drawers. */
function crouchPitch(b: Builder, input: PlanInput, pos: V3, yaw: number, t: number, need: number): number {
  const f = fwd(yaw);
  const l = leftOf(yaw);
  const back = envAt(input.acting, 'back', t);
  const side = envAt(input.acting, 'side', t);
  for (const d of DRAWERS) {
    const { leg, foot } = input.drawers[d];
    const y = pos[1] + standingHeight(input.drawers[d], b.hw) - envAt(input.acting, 'drop', t) + envAt(input.acting, 'bob', t);
    const hips = hipJoints([pos[0] - f[0] * back + l[0] * side, y, pos[2] - f[2] * back + l[2] * side], yaw, 0, 0, leg.hipHalfWidth);
    for (const s of ['L', 'R'] as const) {
      const fp = b.stances[b.last[s]].footprint;
      const bend = (pitch: number): number => {
        const [oz, oy] = originAboutPivot(foot.mtp, -pitch);
        const [az, ay] = pitchPoint(0, foot.ankle, -pitch);
        const ankle = onPrint(fp, oz + az, oy + ay);
        const knee = kneeOf(hips[s], ankle, fp.yaw, leg.thigh, leg.shin);
        const u = fwd(fp.yaw);
        return Math.atan2((knee[0] - ankle[0]) * u[0] + (knee[2] - ankle[2]) * u[2], knee[1] - ankle[1]) - pitch + (fp.tilt?.[0] ?? 0);
      };
      while (need < foot.toeLimit && bend(need) > MAX_DORSIFLEXION * DEG) need += 0.25 * DEG;
    }
  }
  return Math.min(need, ...DRAWERS.map((d) => input.drawers[d].foot.toeLimit));
}

/** Standing at one place, planned up to `t`. */
interface Standing {
  b: Builder;
  input: PlanInput;
  pieces: HeadingPiece[];
  pos: V3;
  t: number;
  /** go on to time x with the feet free for turn steps, or held for the action */
  free: (x: number) => void;
  held: (x: number) => void;
}

/** One foot back under the pelvis at the start of `h`, and beside the other one again at its end when there is time before `t1`. */
function balance(s: Standing, h: Balance, t1: number): void {
  const { b, input, pieces, pos } = s;
  const from = s.t;
  const back = balanceStep(b, input, pos, headingAt(pieces, from), h.back);
  if (!back) {
    issue(b, {
      code: 'no-balance',
      t: h.t0,
      detail: `at ${h.t0.toFixed(2)}s the body moves ${h.back.toFixed(2)} m back over its heels and there is no level floor behind it for a balance step`,
      value: h.back,
    });
    return;
  }
  const { side, by } = back;
  const land = liftAt(b, side, from) + BALANCE_SWING;
  s.held(land);
  step(b, side, behind(b, side, pos, headingAt(pieces, land), by), land - BALANCE_SWING, land, 'balance', 'authored-step');
  b.windows.push({ t0: from, t1: land, kind: 'acting', reason: 'authored-step' });
  // the body is over the other foot again; a walk that starts before the foot can return begins with it
  const home = Math.max(h.t1, land);
  b.behind.push({ side, by, t0: land, t1: home, rise: h.rise });
  if (home + TURN_ROLL + BALANCE_SWING > Math.min(t1, b.horizon)) return;
  s.free(h.rise);
  const lift = liftAt(b, side, home);
  s.held(lift + BALANCE_SWING);
  step(b, side, footprintAt(b, side, pos, headingAt(pieces, s.t)), lift, s.t, 'balance', 'authored-step');
  b.windows.push({ t0: home, t1: s.t, kind: 'acting', reason: 'authored-step' });
}

/** The yaw of a print that carries a foot over [from, until]: `want`, or the nearest to it from which the hip can turn to every heading of that time. */
function yawToStand(pieces: readonly HeadingPiece[], want: number, from: number, until: number): number {
  let [least, most] = [want, want];
  for (let t = from; t <= until; t += GRID_DT) {
    const h = headingAt(pieces, t);
    [least, most] = [Math.min(least, h), Math.max(most, h)];
  }
  return Math.min(Math.max(want, most - HIP_TWIST_PLAN), least + HIP_TWIST_PLAN);
}

/** The rear foot back onto its toes, the knee down, and up again before the action ends (`kneel-room` when it has no time for that). */
function kneel(s: Standing, h: Posture, end: number): void {
  const { b, input, pieces, pos } = s;
  const lift = liftAt(b, REAR, s.t);
  const down = lift + KNEEL_SWING;
  const full = Math.max(down, s.t + ACTION_BLEND);
  const rise = Math.max(end - ACTION_BLEND, down);
  const need = down + ACTION_BLEND;
  if (h.t1 <= end && end < b.horizon && need - end > 1e-6) {
    const after = lift - TURN_ROLL - h.t0 > 1e-6 ? ', with the step before it' : '';
    issue(b, {
      code: 'kneel-room',
      t: h.t0,
      detail: `kneel at ${h.action.start}s: stepping back onto the knee and up again take ${(need - h.t0).toFixed(2)} s${after}: let it end at ${(Math.ceil(need * 100 - 1e-6) / 100).toFixed(2)}s or later`,
      value: need - end,
    });
  }
  const up = rise + TURN_ROLL / 2;
  s.held(end);
  // (toward what the character kneels to; the hands may turn it to the other side once it is down)
  const yaw = yawToStand(pieces, headingAt(pieces, Math.min(full + 0.5, rise)), down - KNEE_AFTER, Math.min(up, end));
  const { print, pitch } = kneelPrint(b, input, pos, yaw, full);
  step(b, REAR, print, lift, down - KNEE_AFTER, 'kneel', 'kneel-transition', pitch);
  b.kneels.push({ side: REAR, full, until: Math.max(full, rise), back: KNEEL_BACK * input.body.height, weight: (x) => actionWeight(h.action, x) });
  if (h.t1 > end || end > b.horizon) return;
  step(b, REAR, footprintAt(b, REAR, pos, headingAt(pieces, end)), up, up + KNEEL_SWING, 'balance', 'kneel-transition');
}

/** Both heels up as far as the ankles need, with the pelvis. */
function crouch(s: Standing, h: Posture, end: number): void {
  const { b, input, pieces, pos, t } = s;
  s.held(end);
  const t1 = Math.min(t + ACTION_BLEND, (t + end) / 2);
  const t2 = h.t1 > end ? never(b) : Math.max(t1, end - ACTION_BLEND);
  // the body turns to a target at the side over the feet that hold: the pose that bends an ankle most counts
  let pitch = 0;
  for (let i = 0, n = Math.ceil((Math.min(t2, end) - t1) * CROUCH_HZ); i <= n; i++) {
    const x = Math.min(t1 + i / CROUCH_HZ, t2, end);
    pitch = crouchPitch(b, input, pos, headingAt(pieces, x), x, pitch);
  }
  if (pitch === 0) return;
  const raise = { t0: t, t1, t2, t3: h.t1 > end ? never(b) : end, pitch };
  for (const side of ['L', 'R'] as const) (b.stances[b.last[side]].raise ??= []).push({ ...raise });
}

/**
 * The actions that cannot be drawn although the character stands where they are planned: a kneel or crouch that begins
 * before the one before it has ended (the feet would answer one after the other, the body both at once), a recoil that
 * begins during a kneel (it throws the body back off the knee it rests on), and a kneel or crouch that begins and ends
 * inside a walk.
 */
export function issuePostures(b: Builder, input: PlanInput, walks: ReadonlyArray<Pick<PlannedWalk, 'start' | 'tArrive'>>): void {
  const s2 = (t: number) => `${t.toFixed(2)}s`;
  const postures = holdsIn(input, 0, b.horizon).filter((h): h is Posture => h.kind !== 'balance');
  const overlap = (a: Action, before: readonly Posture[]) => {
    const p = before.reduce<Posture | null>((m, x) => (m && m.t1 >= x.t1 ? m : x), null);
    if (!p || p.t1 - a.start <= 1e-6) return;
    const until = p.t1 === Infinity ? 'that has no end' : `the character stands up from that at ${s2(p.t1)}`;
    issue(b, {
      code: 'acting-walk',
      t: a.start,
      detail: `${a.clip} at ${a.start}s overlaps the ${p.action.clip} at ${p.action.start}s: ${until}`,
      value: Math.min(p.t1, a.end ?? Infinity, b.horizon) - a.start,
    });
  };
  postures.forEach((h, i) => {
    overlap(h.action, postures.slice(0, i));
    const at = `${h.action.clip} at ${h.action.start}s overlaps a walk`;
    const walk = walks.find((w) => h.t0 >= w.start && h.t1 <= w.tArrive);
    if (walk && !b.issues.some((x) => x.code === 'acting-walk' && x.detail.startsWith(at)))
      issue(b, { code: 'acting-walk', t: h.t0, detail: `${at}: the character walks from ${s2(walk.start)} to ${s2(walk.tArrive)}`, value: h.t1 - h.t0 });
  });
  for (const a of input.placement.actions)
    if (a.clip === 'recoil')
      overlap(
        a,
        postures.filter((h) => h.kind === 'kneel' && h.t0 <= a.start),
      );
}

/**
 * Standing at `pos` over [t0, t1) as `stand` plans it, with the steps that the actions need (see the head of this file).
 * A kneel or crouch that begins before the character stands, or lasts into the next walk, is an `acting-walk` issue
 * (`issuePostures` finds the ones that no standing sees). `seat`: a sit begins at `t1`, and how far a heading is off its seat (standing.ts `offSeat`).
 */
export function standActing(b: Builder, pieces: HeadingPiece[], input: PlanInput, pos: V3, t0: number, t1: number, open: boolean, demand: Authored, seat?: (heading: number) => number): void {
  const go = (plan: (from: number, x: number) => void) => (x: number) => {
    if (x <= s.t) return;
    plan(s.t, x);
    s.t = x;
  };
  const s: Standing = {
    b,
    input,
    pieces,
    pos,
    t: t0,
    free: go((from, x) => stand(b, pieces, pos, from, x, false, demand)),
    held: go((from, x) => holdFeet(b, pieces, from, x, demand)),
  };
  for (const h of holdsIn(input, t0, t1)) {
    if (Math.max(h.t0, s.t) >= t1) break;
    s.free(h.t0);
    if (h.kind === 'balance') {
      balance(s, h, t1);
      continue;
    }
    const early = t0 - h.t0;
    const late = open ? 0 : Math.min(h.t1, b.horizon) - t1;
    if (Math.max(early, late) > 1e-6)
      issue(b, {
        code: 'acting-walk',
        t: h.t0,
        detail: `${h.action.clip} at ${h.action.start}s overlaps a walk: ${early > 1e-6 ? `the character stands from ${t0.toFixed(2)}s on` : `it must end before the walk at ${t1.toFixed(2)}s`}`,
        value: Math.max(early, late),
      });
    (h.kind === 'kneel' ? kneel : crouch)(s, h, Math.min(h.t1, t1));
  }
  if (s.t < t1) stand(b, pieces, pos, s.t, t1, open, demand, seat);
}
