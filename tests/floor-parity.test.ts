/**
 * The floor table (src/engines/render/library/floors.ts) against the drawn ground of every set: the set builders run in
 * Node (tests/helpers/drawn-sets.ts), rays are cast straight down along transects of the walkable area, and the highest
 * surface of the ground must be where `floorAt` says, within the owner's penetration limit of 2 mm.
 *
 * Not ground: objects (anything drawn between 6 cm above the floor and the height of a door), the sides and rounded
 * edges of a raised surface, and the cables that lie on the laboratory floor (LAID_ON_THE_FLOOR).
 */
import { describe, expect, it } from 'vitest';
import { environments, FLOORS, floorAt, objectAt, type Shape } from '../src/engines/render/index.js';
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

  const flights = Object.keys(EXTENT).flatMap((env) => (FLOORS[env].stairs ?? []).map((_s, i) => [env, i] as const));
  it.each(flights)('%s, flight %i: every tread is drawn where the table has it, and the last one meets the floor it leads to', async (env, i) => {
    const set = await drawnSet(env);
    const { name, treads } = FLOORS[env].stairs![i];
    const seen: string[] = [];
    const up: Array<{ y: number; cx: number; cz: number; hx: number; hz: number }> = [];
    for (const { shape, y } of treads) {
      const [cx, cz, w, d, turn] = frame(shape);
      const next = treads.find((t) => t.y > y);
      if (next) {
        const [nx, nz] = frame(next.shape);
        const run = Math.hypot(nx - cx, nz - cz);
        up.push({ y, cx, cz, hx: (nx - cx) / run, hz: (nz - cz) / run });
      } else up.push({ ...up[up.length - 1], y, cx, cz });
      // a grid over the tread, its rounded edges aside
      for (const u of [-0.45, -0.2, 0, 0.2, 0.45])
        for (const v of [-0.42, -0.2, 0, 0.2, 0.42]) {
          const [x, z] = [cx + u * w * Math.cos(turn) + v * d * Math.sin(turn), cz - u * w * Math.sin(turn) + v * d * Math.cos(turn)];
          const table = floorAt(env, x, z);
          const drawn = set.hits(x, z, table.y! + HEAD).filter((h) => !LAID_ON_THE_FLOOR.includes(h.material))[0];
          if (table.y === null || !drawn || Math.abs(drawn.y - table.y) > TOLERANCE)
            seen.push(`${name} at (${x.toFixed(3)}, ${z.toFixed(3)}): drawn at ${drawn?.y.toFixed(4)}, the table has ${table.y}`);
        }
    }
    expect(seen).toEqual([]);
    // along the middle of the flight, from in front of it to a pace behind it: the floor rises by one riser at a time and has no hole
    const top = up[up.length - 1];
    const [first] = up;
    const run = Math.hypot(up[1].cx - first.cx, up[1].cz - first.cz);
    const below = floorAt(env, first.cx - first.hx * run, first.cz - first.hz * run).y!;
    expect(first.y - below).toBeGreaterThan(0.15);
    let y = below;
    for (let s = 0.0021 - run; s < up.length * run + 0.4; s += 0.005) {
      const [x, z] = [first.cx + first.hx * s, first.cz + first.hz * s];
      const here = floorAt(env, x, z);
      expect(here.y).not.toBeNull();
      expect(here.y! - y).toBeGreaterThan(-1e-9);
      expect(here.y! - y).toBeLessThan(0.2 + 1e-9);
      y = here.y!;
      const drawn = set.hits(x, z, y + 1).filter((h) => h.y < y + OBJECT)[0];
      // within a rounded edge (1 cm) the drawn surface may be lower, nowhere may it be a gap
      expect(Math.abs((drawn?.y ?? -9) - y), `${name}: ${s.toFixed(3)} m from the first tread`).toBeLessThan(0.0101);
    }
    expect(y).toBeCloseTo(top.y, 9);
  });

  it('the pinned films keep the steps they were made with, their gap and their lip included', async () => {
    // [set, x, z, height of the highest surface there]: control.ts and observatory.ts of 4d13283
    const old: Array<[env: string, x: number, z: number, y: number]> = [
      // control centre: two treads of 29 cm that begin 1 cm in front of 0 and 27 cm, then a gap, then the metal edge across the aisle
      ...[-7.2, 7.2].flatMap((x): typeof old => [
        ['control-center', x, -4 + 0.255, 0.175],
        ['control-center', x, -4 + 0.27, 0.35],
        ['control-center', x, -4 + 0.543, 0.35],
        ['control-center', x, -4 + 0.555, 0],
        ['control-center', x, -4 + 0.63, 0.37],
        ['control-center', x, -1 + 0.543, 0.7],
        ['control-center', x, -1 + 0.555, 0.35],
      ]),
      // observatory: three blocks of 30 cm around z = 2.6, 2.3 and 2.0
      ['observatory', 0, 2.76, 0],
      ['observatory', 0, 2.74, 0.2],
      ['observatory', 0, 2.46, 0.2],
      ['observatory', 0, 2.44, 0.4],
    ];
    const pinned = { 'control-center': await drawnSet('control-center', 7001, { pinned: true }), observatory: await drawnSet('observatory', 7001, { pinned: true }) };
    for (const [env, x, z, y] of old) {
      const top = pinned[env as keyof typeof pinned].hits(x, z, 1.5)[0];
      expect(Math.abs(top.y - y), `${env} at (${x}, ${z.toFixed(3)}): drawn at ${top.y.toFixed(4)}, was at ${y}`).toBeLessThan(0.0035);
    }
  });

  it('the stairs of the research platform stand clear of its module, and people pass in front of its door', () => {
    const [module] = FLOORS['research-platform'].objects!.filter((o) => o.name === 'laboratory module').map((o) => (o.shape as { box: number[] }).box);
    for (const { shape } of FLOORS['research-platform'].stairs![0].treads) {
      const [cx, cz, w, d] = frame(shape);
      expect(cx - w / 2 > module[2] || cz - d / 2 > module[3]).toBe(true);
    }
    const { stairsBottom, moduleDoor, moduleFront, upperWalkway } = environments['research-platform'].anchors;
    const first = frame(FLOORS['research-platform'].stairs![0].treads[0].shape);
    expect(stairsBottom[2] - (first[1] + first[3] / 2)).toBeGreaterThan(0.1);
    expect(stairsBottom[2] - (first[1] + first[3] / 2)).toBeLessThan(0.3);
    for (const [x, , z] of [stairsBottom, moduleDoor, moduleFront]) expect(floorAt('research-platform', x, z).y).toBe(0);
    expect(floorAt('research-platform', -1.4, -7.4)).toMatchObject({ y: upperWalkway[1], surface: 'upper walkway' });
  });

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

/** Height of a shoe over the floor, and of what a leg meets under a desk top (m). */
const SHOE = 0.08;
const KNEE = 0.5;
/** What is drawn over the floor at (x, z), lower than `height`. */
function drawnAt(env: string, set: DrawnSet, x: number, z: number, height: number): string | null {
  const f = floorAt(env, x, z);
  if (!f.range || MOVES[env]?.(x, z)) return null;
  const y = f.range[1];
  const material = set.inside(x, y + 0.05, z) ?? set.inside(x, y + 0.025, z) ?? set.hits(x, z, y + height).find((h) => h.y > y + 0.021)?.material ?? null;
  return material && NO_OBJECT.includes(material) ? null : material;
}
/** The cables on the laboratory floor, and the wires that hold the radio mast. */
const NO_OBJECT = [...LAID_ON_THE_FLOOR, 'wire'];
/** What moves: the probe on its winch, built at the origin before the first frame (platform.ts), and the plant room's door. */
const MOVES: Record<string, (x: number, z: number) => boolean> = {
  'research-platform': (x, z) => Math.hypot(x, z) < 0.5,
  'service-corridor': (x, z) => Math.abs(x - 1.6) < 0.1 && z > -6.95 && z < -5.85,
};
/** An outline is this close to what is drawn (m): a stool's five feet do not reach its circle on every side. */
const OUTLINE = 0.06;
/** A wall, its skirting and the doors and railings in the border of a set belong to the border (m). */
const BORDER = 0.15;

/** The rectangle around a shape in its own directions: centre, size and turn about the vertical. */
function frame(s: Shape): [cx: number, cz: number, w: number, d: number, turn: number] {
  if ('turned' in s) return s.turned;
  if ('box' in s) return [(s.box[0] + s.box[2]) / 2, (s.box[1] + s.box[3]) / 2, s.box[2] - s.box[0], s.box[3] - s.box[1], 0];
  const [cx, cz, r] = 'disc' in s ? s.disc : [s.ring[0], s.ring[1], s.ring[3]];
  return [cx, cz, 2 * r, 2 * r, 0];
}

describe('the objects of the floor table against what is drawn on the ground', () => {
  it.each(Object.keys(EXTENT))(
    '%s: every object stands where the table has it, and nothing else does',
    async (env) => {
      const set = await drawnSet(env, 7001);
      const near = (x: number, z: number, m: number) => [-m, 0, m].some((dx) => [-m, 0, m].some((dz) => objectAt(env, x + dx, z + dz)));
      const border = (x: number, z: number) => [-BORDER, BORDER].some((d) => floorAt(env, x + d, z).y === null || floorAt(env, x, z + d).y === null);
      const missing: string[] = [];
      for (const [x, z] of transects(EXTENT[env], 40, 0.05)) {
        const f = floorAt(env, x, z);
        if (f.range?.[0] !== f.range?.[1] || border(x, z) || near(x, z, OUTLINE / 2)) continue;
        // the lip of a level: the floor is higher a step further on
        if ([-OUTLINE, OUTLINE].some((d) => floorAt(env, x + d, z).surface !== f.surface || floorAt(env, x, z + d).surface !== f.surface)) continue;
        const material = drawnAt(env, set, x, z, SHOE);
        if (material) missing.push(`(${x.toFixed(2)}, ${z.toFixed(2)}) ${material}`);
      }
      expect(missing.slice(0, 12)).toEqual([]);

      const wrong: string[] = [];
      for (const { name, shape } of FLOORS[env].objects ?? []) {
        const [cx, cz, w, d, turn] = frame(shape);
        if (floorAt(env, cx, cz).y === null) continue; // outside the walkable area: nobody comes near it
        // how far what is drawn in and around the outline reaches to each of its four sides
        const step = Math.min(0.1, Math.max(0.01, Math.min(w, d) / 24));
        const seen = [Infinity, Infinity, -Infinity, -Infinity];
        for (let u = -w / 2 - OUTLINE; u <= w / 2 + OUTLINE; u += step)
          for (let v = -d / 2 - OUTLINE; v <= d / 2 + OUTLINE; v += step) {
            if (Math.min(w / 2 - Math.abs(u), d / 2 - Math.abs(v)) > OUTLINE + step) continue; // the middle says nothing about the sides
            const [x, z] = [cx + u * Math.cos(turn) + v * Math.sin(turn), cz - u * Math.sin(turn) + v * Math.cos(turn)];
            if (!near(x, z, OUTLINE) || !drawnAt(env, set, x, z, KNEE)) continue;
            [u, v].forEach((c, i) => ((seen[i] = Math.min(seen[i], c)), (seen[i + 2] = Math.max(seen[i + 2], c))));
          }
        const off = [-w / 2, -d / 2, w / 2, d / 2].map((side, i) => Math.abs(side - seen[i]));
        if (Math.max(...off) > OUTLINE + step) wrong.push(`${name} at (${cx.toFixed(2)}, ${cz.toFixed(2)}): its sides are ${off.map((c) => c.toFixed(2)).join(', ')} m from what is drawn`);
      }
      expect(wrong).toEqual([]);
    },
    180_000,
  );
});
