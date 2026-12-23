/**
 * Foot-contact samples of the drawn procedural rig in the node harness, taken by the code the browser runs (FAE.feet
 * v2, render/runtime/feet.ts). The metrics are computed by src/engines/character/contact-metrics.ts.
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

/** Change what is drawn of a posed rig (the skeleton stays as the controller left it): a defect the metrics must see. */
export type DrawnDefect = (rig: ReturnType<typeof buildShot>['rigs'][number], t: number) => void;

const undeformed = new WeakMap<THREE.Object3D, THREE.Matrix4>();
/** Move the boot meshes of one side by the world transform `m`, on top of where their joints put them. */
export function moveBoot(rig: ReturnType<typeof buildShot>['rigs'][number], side: 'L' | 'R', m: THREE.Matrix4): void {
  rig.root.updateMatrixWorld(true);
  rig.joints[`ankle${side}`].traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return;
    if (!undeformed.has(o)) undeformed.set(o, o.matrix.clone());
    const parent = o.parent!.matrixWorld;
    o.matrixAutoUpdate = false;
    o.matrix.copy(parent).invert().multiply(m).multiply(parent).multiply(undeformed.get(o)!);
  });
}

/**
 * Evaluate the harness characters at every frame of [from, until] (sequentially), re-evaluate every `freshEvery`-th
 * frame on a freshly built rig, and measure. `resample` re-evaluates on a fresh rig (subframe bisection).
 */
export function runRuntime(chars: HarnessCharacter[], o: HarnessOpts & { from?: number; until: number; freshEvery?: number; defect?: DrawnDefect }): RuntimeRun {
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
  const pose = (s: ReturnType<typeof buildShot>, t: number) => {
    s.step(t);
    if (o.defect) for (const rig of s.rigs) o.defect(rig, t);
  };
  for (let f = first; f <= last; f++) {
    pose(shot, f / fps);
    samples.push(...footSamplesOf(shot.rigs, f, f / fps, geometry));
  }
  const opts = { ...o, plans };
  const at = (t: number, frame: number) => {
    const s = buildShot(chars, opts);
    pose(s, t);
    return footSamplesOf(s.rigs, frame, t, geometry);
  };
  const fresh: FootContactSample[] = [];
  const every = o.freshEvery ?? 12;
  for (let f = first; f <= last; f += every) fresh.push(...at(f / fps, f));
  // subframe re-evaluation (discontinuity bisection) on one more rig: the controller is a pure function of t
  // (tests/character-purity.test.ts), so evaluating arbitrary times in any order gives the fresh result
  const probe = buildShot(chars, opts);
  const resample = (t: number) => {
    pose(probe, t);
    return footSamplesOf(probe.rigs, t * fps, t, geometry);
  };
  const floor = floorSampler(envId, o.seed);
  const schedules = Object.fromEntries(Object.entries(plans).map(([cast, p]) => [cast, contactSchedule(p)]));
  const report = measureFootContact({
    samples,
    fresh,
    schedules,
    floor: (x, z) => floor(x, z).y,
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
