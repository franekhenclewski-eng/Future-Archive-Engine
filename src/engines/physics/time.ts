/**
 * Time model: a fixed step, independent of the film frame rate and of wall-clock time.
 *
 * - The solver always advances by exactly `1 / stepHz` (never by a measured frame time), so a run is a pure
 *   function of its spec.
 * - Warm-up steps run before t = 0 and are not sampled.
 * - Samples are taken on the step grid: sample k is the state after the step whose end time is nearest to k /
 *   sampleHz. With the default 240 Hz step and 24 fps samples, every sample lands exactly on a step (10 steps per
 *   frame); other rates are allowed and report their largest sampling offset.
 */
export interface StepPlan {
  dt: number;
  warmupSteps: number;
  steps: number;
  /** step index (1-based, counted from t = 0) after which each sample is read */
  sampleSteps: number[];
  /** largest |sample time − step time| over the plan, s */
  maxSampleOffset: number;
}

export function planSteps(t: { stepHz: number; durationS: number; warmupS: number; sampleHz: number }): StepPlan {
  const dt = 1 / t.stepHz;
  const steps = Math.round(t.durationS * t.stepHz);
  const warmupSteps = Math.round(t.warmupS * t.stepHz);
  const n = Math.floor(t.durationS * t.sampleHz + 1e-9) + 1;
  const sampleSteps: number[] = [];
  let maxSampleOffset = 0;
  for (let k = 0; k < n; k++) {
    const ts = k / t.sampleHz;
    const s = Math.min(steps, Math.round(ts * t.stepHz));
    sampleSteps.push(s);
    maxSampleOffset = Math.max(maxSampleOffset, Math.abs(s * dt - ts));
  }
  return { dt, warmupSteps, steps, sampleSteps, maxSampleOffset };
}

/** steps per film frame and whether they divide evenly (they should, for a frame-exact result) */
export function stepsPerFrame(stepHz: number, fps: number): { steps: number; exact: boolean } {
  const s = stepHz / fps;
  return { steps: s, exact: Math.abs(s - Math.round(s)) < 1e-9 };
}

/** linear interpolation of a kinematic path at time t; rotation by normalised lerp on the shorter arc */
export function samplePath(
  path: Array<{ t: number; position: [number, number, number]; rotation: [number, number, number, number] }>,
  t: number,
): { position: [number, number, number]; rotation: [number, number, number, number] } {
  if (t <= path[0].t) return { position: path[0].position, rotation: path[0].rotation };
  const last = path[path.length - 1];
  if (t >= last.t) return { position: last.position, rotation: last.rotation };
  let i = 0;
  while (path[i + 1].t < t) i++;
  const a = path[i];
  const b = path[i + 1];
  const u = (t - a.t) / (b.t - a.t);
  const p: [number, number, number] = [0, 1, 2].map((k) => a.position[k] + (b.position[k] - a.position[k]) * u) as [number, number, number];
  const d = a.rotation[0] * b.rotation[0] + a.rotation[1] * b.rotation[1] + a.rotation[2] * b.rotation[2] + a.rotation[3] * b.rotation[3];
  const sb = d < 0 ? -1 : 1;
  const q = [0, 1, 2, 3].map((k) => a.rotation[k] + (sb * b.rotation[k] - a.rotation[k]) * u);
  const l = Math.hypot(...q);
  return { position: p, rotation: q.map((x) => x / l) as [number, number, number, number] };
}
