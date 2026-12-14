/**
 * Shared fixture of the skin-contact tests (3.0.0 and 4.0.0): two open tubes around the thighs of the MakeHuman fixture
 * skeleton, each fully weighted to its upperleg01 bone, plus one small head triangle; `legsIn(deg)` turns both legs
 * inward about the hips so the tubes press into each other by a growing depth, as the inner thighs do while walking.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DeformationBody } from '../src/engines/deformation/index.js';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'motion', 'makehuman-rig.json');
const rig = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { bones: string[]; parents: number[]; rest: number[] };
const bi = (b: string): number => rig.bones.indexOf(b);
const headOf = (M: ArrayLike<number>, b: number): [number, number, number] => [M[b * 16 + 3], M[b * 16 + 7], M[b * 16 + 11]];

/** Open tubes of radius r around upperleg01 → lowerleg01 of both legs, plus one small head triangle. */
export function thighBody(r = 0.1, rings = 14, around = 24): DeformationBody {
  const bind: number[] = [];
  const faces: number[][] = [];
  const labels: string[] = [];
  const index: number[] = [];
  for (const side of ['L', 'R']) {
    const b = bi(`upperleg01.${side}`);
    const h = headOf(rig.rest, b),
      k = headOf(rig.rest, bi(`lowerleg01.${side}`));
    const u = [k[0] - h[0], k[1] - h[1], k[2] - h[2]];
    const len = Math.hypot(u[0], u[1], u[2]);
    const a = [u[0] / len, u[1] / len, u[2] / len];
    // e1 ⟂ axis (from world Y), e2 = a × e1
    const y = [0, 1, 0];
    const d = y[0] * a[0] + y[1] * a[1] + y[2] * a[2];
    const e1n = [y[0] - d * a[0], y[1] - d * a[1], y[2] - d * a[2]];
    const l1 = Math.hypot(e1n[0], e1n[1], e1n[2]);
    const e1 = e1n.map((x) => x / l1);
    const e2 = [a[1] * e1[2] - a[2] * e1[1], a[2] * e1[0] - a[0] * e1[2], a[0] * e1[1] - a[1] * e1[0]];
    const v0 = bind.length / 3;
    for (let i = 0; i < rings; i++) {
      const t = 0.08 + (0.84 * i) / (rings - 1);
      for (let j = 0; j < around; j++) {
        const th = (2 * Math.PI * j) / around;
        const c = Math.cos(th) * r,
          s = Math.sin(th) * r;
        bind.push(h[0] + u[0] * t + e1[0] * c + e2[0] * s, h[1] + u[1] * t + e1[1] * c + e2[1] * s, h[2] + u[2] * t + e1[2] * c + e2[2] * s);
        labels.push(`upperleg01.${side}`);
        index.push(b);
      }
    }
    for (let i = 0; i < rings - 1; i++)
      for (let j = 0; j < around; j++) {
        const p = v0 + i * around + j,
          q = v0 + i * around + ((j + 1) % around);
        faces.push([p, q, q + around, p + around]);
      }
  }
  // one head triangle: never a tester, its correction is the head region's
  const hd = headOf(rig.rest, bi('head'));
  const v = bind.length / 3;
  bind.push(hd[0], hd[1], hd[2], hd[0] + 0.01, hd[1], hd[2], hd[0], hd[1], hd[2] + 0.01);
  faces.push([v, v + 1, v + 2]);
  labels.push('head', 'head', 'head');
  index.push(bi('head'), bi('head'), bi('head'));
  return {
    rig: { bones: rig.bones, parents: rig.parents, rest: Float64Array.from(rig.rest) },
    weights: { stride: 1, index: Int32Array.from(index), value: new Float64Array(index.length).fill(1) },
    bind: Float64Array.from(bind),
    faces,
    labels,
  };
}

/** Bone matrices with both legs turned inward about their hips by `deg` (world, row-major). */
export function legsIn(deg: number): Float64Array {
  const M = Float64Array.from(rig.rest);
  for (const side of ['L', 'R'] as const) {
    const phi = ((side === 'L' ? 1 : -1) * deg * Math.PI) / 180;
    const c = Math.cos(phi),
      s = Math.sin(phi);
    // rotation about world Y through the hip: x' = x c + z s, z' = −x s + z c
    const R = [c, 0, s, 0, 1, 0, -s, 0, c];
    const h = headOf(rig.rest, bi(`upperleg01.${side}`));
    rig.bones.forEach((name, b) => {
      if (!new RegExp(`^(upperleg|lowerleg|foot|toe)[0-9a-z]*\\.${side}$`).test(name)) return;
      const o = b * 16;
      const old = Array.from(rig.rest.slice(o, o + 16));
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 3; col++) M[o + row * 4 + col] = R[row * 3] * old[col] + R[row * 3 + 1] * old[4 + col] + R[row * 3 + 2] * old[8 + col];
        const p = [old[3] - h[0], old[7] - h[1], old[11] - h[2]];
        M[o + row * 4 + 3] = h[row] + R[row * 3] * p[0] + R[row * 3 + 1] * p[1] + R[row * 3 + 2] * p[2];
      }
    });
  }
  return M;
}
