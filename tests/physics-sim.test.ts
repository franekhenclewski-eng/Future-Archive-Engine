/**
 * Physics engine simulations through the Rapier adapter: determinism, checkpoint/resume, cache, the analytic
 * benchmark scenarios that run in under a second, and regressions for adapter bugs found during Stage III Part I
 * (global stage 4).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { simulate } from '../src/engines/physics/simulate.js';
import { simulateCached } from '../src/engines/physics/cache.js';
import { RENEW_STEPS, rapierAdapter } from '../src/engines/physics/adapters/rapier.js';
import { parseWorld } from '../src/engines/physics/contracts.js';
import { SCENARIOS, runScenario } from '../src/engines/physics/scenarios.js';
import { jointMetrics } from '../src/engines/physics/qc.js';
import { ragdollWorld, type CharacterProxies } from '../src/engines/physics/character.js';
import type { BodySkeleton } from '../src/engines/physics/skeleton.js';

const T = 60_000;

const tumble = {
  id: 'tumble',
  time: { durationS: 0.5 },
  bodies: [
    { id: 'ground', motion: 'fixed', position: [0, -0.5, 0], colliders: [{ shape: { type: 'box', halfExtents: [5, 0.5, 5] }, material: 'concrete' }] },
    ...[0, 1, 2, 3, 4].map((i) => ({
      id: `b${i}`,
      motion: 'dynamic',
      position: [i * 0.05, 0.2 + i * 0.15, 0],
      rotation: [Math.sin(i), 0, 0, Math.cos(i)].map((x, _, q) => x / Math.hypot(...q)),
      colliders: [{ shape: { type: 'box', halfExtents: [0.05, 0.05, 0.05] }, material: i % 2 ? 'rubber' : 'steel' }],
    })),
  ],
};

/** a sheet that falls over a ball held in place (first contact after about 0.1 s), and a stone that bounces beside it */
const draped = {
  id: 'draped',
  time: { durationS: 0.75 },
  bodies: [
    { id: 'ball', motion: 'fixed', position: [0, 0, 0], colliders: [{ shape: { type: 'sphere', radius: 0.15 }, material: 'rubber' }] },
    { id: 'floor', motion: 'fixed', position: [2, -0.1, 0], colliders: [{ shape: { type: 'box', halfExtents: [0.5, 0.1, 0.5] }, material: 'concrete' }] },
    { id: 'stone', motion: 'dynamic', position: [2, 0.8, 0], colliders: [{ shape: { type: 'sphere', radius: 0.04 }, material: 'rubber' }] },
  ],
  cloths: [{ id: 'sheet', grid: { origin: [-0.25, 0.2, -0.25], u: [0.5, 0, 0], v: [0, 0, 0.5], nu: 19, nv: 19 }, material: 'cotton-woven' }],
};

describe('physics simulation (Rapier adapter)', () => {
  it(
    'is bit-for-bit repeatable, and a run resumed from a checkpoint ends in the same state',
    async () => {
      let snap: { step: number; snapshot: Uint8Array } | undefined;
      const a = await simulate(tumble, { checkpointSteps: [60], onCheckpoint: (step, snapshot) => (snap = { step, snapshot }) });
      const b = await simulate(tumble);
      const c = await simulate(tumble, { resume: snap });
      expect(a.nonFinite).toBe(false);
      expect(b.stateHash).toBe(a.stateHash);
      expect(c.stateHash).toBe(a.stateHash);
      expect(c.resumedFromStep).toBe(60);
      expect(a.contacts.some((p) => p.b === 'ground' || p.a === 'ground')).toBe(true);
    },
    T,
  );

  it(
    'a cloth in contact, resumed from a checkpoint, ends in the state and with the events of the uninterrupted run',
    async () => {
      const snaps: Array<{ step: number; snapshot: Uint8Array }> = [];
      const a = await simulate(draped, { checkpointSteps: [60, 150], onCheckpoint: (step, snapshot) => snaps.push({ step, snapshot }) });
      expect(snaps.map((s) => s.step)).toEqual([60, 150]);
      // the sheet falls freely for the first frames and is stretched over the ball at both checkpoints
      expect(a.cloths[0].maxStrain[1]).toBeLessThan(1e-4);
      for (const { step } of snaps) expect(a.cloths[0].maxStrain[step / 10]).toBeGreaterThan(0.005);
      expect(a.events.length).toBeGreaterThan(0);
      for (const resume of snaps) {
        const b = await simulate(draped, { resume });
        expect(b.stateHash).toBe(a.stateHash);
        expect(b.cloths[0].hash).toBe(a.cloths[0].hash);
        expect(b.events).toEqual(a.events.filter((e) => e.t > resume.step / 240 + 1e-9));
      }
      expect(a.solver.settings.contactRenewalSteps).toBe(RENEW_STEPS);
      expect((await simulate(tumble)).solver.settings).not.toHaveProperty('contactRenewalSteps');
    },
    2 * T,
  );

  it(
    'refuses to save a world with cloth off the grid on which a resumed run is exact, and a rigid one nowhere',
    async () => {
      const save = (world: unknown, step: number) => simulate(world, { checkpointSteps: [step], onCheckpoint: () => {} });
      await expect(save(draped, 101)).rejects.toThrow(/draped has cloth or soft bodies and can be saved only every 10 steps.*this is step 101/);
      await expect(save({ ...draped, time: { ...draped.time, warmupS: 1 / 240 } }, 100)).rejects.toThrow(/this is step 101/);
      await save({ ...draped, time: { ...draped.time, warmupS: 1 / 240 } }, 99);
      await save(tumble, 61);
    },
    T,
  );

  it(
    'ends in the recorded states: a rigid scene and one with a cloth in contact',
    async () => {
      // Recorded on x64 Linux. A run that ends elsewhere has another solver build, adapter, scene or arithmetic: find
      // out which before recording it again. No other CPU architecture has been measured.
      expect({ rigid: (await simulate(tumble)).stateHash, cloth: (await simulate(draped)).stateHash }).toEqual({
        rigid: 'c11888a838186b3a7a18c2d3',
        cloth: 'dbd4870026623b12907182ad',
      });
    },
    T,
  );

  it(
    'restore refuses a snapshot of another world (another id; the same id with other gravity or a changed body shape)',
    async () => {
      let snap: { step: number; snapshot: Uint8Array } | undefined;
      const ref = await simulate(tumble, { checkpointSteps: [60], onCheckpoint: (step, snapshot) => (snap = { step, snapshot }) });
      const spec = parseWorld(tumble);
      const bigger = tumble.bodies.map((b) => (b.id === 'b0' ? { ...b, colliders: [{ ...b.colliders[0], shape: { type: 'box', halfExtents: [0.08, 0.08, 0.08] } }] } : b));
      const changed = [parseWorld({ ...tumble, gravity: [0, -1.62, 0] }), parseWorld({ ...tumble, bodies: bigger })];
      for (const c of changed) expect([c.id, c.bodies.length, c.joints.length]).toEqual([spec.id, spec.bodies.length, spec.joints.length]);
      await expect(rapierAdapter.restore(parseWorld({ ...tumble, id: 'other' }), snap!.snapshot)).rejects.toThrow(/rapier snapshot of tumble .*does not belong to other/);
      for (const c of changed) await expect(rapierAdapter.restore(c, snap!.snapshot)).rejects.toThrow(/does not belong to tumble/);
      await expect(simulate({ ...tumble, gravity: [0, -1.62, 0] }, { resume: snap })).rejects.toThrow(/does not belong to tumble/);
      // the same world still resumes to the uninterrupted state: the input, the parsed spec, and its JSON round trip
      for (const same of [tumble, spec, JSON.parse(JSON.stringify(spec)) as unknown]) expect((await simulate(same, { resume: snap })).stateHash).toBe(ref.stateHash);
    },
    T,
  );

  it(
    'reuses a cached result with the same fingerprint and re-simulates when the spec changes',
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-physics-'));
      try {
        const first = await simulateCached(tumble, { root, cache: true });
        const again = await simulateCached(tumble, { root, cache: true });
        expect(first.reused).toBe(false);
        expect(again.reused).toBe(true);
        expect(again.result.stateHash).toBe(first.result.stateHash);
        expect(fs.existsSync(path.join(first.dir, 'result.json'))).toBe(true);
        const changed = await simulateCached({ ...tumble, solver: { iterations: 6 } }, { root, cache: true });
        expect(changed.reused).toBe(false);
        expect(changed.dir).not.toBe(first.dir);
        expect((await simulateCached(tumble, { root, cache: false })).reused).toBe(false);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
    T,
  );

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
        const { report } = await runScenario(SCENARIOS.find((s) => s.id === id)!);
        const bad = [...report.measurements.filter((m) => !m.pass).map((m) => `${m.name}: ${m.measured}`), ...report.qc.filter((q) => q.status === 'fail').map((q) => `${q.id}: ${q.measured}`)];
        expect(bad).toEqual([]);
      },
      T,
    );
  }

  it(
    'regression: hinge limits are enforced (the binding ignores limits set on the joint descriptor)',
    async () => {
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
        joints: [{ id: 'hinge', type: 'revolute', bodyA: 'frame', bodyB: 'door', anchor: [0, 1, 0], axis: [0, 1, 0], limits: [-0.5, 0.5] }],
      });
      const r = await simulate(spec);
      const [lo, hi] = jointMetrics(spec, r).hingeRange.hinge;
      expect(hi).toBeLessThan(0.5 + (2 * Math.PI) / 180);
      expect(lo).toBeGreaterThan(-0.5 - (2 * Math.PI) / 180);
    },
    T,
  );

  it(
    'regression: cloth strain on a non-square grid is measured on real neighbours (was 1104 % at rest)',
    async () => {
      const r = await simulate({
        id: 'flag',
        time: { durationS: 0.25 },
        cloths: [{ id: 'flag', grid: { origin: [0, 2, 0], u: [0.6, 0, 0], v: [0, -0.4, 0], nu: 13, nv: 9 }, material: 'technical-ripstop', pinned: [0, 12] }],
      });
      expect(r.cloths[0].particles).toBe(117);
      expect(r.cloths[0].maxStrain[0]).toBeLessThan(0.01);
      expect(Math.max(...r.cloths[0].maxStrain)).toBeLessThan(0.05);
    },
    T,
  );

  it(
    'regression: spherical joint motors are applied (the binding exposes spherical joints without motor methods)',
    async () => {
      const arm = (motor: boolean) =>
        simulate({
          id: `arm-${motor}`,
          time: { durationS: 1 },
          bodies: [
            { id: 'base', motion: 'fixed', position: [0, 0, 0], colliders: [{ shape: { type: 'sphere', radius: 0.01 }, material: 'steel', collidesWith: [] }] },
            { id: 'arm', motion: 'dynamic', position: [0.5, 0, 0], massKg: 1, colliders: [{ shape: { type: 'box', halfExtents: [0.5, 0.05, 0.05] }, material: 'aluminium', collidesWith: [] }] },
          ],
          joints: [{ id: 'shoulder', type: 'spherical', bodyA: 'base', bodyB: 'arm', anchor: [0, 0, 0], motor: motor ? { target: [0, 0, 0], stiffness: 900, damping: 60 } : undefined }],
        });
      const minY = (r: Awaited<ReturnType<typeof arm>>) => Math.min(...r.samples.map((s) => s.bodies.arm.p[1]));
      expect(minY(await arm(false))).toBeLessThan(-0.4);
      expect(minY(await arm(true))).toBeGreaterThan(-0.06);
    },
    T,
  );

  it('pose holding refuses reduced coordinates (the solver gives their joints no motors)', () => {
    const p = { id: 'x', segments: [], forward: [0, 0, 1] } as unknown as CharacterProxies;
    expect(() => ragdollWorld(p, { joints: {} } as unknown as BodySkeleton, { holdPose: true, coordinates: 'reduced' })).toThrow(/maximal-coordinate/);
  });
});
