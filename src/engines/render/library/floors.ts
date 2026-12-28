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
 *   stairs  flights of steps: every tread is a level of its own, at its exact height (stairs.ts, the same table the
 *           builders draw), and a walk changes level over them (character/gait/flight.ts)
 *
 * The heights are those the pictures show, because the foot-contact limits are millimetres (docs/FOOT_CONTACT.md): the
 * values are the builders' own (cited per set), and tests/floor-parity.test.ts casts rays on every built set and
 * compares. A builder that changes a raised surface changes it here. Paint, a road and a grating in its opening are flush
 * with the floor (runtime/geometry.ts levelFloor), so they are no levels.
 *
 *   objects  what stands on the floor and leaves a shoe no room: the outline of its foot (floor to 8 cm), a stool with the
 *            whole of its star, a module on stilts with every stilt. The validator warns of a foot in one
 *            (src/engines/story/furniture.ts) and the story generator puts nobody there. Walls, doors in them, and what
 *            is placed by the film's seed (the antennas) or at its props are not here
 *   ground   open terrain around `area`, drawn from the scene's seed (terrain.ts): with the seed the whole of it is floor,
 *            with a height and a slope at every point; without one only `area` is, which is level whatever the seed
 */
import type { CharacterPlacement, Vec3 } from '../../../core/schema.js';
import { flightLength, stairTreads, type Flight } from './stairs.js';
import { groundAt, stationTerrain, type Terrain } from './terrain.js';

export type Shape =
  | { box: [x0: number, z0: number, x1: number, z1: number] }
  | { disc: [cx: number, cz: number, r: number] }
  | { ring: [cx: number, cz: number, inner: number, outer: number] }
  /** a rectangle turned about the vertical as THREE's rotation.y turns it */
  | { turned: [cx: number, cz: number, w: number, d: number, turn: number] };

export interface Level {
  name: string;
  y: number;
  shape: Shape;
}

export interface Stairs {
  name: string;
  /** from the lowest up */
  treads: Array<{ y: number; shape: Shape }>;
}

export interface SetObject {
  name: string;
  shape: Shape;
  /** a stool nobody has to sit on: how far (m) it has been pushed in a shot where someone stands in its place (objectsIn) */
  aside?: [dx: number, dz: number];
}

export interface SetFloor {
  area?: Shape[];
  levels?: Level[];
  stairs?: Stairs[];
  objects?: SetObject[];
  ground?: (seed: number) => Terrain;
}

const box = (name: string, ...b: [x0: number, z0: number, x1: number, z1: number]): SetObject => ({ name, shape: { box: b } });
const disc = (name: string, ...d: [cx: number, cz: number, r: number]): SetObject => ({ name, shape: { disc: d } });
const turned = (name: string, ...t: [cx: number, cz: number, w: number, d: number, turn: number]): SetObject => ({ name, shape: { turned: t } });
/** kit/equipment.ts stool(): five feet of 27 cm, turned as the set likes */
const stool = (x: number, z: number, aside?: [dx: number, dz: number]): SetObject => ({ ...disc('stool', x, z, 0.27), ...(aside && { aside }) });
/** kit/equipment.ts controlDesk(): two sides and a back panel, room for the feet between them */
function desk(cx: number, cz: number, len: number, turn = 0): SetObject[] {
  const at = (x: number, z: number, w: number, d: number) => turned('desk', cx + x * Math.cos(turn) + z * Math.sin(turn), cz - x * Math.sin(turn) + z * Math.cos(turn), w, d, turn);
  return [at(0, -0.375, len, 0.06), at(-(len - 0.06) / 2, 0, 0.06, 0.85), at((len - 0.06) / 2, 0, 0.06, 0.85)];
}

/** control.ts CONTROL_TIERS: row B from z = −2 − 1.4 at +0.35, row C from z = 1 − 1.4 at +0.7, to the south wall */
export const CONTROL_TIERS: Array<{ z: number; y: number }> = [
  { z: -5, y: 0 },
  { z: -2, y: 0.35 },
  { z: 1, y: 0.7 },
];
/** a tier platform starts this far in front of its desk row (control.ts) */
export const CONTROL_TIER_LEAD = 1.4;

/** The middles of the three desks of each row (x), 3.2 m long; in row C the outer two stand further apart. */
export const CONTROL_DESKS = CONTROL_TIERS.map((_, row) => (row === 2 ? [-4.75, 0, 4.75] : [-4.4, 0, 4.4]));
/** The two stools of a desk, from its middle (m). */
const DESK_STOOLS = { x: 0.8, z: 0.85, aside: 0.65 };

/** The aisles beside the desk rows (x of their middle), and the width of the steps in them. */
export const CONTROL_AISLES = [-7.2, 7.2];
const AISLE_STEPS = 0.9;
/** The steps in both aisles up to the tier `i` of CONTROL_TIERS: the last tread ends at the edge of the tier (control.ts draws these). */
export const controlSteps = (i: number): Flight[] => {
  const [below, { z, y }] = [CONTROL_TIERS[i - 1], CONTROL_TIERS[i]];
  const rise = y - below.y;
  return CONTROL_AISLES.map((x) => ({ base: [x, below.y, z - CONTROL_TIER_LEAD - flightLength(rise)], heading: 0, rise, width: AISLE_STEPS }));
};
/** The metal edge along the front of a tier, [x from, x to]: it is open where the steps arrive, or everyone would trip over it. */
export const CONTROL_EDGES: Array<[number, number]> = [
  [-8, CONTROL_AISLES[0] - AISLE_STEPS / 2],
  [CONTROL_AISLES[0] + AISLE_STEPS / 2, CONTROL_AISLES[1] - AISLE_STEPS / 2],
  [CONTROL_AISLES[1] + AISLE_STEPS / 2, 8],
];

const controlFloor = (): SetFloor => {
  const tiers = CONTROL_TIERS.slice(1);
  const top = tiers[tiers.length - 1].y;
  return {
    // room, and the approach behind the sliding door in the south wall (x = 2, 1.6 wide), level with the top tier
    area: [{ box: [-8, -10, 8, 6] }, { box: [1.2, 6, 2.8, 10] }],
    levels: [
      ...tiers.map(({ z, y }, i) => ({ name: `tier ${'BC'[i]}`, y, shape: { box: [-8, z - CONTROL_TIER_LEAD, 8, 6] } as Shape })),
      // the metal edge along the front of each tier: 6 cm deep, 2 cm above it
      ...tiers.flatMap(({ z, y }, i) =>
        CONTROL_EDGES.map(([x0, x1]) => ({ name: `edge of tier ${'BC'[i]}`, y: y + 0.02, shape: { box: [x0, z - CONTROL_TIER_LEAD, x1, z - CONTROL_TIER_LEAD + 0.06] } as Shape })),
      ),
      { name: 'entrance landing', y: top, shape: { box: [1.2, 6, 2.8, 10] } },
    ],
    // steps in both aisles, two risers in front of each tier edge
    stairs: tiers.flatMap(({ y }, i) => controlSteps(i + 1).map((f) => ({ name: `steps to +${y}`, treads: stairTreads(f) }))),
    objects: [
      ...CONTROL_TIERS.flatMap(({ z }, row) =>
        CONTROL_DESKS[row].flatMap((x) => [...desk(x, z, 3.2), ...[-1, 1].map((side) => stool(x + side * DESK_STOOLS.x, z + DESK_STOOLS.z, [side * DESK_STOOLS.aside, 0]))]),
      ),
      ...tiers.map(({ z }) => box('railing', -6.63, z - CONTROL_TIER_LEAD + 0.055, 6.63, z - CONTROL_TIER_LEAD + 0.105)),
      box('racks', -7.95, -8.9, -7.15, -5.05),
    ],
  };
};

/**
 * The steps up to the observing platform (observatory.ts draws these): solid blocks from the floor up, south of it. Each is
 * 0.3 m deep in front of the next; the last one is level with the platform and fills in its round edge.
 */
export const OBSERVATORY_STEPS: Array<{ y: number; z: [number, number] }> = [
  { y: 0.2, z: [2.5, 2.8] },
  { y: 0.4, z: [2.2, 2.5] },
  { y: 0.6, z: [1.9, 2.2] },
];
export const OBSERVATORY_STEP_WIDTH = 1;

/** observatory.ts: 20 straight lengths of railing on the platform, from 0.5 rad beside the steps around to the other side */
function observatoryRailing(): SetObject[] {
  const step = (2 * Math.PI - 1) / 20;
  return Array.from({ length: 20 }, (_, k) => {
    const mid = 0.5 + (k + 0.5) * step;
    const r = 2.1 * Math.cos(step / 2);
    return turned('railing', r * Math.sin(mid), r * Math.cos(mid), 4.2 * Math.sin(step / 2), 0.05, mid);
  });
}
/** platform.ts: the walkway along the front of the laboratory module's upper level, and the stairs up to its front edge */
export const RIG_WALKWAY = { x: [-11.15, -0.85] as [number, number], z: [-7.95, -6.95] as [number, number], y: 3.17 };
export const RIG_STAIRS: Flight = { base: [-1.4, 0, RIG_WALKWAY.z[1] + flightLength(RIG_WALKWAY.y)], heading: Math.PI, rise: RIG_WALKWAY.y, width: 0.9 };
/** exterior.ts module(): six stilts under each module of the station */
function stilts(cx: number, cz: number, w: number, d: number, turn: number): SetObject[] {
  return [0.4 - w / 2, 0, w / 2 - 0.4].flatMap((x) =>
    [0.4 - d / 2, d / 2 - 0.4].map((z) => disc('station module', cx + x * Math.cos(turn) + z * Math.sin(turn), cz - x * Math.sin(turn) + z * Math.cos(turn), 0.12)),
  );
}

/** lab.ts: how far the door in the back wall stands open (rad, as rotation.y) */
export const LAB_DOOR = -1.5;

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
    objects: [
      box('racks', -1.2, -7.95, 4.2, -7.35),
      box('racks', 4.35, -6.9, 4.95, -0.3),
      box('tape machine', 4.05, 0.6, 4.65, 1.8),
      box('console', -4.38, -2.25, -3.63, -1.75),
      box('console', -4.38, 0.65, -3.63, 1.15),
      box('filing cabinets', -4.9, -6.9, -4.4, -5.2),
      box('shelf', 2.6, 5.375, 4.2, 5.825),
      // hinged at (-1.8, -8.05): it swings into the approach and stands open beside it, clear of who comes through
      turned('open door', -1.8 - 0.58 * Math.cos(LAB_DOOR), -8.05 + 0.58 * Math.sin(LAB_DOOR), 1.16, 0.07, LAB_DOOR),
    ],
  },
  // biotech.ts: room x ∈ [-6,6], z ∈ [-9,5], south-wall door at x = −3 (1.2 wide) with its approach; tank plinth
  // 10 × 1.6 × 0.12 at (0, −6.8)
  'biotech-lab': {
    area: [{ box: [-6, -9, 6, 5] }, { box: [-3.6, 5, -2.4, 9] }],
    levels: [{ name: 'tank plinth', y: 0.12, shape: { box: [-5, -7.6, 5, -6] } }],
    objects: [
      box('partition', -6, -3.1, -0.7, -2.9),
      box('partition', 0.7, -3.1, 6, -2.9),
      ...[-3.2, 0, 3.2].map((x) => disc('specimen tank', x, -6.8, 0.48)),
      box('tank monitor', -1.8, -6.1, -1.4, -5.8),
      box('bench', -5.92, -0.9, -5.2, 2.1),
      box('bench', -1.5, 0.93, 1.1, 1.65),
      box('bench', -1.5, 1.8, 1.1, 2.52),
      box('bench', 5.1, -8.6, 5.83, -6.6),
      box('safety cabinet', -5.9, -5.35, -5.1, -3.85),
      box('incubator', 5.15, -4.55, 5.85, -3.85),
      box('incubator', 5.15, -5.35, 5.85, -4.65),
      ...desk(5.4, -0.6, 2.6, -Math.PI / 2),
      stool(-4.5, -0.2),
      stool(0.6, 2.6),
      stool(4.4, -1.45),
      box('racks', 5.15, 1.2, 5.95, 2.45),
      box('lockers', -5.95, 2.13, -5.45, 4.43),
    ],
  },
  'control-center': controlFloor(),
  // corridor.ts: corridor x ∈ [-1.6,1.6], z ∈ [-22,4]; plant room x ∈ [1.6,7], z ∈ [-11,-5]; the grating at z = −9.8 lies in an
  // opening of the floor (3.06 × 2.26, its frame included), its bars' tops level with it and 45 mm apart
  'service-corridor': {
    area: [{ box: [-1.6, -22, 1.6, 4] }, { box: [1.6, -11, 7, -5] }],
    levels: [{ name: 'grating', y: 0, shape: { box: [-1.53, -10.93, 1.53, -8.67] } }],
    objects: [
      turned('crate', -1.15, -17, 0.92, 0.62, 0.08),
      turned('tool cart', 1.15, -3.2, 0.75, 0.45, 0.2 - Math.PI / 2),
      box('door frame', 1.5, -7.03, 1.7, -6.95),
      box('door frame', 1.5, -5.85, 1.7, -5.77),
      box('pump', 3.45, -9.9, 4.55, -9.3),
      box('pump', 5.05, -9.9, 6.15, -9.3),
      box('cabinets', 2.2, -5.505, 5.55, -5.055),
      box('gas cylinders', 1.72, -10.72, 2.48, -10.48),
      box('workbench', 3.725, -10.875, 5.475, -10.225),
    ],
  },
  // observatory.ts: floor radius 7 (72 sides), with the telescope pier in the middle; observing platform, a ring from
  // r 1.2 to 2.2 (48 sides) at +0.6 around the pier: nothing to stand on inside it; three steps (1.0 wide) south
  observatory: {
    area: [{ ring: [0, 0, 1.2, 6.99] }],
    levels: [{ name: 'observing platform', y: 0.6, shape: { ring: [0, 0, 1.2, 2.195] } }],
    stairs: [{ name: 'platform steps', treads: OBSERVATORY_STEPS.map(({ y, z: [z0, z1] }) => ({ y, shape: { box: [-OBSERVATORY_STEP_WIDTH / 2, z0, OBSERVATORY_STEP_WIDTH / 2, z1] } })) }],
    objects: [
      ...desk(-4.4, 4.4, 2.8, -Math.PI / 4),
      stool(-3.75, 3.75),
      ...[0, 1, 2].map((i) => turned('racks', 6.5 * Math.sin(-2.3 - i * 0.12), 6.5 * Math.cos(-2.3 - i * 0.12), 0.6, 0.8, Math.PI - 2.3 - i * 0.12)),
      turned('tool cart', 4.6, 3.6, 0.75, 0.45, -2.3),
      turned('gas cylinders', 5.4, -3.4, 0.5, 0.24, -1),
      ...observatoryRailing(),
    ],
  },
  // platform.ts: main deck y = 0, x ∈ [-12,12], z ∈ [-14,10], its painted lines flush; open sea 16 m below. The film of rain
  // water 4 mm over the deck is transparent and no surface to stand on: a sole goes through it
  // The stairs along the module's east end lead up to the walkway of its upper level. Of the walkway only the place where
  // they arrive is floor here: the rest of it is a roof over the deck in front of the module's door
  'research-platform': {
    area: [{ box: [-12, -14, 12, 10] }],
    levels: [{ name: 'upper walkway', y: RIG_WALKWAY.y, shape: { box: [RIG_STAIRS.base[0] - RIG_STAIRS.width / 2, RIG_WALKWAY.z[0], RIG_WALKWAY.x[1], RIG_WALKWAY.z[1]] } }],
    stairs: [{ name: 'stairs of the module', treads: stairTreads(RIG_STAIRS) }],
    objects: [
      box('laboratory module', -11, -14, -1, -7.88),
      disc('crane', 8, -9, 1),
      box('probe cradle', -0.6, 7, 0.6, 8.2),
      ...[-1.8, 1.8].map((x) => box('A-frame', x - 0.13, 8.72, x + 0.13, 9.1)),
      turned('cable reel', 4.2, 8, 1.6, 1.5, 0.1),
      turned('crate', 6.5, 2.2, 1.62, 1.02, 0.3),
      turned('crate', 7.6, 3.6, 1.22, 0.82, -0.2),
      turned('tool cart', 2.6, 6.2, 0.75, 0.45, 0.6),
      box('gas cylinders', 11.18, -3.51, 11.42, -2.49),
      ...[-9.45, -8.55].flatMap((x) => [5.55, 6.45].map((z) => disc('mast', x, z, 0.06))),
      ...[
        [-11.5, 9.5],
        [11.5, 9.5],
        [11.5, -6],
        [-0.8, -7.8],
      ].map(([x, z]) => disc('lamp post', x, z, 0.08)),
    ],
  },
  // array.ts: a salt flat at y = 0 without an edge; the road, its centre line and the service track are level with it
  'array-exterior': {
    objects: [
      box('building', -23, -41, 23, -27),
      box('building', -4.05, -28, 4.05, -21.93),
      box('shed', 24, -45, 36, -35),
      turned('truck', 5 + 0.8 * Math.sin(2.6), -18 + 0.8 * Math.cos(2.6), 2.4, 6.8, 2.6),
      turned('crate', 7, -22, 2.02, 1.22, 0.3),
      turned('crate', 8.6, -21.6, 1.22, 0.92, -0.2),
      ...[22, 8, -6, -20].map((z) => disc('lamp post', -4.8, z, 0.08)),
    ],
  },
  // exterior.ts terrain(): level within 18 m of (0, −20), dunes beyond; a triangle of its 2 m grid that touches the dunes
  // starts up to 2.8 m further in, so 15 m are level whatever the seed
  'station-exterior': {
    area: [{ disc: [0, -20, 15] }],
    ground: stationTerrain,
    objects: [
      ...stilts(2, -23.4, 9, 4.2, 0),
      ...stilts(-7.5, -24.8, 7, 4.2, 0.18),
      ...stilts(11.5, -28, 6, 4, -0.25),
      ...[0, 1, 2].map((i) => disc('radio mast', 9 + 1.3 * Math.cos((i * 2 * Math.PI) / 3), -30 + 1.3 * Math.sin((i * 2 * Math.PI) / 3), 0.07)),
      disc('dish', -9, -24, 0.35),
      ...[0, 1, 2, 3, 4, 5].map((i) => disc('drum', 7 + (i % 3) * 0.65, -19 + Math.floor(i / 3) * 0.65, 0.3)),
      ...Array.from({ length: 9 }, (_, i) => disc('flag pole', -1.6 + Math.sin(i * 0.7) * 0.8, 10 - i * 4, 0.02)),
    ],
  },
};

/** The entrance of the control room (control.ts): the middle of its door, in the south wall on the top tier (m). */
export const CONTROL_DOOR = { x: 2, z: 6 };

/** Someone whose middle is this close to the rim of a stool stands in it (m): the feet are under the body. */
const STANCE = 0.1;

/**
 * What stands on the floor of a set in a shot. A stool waits at its desk for someone to sit on it; where a character of the
 * shot stands in its place, and nobody sits on it, it has been pushed aside. `at` resolves a point of the spec (null: not
 * known before the shot runs).
 */
export function objectsIn(envId: string, characters: readonly CharacterPlacement[], at: (ref: Vec3 | string) => Vec3 | null): SetObject[] {
  const stands = characters.map((c) => at(c.at));
  const seats = characters.flatMap((c) => c.actions.flatMap((a) => (a.clip === 'sit' && a.target ? [at(a.target)] : [])));
  return (FLOORS[envId]?.objects ?? []).map((o) => {
    if (!o.aside || !('disc' in o.shape)) return o;
    const [x, z, r] = o.shape.disc;
    const here = (p: Vec3 | null) => p !== null && Math.hypot(p[0] - x, p[2] - z) < r + STANCE;
    return stands.some(here) && !seats.some(here) ? { ...o, shape: { disc: [x + o.aside[0], z + o.aside[1], r] } } : o;
  });
}

/** Where the characters of a shot stand and walk (m), a point every half metre; none in a shot without characters. `at`: see objectsIn. */
export function actionIn(characters: readonly CharacterPlacement[], at: (ref: Vec3 | string) => Vec3 | null): Vec3[] {
  return characters.flatMap((c) => {
    const path = [c.at, ...c.actions.flatMap((a) => (a.clip === 'walk' ? (a.path ?? []) : []))].flatMap((p) => {
      const point = at(p);
      return point ? [point] : [];
    });
    return path.flatMap((p, i) => {
      const from = path[Math.max(0, i - 1)];
      const n = Math.max(1, Math.ceil(Math.sqrt((p[0] - from[0]) ** 2 + (p[1] - from[1]) ** 2 + (p[2] - from[2]) ** 2) / 0.5));
      return Array.from({ length: i ? n : 1 }, (_, k) => {
        const f = (k + 1) / n;
        return [0, 1, 2].map((a) => from[a] + (p[a] - from[a]) * f) as Vec3;
      });
    });
  });
}

/** Whether the entrance of a set stands open in a shot: someone comes through it, or is within a metre of its inner side (it slides). `action`: actionIn of the shot. */
export const entranceOpen = (envId: string, action: readonly Vec3[]): boolean => envId === 'control-center' && action.some(([x, , z]) => Math.abs(x - CONTROL_DOOR.x) < 1 && z > CONTROL_DOOR.z - 1);

/**
 * What the characters of a shot change in its set: the stools they have pushed aside and the entrance they come through (the
 * lamps that cast shadows change with them too, `shadowCasters` of render/runtime/context.ts; the exported set does not hold
 * that). An input of the set, as its params, props and controls are (src/pipeline/continuity.ts).
 */
export function movedBy(envId: string, characters: readonly CharacterPlacement[], at: (ref: Vec3 | string) => Vec3 | null): { aside: SetObject[]; entranceOpen: boolean } {
  const still = FLOORS[envId]?.objects ?? [];
  return { aside: objectsIn(envId, characters, at).filter((o, i) => o !== still[i]), entranceOpen: entranceOpen(envId, actionIn(characters, at)) };
}

/** The planner asks this for every point of every foot: plain reads and squares, no destructuring and no hypot. */
export function inShape(s: Shape, x: number, z: number): boolean {
  if ('box' in s) {
    const b = s.box;
    return x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3];
  }
  if ('turned' in s) {
    const [cx, cz, w, d, turn] = s.turned;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    return Math.abs((x - cx) * cos - (z - cz) * sin) <= w / 2 && Math.abs((x - cx) * sin + (z - cz) * cos) <= d / 2;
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
  /** heights accepted here: [y, y] on a level and on a tread */
  range: [number, number] | null;
  /** on a tread: the middle of its width, its width (m) and the line its steps go along, up or down (rad, 0 = along z) */
  steps?: { at: [number, number]; width: number; heading: number };
  /** open ground only (`SetFloor.ground`): its rise per metre toward +x and toward +z; [0, 0] where it is level */
  slope?: [number, number];
}

/** Where a tread is across its steps: a turned rectangle, or a box, whose steps go along z (observatory). */
function acrossOf(s: Shape): FloorHere['steps'] {
  if ('turned' in s) return { at: [s.turned[0], s.turned[1]], width: s.turned[2], heading: s.turned[4] };
  if ('box' in s) return { at: [(s.box[0] + s.box[2]) / 2, (s.box[1] + s.box[3]) / 2], width: s.box[2] - s.box[0], heading: 0 };
  return undefined;
}

/** The floor under (x, z) in set `envId`; `seed` of the scene (core/scenes.ts setSeedOf): the open ground of a set has no height without it. */
export function floorAt(envId: string, x: number, z: number, seed?: number): FloorHere {
  const f = FLOORS[envId] ?? {};
  if (f.ground && seed !== undefined) {
    const g = groundAt(f.ground(seed), x, z);
    if (g) return { y: g.y, surface: 'ground', range: [g.y, g.y], slope: g.slope };
  }
  if (f.area && !f.area.some((s) => inShape(s, x, z))) return { y: null, surface: 'outside the set', range: null };
  let y = 0;
  let surface = 'floor';
  for (const l of f.levels ?? []) if (l.y >= y && inShape(l.shape, x, z)) ((y = l.y), (surface = l.name));
  let steps: FloorHere['steps'];
  for (const { name, treads } of f.stairs ?? [])
    treads.forEach((tread, i) => {
      if (tread.y < y || !inShape(tread.shape, x, z)) return;
      ((y = tread.y), (surface = `${name}, tread ${i + 1}`));
      steps = acrossOf(tread.shape);
    });
  return { y, surface, range: [y, y], ...(steps ? { steps } : {}) };
}

/**
 * Where a prop placed at a point of set `envId` rests: on open ground its height counts from the drawn ground under it and it
 * lies along that ground's slope (rise per metre toward +x and +z). Unchanged and upright on a built floor, and without `seed`
 * (of the scene: the open ground has no height without it).
 */
export function restingPlace(envId: string, at: Vec3, seed?: number): { at: Vec3; slope: [number, number] } {
  const { y, slope } = floorAt(envId, at[0], at[2], seed);
  return slope && y !== null ? { at: [at[0], at[1] + y, at[2]], slope } : { at, slope: [0, 0] };
}

/** A vector of something that lies along ground of this slope: turned as the ground's normal is from the vertical. */
export function alongSlope([x, y, z]: Vec3, [sx, sz]: readonly [number, number]): Vec3 {
  const up = 1 / Math.hypot(sx, 1, sz);
  const [nx, nz] = [-sx * up, -sz * up];
  // (about the level line across the slope, k = (nz, 0, -nx) of length sin of the angle: Rodrigues)
  const k = (nz * x - nx * z) / (1 + up);
  return [x * up + nx * y + nz * k, up * y - nx * x - nz * z, z * up + nz * y - nx * k];
}

/** What stands on the floor of set `envId` at (x, z); null: there is room for a shoe. */
export function objectAt(envId: string, x: number, z: number): string | null {
  return FLOORS[envId]?.objects?.find((o) => inShape(o.shape, x, z))?.name ?? null;
}
