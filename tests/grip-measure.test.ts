import { describe, expect, it } from 'vitest';
import { boxSdf, digitContact, gripContacts, gripVerdict, nearestFace, type GripSample, type Vec3 } from '../src/engines/character/grip-measure.js';

// a tablet: 250 × 180 × 12 mm
const H: Vec3 = [0.125, 0.09, 0.006];

describe('board signed distance', () => {
  it('is the distance to the nearest face outside and negative inside', () => {
    expect(boxSdf([0, 0, 0.016], H)).toBeCloseTo(0.01, 9);
    expect(boxSdf([0, 0, -0.026], H)).toBeCloseTo(0.02, 9);
    expect(boxSdf([0, 0, 0.004], H)).toBeCloseTo(-0.002, 9);
    expect(boxSdf([0, 0, 0], H)).toBeCloseTo(-0.006, 9);
    // beyond a corner: euclidean
    expect(boxSdf([0.125 + 0.003, 0.09 + 0.004, 0], H)).toBeCloseTo(0.005, 9);
  });

  it('names the nearest face', () => {
    expect(nearestFace([0, 0, 0.02], H)).toBe('front');
    expect(nearestFace([0.01, -0.02, -0.02], H)).toBe('back');
    expect(nearestFace([0, 0.1, 0], H)).toBe('top');
    expect(nearestFace([0, -0.1, 0.001], H)).toBe('bottom');
    expect(nearestFace([0.14, 0, 0], H)).toBe('side');
  });
});

describe('digit contacts', () => {
  it('reports the gap of the nearest point and the depth of the deepest point', () => {
    const c = digitContact(
      [
        [0, 0, -0.02],
        [0.01, 0.01, -0.009],
        [0.02, 0.02, -0.012],
      ],
      H,
    )!;
    expect(c.gap).toBeCloseTo(0.003, 9);
    expect(c.pen).toBe(0);
    expect(c.face).toBe('back');
    const p = digitContact([[0, 0, -0.004]], H)!;
    expect(p.gap).toBe(0);
    expect(p.pen).toBeCloseTo(0.002, 9);
  });

  it('skips digits without points', () => {
    expect(digitContact([], H)).toBeNull();
    const all = gripContacts({ index: [[0, 0, -0.006]], thumb: [] }, H);
    expect(Object.keys(all)).toEqual(['index']);
    expect(all.index!.gap).toBe(0);
  });
});

describe('verdict against the contract', () => {
  const sample = (contacts: GripSample['contacts']): GripSample => ({
    frame: 0,
    grip: 'carry',
    fitted: true,
    contacts,
    board: { centre: [0, 0, 0], normal: [0, 0, 1] },
    elbowFlexDeg: 12,
    screenUp: 0,
    screenInward: 1,
  });

  it('separates touching, penetrating and loose digits within the tolerance', () => {
    const v = gripVerdict(
      sample({
        index: { gap: 0, pen: 0.001, face: 'back' },
        middle: { gap: 0.002, pen: 0, face: 'back' },
        ring: { gap: 0, pen: 0.004, face: 'back' },
        little: { gap: 0.01, pen: 0, face: 'back' },
        thumb: { gap: 0, pen: 0, face: 'front' },
      }),
    );
    expect(v.touching).toEqual(['thumb', 'index', 'middle']);
    expect(v.penetrating).toEqual(['ring']);
    expect(v.thumbOnFront).toBe(true);
  });

  it('does not count a thumb on the back face or away from the board as on the front', () => {
    expect(gripVerdict(sample({ thumb: { gap: 0, pen: 0, face: 'back' } })).thumbOnFront).toBe(false);
    expect(gripVerdict(sample({ thumb: { gap: 0.02, pen: 0, face: 'front' } })).thumbOnFront).toBe(false);
    expect(gripVerdict(sample({})).thumbOnFront).toBe(false);
  });
});
