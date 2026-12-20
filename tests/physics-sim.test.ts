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
import { rapierAdapter } from '../src/engines/physics/adapters/rapier.js';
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
