/**
 * Jolt adapter (optional second rigid-body solver, docs/physics/JOLT_ADAPTER.md): loading and recovery, the capability
 * refusals, every benchmark scenario Jolt admits with the analytic tolerances of the Rapier tests, exact determinism,
 * snapshot/restore and reset, memory over many worlds, and regressions for mapping bugs found while building it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  joltAdapter,
  joltRefusals,
  loadJolt,
  JOLT_CAPABILITIES,
  JOLT_MAX_BODIES,
  JOLT_MAX_CONTACT_CONSTRAINTS,
  JOLT_MIN_RESTITUTION_SPEED,
  JOLT_PENETRATION_SLOP,
  JOLT_VERSION,
} from '../src/engines/physics/adapters/jolt.js';
import { rapierAdapter } from '../src/engines/physics/adapters/rapier.js';
import { parseWorld, type ContactEvent, type PhysicsWorldInput, type PhysicsWorldSpec } from '../src/engines/physics/contracts.js';
import { jointMetrics } from '../src/engines/physics/qc.js';
import { SCENARIOS, runScenario } from '../src/engines/physics/scenarios.js';
import { simulate } from '../src/engines/physics/simulate.js';
import { refusalsOf, type SolverInstance } from '../src/engines/physics/solver.js';
import { DEFAULT_SOLVER, SOLVERS, solverAdapter } from '../src/engines/physics/solvers.js';
import { stateHash } from '../src/engines/physics/fingerprint.js';
import { samplePath } from '../src/engines/physics/time.js';

const T = 60_000;
const JOLT = { adapter: joltAdapter };
const scenario = (id: string) => SCENARIOS.find((s) => s.id === id)!;
type BodyInput = NonNullable<PhysicsWorldInput['bodies']>[number];
type MotorInput = NonNullable<NonNullable<PhysicsWorldInput['joints']>[number]['motor']>;
const ground: BodyInput = { id: 'ground', motion: 'fixed', position: [0, -0.5, 0], colliders: [{ shape: { type: 'box', halfExtents: [5, 0.5, 5] }, material: 'concrete' }] };
const ONE_SECOND = { durationS: 1 };

/** f2 without its cloth: 40 tumbling boxes of two materials and a hinged flap (2 s) */
const rigidMixed = { ...(scenario('f2-determinism-mixed').spec as PhysicsWorldInput), id: 'f2-rigid', cloths: [] } satisfies PhysicsWorldInput;

/** a kinematic hand grips a cup for a while (fixed joint) and the cup gets tied to a box (spherical joint) */
const grab = {
  id: 'grab',
  time: { durationS: 1.5 },
  bodies: [
    ground,
    {
      id: 'hand',
      motion: 'kinematic',
      position: [0, 0.2, 0],
      path: [
        { t: 0, position: [0, 0.2, 0] },
        { t: 1.5, position: [1, 1.5, 0] },
      ],
      colliders: [{ shape: { type: 'sphere', radius: 0.05 }, material: 'steel', collidesWith: [] }],
    },
    { id: 'cup', motion: 'dynamic', position: [0, 0.05, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.05, 0.05, 0.05] }, material: 'aluminium' }] },
    { id: 'box', motion: 'dynamic', position: [0.5, 0.1, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'concrete' }] },
  ],
  joints: [
    { id: 'grip', type: 'fixed', bodyA: 'hand', bodyB: 'cup', anchor: [0, 0.1, 0], window: { fromS: 0.3, untilS: 1.0, attach: 'at-activation' } },
    { id: 'tie', type: 'spherical', bodyA: 'cup', bodyB: 'box', anchor: [0.3, 0.1, 0], window: { fromS: 0.5 } },
  ],
} satisfies PhysicsWorldInput;

const run = async (inst: SolverInstance, spec: PhysicsWorldSpec, from: number, to: number) => {
  for (let k = from + 1; k <= to; k++) inst.step(k / spec.time.stepHz);
};

describe('loadJolt (mocked module)', () => {
  afterEach(() => {
    vi.doUnmock('jolt-physics/wasm-compat');
    vi.resetModules();
  });

  it('retries after a rejected load and reuses a successful one', async () => {
    let calls = 0;
    const factory = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('transient wasm instantiation failure');
      return { marker: 'mock-jolt' };
    });
    vi.resetModules();
    vi.doMock('jolt-physics/wasm-compat', () => ({ default: factory }));
    const { loadJolt: load } = await import('../src/engines/physics/adapters/jolt.js');
    await expect(load()).rejects.toThrow('transient wasm instantiation failure');
    expect(((await load()) as unknown as { marker: string }).marker).toBe('mock-jolt');
    await load();
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('names the optional package when it cannot be imported', async () => {
    vi.resetModules();
    vi.doMock('jolt-physics/wasm-compat', () => {
      throw new Error("Cannot find package 'jolt-physics'");
    });
    const { loadJolt: load } = await import('../src/engines/physics/adapters/jolt.js');
    await expect(load()).rejects.toThrow(`optional dependency jolt-physics@${JOLT_VERSION}`);
  });

  it('refuses an unsupported spec before it loads the module', async () => {
    const factory = vi.fn(async () => ({}));
    vi.resetModules();
    vi.doMock('jolt-physics/wasm-compat', () => ({ default: factory }));
    const { joltAdapter: adapter } = await import('../src/engines/physics/adapters/jolt.js');
    const cloth = parseWorld(scenario('e1-cloth-hang').spec);
    await expect(adapter.create(cloth)).rejects.toThrow(/jolt cannot run e1-cloth-hang:\n {2}cloth is not supported/);
    await expect(adapter.restore(cloth, new Uint8Array(8))).rejects.toThrow(/cloth is not supported/);
    expect(factory).not.toHaveBeenCalled();
  });

  it('discards a module that failed inside WebAssembly, and keeps one after an ordinary error', async () => {
    const spec = parseWorld({ id: 'one', time: ONE_SECOND, bodies: [ground] });
    let failure: Error = new WebAssembly.RuntimeError('unreachable executed');
    const factory = vi.fn(async () => ({
      Vec3: function Vec3() {
        throw failure;
      },
    }));
    vi.resetModules();
    vi.doMock('jolt-physics/wasm-compat', () => ({ default: factory }));
    const { joltAdapter: adapter, loadJolt: load } = await import('../src/engines/physics/adapters/jolt.js');
    await expect(adapter.create(spec)).rejects.toThrow('unreachable executed');
    await load();
    expect(factory).toHaveBeenCalledTimes(2);
    failure = new Error('a plain error');
    await expect(adapter.create(spec)).rejects.toThrow('a plain error');
    await load();
    expect(factory).toHaveBeenCalledTimes(2);
  });
});

describe('Jolt adapter: capabilities and refusals', () => {
  it('declares what it cannot do, and refuses exactly the scenarios that need it', () => {
    expect(JOLT_CAPABILITIES).toMatchObject({ cloth: false, softBodiesFem: false, reducedJoints: [], crossPlatformDeterminism: false, snapshot: true });
    const refused = SCENARIOS.filter((s) => joltRefusals(parseWorld(s.spec)).length).map((s) => s.id);
    expect(refused).toEqual(['c2-chain-reduced-vs-maximal', 'e1-cloth-hang', 'e2-cloth-drape', 'f1-fem-hanging-bar', 'f2-determinism-mixed']);
    expect(joltRefusals(parseWorld(scenario('c2-chain-reduced-vs-maximal').spec))[0]).toMatch(/spherical joints in reduced coordinates are not supported/);
    expect(joltRefusals(parseWorld(scenario('f1-fem-hanging-bar').spec))).toContain('FEM soft bodies are not supported');
    for (const s of SCENARIOS) expect(refusalsOf(joltAdapter, parseWorld(s.spec))).toEqual(joltRefusals(parseWorld(s.spec)));
    // Rapier declares no refusals of its own: its capability table decides
    expect(refusalsOf(rapierAdapter, parseWorld(scenario('e1-cloth-hang').spec))).toEqual([]);
  });

  it('refuses what this adapter cannot map, with the reason', () => {
    const box = { shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'steel' } as const;
    const reasons = joltRefusals(
      parseWorld({
        id: 'odd',
        time: ONE_SECOND,
        bodies: [
          ground,
          { id: 'half-sensor', motion: 'dynamic', position: [0, 1, 0], colliders: [box, { ...box, sensor: true }] },
          { id: 'two-layers', motion: 'dynamic', position: [1, 1, 0], colliders: [box, { ...box, layer: 'debris' }] },
          {
            id: 'moving-mesh',
            motion: 'kinematic',
            position: [2, 1, 0],
            path: [{ t: 0, position: [2, 1, 0] }],
            colliders: [
              {
                shape: {
                  type: 'trimesh',
                  vertices: [
                    [0, 0, 0],
                    [1, 0, 0],
                    [0, 0, 1],
                  ],
                  indices: [[0, 1, 2]],
                },
                material: 'steel',
              },
            ],
          },
          { id: 'wheel', motion: 'dynamic', position: [3, 1, 0], colliders: [box] },
          { id: 'spinner', motion: 'dynamic', position: [4, 1, 0], angularVelocity: [0, 500, 0], colliders: [box] },
        ],
        joints: [{ id: 'axle', type: 'revolute', bodyA: 'ground', bodyB: 'wheel', anchor: [3, 1, 0], axis: [0, 0, 1], limits: [-4, 4] }],
      }),
    );
    expect(reasons).toEqual([
      expect.stringMatching(/^half-sensor: sensor and solid colliders on one body/),
      expect.stringMatching(/^two-layers: colliders on different collision layers/),
      expect.stringMatching(/^moving-mesh: a kinematic triangle mesh/),
      expect.stringMatching(/^axle: revolute limits wider than one turn/),
      // 0.25π · 240 Hz · 1 substep
      'spinner: initial angular speed 500 rad/s is above the Jolt cap of 188.5 rad/s (a quarter turn per collision step; raise stepHz or substeps)',
    ]);
    const crowd = parseWorld({
      id: 'crowd',
      time: ONE_SECOND,
      bodies: Array.from({ length: JOLT_MAX_BODIES + 1 }, (_, i) => ({ id: `b${i}`, motion: 'fixed', position: [i, 0, 0], colliders: [box] })),
    });
    expect(joltRefusals(crowd)).toEqual([`${JOLT_MAX_BODIES + 1} bodies: the Jolt world is set up for at most ${JOLT_MAX_BODIES}`]);
  });

  it('is chosen only by name: Rapier stays the default', () => {
    expect(DEFAULT_SOLVER).toBe('rapier');
    expect(solverAdapter()).toBe(rapierAdapter);
    expect(solverAdapter('jolt')).toBe(joltAdapter);
    expect(Object.keys(SOLVERS)).toEqual(['rapier', 'jolt']);
    expect(() => solverAdapter('bullet')).toThrow("unknown physics solver 'bullet' (known: rapier, jolt)");
    expect(joltAdapter.identity).toEqual({ id: 'jolt', package: 'jolt-physics/wasm-compat', version: JOLT_VERSION });
  });

  it(
    'records the Jolt defaults it keeps as they are in the loaded module, and the ones it changes',
    async () => {
      const J = await loadJolt();
      const ps = new J.PhysicsSettings();
      const recorded = joltAdapter.settings(parseWorld({ id: 'x', time: ONE_SECOND }));
      expect(recorded).toMatchObject({
        positionIterations: ps.mNumPositionSteps,
        // changed: Jolt's defaults are 1 m/s and 2 cm
        minVelocityForRestitution: JOLT_MIN_RESTITUTION_SPEED,
        penetrationSlopM: JOLT_PENETRATION_SLOP,
      });
      expect(ps.mMinVelocityForRestitution).toBe(1);
      expect(ps.mPenetrationSlop).toBeCloseTo(0.02, 6);
      // Jolt stores floats: 0.02 reads back as 0.0199999995…
      expect(recorded.baumgarte).toBeCloseTo(ps.mBaumgarte, 6);
      expect(recorded.speculativeContactDistanceM).toBeCloseTo(ps.mSpeculativeContactDistance, 6);
      J.destroy(ps);
    },
    T,
  );

  it(
    'leaves the default on Rapier: simulate() without an adapter never loads Jolt',
    async () => {
      const r = await simulate(parseWorld({ id: 'plain', time: { durationS: 0.1 }, bodies: [ground] }));
      expect(r.solver.id).toBe('rapier');
      expect(r.warnings.some((w) => /jolt/i.test(w))).toBe(false);
    },
    T,
  );
});

describe('Jolt adapter: benchmark scenarios (the analytic tolerances of the Rapier tests)', () => {
  for (const id of [
    'a1-free-fall',
    'a2-incline-friction',
    'a3-restitution',
    'a4-stack',
    'a5-sliding-stop',
    'a6-free-rotation',
    'b1-ccd-thin-wall',
    'b2-layers-and-sensor',
    'c1-pendulum',
    'c3-hinge-limit-motor',
  ]) {
    it(
      `benchmark ${id} meets its analytic expectation and the physical QC`,
      async () => {
        const { report, result } = await runScenario(scenario(id), JOLT);
        const bad = [...report.measurements.filter((m) => !m.pass).map((m) => `${m.name}: ${m.measured}`), ...report.qc.filter((q) => q.status === 'fail').map((q) => `${q.id}: ${q.measured}`)];
        expect(bad).toEqual([]);
        expect(result.solver.id).toBe('jolt');
      },
      T,
    );
  }
});

describe('Jolt adapter: determinism, snapshots and reset', () => {
  it(
    'is bit-for-bit repeatable, and a run resumed from a checkpoint ends in the same state',
    async () => {
      let snap: { step: number; snapshot: Uint8Array } | undefined;
      const a = await simulate(rigidMixed, { ...JOLT, checkpointSteps: [240], onCheckpoint: (step, snapshot) => (snap = { step, snapshot }) });
      const b = await simulate(rigidMixed, JOLT);
      const c = await simulate(rigidMixed, { ...JOLT, resume: snap });
      expect(a.nonFinite).toBe(false);
      expect(b.stateHash).toBe(a.stateHash);
      expect(c.stateHash).toBe(a.stateHash);
      expect(c.resumedFromStep).toBe(240);
      expect(c.samples.at(-1)).toEqual(a.samples.at(-1));
    },
    T,
  );

  it(
    'resumes time-windowed joints from any checkpoint: same state, same events after it',
    async () => {
      const spec = parseWorld(grab);
      const full = await simulate(spec, JOLT);
      expect(full.events.length).toBeGreaterThan(0);
      // 0.42 s: grip held; 0.63 s: grip and tie; 1.08 s: grip released, tie held
      for (const at of [100, 150, 260]) {
        let snap: { step: number; snapshot: Uint8Array } | undefined;
        const a = await simulate(spec, { ...JOLT, checkpointSteps: [at], onCheckpoint: (step, snapshot) => (snap = { step, snapshot }) });
        const b = await simulate(spec, { ...JOLT, resume: snap });
        expect(a.stateHash).toBe(full.stateHash);
        expect(b.stateHash).toBe(full.stateHash);
        expect(b.events).toEqual(full.events.filter((e) => e.t > at / spec.time.stepHz + 1e-9));
      }
    },
    T,
  );

  it(
    'reset: a step-0 snapshot restored, or a fresh world, replays the same run',
    async () => {
      const spec = parseWorld(rigidMixed);
      const first = await joltAdapter.create(spec);
      const zero = first.snapshot();
      await run(first, spec, 0, 120);
      const hash = stateHash(first.state());
      first.dispose();
      const restored = await joltAdapter.restore(spec, zero);
      await run(restored, spec, 0, 120);
      expect(stateHash(restored.state())).toBe(hash);
      restored.dispose();
      const fresh = await joltAdapter.create(spec);
      await run(fresh, spec, 0, 120);
      expect(stateHash(fresh.state())).toBe(hash);
      fresh.dispose();
      expect(() => fresh.state()).toThrow('jolt instance used after dispose()');
      fresh.dispose();
    },
    T,
  );

  it(
    'refuses a snapshot of another world and bytes that are not a snapshot',
    async () => {
      const spec = parseWorld(rigidMixed);
      const inst = await joltAdapter.create(spec);
      const snap = inst.snapshot();
      inst.dispose();
      await expect(joltAdapter.restore(parseWorld({ ...rigidMixed, id: 'other' }), snap)).rejects.toThrow(/does not belong to other/);
      await expect(joltAdapter.restore(spec, new Uint8Array([255, 255, 255, 255, 0]))).rejects.toThrow(/not a jolt snapshot/);
      const cut = snap.slice(0, snap.length - 16);
      await expect(joltAdapter.restore(spec, cut)).rejects.toThrow(/could not restore the snapshot of f2-rigid/);
      // the module is still usable after the refusals
      const again = await joltAdapter.restore(spec, snap);
      again.step(1 / spec.time.stepHz);
      again.dispose();
    },
    T,
  );

  it(
    'refuses a snapshot of the other solver, or with no solver in its header, with a message that names it',
    async () => {
      const spec = parseWorld(rigidMixed);
      const r = await rapierAdapter.create(spec);
      const fromRapier = r.snapshot();
      r.dispose();
      const j = await joltAdapter.create(spec);
      const fromJolt = j.snapshot();
      j.dispose();
      // a header only, as an older snapshot had it (no solver, no world) or as JSON null
      const header = (meta: unknown) => {
        const m = new TextEncoder().encode(JSON.stringify(meta));
        const out = new Uint8Array(4 + m.length);
        new DataView(out.buffer).setUint32(0, m.length, true);
        out.set(m, 4);
        return out;
      };
      await expect(joltAdapter.restore(spec, fromRapier)).rejects.toThrow('not a jolt snapshot (a rapier snapshot of f2-rigid)');
      await expect(rapierAdapter.restore(spec, fromJolt)).rejects.toThrow('not a rapier snapshot (a jolt snapshot of f2-rigid)');
      for (const meta of [{ stepIndex: 0 }, null]) {
        await expect(joltAdapter.restore(spec, header(meta))).rejects.toThrow('not a jolt snapshot (no solver in its header)');
        await expect(rapierAdapter.restore(spec, header(meta))).rejects.toThrow('not a rapier snapshot (no solver in its header)');
      }
      // each still restores its own
      for (const [adapter, snap] of [
        [joltAdapter, fromJolt],
        [rapierAdapter, fromRapier],
      ] as const) {
        const again = await adapter.restore(spec, snap);
        again.step(1 / spec.time.stepHz);
        again.dispose();
      }
    },
    T,
  );

  it(
    'refuses a snapshot of a changed world with the same id and counts (gravity, a body’s shape)',
    async () => {
      const spec = parseWorld(rigidMixed);
      const inst = await joltAdapter.create(spec);
      for (let k = 0; k < 10; k++) inst.step(1 / spec.time.stepHz);
      const snap = inst.snapshot();
      inst.dispose();
      const box = rigidMixed.bodies!.findIndex((b) => b.motion === 'dynamic' && b.colliders[0].shape.type === 'box');
      const bigger = rigidMixed.bodies!.map((b, i) =>
        i === box ? { ...b, colliders: [{ ...b.colliders[0], shape: { type: 'box' as const, halfExtents: [0.4, 0.4, 0.4] as [number, number, number] } }] } : b,
      );
      for (const changed of [parseWorld({ ...rigidMixed, gravity: [0, -1.62, 0] }), parseWorld({ ...rigidMixed, bodies: bigger })]) {
        expect([changed.id, changed.bodies.length, changed.joints.length]).toEqual([spec.id, spec.bodies.length, spec.joints.length]);
        await expect(joltAdapter.restore(changed, snap)).rejects.toThrow(/does not belong to f2-rigid/);
      }
      // the same spec, parsed again, still restores
      const again = await joltAdapter.restore(parseWorld(rigidMixed), snap);
      again.step(1 / spec.time.stepHz);
      again.dispose();
    },
    T,
  );

  it(
    'frees every world: 200 create/snapshot/restore/dispose cycles do not grow the WebAssembly heap',
    async () => {
      const J = await loadJolt();
      const spec = parseWorld(rigidMixed);
      const free = () => J.JoltInterface.prototype.sGetFreeMemory();
      let after10 = 0;
      let live = 0;
      let freed = 0;
      for (let i = 1; i <= 200; i++) {
        const inst = await joltAdapter.create(spec);
        await run(inst, spec, 0, 3);
        const snap = inst.snapshot();
        if (i === 1) live = free();
        inst.dispose();
        if (i === 1) freed = free();
        const back = await joltAdapter.restore(spec, snap);
        await run(back, spec, 3, 4);
        back.dispose();
        if (i === 10) after10 = free();
      }
      // the measure sees a world (a live world holds megabytes; disposing it gives them back) ...
      expect(freed - live).toBeGreaterThan(1e6);
      // ... and 190 more cycles after the allocator warmed up leave the heap as free as it was
      expect(free()).toBeGreaterThanOrEqual(after10);
    },
    T,
  );
});

describe('Jolt adapter: regressions found while building it', () => {
  it(
    'a body spinning off its principal axes precesses as in Rapier (Jolt applies no gyroscopic torque by default)',
    async () => {
      const spin = {
        id: 'spin',
        gravity: [0, 0, 0],
        time: { durationS: 2 },
        record: { contacts: false },
        bodies: [
          {
            id: 'hammer',
            motion: 'dynamic',
            position: [0, 0.6, 0],
            rotation: [0, 0, Math.sin(0.3), Math.cos(0.3)],
            angularVelocity: [0, 1, 2],
            colliders: [
              { shape: { type: 'cylinder', halfHeight: 0.3, radius: 0.02 }, material: 'aluminium' },
              { shape: { type: 'box', halfExtents: [0.08, 0.04, 0.04] }, material: 'steel', offset: { position: [0, 0.3, 0], rotation: [0, 0, 0, 1] } },
            ],
          },
        ],
      } satisfies PhysicsWorldInput;
      const j = (await simulate(spin, JOLT)).samples.at(-1)!.bodies.hammer;
      const r = (await simulate(spin)).samples.at(-1)!.bodies.hammer;
      j.w.forEach((w, k) => expect(Math.abs(w - r.w[k])).toBeLessThan(0.01));
      expect(Math.abs(j.w[0])).toBeGreaterThan(0.1);
      expect(Math.hypot(...j.p.map((p, k) => p - r.p[k]))).toBeLessThan(0.001);
    },
    T,
  );

  it(
    'spherical joint motors hold a pose and reach a far target about the axis it names',
    async () => {
      const arm = (motor: MotorInput | undefined, gravity = true) =>
        simulate(
          {
            id: 'arm',
            ...(gravity ? {} : { gravity: [0, 0, 0] }),
            time: { durationS: gravity ? 1 : 3 },
            bodies: [
              { id: 'base', motion: 'fixed', position: [0, 0, 0], colliders: [{ shape: { type: 'sphere', radius: 0.01 }, material: 'steel', collidesWith: [] }] },
              { id: 'arm', motion: 'dynamic', position: [0.5, 0, 0], massKg: 1, colliders: [{ shape: { type: 'box', halfExtents: [0.5, 0.05, 0.05] }, material: 'aluminium', collidesWith: [] }] },
            ],
            joints: [{ id: 'shoulder', type: 'spherical', bodyA: 'base', bodyB: 'arm', anchor: [0, 0, 0], motor }],
          },
          JOLT,
        );
      const minY = (r: Awaited<ReturnType<typeof arm>>) => Math.min(...r.samples.map((s) => s.bodies.arm.p[1]));
      expect(minY(await arm(undefined))).toBeLessThan(-0.4);
      expect(minY(await arm({ target: [0, 0, 0], stiffness: 900, damping: 60 }))).toBeGreaterThan(-0.06);
      // 166° about z: the arm's centre goes to 0.5·(cos, sin, 0) of that angle (it went about y before the fix)
      const far = (await arm({ target: [0, 0, 2.9], stiffness: 400, damping: 40 }, false)).samples.at(-1)!.bodies.arm.p;
      expect(Math.hypot(far[0] - 0.5 * Math.cos(2.9), far[1] - 0.5 * Math.sin(2.9), far[2])).toBeLessThan(0.005);
    },
    T,
  );

  it(
    'hinge limits hold, also limits that do not contain the starting pose',
    async () => {
      for (const limits of [
        [-0.5, 0.5],
        [0.2, 1.0],
      ] as [number, number][]) {
        const spec = parseWorld({
          id: 'door',
          gravity: [0, 0, 0],
          time: { durationS: 1 },
          bodies: [
            { id: 'frame', motion: 'fixed', position: [0, 1, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.02, 1, 0.02] }, material: 'steel', collidesWith: [] }] },
            {
              id: 'door',
              motion: 'dynamic',
              position: [0.4, 1, 0],
              angularVelocity: [0, 6, 0],
              colliders: [{ shape: { type: 'box', halfExtents: [0.4, 1, 0.02] }, material: 'aluminium', collidesWith: [] }],
            },
          ],
          joints: [{ id: 'hinge', type: 'revolute', bodyA: 'frame', bodyB: 'door', anchor: [0, 1, 0], axis: [0, 1, 0], limits }],
        });
        const r = await simulate(spec, JOLT);
        const [, hi] = jointMetrics(spec, r).hingeRange.hinge;
        expect(hi).toBeLessThan(limits[1] + (2 * Math.PI) / 180);
        expect(hi).toBeGreaterThan(limits[1] - (2 * Math.PI) / 180);
      }
    },
    T,
  );

  it(
    'reports the contacts its speculative solver acts on: the bouncing ball and the prop landing are seen',
    async () => {
      const ball = await simulate(scenario('a3-restitution').spec, JOLT);
      const bounces = ball.events.filter((e) => e.type === 'start' && e.a === 'ball' && e.b === 'ground');
      expect(bounces.length).toBe(2);
      expect(bounces[0].t).toBeCloseTo(Math.sqrt((2 * (1 - 0.1)) / 9.80665), 1);
      expect(ball.contacts.find((p) => p.a === 'ball' && p.b === 'ground')?.steps).toBeGreaterThan(0);
      const props = await simulate(scenario('b2-layers-and-sensor').spec, JOLT);
      const land = props.events.find((e) => e.type === 'start' && e.a === 'ground' && e.b === 'prop')!;
      expect(land.t).toBeCloseTo(Math.sqrt((2 * 0.45) / 9.80665), 2);
      expect(props.events.some((e) => e.sensor && e.type === 'stop' && e.a === 'prop' && e.b === 'trigger')).toBe(true);
    },
    T,
  );

  it(
    'spherical joint motors also reach a far twist target (about the joint frame x axis)',
    async () => {
      const r = await simulate(
        {
          id: 'twist',
          gravity: [0, 0, 0],
          time: { durationS: 3 },
          bodies: [
            { id: 'base', motion: 'fixed', position: [0, 0, 0], colliders: [{ shape: { type: 'sphere', radius: 0.01 }, material: 'steel', collidesWith: [] }] },
            { id: 'arm', motion: 'dynamic', position: [0, 0.5, 0], massKg: 1, colliders: [{ shape: { type: 'box', halfExtents: [0.05, 0.5, 0.05] }, material: 'aluminium', collidesWith: [] }] },
          ],
          joints: [{ id: 'shoulder', type: 'spherical', bodyA: 'base', bodyB: 'arm', anchor: [0, 0, 0], motor: { target: [2.9, 0, 0], stiffness: 400, damping: 40 } }],
        },
        JOLT,
      );
      // 166° about x: the arm's centre goes from (0, 0.5, 0) to 0.5·(0, cos, sin) of that angle
      const p = r.samples.at(-1)!.bodies.arm.p;
      expect(Math.hypot(p[0], p[1] - 0.5 * Math.cos(2.9), p[2] - 0.5 * Math.sin(2.9))).toBeLessThan(0.005);
    },
    T,
  );

  it(
    'slider limits and motor hold, also limits that do not contain the starting pose',
    async () => {
      const slide = (limits: [number, number], target: number) =>
        parseWorld({
          id: 'drawer',
          gravity: [0, 0, 0],
          time: { durationS: 2 },
          bodies: [
            { id: 'case', motion: 'fixed', position: [0, 1, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.02, 0.02, 0.02] }, material: 'steel', collidesWith: [] }] },
            { id: 'drawer', motion: 'dynamic', position: [0, 1, 0], massKg: 2, colliders: [{ shape: { type: 'box', halfExtents: [0.2, 0.05, 0.2] }, material: 'aluminium', collidesWith: [] }] },
          ],
          joints: [
            { id: 'rail', type: 'prismatic', bodyA: 'case', bodyB: 'drawer', anchor: [0, 1, 0], axis: [1, 0, 0], limits, motor: { target, stiffness: 400, damping: 40, model: 'acceleration' } },
          ],
        });
      // the motor's target inside the limits, then past the upper limit (the limit wins); the start (0) is outside both
      for (const [limits, target, end] of [
        [[0.2, 0.6], 0.4, 0.4],
        [[0.2, 0.6], 0.9, 0.6],
      ] as [[number, number], number, number][]) {
        const spec = slide(limits, target);
        const r = await simulate(spec, JOLT);
        const xs = r.samples.slice(1).map((s) => s.bodies.drawer.p[0]);
        expect(Math.abs(xs.at(-1)! - end)).toBeLessThan(0.002);
        expect(Math.min(...xs)).toBeGreaterThan(limits[0] - 0.002);
        expect(Math.max(...xs)).toBeLessThan(limits[1] + 0.002);
        // Rapier ends in the same place
        const rp = (await simulate(spec)).samples.at(-1)!.bodies.drawer.p[0];
        expect(Math.abs(xs.at(-1)! - rp)).toBeLessThan(0.002);
      }
    },
    T,
  );

  it(
    'takes the friction of the collider that touches, not of the body’s first collider',
    async () => {
      // a slope of tan θ = 0.65 (gravity tilted instead of the ground): rubber on concrete (mean 0.75) holds, steel on
      // concrete (0.55) slides at g·(sin θ − 0.55·cos θ) ≈ 0.82 m/s², about 0.41 m in a second
      const theta = Math.atan(0.65);
      const sled = (bottom: string, top: string) => ({
        id: 'sled',
        gravity: [9.80665 * Math.sin(theta), -9.80665 * Math.cos(theta), 0] as [number, number, number],
        time: ONE_SECOND,
        bodies: [
          ground,
          {
            id: 'sled',
            motion: 'dynamic' as const,
            position: [0, 0.05, 0] as [number, number, number],
            colliders: [
              // the first collider rides on top and never touches the ground
              {
                shape: { type: 'box' as const, halfExtents: [0.1, 0.05, 0.1] as [number, number, number] },
                material: top,
                offset: { position: [0, 0.1, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
              },
              { shape: { type: 'box' as const, halfExtents: [0.1, 0.05, 0.1] as [number, number, number] }, material: bottom },
            ],
          },
        ],
      });
      for (const adapter of [joltAdapter, rapierAdapter]) {
        const held = (await simulate(sled('rubber', 'steel'), { adapter })).samples.at(-1)!.bodies.sled.p[0];
        const slid = (await simulate(sled('steel', 'rubber'), { adapter })).samples.at(-1)!.bodies.sled.p[0];
        expect(Math.abs(held)).toBeLessThan(0.01);
        expect(slid).toBeGreaterThan(0.35);
        expect(slid).toBeLessThan(0.45);
      }
    },
    T,
  );

  it(
    'bounces below Jolt’s default 1 m/s restitution threshold, and reports the threshold it keeps',
    async () => {
      const drop = (h: number) => ({
        id: 'drop',
        time: { durationS: 0.5, sampleHz: 240 },
        bodies: [
          ground,
          { id: 'ball', motion: 'dynamic' as const, position: [0, 0.1 + h, 0] as [number, number, number], colliders: [{ shape: { type: 'sphere' as const, radius: 0.1 }, material: 'rubber' }] },
        ],
      });
      const rebound = async (h: number, adapter = joltAdapter) => {
        const r = await simulate(drop(h), { adapter });
        return { up: Math.max(...r.samples.map((s) => s.bodies.ball.v[1])), warnings: r.warnings };
      };
      // 1 cm: impact 0.44 m/s, e = 0.7 → 0.31 m/s back up (Rapier 0.286 m/s); at Jolt's default the ball stopped dead
      const jolt = await rebound(0.01);
      const rapier = await rebound(0.01, rapierAdapter);
      expect(jolt.up).toBeGreaterThan(0.2);
      expect(Math.abs(jolt.up - rapier.up)).toBeLessThan(0.05);
      expect(jolt.warnings).toContain(`restitution acts on approach speeds above ${JOLT_MIN_RESTITUTION_SPEED} m/s only: a slower impact does not bounce (Rapier has no threshold)`);
      // 0.2 mm: impact 0.06 m/s, under the threshold: no bounce, as the warning says
      expect((await rebound(0.0002)).up).toBeLessThan(0.01);
    },
    T,
  );
});

describe('Jolt adapter: review findings', () => {
  /** n × n cubes resting on the floor 5 mm apart: about n² floor contacts and 4n² neighbour (speculative) contacts */
  const grid = (n: number, durationS: number): PhysicsWorldInput => ({
    id: `grid-${n}`,
    time: { durationS, sampleHz: 60 },
    record: { contacts: false, energy: false },
    bodies: [
      { id: 'ground', motion: 'fixed', position: [0, -0.5, 0], colliders: [{ shape: { type: 'box', halfExtents: [50, 0.5, 50] }, material: 'concrete' }] },
      ...Array.from({ length: n * n }, (_, i) => ({
        id: `c${i}`,
        motion: 'dynamic' as const,
        position: [(Math.floor(i / n) - n / 2) * 0.105, 0.051, ((i % n) - n / 2) * 0.105] as [number, number, number],
        colliders: [{ shape: { type: 'box' as const, halfExtents: [0.05, 0.05, 0.05] as [number, number, number] }, material: 'polycarbonate' }],
      })),
    ],
  });

  it(
    'stops a run whose contacts reach the contact capacity of Jolt instead of dropping contacts silently, and frees the world',
    async () => {
      const J = await loadJolt();
      const free = () => J.JoltInterface.prototype.sGetFreeMemory();
      expect(new J.JoltSettings().mMaxContactConstraints).toBe(JOLT_MAX_CONTACT_CONSTRAINTS);
      // 45 × 45: about 9 900 contact manifolds per step, under the capacity: it runs and every cube stays on the floor
      const under = await simulate(grid(45, 0.05), JOLT);
      expect(Math.min(...Object.entries(under.samples.at(-1)!.bodies).map(([id, b]) => (id === 'ground' ? Infinity : b.p[1])))).toBeGreaterThan(0.04);
      // 50 × 50: about 12 200; Jolt dropped the floor contacts past 10 240 and 399 cubes fell through the floor in 0.5 s
      const before = free();
      await expect(simulate(grid(50, 0.05), JOLT)).rejects.toThrow(/contact manifolds in one collision step reached Jolt's capacity of 10240/);
      expect(free()).toBeGreaterThanOrEqual(before);
      // the module is still usable
      expect((await simulate(scenario('a1-free-fall').spec, JOLT)).nonFinite).toBe(false);
    },
    T,
  );

  it(
    'frees the world of a run that fails part way (simulate disposes the instance on an error)',
    async () => {
      const J = await loadJolt();
      const free = () => J.JoltInterface.prototype.sGetFreeMemory();
      const spec = parseWorld(rigidMixed);
      await simulate(spec, { ...JOLT, checkpointSteps: [10], onCheckpoint: () => {} });
      const before = free();
      for (let i = 0; i < 3; i++)
        await expect(
          simulate(spec, {
            ...JOLT,
            checkpointSteps: [10],
            onCheckpoint: () => {
              throw new Error('disk full');
            },
          }),
        ).rejects.toThrow('disk full');
      // each leaked world would hold about 20 MB of the fixed 128 MB heap
      expect(free()).toBeGreaterThanOrEqual(before);
    },
    T,
  );

  it(
    'maps substeps, damping, mass overrides, force motors and kinematic paths as Rapier and the analytic values do',
    async () => {
      const both = async (spec: PhysicsWorldInput) => ({ jolt: await simulate(spec, JOLT), rapier: await simulate(spec) });
      // substeps: 240 Hz × 4 collision steps is semi-implicit Euler at 1/960 s
      const fall = await simulate({ id: 'fall', time: { durationS: 1, substeps: 4 }, bodies: [{ ...ground, id: 'b', motion: 'dynamic', position: [0, 10, 0] }] }, JOLT);
      expect(fall.samples.at(-1)!.bodies.b.p[1]).toBeCloseTo(10 - (9.80665 * 961) / 960 / 2, 4);
      // damping: Jolt's v·(1 − c·dt) per step, within 0.5 % of Rapier's v / (1 + c·dt)
      const damp = await both({
        id: 'damp',
        gravity: [0, 0, 0],
        time: ONE_SECOND,
        bodies: [
          {
            id: 'b',
            motion: 'dynamic',
            position: [0, 1, 0],
            linearVelocity: [2, 0, 0],
            angularVelocity: [0, 3, 0],
            linearDamping: 0.5,
            angularDamping: 1,
            colliders: [{ shape: { type: 'sphere', radius: 0.1 }, material: 'steel' }],
          },
        ],
      });
      const [dj, dr] = [damp.jolt.samples.at(-1)!.bodies.b, damp.rapier.samples.at(-1)!.bodies.b];
      expect(dj.v[0]).toBeCloseTo(2 * (1 - 0.5 / 240) ** 240, 3);
      expect(dj.w[1]).toBeCloseTo(3 * (1 - 1 / 240) ** 240, 3);
      expect(Math.abs(dj.v[0] - dr.v[0])).toBeLessThan(0.005);
      expect(Math.abs(dj.w[1] - dr.w[1])).toBeLessThan(0.01);
      // massKg: the spec's mass (kinetic energy ½·3·2²) and the shape's inertia scaled to it (a spinning compound body)
      const mass = await both({
        id: 'mass',
        gravity: [0, 0, 0],
        time: { durationS: 0.1 },
        bodies: [
          { id: 'ball', motion: 'dynamic', position: [0, 1, 0], massKg: 3, linearVelocity: [2, 0, 0], colliders: [{ shape: { type: 'sphere', radius: 0.1 }, material: 'steel' }] },
          {
            id: 'dumbbell',
            motion: 'dynamic',
            position: [5, 1, 0],
            massKg: 3,
            angularVelocity: [0, 0, 2],
            colliders: [
              { shape: { type: 'sphere', radius: 0.1 }, material: 'steel', offset: { position: [0.3, 0, 0], rotation: [0, 0, 0, 1] } },
              { shape: { type: 'sphere', radius: 0.1 }, material: 'aluminium', offset: { position: [-0.3, 0, 0], rotation: [0, 0, 0, 1] } },
            ],
          },
        ],
      });
      const ke = (r: Awaited<ReturnType<typeof simulate>>) => r.samples[0].kinetic!;
      expect(ke(mass.rapier)).toBeGreaterThan(6.1);
      expect(Math.abs(ke(mass.jolt) - ke(mass.rapier))).toBeLessThan(1e-3);
      // a force-model hinge motor (N·m/rad) holds a 2 kg, 1 m arm against gravity: static sag m·g·L/2 / k
      const arm = await both({
        id: 'arm',
        time: { durationS: 2 },
        bodies: [
          { id: 'base', motion: 'fixed', position: [0, 1, 0], colliders: [{ shape: { type: 'sphere', radius: 0.01 }, material: 'steel', collidesWith: [] }] },
          { id: 'arm', motion: 'dynamic', position: [0.5, 1, 0], massKg: 2, colliders: [{ shape: { type: 'box', halfExtents: [0.5, 0.02, 0.02] }, material: 'aluminium', collidesWith: [] }] },
        ],
        joints: [{ id: 'h', type: 'revolute', bodyA: 'base', bodyB: 'arm', anchor: [0, 1, 0], axis: [0, 0, 1], motor: { target: 0, stiffness: 200, damping: 20, model: 'force' } }],
      });
      const sag = 1 - 0.5 * Math.sin(9.80665 / 200);
      expect(Math.abs(arm.jolt.samples.at(-1)!.bodies.arm.p[1] - sag)).toBeLessThan(0.001);
      expect(Math.abs(arm.jolt.samples.at(-1)!.bodies.arm.p[1] - arm.rapier.samples.at(-1)!.bodies.arm.p[1])).toBeLessThan(0.001);
      // a kinematic body is where FAE's path sampler puts it, position and rotation, at every sample
      const yaw = (a: number): [number, number, number, number] => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
      const keys = [
        { t: 0, position: [0, 1, 0] as [number, number, number], rotation: yaw(0) },
        { t: 1, position: [2, 1, 1] as [number, number, number], rotation: yaw(1) },
      ];
      const path = await simulate(
        {
          id: 'path',
          gravity: [0, 0, 0],
          time: { durationS: 1, sampleHz: 4 },
          bodies: [{ id: 'k', motion: 'kinematic', position: [0, 1, 0], path: keys, colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'steel' }] }],
        },
        JOLT,
      );
      expect(path.samples.length).toBe(5);
      for (const s of path.samples) {
        const want = samplePath(keys, s.t);
        want.position.forEach((x, i) => expect(s.bodies.k.p[i]).toBeCloseTo(x, 5));
        want.rotation.forEach((x, i) => expect(s.bodies.k.q[i]).toBeCloseTo(x, 5));
      }
    },
    T,
  );

  it(
    'holds a time-windowed joint on a body whose centre of mass is off its origin, as Rapier does',
    async () => {
      // a kinematic hand lifts a hammer-like tool (the heavy head 0.25 m off the tool's origin) by a joint made at 0.1 s
      type WindowInput = NonNullable<NonNullable<PhysicsWorldInput['joints']>[number]['window']>;
      const carry = (type: 'fixed' | 'spherical', window: WindowInput) => ({
        id: 'carry',
        time: ONE_SECOND,
        bodies: [
          {
            id: 'hand',
            motion: 'kinematic' as const,
            position: [0, 0.5, 0] as [number, number, number],
            path: [
              { t: 0, position: [0, 0.5, 0] as [number, number, number] },
              { t: 0.2, position: [0, 0.5, 0] as [number, number, number] },
              { t: 1, position: [0.4, 0.9, 0] as [number, number, number] },
            ],
            colliders: [{ shape: { type: 'sphere' as const, radius: 0.03 }, material: 'steel', collidesWith: [] }],
          },
          {
            id: 'tool',
            motion: 'dynamic' as const,
            position: [0, 0.45, 0] as [number, number, number],
            colliders: [
              { shape: { type: 'box' as const, halfExtents: [0.02, 0.02, 0.02] as [number, number, number] }, material: 'aluminium', collidesWith: [] },
              {
                shape: { type: 'box' as const, halfExtents: [0.05, 0.05, 0.05] as [number, number, number] },
                material: 'steel',
                collidesWith: [],
                offset: { position: [0.25, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
              },
            ],
          },
        ],
        joints: [{ id: 'grip', type, bodyA: 'hand', bodyB: 'tool', anchor: [0, 0.48, 0] as [number, number, number], window }],
      });
      for (const [type, window] of [
        ['fixed', { fromS: 0.1 }],
        ['fixed', { fromS: 0.1, snapY: 0.47 }],
        ['fixed', { fromS: 0.1, attach: 'initial' }],
        ['spherical', { fromS: 0.1, attach: 'initial' }],
      ] as const) {
        const spec = carry(type, window);
        const j = (await simulate(spec, JOLT)).samples.at(-1)!.bodies.tool.p;
        const r = (await simulate(spec)).samples.at(-1)!.bodies.tool.p;
        // measured: 1.6–4.4 mm apart; a frame or anchor mapped wrong puts the tool 4–25 cm off
        expect(Math.hypot(j[0] - r[0], j[1] - r[1], j[2] - r[2])).toBeLessThan(0.01);
      }
    },
    T,
  );

  it(
    'keeps jointed bodies from colliding unless collideConnected, and reports resting contacts as small positive penetrations',
    async () => {
      // two overlapping boxes on a ball joint, no gravity: without contact between them they stay where they are
      const pair = (collideConnected: boolean) =>
        simulate(
          {
            id: 'pair',
            gravity: [0, 0, 0],
            time: { durationS: 0.5 },
            bodies: [
              { id: 'a', motion: 'dynamic', position: [0, 1, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'steel' }] },
              { id: 'b', motion: 'dynamic', position: [0.15, 1, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'steel' }] },
            ],
            joints: [{ id: 'j', type: 'spherical', bodyA: 'a', bodyB: 'b', anchor: [0.075, 1, 0], collideConnected }],
          },
          JOLT,
        );
      const gap = (r: Awaited<ReturnType<typeof pair>>) => {
        const s = r.samples.at(-1)!.bodies;
        return Math.hypot(...s.a.p.map((x, k) => x - s.b.p[k]));
      };
      expect(gap(await pair(false))).toBeCloseTo(0.15, 4);
      expect(gap(await pair(true))).not.toBeCloseTo(0.15, 3);
      // a box resting on the floor: an engine-reported penetration of 0 to the 1 mm slop, at almost every step
      const rest = await simulate(
        {
          id: 'rest',
          time: ONE_SECOND,
          bodies: [ground, { ...ground, id: 'box', motion: 'dynamic', position: [0, 0.1, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'steel' }] }],
        },
        JOLT,
      );
      const c = rest.contacts.find((p) => p.a === 'box' && p.b === 'ground')!;
      expect(c.steps).toBeGreaterThan(230);
      expect(c.lastPenetration).toBeGreaterThanOrEqual(0);
      expect(c.maxPenetration).toBeLessThan(2 * JOLT_PENETRATION_SLOP);
    },
    T,
  );

  it(
    'orders the events of one step by type, then by pair, whatever order Jolt reports the contacts in',
    async () => {
      // five boxes, created in reverse name order, land on the floor in the same step
      const r = await simulate(
        {
          id: 'landing',
          time: { durationS: 0.5 },
          bodies: [
            ground,
            ...['e', 'd', 'c', 'b', 'a'].map((id, i): BodyInput => ({
              id,
              motion: 'dynamic',
              position: [i * 0.5, 0.3, 0],
              colliders: [{ shape: { type: 'box', halfExtents: [0.1, 0.1, 0.1] }, material: 'steel' }],
            })),
          ],
        },
        JOLT,
      );
      const order = (x: ContactEvent, y: ContactEvent) => x.type.localeCompare(y.type) || x.a.localeCompare(y.a) || x.b.localeCompare(y.b);
      const landing = r.events.filter((e) => e.t === r.events[0].t);
      expect(landing.map((e) => `${e.type} ${e.a}/${e.b}`)).toEqual(['start a/ground', 'start b/ground', 'start c/ground', 'start d/ground', 'start e/ground']);
      const steps = new Map<number, ContactEvent[]>();
      for (const e of r.events) steps.set(e.t, [...(steps.get(e.t) ?? []), e]);
      for (const same of steps.values()) expect(same).toEqual([...same].sort(order));
    },
    T,
  );
});
