// Part V carryover 7 (Stage III Part VI, global stage 4; X10): the jump of radialRadius across a radial surface's
// lowest grid row (elevation elMin, src/engines/character-detail/hair/collision.ts radialRadius: "below the grid's
// lowest row the radius is 0, so where that row has data the radius still jumps there"). Characterisation only: nothing
// in collision.ts changes here. The pre-registered rule (docs/production/CHARACTER_CARRYOVER.md, elMin row) reads the
// exposure measured below: the groom and dynamics points that lie within one grid cell of elMin, and the largest
// distance the lowest row would push one of them out if the surface went on below elMin. Committed e2e-01 scalp fixture
// (head and torso surfaces, tests/fixtures/character-detail/README-hair.md); the same measure on the full e2e exports
// is a scratch run recorded in the register.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HairStyle, RigidFrame, V3 } from '../src/engines/character-detail/contracts.js';
import { fixtureHeadSurface, fixtureNeckCapsule, fixtureTorsoSurface, headFrameFromBone, scalpFromFixture, type ScalpFixture } from '../src/engines/character-detail/hair/scalp.js';
import { bodyJointsFromRest, bodyJointsToLocal, colliderToWorld, projectOut, radialRadius, shoulderCapsules, type RadialSurface } from '../src/engines/character-detail/hair/collision.js';
import { groomPreset, growGroom } from '../src/engines/character-detail/hair/groom.js';
import { HairDynamics } from '../src/engines/character-detail/hair/dynamics.js';

const FX = JSON.parse(fs.readFileSync('tests/fixtures/character-detail/scalp-e2e-01.json', 'utf8')) as ScalpFixture;
const rig = JSON.parse(fs.readFileSync('tests/fixtures/motion/makehuman-rig.json', 'utf8')) as { bones: string[]; rest: number[] };
const DEG = Math.PI / 180;
const unit = (a: number[]): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const REST_HEAD = (() => {
  const o = 16 * rig.bones.indexOf('head'),
    m = rig.rest;
  return headFrameFromBone({ origin: [m[o + 3], m[o + 7], m[o + 11]], x: unit([m[o], m[o + 4], m[o + 8]]), y: unit([m[o + 1], m[o + 5], m[o + 9]]), z: unit([m[o + 2], m[o + 6], m[o + 10]]) });
})();
const SCALP = scalpFromFixture(FX);
const HEAD = fixtureHeadSurface(FX);
const TORSO = fixtureTorsoSurface(FX)!;
const NECK = fixtureNeckCapsule(FX)!;
const SHOULDERS = shoulderCapsules(bodyJointsToLocal(bodyJointsFromRest(rig.bones, rig.rest), REST_HEAD));

/** unit direction at azimuth az (atan2(x, −y), as radialRadius reads it) and elevation el */
const dirAt = (az: number, el: number): V3 => [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)];
const mm = (m: number): number => Math.round(m * 1e4) / 10;

/** The radius just above and just below elMin at every quarter degree of azimuth: the largest jump and where. */
function jumpAcross(s: RadialSurface): { jumpMm: number; azimuthDeg: number; columnsWithData: number; belowMax: number } {
  let jump = 0,
    at = 0,
    belowMax = 0;
  for (let a = -180; a < 180; a += 0.25) {
    const above = radialRadius(s, dirAt(a * DEG, s.elMin + 1e-9));
    const below = radialRadius(s, dirAt(a * DEG, s.elMin - 1e-9));
    belowMax = Math.max(belowMax, below);
    if (Math.abs(above - below) > jump) {
      jump = Math.abs(above - below);
      at = a;
    }
  }
  let columnsWithData = 0;
  for (let i = 0; i < s.azimuths; i++) if (s.radius[i] > 0) columnsWithData++;
  return { jumpMm: mm(jump), azimuthDeg: at, columnsWithData, belowMax };
}

interface ElMinExposure {
  points: number;
  /** points whose elevation from the surface's centre is within one grid row of elMin (either side) */
  inBand: number;
  /** of those, the points inside the radius of the lowest row at their azimuth: the ones the jump moves or would move */
  inside: number;
  /** the largest (lowest-row radius − distance) of those points: how far the surface continued below elMin would push one out */
  maxDisplacementMm: number;
}

/** The pre-registered rule's input: how many points of P (in the surface's frame) lie within one grid cell of elMin. */
function elMinExposure(s: RadialSurface, P: ArrayLike<number>): ElMinExposure {
  const step = (s.elMax - s.elMin) / (s.elevations - 1);
  const out: ElMinExposure = { points: P.length / 3, inBand: 0, inside: 0, maxDisplacementMm: 0 };
  let worst = 0;
  for (let i = 0; i < P.length; i += 3) {
    const d: V3 = [P[i] - s.center[0], P[i + 1] - s.center[1], P[i + 2] - s.center[2]];
    const r = Math.hypot(d[0], d[1], d[2]);
    if (r < 1e-12) continue;
    const el = Math.asin(Math.max(-1, Math.min(1, d[2] / r)));
    if (Math.abs(el - s.elMin) > step) continue;
    out.inBand++;
    const R = radialRadius(s, dirAt(Math.atan2(d[0], -d[1]), s.elMin + 1e-9));
    if (R > 0 && r < R) {
      out.inside++;
      worst = Math.max(worst, R - r);
    }
  }
  out.maxDisplacementMm = mm(worst);
  return out;
}

describe('elMin: the radius of a radial surface jumps at its lowest grid row (Part V carryover 7, characterised)', () => {
  it('head surface of the e2e-01 fixture: 158.0 mm at azimuth 0° (data in 45 of 72 columns of the lowest row, elMin −60°)', () => {
    const j = jumpAcross(HEAD);
    expect(HEAD.elMin / DEG).toBeCloseTo(-60, 9);
    expect(HEAD.azimuths).toBe(72);
    expect(HEAD.elevations).toBe(31);
    expect(j.columnsWithData).toBe(45);
    expect(j.belowMax).toBe(0);
    expect(j.jumpMm).toBe(158);
    expect(j.azimuthDeg).toBe(0);
  });

  it('torso surface of the e2e-01 fixture: 225.5 mm at azimuth −50° (data in every column of the lowest row, elMin −40°)', () => {
    const j = jumpAcross(TORSO);
    expect(TORSO.elMin / DEG).toBeCloseTo(-40, 9);
    expect(TORSO.azimuths).toBe(72);
    expect(TORSO.elevations).toBe(41);
    expect(j.columnsWithData).toBe(72);
    expect(j.belowMax).toBe(0);
    expect(j.jumpMm).toBe(225.5);
    expect(j.azimuthDeg).toBe(-50);
  });

  it('a point inside the lowest row crossing elMin: projectOut moves it 31.6 mm (head) / 45.1 mm (torso) just above, 0 just below', () => {
    for (const [s, az, want] of [
      [HEAD, 0, 31.6],
      [TORSO, -50, 45.1],
    ] as const) {
      const rIn = 0.8 * radialRadius(s, dirAt(az * DEG, s.elMin + 1e-9));
      const at = (el: number): V3 => dirAt(az * DEG, el).map((x, k) => s.center[k] + rIn * x) as V3;
      const pA = at(s.elMin + 1e-6),
        pB = at(s.elMin - 1e-6);
      const qA = projectOut(pA, s),
        qB = projectOut(pB, s);
      expect(mm(Math.hypot(qA[0] - pA[0], qA[1] - pA[1], qA[2] - pA[2]))).toBe(want);
      expect(Math.hypot(qB[0] - pB[0], qB[1] - pB[1], qB[2] - pB[2])).toBe(0);
    }
  });

  it('exposure of the fixture grooms (default guides, neck, shoulders and torso colliders): points near elMin, none inside the lowest row', () => {
    const colliders = [NECK, ...SHOULDERS, TORSO];
    const got: Record<string, { head: ElMinExposure; torso: ElMinExposure }> = {};
    for (const style of ['long', 'braid', 'ponytail', 'bob', 'afro'] as HairStyle[]) {
      const P = growGroom(groomPreset(style), { scalp: SCALP, head: HEAD, colliders }).strands.positions;
      got[style] = { head: elMinExposure(HEAD, P), torso: elMinExposure(TORSO, P) };
    }
    expect(got).toEqual(EXPOSURE_GROOM);
  });

  it('exposure of a fixture dynamics sequence (long hair, 100 guides, 70° turn on the neck, shoulders still; 50 frames)', () => {
    const groom = growGroom(groomPreset('long', { guides: 100 }), { scalp: SCALP, head: HEAD, colliders: [NECK, ...SHOULDERS] });
    const I: RigidFrame = { origin: [0, 0, 1.6], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
    const turn = (deg: number): RigidFrame => {
      const a = deg * DEG,
        c = Math.cos(a),
        s = Math.sin(a);
      const r = (v: V3): V3 => [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
      return { origin: I.origin, x: r(I.x), y: r(I.y), z: r(I.z) };
    };
    const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
    const head = Array.from({ length: 50 }, (_, f) => turn(70 * smooth((f - 10) / 15)));
    const body = head.map(() => SHOULDERS.map((c) => colliderToWorld(c, I)));
    const d = new HairDynamics({ sequenceId: 'elmin-long-turn', fps: 30, groom, head, headSurface: HEAD, headSolids: [NECK], body });
    const total: ElMinExposure = { points: 0, inBand: 0, inside: 0, maxDisplacementMm: 0 };
    for (let f = 0; f < head.length; f++) {
      const e = elMinExposure(HEAD, d.frame(f).local);
      total.points += e.points;
      total.inBand += e.inBand;
      total.inside += e.inside;
      total.maxDisplacementMm = Math.max(total.maxDisplacementMm, e.maxDisplacementMm);
    }
    expect(total).toEqual(EXPOSURE_TURN);
  });
});

// measured at the X10 head (collision 1.5.1, groom 1.4.1, hair dynamics 1.7.0); a change of any of them moves these
const EXPOSURE_GROOM: Record<string, { head: ElMinExposure; torso: ElMinExposure }> = {
  long: { head: { points: 9600, inBand: 3299, inside: 0, maxDisplacementMm: 0 }, torso: { points: 9600, inBand: 25, inside: 0, maxDisplacementMm: 0 } },
  braid: { head: { points: 9600, inBand: 3566, inside: 0, maxDisplacementMm: 0 }, torso: { points: 9600, inBand: 0, inside: 0, maxDisplacementMm: 0 } },
  ponytail: { head: { points: 9600, inBand: 1950, inside: 0, maxDisplacementMm: 0 }, torso: { points: 9600, inBand: 0, inside: 0, maxDisplacementMm: 0 } },
  bob: { head: { points: 6400, inBand: 538, inside: 0, maxDisplacementMm: 0 }, torso: { points: 6400, inBand: 0, inside: 0, maxDisplacementMm: 0 } },
  afro: { head: { points: 12800, inBand: 0, inside: 0, maxDisplacementMm: 0 }, torso: { points: 12800, inBand: 0, inside: 0, maxDisplacementMm: 0 } },
};
const EXPOSURE_TURN: ElMinExposure = { points: 120000, inBand: 40037, inside: 0, maxDisplacementMm: 0 };
