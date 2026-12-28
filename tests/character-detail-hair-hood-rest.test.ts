/**
 * Collision 1.5.0 (round S): hair at rest in the hood the CLI builds. The 1.4.1 hood's wall below the head stepped
 * between neighbouring azimuth columns (up to 7.5 mm per 5°, the normal turning up to 71.5° inside one grid cell);
 * long hair that rested on such a step with the head pitched −20° cycled stick/slip with hair dynamics 1.6.0 and never
 * came to rest. With the continuous wall of 1.5.0 the same case comes to rest with dynamics 1.6.0.
 *
 * Round T: run with the hair dynamics defaults (1.7.0: frictionDepth 'normal', gravityInBody 'full'). With those
 * defaults this test fails on collision 1.4.1 (pre-roll not converged, 0.52 mm a frame) and passes on 1.5.0, so it
 * guards collision 1.5.0. Round R's frictionDepth 'push' (opt-in) also brings the case to rest on 1.4.1, which is why
 * this test passed on 1.4.1 while 'push' was the default (round R2).
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RigidFrame, V3 } from '../src/engines/character-detail/contracts.js';
import { fixtureHeadSurface, fixtureNeckCapsule, headFrameFromBone, scalpFromFixture, type ScalpFixture } from '../src/engines/character-detail/hair/scalp.js';
import { bodyJointsFromRest, bodyJointsToLocal, colliderToWorld, hoodContainerFromSurface, shoulderCapsules } from '../src/engines/character-detail/hair/collision.js';
import { groomPreset, growGroom, type Groom } from '../src/engines/character-detail/hair/groom.js';
import { HairDynamics, lengthError } from '../src/engines/character-detail/hair/dynamics.js';
import { fixtureSkeleton } from './motion-fixture.js';

const measure = (name: string, v: Record<string, unknown>): void => console.info(`HAIR-MEASURE ${JSON.stringify({ test: name, ...v })}`);

const FX = JSON.parse(fs.readFileSync('tests/fixtures/character-detail/scalp-e2e-01-helmet.json', 'utf8')) as ScalpFixture;
const SCALP = scalpFromFixture(FX);
const HEAD = fixtureHeadSurface(FX);
const NECK = fixtureNeckCapsule(FX)!;
const { rig } = fixtureSkeleton();
const norm = (a: number[]): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const REST_HEAD = (() => {
  const o = 16 * rig.bones.indexOf('head'),
    m = rig.rest;
  return headFrameFromBone({ origin: [m[o + 3], m[o + 7], m[o + 11]], x: norm([m[o], m[o + 4], m[o + 8]]), y: norm([m[o + 1], m[o + 5], m[o + 9]]), z: norm([m[o + 2], m[o + 6], m[o + 10]]) });
})();
const SHOULDERS_LOCAL = shoulderCapsules(bodyJointsToLocal(bodyJointsFromRest(rig.bones, rig.rest), REST_HEAD));
// the hood the CLI builds: from the head surface, the clearance kept at the skin and roots, resting on the body
const HOOD = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { points: Float64Array.from([...FX.cranium, ...SCALP.positions]), body: [...SHOULDERS_LOCAL, NECK] });

const I: RigidFrame = { origin: [0, 0, 1.6], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
function rotAbout(axis: V3, deg: number, f: RigidFrame = I): RigidFrame {
  const a = (deg * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  const r = (v: V3): V3 => {
    const d = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];
    const x: V3 = [axis[1] * v[2] - axis[2] * v[1], axis[2] * v[0] - axis[0] * v[2], axis[0] * v[1] - axis[1] * v[0]];
    return [v[0] * c + x[0] * s + axis[0] * d * (1 - c), v[1] * c + x[1] * s + axis[1] * d * (1 - c), v[2] * c + x[2] * s + axis[2] * d * (1 - c)];
  };
  return { origin: f.origin, x: r(f.x), y: r(f.y), z: r(f.z) };
}

describe('hair at rest in the hood the CLI builds (collision 1.5.0)', () => {
  it('long hair with the head pitched −20° in the body-aware hood, shoulders carried, comes to rest with the dynamics defaults (1.4.1 with the same defaults: 0.52 mm a frame)', () => {
    // grown against the head and neck only: the long hair hangs straight down and the hood's lower wall takes it
    const groom: Groom = growGroom(groomPreset('long', { guides: 100 }), { scalp: SCALP, head: HEAD, colliders: [NECK] });
    const head = Array.from({ length: 12 }, () => rotAbout([1, 0, 0], -20));
    const d = new HairDynamics({
      sequenceId: 'hood-rest-long-pitch-20',
      fps: 30,
      groom,
      head,
      headSurface: HEAD,
      headSolids: [NECK],
      body: head.map((f) => SHOULDERS_LOCAL.map((c) => colliderToWorld(c, f))),
      equipment: { initial: [{ id: 'hood', kind: 'hood', up: true }], containers: { hood: HOOD } },
    });
    const report = d.definition.settle();
    const L0 = d.frame(0).local;
    let fromSettled = 0;
    for (let i = 0; i < L0.length; i += 3) fromSettled = Math.max(fromSettled, Math.hypot(L0[i] - report.local[i], L0[i + 1] - report.local[i + 1], L0[i + 2] - report.local[i + 2]));
    let move = 0,
      lenErr = 0,
      prev = Float64Array.from(d.frame(0).positions);
    for (let f = 1; f < d.frames; f++) {
      const P = d.frame(f).positions;
      for (let i = 0; i < P.length; i += 3) move = Math.max(move, Math.hypot(P[i] - prev[i], P[i + 1] - prev[i + 1], P[i + 2] - prev[i + 2]));
      lenErr = Math.max(lenErr, lengthError(P, groom.strands.segment, groom.strands.points));
      prev = Float64Array.from(P);
    }
    measure('hood-rest-long-pitch-20', {
      preRollFrames: report.frames,
      converged: report.converged,
      frame0FromSettledUm: Math.round(fromSettled * 1e7) / 10,
      maxMoveFromFrame1Um: Math.round(move * 1e7) / 10,
    });
    expect(report.converged).toBe(true);
    expect(fromSettled).toBeLessThan(0.00001);
    expect(move).toBeLessThan(0.00001);
    expect(lenErr).toBeLessThanOrEqual(0.03);
  });

  // A strand at the open collar is held there by the collar's plane, where the way out is nearer than the wall. The groove
  // solve (hair dynamics 1.8.0) took the wall for its plane all the same, and strands went round between the two for ever.
  for (const yaw of [-37, -39])
    it(`after a head pitched −33° and turned ${yaw}° in half a second, the shoulders still, the strands at the collar come to rest by the solve alone (a strand at 10.8 mm a frame for ever in one of the two)`, () => {
      const fps = 24,
        stands = 20,
        N = stands + 4 * fps;
      const head = Array.from({ length: N }, (_, f) => {
        const t = Math.min(1, Math.max(0, (f - 8) / 12)),
          u = t * t * (3 - 2 * t);
        return rotAbout([0, 0, 1], yaw * u, rotAbout([1, 0, 0], -33 * u));
      });
      const body = SHOULDERS_LOCAL.map((c) => colliderToWorld(c, I));
      const groom = growGroom(groomPreset('long', { guides: 100 }), { scalp: SCALP, head: HEAD, colliders: [NECK, ...SHOULDERS_LOCAL] });
      const d = new HairDynamics({
        sequenceId: `hood-collar-${yaw}`,
        fps,
        groom,
        head,
        headSurface: HEAD,
        headSolids: [NECK],
        body: head.map(() => body),
        equipment: { initial: [{ id: 'hood', kind: 'hood', up: true }], containers: { hood: HOOD } },
        params: { rest: 'creep' },
      });
      let last = 0;
      for (let f = N - fps; f < N; f++) {
        const A = d.frame(f - 1).local,
          B = d.frame(f).local;
        for (let i = 0; i < B.length; i += 3) last = Math.max(last, Math.hypot(B[i] - A[i], B[i + 1] - A[i + 1], B[i + 2] - A[i + 2]));
      }
      measure('hood-collar', { yaw, lastSecondMm: Math.round(last * 1e6) / 1000 });
      expect(last).toBeLessThan(0.00005);
    }, 180_000);
});
