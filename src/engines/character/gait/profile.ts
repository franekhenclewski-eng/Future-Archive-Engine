/**
 * The speed profile of a walk and the arrival rule R1.
 *
 * Raised-cosine acceleration from rest over Ta starting at t_go, cruise at v′, raised-cosine deceleration over Td to
 * rest (acceleration is continuous; position is closed form per piece). A walk too short to reach v′ peaks at
 * D/Ta. R1: the root comes to rest at the arrival target T_arr — the authored `end`, else the legacy arrival
 * start + L/v + 0.25 — by choosing v′ in v·arrivalScale (and ≤ the speed band's top); when no v′ in range reaches
 * T_arr, v′ is the bound and the difference is published as `arrivalShift`.
 *
 * Speed levels: a walk may change its speed without stopping. Each further level starts at a point of the path and is
 * joined to the one before it by a raised-cosine ramp that covers equal lengths of the path on both sides of that point,
 * as long as the start ramp of the faster of the two. Position stays closed form, speed and acceleration stay
 * continuous. R1 scales all levels of a walk together. A profile without further levels is the one-speed profile.
 */
import { PLAN_WALK, rampTime, type PlanWalkParams } from './params.js';
import type { SpeedRamp } from './types.js';

export interface SpeedProfile {
  tGo: number;
  Ta: number;
  Td: number;
  /** speed reached by the start ramp (m/s): v′, or less for a walk too short to cruise */
  vp: number;
  /** path length (m) */
  D: number;
  /** rest time */
  tRest: number;
  /** the changes of speed between the start ramp and the stop ramp, in time order (absent: one speed) */
  ramps?: SpeedRamp[];
  /** the levels that were asked for and how they fit: metres the ramps had to move from their points, null = no room */
  levelShift?: number | null;
}

/** A further speed of a walk: from path length `s` (m) on, `v` m/s. */
export interface SpeedLevel {
  s: number;
  v: number;
}

/** Path length covered by a ramp. */
const rampLength = (r: Pick<SpeedRamp, 'T' | 'from' | 'to'>): number => ((r.from + r.to) / 2) * r.T;

/** The speed at the end of the last ramp: what the stop ramp starts from. */
export const lastSpeed = (p: SpeedProfile): number => p.ramps?.[p.ramps.length - 1]?.to ?? p.vp;

/** The speed level of the path length `s`: on a ramp the faster of its two. */
export function levelAt(p: SpeedProfile, s: number): number {
  let v = p.vp;
  for (const r of p.ramps ?? []) if (r.s <= s) v = s < r.s + rampLength(r) ? Math.max(r.from, r.to) : r.to;
  return v;
}

/** The mean speed between the start ramp and the stop ramp (the cruise of a walk with one speed). */
export function meanCruise(p: SpeedProfile, cruise: number): number {
  if (!p.ramps?.length) return cruise;
  return (p.D - (p.vp * p.Ta) / 2 - (lastSpeed(p) * p.Td) / 2) / (p.tRest - p.Td - p.tGo - p.Ta);
}

/**
 * The profile of a walk of D m; `stretch` ≥ 1 lengthens the start and stop ramps (a short walk taken more slowly). Levels
 * that do not fit between those two ramps are left out (levelShift null).
 */
export function makeProfile(tGo: number, D: number, cruise: number, gait: PlanWalkParams = PLAN_WALK, stretch = 1, levels: readonly SpeedLevel[] = []): SpeedProfile {
  if (levels.length) return levelProfile(tGo, D, cruise, gait, stretch, levels) ?? { ...makeProfile(tGo, D, cruise, gait, stretch), levelShift: null };
  const Ta = rampTime(cruise, gait) * stretch;
  const Td = Ta;
  if (D <= 0) return { tGo, Ta, Td, vp: 0, D: 0, tRest: tGo };
  if (D >= (cruise * (Ta + Td)) / 2) return { tGo, Ta, Td, vp: cruise, D, tRest: tGo + Ta + (D - (cruise * (Ta + Td)) / 2) / cruise + Td };
  const vp = (2 * D) / (Ta + Td);
  return { tGo, Ta, Td, vp, D, tRest: tGo + Ta + Td };
}

/** The profile with its levels, or null when their ramps do not fit between the start ramp and the stop ramp. */
function levelProfile(tGo: number, D: number, cruise: number, gait: PlanWalkParams, stretch: number, levels: readonly SpeedLevel[]): SpeedProfile | null {
  const Ta = rampTime(cruise, gait) * stretch;
  const vEnd = levels[levels.length - 1].v;
  const Td = rampTime(vEnd, gait) * stretch;
  const s0 = (cruise * Ta) / 2;
  const sEnd = D - (vEnd * Td) / 2;
  const ramps: SpeedRamp[] = levels.map((l, i) => {
    const from = i === 0 ? cruise : levels[i - 1].v;
    return { t: 0, T: rampTime(Math.max(from, l.v), gait), s: 0, from, to: l.v };
  });
  // each ramp as near to its point as its neighbours let it be: from the start on, then back from the end
  const centred = ramps.map((r, i) => levels[i].s - rampLength(r) / 2);
  let free = s0;
  ramps.forEach((r, i) => {
    r.s = Math.max(centred[i], free);
    free = r.s + rampLength(r);
  });
  free = sEnd;
  for (let i = ramps.length - 1; i >= 0; i--) {
    ramps[i].s = Math.min(ramps[i].s, free - rampLength(ramps[i]));
    free = ramps[i].s;
  }
  if (free < s0 - 1e-9) return null;
  let t = tGo + Ta;
  let s = s0;
  for (const r of ramps) {
    t += (r.s - s) / r.from;
    r.t = t;
    t += r.T;
    s = r.s + rampLength(r);
  }
  return { tGo, Ta, Td, vp: cruise, D, tRest: t + (sEnd - s) / vEnd + Td, ramps, levelShift: Math.max(...ramps.map((r, i) => Math.abs(r.s - centred[i]))) };
}

/** Arc length travelled at time t. */
export function sAt(p: SpeedProfile, t: number): number {
  if (t <= p.tGo || p.D === 0) return 0;
  if (t >= p.tRest) return p.D;
  const tau = t - p.tGo;
  if (tau < p.Ta) return (p.vp / 2) * (tau - (p.Ta / Math.PI) * Math.sin((Math.PI * tau) / p.Ta));
  const sA = (p.vp * p.Ta) / 2;
  const tD = p.tRest - p.Td;
  const r = rampBefore(p, t);
  if (t < tD) {
    if (!r) return sA + p.vp * (t - p.tGo - p.Ta);
    const x = t - r.t;
    if (x < r.T) return r.s + r.from * x + ((r.to - r.from) / 2) * (x - (r.T / Math.PI) * Math.sin((Math.PI * x) / r.T));
    return r.s + rampLength(r) + r.to * (x - r.T);
  }
  const u = t - tD;
  const v = lastSpeed(p);
  const sD = p.D - (v * p.Td) / 2;
  return sD + (v / 2) * (u + (p.Td / Math.PI) * Math.sin((Math.PI * u) / p.Td));
}

/** The last change of speed that has begun at t. */
function rampBefore(p: SpeedProfile, t: number): SpeedRamp | null {
  let r: SpeedRamp | null = null;
  for (const x of p.ramps ?? []) if (x.t <= t) r = x;
  return r;
}

/** Speed at time t. */
export function vAt(p: SpeedProfile, t: number): number {
  if (t <= p.tGo || t >= p.tRest || p.D === 0) return 0;
  const tau = t - p.tGo;
  if (tau < p.Ta) return (p.vp / 2) * (1 - Math.cos((Math.PI * tau) / p.Ta));
  const tD = p.tRest - p.Td;
  if (t < tD) {
    const r = rampBefore(p, t);
    if (!r) return p.vp;
    return t < r.t + r.T ? r.from + ((r.to - r.from) / 2) * (1 - Math.cos((Math.PI * (t - r.t)) / r.T)) : r.to;
  }
  return (lastSpeed(p) / 2) * (1 + Math.cos((Math.PI * (t - tD)) / p.Td));
}

export interface ArrivalSolve<T> {
  cruise: number;
  profile: SpeedProfile;
  extra: T;
  /** actual rest − arrival target (s): 0 when R1 holds */
  shift: number;
}

/**
 * R1: the cruise v′ ∈ [lo, hi] at which the root rests at `tArr`. `build(v′)` returns the path length for v′ (the
 * fillets depend on it), the further speed levels, and anything else the caller wants back.
 */
export function solveArrival<T>(
  tGo: number,
  tArr: number,
  lo: number,
  hi: number,
  build: (v: number) => { D: number; levels?: readonly SpeedLevel[]; extra: T },
  gait: PlanWalkParams = PLAN_WALK,
): ArrivalSolve<T> {
  const at = (v: number) => {
    const b = build(v);
    return { v, b, prof: makeProfile(tGo, b.D, v, gait, 1, b.levels) };
  };
  const top = at(hi);
  if (top.prof.tRest >= tArr || hi <= lo) return { cruise: hi, profile: top.prof, extra: top.b.extra, shift: top.prof.tRest - tArr };
  const bottom = at(lo);
  if (bottom.prof.tRest <= tArr) return { cruise: lo, profile: bottom.prof, extra: bottom.b.extra, shift: bottom.prof.tRest - tArr };
  let a = lo;
  let b = hi;
  for (let i = 0; i < 80; i++) {
    const m = (a + b) / 2;
    if (at(m).prof.tRest > tArr) a = m;
    else b = m;
  }
  const best = at(b);
  return { cruise: b, profile: best.prof, extra: best.b.extra, shift: best.prof.tRest - tArr };
}
