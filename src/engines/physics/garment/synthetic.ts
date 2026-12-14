/**
 * A small dressed body made of tubes, with known defects in a known place: the reference case of the garment engine
 * for tests and documentation (no character, no asset, no licence). Same schema as a dressed export (dressed.ts), so
 * everything that runs on a character runs on it.
 *
 * - torso: a closed tube, radius 15 cm, from z = 0.9 m to 1.5 m (pelvis below 1.2 m, chest above);
 * - arm: a closed tube, radius 4.5 cm, beside the torso (`armGapM` of room between them);
 * - shirt (mid layer): an open tube 4 mm off the torso, coarser than the skin;
 * - jacket (outer layer, over the shirt): an open tube 9 mm off the torso.
 *
 * Poses: `bind` and `still` (identical: nothing to correct), `bulge` (the torso swells by `bulgeM` in a patch at the
 * front, through the shirt, and the shirt is pushed `layerPushM` out through the jacket in a patch at the back) and
 * `squeeze` (the arm moves towards the torso until `squeezeGapM` of room is left: less than the shirt needs).
 */
import { DRESSED_SCHEMA, parseDressed, type DressedPoses } from './dressed.js';

export interface SyntheticOptions {
  /** with the jacket over the shirt (default true) */
  layers?: boolean;
  /** with the arm beside the torso (default true) */
  arm?: boolean;
  bulgeM?: number;
  layerPushM?: number;
  armGapM?: number;
  squeezeGapM?: number;
  /** rings and segments of the shirt (default 16 × 32) */
  shirt?: { rings: number; segments: number };
}

interface Tube {
  positions: number[];
  tris: number[][];
  /** per vertex: angle and height */
  theta: number[];
  z: number[];
}

function tube(cx: number, cy: number, radius: (theta: number, z: number) => number, z0: number, z1: number, rings: number, segments: number, closed: boolean, phase = 0): Tube {
  const positions: number[] = [];
  const tris: number[][] = [];
  const theta: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i <= rings; i++) {
    const z = z0 + ((z1 - z0) * i) / rings;
    for (let j = 0; j < segments; j++) {
      const t = phase + (2 * Math.PI * j) / segments;
      const r = radius(t, z);
      positions.push(cx + r * Math.cos(t), cy + r * Math.sin(t), z);
      theta.push(t);
      zs.push(z);
    }
  }
  const at = (i: number, j: number) => i * segments + (j % segments);
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segments; j++) {
      tris.push([at(i, j), at(i, j + 1), at(i + 1, j)]);
      tris.push([at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)]);
    }
  if (closed) {
    const bottom = positions.length / 3;
    positions.push(cx, cy, z0);
    theta.push(0);
    zs.push(z0);
    const top = bottom + 1;
    positions.push(cx, cy, z1);
    theta.push(0);
    zs.push(z1);
    for (let j = 0; j < segments; j++) {
      tris.push([bottom, at(0, j + 1), at(0, j)]);
      tris.push([top, at(rings, j), at(rings, j + 1)]);
    }
  }
  return { positions, tris, theta, z: zs };
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** a smooth bump of height 1 around (theta0, z0) */
const bump = (theta: number, z: number, theta0: number, z0: number, sTheta: number, sZ: number) => Math.exp(-0.5 * ((wrap(theta - theta0) / sTheta) ** 2 + ((z - z0) / sZ) ** 2));

export const SYNTHETIC = { torsoRadiusM: 0.15, armRadiusM: 0.045, shirtOffsetM: 0.004, jacketOffsetM: 0.009, frontTheta: -Math.PI / 2, backTheta: Math.PI / 2, bulgeZ: 1.2 } as const;

export function syntheticDressed(o: SyntheticOptions = {}): DressedPoses {
  const layers = o.layers ?? true;
  const arm = o.arm ?? true;
  const bulge = o.bulgeM ?? 0.008;
  const push = o.layerPushM ?? 0.008;
  const gap = o.armGapM ?? 0.03;
  const squeeze = o.squeezeGapM ?? 0.003;
  const S = SYNTHETIC;
  const R = S.torsoRadiusM;
  const swell = (t: number, z: number) => bump(t, z, S.frontTheta, S.bulgeZ, 0.5, 0.08);
  const pushed = (t: number, z: number) => bump(t, z, S.backTheta, S.bulgeZ, 0.5, 0.08);

  // body: torso, then arm
  const torso = (b: number) => tube(0, 0, (t, z) => R + b * swell(t, z), 0.9, 1.5, 32, 64, true);
  const armX = (g: number) => R + g + S.armRadiusM;
  const armAt = (g: number) => tube(armX(g), 0, () => S.armRadiusM, 0.9, 1.45, 24, 24, true);
  const body = (b: number, g: number) => {
    const T = torso(b);
    if (!arm) return { positions: T.positions, tris: T.tris, nTorso: T.positions.length / 3, z: T.z };
    const A = armAt(g);
    const n = T.positions.length / 3;
    return { positions: [...T.positions, ...A.positions], tris: [...T.tris, ...A.tris.map((t) => t.map((v) => v + n))], nTorso: n, z: [...T.z, ...A.z] };
  };
  const B0 = body(0, gap);
  const nb = B0.positions.length / 3;
  const dom = Array.from({ length: nb }, (_, v) => (v < B0.nTorso ? (B0.z[v] > 1.2 ? 'spine02' : 'spine05') : 'upperarm02.L'));

  const sh = o.shirt ?? { rings: 16, segments: 32 };
  const shirt = (p: number) => tube(0, 0, (t, z) => R + S.shirtOffsetM + p * pushed(t, z), 0.95, 1.45, sh.rings, sh.segments, false);
  const jacket = () => tube(0, 0, () => R + S.jacketOffsetM, 1.0, 1.4, 14, 32, false, Math.PI / 32);
  const S0 = shirt(0);
  const J0 = jacket();
  const lateral = 0.002;
  const coverOf = (z0: number, z1: number) => Array.from({ length: B0.nTorso }, (_, v) => v).filter((v) => v < B0.nTorso - 2 && B0.z[v] >= z0 - lateral && B0.z[v] <= z1 + lateral);

  const round = (a: number[]) => a.map((v) => Math.round(v * 1e5) / 1e5);
  const poses = ['bind', 'still', 'bulge', 'squeeze'];
  const bodyPose: Record<string, number[]> = { bind: round(B0.positions), still: round(B0.positions), bulge: round(body(bulge, gap).positions), squeeze: round(body(0, squeeze).positions) };
  const shirtPose: Record<string, number[]> = { bind: round(S0.positions), still: round(S0.positions), bulge: round(shirt(layers ? push : 0).positions), squeeze: round(S0.positions) };
  const jacketPose: Record<string, number[]> = { bind: round(J0.positions), still: round(J0.positions), bulge: round(J0.positions), squeeze: round(J0.positions) };

  const items: Record<string, unknown> = {
    shirt: { kind: 'garment', layer: 'mid', clearance: S.shirtOffsetM, under: [], covers: [], cover: coverOf(0.95, 1.45), coverItems: {}, tris: S0.tris, positions: shirtPose },
  };
  if (layers)
    items.jacket = {
      kind: 'garment',
      layer: 'outer',
      clearance: S.jacketOffsetM,
      under: ['shirt'],
      covers: ['shirt'],
      cover: coverOf(1.0, 1.4),
      coverItems: { shirt: Array.from({ length: S0.positions.length / 3 }, (_, v) => v).filter((v) => S0.z[v] >= 1.0 - lateral && S0.z[v] <= 1.4 + lateral) },
      tris: J0.tris,
      positions: jacketPose,
    };
  return parseDressed({
    schema: DRESSED_SCHEMA,
    appearance: `synthetic-tubes${layers ? '-layers' : ''}${arm ? '-arm' : ''}`,
    appearanceVersion: null,
    units: 'm',
    poses,
    pokeTolerance: 0.002,
    coverLateral: lateral,
    body: { tris: B0.tris, dom, visible: Array.from({ length: nb }, () => true), positions: bodyPose },
    items,
    equipment: {},
    sockets: {},
  });
}
