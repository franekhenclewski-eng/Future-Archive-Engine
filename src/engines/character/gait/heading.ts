/**
 * The root heading while a plan is built: pieces in time order, each valid from its t0 until the next one, joined with
 * equal value and rate (C1). Angles are unwrapped.
 */
import { PLAN_WALK } from './params.js';
import { DEG, GRID_DT, wrap } from './frame.js';
import type { Stance } from './types.js';

export interface HeadingPiece {
  t0: number;
  fn: (t: number) => number;
}

/** Step of the one-sided rate estimate (s). */
export const RATE_DT = 1e-4;

export function headingAt(pieces: readonly HeadingPiece[], t: number): number {
  let f = pieces[0].fn;
  for (const p of pieces) {
    if (p.t0 > t) break;
    f = p.fn;
  }
  return f(t);
}

/** Rate of the heading just before t (rad/s): what a piece that starts at t has to continue. */
export function headingRate(pieces: readonly HeadingPiece[], t: number): number {
  return (headingAt(pieces, t - RATE_DT) - headingAt(pieces, t - 2 * RATE_DT)) / RATE_DT;
}

/** A unit rate that fades out: value 0 and slope 1 at u = 0, value and slope 0 from u = 1. */
export function release(u: number): number {
  return u <= 0 || u >= 1 ? 0 : u * (1 - u) ** 3;
}

/** The largest value of `release`: a rate r that fades over tau carries the heading r·tau·CARRY further. */
export const CARRY = release(0.25);

/** How far (rad) a heading that turns at `rate` goes on before it rests, where the hips have room: a fast one takes longer to stop (`followTime`). */
export const carryOf = (rate: number): number => rate * followTime(rate) * CARRY;

/** The fastest rate (rad/s) from which a heading comes to rest within `turn` (rad, 0 or more): the other way round. */
export const rateToRest = (turn: number): number => {
  const rate = turn / (FOLLOW * CARRY);
  return rate <= FOLLOW_RATE ? rate : Math.sqrt(rate * FOLLOW_RATE);
};

/** Where a heading that is given up at t comes to rest. */
export function carriedTo(fn: (t: number) => number, t: number): number {
  return fn(t) + carryOf((fn(t) - fn(t - RATE_DT)) / RATE_DT);
}

/** Raised-cosine ramps of a turn in place (s). */
const TURN_RAMP = 0.3;

/** A turn over T seconds at an even rate between two raised-cosine ramps: 0 → 1, at rest at both ends. */
export function evenTurn(t: number, T: number): number {
  if (t <= 0) return 0;
  if (t >= T) return 1;
  const R = Math.min(TURN_RAMP, T / 2);
  const rate = 1 / (T - R);
  const ramp = (x: number) => (rate / 2) * (x - (R / Math.PI) * Math.sin((Math.PI * x) / R));
  if (t < R) return ramp(t);
  if (t > T - R) return 1 - ramp(T - t);
  return rate * (t - R / 2);
}

/** A turn over T seconds that goes on: a raised-cosine ramp, then an even rate up to 1, which it passes at that rate. */
export function openTurn(t: number, T: number): number {
  if (t <= 0) return 0;
  const R = Math.min(TURN_RAMP, T / 2);
  const rate = 1 / (T - R / 2);
  if (t < R) return (rate / 2) * (t - (R / Math.PI) * Math.sin((Math.PI * t) / R));
  return rate * (t - R / 2);
}

/** What an initial rate of 1 adds to a blend by `smoother` over the same unit of time: together they are the quintic from a moving start. */
export function follow(u: number): number {
  return u <= 0 || u >= 1 ? 0 : u - 6 * u ** 3 + 8 * u ** 4 - 3 * u ** 5;
}

export interface Twist {
  /** the largest angle (rad) between the heading and a planted foot, and when */
  angle: number;
  t: number;
}

/** The largest hip twist of a planted leg over [t0, t1]: on the grid, and at the exact start and end of each stance. */
export function hipTwist(stances: readonly Stance[], heading: (t: number) => number, t0: number, t1: number): Twist {
  const out: Twist = { angle: 0, t: t0 };
  for (const s of stances) {
    const from = Math.max(t0, s.hs);
    const to = Math.min(t1, s.to);
    if (from > to) continue;
    const see = (t: number) => {
      const a = Math.abs(wrap(heading(t) - s.footprint.yaw));
      if (a > out.angle) {
        out.angle = a;
        out.t = t;
      }
    };
    see(from);
    for (let k = Math.ceil(from / GRID_DT); k * GRID_DT <= to; k++) see(k * GRID_DT);
    see(to);
  }
  return out;
}

/** hipTwistMax (rad), and what the planner keeps to: a hair less, as it samples coarser than the final check. */
export const HIP_TWIST_MAX = PLAN_WALK.hipTwistMax * DEG;
export const HIP_TWIST_PLAN = (PLAN_WALK.hipTwistMax - 0.05) * DEG;

/** How long a heading keeps some of the rate it had when a new piece starts (s): normally, and where the hips are near their limit. */
const FOLLOW = 0.4;
export const FOLLOW_TIMES = [FOLLOW, FOLLOW / 2, FOLLOW / 4];

/** Hips that turn faster than this (rad/s) need longer than FOLLOW to stop without a jerk: over FOLLOW a rate loses 0.45 of itself in one frame at 30 fps. */
const FOLLOW_RATE = 60 * DEG;

/** How long a rate takes to fade when it is lost at the pace at which FOLLOW_RATE is lost over FOLLOW: a slow one is gone in less. */
export const fadeTime = (rate: number): number => (FOLLOW * Math.abs(rate)) / FOLLOW_RATE;

/** How long hips that turn at `rate` take to follow another heading: FOLLOW, a fast one longer. */
export const followTime = (rate: number): number => Math.max(FOLLOW, fadeTime(rate));

/** The times a fast turn is tried with before FOLLOW_TIMES (none for a slow one). */
export const slowerTimes = (rate: number): number[] => (followTime(rate) > FOLLOW ? [followTime(rate), 0.85 * followTime(rate)] : []);
