/**
 * Foot-contact samples of the drawn procedural rig in the node harness (the same quantities FAE.feet v2 reads in the
 * browser, render/runtime/feet.ts): the heel, ball and tip as bone-attached points of the drawn ankle and toe joints,
 * the lowest boot vertex of the foot and toe segments, the leg joints, the leg solve (target, miss) and the plan's
 * schedule fields. The metrics are computed by src/engines/character/contact-metrics.ts.
 */
import * as THREE from 'three';
import { contactSchedule, rootAt, type CharacterPlan, type V3 } from '../../src/engines/character/gait/index.js';
import { measureFootContact, type ContactReport, type FootContactSample } from '../../src/engines/character/contact-metrics.js';
import { floorSampler } from '../../src/engines/character/locomotion-shot.js';
import { footSamplesOf } from '../../src/engines/render/runtime/feet.js';
import { buildShot, type HarnessCharacter, type HarnessOpts } from './character-harness.js';

export { footSamplesOf };

export interface RuntimeRun {
  samples: FootContactSample[];
  fresh: FootContactSample[];
  report: ContactReport;
  plans: Record<string, CharacterPlan>;
}

/**
 * Evaluate the harness characters at every frame of [from, until] (sequentially), re-evaluate every `freshEvery`-th
 * frame on a freshly built rig, and measure. `resample` re-evaluates on a fresh rig (subframe bisection).
 */
export function runRuntime(chars: HarnessCharacter[], o: HarnessOpts & { from?: number; until: number; freshEvery?: number }): RuntimeRun {
  const fps = o.fps ?? 30;
  const envId = o.envId ?? 'lab-interior';
  // the plan covers every evaluated time, as in production (horizon = shot duration + handle ≥ the last frame)
  o = { ...o, horizon: o.horizon ?? o.until + 0.5 };
  const shot = buildShot(chars, o);
  const plans = (shot.ctx.payload as { locomotion: { plans: Record<string, CharacterPlan> } }).locomotion.plans;
  const samples: FootContactSample[] = [];
  const first = Math.round((o.from ?? 0) * fps);
  const last = Math.floor(o.until * fps + 1e-9);
  const geometry = Object.fromEntries(Object.entries(plans).map(([cast, p]) => [cast, p.drawers.procedural.foot]));
  for (let f = first; f <= last; f++) {
    shot.step(f / fps);
    samples.push(...footSamplesOf(shot.rigs, f, f / fps, geometry));
  }
  const opts = { ...o, plans };
  const at = (t: number, frame: number) => {
    const s = buildShot(chars, opts);
    s.step(t);
    return footSamplesOf(s.rigs, frame, t, geometry);
  };
  const fresh: FootContactSample[] = [];
  const every = o.freshEvery ?? 12;
  for (let f = first; f <= last; f += every) fresh.push(...at(f / fps, f));
  // subframe re-evaluation (discontinuity bisection) on one more rig: the controller is a pure function of t
  // (tests/character-purity.test.ts), so evaluating arbitrary times in any order gives the fresh result
  const probe = buildShot(chars, opts);
  const resample = (t: number) => {
    probe.step(t);
    return footSamplesOf(probe.rigs, t * fps, t, geometry);
  };
  const floor = floorSampler(envId);
  const schedules = Object.fromEntries(Object.entries(plans).map(([cast, p]) => [cast, contactSchedule(p)]));
  const report = measureFootContact({
    samples,
    fresh,
    schedules,
    floor: (x, z) => floor(x, z).y ?? 0,
    fps,
    resample,
  });
  return { samples, fresh, report, plans };
}

/** World position of a rig joint. */
export function worldOf(o: THREE.Object3D): V3 {
  const v = o.getWorldPosition(new THREE.Vector3());
  return [v.x, v.y, v.z];
}

export { rootAt };
