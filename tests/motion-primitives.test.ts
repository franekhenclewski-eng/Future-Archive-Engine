import { describe, expect, it } from 'vitest';
import { PRIMITIVES, buttonPressPath, checkLean, checkPass, doorHandlePath, drawerHandlePath, pushPullPaths, supportPath } from '../src/engines/motion/interaction.js';
import { DEG, dist, qAxisAngle, type V3, type Xform } from '../src/engines/motion/math.js';

// The interaction primitives that are foundations (no scenario exercises them end to end): their path builders and
// checks, tested here for the geometric properties docs/motion/INTERACTION.md states. Nothing here claims how they look.

const U = Array.from({ length: 41 }, (_, i) => i / 40);
const sub3 = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len3 = (a: readonly number[]): number => Math.hypot(a[0], a[1], a[2]);

describe('primitive table', () => {
  it('lists pick, place and carry as implemented and the rest as foundations, each with a contact kind', () => {
    const implemented = Object.entries(PRIMITIVES)
      .filter(([, p]) => p.status === 'implemented')
      .map(([k]) => k);
    expect(implemented.sort()).toEqual(['carry', 'pick', 'place']);
    expect(Object.keys(PRIMITIVES).sort()).toEqual(['button', 'carry', 'door', 'drawer', 'lean', 'pass', 'pick', 'place', 'pull', 'push', 'support']);
    for (const p of Object.values(PRIMITIVES)) expect(['geometric-contact', 'constrained-attachment']).toContain(p.contact);
  });
});

describe('push and pull (kinematic)', () => {
  const wrist: Xform = { q: qAxisAngle([0, 0, 1], 30 * DEG), t: [0.1, -0.2, 1.0] };
  const object: Xform = { q: [1, 0, 0, 0], t: [0.1, 0.05, 0.9] };
  const direction: V3 = [0, 2, 0]; // not normalised on purpose

  it('push: hand and object move together, by the distance, along the normalised direction; the palm only touches', () => {
    const { hand, object: obj } = pushPullPaths('R', 'push', wrist, object, direction, 0.3);
    expect(hand.contact).toBe('geometric-contact');
    expect(hand.label).toBe('push');
    for (const u of U) {
      const dh = sub3(hand.wrist(u).t, wrist.t);
      const dob = sub3(obj(u).t, object.t);
      expect(dist(dh, dob)).toBeLessThan(1e-12);
      expect(dh[0]).toBeCloseTo(0, 12);
      expect(dh[2]).toBeCloseTo(0, 12);
      expect(hand.wrist(u).q).toEqual(wrist.q);
      expect(obj(u).q).toEqual(object.q);
    }
    expect(hand.wrist(0).t).toEqual(wrist.t);
    expect(hand.wrist(1).t[1] - wrist.t[1]).toBeCloseTo(0.3, 12);
  });

  it('pull: the same constraint the other way along the axis, held by a grip (attachment)', () => {
    const { hand, object: obj } = pushPullPaths('L', 'pull', wrist, object, direction, 0.25);
    expect(hand.contact).toBe('constrained-attachment');
    expect(obj(1).t[1] - object.t[1]).toBeCloseTo(-0.25, 12);
    expect(dist(sub3(hand.wrist(0.4).t, wrist.t), sub3(obj(0.4).t, object.t))).toBeLessThan(1e-12);
  });

  it('starts and stops at rest (smootherstep) and does not overshoot outside 0…1', () => {
    const { object: obj } = pushPullPaths('R', 'push', wrist, object, direction, 0.3);
    const y = (u: number) => obj(u).t[1] - object.t[1];
    const h = 1e-4;
    expect(Math.abs(y(h) - y(0)) / h).toBeLessThan(1e-6);
    expect(Math.abs(y(1) - y(1 - h)) / h).toBeLessThan(1e-6);
    expect(y(-0.5)).toBe(0);
    expect(y(1.5)).toBeCloseTo(0.3, 12);
    for (let i = 1; i < U.length; i++) expect(y(U[i])).toBeGreaterThanOrEqual(y(U[i - 1]));
  });
});

describe('support', () => {
  it('keeps the palm planted for the whole phase as a geometric contact', () => {
    const planted: Xform = { q: qAxisAngle([1, 0, 0], 90 * DEG), t: [0.4, 0.3, 0.95] };
    const p = supportPath('R', planted);
    expect(p.contact).toBe('geometric-contact');
    for (const u of U) expect(p.wrist(u)).toEqual(planted);
  });
});

describe('pass (attachment schedule)', () => {
  it('accepts a hand-over where both hands hold for at least one frame', () => {
    const r = checkPass([10, 20], [18, 30]);
    expect(r).toMatchObject({ ok: true, overlapFrames: 3, unheldFrames: 0 });
    expect(checkPass([10, 20], [20, 30])).toMatchObject({ ok: true, overlapFrames: 1 });
  });
  it('refuses a gap where neither hand holds, and says how long', () => {
    const r = checkPass([10, 20], [25, 30]);
    expect(r).toMatchObject({ ok: false, overlapFrames: 0, unheldFrames: 4 });
    expect(r.reason).toContain('unheld for 4 frames');
  });
  it('refuses back-to-back attachments without overlap', () => {
    const r = checkPass([10, 20], [21, 30]);
    expect(r).toMatchObject({ ok: false, overlapFrames: 0, unheldFrames: 0 });
    expect(r.reason).toContain('do not overlap');
  });
});

describe('door handle', () => {
  const door = { hinge: [1, 2] as [number, number], handle: [1.8, 2, 1.05] as V3, open: 70 };

  it('moves on an arc about the hinge axis at constant radius and height, through the opening angle', () => {
    const path = doorHandlePath(door);
    const r0 = Math.hypot(door.handle[0] - door.hinge[0], door.handle[1] - door.hinge[1]);
    for (const u of U) {
      const p = path(u).position;
      expect(Math.hypot(p[0] - door.hinge[0], p[1] - door.hinge[1])).toBeCloseTo(r0, 12);
      expect(p[2]).toBe(door.handle[2]);
    }
    expect(path(0).position[0]).toBeCloseTo(door.handle[0], 12);
    expect(path(0).position[1]).toBeCloseTo(door.handle[1], 12);
    const end = path(1).position;
    const angle = Math.atan2(end[1] - door.hinge[1], end[0] - door.hinge[0]) / DEG;
    expect(angle).toBeCloseTo(70, 9); // counter-clockwise seen from above
  });

  it('gives a unit horizontal tangent in the direction of motion, for both opening directions', () => {
    for (const open of [70, -45]) {
      const path = doorHandlePath({ ...door, open });
      for (const u of [0.1, 0.5, 0.9]) {
        const { position, tangent } = path(u);
        expect(len3(tangent)).toBeCloseTo(1, 12);
        expect(tangent[2]).toBe(0);
        expect(dot3(tangent, sub3(position, [door.hinge[0], door.hinge[1], position[2]]))).toBeCloseTo(0, 12);
        const ahead = path(u + 1e-4).position;
        expect(dot3(tangent, sub3(ahead, position))).toBeGreaterThan(0);
      }
    }
  });
});

describe('drawer handle', () => {
  it('moves in a straight line along the normalised slide axis by the travel', () => {
    const d = { handle: [0.5, -0.3, 0.7] as V3, axis: [0, -3, 0] as V3, travel: 0.35 };
    const path = drawerHandlePath(d);
    for (const u of U) {
      const p = path(u);
      expect(p[0]).toBeCloseTo(d.handle[0], 12);
      expect(p[2]).toBeCloseTo(d.handle[2], 12);
    }
    expect(path(0)).toEqual(d.handle);
    expect(dist(path(1), [0.5, -0.65, 0.7])).toBeLessThan(1e-12);
  });
});

describe('button press', () => {
  const b = { at: [0.2, 0.4, 1.1] as V3, normal: [0, -1, 0] as V3, travel: 0.004 };
  const path = buttonPressPath(b);

  it('approaches from 5 mm in front, presses in by the travel, holds, and returns to 5 mm', () => {
    expect(path(0).depth).toBeCloseTo(-0.005, 12);
    expect(path(0.3).depth).toBeCloseTo(0, 12);
    expect(path(0.5).depth).toBeCloseTo(b.travel, 12);
    expect(path(0.6).depth).toBeCloseTo(b.travel, 12);
    expect(path(0.7).depth).toBeCloseTo(b.travel, 12);
    expect(path(1).depth).toBeCloseTo(-0.005, 12);
    // the tip is on the line through the face centre along the normal, `depth` behind the face
    for (const u of U) {
      const { tip, depth } = path(u);
      expect(dist(tip, [b.at[0], b.at[1] + depth, b.at[2]])).toBeLessThan(1e-12);
    }
  });

  it('is continuous across its four phases (no jump at 0.3, 0.5, 0.7)', () => {
    for (const k of [0.3, 0.5, 0.7]) expect(Math.abs(path(k + 1e-9).depth - path(k - 1e-9).depth)).toBeLessThan(1e-9);
    let maxStep = 0;
    for (let i = 1; i <= 1000; i++) maxStep = Math.max(maxStep, Math.abs(path(i / 1000).depth - path((i - 1) / 1000).depth));
    expect(maxStep).toBeLessThan(0.0002);
  });
});

describe('lean', () => {
  const lean = { palm: [0.5, 0.5, 1.0] as V3, normal: [0, -1, 0] as V3, weightShare: 0.2 };

  it('accepts a palm facing into the surface with a share a straight arm can bear', () => {
    expect(checkLean(lean, [0, 1, 0]).ok).toBe(true);
  });
  it('refuses a palm turned away from the surface and says by how much', () => {
    const r = checkLean(lean, [1, 0, 0]);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('90°');
  });
  it('refuses a weight share outside 0–0.3 (an estimate, not a simulation)', () => {
    expect(checkLean({ ...lean, weightShare: 0.31 }, [0, 1, 0]).ok).toBe(false);
    expect(checkLean({ ...lean, weightShare: -0.01 }, [0, 1, 0]).ok).toBe(false);
    expect(checkLean({ ...lean, weightShare: 0.3 }, [0, 1, 0]).ok).toBe(true);
  });
});
