/**
 * When the feet of a shot's characters strike the floor, for the footstep sounds of the mix (design D1, RC-29): the heel
 * strikes and turn scuffs of the shot's locomotion plan exactly (`footstepEvents`), so a step is heard on the frame the
 * drawn heel lands; a production pinned to legacy locomotion 1.0.0 keeps the model-1 step times (`footstepTimes`).
 */
import type { ProductionSpec } from '../../core/schema.js';
import { characters, footstepEvents, footstepTimes, planShot } from '../character/index.js';

/** Footstep times of each character of shot `shotIndex`, in seconds from the shot's start, within [0, `until`]. */
export function shotFootsteps(spec: ProductionSpec, shotIndex: number, until: number): Record<string, number[]> {
  const shot = spec.shots[shotIndex];
  const plans = planShot(spec, shotIndex);
  const out: Record<string, number[]> = {};
  for (const ch of shot.characters) {
    const plan = plans.mode === 'plan' ? plans.plans[ch.cast] : undefined;
    if (plan)
      out[ch.cast] = footstepEvents(plan)
        .map((e) => e.t)
        .filter((t) => t >= 0 && t <= until);
    else {
      const def = characters[spec.cast.find((m) => m.id === ch.cast)!.character];
      out[ch.cast] = footstepTimes(shot.environment.template, ch, until, spec.format.fps, def.gait);
    }
  }
  return out;
}
