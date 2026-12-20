// Stage III Part VI (global stage 4), Section 6.3: controlled benchmarks, Jolt (the optional adapter) against Rapier
// (FAE's default, the deterministic-compat build). Every scenario is a FAE PhysicsWorldSpec run by FAE's own
// `simulate()` with each SolverAdapter, so both engines get the same spec: timestep, substeps, gravity, iterations,
// materials and the FAE friction/restitution rule (docs/physics/JOLT_ADAPTER.md, "Mapping"). Nothing here talks to
// either engine directly except the WebAssembly memory probe and the module load timing.
//
//   npx tsx scripts/physics-audit/jolt-vs-rapier.ts --write docs/physics/benchmarks/jolt-vs-rapier.json
//
// About 10 minutes on 4 vCPUs. On a machine shared with other heavy jobs (renders), run it under a lock that keeps
// them out, for example `flock <lock file> npx tsx scripts/physics-audit/jolt-vs-rapier.ts --write ...`; the uptime
// and load average are recorded at the start, before every timing block and at the end either way.
//
// Options:
//   --write <file>    write the JSON record (schema fae.physics.solver-comparison/1); without it, print the table only
//   --runs <n>        timing runs per scenario and solver (default 5; interleaved Rapier, Jolt, Rapier, ...)
//   --cycles <n>      create → run → dispose cycles of S8 (default 200)
//   --only <id,...>   run only these variants (ids below); S8 runs only when `s8` is named or --only is absent
//   --no-children     skip the fresh-process runs (memory per world, cross-process hash, corrupt-snapshot recovery)
//   --table <json>    print the Markdown results table of a written record and exit
// Internal: --child <variant> <solver>, --child-recovery <solver> (one fresh process per measurement).
//
// What each number means is next to it in the JSON (`measures[].note`); the timing statistic is the median and the
// minimum of `simulate()` wall time and of FAE's own ms/step (world build + steps, divided by the steps).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import {
  JOLT_CAPABILITIES,
  RAPIER_CAPABILITIES,
  SCENARIOS,
  STANDARD_GRAVITY,
  joltAdapter,
  loadJolt,
  loadRapier,
  parseWorld,
  physicalQc,
  qcSummary,
  quatConj,
  quatMul,
  rapierAdapter,
  refusalsOf,
  rotate,
  simulate,
  sub,
  type ContactPairSummary,
  type PhysicsWorldInput,
  type QcOptions,
  type Quat,
  type Sample,
  type SimulationRun,
  type SolverAdapter,
  type SolverInstance,
  type Vec3,
} from '../../src/engines/physics/index.js';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '../..');
const SCHEMA = 'fae.physics.solver-comparison/1';
const COMMAND = 'npx tsx scripts/physics-audit/jolt-vs-rapier.ts --write docs/physics/benchmarks/jolt-vs-rapier.json';

/* ---------------- WebAssembly memory probe (installed before either solver module is instantiated) ---------------- */

type SolverName = 'rapier' | 'jolt';
const SOLVERS: SolverName[] = ['rapier', 'jolt'];
const ADAPTERS: Record<SolverName, SolverAdapter> = { rapier: rapierAdapter, jolt: joltAdapter };

/** linear memories of each solver's WebAssembly instance, recognised by the module that instantiates them */
const wasmMemories: Record<SolverName, WebAssembly.Memory[]> = { rapier: [], jolt: [] };
const originalInstantiate = WebAssembly.instantiate.bind(WebAssembly) as (...a: unknown[]) => Promise<unknown>;
(WebAssembly as unknown as { instantiate: unknown }).instantiate = async (...args: unknown[]) => {
  const stack = new Error().stack ?? '';
  const out = await originalInstantiate(...args);
  const inst = ((out as { instance?: WebAssembly.Instance }).instance ?? out) as WebAssembly.Instance;
  // Node's own fetch instantiates a small module (llhttp) while Rapier loads: it is neither solver's
  const owner: SolverName | undefined = /undici/.test(stack) ? undefined : /@dimforge[\\/]rapier3d/.test(stack) ? 'rapier' : /node_modules[\\/]jolt-physics[\\/]/.test(stack) ? 'jolt' : undefined;
  if (owner) for (const x of Object.values(inst.exports)) if (x instanceof WebAssembly.Memory) wasmMemories[owner].push(x);
  return out;
};

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc') as () => void;

type JoltModule = Awaited<ReturnType<typeof loadJolt>>;
let jolt: JoltModule | undefined;

interface MemSample {
  rss: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
  /** size of each solver's WebAssembly linear memory (it grows and never shrinks) */
  wasmRapier: number;
  wasmJolt: number;
  /** bytes in use inside Jolt's fixed heap (its size minus its free memory); Rapier's allocator reports no such figure */
  joltHeapUsed: number | null;
}

function memory(): MemSample {
  const m = process.memoryUsage();
  const size = (a: WebAssembly.Memory[]) => a.reduce((s, x) => s + x.buffer.byteLength, 0);
  return {
    rss: m.rss,
    heapUsed: m.heapUsed,
    external: m.external,
    arrayBuffers: m.arrayBuffers,
    wasmRapier: size(wasmMemories.rapier),
    wasmJolt: size(wasmMemories.jolt),
    joltHeapUsed: jolt ? jolt.HEAPU8.length - jolt.JoltInterface.prototype.sGetFreeMemory() : null,
  };
}

/** the same adapter, reporting memory right after the world is built and right before it is freed */
function probed(a: SolverAdapter, rec: { created?: MemSample; beforeDispose?: MemSample }): SolverAdapter {
  const wrap = (inst: SolverInstance): SolverInstance => {
    gc();
    rec.created = memory();
    return {
      get warnings() {
        return inst.warnings;
      },
      step: (t) => inst.step(t),
      bodies: () => inst.bodies(),
      contacts: () => inst.contacts(),
      events: () => inst.events(),
      masses: () => inst.masses(),
      rotationalEnergy: () => inst.rotationalEnergy(),
      particles: (id) => inst.particles(id),
      clothTopology: (id) => inst.clothTopology(id),
      state: () => inst.state(),
      snapshot: () => inst.snapshot(),
      dispose: () => {
        gc();
        rec.beforeDispose = memory();
        inst.dispose();
      },
    };
  };
  return {
    identity: a.identity,
    capabilities: a.capabilities,
    settings: (s) => a.settings(s),
    refusals: a.refusals ? (s) => a.refusals!(s) : undefined,
    create: async (s) => wrap(await a.create(s)),
    restore: async (s, b) => wrap(await a.restore(s, b)),
  };
}

/* ---------------- geometry and statistics (engine-independent measurements from the sampled poses) ---------------- */

const G = STANDARD_GRAVITY;
const SIGNS = [-1, 1];
const mm = (m: number) => m * 1000;
const deg = (r: number) => (r * 180) / Math.PI;
const maxOf = (a: number[]) => a.reduce((m, x) => Math.max(m, x), -Infinity);
const minOf = (a: number[]) => a.reduce((m, x) => Math.min(m, x), Infinity);
const rms = (a: number[]) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / Math.max(1, a.length));
const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  const n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
};
const percentile = (a: number[], p: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
/** rotation angle of a unit quaternion */
const angleOf = (q: Quat) => 2 * Math.acos(Math.min(1, Math.abs(q[3])));
/** rotation about +Y of a quaternion that turns about +Y only */
const yawOf = (q: Quat) => 2 * Math.atan2(q[1], q[3]);
const speed = (b: { v: Vec3 }) => Math.hypot(...b.v);
const spin = (b: { w: Vec3 }) => Math.hypot(...b.w);
const energy = (s: Sample) => (s.kinetic ?? NaN) + (s.potential ?? NaN);
const last = (r: SimulationRun) => r.samples[r.samples.length - 1];
const pair = (r: SimulationRun, a: string, b: string): ContactPairSummary | undefined => r.contacts.find((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a));

/** the eight corners of a box (centre c, rotation q, half extents h) */
function corners(c: Vec3, q: Quat, h: Vec3): Vec3[] {
  const out: Vec3[] = [];
  for (const sx of SIGNS) for (const sy of SIGNS) for (const sz of SIGNS) out.push(add3(c, rotate(q, [sx * h[0], sy * h[1], sz * h[2]])));
  return out;
}
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const minCornerY = (c: Vec3, q: Quat, h: Vec3) => minOf(corners(c, q, h).map((p) => p[1]));

/** signed distance from a point to a box (negative inside) */
function sdBox(p: Vec3, c: Vec3, q: Quat, h: Vec3): number {
  const l = rotate(quatConj(q), sub(p, c));
  const d = [Math.abs(l[0]) - h[0], Math.abs(l[1]) - h[1], Math.abs(l[2]) - h[2]];
  return Math.hypot(Math.max(d[0], 0), Math.max(d[1], 0), Math.max(d[2], 0)) + Math.min(Math.max(d[0], d[1], d[2]), 0);
}

/** smallest signed distance from a segment to a box: convex along the segment, so a ternary search finds it */
function segmentToBox(a: Vec3, b: Vec3, c: Vec3, q: Quat, h: Vec3): number {
  const at = (t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 80; k++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (sdBox(at(m1), c, q, h) <= sdBox(at(m2), c, q, h)) hi = m2;
    else lo = m1;
  }
  return Math.min(sdBox(at((lo + hi) / 2), c, q, h), sdBox(a, c, q, h), sdBox(b, c, q, h));
}

/**
 * overlap depth of two boxes by the separating-axis test (the 3 + 3 face normals and the 9 edge cross products):
 * the smallest overlap over the axes, > 0 = they overlap by that much, ≤ 0 = they are apart. A geometric check of the
 * penetration the engines report, from the sampled poses only.
 */
function boxOverlap(ca: Vec3, qa: Quat, ha: Vec3, cb: Vec3, qb: Quat, hb: Vec3): number {
  const unit: Vec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const A = unit.map((u) => rotate(qa, u));
  const B = unit.map((u) => rotate(qb, u));
  const dot = (x: Vec3, y: Vec3) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const cross = (x: Vec3, y: Vec3): Vec3 => [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  const d = sub(cb, ca);
  const axes: Vec3[] = [...A, ...B];
  for (const a of A)
    for (const b of B) {
      const c = cross(a, b);
      const n = Math.hypot(...c);
      if (n > 1e-6) axes.push([c[0] / n, c[1] / n, c[2] / n]);
    }
  let best = Infinity;
  for (const L of axes) {
    const ra = ha[0] * Math.abs(dot(A[0], L)) + ha[1] * Math.abs(dot(A[1], L)) + ha[2] * Math.abs(dot(A[2], L));
    const rb = hb[0] * Math.abs(dot(B[0], L)) + hb[1] * Math.abs(dot(B[1], L)) + hb[2] * Math.abs(dot(B[2], L));
    best = Math.min(best, ra + rb - Math.abs(dot(d, L)));
  }
  return best;
}

/** angle between world up and the box axis closest to it: 0 when a box rests flat on any face */
function offFace(q: Quat): number {
  let best = Infinity;
  for (const ax of [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ] as Vec3[])
    best = Math.min(best, Math.acos(Math.min(1, Math.abs(rotate(q, ax)[1]))));
  return best;
}

/** semi-implicit Euler free fall after n steps of dt: y0 − g dt² n(n+1)/2 (scenes.mjs eulerFall, FAE's gravity) */
const eulerFall = (y0: number, n: number, dt: number) => y0 - (G * dt * dt * n * (n + 1)) / 2;

/* ---------------- scenarios ---------------- */

type ScenarioKey = 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8' | 'S9';
const SCENARIO_TITLES: Record<ScenarioKey, string> = {
  S1: 'Static collision',
  S2: 'Moving rigid bodies',
  S3: 'Character interacting with props',
  S4: 'Object pickup and placement',
  S5: 'Object collision with environment',
  S6: 'Simple articulated interactions',
  S7: 'Multiple interacting objects',
  S8: 'Repeated simulation and reset',
  S9: 'Deterministic replay',
};

type Scalar = number | boolean | string | null;
interface Value {
  name: string;
  unit: string;
  value: Scalar;
  expected?: number | string | boolean;
  note?: string;
}
const val = (name: string, unit: string, value: Scalar, expected?: number | string | boolean, note?: string): Value => ({ name, unit, value, expected, note });

interface Variant {
  id: string;
  scenario: ScenarioKey;
  what: string;
  spec: PhysicsWorldInput;
  measure: (r: SimulationRun) => Value[];
  qc?: QcOptions;
  /** checkpoint times of the replay check, s (default: a quarter, a half and three quarters of the run) */
  checkpointsS?: number[];
  /** a sweep member: one quality run per solver, no timing, memory or replay runs */
  light?: boolean;
  /** also run once with contact recording on: engine-reported penetration and the cost of FAE's contact pass */
  contactsRun?: boolean;
}

type BodyInput = NonNullable<PhysicsWorldInput['bodies']>[number];
const ground = (): BodyInput => ({
  id: 'ground',
  motion: 'fixed',
  position: [0, -0.5, 0],
  colliders: [{ shape: { type: 'box', halfExtents: [20, 0.5, 20] }, material: 'concrete', layer: 'environment' }],
});
const cube = (id: string, position: Vec3, half: number, material: string, extra: Partial<BodyInput> = {}): BodyInput => ({
  id,
  motion: 'dynamic',
  position,
  colliders: [{ shape: { type: 'box', halfExtents: [half, half, half] }, material }],
  ...extra,
});
const fromFae = (id: string) => {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`no FAE scenario ${id}`);
  return s;
};

const VARIANTS: Variant[] = [];

/* S1 static collision */
VARIANTS.push({
  id: 's1a-box-rest',
  scenario: 'S1',
  what: 'One 0.2 m concrete cube placed exactly on a concrete floor, 5 s, sampled every step: settle, drift, jitter, penetration (ideal: all 0).',
  spec: { id: 's1a-box-rest', time: { durationS: 5, sampleHz: 240 }, bodies: [ground(), cube('box', [0, 0.1, 0], 0.1, 'concrete')] },
  qc: { expectRest: ['box'] },
  measure: (r) => {
    const h: Vec3 = [0.1, 0.1, 0.1];
    const b = last(r).bodies.box;
    const late = r.samples.filter((s) => s.t >= 1).map((s) => speed(s.bodies.box));
    const c = pair(r, 'box', 'ground');
    return [
      val('settle into the floor at 5 s', 'mm', mm(0.1 - b.p[1]), 0),
      val('largest floor penetration over the run (lowest corner, geometric)', 'mm', mm(maxOf(r.samples.map((s) => -minCornerY(s.bodies.box.p, s.bodies.box.q, h)))), 0),
      val('horizontal drift at 5 s', 'mm', mm(Math.hypot(b.p[0], b.p[2])), 0),
      val('tilt at 5 s', 'deg', deg(angleOf(b.q)), 0),
      val('jitter: largest speed after 1 s', 'mm/s', mm(maxOf(late)), 0),
      val('jitter: RMS speed after 1 s', 'mm/s', mm(rms(late)), 0),
      val(
        'engine-reported resting penetration (last contact step)',
        'mm',
        c ? mm(c.lastPenetration) : null,
        undefined,
        "each engine's own contact depth (Rapier: −contact distance; Jolt: manifold depth)",
      ),
    ];
  },
});
VARIANTS.push({
  id: 's1b-stack-10',
  scenario: 'S1',
  what: 'Ten 0.2 m concrete cubes stacked exactly (FAE scenario a4 with 10 s instead of 5, sampled every step; 8 iterations as a4).',
  spec: {
    id: 's1b-stack-10',
    time: { durationS: 10, sampleHz: 240 },
    solver: { iterations: 8, contactHz: 120 },
    bodies: [ground(), ...Array.from({ length: 10 }, (_, i) => cube(`box${i}`, [0, 0.1 + 0.2 * i, 0], 0.1, 'concrete'))],
  },
  qc: { expectRest: Array.from({ length: 10 }, (_, i) => `box${i}`) },
  checkpointsS: [2.5, 5, 7.5],
  measure: (r) => {
    const ids = Array.from({ length: 10 }, (_, i) => `box${i}`);
    const overlap = (s: Sample) => Math.max(0.1 - s.bodies.box0.p[1], ...ids.slice(1).map((id, i) => 0.2 - (s.bodies[id].p[1] - s.bodies[ids[i]].p[1])));
    const end = last(r).bodies;
    const late = r.samples.filter((s) => s.t >= 5).flatMap((s) => ids.map((id) => speed(s.bodies[id])));
    return [
      val('top cube drop at 10 s', 'mm', mm(1.9 - end.box9.p[1]), 0),
      val('largest horizontal drift at 10 s', 'mm', mm(maxOf(ids.map((id) => Math.hypot(end[id].p[0], end[id].p[2])))), 0),
      val('largest overlap of one contact level at 10 s (geometric)', 'mm', mm(overlap(last(r))), 0),
      val('largest overlap of one contact level over the run (geometric)', 'mm', mm(maxOf(r.samples.map(overlap))), 0),
      val('jitter: largest speed after 5 s', 'mm/s', mm(maxOf(late)), 0),
      val('jitter: RMS speed after 5 s', 'mm/s', mm(rms(late)), 0),
      val('total energy change (kinetic + potential)', 'J', energy(last(r)) - energy(r.samples[0]), 0, 'negative = the stack sank (m·g·settle)'),
    ];
  },
});

/* S2 moving rigid bodies */
VARIANTS.push({
  id: 's2a-free-fall',
  scenario: 'S2',
  what: 'Steel sphere (r 0.1 m) released at 10 m, 1 s, no drag, sampled every step: against the parabola and against the exact semi-implicit Euler answer.',
  spec: {
    id: 's2a-free-fall',
    time: { durationS: 1, sampleHz: 240 },
    record: { contacts: false },
    bodies: [{ id: 'ball', motion: 'dynamic', position: [0, 10, 0], colliders: [{ shape: { type: 'sphere', radius: 0.1 }, material: 'steel' }] }],
  },
  measure: (r) => {
    const b = last(r).bodies.ball;
    const e0 = energy(r.samples[0]);
    return [
      val('height error vs analytic y0 − g t²/2', 'mm', mm(b.p[1] - (10 - G / 2)), 0, 'first-order integrators lag the parabola by ≈ g·dt·t/2 = 20 mm'),
      val('height error vs semi-implicit Euler y0 − g dt² n(n+1)/2', 'mm', mm(b.p[1] - eulerFall(10, 240, 1 / 240)), 0),
      val('speed error vs g·t', 'mm/s', mm(-b.v[1] - G), 0),
      val('largest energy drift |E − E0| / E0', '%', (100 * maxOf(r.samples.map((s) => Math.abs(energy(s) - e0)))) / e0, 0),
    ];
  },
});
VARIANTS.push({
  id: 's2b-incline',
  scenario: 'S2',
  what: 'FAE scenario a2: cube on a 30° concrete plane. Concrete (μ 0.6 > tan 30°) must hold; polycarbonate (pair μ 0.475) slides; μ is recovered from s = a t²/2.',
  spec: { ...(fromFae('a2-incline-friction').spec as PhysicsWorldInput), id: 's2b-incline', time: { durationS: 1, sampleHz: 240 } },
  measure: (r) => {
    const th = Math.PI / 6;
    const s0 = r.samples[0].bodies;
    const s1 = last(r).bodies;
    const d = (id: string) => Math.hypot(s1[id].p[0] - s0[id].p[0], s1[id].p[1] - s0[id].p[1]);
    const mu = (0.35 + 0.6) / 2;
    const a = G * (Math.sin(th) - mu * Math.cos(th));
    const s = d('slides');
    return [
      val('static cube displacement', 'mm', mm(d('stays')), 0, 'μ 0.6 > tan 30° = 0.577: must hold'),
      val('effective friction of the sliding cube', '', (G * Math.sin(th) - 2 * s) / (G * Math.cos(th)), mu, 'pair μ = mean of 0.35 and 0.6'),
      val('sliding distance error vs a t²/2', '%', 100 * (s / (0.5 * a) - 1), 0, 'a = g(sin θ − μ cos θ) is a small difference: 1 % in μ is ≈ 9 % in distance'),
      val('sliding cube: lateral drift', 'mm', mm(Math.abs(s1.slides.p[2] - s0.slides.p[2])), 0),
      val('sliding cube: rotation off the plane', 'deg', deg(angleOf(quatMul(quatConj(s0.slides.q), s1.slides.q))), 0),
    ];
  },
});
VARIANTS.push({
  id: 's2c-bounce',
  scenario: 'S2',
  what: 'Rubber sphere (e 0.7; pair e = max(0.7, 0.2)) dropped from 1 m onto concrete, sampled every step: impact time, rebound ratio, first two apexes (e²h, e⁴h).',
  spec: {
    id: 's2c-bounce',
    time: { durationS: 2.5, sampleHz: 240 },
    bodies: [ground(), { id: 'ball', motion: 'dynamic', position: [0, 1.1, 0], colliders: [{ shape: { type: 'sphere', radius: 0.1 }, material: 'rubber' }] }],
  },
  measure: (r) => {
    const vy = r.samples.map((s) => s.bodies.ball.v[1]);
    const rev: number[] = [];
    for (let i = 1; i < vy.length; i++) if (vy[i - 1] < 0 && vy[i] > 0) rev.push(i);
    const apex = (k: number) => (rev[k] !== undefined ? maxOf(r.samples.slice(rev[k], rev[k + 1] ?? r.samples.length).map((s) => s.bodies.ball.p[1] - 0.1)) : NaN);
    const vIn = rev.length ? -minOf(vy.slice(0, rev[0])) : NaN;
    return [
      val('first impact time', 's', rev.length ? r.samples[rev[0]].t : null, Math.sqrt(2 / G), 'the step in which the velocity turns upward'),
      val('rebound speed ratio at the first impact', '', rev.length ? vy[rev[0]] / vIn : null, 0.7, 'includes up to one step of gravity after the impact (≈ 1 %)'),
      val('first apex', 'm', apex(0), 0.49),
      val('second apex', 'm', apex(1), 0.2401),
    ];
  },
});

/* S3 character and props */
const CRATES: Array<[number, number]> = [
  [0.6, 0],
  [1.6, 0.3],
  [2.6, -0.3],
  [3.6, 0.15],
  [4.6, -0.45],
];
VARIANTS.push({
  id: 's3-character-props',
  scenario: 'S3',
  what: 'Kinematic capsule character (r 0.3, 1.8 m) walking 7 m at 1.4 m/s through five 0.4 m, 8 kg polycarbonate crates (some off-centre), 7 s, sampled every step.',
  spec: {
    id: 's3-character-props',
    time: { durationS: 7, sampleHz: 240 },
    bodies: [
      ground(),
      {
        id: 'character',
        motion: 'kinematic',
        position: [-1, 0.92, 0],
        path: [
          { t: 0, position: [-1, 0.92, 0] },
          { t: 5, position: [6, 0.92, 0] },
        ],
        colliders: [{ shape: { type: 'capsule', halfHeight: 0.6, radius: 0.3 }, material: 'soft-tissue-contact', layer: 'character' }],
      },
      ...CRATES.map(([x, z], k): BodyInput => ({
        id: `crate${k}`,
        motion: 'dynamic',
        position: [x, 0.2, z],
        massKg: 8,
        colliders: [{ shape: { type: 'box', halfExtents: [0.2, 0.2, 0.2] }, material: 'polycarbonate', layer: 'prop' }],
      })),
    ],
  },
  measure: (r) => {
    const h: Vec3 = [0.2, 0.2, 0.2];
    const ids = CRATES.map((_, k) => `crate${k}`);
    const capsulePen = (s: Sample) => {
      const c = s.bodies.character.p;
      return maxOf(ids.map((id) => 0.3 - segmentToBox([c[0], c[1] - 0.6, c[2]], [c[0], c[1] + 0.6, c[2]], s.bodies[id].p, s.bodies[id].q, h)));
    };
    const s0 = r.samples[0].bodies;
    const end = last(r).bodies;
    const moved = ids.map((id) => Math.hypot(end[id].p[0] - s0[id].p[0], end[id].p[2] - s0[id].p[2]));
    const engineMax = (pred: (c: ContactPairSummary) => boolean) => {
      const m = r.contacts.filter(pred).map((c) => c.maxPenetration);
      return m.length ? mm(maxOf(m)) : null;
    };
    return [
      ...moved.map((d, k) => val(`crate${k} pushed (horizontal)`, 'm', d)),
      val('largest character–crate penetration (geometric, every step)', 'mm', mm(maxOf(r.samples.map(capsulePen))), 0),
      val('largest crate–floor penetration (geometric)', 'mm', mm(maxOf(r.samples.flatMap((s) => ids.map((id) => -minCornerY(s.bodies[id].p, s.bodies[id].q, h))))), 0),
      val('crates toppled (resting > 30° off a face)', '', ids.filter((id) => offFace(end[id].q) > Math.PI / 6).length, 0),
      val('largest crate speed at 7 s', 'mm/s', mm(maxOf(ids.map((id) => speed(end[id])))), 0),
      val('escaped crates (below the floor or > 50 m away)', '', ids.filter((id) => end[id].p[1] < -0.05 || Math.hypot(...end[id].p) > 50).length, 0),
      val(
        'engine-reported largest character–crate penetration',
        'mm',
        engineMax((c) => c.a === 'character' || c.b === 'character'),
      ),
      val(
        'engine-reported largest crate–crate penetration',
        'mm',
        engineMax((c) => c.a.startsWith('crate') && c.b.startsWith('crate')),
      ),
    ];
  },
});

/* S4 pickup and placement */
const RELEASE_S = 4.7;
VARIANTS.push({
  id: 's4-pickup-place',
  scenario: 'S4',
  what: 'Kinematic hand picks a 0.2 m, 1 kg box off the floor with a time-windowed fixed joint (1.0–4.7 s, attached where the box is), lifts it 0.88 m, carries it 1.5 m at 1 m/s, lowers it to 1 mm above a 0.75 m table, releases it; 7 s, sampled every step.',
  spec: {
    id: 's4-pickup-place',
    time: { durationS: 7, sampleHz: 240 },
    bodies: [
      ground(),
      { id: 'table', motion: 'fixed', position: [1.5, 0.375, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.4, 0.375, 0.4] }, material: 'concrete', layer: 'environment' }] },
      { id: 'box', motion: 'dynamic', position: [0, 0.1, 0], massKg: 1, colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'polycarbonate', layer: 'prop' }] },
      {
        id: 'hand',
        motion: 'kinematic',
        position: [0, 0.4, 0],
        path: [
          { t: 0, position: [0, 0.4, 0] },
          { t: 0.8, position: [0, 0.22, 0] },
          { t: 1.0, position: [0, 0.22, 0] },
          { t: 2.0, position: [0, 1.1, 0] },
          { t: 3.5, position: [1.5, 1.1, 0] },
          { t: 4.5, position: [1.5, 0.971, 0] },
          { t: RELEASE_S, position: [1.5, 0.971, 0] },
          { t: 5.5, position: [1.5, 1.4, 0] },
        ],
        colliders: [{ shape: { type: 'box', halfExtents: [0.05, 0.02, 0.05] }, material: 'soft-tissue-contact', layer: 'character', collidesWith: [] }],
      },
    ],
    joints: [{ id: 'grip', type: 'fixed', bodyA: 'hand', bodyB: 'box', anchor: [0, 0.1, 0], window: { fromS: 1.0, untilS: RELEASE_S, attach: 'at-activation' } }],
  },
  checkpointsS: [0.9, 3, 5],
  measure: (r) => {
    const h: Vec3 = [0.1, 0.1, 0.1];
    const rel = (s: Sample) => sub(s.bodies.box.p, s.bodies.hand.p);
    const i0 = r.samples.findIndex((s) => s.t >= 1.0 + 1 / 240 - 1e-9);
    const ref = rel(r.samples[i0]);
    const q0 = r.samples[i0].bodies.box.q;
    const carried = r.samples.filter((s) => s.t >= 1.05 && s.t <= RELEASE_S - 0.05);
    const dev = carried.map((s) => sub(rel(s), ref));
    const relSpeed: number[] = [];
    for (let k = 1; k < carried.length; k++) relSpeed.push(Math.hypot(...sub(dev[k], dev[k - 1])) / (carried[k].t - carried[k - 1].t));
    const after = r.samples.filter((s) => s.t >= RELEASE_S);
    let settled = RELEASE_S;
    for (const s of after) if (speed(s.bodies.box) > 0.01 || spin(s.bodies.box) > 0.05) settled = s.t;
    const end = last(r).bodies.box;
    const atRelease = r.samples.filter((s) => s.t < RELEASE_S).at(-1)!.bodies.box;
    return [
      val('largest deviation of the box from its grip pose while carried', 'mm', mm(maxOf(dev.map((d) => Math.hypot(...d)))), 0),
      val('mean vertical sag while carried', 'mm', mm(dev.reduce((s, d) => s + d[1], 0) / dev.length), 0),
      val('jitter while carried: RMS speed of the box relative to the hand', 'mm/s', mm(rms(relSpeed)), 0),
      val('largest rotation of the box relative to its grip pose', 'deg', deg(maxOf(carried.map((s) => angleOf(quatMul(quatConj(q0), s.bodies.box.q))))), 0),
      val('placement error, horizontal', 'mm', mm(Math.hypot(end.p[0] - 1.5, end.p[2])), 0, 'target: centred on the table at (1.5, 0.85, 0)'),
      val('placement error, vertical', 'mm', mm(end.p[1] - 0.85), 0),
      val('tilt after placement', 'deg', deg(angleOf(end.q)), 0),
      val('drop at release', 'mm', mm(atRelease.p[1] - end.p[1]), 1, '1 mm clearance by design, plus any sag'),
      val('settle time after release (speed < 1 cm/s, spin < 0.05 rad/s until the end)', 's', after.length && settled < last(r).t ? settled - RELEASE_S : null, 0),
      val('largest table penetration after release (geometric)', 'mm', mm(maxOf(after.map((s) => 0.75 - minCornerY(s.bodies.box.p, s.bodies.box.q, h)))), 0),
    ];
  },
});

/* S5 collision with the environment */
VARIANTS.push({
  id: 's5a-wall-rebound',
  scenario: 'S5',
  what: 'Zero gravity: a 0.2 m steel cube (face on) and a steel sphere (r 0.1) at 5 m/s into a concrete wall; pair e = max(0.6, 0.2) = 0.6, so the rebound is −3 m/s with no spin.',
  spec: {
    id: 's5a-wall-rebound',
    gravity: [0, 0, 0],
    time: { durationS: 0.5, sampleHz: 240 },
    bodies: [
      { id: 'wall', motion: 'fixed', position: [0, 0, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.1, 1.5, 1.5] }, material: 'concrete', layer: 'environment' }] },
      cube('box', [-1, 0, -0.6], 0.1, 'steel', { linearVelocity: [5, 0, 0] }),
      { id: 'ball', motion: 'dynamic', position: [-1, 0, 0.6], linearVelocity: [5, 0, 0], colliders: [{ shape: { type: 'sphere', radius: 0.1 }, material: 'steel' }] },
    ],
  },
  measure: (r) => {
    const end = last(r).bodies;
    const boxFront = (s: Sample) => maxOf(corners(s.bodies.box.p, s.bodies.box.q, [0.1, 0.1, 0.1]).map((c) => c[0]));
    return [
      val('cube rebound velocity', 'm/s', end.box.v[0], -3),
      val('cube spin after impact', 'rad/s', spin(end.box), 0),
      val('cube sideways velocity after impact', 'm/s', Math.hypot(end.box.v[1], end.box.v[2]), 0),
      val('cube deepest overlap with the wall (geometric)', 'mm', mm(maxOf(r.samples.map(boxFront)) + 0.1), 0),
      val('sphere rebound velocity', 'm/s', end.ball.v[0], -3),
      val('sphere deepest overlap with the wall (geometric)', 'mm', mm(maxOf(r.samples.map((s) => s.bodies.ball.p[0] + 0.1)) + 0.1), 0),
    ];
  },
});
VARIANTS.push({
  id: 's5b-table-edge',
  scenario: 'S5',
  what: 'A 0.2 m, 1 kg polycarbonate box thrown at 4 m/s into the top edge of a 0.75 m concrete table (edge strike, then it tumbles), 3 s, sampled every step. No analytic answer: solvers compared.',
  spec: {
    id: 's5b-table-edge',
    time: { durationS: 3, sampleHz: 240 },
    bodies: [
      ground(),
      { id: 'table', motion: 'fixed', position: [0, 0.375, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.5, 0.375, 0.5] }, material: 'concrete', layer: 'environment' }] },
      cube('box', [1.5, 1.0, 0], 0.1, 'polycarbonate', { massKg: 1, linearVelocity: [-4, 0.5, 0] }),
    ],
  },
  measure: (r) => {
    const end = last(r).bodies.box;
    const e0 = energy(r.samples[0]);
    const tablePen = (s: Sample) => maxOf(corners(s.bodies.box.p, s.bodies.box.q, [0.1, 0.1, 0.1]).map((c) => -sdBox(c, [0, 0.375, 0], [0, 0, 0, 1], [0.5, 0.375, 0.5])));
    const hit = r.events.find((e) => e.type === 'start' && [e.a, e.b].includes('table'));
    const engine = (o: string) => {
      const c = pair(r, 'box', o);
      return c ? mm(c.maxPenetration) : null;
    };
    return [
      val('first contact with the table', 's', hit ? hit.t : null),
      val('comes to rest on', '', end.p[1] > 0.75 ? 'table' : 'floor'),
      val('final position x', 'm', end.p[0]),
      val('final position z', 'm', end.p[2]),
      val('resting off a face at 3 s', 'deg', deg(offFace(end.q)), 0),
      val('speed at 3 s', 'mm/s', mm(speed(end)), 0),
      val('largest corner penetration into the table (geometric)', 'mm', mm(Math.max(0, maxOf(r.samples.map(tablePen)))), 0),
      val('engine-reported largest box–table penetration', 'mm', engine('table')),
      val('engine-reported largest box–floor penetration', 'mm', engine('ground')),
      val('largest energy gain over the start (kinetic + potential)', 'J', maxOf(r.samples.map((s) => energy(s) - e0)), 0, '> 0 would be energy created by the contact solver'),
    ];
  },
});
const SWEEP_SPEEDS = [10, 30, 100, 300, 1000];
for (const shape of ['sphere', 'box'] as const)
  for (const v of SWEEP_SPEEDS)
    for (const ccd of [false, true]) {
      const id = `s5c-${shape}-${v}-${ccd ? 'ccd' : 'discrete'}`;
      VARIANTS.push({
        id,
        scenario: 'S5',
        light: true,
        what: `Zero gravity: a steel ${shape === 'sphere' ? 'sphere (r 5 cm)' : 'cube (0.1 m)'} at ${v} m/s into a 5 mm steel wall, ${ccd ? 'CCD on' : 'CCD off'}; it reaches the wall in the 11th step (${((v / 240) * 100).toFixed(1)} cm per step).`,
        spec: {
          id,
          gravity: [0, 0, 0],
          time: { durationS: 0.125, sampleHz: 240 },
          bodies: [
            { id: 'wall', motion: 'fixed', position: [0, 0, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.0025, 2, 2] }, material: 'steel', layer: 'environment' }] },
            {
              id: 'shot',
              motion: 'dynamic',
              position: [-(0.0525 + (v * 10.5) / 240), 0, 0],
              linearVelocity: [v, 0, 0],
              ccd,
              colliders: [{ shape: shape === 'sphere' ? { type: 'sphere', radius: 0.05 } : { type: 'box', halfExtents: [0.05, 0.05, 0.05] }, material: 'steel' }],
            },
          ],
        },
        measure: (r) => {
          const maxX = maxOf(r.samples.map((s) => s.bodies.shot.p[0]));
          return [
            val('tunnelled (centre past the wall plane)', '', maxX > 0 || last(r).bodies.shot.p[0] > 0, false),
            val('deepest overlap with the wall', 'mm', mm(Math.min(maxX, 0) + 0.0525), 0, 'capped at the centre crossing; a tunnelled shot reads ≥ 52.5 mm'),
            val('final velocity along the shot', 'm/s', last(r).bodies.shot.v[0], -0.6 * v, 'steel on steel e 0.6'),
            val('speed after the first step', 'm/s', r.samples[1].bodies.shot.v[0], v, 'lower than the requested speed means the engine capped it'),
          ];
        },
      });
    }

/* S6 articulated */
const pushedOpen = (zp: number) => (zp <= -0.12 ? 0 : Math.atan2(zp, 0.7) + Math.asin(0.12 / Math.hypot(0.7, zp)));
VARIANTS.push({
  id: 's6a-door-push',
  scenario: 'S6',
  what: 'A 1 m × 2 m, 20 kg door on a vertical hinge (revolute, limits ±90°) pushed open by a kinematic sphere (r 0.1) moving at 0.5 m/s, 0.7 m from the hinge, 5 s, sampled every step.',
  spec: {
    id: 's6a-door-push',
    time: { durationS: 5, sampleHz: 240 },
    bodies: [
      { id: 'frame', motion: 'fixed', position: [0, 1.01, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.02, 1, 0.02] }, material: 'steel', collidesWith: [] }] },
      { id: 'door', motion: 'dynamic', position: [0.5, 1.01, 0], massKg: 20, colliders: [{ shape: { type: 'box', halfExtents: [0.5, 1, 0.02] }, material: 'polycarbonate' }] },
      {
        id: 'pusher',
        motion: 'kinematic',
        position: [0.7, 1.0, -0.5],
        path: [
          { t: 0, position: [0.7, 1.0, -0.5] },
          { t: 2.2, position: [0.7, 1.0, 0.6] },
        ],
        colliders: [{ shape: { type: 'sphere', radius: 0.1 }, material: 'polycarbonate', layer: 'character' }],
      },
    ],
    joints: [{ id: 'hinge', type: 'revolute', bodyA: 'frame', bodyB: 'door', anchor: [0, 1.01, 0], axis: [0, 1, 0], limits: [-Math.PI / 2, Math.PI / 2] }],
  },
  measure: (r) => {
    const open = (s: Sample) => -yawOf(s.bodies.door.q);
    const hingeGap = (s: Sample) => Math.hypot(...sub(add3(s.bodies.door.p, rotate(s.bodies.door.q, [-0.5, 0, 0])), [0, 1.01, 0]));
    const tilt = (s: Sample) => Math.acos(Math.min(1, rotate(s.bodies.door.q, [0, 1, 0])[1]));
    const pen = (s: Sample) => 0.1 - sdBox(s.bodies.pusher.p, s.bodies.door.p, s.bodies.door.q, [0.5, 1, 0.02]);
    const atEnd = r.samples.find((s) => s.t >= 2.2 - 1e-9)!;
    const lag = r.samples.filter((s) => s.t <= 2.2).map((s) => pushedOpen(s.bodies.pusher.p[2]) - open(s));
    return [
      val('door opening when the push ends (2.2 s)', 'deg', deg(open(atEnd)), `≥ ${deg(pushedOpen(0.6)).toFixed(1)}`, 'the sphere surface: the door is at least this open, more if it swings ahead'),
      val('largest lag behind the sphere surface while pushed', 'deg', deg(Math.max(0, maxOf(lag))), 0, '> 0 = the sphere is inside the door'),
      val('largest pusher–door penetration (geometric)', 'mm', mm(Math.max(0, maxOf(r.samples.map(pen)))), 0),
      val('largest opening over the run', 'deg', deg(maxOf(r.samples.map(open))), '≤ 90', 'the hinge limit'),
      val('largest hinge gap (door hinge edge to the anchor)', 'mm', mm(maxOf(r.samples.map(hingeGap))), 0, 'P04 threshold 5 mm'),
      val('largest tilt of the hinge axis', 'deg', deg(maxOf(r.samples.map(tilt))), 0),
      val('door opening at 5 s', 'deg', deg(open(last(r)))),
    ];
  },
});
VARIANTS.push({
  id: 's6b-pendulum',
  scenario: 'S6',
  what: 'FAE scenario c1: point-like steel bob (r 2 cm) on a 1 m spherical joint released at 10°, 10 s, sampled every step.',
  spec: { ...(fromFae('c1-pendulum').spec as PhysicsWorldInput), id: 's6b-pendulum' },
  measure: (r) => {
    const t: number[] = [];
    for (let i = 1; i < r.samples.length; i++) {
      const a = r.samples[i - 1].bodies.bob.p[0];
      const b = r.samples[i].bodies.bob.p[0];
      if (a > 0 && b <= 0) t.push(r.samples[i - 1].t + (a / (a - b)) * (r.samples[i].t - r.samples[i - 1].t));
    }
    const th = Math.PI / 18;
    const T = 2 * Math.PI * Math.sqrt(1 / G) * (1 + th ** 2 / 16 + (11 * th ** 4) / 3072) * Math.sqrt(1 + 0.4 * 0.02 ** 2);
    const swing = 7850 * (4 / 3) * Math.PI * 0.02 ** 3 * G * (1 - Math.cos(th));
    const amp = (from: number, to: number) => maxOf(r.samples.filter((s) => s.t >= from && s.t < to).map((s) => Math.abs(s.bodies.bob.p[0])));
    return [
      val('period', 's', t.length > 1 ? (t[t.length - 1] - t[0]) / (t.length - 1) : null, T),
      val('largest rod length error', 'mm', mm(maxOf(r.samples.map((s) => Math.abs(Math.hypot(...sub(s.bodies.bob.p, [0, 2, 0])) - 1)))), 0, 'P04 threshold 5 mm'),
      val('energy change over 10 s, share of the swing energy', '%', (100 * (energy(last(r)) - energy(r.samples[0]))) / swing, 0),
      val('amplitude in the last period / in the first', '', amp(10 - T, 10.01) / amp(0, T), 1),
    ];
  },
});
VARIANTS.push({
  id: 's6c-chain-10',
  scenario: 'S6',
  what: 'The maximal-coordinate half of FAE scenario c2: ten 0.1 m aluminium capsule links on spherical joints, released horizontally, 5 s, sampled every step.',
  spec: (() => {
    const bodies: BodyInput[] = [{ id: 'anchor', motion: 'fixed', position: [0, 3, 0], colliders: [{ shape: { type: 'sphere', radius: 0.01 }, material: 'steel', collidesWith: [] }] }];
    const joints: NonNullable<PhysicsWorldInput['joints']> = [];
    for (let i = 0; i < 10; i++) {
      bodies.push({
        id: `l${i}`,
        motion: 'dynamic',
        position: [0.05 + 0.1 * i, 3, 0],
        colliders: [
          {
            shape: { type: 'capsule', halfHeight: 0.04, radius: 0.01 },
            offset: { position: [0, 0, 0], rotation: [0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4)] },
            material: 'aluminium',
            collidesWith: [],
          },
        ],
      });
      joints.push({ id: `j${i}`, type: 'spherical', bodyA: i ? `l${i - 1}` : 'anchor', bodyB: `l${i}`, anchor: [0.1 * i, 3, 0] });
    }
    return { id: 's6c-chain-10', time: { durationS: 5, sampleHz: 240 }, record: { contacts: false }, bodies, joints } satisfies PhysicsWorldInput;
  })(),
  measure: (r) => {
    const gaps = (s: Sample) => {
      const out = [Math.hypot(...sub(add3(s.bodies.l0.p, rotate(s.bodies.l0.q, [-0.05, 0, 0])), [0, 3, 0]))];
      for (let i = 1; i < 10; i++)
        out.push(Math.hypot(...sub(add3(s.bodies[`l${i - 1}`].p, rotate(s.bodies[`l${i - 1}`].q, [0.05, 0, 0])), add3(s.bodies[`l${i}`].p, rotate(s.bodies[`l${i}`].q, [-0.05, 0, 0])))));
      return out;
    };
    const all = r.samples.map((s) => maxOf(gaps(s)));
    const m = 10 * 2700 * (Math.PI * 0.01 ** 2 * 0.08 + (4 / 3) * Math.PI * 0.01 ** 3);
    return [
      val('largest joint gap over the run', 'mm', mm(maxOf(all)), 0, 'P04 threshold 5 mm'),
      val('mean of the largest joint gap per step', 'mm', mm(all.reduce((s, x) => s + x, 0) / all.length), 0),
      val('energy change over 5 s, share of the chain’s potential drop m·g·0.5 m', '%', (100 * (energy(last(r)) - energy(r.samples[0]))) / (m * G * 0.5), 0),
    ];
  },
});

/* S7 many objects */
const container = (): BodyInput[] => [
  { id: 'floor', motion: 'fixed', position: [0, -0.5, 0], colliders: [{ shape: { type: 'box', halfExtents: [2, 0.5, 2] }, material: 'concrete', layer: 'environment' }] },
  ...(
    [
      [1.05, 0, 0.05, 1.1],
      [-1.05, 0, 0.05, 1.1],
      [0, 1.05, 1.1, 0.05],
      [0, -1.05, 1.1, 0.05],
    ] as const
  ).map(([x, z, hx, hz], k): BodyInput => ({
    id: `wall${k}`,
    motion: 'fixed',
    position: [x, 1.5, z],
    colliders: [{ shape: { type: 'box', halfExtents: [hx, 1.5, hz] }, material: 'concrete', layer: 'environment' }],
  })),
];
type Layout = (count: number, size: number, seed?: number) => Array<{ p: Vec3; q: Quat }>;
const { pileLayout } = (await import(new URL('./scenes.mjs', import.meta.url).href)) as { pileLayout: Layout };
for (const n of [200, 1000])
  VARIANTS.push({
    id: `s7-pile-${n}`,
    scenario: 'S7',
    contactsRun: true,
    checkpointsS: n > 200 ? [1.5] : undefined,
    what: `${n} concrete cubes (0.1 m) dropped from up to ${(0.5 + (Math.ceil(n / 64) - 1) * 0.12).toFixed(2)} m into a 2 × 2 m concrete box with 3 m walls (the Part I audit's layout, scenes.mjs pileLayout, no initial overlap), 3 s; contacts not recorded in the timed runs.`,
    spec: {
      id: `s7-pile-${n}`,
      time: { durationS: 3 },
      record: { contacts: false },
      bodies: [...container(), ...pileLayout(n, 0.075).map(({ p, q }, i) => cube(`c${i}`, p, 0.05, 'concrete', { rotation: q }))],
    },
    measure: (r) => {
      const ids = Array.from({ length: n }, (_, i) => `c${i}`);
      const end = last(r).bodies;
      const at = (t: number) => r.samples.find((s) => Math.abs(s.t - t) < 1e-9)!;
      const h: Vec3 = [0.05, 0.05, 0.05];
      return [
        val('escaped cubes (centre outside the box or below the floor top)', '', ids.filter((id) => Math.abs(end[id].p[0]) > 1 || Math.abs(end[id].p[2]) > 1 || end[id].p[1] < 0).length, 0),
        val('kinetic energy at 1 s', 'J', at(1).kinetic ?? null),
        val('kinetic energy at 2 s', 'J', at(2).kinetic ?? null),
        val('kinetic energy at 3 s', 'J', last(r).kinetic ?? null, 0),
        val(
          'largest rise of total energy (kinetic + potential) between two samples',
          'J',
          maxOf(r.samples.slice(1).map((x, k) => energy(x) - energy(r.samples[k]))),
          0,
          '> 0 is energy the contact solver created',
        ),
        val('cubes faster than 1 cm/s at 3 s', '', ids.filter((id) => speed(end[id]) > 0.01).length, 0),
        val('largest floor penetration at 3 s (geometric, lowest corner)', 'mm', mm(maxOf(ids.map((id) => -minCornerY(end[id].p, end[id].q, h)))), 0),
        val('pile height at 3 s (highest centre)', 'm', maxOf(ids.map((id) => end[id].p[1]))),
        val('non-finite values in the state', '', r.nonFinite, false),
      ];
    },
  });

/* S8 spec: FAE scenario f2 without its cloth (the 40-box pile the adapter notes as the open difference), 1 s */
const S8_SPEC: PhysicsWorldInput = { ...(fromFae('f2-determinism-mixed').spec as PhysicsWorldInput), id: 's8-pile-40', cloths: [], time: { durationS: 1 } };

/* ---------------- runners ---------------- */

const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const log = (...a: unknown[]) => process.stderr.write(`${a.join(' ')}\n`);
const sig = (x: number, d = 6) => (Number.isFinite(x) && x !== 0 ? Number(x.toPrecision(d)) : x);
const round = (v: Scalar): Scalar => (typeof v === 'number' ? sig(v) : v);
const loadInfo = () => ({ uptimeS: Math.round(os.uptime()), loadavg: os.loadavg().map((x) => Number(x.toFixed(2))) });

async function load(s: SolverName): Promise<number> {
  const t0 = performance.now();
  if (s === 'rapier') await loadRapier();
  else jolt = await loadJolt();
  return performance.now() - t0;
}

/** qc ids that fail or warn, from FAE's physical QC on this result */
function qcOf(v: Variant, r: SimulationRun) {
  const s = qcSummary(physicalQc(parseWorld(v.spec), r, v.qc ?? {}));
  return { fail: s.fail, warn: s.warn };
}

const samplesEqual = (a: Sample, b: Sample) => JSON.stringify(a.bodies) === JSON.stringify(b.bodies);

async function replay(v: Variant, solver: SolverName, reference: SimulationRun) {
  const spec = parseWorld(v.spec);
  const dt = 1 / spec.time.stepHz;
  const steps = Math.round(spec.time.durationS * spec.time.stepHz);
  const cps = (v.checkpointsS ?? [0.25, 0.5, 0.75].map((f) => f * spec.time.durationS)).map((t) => Math.round(t * spec.time.stepHz)).filter((k) => k > 0 && k < steps);
  const snaps = new Map<number, Uint8Array>();
  const again = await simulate(spec, { adapter: ADAPTERS[solver], checkpointSteps: cps, onCheckpoint: (k, b) => snaps.set(k, b) });
  const resumed = [];
  for (const k of cps) {
    const r = await simulate(spec, { adapter: ADAPTERS[solver], resume: { step: k, snapshot: snaps.get(k)! } });
    const byT = new Map(reference.samples.map((s) => [s.t.toFixed(9), s]));
    const mismatched = r.samples.filter((s) => {
      const ref = byT.get(s.t.toFixed(9));
      return !ref || !samplesEqual(s, ref);
    }).length;
    const refEvents = JSON.stringify(reference.events.filter((e) => e.t > k * dt + 1e-12));
    resumed.push({
      atS: sig(k * dt),
      step: k,
      snapshotBytes: snaps.get(k)!.byteLength,
      stateHashEqual: r.stateHash === reference.stateHash,
      samplesCompared: r.samples.length,
      samplesDiffering: mismatched,
      eventsEqual: JSON.stringify(r.events) === refEvents,
    });
  }
  return { againHash: again.stateHash, resumed };
}

interface ChildOut {
  loadMs: number;
  before: MemSample;
  loaded: MemSample;
  created: MemSample;
  beforeDispose: MemSample;
  after: MemSample;
  stateHash: string;
}

function spawnChild(args: string[]): unknown {
  const res = spawnSync(process.execPath, [...process.execArgv, SELF, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NODE_NO_WARNINGS: '1' } });
  const line = res.stdout.trim().split('\n').at(-1) ?? '';
  try {
    return JSON.parse(line);
  } catch {
    return { error: `child exited ${res.status} (${res.signal ?? 'no signal'}): ${(res.stderr || line).trim().split('\n').slice(-3).join(' | ').slice(0, 400)}` };
  }
}

/** world memory in a fresh process: only this solver is loaded */
function memoryOf(c: ChildOut, solver: SolverName) {
  const wasm = (m: MemSample) => (solver === 'rapier' ? m.wasmRapier : m.wasmJolt);
  const MB = (x: number) => sig(x / 2 ** 20, 4);
  return {
    loadMs: sig(c.loadMs, 4),
    moduleWasmMB: MB(wasm(c.loaded)),
    moduleRssGrowthMB: MB(c.loaded.rss - c.before.rss),
    rssAfterLoadMB: MB(c.loaded.rss),
    worldWasmGrowthMB: MB(wasm(c.beforeDispose) - wasm(c.loaded)),
    worldJoltHeapUsedMB: c.beforeDispose.joltHeapUsed !== null && c.loaded.joltHeapUsed !== null ? MB(c.beforeDispose.joltHeapUsed - c.loaded.joltHeapUsed) : null,
    worldRssGrowthMB: MB(c.beforeDispose.rss - c.loaded.rss),
    worldJsHeapGrowthMB: MB(c.beforeDispose.heapUsed - c.loaded.heapUsed),
    rssAfterDisposeMB: MB(c.after.rss),
    joltHeapUsedAfterDisposeMB: c.after.joltHeapUsed !== null && c.loaded.joltHeapUsed !== null ? MB(c.after.joltHeapUsed - c.loaded.joltHeapUsed) : null,
  };
}

async function runVariant(v: Variant, runs: number, children: boolean) {
  log(`${v.id}`);
  const spec = parseWorld(v.spec);
  const steps = Math.round(spec.time.durationS * spec.time.stepHz);
  const out: Record<string, unknown> = {
    id: v.id,
    scenario: v.scenario,
    what: v.what,
    setup: {
      bodies: spec.bodies.length,
      joints: spec.joints.length,
      steps,
      stepHz: spec.time.stepHz,
      substeps: spec.time.substeps,
      iterations: spec.solver.iterations,
      contactHz: spec.solver.contactHz,
    },
  };
  const refused: Partial<Record<SolverName, string[]>> = {};
  for (const s of SOLVERS) {
    const r = refusalsOf(ADAPTERS[s], spec);
    if (r.length) refused[s] = r;
  }
  if (Object.keys(refused).length) {
    out.refused = refused;
    return out;
  }
  const quality: Record<SolverName, SimulationRun> = {} as Record<SolverName, SimulationRun>;
  const measured: Record<SolverName, Value[]> = {} as Record<SolverName, Value[]>;
  for (const s of SOLVERS) {
    quality[s] = await simulate(spec, { adapter: ADAPTERS[s] });
    measured[s] = v.measure(quality[s]);
  }
  out.measures = measured.rapier.map((m, i) => ({
    name: m.name,
    unit: m.unit,
    ...(m.expected !== undefined ? { expected: m.expected } : {}),
    rapier: round(m.value),
    jolt: round(measured.jolt[i].value),
    ...(m.note ? { note: m.note } : {}),
  }));
  out.qc = Object.fromEntries(SOLVERS.map((s) => [s, qcOf(v, quality[s])]));
  out.warnings = Object.fromEntries(SOLVERS.map((s) => [s, quality[s].warnings]));
  out.stateHash = Object.fromEntries(SOLVERS.map((s) => [s, quality[s].stateHash]));
  if (v.light) return out;

  // timing: interleaved, the order alternating, a GC before each run
  const timing: Record<SolverName, { simulateMs: number[]; msPerStep: number[]; hashes: string[] }> = {
    rapier: { simulateMs: [], msPerStep: [], hashes: [] },
    jolt: { simulateMs: [], msPerStep: [], hashes: [] },
  };
  const loadAtStart = loadInfo();
  for (let k = 0; k < runs; k++)
    for (const s of k % 2 ? [...SOLVERS].reverse() : SOLVERS) {
      gc();
      const t0 = performance.now();
      const r = await simulate(spec, { adapter: ADAPTERS[s] });
      timing[s].simulateMs.push(performance.now() - t0);
      timing[s].msPerStep.push(r.perf.msPerStep);
      timing[s].hashes.push(r.stateHash);
    }
  out.timing = {
    runs,
    load: loadAtStart,
    ...Object.fromEntries(
      SOLVERS.map((s) => [
        s,
        {
          msPerStepMedian: sig(median(timing[s].msPerStep), 4),
          msPerStepMin: sig(minOf(timing[s].msPerStep), 4),
          simulateMsMedian: sig(median(timing[s].simulateMs), 4),
          simulateMsMin: sig(minOf(timing[s].simulateMs), 4),
          realtimeFactorMedian: sig(1000 / spec.time.stepHz / median(timing[s].msPerStep), 4),
          runsMsPerStep: timing[s].msPerStep.map((x) => sig(x, 4)),
        },
      ]),
    ),
  };

  if (v.contactsRun) {
    const withContacts = { ...v.spec, record: { contacts: true } } as PhysicsWorldInput;
    const contactsRun: Record<string, unknown> = {};
    for (const s of SOLVERS) {
      gc();
      const r = await simulate(withContacts, { adapter: ADAPTERS[s] });
      const pairOf = (c: (typeof r.contacts)[number] | undefined) =>
        c && { a: c.a, b: c.b, first: sig(c.first, 4), last: sig(c.last, 4), maxPenetrationMm: sig(mm(c.maxPenetration), 4), lastPenetrationMm: sig(mm(c.lastPenetration), 4) };
      const resting = r.contacts.filter((c) => c.last >= spec.time.durationS - 1e-9);
      // geometric overlap of the resting pairs at the last sample (single-box bodies only, as in the piles)
      const end = last(r).bodies;
      const boxOf = (id: string) => {
        const b = spec.bodies.find((x) => x.id === id);
        const c = b?.colliders.length === 1 ? b.colliders[0] : undefined;
        return c && c.shape.type === 'box' && !c.offset ? (c.shape.halfExtents as Vec3) : undefined;
      };
      const geometric = resting.flatMap((c) => {
        const ha = boxOf(c.a);
        const hb = boxOf(c.b);
        return ha && hb ? [{ a: c.a, b: c.b, overlapMm: sig(mm(boxOverlap(end[c.a].p, end[c.a].q, ha, end[c.b].p, end[c.b].q, hb)), 4), engineMm: sig(mm(c.lastPenetration), 4) }] : [];
      });
      const deepestGeometric = [...geometric].sort((x, y) => y.overlapMm - x.overlapMm)[0];
      const engineDeepest = [...resting].sort((x, y) => y.lastPenetration - x.lastPenetration)[0];
      contactsRun[s] = {
        msPerStep: sig(r.perf.msPerStep, 4),
        contactPairs: r.contacts.length,
        pairsOver5mm: r.contacts.filter((c) => c.maxPenetration > 0.005).length,
        restingPairsOver5mm: resting.filter((c) => c.lastPenetration > 0.005).length,
        deepestPair: pairOf([...r.contacts].sort((x, y) => y.maxPenetration - x.maxPenetration)[0]),
        deepestRestingPair: pairOf(engineDeepest),
        largestPenetrationMm: sig(mm(maxOf(r.contacts.map((c) => c.maxPenetration))), 4),
        largestRestingPenetrationMm: sig(mm(maxOf(r.contacts.filter((c) => c.last >= spec.time.durationS - 1e-9).map((c) => c.lastPenetration))), 4),
        geometricRestingPairsChecked: geometric.length,
        geometricLargestRestingOverlapMm: deepestGeometric?.overlapMm ?? null,
        geometricDeepestRestingPair: deepestGeometric ?? null,
        geometricOverlapOfEngineDeepestRestingPair: geometric.find((g) => g.a === engineDeepest?.a && g.b === engineDeepest?.b) ?? null,
        qc: qcOf({ ...v, spec: withContacts }, r),
      };
    }
    out.contactsRun = contactsRun;
  }

  // determinism: every run of the same spec in this process, a resumed run per checkpoint, a fresh process
  const rep: Record<string, unknown> = {};
  const memoryRec: Record<string, unknown> = {};
  for (const s of SOLVERS) {
    const rr = await replay(v, s, quality[s]);
    const hashes = new Set([quality[s].stateHash, ...timing[s].hashes, rr.againHash]);
    let crossProcess: unknown = 'not run';
    if (children) {
      const c = spawnChild(['--child', v.id, s]) as ChildOut | { error: string };
      if ('error' in c) crossProcess = c.error;
      else {
        crossProcess = c.stateHash === quality[s].stateHash;
        memoryRec[s] = memoryOf(c, s);
      }
    }
    rep[s] = { runsInProcess: runs + 2, distinctHashes: hashes.size, resumed: rr.resumed, freshProcessHashEqual: crossProcess };
  }
  if (Object.keys(memoryRec).length) out.memory = memoryRec;
  out.replay = rep;
  return out;
}

async function repeatAndReset(cycles: number, children: boolean) {
  log(`s8 (${cycles} cycles)`);
  const spec = parseWorld(S8_SPEC);
  const marks = [1, 10, 25, 50, 100, 150, 200, cycles].filter((c, i, a) => c <= cycles && a.indexOf(c) === i).sort((a, b) => a - b);
  const out: Record<string, unknown> = {
    id: 's8-pile-40',
    scenario: 'S8',
    what: `FAE scenario f2 without its cloth (40 rubber and concrete boxes, a post and a hinged flap), 1 s, ${cycles} cycles per solver. Each cycle: simulate() on a fresh world (create → run → dispose), then simulate() resumed from a step-0 snapshot (restore → run → dispose). GC before each memory mark.`,
    setup: { bodies: spec.bodies.length, joints: spec.joints.length, steps: Math.round(spec.time.durationS * spec.time.stepHz), cycles },
  };
  for (const s of SOLVERS) {
    const a = ADAPTERS[s];
    const first = await a.create(spec);
    const snap0 = first.snapshot();
    first.dispose();
    const fresh: number[] = [];
    const restored: number[] = [];
    const hashes = new Set<string>();
    const restoredHashes = new Set<string>();
    const mem: Array<Record<string, number | null>> = [];
    const loadAtStart = loadInfo();
    for (let i = 1; i <= cycles; i++) {
      let t0 = performance.now();
      const r1 = await simulate(spec, { adapter: a });
      fresh.push(performance.now() - t0);
      hashes.add(r1.stateHash);
      t0 = performance.now();
      const r2 = await simulate(spec, { adapter: a, resume: { step: 0, snapshot: snap0 } });
      restored.push(performance.now() - t0);
      restoredHashes.add(r2.stateHash);
      if (marks.includes(i)) {
        gc();
        const m = memory();
        mem.push({
          cycle: i,
          rssMB: sig(m.rss / 2 ** 20, 4),
          jsHeapUsedMB: sig(m.heapUsed / 2 ** 20, 4),
          externalMB: sig(m.external / 2 ** 20, 4),
          arrayBuffersMB: sig(m.arrayBuffers / 2 ** 20, 4),
          wasmLinearMemoryMB: sig((s === 'rapier' ? m.wasmRapier : m.wasmJolt) / 2 ** 20, 4),
          joltHeapUsedMB: s === 'jolt' && m.joltHeapUsed !== null ? sig(m.joltHeapUsed / 2 ** 20, 4) : null,
        });
      }
    }
    const stats = (x: number[]) => ({ firstMs: sig(x[0], 4), medianMs: sig(median(x), 4), minMs: sig(minOf(x), 4), p95Ms: sig(percentile(x, 95), 4), maxMs: sig(maxOf(x), 4) });
    const at = (c: number) => mem.find((m) => m.cycle === c);
    const from = at(Math.min(10, cycles))!;
    const to = at(cycles)!;
    const growth = Object.fromEntries(
      Object.keys(from)
        .filter((k) => k !== 'cycle' && from[k] !== null)
        .map((k) => [k, sig((to[k] as number) - (from[k] as number), 4)]),
    );
    out[s] = {
      load: loadAtStart,
      freshCycle: stats(fresh),
      restoreCycle: stats(restored),
      distinctHashesFresh: hashes.size,
      distinctHashesRestored: restoredHashes.size,
      restoredEqualsFresh: hashes.size === 1 && restoredHashes.size === 1 && [...hashes][0] === [...restoredHashes][0],
      stateHash: [...hashes][0],
      snapshotBytes: snap0.byteLength,
      memory: mem,
      growthFromCycle10: growth,
    };
    if (children) out[`${s}Recovery`] = spawnChild(['--child-recovery', s]);
  }
  return out;
}

/** corrupt and foreign snapshots, in a fresh process (a solver that aborts takes only the child down) */
async function childRecovery(s: SolverName) {
  const a = ADAPTERS[s];
  const spec = parseWorld(S8_SPEC);
  const other = parseWorld(VARIANTS.find((v) => v.id === 's1b-stack-10')!.spec);
  const reference = await simulate(spec, { adapter: a });
  const inst = await a.create(spec);
  for (let k = 1; k <= 120; k++) inst.step(k / spec.time.stepHz);
  const snap = inst.snapshot();
  inst.dispose();
  const o = await a.create(other);
  const foreign = o.snapshot();
  o.dispose();
  const random = new Uint8Array(snap.byteLength);
  for (let i = 0; i < random.length; i++) random[i] = (i * 2654435761) >>> 24;
  const cases: Array<[string, Uint8Array]> = [
    ['truncated by 16 bytes', snap.slice(0, snap.byteLength - 16)],
    [
      'header kept, solver bytes flipped',
      (() => {
        const x = snap.slice();
        const metaLen = new DataView(x.buffer).getUint32(0, true);
        for (let i = 4 + metaLen + 8; i < x.length; i += 7) x[i] ^= 0xa5;
        return x;
      })(),
    ],
    ['snapshot of another world (s1b-stack-10)', foreign],
    ['bytes that are not a snapshot', random],
  ];
  const results = [];
  for (const [name, bytes] of cases) {
    let outcome: string;
    let message = '';
    try {
      const r = await simulate(spec, { adapter: a, resume: { step: 120, snapshot: bytes } });
      outcome = r.nonFinite ? 'accepted: non-finite state' : r.stateHash === reference.stateHash ? 'accepted: same final state as the reference' : 'accepted: a different final state, no error';
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      // a validation message names the problem; a TypeError or a WebAssembly trap means nothing checked the bytes
      outcome = err instanceof TypeError || err instanceof WebAssembly.RuntimeError ? `failed with ${err.name} (not validated)` : 'refused with an error';
      message = `${err.name}: ${err.message.split('\n')[0]}`.slice(0, 160);
    }
    let next: string;
    try {
      next = (await simulate(spec, { adapter: a })).stateHash === reference.stateHash ? 'next fresh run identical to the reference' : 'next fresh run differs from the reference';
    } catch (e) {
      next = `next fresh run failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`;
    }
    results.push({ case: name, outcome, message, after: next });
  }
  process.stdout.write(`${JSON.stringify({ cases: results })}\n`);
}

async function child(id: string, s: SolverName) {
  const v = VARIANTS.find((x) => x.id === id);
  if (!v) throw new Error(`no variant ${id}`);
  gc();
  const before = memory();
  const loadMs = await load(s);
  gc();
  const loaded = memory();
  const rec: { created?: MemSample; beforeDispose?: MemSample } = {};
  const r = await simulate(v.spec, { adapter: probed(ADAPTERS[s], rec) });
  gc();
  const after = memory();
  process.stdout.write(`${JSON.stringify({ loadMs, before, loaded, created: rec.created, beforeDispose: rec.beforeDispose, after, stateHash: r.stateHash } satisfies Partial<ChildOut>)}\n`);
}

/* ---------------- integration complexity ---------------- */

function linesOf(rel: string) {
  const text = readFileSync(path.join(ROOT, rel), 'utf8');
  const lines = text.split('\n');
  let comment = false;
  let code = 0;
  for (const raw of lines) {
    const l = raw.trim();
    if (comment) {
      if (l.includes('*/')) comment = false;
      continue;
    }
    if (!l || l.startsWith('//')) continue;
    if (l.startsWith('/*')) {
      if (!l.includes('*/')) comment = true;
      continue;
    }
    code++;
  }
  return { file: rel, lines: lines.length - (text.endsWith('\n') ? 1 : 0), codeLines: code, sha256: createHash('sha256').update(text).digest('hex').slice(0, 16) };
}

function dirBytes(dir: string): number {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    n += e.isDirectory() ? dirBytes(p) : e.isFile() ? statSync(p).size : 0;
  }
  return n;
}

function packageInfo(name: string, entry: string) {
  const dir = path.join(ROOT, 'node_modules', name);
  const pj = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version: string; license: string };
  let loaded: { file: string; bytes: number } | string;
  try {
    const f = fileURLToPath(import.meta.resolve(entry));
    loaded = { file: path.relative(dir, f).split(path.sep).join('/'), bytes: statSync(f).size };
  } catch (e) {
    loaded = `not resolved: ${(e as Error).message}`;
  }
  return { name, version: pj.version, license: pj.license, licenseFile: readdirSync(dir).filter((f) => /^licen[cs]e/i.test(f)), unpackedMB: sig(dirBytes(dir) / 2 ** 20, 4), loaded };
}

function integration(results: Array<Record<string, unknown>>) {
  const caps = (c: typeof RAPIER_CAPABILITIES) => JSON.parse(JSON.stringify(c)) as Record<string, unknown>;
  const rc = caps(RAPIER_CAPABILITIES);
  const jc = caps(JOLT_CAPABILITIES);
  const warnings = new Map<string, number>();
  for (const r of results)
    for (const w of ((r.warnings as Record<SolverName, string[]> | undefined)?.jolt ?? []) as string[])
      warnings.set(w.replace(/[\d.]+ Hz/, '<n> Hz'), (warnings.get(w.replace(/[\d.]+ Hz/, '<n> Hz')) ?? 0) + 1);
  return {
    adapterSource: {
      rapier: linesOf('src/engines/physics/adapters/rapier.ts'),
      jolt: linesOf('src/engines/physics/adapters/jolt.ts'),
      sharedInterface: linesOf('src/engines/physics/solver.ts'),
      selection: linesOf('src/engines/physics/solvers.ts'),
      joltTests: linesOf('tests/physics-jolt.test.ts'),
      note: 'codeLines: lines that are neither blank nor comments. The Rapier adapter also builds cloth and FEM soft bodies (about a third of it); the Jolt adapter carries its own refusals, the FAE friction/restitution contact listener, contact-event bookkeeping and the snapshot header.',
    },
    capabilityDifferences: Object.keys(rc)
      .filter((k) => JSON.stringify(rc[k]) !== JSON.stringify(jc[k]))
      .map((k) => ({ capability: k, rapier: rc[k], jolt: jc[k] })),
    faeScenarioSuite: SCENARIOS.map((s) => {
      const spec = parseWorld(s.spec);
      const j = refusalsOf(joltAdapter, spec);
      const r = refusalsOf(rapierAdapter, spec);
      return { id: s.id, rapier: r.length ? r : 'runs', jolt: j.length ? j : 'runs' };
    }),
    joltWarningsSeen: [...warnings].map(([w, n]) => ({ warning: w, variants: n })),
    packages: {
      rapier: packageInfo('@dimforge/rapier3d-deterministic-compat', '@dimforge/rapier3d-deterministic-compat'),
      jolt: { ...packageInfo('jolt-physics', 'jolt-physics/wasm-compat'), dependency: 'optional (optionalDependencies, pinned 1.1.2)' },
    },
  };
}

/* ---------------- parameter mapping (what is the same for both, and where the engines define things differently) ---------------- */

async function mapping() {
  const R = (await loadRapier()) as unknown as { World: new (g: { x: number; y: number; z: number }) => { integrationParameters: Record<string, unknown>; free(): void } };
  const w = new R.World({ x: 0, y: -G, z: 0 });
  const ip = w.integrationParameters;
  const rapierDefaults = {
    normalizedAllowedLinearError: ip.normalizedAllowedLinearError,
    normalizedPredictionDistance: ip.normalizedPredictionDistance,
    numInternalPgsIterations: ip.numInternalPgsIterations,
    maxCcdSubsteps: ip.maxCcdSubsteps,
  };
  w.free();
  const J = jolt ?? (jolt = await loadJolt());
  const ps = new J.PhysicsSettings();
  const joltDefaults = {
    mBaumgarte: ps.mBaumgarte,
    mSpeculativeContactDistance: ps.mSpeculativeContactDistance,
    mNumPositionSteps: ps.mNumPositionSteps,
    mLinearCastThreshold: ps.mLinearCastThreshold,
    mLinearCastMaxPenetration: ps.mLinearCastMaxPenetration,
  };
  J.destroy(ps);
  const spec = parseWorld({ id: 'settings', time: { durationS: 1 } });
  const num = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, typeof x === 'number' ? sig(x, 4) : x]));
  return {
    sameForBoth: [
      'the spec itself: every body, collider, joint, mass, initial velocity, kinematic path and time window',
      'timestep 1/stepHz and substeps (Rapier: `substeps` world steps of dt/substeps; Jolt: one Update(dt, substeps collision steps))',
      'gravity vector (FAE default −9.80665 m/s² on y)',
      'materials: density, friction and restitution from materials.ts; pair friction = mean, pair restitution = larger value (Rapier: combine rules Average/Max; Jolt: set per contact in a contact listener)',
      'sleeping off in both (results must not depend on wake-up order)',
      'shapes with sharp edges (Rapier exact shapes; Jolt convex radius 0)',
      'solver.iterations: Rapier velocity iterations per substep; Jolt velocity steps',
      'no damping in any benchmark scenario (the formulas differ: Rapier v/(1 + c·dt), Jolt v·(1 − c·dt))',
    ],
    differ: [
      {
        parameter: 'contact stiffness',
        rapier: `contact natural frequency solver.contactHz (${spec.solver.contactHz} Hz)`,
        jolt: 'not used: Baumgarte stabilisation (factor 0.2) with 1 mm allowed penetration',
      },
      {
        parameter: 'allowed penetration',
        rapier: `normalizedAllowedLinearError ${num(rapierDefaults).normalizedAllowedLinearError} m (its default, read from the module)`,
        jolt: 'mPenetrationSlop 0.001 m (FAE; Jolt default 0.02 m)',
      },
      {
        parameter: 'speculative contacts',
        rapier: `normalizedPredictionDistance ${num(rapierDefaults).normalizedPredictionDistance} m (default)`,
        jolt: `mSpeculativeContactDistance ${num(joltDefaults).mSpeculativeContactDistance} m (default)`,
      },
      {
        parameter: 'position correction',
        rapier: `${rapierDefaults.numInternalPgsIterations} internal PGS iteration(s), stabilisation inside the velocity solve`,
        jolt: `${joltDefaults.mNumPositionSteps} position steps (default)`,
      },
      { parameter: 'restitution threshold', rapier: 'none', jolt: 'approach speed ≥ 0.1 m/s (FAE; Jolt default 1 m/s)' },
      {
        parameter: 'CCD',
        rapier: `per-body CCD (motion clamping, maxCcdSubsteps ${rapierDefaults.maxCcdSubsteps})`,
        jolt: `EMotionQuality_LinearCast (mLinearCastThreshold ${num(joltDefaults).mLinearCastThreshold}, mLinearCastMaxPenetration ${num(joltDefaults).mLinearCastMaxPenetration})`,
      },
      { parameter: 'gyroscopic torque', rapier: 'always on', jolt: 'on (FAE; off by default in Jolt)' },
      {
        parameter: 'velocity caps',
        rapier: 'measured: linear speed clamped to 400 m/s and angular speed to about 0.25π/dt rad/s after the first step, silently (not refused by FAE)',
        jolt: '1e4 m/s and 0.25π·stepHz·substeps rad/s (FAE; initial velocities above them are refused)',
      },
      { parameter: 'contact impulses in results', rapier: 'solved impulses', jolt: 'reported as 0 (the binding exposes none)' },
    ],
    settings: { rapier: rapierAdapter.settings(spec), jolt: joltAdapter.settings(spec) },
    engineDefaultsRead: { rapier: num(rapierDefaults), jolt: num(joltDefaults) },
  };
}

/* ---------------- table ---------------- */

const fmt = (x: unknown): string => {
  if (x === null || x === undefined) return '—';
  if (typeof x === 'number') {
    if (!Number.isFinite(x)) return String(x);
    const a = Math.abs(x);
    return a !== 0 && (a < 1e-3 || a >= 1e5) ? x.toExponential(2) : String(Number(x.toPrecision(4)));
  }
  return String(x);
};

function table(rec: Record<string, unknown>): string {
  const rows: string[] = ['| Scenario | Measure | Expected | Rapier | Jolt |', '|---|---|---|---|---|'];
  const variants = rec.variants as Array<Record<string, unknown>>;
  for (const v of variants) {
    if (String(v.id).startsWith('s5c-')) continue;
    if (v.refused) {
      rows.push(
        `| ${v.scenario} ${v.id} | refused | | ${JSON.stringify((v.refused as Record<string, unknown>).rapier ?? 'runs')} | ${JSON.stringify((v.refused as Record<string, unknown>).jolt ?? 'runs')} |`,
      );
      continue;
    }
    for (const m of v.measures as Array<Record<string, unknown>>)
      rows.push(`| ${v.scenario} ${v.id} | ${m.name}${m.unit ? ` (${m.unit})` : ''} | ${fmt(m.expected)} | ${fmt(m.rapier)} | ${fmt(m.jolt)} |`);
    const qc = v.qc as Record<SolverName, { fail: string[]; warn: string[] }>;
    const q = (s: SolverName) => (qc[s].fail.length ? `fail ${qc[s].fail.join(' ')}` : 'pass') + (qc[s].warn.length ? `; warn ${qc[s].warn.join(' ')}` : '');
    rows.push(`| ${v.scenario} ${v.id} | FAE physical QC${v.contactsRun ? ' (contacts not recorded: no P02)' : ''} | pass | ${q('rapier')} | ${q('jolt')} |`);
    const t = v.timing as Record<string, { msPerStepMedian: number; msPerStepMin: number }> | undefined;
    if (t)
      rows.push(
        `| ${v.scenario} ${v.id} | ms/step, median (min) of ${(t as unknown as { runs: number }).runs} | | ${fmt(t.rapier.msPerStepMedian)} (${fmt(t.rapier.msPerStepMin)}) | ${fmt(t.jolt.msPerStepMedian)} (${fmt(t.jolt.msPerStepMin)}) |`,
      );
    type ContactsRun = {
      msPerStep: number;
      largestPenetrationMm: number;
      largestRestingPenetrationMm: number;
      restingPairsOver5mm: number;
      geometricLargestRestingOverlapMm: number | null;
      geometricOverlapOfEngineDeepestRestingPair: { overlapMm: number } | null;
      qc: { fail: string[]; warn: string[] };
    };
    const c = v.contactsRun as Record<SolverName, ContactsRun> | undefined;
    if (c) {
      const row = (what: string, expected: string, f: (x: ContactsRun) => unknown) => rows.push(`| ${v.scenario} ${v.id} | ${what} | ${expected} | ${fmt(f(c.rapier))} | ${fmt(f(c.jolt))} |`);
      row('with contact recording: ms/step', '', (x) => x.msPerStep);
      row('engine-reported largest penetration, any pair, any time (mm)', '', (x) => x.largestPenetrationMm);
      row('engine-reported largest resting penetration at the end (mm)', '≤ 5', (x) => x.largestRestingPenetrationMm);
      row('resting pairs with engine-reported penetration > 5 mm at the end', '0', (x) => x.restingPairsOver5mm);
      row('geometric overlap of that deepest engine-reported resting pair (mm)', '', (x) => x.geometricOverlapOfEngineDeepestRestingPair?.overlapMm);
      row('geometric largest overlap of any resting pair at the end (separating axes) (mm)', '≤ 5', (x) => x.geometricLargestRestingOverlapMm);
      row('FAE physical QC with contacts recorded', 'pass', (x) => (x.qc.fail.length ? `fail ${x.qc.fail.join(' ')}` : 'pass') + (x.qc.warn.length ? `; warn ${x.qc.warn.join(' ')}` : ''));
    }
    const mem = v.memory as Record<SolverName, Record<string, number | null>> | undefined;
    if (mem) {
      const w = (s: SolverName) => (s === 'jolt' ? `${fmt(mem.jolt.worldJoltHeapUsedMB)} MB heap used` : `${fmt(mem.rapier.worldWasmGrowthMB)} MB linear memory growth`);
      rows.push(`| ${v.scenario} ${v.id} | world memory (fresh process) | | ${w('rapier')} | ${w('jolt')} |`);
    }
    const rp = v.replay as
      Record<SolverName, { distinctHashes: number; resumed: Array<{ stateHashEqual: boolean; samplesDiffering: number; eventsEqual: boolean }>; freshProcessHashEqual: unknown }> | undefined;
    if (rp) {
      const d = (s: SolverName) => {
        const x = rp[s];
        const res = x.resumed.every((y) => y.stateHashEqual && y.samplesDiffering === 0 && y.eventsEqual);
        return `${x.distinctHashes === 1 ? 'same hash' : `${x.distinctHashes} hashes`} in-process; resume ×${x.resumed.length} ${res ? 'bit-exact' : 'DIFFERS'}; fresh process ${x.freshProcessHashEqual === true ? 'same' : String(x.freshProcessHashEqual)}`;
      };
      rows.push(`| S9 ${v.id} | replay | identical | ${d('rapier')} | ${d('jolt')} |`);
    }
  }
  // the tunnelling sweep as one matrix row per shape and CCD setting
  const sweep = variants.filter((v) => String(v.id).startsWith('s5c-'));
  for (const shape of ['sphere', 'box'])
    for (const mode of ['discrete', 'ccd']) {
      const cell = (s: SolverName) =>
        SWEEP_SPEEDS.map((sp) => {
          const v = sweep.find((x) => x.id === `s5c-${shape}-${sp}-${mode}`);
          const ms = v?.measures as Array<Record<string, unknown>> | undefined;
          if (!ms) return `${sp}:—`;
          const reached = ms.find((x) => x.name === 'speed after the first step')?.[s] as number | undefined;
          const capped = reached !== undefined && reached < sp * 0.999 ? ` (capped at ${fmt(reached)})` : '';
          return `${sp}:${ms[0][s] ? 'THROUGH' : 'stops'}${capped}`;
        }).join(' ');
      rows.push(`| S5 s5c-${shape}-${mode} | tunnelling at ${SWEEP_SPEEDS.join('/')} m/s, 5 mm wall | stops | ${cell('rapier')} | ${cell('jolt')} |`);
    }
  const s8 = rec.repeat as Record<string, Record<string, unknown>> | undefined;
  if (s8?.rapier) {
    const r = (s: SolverName) => s8[s] as Record<string, Record<string, number> | number | boolean | string>;
    const cyc = (s: SolverName, k: 'freshCycle' | 'restoreCycle') =>
      `${fmt((r(s)[k] as Record<string, number>).medianMs)} ms (min ${fmt((r(s)[k] as Record<string, number>).minMs)}, first ${fmt((r(s)[k] as Record<string, number>).firstMs)})`;
    rows.push(`| S8 s8-pile-40 | create → run 1 s → dispose, per cycle | | ${cyc('rapier', 'freshCycle')} | ${cyc('jolt', 'freshCycle')} |`);
    rows.push(`| S8 s8-pile-40 | restore step-0 snapshot → run → dispose, per cycle | | ${cyc('rapier', 'restoreCycle')} | ${cyc('jolt', 'restoreCycle')} |`);
    const g = (s: SolverName) => r(s).growthFromCycle10 as Record<string, number>;
    rows.push(
      `| S8 s8-pile-40 | growth cycle 10 → ${(s8.setup as Record<string, number>).cycles}: JS heap / RSS / WASM linear memory (MB) | 0 | ${fmt(g('rapier').jsHeapUsedMB)} / ${fmt(g('rapier').rssMB)} / ${fmt(g('rapier').wasmLinearMemoryMB)} | ${fmt(g('jolt').jsHeapUsedMB)} / ${fmt(g('jolt').rssMB)} / ${fmt(g('jolt').wasmLinearMemoryMB)} (Jolt heap used ${fmt(g('jolt').joltHeapUsedMB)}) |`,
    );
    rows.push(`| S8 s8-pile-40 | every fresh and restored run gives one hash | yes | ${fmt(r('rapier').restoredEqualsFresh)} | ${fmt(r('jolt').restoredEqualsFresh)} |`);
    for (const s of SOLVERS) {
      const rec2 = s8[`${s}Recovery`] as { cases?: Array<{ case: string; outcome: string; after: string }> } | undefined;
      if (!rec2?.cases) continue;
      for (const c of rec2.cases)
        rows.push(`| S8 recovery (${s}) | ${c.case} | refused, next run identical | ${s === 'rapier' ? `${c.outcome}; ${c.after}` : ''} | ${s === 'jolt' ? `${c.outcome}; ${c.after}` : ''} |`);
    }
  }
  return rows.join('\n');
}

/* ---------------- main ---------------- */

async function main() {
  if (argv[0] === '--child') return child(argv[1], argv[2] as SolverName);
  if (argv[0] === '--child-recovery') return childRecovery(argv[1] as SolverName);
  const tableOf = opt('--table');
  if (tableOf) {
    process.stdout.write(`${table(JSON.parse(readFileSync(tableOf, 'utf8')) as Record<string, unknown>)}\n`);
    return;
  }
  const runs = Number(opt('--runs') ?? 5);
  const cycles = Number(opt('--cycles') ?? 200);
  const only = opt('--only')?.split(',');
  const children = !argv.includes('--no-children');
  const write = opt('--write');
  if (!(runs >= 1) || !(cycles >= 1)) throw new Error('--runs and --cycles take a positive number');
  const startedAt = new Date().toISOString();
  const atStart = loadInfo();
  const loadMs = { rapier: sig(await load('rapier'), 4), jolt: sig(await load('jolt'), 4) };
  const map = await mapping();
  const variants: Array<Record<string, unknown>> = [];
  for (const v of VARIANTS) if (!only || only.includes(v.id)) variants.push(await runVariant(v, runs, children));
  const repeat = !only || only.includes('s8') ? await repeatAndReset(cycles, children) : undefined;
  const git = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
  const dirty = spawnSync('git', ['status', '--porcelain', '--', 'src/engines/physics'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim() !== '';
  const record = {
    schema: SCHEMA,
    command: COMMAND,
    startedAt,
    finishedAt: new Date().toISOString(),
    source: { commit: git, physicsEngineChangedSinceCommit: dirty, harness: linesOf(path.relative(ROOT, SELF).split(path.sep).join('/')) },
    environment: {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      memoryGB: sig(os.totalmem() / 2 ** 30, 3),
      atStart,
      atEnd: loadInfo(),
      note: 'Shared cloud container: other jobs may run on the same vCPUs. Timings are median and minimum of interleaved runs; the load average before each timing block is in timing.load.',
    },
    timingMethod: `median and minimum of ${runs} runs per scenario and solver, interleaved (the order alternates), a GC before each run; simulateMs = the whole simulate() call; msPerStep = FAE's perf.msPerStep (world build + steps + FAE's sampling, divided by the steps). Module load (first call in this process): Rapier ${loadMs.rapier} ms, Jolt ${loadMs.jolt} ms.`,
    memoryMethod:
      'process.memoryUsage() plus the size of each solver’s WebAssembly linear memory, captured by wrapping WebAssembly.instantiate. World memory is measured in a fresh child process that loads one solver. Jolt runs in a fixed 128 MB heap, so its world figure is the heap in use (Jolt’s free-memory count); Rapier’s linear memory grows in 64 KiB pages and never shrinks, so its world figure is the growth of that memory, a lower bound on what the world uses.',
    scenarios: SCENARIO_TITLES,
    mapping: map,
    variants,
    repeat,
    integration: integration(variants),
  };
  const text = JSON.stringify(record, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? String(x) : x), 2);
  if (write) writeFileSync(path.resolve(write), `${text}\n`);
  process.stdout.write(`${table(record)}\n`);
}

await main();
