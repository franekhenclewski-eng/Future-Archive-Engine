/**
 * Legacy locomotion 1.0.0 (contact model 1), frozen: the root, heading and walk-cycle layer that the runtime
 * controller drew at the Part VI head 14056d1. Only the productions pinned in src/core/locomotion-pin.ts (ARCHIVE
 * 001-003, until the locomotion extension unpins them) are drawn with it; every other production draws the
 * contact-space locomotion plan 2.0.0 (character.ts, legs.ts).
 *
 * Frozen means: moved unchanged, edited only to keep it compiling. tests/locomotion-legacy-runtime.test.ts compares
 * every drawn frame of four ARCHIVE shots with hashes recorded at 14056d1, so any behaviour change fails there.
 *
 * Not here (deleted with contact models 2 and 3, which a pinned production cannot select): the stance lock
 * (footLock), the first-step lift, the settle (settleOf), the plant cache (stanceFeet, stepsCache) and the planted-feet
 * IK of runtime/contact.ts.
 */
import type { CharacterAction, CharacterPlacement } from '../../../core/schema.js';
import type { CharacterDef } from '../characters.js';
import type * as THREE from 'three';
import { evaluateLocomotion, angleLerp, headingTo, type LocomotionState } from '../locomotion.js';
import { clamp, smoothstep } from '../../../core/math.js';
import * as C from './clips.js';

/** Blend in and out of an action (s): the legacy controller's own copy (runtime/acting-pelvis.ts has the planner's). */
export const LEGACY_BLEND = 0.4;

export const legacyWeightOf = (a: CharacterAction, t: number) => {
  if (t < a.start) return 0;
  const inW = smoothstep(a.start, a.start + LEGACY_BLEND, t);
  const outW = a.end !== undefined ? 1 - smoothstep(a.end - LEGACY_BLEND, a.end, t) : 1;
  return inW * outW;
};

export interface LegacyGait {
  loco: LocomotionState;
  heading: number;
  /** how much the walk cycle owns the feet (0 = planted) */
  stepping: number;
  walk: { pose: C.Pose; phase: number } | null;
}

/**
 * The legacy gait of one character: facing (locomotion heading turned toward action targets, path corners averaged
 * over ±0.2 s) and the walk-cycle layer (walking, or stepping while turning in place).
 */
export function legacyGait(
  envId: string,
  placement: CharacterPlacement,
  castDef: CharacterDef,
  actions: readonly CharacterAction[],
  targetOf: (ref: unknown) => THREE.Vector3 | undefined,
  seed: number,
): (t: number) => LegacyGait {
  const weightOf = legacyWeightOf;
  /** Facing at time t: locomotion heading, turned toward action targets; smoothed over corners. */
  const facing = (t: number) => {
    const loco = evaluateLocomotion(envId, placement, t, castDef.gait);
    let heading = loco.heading;
    if (loco.walking) {
      // round path corners: average the travel direction over ±0.2 s
      let sx = 0;
      let sz = 0;
      for (const dt of [-0.2, -0.1, 0, 0.1, 0.2]) {
        const l = evaluateLocomotion(envId, placement, Math.max(0, t + dt), castDef.gait);
        sx += Math.sin(l.heading);
        sz += Math.cos(l.heading);
      }
      heading = Math.atan2(sx, sz);
    }
    for (const a of actions) {
      const w = weightOf(a, t);
      if (w <= 0 || a.clip === 'look' || a.clip === 'look-around' || a.clip === 'walk' || a.clip === 'sit') continue;
      const target = targetOf(a.target);
      if (target && !loco.walking) {
        const u = t - a.start;
        const turnTime = a.clip === 'turn' ? 1.1 : 0.8;
        heading = angleLerp(heading, headingTo([loco.position[0], 0, loco.position[2]], [target.x, 0, target.z]), w * smoothstep(0, turnTime, u));
      }
    }
    return { loco, heading };
  };

  /** Root motion and the locomotion layer at time t: walking, or stepping while turning in place. */
  const gaitAt = (t: number): LegacyGait => {
    const { loco, heading } = facing(t);
    const prev = facing(Math.max(0, t - 1 / 30)).heading;
    let dHeading = heading - prev;
    while (dHeading > Math.PI) dHeading -= Math.PI * 2;
    while (dHeading < -Math.PI) dHeading += Math.PI * 2;
    const turnRate = Math.abs(dHeading) * 30; // rad/s
    let stepping = 0; // how much the walk cycle owns the feet (0 = planted)
    let walk: { pose: C.Pose; phase: number } | null = null;
    if (loco.walking || loco.speed > 0) {
      stepping = clamp(loco.speed / 0.5);
      walk = { pose: C.walkClip(loco.phase, loco.speed, t, seed), phase: loco.phase };
    } else if (turnRate > 0.35) {
      stepping = clamp((turnRate - 0.35) / 1.5);
      walk = { pose: C.walkClip(Math.abs(heading) / 1.1, 0.35, t, seed), phase: Math.abs(heading) / 1.1 };
    }
    return { loco, heading, stepping, walk };
  };
  return gaitAt;
}

/** Legacy published contact: planted while not stepping (unless a clip frees the foot); while stepping, the flat-foot part of the walk cycle. */
export function legacyContact(g: LegacyGait, freed: { L: number; R: number }): { L: boolean; R: boolean } {
  const flatFoot = (ph: number) => {
    const x = ((ph % 1) + 1) % 1;
    return x >= 0.09 && x <= 0.42; // walkClip: foot flat between 0.15 and 0.7 of the stance (0–0.6 of the cycle)
  };
  return {
    L: g.stepping < 0.5 ? freed.L < 0.5 : !!g.walk && flatFoot(g.walk.phase),
    R: g.stepping < 0.5 ? freed.R < 0.5 : !!g.walk && flatFoot(g.walk.phase + 0.5),
  };
}
