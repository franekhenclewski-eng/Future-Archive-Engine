/**
 * Step schedule of a walk: phase integration, footprints on the injected floor, the start step and the closing step.
 *
 * φ(t) = κ·∫ max(cadence(v(t)), c_min) dt from the first lift (t_go + weightShift), c_min = min(minCadence,
 * cadence(v′)). The first swing foot lifts at φ = 0; heel strikes fall at φ = k − ds; the foot that struck at k − ds
 * lifts at k + 1. κ scales the cadence so that an integer number N of steps ends with the closing foot landing δ
 * steps before the root rests: the last two footprints are side by side at the rest position (± stanceHalfWidth,
 * yawed toward the final heading, ≤ 30° per footprint). Footprint k < N−1 sits where the root is at the
 * `footUnderHip` fraction of its stance, ± stanceHalfWidth along the left vector of its yaw.
 */
import { DEG, clamp, fwd, leftOf, unwrapNear, wrap } from './frame.js';
import { HEEL_OFF, HEEL_ROLL, PLAN_WALK, ROLL_WINDOW, cadence, froude, heelRiseLeast, pushOffPitch, strikePitch } from './params.js';
import { pathAt } from './path.js';
import { sAt, vAt, type SpeedProfile } from './profile.js';
import type { Kneel } from './pelvis.js';
import type { CharacterPlan, FloorSampler, PlanIssue, PlannedPathPiece, PlannedSit, Side, Stance, V3 } from './types.js';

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
    stances: b.stances.map((s) => ({ ...s, footprint: { ...s.footprint }, ...(s.swing ? { swing: { ...s.swing } } : {}), ...(s.raise ? { raise: s.raise.map((r) => ({ ...r })) } : {}) })),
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

/** A footprint at `pos` for `side` with yaw `yaw`, at the floor's height (floor.ts checks the floor under the whole sole). */
export function footprintAt(b: Builder, side: Side, pos: V3, yaw: number) {
  const l = leftOf(yaw);
  const x = pos[0] + l[0] * b.hw * sideSign(side);
  const z = pos[2] + l[2] * b.hw * sideSign(side);
  const f = b.floor(x, z);
  return { side, origin: [x, f.y ?? pos[1], z] as V3, yaw, level: f.level };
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
}

export interface WalkPhase {
  tLift: number;
  kappa: number;
  steps: number;
  /** κ·φ₁ at t (0 before the lift, held after the rest) */
  phi: (t: number) => number;
  /** the time of phase φ */
  tOf: (phi: number) => number;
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

/** Phase integration of a walk on a 1 ms grid (deterministic, no fps). */
export function fitSteps(p: SpeedProfile, cruise: number, ds: number, L: number): StepFit {
  const tLift = Math.min(p.tGo + PLAN_WALK.weightShift, p.tGo + (p.tRest - p.tGo) / 3);
  const cmin = Math.min(PLAN_WALK.minCadence, ...[cruise, ...(p.ramps ?? []).map((r) => r.to)].map((v) => cadence(v, L)));
  const dt = 1e-3;
  // past the rest the cadence floor carries the closing step (CLOSING_LEAD < 0)
  const n = Math.max(2, Math.ceil((p.tRest + PHASE_TAIL - tLift) / dt) + 1);
  const phi1 = [0];
  let prev = Math.max(cadence(vAt(p, tLift), L), cmin);
  for (let i = 1; i < n; i++) {
    const cur = Math.max(cadence(vAt(p, tLift + i * dt), L), cmin);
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
  const ds = geom.ds;
  const s1 = geom.firstSide;
  const s2 = other(s1);
  const end = pathAt(geom.pieces, p.D);
  // the standing feet lift: the first swing foot over the weight shift, the other at φ = 1
  const stand1 = b.last[s1];
  const stand2 = b.last[s2];
  const pitchAt = (law: (fr: number) => number, t: number): number => law(froude(vAt(p, t), L)) * DEG;
  /** the heel of stance i rises while the other foot lands at `t` */
  const heelUp = (i: number, t: number): void => {
    b.heel[i] = { t, least: pitchAt(heelRiseLeast, t) };
  };
  liftStance(b, stand1, riseFrom(b, b.stances[stand1].side, p.tGo), tLift, pitchAt(pushOffPitch, tLift));
  const to2 = tOf(1);
  liftStance(b, stand2, Math.max(p.tGo, to2 - Math.max(0.12, HEEL_OFF * (to2 - tLift))), to2, pitchAt(pushOffPitch, to2));
  heelUp(stand2, tOf(1 - ds));
  let prevYaw = b.stances[stand2].footprint.yaw;
  const maxStep = PLAN_WALK.maxTurnWalking * DEG;
  const clampYaw = (want: number, prev: number) => prev + clamp(wrap(want - prev), -maxStep, maxStep);
  // the closing pair: both yaw toward the final heading, ≤ 30° per footprint
  const prints: Array<{ pos: V3; yaw: number }> = [];
  for (let k = 1; k <= steps; k++) {
    if (k <= steps - 2) {
      const tu = tOf(k - ds + PLAN_WALK.footUnderHip * (1 + ds));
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
  const clearance = PLAN_WALK.clearance * L;
  for (let k = 1; k <= steps; k++) {
    const side = k % 2 === 1 ? s1 : s2;
    const closing = k > steps - 2;
    const hs = tOf(k - ds);
    const to = closing ? never(b) : tOf(k + 1);
    const stepT = Math.max(1e-3, tOf(k + 1 - ds) - hs);
    const roll = Math.min(ROLL_WINDOW.max, ROLL_WINDOW.ofStep * stepT);
    // (a foot that ends the walk is set down slower: what follows, a turn, begins once it is flat)
    const ff = hs + (closing ? roll : Math.min(HEEL_ROLL.max, HEEL_ROLL.ofStep * stepT));
    const ho = closing ? never(b) : Math.max(ff, to - Math.max(roll, HEEL_OFF * (to - hs)));
    const pr = prints[k - 1];
    const lateral = closing ? (prints[steps - 2].yaw + unwrapNear(prints[steps - 1].yaw, prints[steps - 2].yaw)) / 2 : pr.yaw;
    const fp = footprintAt(b, side, pr.pos, lateral);
    fp.yaw = pr.yaw;
    const i = addStance(
      b,
      {
        side,
        footprint: fp,
        hs,
        ff,
        ho,
        to,
        kind: k === 1 ? 'start' : closing ? 'closing' : 'walk',
        contact: 'sole',
        swing: { clearance, floorMax: fp.origin[1] },
      },
      pitchAt(strikePitch, hs),
    );
    if (closing) continue;
    b.toeOff[i] = pitchAt(pushOffPitch, to);
    heelUp(i, tOf(k + 1 - ds));
  }
  return { tLift, kappa, steps, phi, tOf };
}
