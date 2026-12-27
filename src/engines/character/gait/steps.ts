/**
 * Step schedule of a walk: phase integration, footprints on the injected floor, the start step and the closing step.
 *
 * φ(t) = κ·∫ max(cadence(v(t)), c_min) dt from the first lift (t_go + weightShift), c_min = min(minCadence,
 * cadence(v′)), v′ the speed that the walk is given there (profile.ts givenAt). The first swing foot lifts at φ = 0;
 * heel strikes fall at φ = k − ds; the foot that struck at k − ds lifts at k + 1. κ scales the cadence so that an integer number N of steps ends with the closing foot landing δ
 * steps before the root rests: the last two footprints are side by side at the rest position (± stanceHalfWidth,
 * yawed toward the final heading, ≤ 30° per footprint). Footprint k < N−1 sits where the root is at the
 * `footUnderHip` fraction of its stance, ± stanceHalfWidth along the left vector of its yaw.
 */
import { DEG, clamp, fwd, leftOf, unwrapNear, wrap } from './frame.js';
import { layOnGround, type SoleExtent } from './ground.js';
import { HEEL_OFF, HEEL_ROLL, PLAN_RUN, PLAN_STEPS, PLAN_WALK, ROLL_WINDOW, STEP_CLEARANCE, cadence, cadenceIn, heelRiseLeast, pushOffPitch, strikePitch, walkFroude } from './params.js';
import { pathAt } from './path.js';
import { sAt, vAt, type SpeedProfile } from './profile.js';
import { LEVEL_EPS } from './sweep.js';
import type { Lock, PlacedFlight } from './flight.js';
import type { Kneel } from './pelvis.js';
import { runSteps, runToeOff } from './run.js';
import type { CharacterPlan, FloorSampler, Footprint, PlanIssue, PlannedPathPiece, PlannedSit, RunSteps, Side, Stance, V3 } from './types.js';

/**
 * Steps between the closing foot's heel strike and the root's rest: 0, the closing foot lands as the root comes to rest
 * at T_arr. Measured at 1.0 m/s (L 0.936): a lead of 0.3 steps (landing before T_arr) needs a pelvis reach drop of
 * 8.3 % H for the second-to-last footprint (limit 4 %), a lead of 0 needs 1.6 %, a lag of 0.3 steps 1.7 %.
 */
export const CLOSING_LEAD = 0;

export const other = (s: Side): Side => (s === 'L' ? 'R' : 'L');
export const sideSign = (s: Side): number => (s === 'L' ? 1 : -1);

/** Mutable state while a plan is built. */
export interface Builder {
  horizon: number;
  L: number;
  hw: number;
  floor: FloorSampler;
  /** the sole that a footprint on open ground carries (ground.ts) */
  sole: SoleExtent;
  stances: Stance[];
  toeOff: number[];
  heelStrike: number[];
  /** when the other foot lands while this heel rises, and the least pitch (rad) it has then; null: no such moment */
  heel: Array<{ t: number; least: number } | null>;
  last: Record<Side, number>;
  issues: PlanIssue[];
  windows: CharacterPlan['windows'];
  /**
   * a foot that a balance step keeps `by` metres behind the root over [t0, t1]: turn steps that land in that time keep it
   * there; from `rise` on the body comes forward and the heel may rise
   */
  behind: Array<{ side: Side; by: number; t0: number; t1: number; rise: number }>;
  /** kneels, for the pelvis (pelvis.ts) */
  kneels: Kneel[];
  /** sits, for the pelvis (sitting.ts), in time order */
  sits: PlannedSit[];
}

/** A copy of the builder's state, to undo a trial walk with `restore`. */
export type Snapshot = Pick<Builder, 'stances' | 'toeOff' | 'heelStrike' | 'heel' | 'last' | 'issues' | 'windows'>;

export function snapshot(b: Snapshot): Snapshot {
  return {
    stances: b.stances.map((s) => ({
      ...s,
      footprint: { ...s.footprint },
      ...(s.swing ? { swing: { ...s.swing } } : {}),
      ...(s.raise ? { raise: s.raise.map((r) => ({ ...r })) } : {}),
      ...(s.support ? { support: { ...s.support } } : {}),
    })),
    toeOff: [...b.toeOff],
    heelStrike: [...b.heelStrike],
    heel: [...b.heel],
    last: { ...b.last },
    issues: [...b.issues],
    windows: [...b.windows],
  };
}

export function restore(b: Builder, s: Snapshot): void {
  Object.assign(b, snapshot(s));
}

/** Lift time that means "never" (a stance that holds to the end of the plan). */
export const never = (b: Builder): number => b.horizon + 1;

export function issue(b: Builder, i: PlanIssue): void {
  if (!b.issues.some((x) => x.code === i.code && Math.abs(x.t - i.t) < 1e-9 && x.detail === i.detail)) b.issues.push(i);
}

/**
 * A footprint at `pos` for `side` with yaw `yaw`, at the floor's height (floor.ts checks the floor under the whole sole), or on the plane
 * of open ground. `foot`: the yaw of the foot, when it stands beside a root of another one. `half`: its distance from the path.
 */
export function footprintAt(b: Builder, side: Side, pos: V3, yaw: number, foot = yaw, half = b.hw): Footprint {
  const l = leftOf(yaw);
  const x = pos[0] + l[0] * half * sideSign(side);
  const z = pos[2] + l[2] * half * sideSign(side);
  const f = b.floor(x, z);
  const print: Footprint = { side, origin: [x, f.y ?? pos[1], z], yaw: foot, level: f.level };
  return f.slope ? layOnGround(b.floor, print, b.sole) : print;
}

/** The balance step that `side` still stands on, behind the root. */
export function standsBehind(b: Builder, side: Side): Builder['behind'][number] | undefined {
  const { hs } = b.stances[b.last[side]];
  return b.behind.find((x) => x.side === side && hs >= x.t0 && hs <= x.t1);
}

/** When the heel of a foot that lifts next may begin to rise: at `t`, or before it when the body has left the foot behind. */
export const riseFrom = (b: Builder, side: Side, t: number): number => Math.min(t, standsBehind(b, side)?.rise ?? t);

/** The footprint of a step in place that lands at `t`: beside the root, or behind it while a balance step keeps the foot back. */
export function standPrint(b: Builder, side: Side, pos: V3, yaw: number, t: number) {
  const by = b.behind.find((x) => x.side === side && t >= x.t0 && t <= x.t1)?.by ?? 0;
  const f = fwd(yaw);
  return footprintAt(b, side, by ? [pos[0] - f[0] * by, pos[1], pos[2] - f[2] * by] : pos, yaw);
}

/** Append a stance; links the side's previous stance to it. */
export function addStance(b: Builder, st: Omit<Stance, 'next'>, heelStrike: number): number {
  const i = b.stances.length;
  // a stance that lands after the horizon keeps ordered times (hs ≤ ff ≤ ho ≤ to)
  const ho = Math.max(st.ho, st.ff);
  b.stances.push({ ...st, ho, to: Math.max(st.to, ho), next: null });
  b.toeOff.push(0);
  b.heelStrike.push(heelStrike);
  b.heel.push(null);
  const prev = b.last[st.side];
  if (prev >= 0) b.stances[prev].next = i;
  b.last[st.side] = i;
  return i;
}

/** The heel takes at least this long to rise into the push-off (s). */
const PUSH_OFF_MIN = 0.05;

/** Lift a standing stance: heel off at `ho`, toe off at `to`, push-off pitch θ_TO (0, lifted flat, when it has only just landed). */
export function liftStance(b: Builder, i: number, ho: number, to: number, toeOff: number): void {
  const st = b.stances[i];
  st.ho = Math.max(ho, st.ff);
  st.to = Math.max(to, st.ho);
  b.toeOff[i] = st.contact === 'sole' && st.to - st.ho < PUSH_OFF_MIN ? 0 : toeOff;
}

export interface WalkGeometry {
  pieces: PlannedPathPiece[];
  profile: SpeedProfile;
  ds: number;
  firstSide: Side;
  /** root heading (unwrapped) at time t: footprint yaws follow it */
  heading: (t: number) => number;
  /** heading the closing footprints turn toward (walk-end facing) */
  finalYaw: number;
  /** the flights of steps on the way, and the footprints that they place (flight.ts) */
  flights?: { placed: readonly PlacedFlight[]; locks: ReadonlyMap<number, Lock> };
}

export interface WalkPhase {
  tLift: number;
  kappa: number;
  steps: number;
  /** κ·φ₁ at t (0 before the lift, held after the rest) */
  phi: (t: number) => number;
  /** the time of phase φ */
  tOf: (phi: number) => number;
  /** the run in this walk */
  run?: RunSteps;
}

/** Seconds of phase integrated past the rest. */
const PHASE_TAIL = 1.5;

/** The phase of a walk before its steps are fitted (κ = 1), and the cadence scale each number of steps needs. */
export interface StepFit {
  tLift: number;
  dt: number;
  /** ∫ cadence on a fixed grid from tLift */
  phi1: number[];
  /** the number of steps nearest to κ = 1 (at least 2: the closing pair) */
  natural: number;
  kappa: (steps: number) => number;
}

/** Phase integration of a walk on a 1 ms grid (deterministic, no fps). `given`: the speed it is given at t (profile.ts givenAt), not that of a corner or of steps, where it is slow for another reason. `walking`: the cadence of a walk with a run in it (run.ts). */
export function fitSteps(p: SpeedProfile, given: (t: number) => number, ds: number, L: number, walking = (t: number) => cadenceIn(vAt(p, t), L, given(t))): StepFit {
  const tLift = Math.min(p.tGo + PLAN_WALK.weightShift, p.tGo + (p.tRest - p.tGo) / 3);
  const at = (t: number) => Math.max(walking(t), Math.min(PLAN_WALK.minCadence, cadence(given(t), L)));
  const dt = 1e-3;
  // past the rest the cadence floor carries the closing step (CLOSING_LEAD < 0)
  const n = Math.max(2, Math.ceil((p.tRest + PHASE_TAIL - tLift) / dt) + 1);
  const phi1 = [0];
  let prev = at(tLift);
  for (let i = 1; i < n; i++) {
    const cur = at(tLift + i * dt);
    phi1.push(phi1[i - 1] + ((prev + cur) / 2) * dt);
    prev = cur;
  }
  const xr = Math.min((p.tRest - tLift) / dt, n - 1);
  const ir = Math.min(Math.floor(xr), n - 2);
  const rest = phi1[ir] + (phi1[ir + 1] - phi1[ir]) * (xr - ir);
  return { tLift, dt, phi1, natural: Math.max(2, Math.round(rest + ds - CLOSING_LEAD)), kappa: (steps) => (steps - ds + CLOSING_LEAD) / rest };
}

/** Footprints and stances of one walk of `steps` footprints; the standing feet at its start are b.last. */
export function scheduleWalk(b: Builder, geom: WalkGeometry, fit: StepFit, steps: number): WalkPhase {
  const p = geom.profile;
  const L = b.L;
  const { tLift, dt, phi1 } = fit;
  const n = phi1.length;
  const span = (n - 1) * dt;
  const endPhi1 = phi1[n - 1];
  const kappa = fit.kappa(steps);
  const phi = (t: number): number => {
    if (t <= tLift) return 0;
    const x = (t - tLift) / dt;
    if (x >= n - 1) return kappa * endPhi1;
    const i = Math.floor(x);
    return kappa * (phi1[i] + (phi1[i + 1] - phi1[i]) * (x - i));
  };
  const tOf = (ph: number): number => {
    const target = ph / kappa;
    if (target <= 0) return tLift;
    if (target >= endPhi1) return tLift + span;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (phi1[m] <= target) lo = m;
      else hi = m;
    }
    const f = (target - phi1[lo]) / (phi1[hi] - phi1[lo]);
    return tLift + (lo + f) * dt;
  };
  // (one double support for every step of a walk; with a run in it, one for each)
  const run = p.runs ? runSteps(p, L, phi, tOf, steps) : undefined;
  const dsOf = (k: number): number => run?.support[k] ?? geom.ds;
  const runs = (k: number): boolean => run?.run[k] === 1;
  const s1 = geom.firstSide;
  const s2 = other(s1);
  const end = pathAt(geom.pieces, p.D);
  // the standing feet lift: the first swing foot over the weight shift, the other at φ = 1
  const stand1 = b.last[s1];
  const stand2 = b.last[s2];
  const pitchAt = (law: (fr: number) => number, t: number): number => law(walkFroude(vAt(p, t), L)) * DEG;
  /** the heel of stance i rises while the other foot lands at `t` */
  const heelUp = (i: number, t: number): void => {
    b.heel[i] = { t, least: pitchAt(heelRiseLeast, t) };
  };
  liftStance(b, stand1, riseFrom(b, b.stances[stand1].side, p.tGo), tLift, pitchAt(pushOffPitch, tLift));
  const to2 = tOf(1);
  liftStance(b, stand2, Math.max(p.tGo, to2 - Math.max(0.12, HEEL_OFF * (to2 - tLift))), to2, pitchAt(pushOffPitch, to2));
  heelUp(stand2, tOf(1 - dsOf(1)));
  let prevYaw = b.stances[stand2].footprint.yaw;
  const maxStep = PLAN_WALK.maxTurnWalking * DEG;
  const clampYaw = (want: number, prev: number) => prev + clamp(wrap(want - prev), -maxStep, maxStep);
  // the closing pair: both yaw toward the final heading, ≤ 30° per footprint
  const prints: Array<{ pos: V3; yaw: number; lock?: Lock }> = [];
  for (let k = 1; k <= steps; k++) {
    const lock = geom.flights?.locks.get(k);
    if (lock) {
      // on the steps: along them, where they have room for it
      const { placed, j, shift } = lock;
      const F = fwd(placed.heading);
      const x = placed.flight.at[k % 2 === 1 ? s1 : s2][j] + shift;
      const yaw = clampYaw(unwrapNear(placed.heading, prevYaw), prevYaw);
      prints.push({ pos: [placed.a[0] + F[0] * x, placed.flight.y[j], placed.a[2] + F[2] * x], yaw, lock });
      prevYaw = yaw;
    } else if (k <= steps - 2) {
      const tu = tOf(k - dsOf(k) + (runs(k) ? PLAN_RUN : PLAN_WALK).footUnderHip * (1 + dsOf(k)));
      let s = sAt(p, tu);
      if (k === 1) s = Math.max(s, Math.min(p.D, PLAN_WALK.firstStepMin * L));
      const at = pathAt(geom.pieces, s);
      const yaw = clampYaw(unwrapNear(geom.heading(tu), prevYaw), prevYaw);
      prints.push({ pos: at.p, yaw });
      prevYaw = yaw;
    } else {
      const yaw = clampYaw(unwrapNear(geom.finalYaw, prevYaw), prevYaw);
      prints.push({ pos: end.p, yaw });
      prevYaw = yaw;
    }
  }
  if (steps >= 2) {
    // side by side: both closing footprints on one line through the rest point, at their mean yaw
    prints[steps - 2] = { pos: end.p, yaw: prints[steps - 2].yaw };
    prints[steps - 1] = { pos: end.p, yaw: unwrapNear(prints[steps - 1].yaw, prints[steps - 2].yaw) };
  }
  for (let k = 1; k <= steps; k++) {
    const side = k % 2 === 1 ? s1 : s2;
    const closing = k > steps - 2;
    const hs = tOf(k - dsOf(k));
    const to = closing ? never(b) : tOf(k + 1);
    const stepT = Math.max(1e-3, tOf(k + 1 - dsOf(k)) - hs);
    const roll = runs(k) ? PLAN_RUN.footFlat * (to - hs) : Math.min(ROLL_WINDOW.max, ROLL_WINDOW.ofStep * stepT);
    // the swing into this footprint: of a run, or half of one from or into a walking step
    const ran = run ? (run.run[k] + (run.run[k - 2] ?? 0)) / 2 : 0;
    const pr = prints[k - 1];
    const lateral = closing ? (prints[steps - 2].yaw + unwrapNear(prints[steps - 1].yaw, prints[steps - 2].yaw)) / 2 : pr.yaw;
    const fp = footprintAt(b, side, pr.pos, lateral, pr.yaw, runs(k) ? PLAN_RUN.track * b.hw : b.hw);
    // (the floor under the sole's origin may still be the step before: the print has the level its ball stands on)
    if (pr.lock) Object.assign(fp, { origin: [fp.origin[0], pr.lock.placed.flight.y[pr.lock.j], fp.origin[2]], level: pr.lock.placed.flight.level[pr.lock.j] });
    // over steps the foot lands on its ball, and has left the level before with its heel high (params.ts PLAN_STEPS)
    const from = b.last[side];
    const dy = geom.flights ? fp.origin[1] - b.stances[from].footprint.origin[1] : 0;
    const level = Math.abs(dy) <= LEVEL_EPS;
    const way = dy > 0 ? 'up' : 'down';
    if (!level && from !== stand1) leaveStep(b, from, way, from === stand2 ? tLift : null);
    const landing = PLAN_STEPS.landing[way];
    // (a foot that ends the walk is set down slower: what follows, a turn, begins once it is flat)
    const flat = hs + (!level ? landing.times * roll : runs(k) || closing ? roll : Math.min(HEEL_ROLL.max, HEEL_ROLL.ofStep * stepT));
    const ff = level ? flat : hs;
    // (into a running swing the heel rises with the quintic, foot.ts, and as late as that)
    const rising = run?.run[k + 2] ? PLAN_RUN.walkHeelOff : HEEL_OFF;
    const ho = closing ? never(b) : runs(k) ? hs + PLAN_RUN.heelOff * (to - hs) : Math.max(flat, to - Math.max(roll, rising * (to - hs)));
    const i = addStance(
      b,
      {
        side,
        footprint: fp,
        hs,
        ff,
        ho,
        to,
        kind: k === 1 ? 'start' : closing ? 'closing' : runs(k) ? 'run' : 'walk',
        contact: 'sole',
        swing:
          ran > 0
            ? { clearance: ((1 - ran) * STEP_CLEARANCE + ran * PLAN_RUN.clearance) * L, floorMax: fp.origin[1], run: ran }
            : level
              ? { clearance: PLAN_WALK.clearance * L, floorMax: fp.origin[1] }
              : {
                  clearance: (way === 'up' ? PLAN_WALK.clearance : STEP_CLEARANCE) * L,
                  floorMax: fp.origin[1],
                  turnedBy: PLAN_STEPS.turnedBy[way],
                  ...(way === 'up' ? { raisedBy: PLAN_STEPS.raisedBy, tuck: clamp(PLAN_STEPS.tuck.rise * (dy - PLAN_STEPS.tuck.from), 0, PLAN_STEPS.tuck.most) * DEG } : {}),
                },
        // (floor.ts finds which of its points the tread holds)
        ...(pr.lock && pr.lock.j > 0 && pr.lock.j < pr.lock.placed.flight.y.length - 1 ? { support: { heel: true, ball: true, tip: true } } : {}),
        ...(!level && { raise: [{ t0: hs, t1: hs, t2: hs, t3: flat, pitch: landing.pitch * DEG }] }),
      },
      level ? (runs(k) ? PLAN_RUN.heelStrike * DEG : pitchAt(strikePitch, hs)) : 0,
    );
    if (closing) continue;
    b.toeOff[i] = runs(k) ? runToeOff(vAt(p, to), L) : pitchAt(pushOffPitch, to);
    if (!runs(k) && !runs(k + 1)) heelUp(i, tOf(k + 1 - dsOf(k + 1)));
  }
  return { tLift, kappa, steps, phi, tOf, ...(run ? { run } : {}) };
}

/**
 * Stance i leaves its level for the next one up or down: with its heel higher than on level floor, and earlier; a standing
 * foot from the time `alone` on, when the other one has lifted.
 */
function leaveStep(b: Builder, i: number, way: 'up' | 'down', alone: number | null): void {
  const st = b.stances[i];
  const { pitch, share } = PLAN_STEPS.pushOff[way];
  const flat = Math.max(st.ff, ...(st.raise ?? []).map((r) => r.t3));
  st.ho = Math.max(flat, alone === null ? st.to - share * (st.to - st.hs) : Math.min(st.ho, alone));
  b.toeOff[i] = pitch * DEG;
}
