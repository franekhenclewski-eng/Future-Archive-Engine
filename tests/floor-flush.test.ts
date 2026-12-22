/**
 * Paint, roads and gratings are level with the floor they are on (runtime/geometry.ts levelFloor), so that a character
 * can walk over them. Drawn 3 to 31 mm above the floor, as the sets had them, they were edges under a sole, and
 * every walk across the road line of array-exterior, the deck lines of research-platform or the grating of
 * service-corridor was refused. The films pinned to legacy locomotion keep the sets they were made with.
 */
import fs from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/core/schema.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { contactSchedule } from '../src/engines/character/gait/index.js';
import { FOOT_CONTACT_LIMITS, measureFootContact } from '../src/engines/character/contact-metrics.js';
import { floorAt } from '../src/engines/render/index.js';
import { levelFloor, patchOutline, type FloorPatch } from '../src/engines/render/runtime/geometry.js';
import { groundIssues } from '../src/engines/story/ground.js';
import { locomotionIssues } from '../src/engines/story/locomotion.js';
import { drawnSet, type DrawnSet } from './helpers/drawn-sets.js';
import { runRuntime } from './helpers/runtime-foot-samples.js';

type XZ = [x: number, z: number];

describe('levelFloor', () => {
  const [floor, paint, track] = ['floor', 'paint', 'track'].map((name) => new THREE.MeshStandardMaterial({ name }));
  const patches: FloorPatch[] = [
    { material: track, outline: patchOutline(3, -4, 1, 20, -0.58) },
    { material: paint, outline: patchOutline(0, 0, 4, 0.12) },
    { material: paint, outline: patchOutline(-1, 0, 0.12, 6) },
    { material: null, outline: patchOutline(4, 4, 2, 1) },
  ];
  const built = levelFloor({ x: [-10, 10], z: [-10, 10], tile: 2, material: floor, patches });
  const triangles = built.children.flatMap((o) => {
    const { geometry, material } = o as THREE.Mesh;
    const p = geometry.attributes.position;
    return Array.from({ length: p.count / 3 }, (_, k) => ({
      material: (material as THREE.Material).name,
      at: [0, 1, 2].map((c) => new THREE.Vector3().fromBufferAttribute(p, 3 * k + c)),
    }));
  });
  const area = (name?: string) => triangles.filter((t) => !name || t.material === name).reduce((s, { at: [a, b, c] }) => s + b.clone().sub(a).cross(c.clone().sub(a)).y / 2, 0);

  it('gives every piece its material and leaves the opening open', () => {
    expect(area('paint')).toBeCloseTo(4 * 0.12 + 6 * 0.12 - 0.12 * 0.12, 4);
    expect(area()).toBeCloseTo(20 * 20 - 2 * 1, 3);
    // the track ends inside the floor's edge or beyond it: what is drawn of it is what lies on the floor
    expect(area('track')).toBeGreaterThan(15);
    expect(area('track')).toBeLessThan(20);
    expect(built.children).toHaveLength(3); // one mesh per material
  });

  it('is one level surface that faces up, without a crack or an overlap', () => {
    for (const { at } of triangles) {
      expect(at.every((v) => v.y === 0)).toBe(true);
      expect(at[1].clone().sub(at[0]).cross(at[2].clone().sub(at[0])).y).toBeGreaterThan(0);
    }
    // every edge is shared by two triangles from corner to corner, but for the edges of the floor and of the opening
    const edges = new Map<string, number>();
    const key = (v: THREE.Vector3) => `${v.x},${v.z}`;
    for (const { at } of triangles)
      at.forEach((v, k) => {
        const e = [key(v), key(at[(k + 1) % 3])].sort().join(' ');
        edges.set(e, (edges.get(e) ?? 0) + 1);
      });
    const rim = (e: string) => {
      const [[ax, az], [bx, bz]] = e.split(' ').map((s) => s.split(',').map(Number));
      const on = (u: number, v: number, at: number) => Math.abs(u - at) < 1e-5 && Math.abs(v - at) < 1e-5;
      return [on(ax, bx, -10), on(ax, bx, 10), on(az, bz, -10), on(az, bz, 10), on(ax, bx, 3), on(ax, bx, 5), on(az, bz, 3.5), on(az, bz, 4.5)].some(Boolean);
    };
    expect([...edges].filter(([e, n]) => n !== 2 && !(n === 1 && rim(e)))).toEqual([]);
  });

  it('takes the later patch where two overlap, and tiles a texture as worldPlane does', () => {
    const [a, b] = [paint, track];
    const g = levelFloor({
      x: [0, 6],
      z: [0, 3],
      tile: 3,
      material: floor,
      patches: [
        { material: a, outline: patchOutline(3, 1.5, 2, 2) },
        { material: b, outline: patchOutline(3, 1.5, 1, 1) },
      ],
    });
    const of = (m: THREE.Material) => g.children.find((o) => (o as THREE.Mesh).material === m) as THREE.Mesh;
    const sum = (m: THREE.Mesh) => {
      const p = m.geometry.attributes.position;
      let s = 0;
      for (let k = 0; k < p.count; k += 3) {
        const [u, v, w] = [0, 1, 2].map((c) => new THREE.Vector3().fromBufferAttribute(p, k + c));
        s += v.sub(u).cross(w.sub(u)).y / 2;
      }
      return s;
    };
    expect([sum(of(a)), sum(of(b))].map((s) => +s.toFixed(5))).toEqual([3, 1]);
    const { position, uv } = of(floor).geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      expect(uv.getX(i)).toBeCloseTo(position.getX(i) / 3, 5);
      expect(uv.getY(i)).toBeCloseTo((3 - position.getZ(i)) / 3, 5);
    }
  });
});

/** Points on what is painted or laid in the floor, its material, and its height in the sets of the pinned films (m). */
const FLUSH: Array<{ env: string; what: string; at: XZ[]; material: string; pinned: number }> = [
  {
    env: 'array-exterior',
    what: 'the road',
    at: [
      [1, 10],
      [-3.4, -20],
      [0, 26],
    ],
    material: 'road',
    pinned: 0.01,
  },
  {
    env: 'array-exterior',
    what: 'its centre line',
    at: [
      [0.01, 24.3],
      [-0.06, 0.6],
      [0.02, -23.2],
    ],
    material: 'roadLine',
    pinned: 0.015,
  },
  {
    env: 'research-platform',
    what: 'the walkway lines',
    at: [
      [3.1, -6.5],
      [-8.2, 7.6],
      [-0.5, 2.3],
    ],
    material: 'deckYellow',
    pinned: 0.003,
  },
  {
    env: 'research-platform',
    what: 'the deployment zone',
    at: [
      [1.1, 6.6],
      [-1.3, 9.8],
      [2.01, 8.2],
    ],
    material: 'deckYellow',
    pinned: 0.003,
  },
  {
    env: 'service-corridor',
    what: 'the lines along the walls',
    at: [
      [1.25, -7.1],
      [-1.24, 1.3],
      [-1.23, -13.2],
    ],
    material: 'corLine',
    pinned: 0.002,
  },
  {
    env: 'biotech-lab',
    what: 'the line at the partition',
    at: [
      [0.4, -2.65],
      [-4.1, -2.65],
    ],
    material: 'floorLine',
    pinned: 0.002,
  },
  {
    env: 'lab-interior',
    what: 'the corridor behind the door',
    at: [
      [-2.4, -9.1],
      [-2.9, -11.3],
    ],
    material: 'concreteWall',
    pinned: 0.001,
  },
];

const sets = new Map<string, Promise<DrawnSet>>();
const setOf = (env: string, pinned = false): Promise<DrawnSet> => {
  const key = `${env} ${pinned}`;
  let s = sets.get(key);
  if (!s) sets.set(key, (s = drawnSet(env, 7001, { pinned })));
  return s;
};

describe('paint has no height', () => {
  it.each(FLUSH)(
    '$env: $what',
    async ({ env, at, material, pinned }) => {
      for (const [x, z] of at) {
        // one surface at the height of the floor: nothing to step on, and nothing that flickers against it
        const near = (await setOf(env)).hits(x, z, 0.05).filter((h) => h.y > -0.015);
        expect([...new Set(near.map((h) => h.material))]).toEqual([material]);
        for (const h of near) expect(h.y).toBeCloseTo(0, 9);
        expect(floorAt(env, x, z).y).toBe(0);
        // the pinned films are drawn as they were made
        const film = (await setOf(env, true)).hits(x, z, 0.05).filter((h) => h.y > -0.015);
        expect(film[0].material).toBe(material);
        expect(film[0].y).toBeCloseTo(pinned, 6);
      }
    },
    60_000,
  );

  it('service-corridor: the grating lies in an opening of the floor, its bars level with it', async () => {
    const near = async (x: number, z: number, pinned = false) => (await setOf('service-corridor', pinned)).hits(x, z, 0.05).filter((h) => h.y > -0.2);
    const bar: XZ = [-1.5 + 0.045 * 20, -9.77]; // the 21st bar, between two cross bars
    expect((await near(...bar))[0].y).toBeCloseTo(0, 6);
    expect((await near(...bar, true))[0].y).toBeCloseTo(0.031, 6);
    // between the bars: the dark sheet under them, no floor
    const gap = await near(bar[0] + 0.02, bar[1]);
    expect(gap[0].material).toBe('pit');
    expect(gap[0].y).toBeCloseTo(-0.027, 6);
    // no crack between the frame and the floor, all around
    for (const x of [-1.5299, 1.5299]) expect((await near(x, -9.77))[0].y).toBeGreaterThan(-0.006);
    for (const z of [-9.8 - 1.1299, -9.8 + 1.1299]) expect((await near(0.3, z))[0].y).toBeGreaterThan(-0.006);
  }, 60_000);
});

/** Walks over paint: from, through or to (x, z), at the set's floor. */
const WALKS: Array<{ name: string; env: string; path: XZ[]; turn: number }> = [
  {
    name: 'across the road line',
    env: 'array-exterior',
    path: [
      [-1.2, 0.4],
      [1.4, 0.9],
    ],
    turn: 1.4,
  },
  {
    name: 'along the road line',
    env: 'array-exterior',
    path: [
      [0.02, 20],
      [0.02, 24.2],
    ],
    turn: 0,
  },
  {
    name: 'from the salt onto the road',
    env: 'array-exterior',
    path: [
      [-4.6, 3],
      [-2.2, 3.4],
    ],
    turn: 1.4,
  },
  {
    name: 'across a deck line',
    env: 'research-platform',
    path: [
      [-1.6, 1],
      [0.8, 1.3],
    ],
    turn: 1.45,
  },
  {
    name: 'along a deck line',
    env: 'research-platform',
    path: [
      [-0.5, -5],
      [-0.5, -1.4],
    ],
    turn: 0,
  },
  {
    name: 'through the deployment zone',
    env: 'research-platform',
    path: [
      [1.2, 5.4],
      [1.1, 8.4],
    ],
    turn: 0,
  },
  {
    name: 'across the wall line onto the grating',
    env: 'service-corridor',
    path: [
      [1.2, -6.4],
      [0.3, -9.4],
    ],
    turn: Math.PI,
  },
  {
    name: 'along the corridor over the grating',
    env: 'service-corridor',
    path: [
      [0.1, -7.6],
      [0, -12.2],
    ],
    turn: Math.PI,
  },
  {
    name: 'across the line at the partition',
    env: 'biotech-lab',
    path: [
      [0.4, -1.2],
      [0.5, -3.2],
    ],
    turn: Math.PI,
  },
];

describe('a walk over paint', () => {
  const testbed = JSON.parse(fs.readFileSync('testbeds/testbed-hybrid-control/project.json', 'utf8'));

  it.each(WALKS)('$env: $name is accepted by the validator', ({ env, path, turn }) => {
    const raw = structuredClone(testbed);
    const at = ([x, z]: XZ): Vec3 => [x, 0, z];
    raw.shots = [raw.shots[1]];
    raw.shots[0].duration = 7;
    raw.shots[0].environment = { template: env, params: {} };
    raw.shots[0].characters = [{ cast: 'operator', at: at(path[0]), rotationY: turn, actions: [{ clip: 'walk', start: 0.3, speed: 1.1, path: path.slice(1).map(at) }] }];
    const spec = parseProductionSpec(raw);
    expect([...groundIssues(spec), ...locomotionIssues(spec)].filter((i) => i.severity === 'error')).toEqual([]);
  });

  it.each(WALKS)(
    '$env: $name holds the six limits on the drawn vertices, against the drawn floor',
    async ({ env, path, turn }) => {
      const actions = [{ clip: 'walk' as const, start: 0.3, speed: 1.1, path: path.slice(1).map(([x, z]): Vec3 => [x, 0, z]) }];
      const run = runRuntime([{ character: 'operator-hale', placement: { cast: 'c', at: [path[0][0], 0, path[0][1]], rotationY: turn, actions } }], { envId: env, fps: 30, until: 6.5 });
      expect(run.report.unmeasured).toEqual([]);
      expect(run.report.pass).toBe(true);
      // the same samples once more, against rays cast on the set as it is drawn (a sole rests on the grating's bars)
      const set = await setOf(env);
      const ground = (x: number, z: number): number | null => {
        if (floorAt(env, x, z).surface === 'grating') return 0;
        const y = set.hits(x, z, 0.05)[0]?.y;
        return y === undefined ? null : y;
      };
      const { plans, samples, fresh } = run;
      const r = measureFootContact({ samples, fresh, schedules: Object.fromEntries(Object.entries(plans).map(([c, p]) => [c, contactSchedule(p)])), floor: ground, fps: 30 });
      expect(r.drift.n).toBeGreaterThan(0);
      expect(r.drift.max).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.driftMm);
      expect(r.penetration.max).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.penetrationMm);
      expect(r.lift.max).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.liftMm);
      expect(r.ikError.max).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.ikErrorMm);
      expect(r.lockLoss.unexplained).toEqual([]);
    },
    120_000,
  );
});
