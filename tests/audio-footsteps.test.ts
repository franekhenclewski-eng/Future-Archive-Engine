/**
 * Footstep audio from the locomotion plan (design D1, RC-29): in a shot planned by locomotion 2.0.0 every footstep is a
 * heel strike (or turn scuff) of the plan, at the time the drawn heel lands; a production pinned to legacy locomotion
 * 1.0.0 keeps the step times of the legacy walk cycle (`footstepTimes`), which drifted 58–153 ms from the plan.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { characters, footstepEvents, footstepTimes, planShot } from '../src/engines/character/index.js';
import { shotFootsteps } from '../src/engines/audio/footsteps.js';
import { loadArchive001 } from './helpers.js';

const testbed = (id: string): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(`testbeds/${id}/project.json`, 'utf8')));
const legacyTimes = (spec: ProductionSpec, i: number, cast: string, until: number) => {
  const shot = spec.shots[i];
  const ch = shot.characters.find((c) => c.cast === cast)!;
  return footstepTimes(shot.environment.template, ch, until, spec.format.fps, characters[spec.cast.find((m) => m.id === cast)!.character].gait);
};

describe('audio footsteps (RC-29)', () => {
  it('a planned shot sounds a step at every heel strike of the plan, and only there', () => {
    const spec = testbed('testbed-temporal-reference');
    const i = spec.shots.findIndex((s) => s.audio.footsteps && s.characters.length > 0);
    expect(i).toBeGreaterThanOrEqual(0);
    const until = buildTimeline(spec).shots[i].duration + buildTimeline(spec).shots[i].handle;
    const plans = planShot(spec, i);
    expect(plans.mode).toBe('plan');
    const steps = shotFootsteps(spec, i, until);
    for (const ch of spec.shots[i].characters) {
      const plan = plans.plans[ch.cast]!;
      const strikes = footstepEvents(plan)
        .map((e) => e.t)
        .filter((t) => t >= 0 && t <= until);
      expect(strikes.length, ch.cast).toBeGreaterThan(0);
      expect(steps[ch.cast]).toEqual(strikes);
      // the legacy walk-cycle times this replaced are not the plan's heel strikes
      const old = legacyTimes(spec, i, ch.cast, until);
      const off = old.map((t) => Math.min(...strikes.map((s) => Math.abs(s - t))));
      expect(Math.max(...off), `${ch.cast}: legacy footstepTimes vs plan heel strikes (s)`).toBeGreaterThan(0.02);
    }
  });

  it('a production pinned to legacy locomotion keeps the legacy step times', () => {
    const spec = loadArchive001();
    const i = spec.shots.findIndex((s) => s.audio.footsteps && s.characters.length > 0);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(planShot(spec, i).mode).toBe('legacy');
    const ts = buildTimeline(spec).shots[i];
    const steps = shotFootsteps(spec, i, ts.duration + ts.handle);
    for (const ch of spec.shots[i].characters) expect(steps[ch.cast]).toEqual(legacyTimes(spec, i, ch.cast, ts.duration + ts.handle));
  });

  it('the mixer takes its footsteps from shotFootsteps (no second step model)', () => {
    const src = fs.readFileSync('src/engines/audio/mixer.ts', 'utf8');
    expect(src).toMatch(/shotFootsteps\(spec, i, ts\.duration \+ ts\.handle\)/);
    expect(src).not.toMatch(/footstepTimes\(/);
  });
});
