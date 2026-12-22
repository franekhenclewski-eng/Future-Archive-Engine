/**
 * Walkable floor of each set: where a character can stand and at what height (shared contract of the set builders
 * and the validator, src/engines/story/ground.ts). Every set has an entry; one without would be a flat floor at y = 0
 * everywhere.
 *
 *   area    the footprint a character can stand on (union of shapes), including the approach behind each door
 *           (characters enter from off screen); outside it there is a wall, the sea, open terrain or nothing, and a foot
 *           there cannot be measured. Omitted = unbounded
 *   levels  raised surfaces at their own height; where several overlap the highest wins (a tier on a tier), and of two
 *           at one height the later; a surface at y = 0 has a name and no height (the corridor's grating)
 *   stairs  footprints where any height between `from` and `to` is a step (a walk changes level here)
 *
 * The heights are those the pictures show, because the foot-contact limits are millimetres (docs/FOOT_CONTACT.md): the
 * values are the builders' own (cited per set), and tests/floor-parity.test.ts casts rays on every built set and
 * compares. A builder that changes a raised surface changes it here. Paint, a road and a grating in its opening are flush
 * with the floor (runtime/geometry.ts levelFloor), so they are no levels. Only the productions pinned to legacy
 * locomotion are drawn with paint 2 to 15 mm and the grating 31 mm above the floor, as their films were
 * (BuildContext.pinnedSet); none of them has a character on it.
 */
export type Shape = { box: [x0: number, z0: number, x1: number, z1: number] } | { disc: [cx: number, cz: number, r: number] } | { ring: [cx: number, cz: number, inner: number, outer: number] };

export interface Level {
  name: string;
  y: number;
  shape: Shape;
}

export interface Stairs {
  name: string;
  from: number;
  to: number;
  shape: Shape;
}

export interface SetFloor {
  area?: Shape[];
  levels?: Level[];
  stairs?: Stairs[];
}

/** control.ts CONTROL_TIERS: row B from z = −2 − 1.4 at +0.35, row C from z = 1 − 1.4 at +0.7, to the south wall */
export const CONTROL_TIERS: Array<{ z: number; y: number }> = [
  { z: -5, y: 0 },
  { z: -2, y: 0.35 },
  { z: 1, y: 0.7 },
];
/** a tier platform starts this far in front of its desk row (control.ts) */
export const CONTROL_TIER_LEAD = 1.4;

const controlFloor = (): SetFloor => {
  const tiers = CONTROL_TIERS.slice(1);
  const top = tiers[tiers.length - 1].y;
  return {
    // room, and the approach behind the sliding door in the south wall (x = 2, 1.6 wide), level with the top tier
    area: [{ box: [-8, -10, 8, 6] }, { box: [1.2, 6, 2.8, 10] }],
    levels: [
      ...tiers.map(({ z, y }, i) => ({ name: `tier ${'BC'[i]}`, y, shape: { box: [-8, z - CONTROL_TIER_LEAD, 8, 6] } as Shape })),
      // the metal edge along the front of each tier: 6 cm deep, 2 cm above it
      ...tiers.map(({ z, y }, i) => ({ name: `edge of tier ${'BC'[i]}`, y: y + 0.02, shape: { box: [-8, z - CONTROL_TIER_LEAD, 8, z - CONTROL_TIER_LEAD + 0.06] } as Shape })),
      { name: 'entrance landing', y: top, shape: { box: [1.2, 6, 2.8, 10] } },
    ],
    // steps at both aisles (x = ±7.2, 0.9 wide), two risers in front of each tier edge
    stairs: tiers.flatMap(({ z, y }) =>
      [-7.2, 7.2].map((x) => ({ name: `steps to +${y}`, from: y - 0.35, to: y, shape: { box: [x - 0.45, z - CONTROL_TIER_LEAD - 0.6, x + 0.45, z - CONTROL_TIER_LEAD] } as Shape })),
    ),
  };
};

export const FLOORS: Record<string, SetFloor> = {
  // lab.ts: room x ∈ [-5,5], z ∈ [-8,6], back-wall door at x = −2.4 (1.2 wide) with its approach; receiver platform
  // (top r 1.45, foot r 1.5, 0.12 high) at the `platform` anchor (0, 0, −2.6), its slanted side in rings of 5 mm, each at
  // its highest: no level to stand on, so a foot that reaches into the side, or over it from above, is on uneven floor
  'lab-interior': {
    area: [{ box: [-5, -8, 5, 6] }, { box: [-3, -12, -1.8, -8] }],
    levels: [
      { name: 'receiver platform', y: 0.12, shape: { disc: [0, -2.6, 1.45] } },
      ...Array.from({ length: 10 }, (_, i): Level => ({ name: 'side of the receiver platform', y: 0.012 * (10 - i), shape: { ring: [0, -2.6, 1.45 + 0.005 * i, 1.455 + 0.005 * i] } })),
    ],
  },
  // biotech.ts: room x ∈ [-6,6], z ∈ [-9,5], south-wall door at x = −3 (1.2 wide) with its approach; tank plinth
  // 10 × 1.6 × 0.12 at (0, −6.8)
  'biotech-lab': { area: [{ box: [-6, -9, 6, 5] }, { box: [-3.6, 5, -2.4, 9] }], levels: [{ name: 'tank plinth', y: 0.12, shape: { box: [-5, -7.6, 5, -6] } }] },
  'control-center': controlFloor(),
  // corridor.ts: corridor x ∈ [-1.6,1.6], z ∈ [-22,4]; plant room x ∈ [1.6,7], z ∈ [-11,-5]; the grating at z = −9.8 lies in an
  // opening of the floor (3.06 × 2.26, its frame included), its bars' tops level with it and 45 mm apart
  'service-corridor': {
    area: [{ box: [-1.6, -22, 1.6, 4] }, { box: [1.6, -11, 7, -5] }],
    levels: [{ name: 'grating', y: 0, shape: { box: [-1.53, -10.93, 1.53, -8.67] } }],
  },
  // observatory.ts: floor radius 7 (72 sides), with the telescope pier in the middle; observing platform, a ring from
  // r 1.2 to 2.2 (48 sides) at +0.6 around the pier: nothing to stand on inside it; three steps (1.0 wide) south
  observatory: {
    area: [{ ring: [0, 0, 1.2, 6.99] }],
    levels: [{ name: 'observing platform', y: 0.6, shape: { ring: [0, 0, 1.2, 2.195] } }],
    stairs: [{ name: 'platform steps', from: 0, to: 0.6, shape: { box: [-0.5, 1.85, 0.5, 2.75] } }],
  },
  // platform.ts: main deck y = 0, x ∈ [-12,12], z ∈ [-14,10], its painted lines flush; open sea 16 m below. The film of rain
  // water 4 mm over the deck is transparent and no surface to stand on: a sole goes through it
  'research-platform': { area: [{ box: [-12, -14, 12, 10] }] },
  // array.ts: a salt flat at y = 0 without an edge; the road, its centre line and the service track are level with it
  'array-exterior': {},
  // exterior.ts terrain(): level within 18 m of (0, −20), dunes beyond; a triangle of its 2 m grid that touches the dunes
  // starts up to 2.8 m further in, so 15 m are level whatever the seed
  'station-exterior': { area: [{ disc: [0, -20, 15] }] },
};

/** The planner asks this for every point of every foot: plain reads and squares, no destructuring and no hypot. */
export function inShape(s: Shape, x: number, z: number): boolean {
  if ('box' in s) {
    const b = s.box;
    return x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3];
  }
  const c = 'ring' in s ? s.ring : s.disc;
  const r2 = (x - c[0]) * (x - c[0]) + (z - c[1]) * (z - c[1]);
  return c.length === 4 ? r2 >= c[2] * c[2] && r2 <= c[3] * c[3] : r2 <= c[2] * c[2];
}

export interface FloorHere {
  /** floor height under (x, z); null outside the set's walkable area */
  y: number | null;
  /** name of the raised level, or 'floor' */
  surface: string;
  /** heights accepted here: [y, y] on a level, the step range on stairs */
  range: [number, number] | null;
}

/** The floor under (x, z) in set `envId`. */
export function floorAt(envId: string, x: number, z: number): FloorHere {
  const f = FLOORS[envId] ?? {};
  if (f.area && !f.area.some((s) => inShape(s, x, z))) return { y: null, surface: 'outside the set', range: null };
  let y = 0;
  let surface = 'floor';
  for (const l of f.levels ?? []) if (l.y >= y && inShape(l.shape, x, z)) ((y = l.y), (surface = l.name));
  let lo = y;
  let hi = y;
  for (const s of f.stairs ?? [])
    if (inShape(s.shape, x, z)) {
      lo = Math.min(lo, s.from);
      hi = Math.max(hi, s.to);
      surface = s.name;
    }
  return { y, surface, range: [lo, hi] };
}
