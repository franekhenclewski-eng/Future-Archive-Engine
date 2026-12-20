/**
 * Posture, separate from anatomy (internal Stage 2 Part III, global stage 3; docs/character-system/POSTURE_SYSTEM.md).
 *
 * Two different things are called posture here, and neither is part of the body:
 *   - the **habitual posture** of a character (`posture.habitual`: upright, neutral, relaxed, stooped): how the
 *     character usually holds the body. It is its own fingerprint layer (fingerprint.ts), so changing it changes no
 *     body, identity or appearance fingerprint, and no body is regenerated for it. Its joint offsets below are
 *     specified, not yet drawn by any renderer (global stage 4 applies them as a pose layer);
 *   - the **static postures** a generated body is posed in to be measured: the C10 deformation poses (body_gen.py
 *     C10_POSES) and the appearance stage's per-pose checks (APPEARANCE_POSES). These are built and measured.
 *
 * postureChecks() is the static validation: for a body's proportions (anthropometry.ts) it says, before anything is
 * rendered, whether the postures a shot asks for are physically possible for that body: sitting on a seat of a given
 * height with the feet on the floor (the same seatedLegs geometry both renderers use), raising the arms under a
 * ceiling, and what a habitual posture does to eye height. It never changes a proportion to make a posture fit: an
 * impossible combination is an error naming the reason.
 *
 * Pure: no THREE, no Blender.
 */
import { HIP_ABOVE_SEAT, seatedLegs, type LegChain } from '../posture.js';
import type { Proportions } from './anthropometry.js';

export const HABITUAL_POSTURES = ['upright', 'neutral', 'relaxed', 'stooped'] as const;
export type HabitualPosture = (typeof HABITUAL_POSTURES)[number];

/**
 * Joint offsets of a habitual posture from the neutral standing pose (degrees; + = flexion / forward). Engineering
 * estimates chosen to read clearly at documentary framing, not measured from a population; NOT applied by any renderer
 * yet. `thoracic` bends the upper spine, `neck` carries the head forward, `shoulders` protracts the shoulder girdle,
 * `pelvis` tilts the pelvis (− = posterior), `knees` flexes the knees.
 */
export const HABITUAL_OFFSETS: Record<HabitualPosture, { thoracic: number; neck: number; shoulders: number; pelvis: number; knees: number }> = {
  upright: { thoracic: -3, neck: -2, shoulders: -3, pelvis: 0, knees: 0 },
  neutral: { thoracic: 0, neck: 0, shoulders: 0, pelvis: 0, knees: 0 },
  relaxed: { thoracic: 6, neck: 5, shoulders: 5, pelvis: -2, knees: 2 },
  stooped: { thoracic: 18, neck: 14, shoulders: 10, pelvis: -5, knees: 5 },
};

/** Static postures that are built and measured, and where. */
export const STATIC_POSTURES = {
  neutral: { pose: 'P0', built: 'body_gen.py bind pose (A-pose)', measuredBy: 'C1 anthropometry, C4, C10 rest' },
  standing: { pose: 'stand', built: 'body_gen.py pose_stand (arms down, contrapposto)', measuredBy: 'C10, appearance per-pose clearance' },
  walking: { pose: 'walk', built: 'body_gen.py pose_walk (heel strike / toe-off)', measuredBy: 'C10, appearance per-pose clearance' },
  sitting: { pose: 'sit', built: 'body_gen.py pose_sit; posture.ts seatedLegs in both runtimes', measuredBy: 'C10, appearance per-pose clearance, postureChecks seat range' },
  reaching: { pose: 'reach', built: 'body_gen.py pose_reach (right arm forward)', measuredBy: 'C10, appearance per-pose clearance' },
  'arms-raised': { pose: 'overhead', built: 'body_gen.py pose_overhead (right arm up)', measuredBy: 'C10, appearance per-pose clearance, postureChecks overhead reach' },
} as const;
export type StaticPosture = keyof typeof STATIC_POSTURES;

/** A common chair seat (m); a shot's own seat height replaces it. */
export const STANDARD_SEAT = 0.45;

export interface PostureContext {
  /** seat height the shot uses (m) */
  seatHeight?: number;
  /** ceiling or clearance above the floor (m), for raised arms */
  ceiling?: number;
  habitual?: HabitualPosture | null;
}

export interface PostureCheck {
  posture: StaticPosture | HabitualPosture;
  severity: 'error' | 'info';
  message: string;
  value?: number;
}

export function legChain(p: Proportions): LegChain {
  return { hipHeight: p.heights.hip, thigh: p.segments.thigh, shin: p.segments.shin, ankleHeight: p.heights.ankle };
}

/** Seat heights (m, 1 cm steps) this body can sit on with both feet flat on the floor and no squat. */
export function seatRange(p: Proportions): { min: number; max: number } | null {
  const ok: number[] = [];
  for (let cm = 15; cm <= 120; cm++) if (!seatedLegs(legChain(p), cm / 100, p.height).problem) ok.push(cm / 100);
  return ok.length ? { min: ok[0]!, max: ok[ok.length - 1]! } : null;
}

/** Fingertip height with the arm straight up (m), standing: shoulder joint + arm + hand. */
export function overheadReach(p: Proportions): number {
  return Math.round((p.heights.shoulder + p.segments.upperArm + p.segments.forearm + p.segments.hand) * 1000) / 1000;
}

/**
 * Eye height with a habitual posture (m): the thoracic bend lowers everything above the mid-back and the neck carries
 * the head forward and down. A first-order estimate (rigid segments about one joint each), for staging eyelines.
 */
export function habitualEyeHeight(p: Proportions, habitual: HabitualPosture): number {
  const o = HABITUAL_OFFSETS[habitual];
  const rad = (d: number) => (d * Math.PI) / 180;
  const mid = (p.heights.hip + p.heights.shoulder) / 2;
  const upper = p.heights.eye - mid; // mid-back to eye
  const head = p.heights.eye - p.heights.shoulder; // shoulder to eye
  const knee = p.segments.shin * (1 - Math.cos(rad(o.knees))) + p.segments.thigh * (1 - Math.cos(rad(o.knees)));
  const drop = upper * (1 - Math.cos(rad(o.thoracic))) + head * (1 - Math.cos(rad(o.neck))) + knee;
  return Math.round((p.heights.eye - drop) * 1000) / 1000;
}

/** Static posture validation for a body: which postures it can take in this context, and why not. */
export function postureChecks(p: Proportions, ctx: PostureContext = {}): PostureCheck[] {
  const out: PostureCheck[] = [];
  const seat = ctx.seatHeight ?? STANDARD_SEAT;
  const legs = seatedLegs(legChain(p), seat, p.height);
  const range = seatRange(p);
  const rangeText = range ? `this body sits on ${range.min.toFixed(2)}–${range.max.toFixed(2)} m` : 'no seat height works for this body';
  if (legs.problem) out.push({ posture: 'sitting', severity: 'error', message: `unsupported: ${legs.problem} (${rangeText})`, value: seat });
  else
    out.push({
      posture: 'sitting',
      severity: 'info',
      message: `seat ${seat.toFixed(2)} m: hip ${(seat + HIP_ABOVE_SEAT * p.height).toFixed(3)} m, knee bend ${((legs.kneeFlex * 180) / Math.PI).toFixed(0)}° (${rangeText})`,
      value: seat,
    });
  const reach = overheadReach(p);
  if (ctx.ceiling !== undefined && reach > ctx.ceiling)
    out.push({ posture: 'arms-raised', severity: 'error', message: `unsupported: raised hand reaches ${reach.toFixed(2)} m, above the ${ctx.ceiling.toFixed(2)} m ceiling`, value: reach });
  else out.push({ posture: 'arms-raised', severity: 'info', message: `raised hand reaches ${reach.toFixed(2)} m`, value: reach });
  if (ctx.habitual) {
    const eye = habitualEyeHeight(p, ctx.habitual);
    out.push({
      posture: ctx.habitual,
      severity: 'info',
      message: `habitual ${ctx.habitual}: eye height ≈ ${eye.toFixed(3)} m (standing anatomy ${p.heights.eye.toFixed(3)} m; estimate, not drawn yet)`,
      value: eye,
    });
  }
  return out;
}
