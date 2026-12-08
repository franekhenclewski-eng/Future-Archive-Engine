/**
 * Read what physics needs from a generated body's GLB: the world position of every skeleton joint (bind pose)
 * and the volume of the body mesh. Uses the character engine's GLB container parser; reads only node transforms
 * and the body mesh's POSITION/indices accessors.
 */
import { characterSystem } from '../character/index.js';
import type { Vec3 } from './units.js';

type Mat4 = number[]; // column-major, glTF order

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}

function trs(n: { matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }): Mat4 {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx,
    2 * (x * y + z * w) * sx,
    2 * (x * z - y * w) * sx,
    0,
    2 * (x * y - z * w) * sy,
    (1 - 2 * (x * x + z * z)) * sy,
    2 * (y * z + x * w) * sy,
    0,
    2 * (x * z + y * w) * sz,
    2 * (y * z - x * w) * sz,
    (1 - 2 * (x * x + y * y)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ];
}

const apply = (m: Mat4, p: Vec3): Vec3 => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];

export interface BodySkeleton {
  /** joint name → world position of the joint (bone head), m, +Y up */
  joints: Record<string, Vec3>;
  /** enclosed volume of the body mesh, m³ (signed-volume sum; open seams make it approximate) */
  meshVolume?: number;
  meshName?: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function accessor(json: any, bin: Uint8Array, index: number): { count: number; comps: number; get: (i: number, c: number) => number } {
  const a = json.accessors[index];
  const bv = json.bufferViews[a.bufferView];
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type as string] ?? 0;
  if (!comps) throw new Error(`accessor ${index}: type ${a.type} not read`);
  const size = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 }[a.componentType as number];
  if (!size) throw new Error(`accessor ${index}: component type ${a.componentType} not read`);
  const stride = bv.byteStride ?? size * comps;
  const base = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const get = (i: number, c: number) => {
    const off = base + i * stride + c * size;
    switch (a.componentType) {
      case 5126:
        return dv.getFloat32(off, true);
      case 5125:
        return dv.getUint32(off, true);
      case 5123:
        return dv.getUint16(off, true);
      default:
        return dv.getUint8(off);
    }
  };
  return { count: a.count, comps, get };
}

/** joints of the first skin, and the volume of the mesh named `meshName` (default: the largest skinned mesh) */
export function readBodySkeleton(file: string, bytes: Uint8Array, meshName?: string): BodySkeleton {
  const { json, bin, findings } = characterSystem.gltfImport.parseGlb(file, bytes);
  const err = findings.find((f) => f.severity === 'error');
  if (err || !json) throw new Error(`${file}: ${err?.message ?? 'no JSON chunk'}`);
  const g = JSON.parse(json);
  if (!g.skins?.length) throw new Error(`${file}: no skin (skeleton) in the file`);
  const world = new Map<number, Mat4>();
  const visit = (i: number, parent: Mat4) => {
    const m = mul(parent, trs(g.nodes[i]));
    world.set(i, m);
    for (const c of g.nodes[i].children ?? []) visit(c, m);
  };
  for (const r of g.scenes[g.scene ?? 0].nodes) visit(r, IDENTITY);
  const joints: Record<string, Vec3> = {};
  for (const j of g.skins[0].joints as number[]) {
    const m = world.get(j);
    if (m) joints[g.nodes[j].name] = [m[12], m[13], m[14]];
  }
  let meshVolume: number | undefined;
  let found: string | undefined;
  if (bin) {
    // the named mesh, else the skinned mesh with the most vertices (the body, not its eyes or brows)
    const verts = (n: any) => g.meshes[n.mesh].primitives.reduce((s: number, p: any) => s + (g.accessors[p.attributes.POSITION]?.count ?? 0), 0);
    const candidates = g.nodes
      .map((n: any, i: number) => ({ n, i }))
      .filter(({ n }: any) => n.mesh !== undefined && (meshName ? g.meshes[n.mesh].name === meshName || n.name === meshName : n.skin !== undefined));
    candidates.sort((a: any, b: any) => verts(b.n) - verts(a.n));
    const nodeIdx = candidates.length ? candidates[0].i : -1;
    if (nodeIdx >= 0) {
      const node = g.nodes[nodeIdx];
      found = g.meshes[node.mesh].name ?? node.name;
      // skinned meshes are drawn in the skeleton's space, not the node's (glTF 2.0 §3.7.3.3): bind pose = POSITION
      const m = node.skin !== undefined ? IDENTITY : (world.get(nodeIdx) ?? IDENTITY);
      let vol = 0;
      for (const prim of g.meshes[node.mesh].primitives) {
        if (prim.indices === undefined || (prim.mode ?? 4) !== 4) continue;
        const pos = accessor(g, bin, prim.attributes.POSITION);
        const idx = accessor(g, bin, prim.indices);
        const P = (i: number): Vec3 => apply(m, [pos.get(i, 0), pos.get(i, 1), pos.get(i, 2)]);
        for (let t = 0; t + 2 < idx.count; t += 3) {
          const a = P(idx.get(t, 0));
          const b = P(idx.get(t + 1, 0));
          const c = P(idx.get(t + 2, 0));
          vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
        }
      }
      meshVolume = Math.abs(vol);
    }
  }
  return { joints, meshVolume, meshName: found };
}
