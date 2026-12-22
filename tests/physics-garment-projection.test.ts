/**
 * The last step of the garment fit (src/engines/physics/garment/project.ts) and the measurements that judge it, on
 * small synthetic cases that need no character data: a collar beside a neck, a fold between two limbs, a cuff.
 *
 * Every case is solved twice, with and without the last step: without it (`rounds: 0`) the result is that of garment
 * fit 1.0.0, one height per particle, and the case fails its check.
 */
import { describe, expect, it } from 'vitest';
import {
  C5_FRACTION_LIMIT,
  DEFAULT_FIT_OPTIONS,
  GarmentFit,
  MeshBvh,
  buildDressedSystem,
  crossingTriangles,
  garmentQc,
  measurePose,
  parseDressed,
  solveDressedPose,
  toMesh,
  DRESSED_SCHEMA,
  type DressedPoses,
} from '../src/engines/physics/index.js';
import { selfIntersectingPairs } from '../src/engines/deformation/index.js';

type V3 = [number, number, number];
interface Sheet {
  positions: V3[];
  tris: number[][];
}

/** a rectangle of nu × nv cells from `o` along `u` and `v`; its normal is u × v */
function sheet(o: V3, u: V3, v: V3, nu: number, nv: number): Sheet {
  const positions: V3[] = [];
  const tris: number[][] = [];
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) positions.push([0, 1, 2].map((k) => o[k] + (u[k] * i) / nu + (v[k] * j) / nv) as V3);
  const at = (i: number, j: number) => i * (nv + 1) + j;
  for (let i = 0; i < nu; i++)
    for (let j = 0; j < nv; j++) {
      tris.push([at(i, j), at(i + 1, j), at(i, j + 1)]);
      tris.push([at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
    }
  return { positions, tris };
}

/** several sheets as one mesh, with the sheet each vertex came from */
function join(...s: Sheet[]): Sheet & { part: number[] } {
  const positions: V3[] = [];
  const tris: number[][] = [];
  const part: number[] = [];
  s.forEach((m, p) => {
    const n = positions.length;
    positions.push(...m.positions);
    tris.push(...m.tris.map((t) => t.map((v) => v + n)));
    part.push(...m.positions.map(() => p));
  });
  return { positions, tris, part };
}

const LATERAL = 0.002;
/** the vertices of a mesh that lie under a garment in bind, as the character engine finds them */
function under(mesh: Sheet, garment: Sheet): number[] {
  const bvh = new MeshBvh(toMesh(garment.tris, garment.positions.flat()));
  const out: number[] = [];
  mesh.positions.forEach((p, v) => {
    const q = bvh.nearest(p[0], p[1], p[2], 0.04);
    if (q && q.signed < 0 && q.lateral <= LATERAL) out.push(v);
  });
  return out;
}

interface Worn {
  id: string;
  layer: string;
  bind: Sheet;
  pose: V3[];
  over?: string[];
}
/** a dressed export with one pose besides the bind pose */
function dressed(body: { bind: Sheet; pose: V3[]; dom: (v: number) => string; visible?: (v: number) => boolean }, worn: Worn[]): DressedPoses {
  const nb = body.bind.positions.length;
  return parseDressed({
    schema: DRESSED_SCHEMA,
    appearance: 'synthetic',
    appearanceVersion: null,
    units: 'm',
    poses: ['bind', 'pose'],
    pokeTolerance: 0.002,
    coverLateral: LATERAL,
    body: {
      tris: body.bind.tris,
      dom: Array.from({ length: nb }, (_, v) => body.dom(v)),
      visible: Array.from({ length: nb }, (_, v) => body.visible?.(v) ?? true),
      positions: { bind: body.bind.positions.flat(), pose: body.pose.flat() },
    },
    items: Object.fromEntries(
      worn.map((w) => [
        w.id,
        {
          kind: 'garment',
          layer: w.layer,
          clearance: 0.003,
          under: w.over ?? [],
          covers: w.over ?? [],
          cover: under(body.bind, w.bind),
          coverItems: Object.fromEntries((w.over ?? []).map((id) => [id, under(worn.find((x) => x.id === id)!.bind, w.bind)])),
          tris: w.bind.tris,
          positions: { bind: w.bind.positions.flat(), pose: w.pose.flat() },
        },
      ]),
    ),
    equipment: {},
    sockets: {},
  });
}

const move = (s: Sheet, by: (p: V3, v: number) => V3): V3[] => s.positions.map((p, v) => by(p, v).map((x) => Math.round(x * 1e6) / 1e6) as V3);
/** the height fit alone, as garment fit 1.0.0 had it */
const HEIGHTS_ONLY = { fit: { projection: { ...DEFAULT_FIT_OPTIONS.projection, rounds: 0 } } };

/**
 * A collar: a shoulder (floor, facing up) and a neck (wall, facing +x). The collar stands 25 mm off the neck and 20 mm
 * high, so its own skin is the shoulder. In the pose the neck moves through it: only a sideways move clears that.
 */
function collar(): DressedPoses {
  const body = join(sheet([0, -0.05, 0], [0.1, 0, 0], [0, 0.1, 0], 20, 20), sheet([0, -0.05, 0], [0, 0.1, 0], [0, 0, 0.1], 20, 20));
  const wall = sheet([0.025, -0.04, 0.003], [0, 0.08, 0], [0, 0, 0.017], 8, 2);
  return dressed({ bind: body, pose: move(body, (p, v) => (body.part[v] === 1 ? [p[0] + 0.03, p[1], p[2]] : p)), dom: (v) => (body.part[v] === 1 ? 'neck01' : 'clavicle.L') }, [
    { id: 'collar', layer: 'mid', bind: wall, pose: wall.positions },
  ]);
}

/**
 * Two loose legs of one garment over an inner one: in the pose the limbs come together until the two outer sheets have
 * gone through each other. The skin of either limb is too far away to bound the other's cloth, so no height is asked
 * for, and every vertex of the inner garment is nearer to the back of the wrong sheet than to its own.
 */
function fold(): DressedPoses {
  const limbs = (off: number, n: number) => join(sheet([off, 0, 0], [0, 0.1, 0], [0, 0, 0.1], n, n), sheet([0.1 - off, 0, 0], [0, 0, 0.1], [0, 0.1, 0], n, n));
  const body = limbs(0, 20),
    inner = limbs(0.02, 16),
    outer = limbs(0.026, 10);
  const pose = (s: ReturnType<typeof limbs>) => move(s, (p, v) => (s.part[v] === 1 ? [p[0] - 0.05, p[1], p[2]] : p));
  return dressed({ bind: body, pose: pose(body), dom: (v) => (body.part[v] ? 'upperleg01.L' : 'upperleg01.R') }, [
    { id: 'inner', layer: 'mid', bind: inner, pose: pose(inner) },
    { id: 'outer', layer: 'outer', bind: outer, pose: pose(outer), over: ['inner'] },
  ]);
}

const ring = (r: (z: number) => number, z0: number, z1: number, around: number, along: number): Sheet => {
  const flat = sheet([0, 0, z0], [1, 0, 0], [0, 0, z1 - z0], around, along);
  return { tris: flat.tris, positions: flat.positions.map(([u, , z]) => [r(z) * Math.cos(2 * Math.PI * u), r(z) * Math.sin(2 * Math.PI * u), z] as V3) };
};

/**
 * A cuff: a wide tube of cloth round an arm that goes on through its opening. In the pose the hand is `through` the wall
 * of the cuff, or the arm is drawn 1 cm back into the sleeve and only passes the opening.
 */
function cuff(through: boolean): DressedPoses {
  const arm = ring(() => 0.02, 0, 0.12, 32, 24),
    sleeve = ring(() => 0.03, 0, 0.06, 24, 6);
  const pose = move(arm, (p) => (!through ? [p[0], p[1], p[2] - 0.01] : p[2] > 0.07 ? [p[0] + 0.03, p[1], p[2] - 0.045] : p));
  return dressed({ bind: arm, pose, dom: (v) => (arm.positions[v][2] > 0.07 ? 'wrist.L' : 'lowerarm02.L') }, [{ id: 'sleeve', layer: 'mid', bind: sleeve, pose: sleeve.positions }]);
}

/**
 * A hem: a sleeve of ten long edges round an arm that widens past it. In the pose the sleeve has slid down to the wide
 * part: its particles stand over the skin, the chords between them cut through it.
 */
function hem(): DressedPoses {
  const arm = ring((z) => 0.02 + 0.6 * Math.max(0, z - 0.06), 0, 0.12, 32, 24),
    sleeve = ring(() => 0.024, 0, 0.06, 10, 4);
  return dressed({ bind: arm, pose: arm.positions, dom: (v) => (arm.positions[v][2] > 0.07 ? 'wrist.L' : 'lowerarm02.L') }, [
    { id: 'sleeve', layer: 'mid', bind: sleeve, pose: move(sleeve, (p) => [p[0], p[1], p[2] + 0.014]) },
  ]);
}

const heights = (d: DressedPoses) => solveDressedPose(d, buildDressedSystem(d, HEIGHTS_ONLY), 'pose');
const fitted = (d: DressedPoses) => solveDressedPose(d, buildDressedSystem(d), 'pose');
type Solved = ReturnType<typeof fitted>;
const failing = (r: Solved) => r.c5After.filter((c) => !c.pass).map((c) => c.id);
const gate = (r: Solved, id: string) => garmentQc(r).find((q) => q.id === id)!.status;

describe('the projection step', () => {
  it('moves a collar sideways past the neck beside it, which no height over the shoulder does', () => {
    const before = heights(collar());
    expect(before.c5After[0].measured).toBeGreaterThan(C5_FRACTION_LIMIT);
    expect(gate(before, 'G05')).toBe('fail');

    const after = fitted(collar());
    expect(after.c5After[0].limit).toBe(C5_FRACTION_LIMIT);
    expect(failing(after)).toEqual([]);
    expect(gate(after, 'G05')).toBe('pass');
    // the 5 mm the neck went through the collar and the 0.5 mm it is brought inside, not more
    expect(after.stats.garments.collar.maxDisplacementM).toBeLessThan(0.007);
    // and the collar is not pressed into the shoulder it stands on
    expect(gate(after, 'G03')).toBe('pass');
  });

  it('parts two folds of one garment that have gone through each other over the layer below', () => {
    const before = heights(fold());
    expect(failing(before)).toEqual(['outer.pose.pokeThrough', 'inner.under.outer.pose']);

    const after = fitted(fold());
    expect(failing(after)).toEqual([]);
    expect(after.stats.garments.inner.maxDisplacementM).toBe(0);
    // each sheet takes half of what is missing
    expect(after.stats.garments.outer.maxDisplacementM).toBeLessThan(0.003);
  });

  it('lifts the chords of a hem out of the skin past it', () => {
    const before = heights(hem());
    expect(before.after.items.sleeve.skinCrossing.pairs).toBeGreaterThan(0);
    expect(gate(before, 'G12')).toBe('fail');

    const after = fitted(hem());
    expect(after.after.items.sleeve.skinCrossing.pairs).toBe(0);
    expect(gate(after, 'G12')).toBe('pass');
    expect(failing(after)).toEqual([]);
  });

  it('changes nothing where nothing is wrong, and hides nothing where it cannot help', () => {
    // a hand in the opening of its cuff
    const free = fitted(cuff(false));
    expect(free.stats.projection).toEqual({ rounds: 0, kept: 0, countedBefore: 0, countedAfter: 0, crossingsBefore: 0, crossingsAfter: 0 });
    expect(free.positions).toEqual(heights(cuff(false)).positions);
    // a hand through the wall of its cuff: no push of the cloth takes it out, and the check goes on saying so
    const stuck = fitted(cuff(true));
    expect(stuck.stats.projection!.rounds).toBe(DEFAULT_FIT_OPTIONS.projection.rounds);
    expect(stuck.stats.projection!.crossingsAfter).toBeGreaterThan(0);
    expect(gate(stuck, 'G12')).toBe('fail');
  });

  it('leaves pinned particles where they are', () => {
    const d = collar();
    const { input } = buildDressedSystem(d);
    const body = { tris: Uint32Array.from(input.body.tris), bind: Float64Array.from(input.body.bind), visible: input.body.visible };
    const pinned = [0, 1, 2]; // one end of the collar
    const solve = (g: Partial<(typeof input.garments)[number]>) =>
      new GarmentFit({ ...input, body, garments: input.garments.map((x) => ({ ...x, ...g })) }).solve(
        Float64Array.from(d.body.positions.pose),
        { collar: Float64Array.from(d.items.collar.positions.pose) },
        [],
      );
    const at = (r: ReturnType<typeof solve>) => Array.from(r.positions.collar.subarray(0, 9));
    expect(at(solve({ pinned }))).toEqual(d.items.collar.positions.pose.slice(0, 9));
    expect(at(solve({}))).not.toEqual(d.items.collar.positions.pose.slice(0, 9));
  });

  it('gives the same result for the same input', () => {
    expect(fitted(hem()).positions).toEqual(fitted(hem()).positions);
  });
});

describe('skin through cloth', () => {
  it('is no crossing through the opening of a cuff, however deep behind it, and one through its wall', () => {
    const at = (through: boolean) => measurePose(cuff(through), 'pose').items.sleeve;
    // the drawn-back hand is on the inner side of the cuff's faces, which the older count takes for a contact
    expect(at(false).contactInside.vertices).toBeGreaterThan(0);
    expect(at(false).skinCrossing).toEqual({ pairs: 0, regions: {}, which: [] });
    expect(at(true).skinCrossing.pairs).toBeGreaterThan(0);
    expect(Object.keys(at(true).skinCrossing.regions)).toContain('wrist.L');
  });

  it('names the pairs an independent triangle test finds', () => {
    const d = cuff(true);
    const skin = toMesh(d.body.tris, d.body.positions.pose),
      cloth = toMesh(d.items.sleeve.tris, d.items.sleeve.positions.pose);
    const pairs = crossingTriangles(new MeshBvh(skin), new MeshBvh(cloth));
    // both meshes as one, and of its self-intersections those between the two
    const n = skin.positions.length / 3,
      nt = skin.tris.length / 3;
    const both = selfIntersectingPairs(Float64Array.from([...skin.positions, ...cloth.positions]), Uint32Array.from([...skin.tris, ...Array.from(cloth.tris, (v) => v + n)]));
    const reference = both.filter(([a, b]) => a < nt !== b < nt).map(([a, b]) => [Math.min(a, b), Math.max(a, b) - nt]);
    expect(pairs.length).toBeGreaterThan(20);
    expect(pairs).toEqual(reference.sort((x, y) => x[0] - y[0] || x[1] - y[1]));
  });
});

describe('the C5 measurement', () => {
  /** the nearest point of a triangle by a search that shares nothing with mesh.ts: the best of its face, edges and corners */
  function distance(p: V3, [a, b, c]: V3[]): { d: number; side: number } {
    const sub = (u: V3, v: V3): V3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    const dot = (u: V3, v: V3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const cross = (u: V3, v: V3): V3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const n = cross(sub(b, a), sub(c, a));
    const h = dot(sub(p, a), n) / Math.sqrt(dot(n, n));
    const inside = [
      [a, b],
      [b, c],
      [c, a],
    ].every(([u, v]) => dot(cross(sub(v, u), sub(p, u)), n) >= 0);
    if (inside) return { d: Math.abs(h), side: h };
    const edge = (u: V3, v: V3) => {
      const e = sub(v, u);
      const t = Math.min(1, Math.max(0, dot(sub(p, u), e) / dot(e, e)));
      const q = sub(p, [u[0] + e[0] * t, u[1] + e[1] * t, u[2] + e[2] * t]);
      return Math.sqrt(dot(q, q));
    };
    return { d: Math.min(edge(a, b), edge(b, c), edge(c, a)), side: h };
  }

  it('counts the vertices a brute-force search over every triangle counts', () => {
    let counted = 0;
    for (const d of [collar(), fold(), hem(), cuff(true)])
      for (const [id, it] of Object.entries(d.items)) {
        const at = (P: number[], v: number) => P.slice(v * 3, v * 3 + 3) as V3;
        const faces = it.tris.map((t) => t.map((v) => at(it.positions.pose, v)));
        const outside = (p: V3) => {
          let best = { d: Infinity, side: 0 };
          for (const f of faces) {
            const q = distance(p, f);
            if (q.d < best.d) best = q;
          }
          return best.side >= 0 && best.d > d.pokeTolerance;
        };
        const m = measurePose(d, 'pose').items[id];
        expect(m.pokeThrough.which).toEqual(it.cover.filter((v) => d.body.visible[v] && outside(at(d.body.positions.pose, v))));
        for (const [inner, which] of Object.entries(it.coverItems)) {
          expect(m.layerPoke[inner].which).toEqual(which.filter((v) => outside(at(d.items[inner].positions.pose, v))));
          counted += m.layerPoke[inner].vertices;
        }
        counted += m.pokeThrough.vertices;
      }
    expect(counted).toBeGreaterThan(100);
  });
});
