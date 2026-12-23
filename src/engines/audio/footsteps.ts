/**
 * When the feet of a shot's characters strike the floor, for the footstep sounds of the mix (design D1, RC-29): the heel
 * strikes and turn scuffs of the shot's locomotion plan exactly (`footstepEvents`), so a step is heard on the frame the
 * drawn heel lands.
 * A running step says so: it is louder and shorter than a walking one (style.ts `mix.runStepDb`, `mix.runStepLength`).
 */
import type { ProductionSpec } from '../../core/schema.js';
import { mix as MIX } from '../../core/style.js';
import { footstepEvents, planShot } from '../character/index.js';
import type { StereoBuffer } from './buffer.js';
import { renderSfx } from './sfx.js';

/** One foot strike: its time from the start of the shot (s). */
export interface Footstep {
  t: number;
  /** the step belongs to a run (absent: to a walk or a turn) */
  gait?: 'run';
}

/** The foot strikes of each character of shot `shotIndex` within [0, `until`] seconds from the shot's start, in time order. */
export function shotFootsteps(spec: ProductionSpec, shotIndex: number, until: number): Record<string, Footstep[]> {
  const out: Record<string, Footstep[]> = {};
  for (const [cast, plan] of Object.entries(planShot(spec, shotIndex).plans))
    out[cast] = footstepEvents(plan)
      .filter((e) => e.t >= 0 && e.t <= until)
      .map((e) => ({ t: e.t, ...(e.gait ? { gait: e.gait } : {}) }));
  return out;
}

/** The sound of one step on the surface `id` of the library, and its level over that of the surface (dB). */
export function footstepSound(id: string, step: Footstep, seed: number): { buffer: StereoBuffer; gainDb: number } {
  const b = renderSfx(id, undefined, seed);
  if (step.gait !== 'run') return { buffer: b, gainDb: 0 };
  const length = b.duration * MIX.runStepLength;
  return { buffer: b.slice(0, length).fade(0, length / 3), gainDb: MIX.runStepDb };
}
