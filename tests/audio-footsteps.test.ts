/**
 * Footstep audio from the locomotion plan (design D1, RC-29): every footstep is a heel strike (or turn scuff) of the plan,
 * at the time the drawn heel lands.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { footstepEvents, planShot } from '../src/engines/character/index.js';
import { mix } from '../src/core/style.js';
import { footstepSound, shotFootsteps } from '../src/engines/audio/footsteps.js';
import { loadArchive001 } from './helpers.js';

const testbed = (id: string): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(`testbeds/${id}/project.json`, 'utf8')));

describe('audio footsteps (RC-29)', () => {
  // the walk cycle that the drawing used to have its own steps from was 58 to 153 ms off the drawn heels
  it('a shot sounds a step at every heel strike of the plan, and only there', () => {
    for (const spec of [testbed('testbed-temporal-reference'), loadArchive001()]) {
      const i = spec.shots.findIndex((s) => s.audio.footsteps && s.characters.length > 0);
      expect(i, spec.id).toBeGreaterThanOrEqual(0);
      const until = buildTimeline(spec).shots[i].duration + buildTimeline(spec).shots[i].handle;
      const { plans } = planShot(spec, i);
      const steps = shotFootsteps(spec, i, until);
      expect(Object.keys(steps).sort()).toEqual(spec.shots[i].characters.map((c) => c.cast).sort());
      for (const ch of spec.shots[i].characters) {
        const strikes = footstepEvents(plans[ch.cast])
          .map((e) => e.t)
          .filter((t) => t >= 0 && t <= until);
        expect(strikes.length, `${spec.id} ${ch.cast}`).toBeGreaterThan(0);
        expect(steps[ch.cast]).toEqual(strikes.map((t) => ({ t })));
      }
    }
  });

  it('a running step is louder and shorter than a walking one, on the frame its heel lands', () => {
    const spec = testbed('testbed-locomotion-extended');
    const i = spec.shots.findIndex((s) => s.characters.some((c) => c.actions.some((a) => a.pace?.some((p) => p.gait === 'run'))));
    expect(i).toBeGreaterThanOrEqual(0);
    const cast = spec.shots[i].characters[0].cast;
    const steps = shotFootsteps(spec, i, spec.shots[i].duration)[cast];
    const plan = planShot(spec, i).plans[cast]!;
    const landings = plan.stances.filter((s) => s.kind === 'run').map((s) => s.hs);
    expect(landings.length).toBeGreaterThan(5);
    expect(steps.filter((s) => s.gait === 'run').map((s) => s.t)).toEqual(landings);
    expect(steps.some((s) => !s.gait)).toBe(true);
    for (const id of ['footstep-concrete', 'footstep-metal', 'footstep-tile']) {
      const walk = footstepSound(id, { t: 0 }, 7);
      const run = footstepSound(id, { t: 0, gait: 'run' }, 7);
      expect(walk.gainDb).toBe(0);
      expect(run.gainDb).toBe(mix.runStepDb);
      expect(run.buffer.duration / walk.buffer.duration).toBeCloseTo(mix.runStepLength, 2);
      // one blow: the same onset, and silence at its end instead of a cut
      expect(run.buffer.peak()).toBe(walk.buffer.peak());
      expect(Math.abs(run.buffer.L[run.buffer.length - 1])).toBeLessThan(1e-4);
    }
  });

  it('the mixer takes its footsteps from shotFootsteps (no second step model)', () => {
    const src = fs.readFileSync('src/engines/audio/mixer.ts', 'utf8');
    expect(src).toMatch(/shotFootsteps\(spec, i, ts\.duration \+ ts\.handle\)/);
  });
});
