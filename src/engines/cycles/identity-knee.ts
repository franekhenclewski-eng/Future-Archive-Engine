/**
 * The front of an identity's bent knee, read from its asset (model.glb): what the character kneels on, with the suit and
 * the hard knee guard over it. The locomotion plan puts the knee joint as high as this outline needs (gait/body.ts).
 *
 * The leg is taken in the asset's reference pose P0 (the joint nodes as stored), where the shin hangs straight down and
 * the knee faces forwards, and the thigh is bent back over the knee as in a kneel: a point of the suit that belongs to
 * both bones moves with both (linear skinning, as the runtime draws it).
 */
import { characterSystem } from '../character/index.js';

export type V = [number, number, number];
/** column-major 4 × 4 */
type M = number[];

/** How far the knee is bent in a kneel (degrees): the plan's kneels bend the five measured bodies by 125 to 134. */
const FLEXION = 130;
/** The tilts of the shin the outline is taken for: how far the ankle is over the knee (degrees; the kneels have 11 to 14). */
const TILT = { from: -10, to: 50, step: 3 };

const mul = (a: M, b: M): M => Array.from({ length: 16 }, (_, k) => [0, 1, 2, 3].reduce((s, i) => s + a[i * 4 + (k % 4)] * b[Math.floor(k / 4) * 4 + i], 0));
const at = (m: M, p: V): V => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]) as V;
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (a: V): V => a.map((x) => x / Math.hypot(...a)) as V;

/* eslint-disable @typescript-eslint/no-explicit-any */
function local(n: any): M {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [a, b, c] = n.scale ?? [1, 1, 1];
  const t = n.translation ?? [0, 0, 0];
  return [
    ...[1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0].map((v) => v * a),
    ...[2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0].map((v) => v * b),
    ...[2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0].map((v) => v * c),
    ...[t[0], t[1], t[2], 1],
  ];
}

/** An accessor's elements as arrays of numbers (normalized integers as fractions). */
export function elements(g: any, bin: Uint8Array, index: number): number[][] {
  const a = g.accessors[index];
  const view = g.bufferViews[a.bufferView];
  const comps = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type as string];
  const size = { 5121: 1, 5123: 2, 5126: 4 }[a.componentType as number];
  if (!comps || !size || a.sparse) throw new Error(`accessor ${index}: ${a.type} of component type ${a.componentType} is not read`);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const base = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const stride = view.byteStride ?? size * comps;
  const get = (o: number) => (size === 4 ? dv.getFloat32(o, true) : size === 2 ? dv.getUint16(o, true) : dv.getUint8(o));
  const unitOf = a.normalized ? (size === 2 ? 65535 : 255) : 1;
  return Array.from({ length: a.count }, (_, i) => Array.from({ length: comps }, (_c, c) => get(base + i * stride + c * size) / unitOf));
}

/** The document and the binary part of a model.glb. */
export function readGlb(file: string, bytes: Uint8Array): { g: any; bin: Uint8Array } {
  const { json, bin, findings } = characterSystem.gltfImport.parseGlb(file, bytes);
  if (!json || !bin) throw new Error(`${file}: ${findings.find((f) => f.severity === 'error')?.message ?? 'no geometry'}`);
  return { g: JSON.parse(json), bin };
}

/**
 * The outline of the bent knee, both sides together: [up along the shin, forward] of the knee joint (m), the points that
 * touch the floor first for some tilt of the shin.
 */
export function identityKnee(file: string, bytes: Uint8Array): Array<[number, number]> {
  const { g, bin } = readGlb(file, bytes);
  const world: M[] = [];
  const parent: number[] = [];
  const place = (i: number, m: M, p: number) => {
    world[i] = mul(m, local(g.nodes[i]));
    parent[i] = p;
    for (const c of g.nodes[i].children ?? []) place(c, world[i], i);
  };
  for (const r of g.scenes[g.scene ?? 0].nodes) place(r, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], -1);
  const joint = (name: string): number => {
    const i = g.nodes.findIndex((n: any) => n.name === name);
    if (i < 0) throw new Error(`${file}: no bone ${name}`);
    return i;
  };
  const points: Array<[number, number]> = [];
  for (const side of ['L', 'R']) {
    const [thigh, shin, foot] = ['upperleg01', 'lowerleg01', 'foot'].map((n) => joint(`${n}.${side}`));
    const under = (i: number, top: number): boolean => i === top || (i >= 0 && under(parent[i], top));
    const part = new Map<number, 'thigh' | 'shin' | 'foot' | null>();
    const partOf = (i: number) => part.get(i) ?? part.set(i, under(i, foot) ? 'foot' : under(i, shin) ? 'shin' : under(i, thigh) ? 'thigh' : null).get(i)!;
    const head = (i: number): V => [world[i][12], world[i][13], world[i][14]];
    const knee = head(shin);
    // the shin's own frame: up to the knee, forwards, sideways
    const up = unit(sub(knee, head(foot)));
    const fwd = unit(sub([0, 0, 1], up.map((x) => x * up[2]) as V));
    const bend = (FLEXION * Math.PI) / 180;
    /** a point in the shin's sagittal plane, bent over the knee with the thigh or standing still with the shin */
    const flat = (p: V, bent: boolean): [number, number] => {
      const d = sub(p, knee);
      const [y, z] = [dot(d, up), dot(d, fwd)];
      return bent ? [y * Math.cos(bend) + z * Math.sin(bend), z * Math.cos(bend) - y * Math.sin(bend)] : [y, z];
    };
    g.nodes.forEach((n: any, i: number) => {
      if (n.mesh === undefined || !world[i]) return;
      const skin = n.skin === undefined ? null : g.skins[n.skin];
      if (!skin && partOf(i) !== 'shin') return;
      const inverse: M[] = skin ? elements(g, bin, skin.inverseBindMatrices) : [];
      const bones: Array<{ m: M; part: ReturnType<typeof partOf> }> = skin ? skin.joints.map((j: number, k: number) => ({ m: mul(world[j], inverse[k]), part: partOf(j) })) : [];
      for (const prim of g.meshes[n.mesh].primitives) {
        const pos = elements(g, bin, prim.attributes.POSITION) as V[];
        if (!skin) {
          points.push(...pos.map((p) => flat(at(world[i], p), false)));
          continue;
        }
        const js = elements(g, bin, prim.attributes.JOINTS_0);
        const ws = elements(g, bin, prim.attributes.WEIGHTS_0);
        pos.forEach((p, v) => {
          // (a vertex of the leg between the hip and the ankle: the trousers and what is sewn on them)
          if (js[v].some((j, c) => ws[v][c] > 0 && bones[j].part !== 'thigh' && bones[j].part !== 'shin')) return;
          const total = ws[v].reduce((a, b) => a + b, 0);
          const q: [number, number] = [0, 0];
          js[v].forEach((j, c) => {
            if (ws[v][c] <= 0) return;
            const [y, z] = flat(at(bones[j].m, p), bones[j].part === 'thigh');
            q[0] += (ws[v][c] / total) * y;
            q[1] += (ws[v][c] / total) * z;
          });
          points.push(q);
        });
      }
    });
  }
  const outline = new Map<string, [number, number]>();
  for (let deg = TILT.from; deg <= TILT.to; deg += TILT.step) {
    const [sin, cos] = [Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180)];
    let low = points[0];
    for (const p of points) if (p[0] * sin + p[1] * cos > low[0] * sin + low[1] * cos) low = p;
    const rounded = low.map((v) => Math.round(v * 1e5) / 1e5 + 0) as [number, number];
    outline.set(rounded.join(), rounded);
  }
  return [...outline.values()];
}
