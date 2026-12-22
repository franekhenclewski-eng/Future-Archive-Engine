/**
 * The floor table (src/engines/render/library/floors.ts) against the drawn ground of every set: the set builders run in
 * Node (tests/helpers/drawn-sets.ts), rays are cast straight down along transects of the walkable area, and the highest
 * surface of the ground must be where `floorAt` says, within the owner's penetration limit of 2 mm.
 *
 * Not ground: objects (anything drawn between 6 cm above the floor and the height of a door), the sides and rounded
 * edges of a raised surface, and the cables that lie on the laboratory floor (LAID_ON_THE_FLOOR).
 */
import { describe, expect, it } from 'vitest';
import { environments, FLOORS, floorAt } from '../src/engines/render/index.js';
import { FOOT_CONTACT_LIMITS } from '../src/engines/character/index.js';
import { drawnSet, type DrawnHit, type DrawnSet } from './helpers/drawn-sets.js';

const TOLERANCE = FOOT_CONTACT_LIMITS.penetrationMm / 1000 + 1e-6;
/** An object stands on the floor when something is drawn this far above it, up to HEAD (m). */
const OBJECT = 0.06;
const HEAD = 2.3;
/** Set dressing by material: the laboratory's cable runs (lab.ts), 1 to 6 cm thick. */
const LAID_ON_THE_FLOOR = ['cable'];
/** The grating's bars are 45 mm apart along x and 100 mm along z: a sole rests on the highest of them around a point. */
const BARS = [...Array.from({ length: 11 }, (_, k): [number, number] => [(k - 5) * 0.0045, 0]), ...Array.from({ length: 27 }, (_, k): [number, number] => [0, (k - 13) * 0.004])];
/** Within this distance of the edge of a level the ray may meet either side of it (m). */
const EDGE = 0.002;
/** The table has a slanted side in steps of this height (m). */
const SIDE = 0.012;

/** Where each set is measured: [x0, z0, x1, z1] around its walkable area (the road and its surroundings outdoors). */
const EXTENT: Record<string, [number, number, number, number]> = {
  'lab-interior': [-5, -12, 5, 6],
  'station-exterior': [-15, -35, 15, -5],
  'biotech-lab': [-6, -9, 6, 9],
  'control-center': [-8, -10, 8, 10],
  'service-corridor': [-1.6, -22, 7, 4],
  observatory: [-7, -7, 7, 7],
  'research-platform': [-12, -14, 12, 10],
  'array-exterior': [-6, -32, 6, 31],
};
/** The approach behind a sliding door, where characters wait out of the picture: nothing is drawn there. */
const UNDRAWN: Record<string, (x: number, z: number) => boolean> = {
  'biotech-lab': (_x, z) => z > 5,
  'control-center': (_x, z) => z > 6,
};

/** Points along lines through the area in both directions: `lines` lines each way, a point every `step` metres. */
function* transects([x0, z0, x1, z1]: [number, number, number, number], lines: number, step: number): Generator<[number, number]> {
  for (let i = 0; i < lines; i++) {
    const u = (i + 0.37) / lines;
    for (let x = x0 + 0.0137; x < x1; x += step) yield [x, z0 + (z1 - z0) * u];
    for (let z = z0 + 0.0071; z < z1; z += step) yield [x0 + (x1 - x0) * u, z];
  }
}

type Seen = 'ground' | 'object' | 'edge' | 'undrawn' | 'outside' | { wrong: string };

/** Compare the drawn ground with the table at one point. */
function look(env: string, set: DrawnSet, x: number, z: number): Seen {
  const f = floorAt(env, x, z);
  if (f.y === null || !f.range) return 'outside';
  const [lo, hi] = f.range;
  if ([-EDGE, EDGE].some((d) => floorAt(env, x + d, z).y !== f.y || floorAt(env, x, z + d).y !== f.y)) return 'edge';
  const cast = ([dx, dz]: [number, number]): DrawnHit[] => set.hits(x + dx, z + dz, hi + HEAD).filter((h) => !LAID_ON_THE_FLOOR.includes(h.material));
  const spread = f.surface === 'grating' ? BARS.filter(([dx, dz]) => floorAt(env, x + dx, z + dz).surface === f.surface) : [[0, 0] as [number, number]];
  const hits = spread.flatMap(cast).sort((a, b) => b.y - a.y);
  if (hits.some((h) => h.y > hi + OBJECT)) return 'object';
  if (!hits.length) return UNDRAWN[env]?.(x, z) ? 'undrawn' : { wrong: `(${x.toFixed(3)}, ${z.toFixed(3)}): nothing is drawn, the table has ${f.surface} at ${lo}` };
  const [top] = hits;
  // the slanted side of the laboratory's platform: the table has the highest point of each of its rings
  if (f.surface.startsWith('side of') && top.y <= hi + TOLERANCE && top.y >= hi - SIDE - TOLERANCE) return 'edge';
  // the side or the rounded edge of a raised surface; the table may claim a raised height only where the top is level
  if (!top.level && (f.y === 0 || top.y >= hi - TOLERANCE - 0.004)) return 'edge';
  if (top.y >= lo - TOLERANCE && top.y <= hi + TOLERANCE) return 'ground';
  return {
    wrong: `(${x.toFixed(3)}, ${z.toFixed(3)}): drawn at ${(top.y * 1000).toFixed(1)} mm (${top.material}), the table has ${f.surface} at ${lo === hi ? lo * 1000 : `${lo * 1000}…${hi * 1000}`} mm`,
  };
}

describe('floor table against the drawn ground', () => {
  it('covers every set', () => {
    expect(Object.keys(FLOORS).sort()).toEqual(Object.keys(environments).sort());
    expect(Object.keys(EXTENT).sort()).toEqual(Object.keys(environments).sort());
  });

  // the terrain around the station is made from the film's seed; the other sets have the same ground for every seed
  const cases = Object.keys(EXTENT).flatMap((env) => (env === 'station-exterior' ? [1001, 7001, 42001] : [7001]).map((seed) => [env, seed] as const));
  it.each(cases)(
    '%s (seed %i): within 2 mm wherever a character can stand',
    async (env, seed) => {
      const set = await drawnSet(env, seed);
      const count = { ground: 0, object: 0, edge: 0, undrawn: 0, outside: 0 };
      const wrong: string[] = [];
      const add = (seen: Seen) => {
        if (typeof seen === 'string') count[seen]++;
        else wrong.push(seen.wrong);
      };
      for (const [x, z] of transects(EXTENT[env], 14, 0.05)) add(look(env, set, x, z));
      // every raised surface of the table, across its middle, both ways
      for (const { shape } of FLOORS[env].levels ?? []) {
        if (!('box' in shape)) continue;
        const [x0, z0, x1, z1] = shape.box;
        for (let k = 1; k < 24; k++) {
          add(look(env, set, x0 + ((x1 - x0) * k) / 24, (z0 + z1) / 2 + 0.0013));
          add(look(env, set, (x0 + x1) / 2 + 0.0013, z0 + ((z1 - z0) * k) / 24));
        }
      }
      expect(wrong.slice(0, 12)).toEqual([]);
      expect(wrong).toHaveLength(0);
      // the rays found ground, not only furniture
      const inside = count.ground + count.object + count.edge + count.undrawn;
      expect(count.ground / inside).toBeGreaterThan(0.6);
    },
    120_000,
  );

  it('finds the ground at every anchor that stands on the floor', async () => {
    const wrong: string[] = [];
    for (const env of Object.keys(EXTENT)) {
      const set = await drawnSet(env);
      for (const [name, [x, y, z]] of Object.entries(environments[env].anchors)) {
        const f = floorAt(env, x, z);
        // an anchor of an object (a screen, a tank) or of a place outside the walkable area is not a place to stand
        if (f.y === null || Math.abs(y - f.y) > OBJECT) continue;
        const seen = look(env, set, x + 0.0031, z + 0.0017);
        if (typeof seen !== 'string') wrong.push(`${env}.${name} ${seen.wrong}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);
});
