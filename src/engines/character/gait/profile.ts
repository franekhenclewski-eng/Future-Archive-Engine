/**
 * The speed profile of a walk and the arrival rule R1.
 *
 * Raised-cosine acceleration from rest over Ta starting at t_go, cruise at v′, raised-cosine deceleration over Td to
 * rest (acceleration is continuous; position is closed form per piece). A walk too short to reach v′ peaks at
 * D/Ta. R1: the root comes to rest at the arrival target T_arr — the authored `end`, else the legacy arrival
 * start + L/v + 0.25 — by choosing v′ in v·arrivalScale (and ≤ the speed band's top); when no v′ in range reaches
 * T_arr, v′ is the bound and the difference is published as `arrivalShift`.
 */
import { PLAN_WALK, rampTime, type PlanWalkParams } from './params.js';

export interface SpeedProfile {
  tGo: number;
  Ta: number;
  Td: number;
  /** peak speed (m/s): v′, or less for a walk too short to cruise */
  vp: number;
  /** path length (m) */
  D: number;
  /** rest time */
  tRest: number;
}

/** The profile of a walk of D m; `stretch` ≥ 1 lengthens both ramps (a short walk taken more slowly). */
export function makeProfile(tGo: number, D: number, cruise: number, gait: PlanWalkParams = PLAN_WALK, stretch = 1): SpeedProfile {
  const Ta = rampTime(cruise, gait) * stretch;
  const Td = Ta;
  if (D <= 0) return { tGo, Ta, Td, vp: 0, D: 0, tRest: tGo };
  if (D >= (cruise * (Ta + Td)) / 2) return { tGo, Ta, Td, vp: cruise, D, tRest: tGo + Ta + (D - (cruise * (Ta + Td)) / 2) / cruise + Td };
  const vp = (2 * D) / (Ta + Td);
  return { tGo, Ta, Td, vp, D, tRest: tGo + Ta + Td };
}

/** Arc length travelled at time t. */
export function sAt(p: SpeedProfile, t: number): number {
  if (t <= p.tGo || p.D === 0) return 0;
  if (t >= p.tRest) return p.D;
  const tau = t - p.tGo;
  if (tau < p.Ta) return (p.vp / 2) * (tau - (p.Ta / Math.PI) * Math.sin((Math.PI * tau) / p.Ta));
  const sA = (p.vp * p.Ta) / 2;
  const tD = p.tRest - p.Td;
  if (t < tD) return sA + p.vp * (t - p.tGo - p.Ta);
  const u = t - tD;
  const sD = p.D - (p.vp * p.Td) / 2;
  return sD + (p.vp / 2) * (u + (p.Td / Math.PI) * Math.sin((Math.PI * u) / p.Td));
}

/** Speed at time t. */
export function vAt(p: SpeedProfile, t: number): number {
  if (t <= p.tGo || t >= p.tRest || p.D === 0) return 0;
  const tau = t - p.tGo;
  if (tau < p.Ta) return (p.vp / 2) * (1 - Math.cos((Math.PI * tau) / p.Ta));
  const tD = p.tRest - p.Td;
  if (t < tD) return p.vp;
  return (p.vp / 2) * (1 + Math.cos((Math.PI * (t - tD)) / p.Td));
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
 * fillets depend on it) and anything else the caller wants back.
 */
export function solveArrival<T>(tGo: number, tArr: number, lo: number, hi: number, build: (v: number) => { D: number; extra: T }, gait: PlanWalkParams = PLAN_WALK): ArrivalSolve<T> {
  const at = (v: number) => {
    const b = build(v);
    return { v, b, prof: makeProfile(tGo, b.D, v, gait) };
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
