/**
 * Simulation runner: spec in, result out. Fixed steps (time.ts), sampling on the step grid, contact and event
 * recording, energy, cloth strain, checkpoints and resume. Solver-independent: it only uses the SolverAdapter
 * interface.
 */
import { performance } from 'node:perf_hooks';
import {
  parseWorld,
  PHYSICS_CONTRACT,
  type ClothSummary,
  type ContactEvent,
  type ContactPairSummary,
  type PhysicsWorldSpec,
  type Sample,
  type SimulationResult,
  type SoftSummary,
} from './contracts.js';
import { inputFingerprint, stateHash } from './fingerprint.js';
import type { SolverAdapter, SolverInstance } from './solver.js';
import { rapierAdapter } from './adapters/rapier.js';
import { planSteps, type StepPlan } from './time.js';
import { dot, type Vec3 } from './units.js';

export interface SimulateOptions {
  adapter?: SolverAdapter;
  /** take a snapshot after these steps (counted from t = 0) and hand it to `onCheckpoint` */
  checkpointSteps?: number[];
  onCheckpoint?: (step: number, snapshot: Uint8Array) => void;
  /** continue from a snapshot taken after `step`; samples and contact summaries before it are not in the result */
  resume?: { step: number; snapshot: Uint8Array };
}

export interface SimulationRun extends SimulationResult {
  resumedFromStep?: number;
}

/** largest structural strain of a cloth: max over edges of (length / rest − 1) */
export function maxStrain(positions: ArrayLike<number>, edges: Uint32Array, rest: Float32Array): number {
  let worst = 0;
  for (let e = 0; e < rest.length; e++) {
    const a = 3 * edges[2 * e];
    const b = 3 * edges[2 * e + 1];
    const l = Math.hypot(positions[a] - positions[b], positions[a + 1] - positions[b + 1], positions[a + 2] - positions[b + 2]);
    worst = Math.max(worst, l / rest[e] - 1);
  }
  return worst;
}

export async function simulate(input: unknown, opts: SimulateOptions = {}): Promise<SimulationRun> {
  const spec: PhysicsWorldSpec = parseWorld(input);
  const adapter = opts.adapter ?? rapierAdapter;
  const plan = planSteps(spec.time);
  const fingerprint = inputFingerprint(spec, adapter.identity);
  const t0 = performance.now();
  let inst: SolverInstance;
  let first = 1;
  if (opts.resume) {
    inst = await adapter.restore(spec, opts.resume.snapshot);
    first = opts.resume.step + 1;
  } else inst = await adapter.create(spec);
  let result: SimulationRun;
  try {
    result = run(spec, adapter, opts, plan, inst, first, fingerprint, t0);
  } catch (e) {
    // a failed run frees its world too (Jolt's heap is fixed: a leaked world holds about 20 MB of it); the run's own
    // error is the one reported
    try {
      inst.dispose();
    } catch {
      /* keep the run's error */
    }
    throw e;
  }
  inst.dispose();
  return result;
}

/** the steps, samples and result of a run on a created or restored instance (the caller disposes it) */
function run(spec: PhysicsWorldSpec, adapter: SolverAdapter, opts: SimulateOptions, plan: StepPlan, inst: SolverInstance, first: number, fingerprint: string, t0: number): SimulationRun {
  if (!opts.resume) for (let k = 1; k <= plan.warmupSteps; k++) inst.step(-spec.time.warmupS + k * plan.dt);
  const g = spec.gravity as Vec3;
  const samples: Sample[] = [];
  const pairs = new Map<string, ContactPairSummary>();
  const events: ContactEvent[] = [];
  const clothStrain = new Map<string, number[]>(spec.cloths.map((c) => [c.id, []]));
  const soft0 = new Map<string, { idx: number[]; y0: number }>();
  for (const s of spec.softBodies) {
    const p = inst.particles(s.id);
    let minY = Infinity;
    for (let i = 1; i < p.length; i += 3) minY = Math.min(minY, p[i]);
    const idx: number[] = [];
    for (let i = 0; i < p.length / 3; i++) if (p[3 * i + 1] < minY + 1e-6) idx.push(i);
    soft0.set(s.id, { idx, y0: minY });
  }
  const masses = inst.masses();
  const sampleAt = new Set(plan.sampleSteps);
  const checkpoints = new Set(opts.checkpointSteps ?? []);

  const takeSample = (step: number) => {
    const bodies = inst.bodies();
    const s: Sample = { t: step * plan.dt, bodies };
    if (spec.record.energy) {
      const rot = inst.rotationalEnergy();
      let ke = 0;
      let pe = 0;
      for (const [id, m] of Object.entries(masses)) {
        const b = bodies[id];
        ke += 0.5 * m * dot(b.v, b.v) + (rot[id] ?? 0);
        pe += -m * dot(g, b.p);
      }
      s.kinetic = ke;
      s.potential = pe;
    }
    samples.push(s);
    for (const c of spec.cloths) {
      const topo = inst.clothTopology(c.id);
      clothStrain.get(c.id)!.push(maxStrain(inst.particles(c.id), topo.edges, topo.rest));
    }
  };

  if (first === 1 && sampleAt.has(0)) takeSample(0);
  for (let step = first; step <= plan.steps; step++) {
    const t = step * plan.dt;
    inst.step(t);
    if (spec.record.contacts) {
      for (const c of inst.contacts()) {
        const key = `${c.a}\u0000${c.b}`;
        const p = pairs.get(key);
        if (!p) pairs.set(key, { a: c.a, b: c.b, first: t, last: t, maxPenetration: c.penetration, lastPenetration: c.penetration, maxImpulse: c.impulse, steps: 1 });
        else {
          p.last = t;
          p.maxPenetration = Math.max(p.maxPenetration, c.penetration);
          p.lastPenetration = c.penetration;
          p.maxImpulse = Math.max(p.maxImpulse, c.impulse);
          p.steps++;
        }
      }
      for (const e of inst.events()) events.push({ t, ...e });
    } else inst.events();
    if (sampleAt.has(step)) takeSample(step);
    if (checkpoints.has(step)) opts.onCheckpoint?.(step, inst.snapshot());
  }

  const state = inst.state();
  const cloths: ClothSummary[] = spec.cloths.map((c) => {
    const p = inst.particles(c.id);
    return { id: c.id, particles: p.length / 3, maxStrain: clothStrain.get(c.id)!, positions: spec.record.particles ? [...p] : undefined, hash: stateHash(p) };
  });
  const softBodies: SoftSummary[] = spec.softBodies.map((s) => {
    const p = inst.particles(s.id);
    const { idx, y0 } = soft0.get(s.id)!;
    const disp = idx.reduce((sum, i) => sum + p[3 * i + 1] - y0, 0) / idx.length;
    return { id: s.id, particles: p.length / 3, lowestLayerDisplacement: disp, positions: spec.record.particles ? [...p] : undefined, hash: stateHash(p) };
  });
  const wallMs = performance.now() - t0;
  const ran = plan.steps - first + 1 + (opts.resume ? 0 : plan.warmupSteps);
  const particles = cloths.reduce((s, c) => s + c.particles, 0) + softBodies.reduce((s, c) => s + c.particles, 0);
  const result: SimulationRun = {
    schema: PHYSICS_CONTRACT,
    id: spec.id,
    fingerprint,
    solver: { ...adapter.identity, settings: adapter.settings(spec) },
    time: { stepHz: spec.time.stepHz, substeps: spec.time.substeps, steps: plan.steps, warmupSteps: plan.warmupSteps, sampleHz: spec.time.sampleHz },
    samples,
    contacts: [...pairs.values()].sort((a, b) => a.a.localeCompare(b.a) || a.b.localeCompare(b.b)),
    events,
    cloths,
    softBodies,
    stateHash: stateHash(state),
    warnings: [
      ...inst.warnings,
      ...(plan.maxSampleOffset > 1e-9 ? [`samples are up to ${(plan.maxSampleOffset * 1000).toFixed(2)} ms off the requested times (step rate not a multiple of the sample rate)`] : []),
    ],
    perf: { wallMs: Math.round(wallMs), msPerStep: wallMs / Math.max(1, ran), realtimeFactor: (ran * plan.dt * 1000) / Math.max(wallMs, 1e-6), bodies: spec.bodies.length, particles },
    nonFinite: state.some((x) => !Number.isFinite(x)),
  };
  if (opts.resume) result.resumedFromStep = opts.resume.step;
  return result;
}
