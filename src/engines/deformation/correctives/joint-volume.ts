/**
 * Joint volume corrective, version 1.0.0 (Stage III Part IV, D4/E1; global stage 4).
 *
 * Skinning changes the volume of the skin around a bent joint. Under DQS the raised shoulder loses 35–43 % of its
 * patch volume and the bent elbow gains 5–13 % (docs/deformation/SKINNING_BENCHMARK.md "Joint volume"). This corrective
 * restores part of that change, joint by joint in a fixed priority order: shoulder, elbow, wrist, fingers, knee.
 *
 * Per joint (and side):
 * - **Patch.** The polygon faces whose dominant bone is one of the joint's bones (the C10 dominant bone), measured as
 *   the signed volume of the patch triangles about the head of the joint's centre bone. This is the same measure as the
 *   skinning benchmark (`patchVolume`). It is unchanged by rigid motion of the patch.
 * - **Error.** e = V / V_bind − 1. A soft threshold keeps small changes: with `direction: 'loss'` (the default) the
 *   target error is e + gain · max(0, −e − deadband), so only a collapse beyond the deadband is restored; with `both`
 *   it is e − gain · sign(e) · max(0, |e| − deadband). Both are continuous in e and leave the bind pose unchanged.
 * - **Displacement.** Every vertex moves along its current vertex normal (area-weighted, of the input mesh) by
 *   w_v · d. Here w_v is the vertex's summed skin weight on the joint's bones, a smooth field with no seam at the
 *   patch border. The amount d is solved from the linearised volume, d = ΔV · k / (k² + ε²) with k = dV/dd. This is
 *   continuous and goes to zero where the volume does not respond. It is followed by `refine` secant steps on the exact
 *   volume, and a smooth clamp d_max · tanh(d / d_max).
 *
 * Every step is a continuous function of the input positions and bone matrices with a fixed number of iterations and
 * no decision, so the corrective is continuous in the pose. Joints are applied in order, each on the result of the
 * previous one. A joint whose bones are not in the rig is skipped and listed (`skipped`). It is a geometric
 * approximation of tissue volume about a joint, not a simulation; the patch measure is not an anatomical volume.
 *
 * Version 1.1.0 never moves the head. The skin of the neck carries some weight on the shoulder bones, so 1.0.0 pulls it
 * along when an arm is raised (up to 3.5 mm over the sixteen bodies). In 1.1.0 the weights fade to zero at the head part
 * over the last rings of the mesh before it (`fadeFromHead`), which leaves no step in the neck either. Far from the head,
 * and with any joint but the shoulder, both versions return the same bits.
 */
import type { MeshTopology } from '../topology.js';

export const JOINT_VOLUME_ID = 'joint-volume';
export const JOINT_VOLUME_VERSION = '1.0.0';
export const JOINT_VOLUME11_VERSION = '1.1.0';

/** mesh rings before the head part over which the weights of 1.1.0 fade to zero */
const HEAD_FADE_RINGS = 4;

/** Joint regions: the bones whose faces form the patch and the bone whose head is the volume's apex. */
export interface JointRegion {
  joint: string;
  bones: readonly string[];
  centre: string;
  sided: boolean;
}

/** The measured joints (skinning benchmark) and the finger digits, in the corrective's priority order. */
export const JOINT_REGIONS: readonly JointRegion[] = [
  { joint: 'shoulder', bones: ['clavicle', 'shoulder01', 'upperarm01'], centre: 'upperarm01', sided: true },
  { joint: 'elbow', bones: ['upperarm02', 'lowerarm01'], centre: 'lowerarm01', sided: true },
  { joint: 'wrist', bones: ['lowerarm02', 'wrist'], centre: 'wrist', sided: true },
  { joint: 'finger1', bones: ['finger1-1', 'finger1-2', 'finger1-3'], centre: 'finger1-2', sided: true },
  { joint: 'finger2', bones: ['metacarpal1', 'finger2-1', 'finger2-2', 'finger2-3'], centre: 'finger2-2', sided: true },
  { joint: 'finger3', bones: ['metacarpal2', 'finger3-1', 'finger3-2', 'finger3-3'], centre: 'finger3-2', sided: true },
  { joint: 'finger4', bones: ['metacarpal3', 'finger4-1', 'finger4-2', 'finger4-3'], centre: 'finger4-2', sided: true },
  { joint: 'finger5', bones: ['metacarpal4', 'finger5-1', 'finger5-2', 'finger5-3'], centre: 'finger5-2', sided: true },
  { joint: 'knee', bones: ['upperleg02', 'lowerleg01'], centre: 'lowerleg01', sided: true },
  { joint: 'spine', bones: ['spine01', 'spine02', 'spine03', 'spine04'], centre: 'spine03', sided: false },
  { joint: 'hip', bones: ['pelvis', 'upperleg01'], centre: 'upperleg01', sided: true },
  { joint: 'ankle', bones: ['lowerleg02', 'foot'], centre: 'foot', sided: true },
];

export interface JointVolumeOptions {
  /** joints corrected, in this order (names of JOINT_REGIONS; `fingers` stands for finger1…finger5) */
  joints: readonly string[];
  /** share of the volume change beyond the deadband that is restored (0…1) */
  gain: number;
  /** relative volume change left alone */
  deadband: number;
  /**
   * which changes are corrected: `loss` restores lost volume only (a collapsing joint); `both` also removes gains. The
   * bind pose is an A-pose, so a joint's patch in another rest-like pose (arms down) legitimately differs from bind:
   * forcing gains back to bind compresses skin that skinning left plausible (measured: C10 edge compression).
   */
  direction: 'loss' | 'both';
  /** smooth clamp of the normal displacement, metres */
  maxOffset: number;
  /** secant steps on the exact volume after the linear step */
  refine: number;
  /** regulariser of the linear step, m³ per m (below this response the displacement fades to 0) */
  eps: number;
}

export const DEFAULT_JOINT_VOLUME: JointVolumeOptions = {
  joints: ['shoulder', 'elbow', 'wrist', 'fingers', 'knee'],
  gain: 0.6,
  deadband: 0.03,
  direction: 'loss',
  maxOffset: 0.012,
  refine: 2,
  eps: 1e-6,
};

export interface JointPatchData {
  name: string;
  /** patch triangles (vertex indices, 3 each) */
  tris: Int32Array;
  centre: number;
  bindVolume: number;
  /** vertices with a nonzero weight on the joint's bones, and those weights */
  vertices: Int32Array;
  weights: Float64Array;
}

export interface JointVolumeBody {
  faces: readonly (readonly number[])[];
  /** rig bone index of each polygon face's dominant bone */
  faceBone: Int32Array;
  bones: readonly string[];
  rest: ArrayLike<number>;
  bind: ArrayLike<number>;
  weights: { stride: number; index: Int32Array; value: Float64Array };
}

/** Signed volume of a patch about a point. */
export function volumeAbout(X: ArrayLike<number>, tris: Int32Array, px: number, py: number, pz: number): number {
  let v = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3,
      b = tris[t + 1] * 3,
      c = tris[t + 2] * 3;
    const ax = X[a] - px,
      ay = X[a + 1] - py,
      az = X[a + 2] - pz;
    const bx = X[b] - px,
      by = X[b + 1] - py,
      bz = X[b + 2] - pz;
    const cx = X[c] - px,
      cy = X[c + 1] - py,
      cz = X[c + 2] - pz;
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

const headOf = (M: ArrayLike<number>, b: number): [number, number, number] => [M[b * 16 + 3], M[b * 16 + 7], M[b * 16 + 11]];

/** The patches of the given joints on a body (both sides of sided joints), in the order given; missing joints are listed. */
export function jointPatchData(body: JointVolumeBody, joints: readonly string[]): { patches: JointPatchData[]; skipped: string[] } {
  const index = new Map(body.bones.map((n, i) => [n, i] as [string, number]));
  const names = joints.flatMap((j) => (j === 'fingers' ? ['finger1', 'finger2', 'finger3', 'finger4', 'finger5'] : [j]));
  const patches: JointPatchData[] = [];
  const skipped: string[] = [];
  const nv = body.bind.length / 3;
  for (const name of names) {
    const region = JOINT_REGIONS.find((r) => r.joint === name);
    if (!region) throw new Error(`joint-volume: unknown joint "${name}" (${JOINT_REGIONS.map((r) => r.joint).join(', ')}, fingers)`);
    for (const side of region.sided ? ['.L', '.R'] : ['']) {
      const boneIdx = new Set(region.bones.map((b) => index.get(b + side)).filter((i): i is number => i !== undefined));
      const centre = index.get(region.centre + side);
      if (centre === undefined || !boneIdx.size) {
        skipped.push(`${name}${side}: bones not in the rig`);
        continue;
      }
      const tris: number[] = [];
      body.faces.forEach((f, k) => {
        if (!boneIdx.has(body.faceBone[k])) return;
        for (let i = 1; i < f.length - 1; i++) tris.push(f[0], f[i], f[i + 1]);
      });
      const w = new Float64Array(nv);
      const { stride, index: wi, value: wv } = body.weights;
      for (let v = 0; v < nv; v++) for (let k = 0; k < stride; k++) if (boneIdx.has(wi[v * stride + k])) w[v] += wv[v * stride + k];
      const vertices: number[] = [];
      const weights: number[] = [];
      for (let v = 0; v < nv; v++)
        if (w[v] > 0) {
          vertices.push(v);
          weights.push(Math.min(1, w[v]));
        }
      if (!tris.length || !vertices.length) {
        skipped.push(`${name}${side}: no faces or weights`);
        continue;
      }
      const T = Int32Array.from(tris);
      const [px, py, pz] = headOf(body.rest, centre);
      patches.push({ name: name + side, tris: T, centre, bindVolume: volumeAbout(body.bind, T, px, py, pz), vertices: Int32Array.from(vertices), weights: Float64Array.from(weights) });
    }
  }
  return { patches, skipped };
}

/** The patches with their weights faded to zero at the vertices marked in `head` (1.1.0). */
export function fadeFromHead(patches: readonly JointPatchData[], topo: MeshTopology, head: ArrayLike<number>): JointPatchData[] {
  const ring = new Int32Array(topo.vertexCount).fill(HEAD_FADE_RINGS);
  let front: number[] = [];
  for (let v = 0; v < ring.length; v++)
    if (head[v]) {
      ring[v] = 0;
      front.push(v);
    }
  for (let r = 1; r < HEAD_FADE_RINGS; r++) {
    const next: number[] = [];
    for (const v of front)
      for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
        const u = topo.adj[k];
        if (ring[u] <= r) continue;
        ring[u] = r;
        next.push(u);
      }
    front = next;
  }
  return patches.map((p) => {
    const keep = Array.from(p.vertices.keys()).filter((k) => ring[p.vertices[k]] > 0);
    const faded = (k: number): number => {
      const x = ring[p.vertices[k]] / HEAD_FADE_RINGS;
      return p.weights[k] * x * x * (3 - 2 * x);
    };
    return { ...p, vertices: Int32Array.from(keep, (k) => p.vertices[k]), weights: Float64Array.from(keep, faded) };
  });
}

/** Area-weighted vertex normals (unit; zero where a vertex has no area). */
export function vertexNormals(X: ArrayLike<number>, tris: Int32Array, nv: number): Float64Array {
  const N = new Float64Array(nv * 3);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3,
      b = tris[t + 1] * 3,
      c = tris[t + 2] * 3;
    const ux = X[b] - X[a],
      uy = X[b + 1] - X[a + 1],
      uz = X[b + 2] - X[a + 2];
    const vx = X[c] - X[a],
      vy = X[c + 1] - X[a + 1],
      vz = X[c + 2] - X[a + 2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) {
      N[i] += nx;
      N[i + 1] += ny;
      N[i + 2] += nz;
    }
  }
  for (let v = 0; v < nv; v++) {
    const l = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]);
    if (l > 0) for (let k = 0; k < 3; k++) N[v * 3 + k] /= l;
  }
  return N;
}

export interface JointVolumeJointResult {
  joint: string;
  /** relative volume change before and after, and the offset applied at weight 1, metres */
  before: number;
  after: number;
  offset: number;
}

export interface JointVolumeResult {
  positions: Float64Array;
  joints: JointVolumeJointResult[];
  skipped: string[];
}

/**
 * Restores joint volume on `input` (posed positions) with the posed bone matrices `bones`. `patches` come from
 * jointPatchData on the same body.
 */
export function jointVolume(
  topo: MeshTopology,
  patches: readonly JointPatchData[],
  skipped: readonly string[],
  input: Float64Array,
  bones: ArrayLike<number>,
  o: JointVolumeOptions,
): JointVolumeResult {
  const X = Float64Array.from(input);
  const out: JointVolumeJointResult[] = [];
  for (const p of patches) {
    const [px, py, pz] = headOf(bones, p.centre);
    const V0 = volumeAbout(X, p.tris, px, py, pz);
    const Vb = p.bindVolume;
    if (!(Math.abs(Vb) > 0)) continue;
    const e = V0 / Vb - 1;
    // soft threshold; with `loss` only a volume below bind beyond the deadband counts (continuous: 0 at e = −deadband)
    const excess = o.direction === 'loss' ? Math.max(0, -e - o.deadband) : Math.max(0, Math.abs(e) - o.deadband);
    // written as V0 + ΔV so that no excess gives exactly ΔV = 0 (an exact no-op, not a rounding-level step)
    const target = V0 - Vb * o.gain * (o.direction === 'loss' ? -1 : Math.sign(e)) * excess;
    const N = vertexNormals(X, topo.tris, X.length / 3);
    // displaced copy for an offset d (only the weighted vertices move)
    const at = (d: number): Float64Array => {
      const Y = Float64Array.from(X);
      for (let k = 0; k < p.vertices.length; k++) {
        const v = p.vertices[k] * 3,
          s = p.weights[k] * d;
        Y[v] += N[v] * s;
        Y[v + 1] += N[v + 1] * s;
        Y[v + 2] += N[v + 2] * s;
      }
      return Y;
    };
    const clamp = (d: number): number => o.maxOffset * Math.tanh(d / o.maxOffset);
    // linear response dV/dd from a small symmetric difference (exact for the cubic volume up to O(h²))
    const h = 1e-4;
    const k = (volumeAbout(at(h), p.tris, px, py, pz) - volumeAbout(at(-h), p.tris, px, py, pz)) / (2 * h);
    let d = clamp(((target - V0) * k) / (k * k + o.eps * o.eps));
    let dPrev = 0,
      vPrev = V0;
    for (let i = 0; i < o.refine; i++) {
      const v = volumeAbout(at(d), p.tris, px, py, pz);
      const slope = (v - vPrev) / (d - dPrev || 1e-12);
      const next = clamp(d + ((target - v) * slope) / (slope * slope + o.eps * o.eps));
      dPrev = d;
      vPrev = v;
      d = next;
    }
    X.set(at(d));
    out.push({ joint: p.name, before: e, after: volumeAbout(X, p.tris, px, py, pz) / Vb - 1, offset: d });
  }
  return { positions: X, joints: out, skipped: [...skipped] };
}
