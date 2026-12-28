/**
 * Stage III Part II (global stage 4) — equipment attachment: the contract, contact between a worn rigid part and cloth
 * in each collision behaviour, covered parts, and the dynamics of a jointed part on a moving frame.
 *
 * The geometry is the synthetic dressed character (tests/physics-garment.test.ts uses the same); nothing here needs
 * Blender or an exported character.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ATTACHMENT_REGIONS,
  EquipmentAttachmentSchema,
  GARMENT_QC_THRESHOLDS,
  HAND_HELD_REGIONS,
  SYNTHETIC,
  attachmentDynamics,
  attachmentWorld,
  dressedParts,
  parseDressed,
  runDressed,
  seatPart,
  simulate,
  syntheticDressed,
  withSurfacePart,
  type EquipmentAttachmentInput,
  type FrameMotion,
  type GarmentResult,
} from '../src/engines/physics/index.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-equipment-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const R = SYNTHETIC.torsoRadiusM;
const base = syntheticDressed({ layers: false, arm: false });
/** a radio-sized box on the shirt, sunk 6 mm into it */
const onCloth = () => withSurfacePart(base, { id: 'radio', at: [R, 0, 1.2], sizeM: [0.05, 0.08, 0.02], sinkM: 0.006 });
/** a flat device on the skin, under the shirt */
const onSkin = () => withSurfacePart(base, { id: 'device', at: [R, 0, 1.2], sizeM: [0.04, 0.04, 0.008], on: 'skin' });

function solve(d: ReturnType<typeof onCloth>, over: Record<string, Partial<EquipmentAttachmentInput>>): GarmentResult {
  const run = runDressed(d, { mode: { requested: 'validation' }, root, cache: false, parts: dressedParts(d, over), poses: ['still'] })!;
  return run.poses[0].result;
}
const worst = (r: GarmentResult, when: 'before' | 'after', part: string) => Math.max(0, ...Object.values(r.contact[when].equipment[part] ?? {}).map((v) => v.maxMm));
const count = (r: GarmentResult, when: 'before' | 'after', part: string) => Object.values(r.contact[when].equipment[part] ?? {}).reduce((n, v) => n + v.vertices, 0);
const qc = (r: GarmentResult, id: string) => r.qc.find((c) => c.id === id)!;

describe('equipment attachment contract', () => {
  const ok: EquipmentAttachmentInput = { characterId: 'c', equipmentId: 'radio', region: 'hip.L', attachmentType: 'fixed' };

  it('fills every field the brief asks for with a stated default', () => {
    const a = EquipmentAttachmentSchema.parse(ok);
    expect(a).toMatchObject({
      characterId: 'c',
      equipmentId: 'radio',
      region: 'hip.L',
      attachmentType: 'fixed',
      collisionBehavior: 'both',
      coveredBy: [],
      allowedMotion: { maxLiftM: 0.01 },
      detachment: { allowed: false },
      validation: { penetrationToleranceM: 0.002, maxDriftM: 0.001 },
    });
  });

  it('covers the regions of the brief; hand-held parts too, which the grasp holds', () => {
    for (const r of ['wrist.L', 'wrist.R', 'forearm.L', 'forearm.R', 'hip.L', 'hip.R', 'belt', 'chest', 'back', 'shoulder.L', 'shoulder.R', 'hand.L', 'hand.R'])
      expect(ATTACHMENT_REGIONS).toContain(r);
    expect(HAND_HELD_REGIONS).toEqual(['hand.L', 'hand.R']);
    // the contract takes a hand-held part like any other; the character and interaction engines hold it in the hand
    expect(EquipmentAttachmentSchema.parse({ ...ok, region: 'hand.R', attachmentType: 'transform-driven' }).region).toBe('hand.R');
  });

  it('rejects an unknown region, attachment type and a negative clearance', () => {
    expect(EquipmentAttachmentSchema.safeParse({ ...ok, region: 'knee.L' }).success).toBe(false);
    expect(EquipmentAttachmentSchema.safeParse({ ...ok, attachmentType: 'glued' }).success).toBe(false);
    expect(EquipmentAttachmentSchema.safeParse({ ...ok, minClearanceM: -0.001 }).success).toBe(false);
  });

  // Each of these fields was in contract 1 and no code read it: a caller that set one got the default back without a word
  it.each([
    { localTransform: { translation: [0, 0, 0], rotation: [0, 0, 0, 1] } },
    { referenceFrame: { type: 'surface' } },
    { stiffness: 1 },
    { simulationOwnership: 'physics' },
    { allowedMotion: { swingLimitRad: 0.5 } },
    { validation: { poses: ['stand'] } },
  ])('refuses a field that nothing reads: %j', (more) => {
    expect(EquipmentAttachmentSchema.safeParse(ok).success).toBe(true);
    expect(EquipmentAttachmentSchema.safeParse({ ...ok, ...more }).success).toBe(false);
  });

  it('takes every attachment method per piece of equipment', () => {
    for (const attachmentType of ['fixed', 'spherical', 'revolute', 'configurable', 'kinematic', 'transform-driven'] as const)
      expect(EquipmentAttachmentSchema.parse({ ...ok, attachmentType }).attachmentType).toBe(attachmentType);
  });
});

describe('a rigid part against cloth', () => {
  it('reproduces the defect: the part as exported is inside the shirt', () => {
    const r = solve(onCloth(), { radio: { region: 'hip.L', collisionBehavior: 'none' } });
    expect(count(r, 'before', 'radio')).toBeGreaterThan(0);
    expect(worst(r, 'before', 'radio')).toBeGreaterThan(2); // above the internal Stage 2 (global stage 3) tolerance of 2 mm
    // with contact switched off nothing is corrected and the check fails: a defect is never hidden
    expect(worst(r, 'after', 'radio')).toBeCloseTo(worst(r, 'before', 'radio'), 6);
    expect(qc(r, 'G10').status).toBe('fail');
  });

  it('both: the cloth is pressed down and the part lifted by what remains', () => {
    const r = solve(onCloth(), { radio: { region: 'hip.L' } });
    expect(count(r, 'after', 'radio')).toBe(0);
    expect(qc(r, 'G10').status).toBe('pass');
    expect(qc(r, 'G11').status).toBe('pass');
    const seat = r.seats[0];
    expect(seat.liftM).toBeGreaterThan(0);
    expect(seat.liftM).toBeLessThanOrEqual(0.01);
    expect(r.stats.garments.shirt.raisedByEquipment).toBeGreaterThan(0); // cloth particles held under the part
    expect(r.stats.garments.shirt.maxDisplacementM).toBeGreaterThan(0.0005); // the cloth moved too
    expect(seat.pass).toBe(true);
  });

  it('part-yields: only the part moves, and further than when both give way', () => {
    const both = solve(onCloth(), { radio: { region: 'hip.L' } });
    const part = solve(onCloth(), { radio: { region: 'hip.L', collisionBehavior: 'part-yields' } });
    expect(count(part, 'after', 'radio')).toBe(0);
    expect(part.seats[0].liftM).toBeGreaterThan(both.seats[0].liftM);
    expect(part.seats[0].pass).toBe(true);
  });

  it('cloth-yields: the part stays; what the cloth cannot give is reported, not hidden', () => {
    const r = solve(onCloth(), { radio: { region: 'hip.L', collisionBehavior: 'cloth-yields' } });
    expect(r.seats[0].liftM).toBe(0);
    // the shirt lies 4 mm above the skin and the part is sunk 6 mm: pressing the cloth alone cannot clear it. The
    // corners of the box come clear (the body curves away from them); its flat side stays in the cloth
    expect(worst(r, 'after', 'radio')).toBeLessThan(worst(r, 'before', 'radio'));
    expect(r.seats[0].clothLiftM).toBeGreaterThan(0.002);
    expect(r.seats[0].maxPenetrationAfterM).toBeGreaterThan(0.002);
    expect(r.seats[0].pass).toBe(false);
    expect(qc(r, 'G10').status).toBe('fail');
  });

  it('a lift beyond the allowed motion fails instead of leaving the seat', () => {
    const r = solve(onCloth(), { radio: { region: 'hip.L', collisionBehavior: 'part-yields', allowedMotion: { maxLiftM: 0.001 } } });
    expect(r.seats[0].exceedsLift).toBe(true);
    expect(r.seats[0].liftM).toBeLessThanOrEqual(0.001 + 1e-12);
    expect(r.seats[0].pass).toBe(false);
    expect(qc(r, 'G11').status).toBe('fail');
  });

  it('cloth that can go no lower lifts the part by what is missing, over the clearance and the tolerance, though no vertex is in the cloth', () => {
    // the fit reports how deep such cloth stands in the part; the part itself measures clear, so nothing else asks for a lift
    const d = onCloth();
    const lifted = (clothLiftM: number, maxLiftM = 0.01) => {
      const [part] = dressedParts(d, { radio: { region: 'hip.L', minClearanceM: 0.0005, allowedMotion: { maxLiftM } } });
      return seatPart(part, Float64Array.from(d.equipment.radio.positions.still), [], { lateralM: 0.002, clothLiftM });
    };
    const tolerance = GARMENT_QC_THRESHOLDS.clothPenetrationM;
    expect(lifted(0)).toMatchObject({ liftM: 0, maxPenetrationAfterM: 0, pass: true });
    const held = lifted(0.005);
    expect(held.liftM).toBeCloseTo(0.005 - tolerance, 9);
    expect(held).toMatchObject({ clothLiftM: 0.005, exceedsLift: false, pass: true });
    // where the seat allows less, what is left is reported as the depth of the part, and the seat fails
    const short = lifted(0.005, 0.001);
    expect(short.liftM).toBeCloseTo(0.001, 9);
    expect(short.maxPenetrationAfterM).toBeCloseTo(0.005 - 0.0005 - 0.001, 9);
    expect(short).toMatchObject({ exceedsLift: true, pass: false });
  });

  // Regression (G4-SIT): on e2e-02, sitting, the corner of a hip box stood 13 mm in a jacket face whose particles all lie
  // beside the box. No particle met the box, so the cloth was not pressed, and the allowed lift was not enough
  it('a part smaller than a face of the cloth, 12 mm inside it: the face is pressed though no particle is under the part', () => {
    const sheet = (n: number, z: number) => ({
      positions: Array.from({ length: (n + 1) ** 2 }, (_, v) => [((v % (n + 1)) / n - 0.5) * 0.12, (Math.floor(v / (n + 1)) / n - 0.5) * 0.12, z]).flat(),
      tris: Array.from({ length: n * n }, (_, c) => {
        const a = Math.floor(c / n) * (n + 1) + (c % n);
        return [
          [a, a + 1, a + n + 2],
          [a, a + n + 2, a + n + 1],
        ];
      }).flat(),
    });
    // cloth 16 mm off the skin in cells of 30 mm; the part, 6 mm wide, in the middle of one of its triangles
    const [skin, cloth] = [sheet(24, 0), sheet(4, 0.016)];
    const nb = skin.positions.length / 3;
    const both = (positions: number[]) => ({ bind: positions, still: positions });
    const d = parseDressed({
      ...base,
      poses: ['bind', 'still'],
      body: { tris: skin.tris, dom: Array(nb).fill('pelvis.L'), visible: Array(nb).fill(true), positions: both(skin.positions) },
      items: { shirt: { ...base.items.shirt, cover: Array.from({ length: nb }, (_, v) => v), coverItems: {}, tris: cloth.tris, positions: both(cloth.positions) } },
    });
    const small = withSurfacePart(d, { id: 'box', at: [0.02, 0.01, 0], sizeM: [0.006, 0.006, 0.02], sinkM: 0.012 });
    const r = solve(small, { box: { region: 'hip.L' } });
    expect(worst(r, 'before', 'box')).toBeGreaterThan(11);
    expect(count(r, 'after', 'box')).toBe(0);
    expect(r.stats.garments.shirt.raisedByEquipment).toBe(3); // the three particles of that face
    expect(r.seats[0]).toMatchObject({ exceedsLift: false, pass: true });
    for (const id of ['G05', 'G10', 'G11']) expect(qc(r, id).status, id).toBe('pass');
  });

  // Regression (review of the case above): on e2e-01-field the cuff was pressed up to 9.4 mm at a wrist device that stood
  // clear of it. The corner was measured along the skin's normal; the last face of a hem can turn under, and then a corner
  // on its outer side is below it that way
  it('a part beside a hem that turns under, clear of the cloth: nothing is pressed', () => {
    const nx = 7,
      ny = 6;
    // cloth 10 mm over flat skin up to x = 60 mm; its last row turns back to x = 55 mm, 2 mm over the skin
    const cloth = {
      positions: Array.from({ length: (nx + 1) * (ny + 1) }, (_, v) => {
        const [i, j] = [v % (nx + 1), Math.floor(v / (nx + 1))];
        return i < nx ? [i * 0.01, (j / ny - 0.5) * 0.06, 0.01] : [0.055, (j / ny - 0.5) * 0.06, 0.002];
      }).flat(),
      tris: Array.from({ length: nx * ny }, (_, c) => {
        const a = Math.floor(c / nx) * (nx + 1) + (c % nx);
        return [
          [a, a + 1, a + nx + 2],
          [a, a + nx + 2, a + nx + 1],
        ];
      }).flat(),
    };
    const n = 20;
    const skin = {
      positions: Array.from({ length: (n + 1) ** 2 }, (_, v) => [((v % (n + 1)) / n) * 0.12, (Math.floor(v / (n + 1)) / n - 0.5) * 0.12, 0]).flat(),
      tris: Array.from({ length: n * n }, (_, c) => {
        const a = Math.floor(c / n) * (n + 1) + (c % n);
        return [
          [a, a + 1, a + n + 2],
          [a, a + n + 2, a + n + 1],
        ];
      }).flat(),
    };
    const nb = skin.positions.length / 3;
    const both = (positions: number[]) => ({ bind: positions, still: positions });
    const d = parseDressed({
      ...base,
      poses: ['bind', 'still'],
      body: { tris: skin.tris, dom: Array(nb).fill('wrist.L'), visible: Array(nb).fill(true), positions: both(skin.positions) },
      items: { shirt: { ...base.items.shirt, cover: [], coverItems: {}, tris: cloth.tris, positions: both(cloth.positions) } },
    });
    const beside = withSurfacePart(d, { id: 'box', at: [0.071, 0, 0], sizeM: [0.006, 0.02, 0.006], on: 'skin' });
    const r = solve(beside, { box: { region: 'wrist.L' } });
    expect(count(r, 'before', 'box')).toBe(0);
    expect(r.stats.garments.shirt.raisedByEquipment).toBe(0);
    expect(r.garments.shirt.positions).toEqual(runDressed(d, { mode: { requested: 'validation' }, root, cache: false, poses: ['still'] })!.poses[0].result.garments.shirt.positions);
  });

  it('a covered part: the garment stated to pass over it is raised over it', () => {
    const d = onSkin();
    const off = solve(d, { device: { region: 'wrist.L', coveredBy: ['shirt'], collisionBehavior: 'none' } });
    expect(worst(off, 'before', 'device')).toBeGreaterThan(2);
    const r = solve(d, { device: { region: 'wrist.L', coveredBy: ['shirt'] } });
    expect(count(r, 'after', 'device')).toBe(0);
    expect(r.stats.garments.shirt.raisedByEquipment).toBeGreaterThan(0);
    expect(r.seats[0].liftM).toBe(0); // the part stays on the skin: the cloth goes over it
    expect(qc(r, 'G10').status).toBe('pass');
  });

  it('the same part not stated as covered is treated as lying on the cloth (order is never guessed)', () => {
    const r = solve(onSkin(), { device: { region: 'wrist.L' } });
    expect(count(r, 'after', 'device')).toBe(0);
    // the cloth is held under the part and the part is lifted onto it
    expect(r.seats[0].liftM + r.seats[0].clothLiftM).toBeGreaterThan(0);
  });

  it('is deterministic and does not move a garment the part does not touch', () => {
    const a = solve(onCloth(), { radio: { region: 'hip.L' } });
    const b = solve(onCloth(), { radio: { region: 'hip.L' } });
    expect(a.stateHash).toBe(b.stateHash);
    expect(a.fingerprint).toBe(b.fingerprint);
    const far = solve(withSurfacePart(base, { id: 'radio', at: [R, 0, 1.2], sizeM: [0.05, 0.08, 0.02], sinkM: -0.02 }), { radio: { region: 'hip.L' } });
    expect(count(far, 'before', 'radio')).toBe(0);
    expect(far.seats[0].liftM).toBe(0);
    expect(far.stats.garments.shirt.maxDisplacementM).toBeLessThan(1e-9);
  });

  it('the attachment is part of the fingerprint: another behaviour is another result', () => {
    const a = solve(onCloth(), { radio: { region: 'hip.L' } });
    const b = solve(onCloth(), { radio: { region: 'hip.L', collisionBehavior: 'part-yields' } });
    expect(a.fingerprint).not.toBe(b.fingerprint);
  });
});

describe('a jointed part on a moving frame', () => {
  const part: EquipmentAttachmentInput = {
    characterId: 'c',
    equipmentId: 'radio',
    region: 'hip.L',
    attachmentType: 'fixed',
    massKg: 0.25,
  };
  const key = (t: number, x: number, y: number) => ({ t, position: [x, y, 0] as [number, number, number] });
  /** a hip swinging 30 cm sideways and 5 cm up twice a second */
  const walk: FrameMotion = { path: [key(0, 0, 1), key(0.5, 0.3, 1.05), key(1, 0, 1), key(1.5, 0.3, 1.05), key(2, 0, 1)], settleS: 2 };
  /** five times as far in a fifth of the time: 6 m/s direction changes */
  const violent: FrameMotion = { path: [key(0, 0, 1), key(0.1, 0.6, 1.2), key(0.2, 0, 1), key(0.3, 0.6, 1.2), key(0.4, 0, 1)], settleS: 2 };

  it('fixed, spherical and revolute mounts hold: no drift, no detachment', async () => {
    for (const a of [
      { ...part, attachmentType: 'fixed' as const },
      { ...part, attachmentType: 'spherical' as const },
      { ...part, attachmentType: 'revolute' as const, allowedMotion: { axis: [0, 0, 1] as [number, number, number], angleLimits: [-0.6, 0.6] as [number, number] } },
    ]) {
      const d = await attachmentDynamics(a, walk);
      expect(d.joint).toBe(a.attachmentType);
      expect(d.maxDriftM).toBeLessThan(1e-5); // 0.01 mm; the contract allows 1 mm
      expect(d.finalDriftM).toBeLessThan(1e-6);
      expect(d.detaches).toBe(false);
      expect(d.pass).toBe(true);
    }
  });

  it('a fixed mount comes to rest without jitter', async () => {
    const d = await attachmentDynamics(part, walk);
    expect(d.jitterMS).toBeLessThan(1e-6);
  });

  it('holds under violent motion (6 m/s reversals) and does not tunnel off its anchor', async () => {
    for (const attachmentType of ['fixed', 'spherical'] as const) {
      const d = await attachmentDynamics({ ...part, attachmentType }, violent);
      expect(d.peakForceN).toBeGreaterThan(100);
      expect(d.maxDriftM).toBeLessThan(1e-4); // 0.1 mm
      expect(d.pass).toBe(true);
    }
  });

  it("a free mount keeps swinging until the attachment's damping takes the swing out", async () => {
    const loose = await attachmentDynamics({ ...part, attachmentType: 'spherical', damping: 2 }, { ...violent, settleS: 3 });
    const damped = await attachmentDynamics({ ...part, attachmentType: 'spherical', damping: 60 }, { ...violent, settleS: 3 });
    expect(loose.jitterMS).toBeGreaterThan(0.1);
    expect(damped.jitterMS).toBeLessThan(1e-4);
    expect(damped.maxDriftM).toBeLessThan(1e-4);
  });

  it('a part that may not come off never does, whatever the force', async () => {
    const d = await attachmentDynamics({ ...part, attachmentType: 'spherical', detachment: { allowed: false, breakForceN: 5 } }, violent);
    expect(d.peakForceN).toBeGreaterThan(5);
    expect(d.detaches).toBe(false);
    expect(d.separationAfterDetachM).toBeUndefined();
  });

  it('a detachable part comes off above its break force, and only then', async () => {
    const holds = await attachmentDynamics({ ...part, attachmentType: 'spherical', detachment: { allowed: true, breakForceN: 500 } }, walk);
    expect(holds.detaches).toBe(false);
    expect(holds.pass).toBe(true);
    const off = await attachmentDynamics({ ...part, attachmentType: 'spherical', detachment: { allowed: true, breakForceN: 100 } }, violent);
    expect(off.detaches).toBe(true);
    expect(off.detachTimeS).toBeGreaterThan(0);
    expect(off.separationAfterDetachM).toBeGreaterThan(0.5); // released, it leaves the frame
    expect(off.pass).toBe(false); // a part that came off is reported, never passed
  });

  it('is deterministic', async () => {
    const a = await attachmentDynamics({ ...part, attachmentType: 'spherical' }, walk);
    const b = await attachmentDynamics({ ...part, attachmentType: 'spherical' }, walk);
    expect(a.stateHash).toBe(b.stateHash);
    expect(a.fingerprint).toBe(b.fingerprint);
  });

  it('saved while it swings and resumed, a part ends in the state of the uninterrupted run', async () => {
    const hinge = { axis: [0, 0, 1] as [number, number, number], angleLimits: [-0.6, 0.6] as [number, number] };
    for (const a of [{ attachmentType: 'fixed' as const }, { attachmentType: 'spherical' as const }, { attachmentType: 'revolute' as const, allowedMotion: hinge }]) {
      const world = attachmentWorld(EquipmentAttachmentSchema.parse({ ...part, ...a }), violent);
      let saved!: { step: number; snapshot: Uint8Array };
      // 0.25 s: between two reversals of the frame, with the mount under load
      const whole = await simulate(world, { checkpointSteps: [60], onCheckpoint: (step, snapshot) => (saved = { step, snapshot }) });
      const resumed = await simulate(world, { resume: saved });
      expect(resumed.resumedFromStep).toBe(60);
      expect(resumed.stateHash, a.attachmentType).toBe(whole.stateHash);
      // and the mount is still there: the part has not left its frame
      const last = resumed.samples[resumed.samples.length - 1].bodies;
      expect(Math.hypot(...last.part.p.map((v, k) => v - last.frame.p[k]))).toBeLessThan(0.031);
    }
  });

  it('kinematic and transform-driven parts are not simulated and say so', () => {
    for (const attachmentType of ['kinematic', 'transform-driven'] as const) expect(() => attachmentWorld(EquipmentAttachmentSchema.parse({ ...part, attachmentType }), walk)).toThrow(/not simulated/);
  });

  it('a configurable mount is a hinge when it has an axis and a ball joint otherwise', () => {
    const hinge = attachmentWorld(EquipmentAttachmentSchema.parse({ ...part, attachmentType: 'configurable', allowedMotion: { axis: [1, 0, 0] } }), walk);
    const ball = attachmentWorld(EquipmentAttachmentSchema.parse({ ...part, attachmentType: 'configurable' }), walk);
    expect(hinge.joints![0].type).toBe('revolute');
    expect(ball.joints![0].type).toBe('spherical');
  });
});
