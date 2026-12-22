/**
 * The generated bodies of the cast (cast[].body), made and measured before anything is drawn.
 *
 * The locomotion plan of a character stands on the foot that was measured on its body (character measurements.ts), and the
 * validator, the shot keys, the sound and the renderers all read that plan. A body that no committed spec names has no
 * measured foot before its first run makes it: the spec was then checked on an estimated foot, and the measured one can
 * take a walk out of the rules. So the bodies are made here, after the checks that need no Blender and before the first
 * stage that draws, and the stage says whose foot was measured: the runner then checks the spec and the preflight again.
 *
 * The render stage prepares the characters of the run as before (`prepareCharacters`): it finds these bodies ready.
 */
import { castCharacter, cinematicFootSource } from '../../engines/character/index.js';
import { prepareCharacters } from '../character-production.js';
import type { RunContext } from '../run-context.js';

export interface BodiesOutcome {
  /** the cast members with a generated body */
  bodies: string[];
  /** those whose foot was measured in this stage: every plan made before it stood on an estimated foot */
  measured: string[];
}

export async function bodiesStage(ctx: RunContext, prepare: typeof prepareCharacters = prepareCharacters): Promise<BodiesOutcome> {
  const { spec, opts, log } = ctx;
  const bodies = spec.cast.filter((m) => m.body).map((m) => m.id);
  const feet = () => Object.fromEntries(bodies.map((id) => [id, cinematicFootSource(castCharacter(spec, id)!)]));
  const before = feet();
  // the bodies alone: the identity models are built in the render stage, for the shots that draw them
  await prepare(spec, { quality: opts.quality, only: opts.only, log, drawsModels: () => false, signal: ctx.signal });
  const after = feet();
  const measured = bodies.filter((id) => before[id] !== 'measured' && after[id] === 'measured');
  if (measured.length) log.info('the feet of generated bodies are measured: the spec and the preflight are checked again on them', { cast: measured });
  return { bodies, measured };
}

/** The stage's line in the run record. */
export function bodiesDetail(o: BodiesOutcome): string {
  return `${o.bodies.join(', ')} ready${o.measured.length ? `; measured now: ${o.measured.join(', ')} (validate and preflight ran again)` : ''}`;
}
