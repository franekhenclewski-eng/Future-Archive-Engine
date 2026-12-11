/**
 * A rigid part that rides on the body's surface (attachment reference frame `surface`): a box set on the skin and
 * the clothes at a point of the bind pose, carried into every pose by the frame of the skin triangle under it. It
 * gives a dressed export without equipment a part to test with (benchmarks, the combined layers + equipment case)
 * and is the reference implementation of the surface frame for parts that have no bone of their own.
 */
import type { DressedPoses } from './dressed.js';
import { toMesh } from './dressed.js';
import { MeshBvh } from './mesh.js';

type V3 = [number, number, number];

export interface SurfacePartSpec {
  id: string;
  /** a point near the body in the bind pose, m (the part is set on the nearest skin) */
  at: V3;
  /** width along the surface, height along the surface, depth off the surface, m */
  sizeM: V3;
  /** how far the part is pushed into what lies under it in the bind pose, m (0: resting on it) */
  sinkM?: number;
  /** clothes (default): the part rests on the outermost garment over that skin. skin: on the skin, under the clothes */
  on?: 'clothes' | 'skin';
}

const sub = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): V3 => [a[i] - b[j], a[i + 1] - b[j + 1], a[i + 2] - b[j + 2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** origin and axes of a triangle's frame: centroid, first edge, in-plane perpendicular, normal */
function triFrame(P: ArrayLike<number>, a: number, b: number, c: number): { o: V3; e1: V3; e2: V3; n: V3 } {
  const o: V3 = [(P[a * 3] + P[b * 3] + P[c * 3]) / 3, (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3, (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3];
  const e1 = unit(sub(P, b * 3, P, a * 3));
  const n = unit(cross(e1, sub(P, c * 3, P, a * 3)));
  return { o, e1, e2: cross(n, e1), n };
}

const BOX_TRIS: V3[] = [
  [0, 2, 1],
  [0, 3, 2],
  [4, 5, 6],
  [4, 6, 7],
  [0, 1, 5],
  [0, 5, 4],
  [1, 2, 6],
  [1, 6, 5],
  [2, 3, 7],
  [2, 7, 6],
  [3, 0, 4],
  [3, 4, 7],
];

/**
 * The export with a box part added to its equipment, in every pose. The part's seat normal is the skin normal under
 * it in the bind pose (stored as a socket named `surface:<id>`).
 */
export function withSurfacePart(d: DressedPoses, spec: SurfacePartSpec): DressedPoses {
  const bind = d.body.positions.bind;
  const body = new MeshBvh(toMesh(d.body.tris, bind));
  const hit = body.nearest(spec.at[0], spec.at[1], spec.at[2], 0.2);
  if (!hit) throw new Error(`surface part ${spec.id}: no skin within 20 cm of ${spec.at.join(', ')}`);
  const [a, b, c] = d.body.tris[hit.tri];
  const f0 = triFrame(bind, a, b, c);
  // the part rests on the highest surface over that point of the skin: the skin itself or a garment over it
  let top = 0;
  for (const it of spec.on === 'skin' ? [] : Object.values(d.items)) {
    const g = new MeshBvh(toMesh(it.tris, it.positions.bind));
    const probe: V3 = [f0.o[0] + f0.n[0] * 0.02, f0.o[1] + f0.n[1] * 0.02, f0.o[2] + f0.n[2] * 0.02];
    const h = g.nearest(probe[0], probe[1], probe[2], 0.03);
    if (h) top = Math.max(top, dot([h.point[0] - f0.o[0], h.point[1] - f0.o[1], h.point[2] - f0.o[2]], f0.n));
  }
  const base = top + 0.0005 - (spec.sinkM ?? 0);
  const [w, h, depth] = spec.sizeM;
  // local coordinates in the bind frame: (along e1, along e2, along n)
  const local: V3[] = [
    [-w / 2, -h / 2, base],
    [w / 2, -h / 2, base],
    [w / 2, h / 2, base],
    [-w / 2, h / 2, base],
    [-w / 2, -h / 2, base + depth],
    [w / 2, -h / 2, base + depth],
    [w / 2, h / 2, base + depth],
    [-w / 2, h / 2, base + depth],
  ];
  const positions: Record<string, number[]> = {};
  for (const pose of ['bind', ...d.poses.filter((p) => p !== 'bind')]) {
    const P = d.body.positions[pose];
    if (!P) continue;
    const f = triFrame(P, a, b, c);
    positions[pose] = local.flatMap((l) => [0, 1, 2].map((k) => f.o[k] + f.e1[k] * l[0] + f.e2[k] * l[1] + f.n[k] * l[2]));
  }
  const socket = `surface:${spec.id}`;
  return {
    ...d,
    equipment: { ...d.equipment, [spec.id]: { shape: 'box', bone: null, socket, surface: 'body', liftMm: null, tris: BOX_TRIS, positions } },
    sockets: { ...d.sockets, [socket]: { normal: f0.n } },
  };
}

/** An export whose poses are a sequence of frames blended between the given poses (`steps` frames per segment). */
export function blendedSequence(d: DressedPoses, through: string[], steps: number): DressedPoses {
  const names: string[] = [];
  const mix = (A: number[], B: number[], t: number) => A.map((v, i) => v + (B[i] - v) * t);
  const frames: Array<{ from: string; to: string; t: number }> = [];
  for (let s = 0; s + 1 < through.length; s++) for (let k = s ? 1 : 0; k <= steps; k++) frames.push({ from: through[s], to: through[s + 1], t: k / steps });
  const add = (positions: Record<string, number[]>) => {
    const out: Record<string, number[]> = { bind: positions.bind };
    frames.forEach((f, i) => (out[`f${String(i).padStart(2, '0')}`] = mix(positions[f.from], positions[f.to], f.t)));
    return out;
  };
  frames.forEach((_, i) => names.push(`f${String(i).padStart(2, '0')}`));
  return {
    ...d,
    poses: names,
    body: { ...d.body, positions: add(d.body.positions) },
    items: Object.fromEntries(Object.entries(d.items).map(([id, it]) => [id, { ...it, positions: add(it.positions) }])),
    equipment: Object.fromEntries(Object.entries(d.equipment).map(([id, e]) => [id, { ...e, positions: add(e.positions) }])),
  };
}
