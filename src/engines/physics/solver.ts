/**
 * Solver adapter interface. The simulation runner (simulate.ts) talks only to this interface; a solver library is
 * visible only inside its adapter (adapters/*.ts). Adding a solver = one adapter + its capability table; the
 * contract does not change.
 *
 * An adapter must not drop a spec feature silently: what it cannot honour exactly goes into `warnings`, and what
 * it cannot do at all is refused with an error before the first step.
 */
import type { BodySample, PhysicsWorldSpec } from './contracts.js';
import type { SolverIdentity } from './fingerprint.js';

export interface SolverCapabilities {
  rigidBodies: boolean;
  kinematicBodies: boolean;
  ccd: boolean;
  sensors: boolean;
  /** joint types available as constraints between free bodies */
  maximalJoints: Array<'fixed' | 'spherical' | 'revolute' | 'prismatic'>;
  /** joint types available in reduced (articulation) coordinates */
  reducedJoints: Array<'fixed' | 'spherical' | 'revolute' | 'prismatic'>;
  /** joint types whose [min, max] limits are enforced */
  jointLimits: Array<'revolute' | 'prismatic'>;
  /** joint types whose motors are honoured, per coordinate kind */
  motors: { maximal: Array<'spherical' | 'revolute' | 'prismatic'>; reduced: Array<'spherical' | 'revolute' | 'prismatic'> };
  cloth: boolean;
  softBodiesFem: boolean;
  /** exact save/restore of the whole world */
  snapshot: boolean;
  /** same result on every platform (not only on one machine) */
  crossPlatformDeterminism: boolean;
  contactManifolds: boolean;
}

export interface StepContact {
  a: string;
  b: string;
  /** deepest overlap at this step, m (positive = penetrating) */
  penetration: number;
  /** total normal impulse at this step, N·s */
  impulse: number;
}

export interface StepEvent {
  type: 'start' | 'stop';
  a: string;
  b: string;
  sensor: boolean;
}

export interface ClothTopology {
  /** structural edges (pairs of particle indices) and their rest lengths */
  edges: Uint32Array;
  rest: Float32Array;
}

export interface SolverInstance {
  readonly warnings: string[];
  /** advance one fixed step (all substeps); `t` is the time at the end of the step, for kinematic paths */
  step(t: number): void;
  bodies(): Record<string, BodySample>;
  /** contacts of the last step; only computed when asked (it costs a pass over the contact graph) */
  contacts(): StepContact[];
  /** start/stop events since the last call */
  events(): StepEvent[];
  /** masses of dynamic bodies, kg (for energy) */
  masses(): Record<string, number>;
  /** rotational kinetic energy of each dynamic body, J */
  rotationalEnergy(): Record<string, number>;
  particles(id: string): Float32Array;
  clothTopology(id: string): ClothTopology;
  /** exact numeric state for hashing: bodies in spec order, then particles */
  state(): number[];
  snapshot(): Uint8Array;
  dispose(): void;
}

export interface SolverAdapter {
  identity: SolverIdentity;
  capabilities: SolverCapabilities;
  /** settings recorded in results (the solver's own, after FAE's) */
  settings(spec: PhysicsWorldSpec): Record<string, number | string | boolean>;
  create(spec: PhysicsWorldSpec): Promise<SolverInstance>;
  /** rebuild an instance from `snapshot()` bytes of an instance created from the same spec */
  restore(spec: PhysicsWorldSpec, snapshot: Uint8Array): Promise<SolverInstance>;
  /**
   * everything in `spec` this adapter refuses before the first step, when it refuses more than its capability table
   * says (`unsupported`); `create` and `restore` throw on the same list
   */
  refusals?(spec: PhysicsWorldSpec): string[];
}

/** what `adapter` refuses in `spec` before the first step: its own list, or the capability refusals. Empty = it runs. */
export function refusalsOf(adapter: SolverAdapter, spec: PhysicsWorldSpec): string[] {
  return adapter.refusals ? adapter.refusals(spec) : unsupported(spec, adapter.capabilities);
}

/**
 * the solver and world a snapshot header names, for a restore that refuses it: "a rapier snapshot of a4-stack", or
 * "no solver in its header" (a header written before the solver was recorded, or not FAE's). Each adapter writes its
 * `identity.id` as `solver` into its snapshot header and restores only its own.
 */
export function snapshotOrigin(meta: unknown): string {
  const m = meta as { solver?: unknown; spec?: { id?: unknown } } | null | undefined;
  return typeof m?.solver === 'string' ? `a ${m.solver} snapshot of ${String(m.spec?.id)}` : 'no solver in its header';
}

/** spec features the adapter cannot do at all: an error before the first step */
export function unsupported(spec: PhysicsWorldSpec, c: SolverCapabilities): string[] {
  const out: string[] = [];
  for (const j of spec.joints) {
    const list = j.coordinates === 'reduced' ? c.reducedJoints : c.maximalJoints;
    if (!list.includes(j.type)) out.push(`${j.id}: ${j.type} joints in ${j.coordinates} coordinates are not supported`);
  }
  if (spec.cloths.length && !c.cloth) out.push('cloth is not supported');
  if (spec.softBodies.length && !c.softBodiesFem) out.push('FEM soft bodies are not supported');
  if (spec.bodies.some((b) => b.ccd) && !c.ccd) out.push('continuous collision detection is not supported');
  return out;
}

/** spec features the adapter honours only approximately: warnings recorded in the result */
export function approximations(spec: PhysicsWorldSpec, c: SolverCapabilities): string[] {
  const out: string[] = [];
  for (const j of spec.joints) {
    if (j.limits && (j.type === 'revolute' || j.type === 'prismatic') && !c.jointLimits.includes(j.type)) out.push(`${j.id}: limits of ${j.type} joints are not enforced`);
    if (j.motor && j.type !== 'fixed') {
      const list = j.coordinates === 'reduced' ? c.motors.reduced : c.motors.maximal;
      if (!list.includes(j.type)) out.push(`${j.id}: motors of ${j.type} joints in ${j.coordinates} coordinates are not applied`);
    }
  }
  return out;
}
