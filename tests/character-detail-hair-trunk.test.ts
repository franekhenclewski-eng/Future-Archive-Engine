// The upper body under moving hair (hair dynamics 1.8.0, collision 1.6.0, torso 1.2.0): the trunk surface carried by the
// chest, long hair that comes to rest on it, in and out of a hood, with a head that turns, sways or stands, and a hood
// whose hem stays on the body. Heads, torso and rig from the committed fixtures (tests/fixtures/character-detail,
// tests/fixtures/motion). Measurements are printed as `HAIR-MEASURE {...}` lines.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HairStyle, RigidFrame, V3 } from '../src/engines/character-detail/contracts.js';
import { fixtureHeadSurface, fixtureNeckCapsule, fixtureTorsoSurface, headFrameFromBone, scalpFromFixture, type ScalpFixture } from '../src/engines/character-detail/hair/scalp.js';
import {
  armJointsFromRest,
  bodyJointsFromRest,
  bodyJointsToLocal,
  colliderKey,
  colliderToLocal,
  colliderToWorld,
  constrainedByContainer,
  containerMesh,
  hemHeight,
  hemOn,
  hoodContainerFromSurface,
  HOOD_SURFACE,
  openBottom,
  penetration,
  radialAxes,
  radialRadius,
  shoulderCapsules,
  surfaceNormal,
  type EquipmentContainer,
  type RadialSurface,
} from '../src/engines/character-detail/hair/collision.js';
import { groomPreset, growGroom, type Groom } from '../src/engines/character-detail/hair/groom.js';
import {
  AIR_DRAG,
  GROOVE,
  HAIR_DYNAMICS_DEFAULTS,
  HairDynamics,
  lengthError,
  PULL_SPEED,
  REST,
  strandDeviation,
  type HairDynamicsParams,
  type HairSequence,
} from '../src/engines/character-detail/hair/dynamics.js';
import { sequenceBody, sequenceGroomColliders } from '../src/engines/character-detail/hair/pipeline.js';
import { armCapsules, trunkSurface, type BodyExport } from '../src/engines/character-detail/hair/torso.js';
import { fixtureSkeleton } from './motion-fixture.js';

const measure = (name: string, v: Record<string, unknown>): void => console.info(`HAIR-MEASURE ${JSON.stringify({ test: name, ...v })}`);
const mm = (m: number): number => Math.round(m * 1e5) / 100;
const TIMEOUT = 180_000;

const FX = JSON.parse(fs.readFileSync('tests/fixtures/character-detail/scalp-e2e-01.json', 'utf8')) as ScalpFixture;
const SCALP = scalpFromFixture(FX);
const HEAD = fixtureHeadSurface(FX);
const NECK = fixtureNeckCapsule(FX)!;
const TORSO = fixtureTorsoSurface(FX)!;
const { rig } = fixtureSkeleton();
const unit = (a: number[]): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const REST_HEAD = (() => {
  const o = 16 * rig.bones.indexOf('head'),
    m = rig.rest;
  return headFrameFromBone({ origin: [m[o + 3], m[o + 7], m[o + 11]], x: unit([m[o], m[o + 4], m[o + 8]]), y: unit([m[o + 1], m[o + 5], m[o + 9]]), z: unit([m[o + 2], m[o + 6], m[o + 10]]) });
})();
const SHOULDERS = shoulderCapsules(bodyJointsToLocal(bodyJointsFromRest(rig.bones, rig.rest), REST_HEAD));
/** the upper arms measured on sleeves of 6 cm around the bones of the rig (the fixture has no arms of its own) */
const ARMS = (() => {
  const joints = armJointsFromRest(rig.bones, rig.rest);
  const positions: number[] = [];
  for (const s of ['L', 'R'] as const) {
    const a = joints.upperarm[s],
      b = joints.elbow[s];
    const t = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]),
      u = unit([t[2], 0, -t[0]]),
      v = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]];
    for (let i = 0; i < 40; i++)
      for (let k = 0; k < 64; k++) for (let j = 0; j < 3; j++) positions.push(a[j] + (i / 40) * (b[j] - a[j]) + 0.06 * (Math.cos((k * Math.PI) / 32) * u[j] + Math.sin((k * Math.PI) / 32) * v[j]));
  }
  const arms = armCapsules({ objects: { Sleeves: { kind: 'garment', positions, triangles: [] } } } as unknown as BodyExport, joints);
  return [...arms.L, ...arms.R].map((c) => colliderToLocal(c, REST_HEAD) as typeof c);
})();
const TRUNK = trunkSurface(TORSO, SHOULDERS);
const HOOD = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { points: Float64Array.from([...FX.cranium, ...SCALP.positions]), body: [...SHOULDERS, NECK, TRUNK], over: [NECK, TRUNK] });

const I: RigidFrame = { origin: [0, 0, 1.6], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
/** the head turned: yaw about its up axis, then pitch about its x, then roll about its y (degrees) */
function posed(yaw: number, pitch: number, roll = 0): RigidFrame {
  const about = (axis: 0 | 1 | 2, deg: number, v: V3): V3 => {
    const c = Math.cos((deg * Math.PI) / 180),
      s = Math.sin((deg * Math.PI) / 180);
    return axis === 0 ? [v[0], c * v[1] - s * v[2], s * v[1] + c * v[2]] : axis === 1 ? [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]] : [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
  };
  const turn = (v: V3): V3 => about(2, yaw, about(0, pitch, about(1, roll, v)));
  return { origin: I.origin, x: turn([1, 0, 0]), y: turn([0, 1, 0]), z: turn([0, 0, 1]) };
}
const grooms = new Map<string, Groom>();
const groomOf = (style: HairStyle, guides: number): Groom => {
  const id = `${style}-${guides}`;
  let g = grooms.get(id);
  if (!g) grooms.set(id, (g = growGroom(groomPreset(style, { guides }), { scalp: SCALP, head: HEAD, colliders: sequenceGroomColliders([NECK], body(I), I) })));
  return g;
};
const body = (chest: RigidFrame): ReturnType<typeof sequenceBody> =>
  sequenceBody(
    SHOULDERS.map((c) => colliderToWorld(c, chest)),
    { trunk: TRUNK, neck: NECK },
    chest,
  );
/** a sequence on a still body */
const sequence = (id: string, groom: Groom, head: RigidFrame[], fps: number, more: Partial<HairSequence> = {}): HairSequence => {
  const still = body(I);
  return { sequenceId: id, fps, groom, head, headSurface: HEAD, headSolids: [NECK], body: head.map(() => still), ...more };
};
const worn = (hood: EquipmentContainer): Partial<HairSequence> => ({ equipment: { initial: [{ id: 'hood', kind: 'hood', up: true }], containers: { hood } } });
/** the largest move of a guide point relative to the head in each frame (m; 0 for frame 0) */
const moves = (d: HairDynamics): number[] =>
  Array.from({ length: d.frames }, (_, f) => {
    if (f === 0) return 0;
    const A = d.frame(f - 1).local,
      B = d.frame(f).local;
    let most = 0;
    for (let i = 0; i < B.length; i += 3) most = Math.max(most, Math.hypot(B[i] - A[i], B[i + 1] - A[i + 1], B[i + 2] - A[i + 2]));
    return most;
  });
const most = (m: readonly number[], from: number, to = m.length): number => Math.max(0, ...m.slice(from, to));
/** neutral for a third of a second, to the pose in half a second, then still for `hold` seconds (`sway`: with 0.6° of yaw and
 * 0.5° of pitch on top, times its value in each frame); and the frame it stands from */
const nodTo = (fps: number, hold: number, yaw: number, pitch: number, roll = 0, sway: (f: number) => number = () => 0): { head: RigidFrame[]; stands: number } => ({
  head: Array.from({ length: Math.round((5 / 6 + hold) * fps) + 1 }, (_, f) => {
    const t = Math.min(1, Math.max(0, (f / fps - 1 / 3) / 0.5)),
      u = t * t * (3 - 2 * t);
    return posed(yaw * u + 0.6 * sway(f), pitch * u + 0.5 * sway(f), roll * u);
  }),
  stands: Math.ceil((5 / 6) * fps - 1e-9),
});

describe('the trunk (torso 1.2.0)', () => {
  it('has a radius in every direction, ends at the shoulder joints, and keeps the measured torso everywhere else', () => {
    const joint = Math.max(...SHOULDERS.flatMap((c) => [Math.abs(c.a[0] - TORSO.center[0]), Math.abs(c.b[0] - TORSO.center[0])]));
    const below = TRUNK.elevations - TORSO.elevations;
    expect(TORSO.radius.some((r) => r === 0)).toBe(true);
    expect(Math.min(...TRUNK.radius)).toBeGreaterThan(0.02);
    let kept = 0,
      cut = 0;
    for (let e = 0; e < TORSO.elevations; e++)
      for (let a = 0; a < TORSO.azimuths; a++) {
        const el = TORSO.elMin + (e / (TORSO.elevations - 1)) * (TORSO.elMax - TORSO.elMin);
        const across = Math.abs(Math.sin((2 * Math.PI * a) / TORSO.azimuths)) * Math.cos(el);
        const was = TORSO.radius[e * TORSO.azimuths + a],
          is = TRUNK.radius[(e + below) * TORSO.azimuths + a];
        if (was === 0) continue;
        expect(is * across).toBeLessThanOrEqual(joint + 1e-9);
        if (was * across <= joint) {
          expect(is).toBe(was);
          kept++;
        } else cut++;
      }
    expect(kept).toBeGreaterThan(1000);
    expect(cut).toBeGreaterThan(50);
    // straight walls below the measured band
    for (let a = 0; a < TRUNK.azimuths; a++) {
      const flat = (e: number): number => TRUNK.radius[e * TRUNK.azimuths + a] * Math.cos(TRUNK.elMin + (e / (TRUNK.elevations - 1)) * (TRUNK.elMax - TRUNK.elMin));
      for (let e = 0; e < below; e++) expect(flat(e)).toBeCloseTo(flat(below), 9);
    }
    expect(() => trunkSurface(TORSO, [])).toThrow(/shoulder/);
    expect(() => trunkSurface({ ...TORSO, radius: new Float64Array(TORSO.radius.length) }, SHOULDERS)).toThrow(/without data/);
  });

  it('is carried by the chest: the same point of it has the same depth and the same normal, turned; and back again', () => {
    const chest = posed(25, -20, 10);
    const there = colliderToWorld(TRUNK, chest);
    const turned = (v: V3): V3 => [0, 1, 2].map((k) => v[0] * chest.x[k] + v[1] * chest.y[k] + v[2] * chest.z[k]) as V3;
    for (const p of [
      [0.1, 0.02, -0.15],
      [-0.12, 0.08, -0.25],
      [0.02, -0.09, -0.3],
      [0.05, 0.1, -0.12],
    ] as V3[]) {
      const q = turned(p).map((v, k) => v + chest.origin[k]) as V3;
      expect(penetration(there, q)).toBeCloseTo(penetration(TRUNK, p), 9);
      const n = turned(surfaceNormal(TRUNK, p)!),
        m = surfaceNormal(there, q)!;
      for (let k = 0; k < 3; k++) expect(m[k]).toBeCloseTo(n[k], 6);
    }
    const back = colliderToLocal(there, chest);
    for (let k = 0; k < 3; k++) {
      expect(back.center[k]).toBeCloseTo(TRUNK.center[k], 12);
      expect(radialAxes(back).z[k]).toBeCloseTo([0, 0, 1][k], 12);
    }
    expect(JSON.stringify(colliderKey(there))).not.toBe(JSON.stringify(colliderKey({ ...there, axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } })));
    expect(radialRadius(there, turned([0, 1, -1]))).toBeCloseTo(radialRadius(TRUNK, [0, 1, -1]), 9);
    const cap = colliderToLocal(colliderToWorld(NECK, chest), chest);
    for (let k = 0; k < 3; k++) expect(cap.a[k]).toBeCloseTo(NECK.a[k], 12);
  });

  it('is part of what a sequence is made of: another trunk or another way of the chest is another content key', () => {
    const g = groomOf('short', 40);
    const head = [I, I, I];
    const key = (b: HairSequence['body']): string => new HairDynamics({ ...sequence('trunk-key', g, head, 24), body: b }).simulation.key;
    const still = key(head.map(() => body(I)));
    expect(key(head.map(() => body(I)))).toBe(still);
    expect(key(head.map((_, f) => body(posed(0, f === 2 ? 1 : 0))))).not.toBe(still);
    const wider: RadialSurface = { ...TRUNK, radius: TRUNK.radius.map((r) => r * 1.01) };
    expect(key(head.map(() => sequenceBody(SHOULDERS, { trunk: wider, neck: NECK }, I)))).not.toBe(still);
    expect(sequenceBody(SHOULDERS, { trunk: TRUNK, neck: null }, I)).toHaveLength(SHOULDERS.length + 1);
  });
});

describe('long hair on the trunk (hair dynamics 1.8.0)', () => {
  it(
    'a head that nods by 1° in 4 s does not make it creep: no point moves 1 mm a frame (11 mm with the rest pull dropped at once inside the body and the whole pace)',
    () => {
      // either of the two alone holds it (IN_BODY 0.3 mm, PACE 0.6 mm), so this test does not guard the rest pull that fades
      // inside the body: that is the one on the ponytail in the plain hood in tests/character-detail-dynamics.test.ts
      const fps = 24,
        N = 7 * fps;
      const head = Array.from({ length: N }, (_, f) => posed(0, Math.sin((2 * Math.PI * f) / (4 * fps))));
      const m = moves(new HairDynamics(sequence('trunk-nod', groomOf('long', 100), head, fps)));
      measure('trunk-nod', { lastPeriodMm: mm(most(m, N - 4 * fps)) });
      expect(most(m, N - 4 * fps)).toBeLessThan(0.001);
    },
    TIMEOUT,
  );

  for (const [name, yaw, pitch, hood] of [
    ['pitched −36°', 0, -36, false],
    ['turned 70°', 70, 0, false],
    ['pitched −33° and turned −37° in the hood', -37, -33, true],
    ['pitched −21° and turned 37° in the hood', 37, -21, true],
  ] as [string, number, number, boolean][])
    it(
      `after a head ${name} in half a second (24 fps) it lies on the body and is still ${REST.stands} s later`,
      () => {
        const fps = 24;
        const { head, stands } = nodTo(fps, REST.stands + 0.5, yaw, pitch);
        const d = new HairDynamics(sequence(`trunk-${name}`, groomOf('long', 100), head, fps, hood ? worn(HOOD) : {}));
        const m = moves(d);
        // the load last changes in the frame after the one the head stands from (its acceleration ends there)
        const still = stands + 1 + Math.round(REST.stands * fps) + 1;
        let deepest = 0;
        const W = d.frame(d.frames - 1).positions,
          there = colliderToWorld(TRUNK, I);
        for (let i = 0; i < W.length; i += 3) deepest = Math.max(deepest, penetration(there, [W[i], W[i + 1], W[i + 2]]));
        measure('trunk-still', { name, turningMm: mm(most(m, 1, stands + 1)), afterMm: mm(most(m, stands + 1)), stillMm: mm(most(m, still)), deepestMm: mm(deepest) });
        // no strand goes faster than hair falls, 1 m/s (AIR_DRAG.fallSpeed; the test holds the number, so that a change of the
        // constant cannot move it): 76 mm in a frame in the hood, pitched −33° and turned −37°, when a segment that found no way
        // out near where it was started from another direction at once
        expect(most(m, stands + 1)).toBeLessThanOrEqual(1.001 / fps);
        expect(most(m, still)).toBe(0);
        expect(deepest).toBeLessThan(0.001);
      },
      TIMEOUT,
    );

  it(
    'a nod of 22° in the hood does not throw a lock over: no point goes faster than hair falls, during the nod or after it (52 and 81 mm in a frame before)',
    () => {
      const fps = 24;
      const head = Array.from({ length: 40 }, (_, f) => {
        const t = Math.min(1, Math.max(0, (f / fps - 0.3) / 0.5));
        return posed(0, -22.3 * t * t * (3 - 2 * t));
      });
      const m = moves(new HairDynamics(sequence('small-nod', groomOf('long', 100), head, fps, worn(HOOD))));
      measure('small-nod', { turningMm: mm(most(m, 1, 21)), afterMm: mm(most(m, 21)) });
      expect(most(m, 1)).toBeLessThanOrEqual(1.001 / fps);
    },
    TIMEOUT,
  );
});

describe('the upper arms beside the trunk (torso 1.2.0, armCapsules)', () => {
  it(
    'long hair that slides over the edge of the trunk lies on the arm (17 of 60 strands up to 58 mm deep in the sleeve without the arms)',
    () => {
      const g = groomOf('long', 60);
      const { head, stands } = nodTo(24, 0.5, -61, 15);
      const limbs = (list: typeof SHOULDERS) =>
        sequenceBody(
          list.map((c) => colliderToWorld(c, I)),
          { trunk: TRUNK, neck: NECK },
          I,
        );
      const arms = ARMS.map((c) => colliderToWorld(c, I));
      /** strands with a point deeper in an arm than 5 mm in the last frame, and the deepest point (m) */
      const inArms = (body: ReturnType<typeof limbs>) => {
        const d = new HairDynamics(sequence(`arms-${body.length}`, g, head, 24, { body: head.map(() => body) }));
        const P = d.frame(d.frames - 1).positions;
        let deepest = 0;
        const strands = new Set<number>();
        for (let i = 0; i < P.length; i += 3) {
          const depth = Math.max(...arms.map((c) => penetration(c, [P[i], P[i + 1], P[i + 2]])));
          deepest = Math.max(deepest, depth);
          if (depth > 0.005) strands.add(Math.floor(i / 3 / g.strands.points));
        }
        return { strands: strands.size, deepest };
      };
      const without = inArms(limbs(SHOULDERS)),
        now = inArms(limbs([...SHOULDERS, ...ARMS]));
      measure('trunk-arms', { stands, without: [without.strands, mm(without.deepest)], now: [now.strands, mm(now.deepest)] });
      expect(without.strands).toBeGreaterThan(5);
      expect(now.strands).toBe(0);
    },
    TIMEOUT,
  );
});

describe('where the hold stops the hair (hair dynamics 1.8.0, REST.stands)', () => {
  it(
    'after a head turned 70° no strand is stopped on its way: each is within 20 mm of where the solve alone takes it in 4 s more',
    () => {
      const fps = 24;
      const g = groomOf('long', 100);
      const end = (hold: number, rest: 'hold' | 'creep'): Float64Array => {
        const d = new HairDynamics({ ...sequence(`trunk-stop-${rest}`, g, nodTo(fps, hold, 70, 0).head, fps), params: { rest } });
        return d.frame(d.frames - 1).local;
      };
      const off = strandDeviation(end(REST.stands + 0.5, 'hold'), end(REST.stands + 4.5, 'creep'), g.strands.points);
      measure('trunk-stop', { maxMm: mm(off.max) });
      expect(off.max).toBeLessThan(0.02);
    },
    TIMEOUT,
  );
});

describe('hair under a figure that is never quite still (hair dynamics 1.8.0, PACE)', () => {
  it(
    'after a turn of the head it comes to rest on a body that breathes, and no lock jumps later (34 mm in one frame, 2 to 4 s after the stop, when every breath started the two seconds of REST again)',
    () => {
      const fps = 24;
      const wave = (f: number, period: number): number => Math.sin((2 * Math.PI * f) / fps / period);
      // the head looks about by 0.6° and nods by 0.5°, the chest tips by 0.45° and rises by 2 mm, and the head with it
      const { head, stands } = nodTo(fps, 4, 33, -34, 0, (f) => wave(f, 5.3));
      const chest = head.map((_, f) => ({ ...posed(0, 0.45 * wave(f, 3.8)), origin: [0, 0, I.origin[2] + 0.002 * wave(f, 3.8)] as V3 }));
      const breathing = { head: head.map((h, f) => ({ ...h, origin: chest[f].origin })), body: chest.map(body) };
      const m = moves(new HairDynamics({ ...sequence('trunk-alive', groomOf('long', 60), head, fps), ...breathing }));
      const late = most(m, stands + 1 + Math.round(REST.stands * fps));
      measure('trunk-alive', { turningMm: mm(most(m, 1, stands + 1)), afterMm: mm(most(m, stands + 1)), lateMm: mm(late) });
      expect(most(m, 1, stands + 1)).toBeGreaterThan(0.02);
      expect(late).toBeLessThan(0.003);
    },
    TIMEOUT,
  );

  it(
    'a head that moves by 1° after a still time sets no lock going (a braid that the hold had stopped on its way jumped 59 mm in one frame when that ended the hold)',
    () => {
      const fps = 24;
      const from = Math.round(3.5 * fps) + 2;
      const { head, stands } = nodTo(fps, 4.5, -52, -31, 0, (f) => {
        const t = Math.min(1, Math.max(0, (f - from) / (0.5 * fps)));
        return 1.8 * t * t * (3 - 2 * t);
      });
      const m = moves(new HairDynamics(sequence('trunk-wake', groomOf('braid', 60), head, fps)));
      measure('trunk-wake', { stillMm: mm(most(m, from - fps, from)), awakeMm: mm(most(m, from)) });
      expect(from).toBeGreaterThan(stands + REST.stands * fps);
      expect(most(m, from - Math.round(0.25 * fps), from)).toBeLessThan(0.0005);
      expect(most(m, from)).toBeLessThan(0.005);
    },
    TIMEOUT,
  );
});

describe('hair keeps its length on the body (hair dynamics 1.8.0)', () => {
  const longest = (style: HairStyle, guides: number, pitch: number, item?: EquipmentContainer): number => {
    const fps = 24,
      groom = groomOf(style, guides);
    const { head } = nodTo(fps, REST.stands + 0.3, 0, pitch);
    const d = new HairDynamics(sequence(`length-${style}-${pitch}`, groom, head, fps, item ? worn(item) : {}));
    const off = Math.max(...head.map((_, f) => lengthError(d.frame(f).positions, groom.strands.segment, groom.strands.points)));
    measure('trunk-length', { style, guides, pitch, hood: !!item, lengthErrorPct: Math.round(off * 1e5) / 1000 });
    return off;
  };

  it('a root that a head pitched back 45° puts into the foot of the neck does not stretch its strand (bob 107 %, short hair 18 % before)', () => {
    // the roots of the nape are in that neck, so no point next to them is both outside it and at its segment length
    const F = posed(0, -45);
    const foot = colliderToWorld(NECK, I);
    const S = groomOf('bob', 60).strands;
    let inside = 0;
    for (let i = 0; i < S.positions.length; i += 3 * S.points) {
      const q = colliderToWorld({ kind: 'sphere', id: 'root', center: [S.positions[i], S.positions[i + 1], S.positions[i + 2]], radius: 0 }, F);
      if (q.kind === 'sphere' && penetration(foot, q.center) > 0.002) inside++;
    }
    expect(inside).toBeGreaterThan(0);
    for (const style of ['bob', 'short'] as const) expect(longest(style, 60, -45)).toBeLessThan(GROOVE.tolerance);
  });

  it(
    'a strand that is being brought to rest between two contacts stops, and is not squeezed there (2.1 % and 1.2 % before)',
    () => {
      for (const item of [undefined, HOOD]) expect(longest('long', 150, -36, item)).toBeLessThanOrEqual(GROOVE.astray);
    },
    TIMEOUT,
  );

  it(
    'with head frames whose axes are rounded to four decimals, as an exported head has them (0.06 % in 5 s, and 1.1 % on e2e-02, when every carry of a strand that the solve holds back stretched it a little)',
    () => {
      const fps = 24;
      const round = (v: readonly number[]): V3 => v.map((x) => Math.round(x * 1e4) / 1e4) as V3;
      const exported = Array.from({ length: 5 * fps }, (_, f) => posed(20, -37 + Math.sin((2 * Math.PI * f) / (4 * fps)))).map((F) => ({
        origin: F.origin,
        x: round(F.x),
        y: round(F.y),
        z: round(F.z),
      }));
      const g = groomOf('long', 60);
      const d = new HairDynamics(sequence('rounded', g, exported, fps));
      const off = Math.max(...exported.map((_, f) => lengthError(d.frame(f).positions, g.strands.segment, g.strands.points)));
      measure('rounded-frames', { lengthErrorPct: Math.round(off * 1e5) / 1000 });
      expect(off).toBeLessThan(1e-5);
    },
    TIMEOUT,
  );
});

describe('the hem of a hood (collision 1.6.0)', () => {
  const at = (head: RigidFrame): ReturnType<typeof body> => body(I).map((c) => colliderToLocal(c, head));
  const chest = (head: RigidFrame): RadialSurface => at(head).find((c): c is RadialSurface => c.kind === 'radial')!;

  it('rests on the trunk: with the head as the hood was made it is the open bottom of the hood', () => {
    expect(HOOD.hem?.on).toBe('trunk');
    // (found by following the wall down its columns, there by its points: within a millimetre)
    expect(Math.abs(hemHeight(HOOD, at(I)) - HOOD.hem!.height)).toBeLessThan(0.001);
    const c = hemOn(HOOD, chest(I), HOOD.hem!.height);
    const bottom = openBottom(c)!,
      was = openBottom(HOOD)!;
    for (let k = 0; k < 3; k++) expect(bottom.normal[k]).toBeCloseTo(was.normal[k], 9);
    expect(bottom.offset).toBeCloseTo(was.offset, 9);
    expect(() => hemHeight(HOOD, [NECK])).toThrow(/hem/);
    expect(openBottom({ ...HOOD, openBelowZ: -Infinity })).toBe(null);
  });

  it('stays on the body when the head pitches back: the wall is raised off the back, not pushed into it, and the drawn hood ends there', () => {
    for (const pitch of [-40, -20, 20]) {
      const head = posed(0, pitch);
      const local = at(head);
      const height = hemHeight(HOOD, local);
      const c = hemOn(HOOD, chest(head), height);
      expect(height).toBeGreaterThanOrEqual(HOOD.hem!.height);
      const mesh = containerMesh(c);
      const bottom = openBottom(c)!;
      let low = Infinity,
        deepest = 0;
      for (let i = 0; i < mesh.positions.length; i += 3) {
        const p: V3 = [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]];
        low = Math.min(low, bottom.offset - (p[0] * bottom.normal[0] + p[1] * bottom.normal[1] + p[2] * bottom.normal[2]));
        for (const b of local) deepest = Math.max(deepest, penetration(b, p));
      }
      measure('hem', { pitch, raisedMm: mm(height - HOOD.hem!.height), deepestMm: mm(deepest) });
      expect(low).toBeGreaterThan(-1e-6);
      expect(Math.abs(low)).toBeLessThan(1e-6);
      expect(deepest).toBeLessThan(HOOD_SURFACE.bodyGap);
      // open below the hem, a container above it
      const n = bottom.normal,
        p = n.map((v) => v * bottom.offset) as V3;
      expect(
        constrainedByContainer(
          { ...c, opening: undefined },
          p.map((v, k) => v + 0.001 * n[k]),
        ),
      ).toBe(false);
      expect(
        constrainedByContainer(
          { ...c, opening: undefined },
          p.map((v, k) => v - 0.001 * n[k]),
        ),
      ).toBe(true);
    }
  });

  it(
    'a head pitched back in the hood does not pull the hair along with the collar in one frame (399 mm with a collar that turned with the head)',
    () => {
      const fps = 24;
      const { head, stands } = nodTo(fps, 0.25, 0, -40);
      const run = (hood: EquipmentContainer, params: Partial<HairDynamicsParams> = {}): number =>
        most(moves(new HairDynamics(sequence('hem-pitch', groomOf('long', 100), head, fps, { ...worn(hood), params }))), 1, stands + 1);
      const { hem: _, ...rigid } = HOOD;
      // without the speed limit, which holds back what the wall does (57 mm)
      const free = { fallSpeed: null };
      const now = run(HOOD),
        [still, before] = [run(HOOD, free), run(rigid, free)];
      measure('hem-pitch', { mm: mm(now), withoutLimitMm: mm(still), withTheCollarOnTheHeadMm: mm(before) });
      expect(now).toBeLessThan(0.1);
      expect(still).toBeLessThan(0.1);
      expect(before).toBeGreaterThan(0.3);
    },
    TIMEOUT,
  );

  it(
    'a head that nods in the hood does not throw a ponytail over the hem and back (34.5 mm in one frame when hair that hardly moves was thrown by its contacts, SLOWED_SPEED)',
    () => {
      const fps = 24;
      const head = Array.from({ length: 4 * fps }, (_, f) => posed(0, -25 + Math.sin((2 * Math.PI * f) / (2 * fps))));
      const m = moves(new HairDynamics(sequence('hem-nod', groomOf('ponytail', 60), head, fps, worn(HOOD))));
      measure('hem-nod', { maxMm: mm(most(m, 1)) });
      expect(most(m, 1)).toBeLessThan(0.005);
    },
    TIMEOUT,
  );

  // an afro at the front hairline stands in front of the opening of the hood, farther out than its wall, until the wall has
  // pressed the rest of the strand down; and a strand that the wall folds went over at once (80 and 150 guides, which broke
  // the limit until TAKE_IN.speed)
  for (const { guides, before, limit } of [
    { guides: 40, before: 14.4, limit: 0.014 },
    { guides: 80, before: 14.2, limit: 0.014 },
    { guides: 120, before: 22.8, limit: 0.014 },
    { guides: 150, before: 14.1, limit: 0.014 },
    { guides: 200, before: 23.9, limit: 0.014 },
  ])
    it(
      `goes up over an afro (${guides} guides) without putting a tail in front of it through its front in one frame (${before} mm before), and the hair is inside when the donning ends`,
      () => {
        const fps = 24,
          on = 4;
        const g = groomOf('afro', guides);
        const d = new HairDynamics(
          sequence(
            'hood-edge',
            g,
            Array.from({ length: on + 2 * HAIR_DYNAMICS_DEFAULTS.containFrames }, () => I),
            fps,
            { equipment: { events: [{ frame: on, id: 'hood', item: { id: 'hood', kind: 'hood', up: true } }], containers: { hood: HOOD } } },
          ),
        );
        const m = moves(d);
        let outside = 0,
          length = 0;
        for (let f = on; f < d.frames; f++) {
          const { local, positions } = d.frame(f);
          length = Math.max(length, lengthError(positions, g.strands.segment, g.strands.points));
          if (f < on + HAIR_DYNAMICS_DEFAULTS.containFrames - 1) continue;
          for (let i = 0; i < local.length; i += 3) if ((i / 3) % g.strands.points !== 0) outside = Math.max(outside, penetration(HOOD, [local[i], local[i + 1], local[i + 2]]));
        }
        measure('hood-edge', {
          guides,
          maxMm: mm(most(m, 1)),
          afterMm: mm(most(m, on + HAIR_DYNAMICS_DEFAULTS.containFrames)),
          outsideMm: mm(outside),
          lengthErrorPct: Math.round(length * 1e5) / 1000,
        });
        expect(most(m, 1)).toBeLessThan(limit);
        expect(outside).toBeLessThan(1e-9);
        expect(length).toBeLessThan(0.005);
      },
      TIMEOUT,
    );

  it('is part of the content key, and the parameters that go with the trunk are the defaults', () => {
    const { hem: _, ...rigid } = HOOD;
    expect(JSON.stringify(colliderKey(HOOD))).not.toBe(JSON.stringify(colliderKey(rigid)));
    expect(HAIR_DYNAMICS_DEFAULTS.pullSpeed).toBe(PULL_SPEED.value);
    expect(HAIR_DYNAMICS_DEFAULTS.fallSpeed).toBe(AIR_DRAG.fallSpeed);
  });
});
