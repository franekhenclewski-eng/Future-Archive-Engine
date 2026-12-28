/**
 * The last step of the garment fit (src/engines/physics/garment/project.ts) and the measurements that judge it, on
 * small synthetic cases that need no character data: a collar beside a neck, a fold between two limbs, a cuff, a hem, an
 * arm that lies in the side of the chest, a fingertip under a coarse cloth; and the same as the frames of a motion.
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
import { BodySurface } from '../src/engines/physics/garment/body-surface.js';
import { depthInside } from '../src/engines/physics/garment/project.js';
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

/** a finger as one triangle, with its tip 3 mm behind a collar at x = 25 mm */
const thin: Sheet = { positions: [[0.028, 0.0013, 0.0107], [0.08, 0.0033, 0.0117], [0.08, 0.0023, 0.0087]], tris: [[0, 1, 2]] }; // prettier-ignore

/**
 * The collar between a lump of the neck and a fingertip: in the pose two vertices of the neck stand 5 mm through the
 * collar, few enough for the C5 check to pass, and a finger ends 3 mm behind it at the same place. Clearing the two takes
 * the collar onto the finger. Another `finger` can take its place.
 */
function pinched(finger = thin): DressedPoses {
  const shoulder = sheet([0, -0.05, 0], [0.1, 0, 0], [0, 0.1, 0], 20, 20),
    neck = sheet([0, -0.05, 0], [0, 0.1, 0], [0, 0, 0.1], 41, 41);
  const body = join(shoulder, neck, finger);
  const wall = sheet([0.025, -0.04, 0.003], [0, 0.08, 0], [0, 0, 0.017], 8, 2);
  const bind = { ...body, positions: move(body, (p, v) => (body.part[v] === 2 ? [p[0], p[1], p[2] + 0.3] : p)) };
  const pose = move(body, (p, v) => (body.part[v] === 1 && Math.hypot(p[1], p[2] - 0.01) < 0.002 ? [0.03, p[1], p[2]] : p));
  return dressed({ bind, pose, dom: (v) => ['clavicle.L', 'neck01', 'finger2-3.L'][body.part[v]] }, [{ id: 'collar', layer: 'mid', bind: wall, pose: wall.positions }]);
}

/** The same with the whole neck through the collar, 3 or 7 mm, and the finger half a millimetre or a millimetre behind it. */
function trapped(neckX: number, tipX: number): DressedPoses {
  const shoulder = sheet([0, -0.05, 0], [0.1, 0, 0], [0, 0.1, 0], 20, 20),
    neck = sheet([0, -0.05, 0], [0, 0.1, 0], [0, 0, 0.1], 41, 41),
    finger: Sheet = { positions: [[tipX, 0.0013, 0.0107], [0.08, 0.0033, 0.0117], [0.08, 0.0023, 0.0087]], tris: [[0, 1, 2]] }; // prettier-ignore
  const body = join(shoulder, neck, finger);
  const wall = sheet([0.025, -0.04, 0.003], [0, 0.08, 0], [0, 0, 0.017], 8, 2);
  const bind = { ...body, positions: move(body, (p, v) => (body.part[v] === 2 ? [p[0], p[1], p[2] + 0.3] : p)) };
  const pose = move(body, (p, v) => (body.part[v] === 1 ? [neckX, p[1], p[2]] : p));
  return dressed({ bind, pose, dom: (v) => ['clavicle.L', 'neck01', 'finger2-3.L'][body.part[v]] }, [{ id: 'collar', layer: 'mid', bind: wall, pose: wall.positions }]);
}

/** the poses of an export as the frames of a motion, in this order */
function film(d: DressedPoses, ...through: string[]): DressedPoses {
  const of = (p: Record<string, number[]>) => ({ bind: p.bind, ...Object.fromEntries(through.map((name, i) => [`f${i}`, p[name]])) });
  return {
    ...d,
    poses: through.map((_, i) => `f${i}`),
    body: { ...d.body, positions: of(d.body.positions) },
    items: Object.fromEntries(Object.entries(d.items).map(([id, it]) => [id, { ...it, positions: of(it.positions) }])),
  };
}

const move = (s: Sheet, by: (p: V3, v: number) => V3): V3[] => s.positions.map((p, v) => by(p, v).map((x) => Math.round(x * 1e6) / 1e6) as V3);
/** the height fit alone, as garment fit 1.0.0 had it */
const HEIGHTS_ONLY = { fit: { projection: { ...DEFAULT_FIT_OPTIONS.projection, rounds: 0 } } };

/**
 * A collar: a shoulder (floor, facing up) and a neck (wall, facing +x). The collar stands 25 mm off the neck and 20 mm
 * high, so its own skin is the shoulder. In the pose the neck moves `by` towards it, 5 mm through it unless told
 * otherwise: only a sideways move clears that.
 */
function collar(by = 0.03): DressedPoses {
  const body = join(sheet([0, -0.05, 0], [0.1, 0, 0], [0, 0.1, 0], 20, 20), sheet([0, -0.05, 0], [0, 0.1, 0], [0, 0, 0.1], 20, 20));
  const wall = sheet([0.025, -0.04, 0.003], [0, 0.08, 0], [0, 0, 0.017], 8, 2);
  return dressed({ bind: body, pose: move(body, (p, v) => (body.part[v] === 1 ? [p[0] + by, p[1], p[2]] : p)), dom: (v) => (body.part[v] === 1 ? 'neck01' : 'clavicle.L') }, [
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

/**
 * The same two layers in a crease, as at an armpit: the second limb is turned by `tilt` round the edge where the two meet
 * and comes `close` to the first. Where the sheets of the outer garment end, the nearest point of the wrong one is on its
 * border and the way out of it is not along its normal.
 */
function crease(close: number, tilt: number, cells: number): DressedPoses {
  const limbs = (off: number, n: number) => join(sheet([off, 0, 0], [0, 0.1, 0], [0, 0, 0.1], n, n), sheet([0.1 - off, 0, 0], [0, 0, 0.1], [0, 0.1, 0], n, n));
  const body = limbs(0, 20),
    inner = limbs(0.02, 16),
    outer = limbs(0.026, cells);
  const pose = (s: ReturnType<typeof limbs>) => move(s, (p, v) => (s.part[v] === 1 ? [p[0] - close - Math.sin(tilt) * p[2], p[1], Math.cos(tilt) * p[2]] : p));
  return dressed({ bind: body, pose: pose(body), dom: (v) => (body.part[v] ? 'upperarm02.L' : 'spine02') }, [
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
 * A hem: a sleeve of five long edges round an arm that widens past it. In the pose the sleeve has slid down to the wide
 * part: its particles stand over the skin, the chords between them cut through it, deeper than a height is raised for.
 */
function hem(): DressedPoses {
  const arm = ring((z) => 0.02 + 0.6 * Math.max(0, z - 0.06), 0, 0.12, 32, 24),
    sleeve = ring(() => 0.024, 0, 0.06, 5, 4);
  return dressed({ bind: arm, pose: arm.positions, dom: (v) => (arm.positions[v][2] > 0.07 ? 'wrist.L' : 'lowerarm02.L') }, [
    { id: 'sleeve', layer: 'mid', bind: sleeve, pose: move(sleeve, (p) => [p[0], p[1], p[2] + 0.014]) },
  ]);
}

/**
 * The rim of a sleeve over the wrist: the last row of cloth ends 3 mm past the last ring of skin it covers, and the wrist
 * past that ring is 9 mm wider in the pose. Every skin triangle the cloth crosses there has one or two covered corners.
 */
function rim(): DressedPoses {
  const arm = ring(() => 0.02, 0, 0.12, 32, 8),
    sleeve = ring(() => 0.024, 0, 0.053, 8, 4);
  const pose = move(arm, (p) => (p[2] > 0.05 ? [p[0] * 1.45, p[1] * 1.45, p[2]] : p));
  return dressed({ bind: arm, pose, dom: (v) => (arm.positions[v][2] > 0.05 ? 'wrist.L' : 'lowerarm02.L') }, [{ id: 'sleeve', layer: 'mid', bind: sleeve, pose: sleeve.positions }]);
}

/**
 * An arm in the side of the chest: the skin of the arm, seen and not covered, comes through the cloth over the chest and
 * lies up to 3 mm under the chest's own skin. Above that skin there is no place where the cloth does not cut the arm.
 */
function sunkArm(): DressedPoses {
  const chest = sheet([0, 0, 0], [0.1, 0, 0], [0, 0.1, 0], 20, 20),
    arm = sheet([0.02, 0.02, 0.04], [0, 0.06, 0], [0.06, 0, 0], 12, 24),
    cloth = sheet([0.005, 0.005, 0.003], [0.09, 0, 0], [0, 0.09, 0], 18, 18);
  const body = join(chest, arm);
  const pose = move(body, (p, v) => (body.part[v] ? [p[0], p[1], -0.003 + 25 * ((p[0] - 0.05) ** 2 + (p[1] - 0.05) ** 2)] : p));
  return dressed({ bind: body, pose, dom: (v) => (body.part[v] ? 'upperarm02.L' : 'spine02') }, [{ id: 'shirt', layer: 'mid', bind: cloth, pose: cloth.positions }]);
}

/** Skin under cloth in cells of 30 mm, with one skin vertex (a fingertip) 12 mm up through the middle of a face. */
function spike(): DressedPoses {
  const skin = sheet([0, 0, 0], [0.12, 0, 0], [0, 0.12, 0], 24, 24),
    cloth = sheet([0, 0, 0.004], [0.12, 0, 0], [0, 0.12, 0], 4, 4);
  const up = skin.positions.findIndex((p) => Math.hypot(p[0] - 0.04, p[1] - 0.04) < 1e-9);
  return dressed({ bind: skin, pose: move(skin, (p, v) => (v === up ? [p[0], p[1], 0.012] : p)), dom: () => 'spine02' }, [{ id: 'shirt', layer: 'mid', bind: cloth, pose: cloth.positions }]);
}

/**
 * A fingertip over the hem of a coarse cloth: it comes in from above, goes through the last face 17 mm before the hem and
 * ends 6 mm beyond it, 4 mm under the cloth. No edge of the cloth is in the finger and no end of the finger is over the face.
 */
function fingertip(): DressedPoses {
  const skin = sheet([0, 0, 0], [0.12, 0, 0], [0, 0.12, 0], 24, 24),
    cloth = sheet([0, 0.012, 0.012], [0.08, 0, 0], [0, 0.08, 0], 2, 2);
  const [root, tip]: V3[] = [
    [0.02, 0.045, 0.02],
    [0.086, 0.045, 0.008],
  ];
  const around = Array.from({ length: 6 }, (_, k) => (k * Math.PI) / 3);
  const finger: Sheet = {
    positions: [tip, ...around.map((w) => [root[0], root[1] + 0.002 * Math.cos(w), root[2] + 0.002 * Math.sin(w)] as V3)],
    tris: around.map((_, k) => [0, 1 + k, 1 + ((k + 1) % 6)]),
  };
  const body = join(skin, finger);
  // in bind the finger is far from the cloth
  const bind = { ...body, positions: move(body, (p, v) => (body.part[v] === 1 ? [p[0], p[1], p[2] + 0.3] : p)) };
  return dressed({ bind, pose: body.positions, dom: (v) => (body.part[v] === 1 ? 'finger2-3.L' : 'spine02') }, [{ id: 'shirt', layer: 'mid', bind: cloth, pose: cloth.positions }]);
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

  // Regression (review of this step, C5-CF2): between the exported poses single fits went on failing (G05), all where two
  // folds meet in a crease and the nearest point of the wrong one is on its border: 3.4 to 5.2 % of the vertices here
  it.each([
    [0.046, 0.25, 8],
    [0.048, 0.18, 8],
    [0.05, 0.15, 8],
  ])('parts two folds that meet in a crease: %s m apart, turned by %s, %s cells', (close, tilt, cells) => {
    expect(heights(crease(close, tilt, cells)).c5After.every((c) => c.pass)).toBe(false);
    const after = fitted(crease(close, tilt, cells));
    expect(failing(after)).toEqual([]);
    expect(after.stats.projection!.failing).toBe(0);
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

  // Regression (review of this step): a skin triangle with one or two covered corners, the ones a hem lies on, was
  // neither corrected nor counted: 651 pairs were left on the five exported characters while the check passed
  it('clears the skin on the border of what the garment covers too, and the check counts it', () => {
    const d = rim();
    const under = new Set(d.items.sleeve.cover);
    // counted without the engine's own measure: every pair, with how many corners of its skin triangle are covered
    const pairs = (r: Solved) => {
      const cloth = new MeshBvh({ positions: r.positions.sleeve, tris: Uint32Array.from(d.items.sleeve.tris.flat()) });
      return crossingTriangles(new MeshBvh(toMesh(d.body.tris, d.body.positions.pose)), cloth).map(([t]) => d.body.tris[t].filter((v) => under.has(v)).length);
    };
    const before = heights(d);
    expect(pairs(before).length).toBeGreaterThan(20);
    expect(new Set(pairs(before))).toEqual(new Set([1, 2]));
    expect(before.after.items.sleeve.skinCrossing.pairs).toBe(pairs(before).length);
    expect(gate(before, 'G12')).toBe('fail');

    const after = fitted(d);
    expect(pairs(after)).toEqual([]);
    expect(failing(after)).toEqual([]);
  });

  it('takes the cloth under its own skin where another part of the body lies in it, no deeper, and says so', () => {
    const before = heights(sunkArm());
    expect(gate(before, 'G12')).toBe('fail');
    expect(before.stats.garments.shirt.bodyOverlap).toBe(0);

    const after = fitted(sunkArm());
    expect(gate(after, 'G12')).toBe('pass');
    expect(gate(after, 'G05')).toBe('pass');
    // 3 mm of arm in the chest and the 0.5 mm the two are parted by; the cloth beside the arm stays over the skin
    const z = Array.from(after.positions.shirt).filter((_, k) => k % 3 === 2);
    expect(Math.min(...z)).toBeLessThan(-0.003);
    expect(Math.min(...z)).toBeGreaterThan(-0.0036);
    expect(after.stats.garments.shirt.bodyOverlap).toBe(z.filter((h) => h < -0.00077).length);
    // reported as a place where the body leaves no room, and not counted as cloth that was left in the skin
    expect(gate(after, 'G04')).toBe('experimental');
    expect(gate(after, 'G03')).toBe('pass');
  });

  it('faceRiseM: a face is raised over the skin under it by the sagitta of its chord, not after a point that stands out of it', () => {
    const rise = (faceRiseM?: number) => {
      const d = spike();
      const fit = { ...HEIGHTS_ONLY.fit, ...(faceRiseM === undefined ? {} : { faceRiseM }) };
      return solveDressedPose(d, buildDressedSystem(d, { fit }), 'pose').stats.garments.shirt.maxDisplacementM;
    };
    expect(DEFAULT_FIT_OPTIONS.faceRiseM).toBe(0.003);
    expect(rise()).toBeCloseTo(0.003, 6);
    expect(rise(0.006)).toBeCloseTo(0.006, 6);
  });

  it('moves a face from under a finger that goes through it and ends beside it', () => {
    expect(gate(heights(fingertip()), 'G12')).toBe('fail');
    const after = fitted(fingertip());
    expect(after.stats.projection!.crossingsBefore).toBeGreaterThan(0);
    expect(after.stats.projection!.crossingsAfter).toBe(0);
    expect(gate(after, 'G12')).toBe('pass');
    expect(after.stats.garments.shirt.maxDisplacementM).toBeLessThan(0.007);
  });

  it('changes nothing where nothing is wrong, and hides nothing where it cannot help', () => {
    // a hand in the opening of its cuff
    const free = fitted(cuff(false));
    expect(free.stats.projection).toEqual({ rounds: 0, kept: 0, countedBefore: 0, countedAfter: 0, crossingsBefore: 0, crossingsAfter: 0, failing: 0 });
    expect(free.positions).toEqual(heights(cuff(false)).positions);
    // a hand through the wall of its cuff: no push of the cloth takes it out, and the check goes on saying so
    const stuck = fitted(cuff(true));
    expect(stuck.stats.projection!.rounds).toBe(3 * DEFAULT_FIT_OPTIONS.projection.rounds);
    expect(stuck.stats.projection!.crossingsAfter).toBeGreaterThan(0);
    expect(gate(stuck, 'G12')).toBe('fail');
  });

  it('takes no cloth across the skin beside it to clear a few vertices that the check allows', () => {
    // Regression (a motion of e2e-02): the kept state had fewer counted vertices and five crossing pairs where there was
    // none before, so G12 failed in a frame that had passed it
    // the heights are not the case here: the lump would take the collar down with them
    const solve = (projection = {}) =>
      solveDressedPose(
        pinched(),
        buildDressedSystem(pinched(), { fit: { enable: { ...DEFAULT_FIT_OPTIONS.enable, gaps: false }, projection: { ...DEFAULT_FIT_OPTIONS.projection, ...projection } } }),
        'pose',
      );
    const before = solve({ rounds: 0 });
    expect(before.c5After[0].measured).toBeGreaterThan(0);
    expect(gate(before, 'G05')).toBe('pass');
    expect(gate(before, 'G12')).toBe('pass');
    const after = solve();
    expect(after.stats.projection!.rounds).toBeGreaterThan(0);
    expect(gate(after, 'G12')).toBe('pass');
    expect(gate(after, 'G05')).toBe('pass');
  });

  it.each([
    ['and clears the neck on the way it finds', 0.028, 0.0255, []],
    ['and leaves the neck in the collar where every way out goes across the finger', 0.032, 0.026, ['G05']],
  ])('never keeps a state that breaks a check which passes: %s', (_, neckX, tipX, left) => {
    // the state with the fewest counted vertices has the finger through the collar: G05 passes in it and G12 does not
    const d = trapped(neckX, tipX);
    const solve = (projection = {}) =>
      solveDressedPose(d, buildDressedSystem(d, { fit: { enable: { ...DEFAULT_FIT_OPTIONS.enable, gaps: false }, projection: { ...DEFAULT_FIT_OPTIONS.projection, ...projection } } }), 'pose');
    const before = solve({ rounds: 0 });
    expect([gate(before, 'G05'), gate(before, 'G12')]).toEqual(['fail', 'pass']);
    const after = solve();
    expect(gate(after, 'G12')).toBe('pass');
    expect(['G05', 'G12'].filter((id) => gate(after, id) === 'fail')).toEqual(left);
    expect(after.stats.projection!.failing).toBe(left.length);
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

  it('takes no particle further from its skinned position than its garment may be', () => {
    const d = collar();
    const { input } = buildDressedSystem(d);
    const body = { tris: Uint32Array.from(input.body.tris), bind: Float64Array.from(input.body.bind), visible: input.body.visible };
    const furthest = (g: Partial<(typeof input.garments)[number]>) =>
      new GarmentFit({ ...input, body, garments: input.garments.map((x) => ({ ...x, ...g })) }).solve(
        Float64Array.from(d.body.positions.pose),
        { collar: Float64Array.from(d.items.collar.positions.pose) },
        [],
      ).stats.garments.collar.maxDisplacementM;
    // the neck stands 5 mm through the collar
    expect(furthest({})).toBeGreaterThan(0.005);
    expect(furthest({ maxDistanceM: 0.003 })).toBeCloseTo(0.003, 9);
  });

  it('takes a particle for as deep as it lies in the body, not under the height of its own skin', () => {
    // a finger of 10 mm radius, and a particle whose own skin is the front of it (normal +y)
    const finger = ring(() => 0.01, 0, 0.04, 32, 8);
    const body = new BodySurface(Uint32Array.from(finger.tris.flat()), Float64Array.from(finger.positions.flat()));
    const depth = (p: V3) => depthInside(body, p, [0, 1, 0], 0.001, 0.001 + 0.01 - p[1]);
    // 3 mm under the skin, and its contact offset of 1 mm
    expect(depth([0, 0.007, 0.02])).toBeCloseTo(0.004, 3);
    // moved 14 mm sideways it is 10 mm lower than that skin, and beside the finger
    expect(depth([0.014, 0.001, 0.02])).toBeLessThan(0);
  });

  it('gives the same result for the same input', () => {
    expect(fitted(hem()).positions).toEqual(fitted(hem()).positions);
  });
});

describe('a frame of a motion', () => {
  /** every frame of a motion, blended from the solutions around it */
  const frames = (d: DressedPoses) => {
    const sys = buildDressedSystem(d);
    const at = (i: number) => ({ body: d.body.positions[d.poses[i]], targets: Object.fromEntries(Object.entries(d.items).map(([id, it]) => [id, it.positions[d.poses[i]]])) });
    const motion = sys.fit.motion({ first: 0, last: d.poses.length - 1, at });
    return d.poses.map((pose, i) => solveDressedPose(d, sys, pose, [], undefined, motion(i)));
  };
  const failed = (r: Solved) =>
    garmentQc(r)
      .filter((q) => q.status === 'fail')
      .map((q) => q.id);
  /** the motion that goes the given shares of the way from the bind pose to the pose */
  const partWay = (d: DressedPoses, ...shares: number[]): DressedPoses => {
    const of = (p: Record<string, number[]>) => ({ bind: p.bind, ...Object.fromEntries(shares.map((t, i) => [`f${i}`, p.bind.map((x, k) => x + (p.pose[k] - x) * t)])) });
    const items = Object.fromEntries(Object.entries(d.items).map(([id, it]) => [id, { ...it, positions: of(it.positions) }]));
    return { ...d, poses: shares.map((_, i) => `f${i}`), body: { ...d.body, positions: of(d.body.positions) }, items };
  };
  const still = (n: number) => Array.from({ length: n }, () => 'bind');
  /** how far a particle moves from each frame to the next beyond what its skinned position moves, at most, m */
  const steps = (d: DressedPoses, fits: Solved[]) =>
    fits.slice(1).map((fit, f) => {
      let most = 0;
      for (const [id, it] of Object.entries(d.items)) {
        const long = (a: ArrayLike<number>, b: ArrayLike<number>, i: number) => Math.hypot(b[i] - a[i], b[i + 1] - a[i + 1], b[i + 2] - a[i + 2]);
        for (let i = 0; i < fit.positions[id].length; i += 3)
          most = Math.max(most, long(fits[f].positions[id], fit.positions[id], i) - long(it.positions[d.poses[f]], it.positions[d.poses[f + 1]], i));
      }
      return most;
    });
  /** the same motion with the noise of its arithmetic on every coordinate after the first frame: `by` metres, or the last bit */
  const shaken = (d: DressedPoses, by: 'last bit' | number): DressedPoses => {
    let s = 1;
    const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
    const shake = (x: number) => (by === 'last bit' ? (random() < 0.5 ? x * (1 + 2.3e-16) : x) : x + (2 * random() - 1) * by);
    const of = (p: Record<string, number[]>) => Object.fromEntries(Object.entries(p).map(([pose, x]) => [pose, pose === 'bind' || pose === 'f0' ? x : x.map(shake)]));
    return { ...d, body: { ...d.body, positions: of(d.body.positions) }, items: Object.fromEntries(Object.entries(d.items).map(([id, it]) => [id, { ...it, positions: of(it.positions) }])) };
  };

  // Regression (review of this step, G6-POP): what a held pose moves by is the rounding of its skinning. The last step ends
  // in another of its many states for it, so the cloth of e2e-02 jumped by up to 6.6 mm a frame while nothing moved. Here
  // the old code moves the cloth by 2.7 mm from frame to frame, and one of the frames fails G12
  it('holds the cloth on a held pose, whatever the last bits of the pose do', () => {
    const arm = shaken(film(sunkArm(), ...Array.from({ length: 5 }, () => 'pose')), 'last bit');
    const fits = frames(arm);
    expect(Math.max(...steps(arm, fits))).toBeLessThan(1e-4);
    expect(fits.map(failed)).toEqual(arm.poses.map(() => []));
    // nor does the cloth move for a nanometre of noise, by more than a few of them
    for (const make of [collar, fold, pinched]) {
      const d = shaken(film(make(), ...Array.from({ length: 5 }, () => 'pose')), 1e-9);
      expect(Math.max(...steps(d, frames(d)))).toBeLessThan(1e-8);
    }
  });

  // Regression (second review of this step): what moves near the cloth was measured in the room, so that a held pose was held
  // only on a figure that stood still: seated and carried on by 58 mm a frame, the cloth of e2e-02 flickered by up to 3.6 mm
  it('holds the cloth on a held pose of a figure that travels and turns', () => {
    const a = (3.75 * Math.PI) / 180;
    const about = (x: number, y: number, by: number) => [Math.cos(by) * x - Math.sin(by) * y, Math.sin(by) * x + Math.cos(by) * y];
    const carry = (p: ArrayLike<number>, i: number) => Array.from({ length: p.length / 3 }, (_, v) => [...about(p[v * 3], p[v * 3 + 1] - 0.058 * i, a * i), p[v * 3 + 2]]).flat();
    const back = (p: ArrayLike<number>, i: number) =>
      Array.from({ length: p.length / 3 }, (_, v) => {
        const [x, y] = about(p[v * 3], p[v * 3 + 1], -a * i);
        return [x, y + 0.058 * i, p[v * 3 + 2]];
      }).flat();
    for (const make of [sunkArm, collar, fold, pinched]) {
      const held = shaken(film(make(), ...Array.from({ length: 5 }, () => 'pose')), 1e-9);
      const on = (p: Record<string, number[]>) => Object.fromEntries(Object.entries(p).map(([pose, x]) => [pose, pose === 'bind' ? x : carry(x, held.poses.indexOf(pose))]));
      const d = {
        ...held,
        body: { ...held.body, positions: on(held.body.positions) },
        items: Object.fromEntries(Object.entries(held.items).map(([id, it]) => [id, { ...it, positions: on(it.positions) }])),
      };
      const fits = frames(d);
      expect(fits.map(failed)).toEqual(d.poses.map(() => []));
      const seen = fits.map((f, i) => ({ ...f, positions: Object.fromEntries(Object.entries(f.positions).map(([id, x]) => [id, Float64Array.from(back(x, i))])) }));
      expect(Math.max(...steps(held, seen))).toBeLessThan(1e-8);
    }
  });

  it('follows what moves under the cloth at its pace', () => {
    // a fingertip that rises 1.5 mm a frame through the middle of a face: a cloth that may move by less than what moves near
    // it falls behind, and is still behind when the motion ends
    const d = spike();
    const n = 8;
    const at = (p: Record<string, number[]>) => ({ bind: p.bind, ...Object.fromEntries(Array.from({ length: n + 1 }, (_, i) => [`f${i}`, p.bind.map((x, k) => x + ((p.pose[k] - x) * i) / n)])) });
    const up: DressedPoses = {
      ...d,
      poses: Array.from({ length: n + 1 }, (_, i) => `f${i}`),
      body: { ...d.body, positions: at(d.body.positions) },
      items: { shirt: { ...d.items.shirt, positions: at(d.items.shirt.positions) } },
    };
    const fits = frames(up);
    expect(fits.map((f) => f.after.items.shirt.pokeThrough.vertices)).toEqual(up.poses.map(() => 0));
    // where the motion ends its blend still has a share of the frames before, each 1.5 mm lower than the next. No check asks
    // for that rest; a thousandth of the way is what the turn of the skin round the fingertip takes sideways
    const blend = (0.0015 * (23 * 1 + 8 * 2 + 1 * 3)) / 96;
    const behind = fitted(d).stats.garments.shirt.maxDisplacementM - fits[n].stats.garments.shirt.maxDisplacementM;
    expect(Math.abs(behind - blend)).toBeLessThan(2e-6);
    expect(Math.max(...steps(up, fits))).toBeLessThan(0.0015 + 1e-6);
  });

  it('leaves the cloth where it is where no state passes, and says so', () => {
    // a hand held in the wall of its cuff. Regression (this repair): the frame then took the fit of its pose alone, another
    // one for every last bit, and the cuff jumped by up to 18 mm a frame
    const d = shaken(film(cuff(true), 'pose', 'pose', 'pose'), 'last bit');
    const fits = frames(d);
    expect(fits.map((f) => gate(f, 'G12'))).toEqual(d.poses.map(() => 'fail'));
    expect(Math.max(...steps(d, fits))).toBeLessThan(DEFAULT_FIT_OPTIONS.motionStep.capM);
  });

  it('leaves the cloth where it is where no state passes, whatever the fit of the pose alone does', () => {
    // the same with noise that lets the cloth move by a few micrometres a frame: none of the wider steps is kept
    const d = shaken(film(cuff(true), 'pose', 'pose', 'pose'), 1e-6);
    const fits = frames(d);
    expect(fits.map((f) => gate(f, 'G12'))).toEqual(d.poses.map(() => 'fail'));
    expect(Math.max(...steps(d, fits))).toBeLessThan(1e-4);
  });

  it('says that the skin has come through the cloth where the frame before leaves that no way out of it', () => {
    // the hand in the wall of the cuff, so that no wider step passes; from frame 2 on the arm in the cuff is twice as thick, 6 mm
    // more than the cloth may move. The particles under that skin were marked as cloth between two parts of the body, which
    // takes them out of the check
    const held = film(cuff(true), 'pose', 'pose', 'pose', 'pose');
    const thick = (p: number[], i: number) => (i < 2 ? p : p.map((x, k) => (k % 3 < 2 && p[k - (k % 3) + 2] < 0.05 && Math.hypot(p[k - (k % 3)], p[k - (k % 3) + 1]) < 0.0201 ? x * 2 : x)));
    const d = { ...held, body: { ...held.body, positions: Object.fromEntries(Object.entries(held.body.positions).map(([pose, p]) => [pose, thick(p, held.poses.indexOf(pose))])) } };
    const fits = frames(d);
    // before, those particles went up as far as they needed: 12.7 mm in one frame, with G05 and G12 failing all the same
    expect(steps(d, fits)[1]).toBeLessThan(0.006);
    expect(fits.map((f) => gate(f, 'G03'))).toEqual(['pass', 'pass', 'fail', 'fail']);
  });

  // Regression (review of the blend): a defect that lasts one frame has little weight in the blend of that frame, so the
  // blended cloth was left in the skin (G03), outside it (G05) or across it (G12) although the frame's own solution passes
  it.each([
    ['a neck 10 mm through a collar', () => collar(0.035)],
    ['a hem on a wider arm', hem],
    ['the rim of a sleeve on a wider wrist', rim],
    ['two folds through each other', fold],
    ['an arm in the side of the chest', sunkArm],
  ])('passes the checks its own solution passes: %s', (_, make) => {
    const d = film(make(), ...still(4), 'pose', ...still(4));
    const alone = solveDressedPose(d, buildDressedSystem(d), 'f4');
    expect(failed(alone)).toEqual([]);
    expect(frames(d).map(failed)).toEqual(d.poses.map(() => []));
  });

  // Regression (fourth review of this step): the last step also corrected what no check asked for, and kept the best of its
  // 60 rounds, another one in every frame: cloth went back and forth by up to 4 mm (g8, g9), and a round against three open
  // pairs of g7 took the collar down until 133 mm² of covered skin showed over it
  it('corrects only what a failing check needs, and leaves what the checks allow as the blend has it', () => {
    // two vertices of the neck through the collar, which C5 allows, and a fingertip through it 26 mm further on, which G12 does not
    const around = Array.from({ length: 6 }, (_, k) => (k * Math.PI) / 3);
    const finger: Sheet = {
      positions: [[0.022, 0.026, 0.008], ...around.map((w) => [0.08, 0.026 + 0.002 * Math.cos(w), 0.008 + 0.002 * Math.sin(w)] as V3)],
      tris: around.map((_, k) => [0, 1 + ((k + 1) % 6), 1 + k]),
    };
    const d = film(pinched(finger), ...still(4), 'pose', ...still(4));
    const alone = solveDressedPose(d, buildDressedSystem(d), 'f4');
    const fits = frames(d);
    expect(fits.map(failed)).toEqual(d.poses.map(() => []));
    expect(fits[4].stats.projection).toMatchObject({ crossingsBefore: 6, crossingsAfter: 0, countedBefore: 2, countedAfter: 2 });
    // the pose alone takes the collar off the neck; the blend of a frame that comes and goes has a third of that
    expect(alone.stats.projection).toMatchObject({ countedBefore: 2, countedAfter: 0 });
    const { bind } = d.items.collar.positions;
    const by = bind.findIndex((_, k) => k % 3 === 0 && Math.hypot(bind[k + 1], bind[k + 2] - 0.0115) < 1e-9);
    const moved = (r: Solved) => r.positions.collar[by] - bind[by];
    expect(moved(alone)).toBeGreaterThan(0.006);
    expect(moved(fits[4])).toBeLessThan(moved(alone) / 3);
  });

  it('moves the cloth further than a frame may where a check needs it, and by as little as lets it pass', () => {
    // a neck that comes 10 mm through its collar in two frames
    const d = partWay(collar(0.035), 0, 0, 0.5, 1, 1);
    const fits = frames(d);
    expect(fits.map(failed)).toEqual(d.poses.map(() => []));
    // 4.91 mm; the fit of the pose alone, which the frame took before, is 7.27 mm from the frame before
    const most = Math.max(...steps(d, fits));
    expect(most).toBeGreaterThan(DEFAULT_FIT_OPTIONS.motionStep.capM);
    expect(most).toBeLessThan(0.005 + 1e-6);
  });

  // Regression (fourth review of this step): a frame with a failing check placed all cloth of the figure towards the fit of
  // its pose alone, so cloth where nothing was wrong went there and back, by up to 4 mm in 12 to 46 places of a garment
  it('places cloth another way only near the place where a check fails', () => {
    const far = (s: Sheet): Sheet => ({ ...s, positions: s.positions.map(([x, y, z]) => [x, y + 0.3, z]) });
    const shoulder = sheet([0, -0.05, 0], [0.1, 0, 0], [0, 0.1, 0], 20, 20),
      neck = (n: number) => sheet([0, -0.05, 0], [0, 0.1, 0], [0, 0, 0.1], n, n),
      wall = sheet([0.025, -0.04, 0.003], [0, 0.08, 0], [0, 0, 0.017], 8, 2);
    const body = join(shoulder, neck(20), far(shoulder), far(neck(41)));
    // a neck comes `by` towards its collar; 300 mm beside it two vertices of the skin come 5 mm through a band, which C5 allows
    const scene = (by: number) => {
      const pose = move(body, (p, v) => (body.part[v] === 1 ? [by, p[1], p[2]] : body.part[v] === 3 && Math.hypot(p[1] - 0.3, p[2] - 0.01) < 0.002 ? [0.03, p[1], p[2]] : p));
      return dressed({ bind: body, pose, dom: (v) => (body.part[v] % 2 ? 'neck01' : 'clavicle.L') }, [
        { id: 'collar', layer: 'mid', bind: wall, pose: wall.positions },
        { id: 'band', layer: 'mid', bind: far(wall), pose: far(wall).positions },
      ]);
    };
    const [through, beside] = [0.035, 0].map((by) => partWay(scene(by), 0, 0, 0.5, 1, 1));
    const [fits, without] = [through, beside].map(frames);
    expect(fits.map(failed)).toEqual(fits.map(() => []));
    expect(Math.max(...steps(through, fits))).toBeGreaterThan(DEFAULT_FIT_OPTIONS.motionStep.capM);
    expect(fits.map((f) => f.positions.band)).toEqual(without.map((f) => f.positions.band));
  });

  // Regression (fourth review of this step): reach to sit in 12 frames of e2e-03 with the joints turned failed G12 in one
  // frame. The fit of that pose alone fails too, and it was the only other way a frame tried
  it.each([
    ['before', [0, 0.2, 0.4, 0.6, 0.8, 1, 1], [5, 6], []],
    ['after', [1, 0.98, 0.7, 0.6, 0.4, 0.2, 0], [0, 1], [0]],
  ])('takes the way of the pose %s where the fit of its own pose fails too', (_, shares, alone, left) => {
    const d = partWay(collar(0.045), ...shares);
    const sys = buildDressedSystem(d);
    const fails = (fits: Solved[]) => fits.flatMap((f, i) => (failed(f).length ? [i] : []));
    expect(fails(d.poses.map((pose) => solveDressedPose(d, sys, pose)))).toEqual(alone);
    // the first frame has none before it
    expect(fails(frames(d))).toEqual(left);
  });
});

describe('skin through cloth', () => {
  it('is no crossing through the opening of a cuff, however deep behind it, and one through its wall', () => {
    const at = (through: boolean) => measurePose(cuff(through), 'pose').items.sleeve;
    // the drawn-back hand is on the inner side of the cuff's faces, which the older count takes for a contact
    expect(at(false).contactInside.vertices).toBeGreaterThan(0);
    expect(at(false).skinCrossing).toEqual({ pairs: 0, covered: 0, regions: {}, which: [] });
    expect(at(true).skinCrossing.pairs).toBeGreaterThan(0);
    expect(Object.keys(at(true).skinCrossing.regions)).toContain('wrist.L');
  });

  // Regression (second review of this step): skin covered at all three corners was in neither count, and no document said so
  it('counts skin that the garment covers at all three corners beside it, and no check takes that for a defect', () => {
    const d = spike();
    const under = new Set(d.items.shirt.cover);
    const all = crossingTriangles(new MeshBvh(toMesh(d.body.tris, d.body.positions.pose)), new MeshBvh(toMesh(d.items.shirt.tris, d.items.shirt.positions.pose)));
    const covered = all.filter(([t]) => d.body.tris[t].every((v) => under.has(v)));
    expect(covered.length).toBeGreaterThan(0);
    const r = heights(d);
    expect(r.before.items.shirt.skinCrossing).toMatchObject({ pairs: all.length - covered.length, covered: covered.length });
    expect(garmentQc(r).find((q) => q.id === 'G12')).toMatchObject({ status: 'pass', measured: expect.stringContaining(`covered skin, for information: shirt ${covered.length} → `) });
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
