/**
 * Fixture of the head safe-boundary tests: a forearm pressed into the head. Open tubes on the MakeHuman fixture
 * skeleton: the head (a vertical tube around the head bone, fully weighted to `head`), a forearm (a front-to-back
 * tube beside it, fully weighted to `lowerarm01.L`) and, far below, a short pelvis ring (`spine05`) that only lets
 * `tension-relax` run in a stack. In the bind pose they are `GAP` apart; `forearmIn(mm)` moves the
 * forearm bone towards the head so the tubes overlap by that many millimetres, well inside every skin-contact version's
 * reach and depth window. Unlike the thigh fixture's head triangle, the head here is within contact reach of a moving
 * partner, so a corrective that let head vertices move would move them.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DeformationBody } from '../src/engines/deformation/index.js';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'motion', 'makehuman-rig.json');
const rig = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { bones: string[]; parents: number[]; rest: number[] };
const bi = (b: string): number => rig.bones.indexOf(b);

/** radii of the head and forearm tubes and their gap in the bind pose, m */
export const HEAD_R = 0.08;
export const FOREARM_R = 0.04;
export const GAP = 0.01;

type V3 = [number, number, number];

/** An open tube around `axis` (unit) from `start`, radius r, with outward-facing quads (as the thigh fixture's). */
function tube(bind: number[], faces: number[][], start: V3, axis: V3, length: number, r: number, rings: number, around: number): number {
  const ref: V3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  const d = ref[0] * axis[0] + ref[1] * axis[1] + ref[2] * axis[2];
  const e1n = [ref[0] - d * axis[0], ref[1] - d * axis[1], ref[2] - d * axis[2]];
  const l1 = Math.hypot(e1n[0], e1n[1], e1n[2]);
  const e1 = e1n.map((x) => x / l1);
  const e2 = [axis[1] * e1[2] - axis[2] * e1[1], axis[2] * e1[0] - axis[0] * e1[2], axis[0] * e1[1] - axis[1] * e1[0]];
  const v0 = bind.length / 3;
  for (let i = 0; i < rings; i++) {
    const t = (length * i) / (rings - 1);
    for (let j = 0; j < around; j++) {
      const th = (2 * Math.PI * j) / around;
      const c = Math.cos(th) * r,
        s = Math.sin(th) * r;
      for (let k = 0; k < 3; k++) bind.push(start[k] + axis[k] * t + e1[k] * c + e2[k] * s);
    }
  }
  for (let i = 0; i < rings - 1; i++)
    for (let j = 0; j < around; j++) {
      const p = v0 + i * around + j,
        q = v0 + i * around + ((j + 1) % around);
      faces.push([p, q, q + around, p + around]);
    }
  return rings * around;
}

/** The head tube (z up, centred on the head bone) and the forearm tube beside it on +x, GAP apart. */
export function headForearmBody(): DeformationBody {
  const bind: number[] = [];
  const faces: number[][] = [];
  const labels: string[] = [];
  const index: number[] = [];
  const h = bi('head');
  const hx = rig.rest[h * 16 + 3],
    hy = rig.rest[h * 16 + 7],
    hz = rig.rest[h * 16 + 11];
  const nh = tube(bind, faces, [hx, hy, hz], [0, 0, 1], 0.2, HEAD_R, 11, 32);
  for (let i = 0; i < nh; i++) {
    labels.push('head');
    index.push(h);
  }
  const f = bi('lowerarm01.L');
  const nf = tube(bind, faces, [hx + HEAD_R + FOREARM_R + GAP, hy - 0.12, hz + 0.1], [0, 1, 0], 0.24, FOREARM_R, 13, 20);
  for (let i = 0; i < nf; i++) {
    labels.push('lowerarm01.L');
    index.push(f);
  }
  // a short pelvis ring far below, so tension-relax (spine05, pelvis, upperleg01, root) can run in a stack
  const p = bi('spine05');
  const np = tube(bind, faces, [rig.rest[p * 16 + 3], rig.rest[p * 16 + 7], rig.rest[p * 16 + 11]], [0, 0, 1], 0.1, 0.14, 4, 16);
  for (let i = 0; i < np; i++) {
    labels.push('spine05');
    index.push(p);
  }
  return {
    rig: { bones: rig.bones, parents: rig.parents, rest: Float64Array.from(rig.rest) },
    weights: { stride: 1, index: Int32Array.from(index), value: new Float64Array(index.length).fill(1) },
    bind: Float64Array.from(bind),
    faces,
    labels,
  };
}

/** Bone matrices with the forearm moved towards the head so the tubes overlap by `pressMm` (0: just touching). */
export function forearmIn(pressMm: number): Float64Array {
  const M = Float64Array.from(rig.rest);
  M[bi('lowerarm01.L') * 16 + 3] -= GAP + pressMm / 1000;
  return M;
}

/** rings of the neck tube below and above its head boundary (2 cm apart), for `neckForearmBody` */
export const NECK_TORSO_RINGS = 6;
export const NECK_HEAD_RINGS = 6;
const NECK_RING = 0.02;

/**
 * A connected neck: one vertical tube of HEAD_R whose lower NECK_TORSO_RINGS rings are weighted to `spine01` (body part
 * `torso`) and whose upper NECK_HEAD_RINGS rings are weighted to `neck01` (body part `head`), so torso and head share
 * the edges between the last torso ring and the first head ring. The forearm of `headForearmBody` lies beside it, GAP
 * apart, moved by `forearmIn` as there. `at: 'torso'`: the forearm axis is 3.5 cm below the last torso ring, so at 5
 * and 10 mm of overlap it intersects only triangles whose three vertices are torso (the nearest pair triangle is one
 * ring below the head boundary), and a need on them reaches the first head ring only through the 3-ring spread of
 * skin-contact 2.x. `at: 'head'`: the forearm axis is 4 cm above the first head ring, so it intersects only triangles
 * whose three vertices are head, and a need on them would reach the torso only through the spread.
 */
export function neckForearmBody(at: 'torso' | 'head'): DeformationBody {
  const bind: number[] = [];
  const faces: number[][] = [];
  const labels: string[] = [];
  const index: number[] = [];
  const h = bi('head');
  const hx = rig.rest[h * 16 + 3],
    hy = rig.rest[h * 16 + 7],
    hz = rig.rest[h * 16 + 11];
  const rings = NECK_TORSO_RINGS + NECK_HEAD_RINGS;
  const z0 = hz - NECK_TORSO_RINGS * NECK_RING;
  const around = 32;
  tube(bind, faces, [hx, hy, z0], [0, 0, 1], (rings - 1) * NECK_RING, HEAD_R, rings, around);
  const torso = bi('spine01'),
    neck = bi('neck01');
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < around; j++) {
      const isHead = i >= NECK_TORSO_RINGS;
      labels.push(isHead ? 'neck01' : 'spine01');
      index.push(isHead ? neck : torso);
    }
  const zLastTorso = z0 + (NECK_TORSO_RINGS - 1) * NECK_RING,
    zFirstHead = z0 + NECK_TORSO_RINGS * NECK_RING;
  const zc = at === 'torso' ? zLastTorso - 0.035 : zFirstHead + 0.04;
  const f = bi('lowerarm01.L');
  const nf = tube(bind, faces, [hx + HEAD_R + FOREARM_R + GAP, hy - 0.12, zc], [0, 1, 0], 0.24, FOREARM_R, 13, 20);
  for (let i = 0; i < nf; i++) {
    labels.push('lowerarm01.L');
    index.push(f);
  }
  return {
    rig: { bones: rig.bones, parents: rig.parents, rest: Float64Array.from(rig.rest) },
    weights: { stride: 1, index: Int32Array.from(index), value: new Float64Array(index.length).fill(1) },
    bind: Float64Array.from(bind),
    faces,
    labels,
  };
}

/** Joints of the default corrective stack, and the radius of the ring of skin `withStackParts` puts there. */
const STACK_PARTS = [
  ['spine05', 0.14],
  ['upperarm01.R', 0.05],
  ['finger1-1.R', 0.01],
] as const;

/**
 * The same body with a ring of skin on every joint the default corrective stack works at and the body lacks (pelvis,
 * right shoulder, right thumb), each far from the head and the left forearm: the stack refuses a body on which one of its
 * correctives would do nothing. A ring is a short tube through the joint, half on the bone and half on its parent, so
 * turning the bone (`bendStackParts`) bends it.
 */
export function withStackParts(body: DeformationBody): DeformationBody {
  const bind = Array.from(body.bind);
  const faces = body.faces.map((f) => [...f]);
  const labels = [...body.labels];
  const index = Array.from(body.weights.index);
  for (const [bone, r] of STACK_PARTS) {
    if (labels.includes(bone)) continue;
    const b = bi(bone);
    const n = tube(bind, faces, [rig.rest[b * 16 + 3], rig.rest[b * 16 + 7], rig.rest[b * 16 + 11]], [0, 0, 1], r, r, 4, 16);
    for (let i = 0; i < n; i++) {
      labels.push(bone);
      index.push(i < n / 2 ? b : rig.parents[b]);
    }
  }
  return { ...body, weights: { stride: 1, index: Int32Array.from(index), value: new Float64Array(index.length).fill(1) }, bind: Float64Array.from(bind), faces, labels };
}

/** Turns the bones of `withStackParts`' rings by `deg` about their own heads (world x axis), in place. */
export function bendStackParts(M: Float64Array, deg: number): Float64Array {
  const c = Math.cos((deg * Math.PI) / 180),
    s = Math.sin((deg * Math.PI) / 180);
  for (const [bone] of STACK_PARTS) {
    const o = bi(bone) * 16;
    for (let k = 0; k < 3; k++) {
      const y = M[o + 4 + k],
        z = M[o + 8 + k];
      M[o + 4 + k] = c * y - s * z;
      M[o + 8 + k] = s * y + c * z;
    }
  }
  return M;
}

/** The forearm overlapping the trunk by `pressMm` (negative: apart), moved along its own axis by `slideMm`. */
export function forearmAt(pressMm: number, slideMm: number): Float64Array {
  const M = forearmIn(pressMm);
  M[bi('lowerarm01.L') * 16 + 7] += slideMm / 1000;
  return M;
}
