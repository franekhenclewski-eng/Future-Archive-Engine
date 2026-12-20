/**
 * Skin contact corrective, version 3.0.0 (Stage III Part V, the H1 investigation; global stage 4): volumetric contact
 * without iteration.
 *
 * Why a third version. Part V measured where 2.0.0's change on the motion engine's tracks comes from
 * (docs/deformation/TEMPORAL.md §9): bisected down to 1e-8 of a frame, the correction is continuous (no jump above
 * 1 µm), but it changes 35–45 × faster than the skin moves (e2e-02 frame 27, e2e-01 frame 409). On the input the pair set
 * is stable and the intersection front moves no faster than the skin; the gain grows with each find–push iteration
 * (e2e-01 f409: 0.1, 1.3, 3.9, 9.4, 28, 35 × after 1, 2, 3, 4, 6, 8 iterations). 2.0.0 measures contact by intersecting
 * triangle pairs, which exist only along the line where two skin surfaces cross; a vertex deep inside the other limb is in
 * no pair, so the solver marches the crossing line inward over its iterations, and each iteration amplifies the change of
 * the one before. That is a property of the method, not of a parameter.
 *
 * 3.0.0 measures penetration as a volume instead: how deep a vertex is inside another body segment.
 *
 * 1. Segments: thighs, shins, upper arms, forearms (each side) and the torso. A segment is the skin whose dominant bone is
 *    one of its bones, around an axis between two joints of the pose (the torso: from the middle of the hip joints to the
 *    base of the neck).
 * 2. Profile: in the segment's frame (axis u, a reference direction e1 that turns with the segment's first bone),
 *    each member vertex has an axial coordinate t, an angle θ and a radius r. The profile R(t, θ) on an Nt × Nθ grid is a
 *    kernel-weighted mean of the members' radii, with a compactly supported smooth kernel (1 − q)³: every grid value is
 *    a smooth function of the current positions, and no member enters or leaves a cell by a yes-or-no rule. R between grid
 *    nodes is Catmull–Rom interpolated (C¹, periodic in θ), so its gradient, which gives the push direction, is continuous.
 *    The kernel mass C(t, θ) is the profile's confidence.
 * 3. Depth: a vertex v outside the segment has depth R(t, θ) − r, minus its depth in the bind pose if it was already
 *    inside there (the bind pose is the reference). It is weighted by the confidence, by a fade at both ends of the
 *    segment, and by 1 − smoothstep(w / `ownWeightCut`) where w is v's skin weight on the segment's bones (skin shared at a
 *    joint does not push against itself). Head vertices do not test; hands and feet test but are not segments.
 * 4. Push: each side moves `share` × a C¹ onset ramp of the depth, saturated smoothly at `maxPush` (tanh), along the
 *    profile surface's outward normal. Pushes from several segments add.
 * 5. Smoothing: the displacement field is averaged with its neighbours `smoothSweeps` times (a linear operator whose gain
 *    is at most 1), so the edge of the flattened area has no crease.
 * 6. Fold guard: each vertex's displacement is scaled by the smallest hold factor 1 − smoothstep(violation / softness) of
 *    its faces at the displaced positions (one evaluation, a minimum of smooth functions: continuous), as in 2.0.0.
 * Steps 2–6 run `passes` times (fixed, Jacobi: every pass measures against the positions the previous pass left). There
 * is no find–push loop: the correction is a composition of a fixed number of smooth or min/max functions of the skinned
 * positions and the bone matrices, each with a gain of the order of 1.
 *
 * What it gives up: the profile is a smooth description of a segment's surface (a kernel mean of radii), not the
 * surface itself, so the two sides meet only approximately and some intersecting triangle pairs remain where the surface
 * is not star-shaped around the axis (a fold of the belly in a deep sit, the armpit). Both are measured (`pairsBefore`,
 * `pairsAfter`, `newFolds`). Finger against finger is not handled (hands are not segments). It is a visual approximation
 * of soft tissue flattening on contact, not a simulation. Opt-in: the default stack keeps 2.0.0 until 3.0.0 passes the same
 * gates (docs/deformation/TEMPORAL.md §9).
 */
import { selfIntersectingPairs } from '../tri-intersect.js';
import type { MeshTopology } from '../topology.js';
import type { SkinRig, SkinWeights } from '../skinning.js';

export const CONTACT3_VERSION = '3.0.0';

export interface Contact3Options {
  /** segment ids (CONTACT3_SEGMENTS) that act as volumes */
  segments: readonly string[];
  /** share of the depth each side moves */
  share: number;
  /** fixed number of measure–push passes */
  passes: number;
  /** width of the C¹ onset of the push, m */
  onset: number;
  /** smooth saturation of one vertex's push, m */
  maxPush: number;
  /** profile grid: axial and angular nodes */
  gridT: number;
  gridTheta: number;
  /** kernel radius in grid cells (axial and angular) */
  kernelCells: number;
  /** kernel mass at which the profile is fully trusted */
  confidenceMass: number;
  /** weight of the segment's mean radius in every node's radius (keeps a node continuous as its first member arrives) */
  fillWeight: number;
  /** fraction of the segment's length over which the depth fades at each end */
  endFade: number;
  /** skin weight on a segment's bones at which a vertex no longer tests against it */
  ownWeightCut: number;
  /** averaging sweeps of the displacement field, and the weight of the neighbours' mean */
  smoothSweeps: number;
  smoothAlpha: number;
  /** fold guard: cosine below which a face counts as folding, and the violation at which a vertex is fully held */
  foldCos: number;
  guardSoftness: number;
  /** clearance the push aims for beyond the partner's surface, m */
  clearance: number;
  /** share a vertex moves when its own part is not a segment (hands, feet: the partner does not move away) */
  unpairedShare: number;
  /** count new intersecting triangle pairs before and after (two broad-phase passes; diagnostics only) */
  countPairs: boolean;
}

/** One vertex's push against one segment in one pass (diagnostics: `resolveContacts3`'s `trace`). */
export interface Contact3TraceEvent {
  pass: number;
  segment: string;
  vertex: number;
  /** effective depth (bind-pose depth removed), m */
  depth: number;
  /** push before smoothing, m, and the weight it carried (confidence × end fade × own-weight exclusion) */
  push: number;
  weight: number;
}

export const DEFAULT_CONTACT3: Contact3Options = {
  segments: ['thigh.L', 'thigh.R', 'shin.L', 'shin.R', 'upperarm.L', 'upperarm.R', 'forearm.L', 'forearm.R', 'torso'],
  share: 0.5,
  passes: 2,
  onset: 0.002,
  maxPush: 0.05,
  gridT: 24,
  gridTheta: 32,
  kernelCells: 1.5,
  confidenceMass: 1.5,
  fillWeight: 0.02,
  endFade: 0.06,
  ownWeightCut: 0.15,
  smoothSweeps: 2,
  smoothAlpha: 0.5,
  foldCos: 0.05,
  guardSoftness: 0.3,
  clearance: 0.001,
  unpairedShare: 1,
  countPairs: true,
};

/** A segment: its bones (vertices dominated by one of them are its skin) and the joints its axis runs between. */
export interface Contact3Segment {
  id: string;
  bones: readonly string[];
  /** axis start: the head of one bone, or the middle of two bones' heads */
  from: readonly string[];
  to: readonly string[];
}

const limb = (id: string, side: 'L' | 'R', bones: string[], from: string, to: string): Contact3Segment => ({
  id: `${id}.${side}`,
  bones: bones.map((b) => `${b}.${side}`),
  from: [`${from}.${side}`],
  to: [`${to}.${side}`],
});

/** The segments of the MakeHuman default skeleton. */
export const CONTACT3_SEGMENTS: readonly Contact3Segment[] = [
  ...(['L', 'R'] as const).flatMap((s) => [
    limb('thigh', s, ['upperleg01', 'upperleg02'], 'upperleg01', 'lowerleg01'),
    limb('shin', s, ['lowerleg01', 'lowerleg02'], 'lowerleg01', 'foot'),
    limb('upperarm', s, ['upperarm01', 'upperarm02'], 'upperarm01', 'lowerarm01'),
    limb('forearm', s, ['lowerarm01', 'lowerarm02'], 'lowerarm01', 'wrist'),
  ]),
  {
    id: 'torso',
    bones: ['root', 'pelvis', 'pelvis.L', 'pelvis.R', 'spine05', 'spine04', 'spine03', 'spine02', 'spine01', 'breast.L', 'breast.R', 'clavicle.L', 'clavicle.R'],
    from: ['upperleg01.L', 'upperleg01.R'],
    to: ['neck01'],
  },
];

export interface Contact3Body {
  topo: MeshTopology;
  rig: SkinRig;
  weights: SkinWeights;
  /** dominant bone of each vertex */
  labels: readonly string[];
  bind: ArrayLike<number>;
}

interface SegmentData {
  seg: Contact3Segment;
  members: Int32Array;
  /** bone index of the first bone (turns the reference direction) and of the axis joints */
  primary: number;
  from: number[];
  to: number[];
  /** axial range of the members in the bind pose, in units of the axis length */
  t0: number;
  t1: number;
  /** each vertex's skin weight on the segment's bones */
  own: Float64Array;
  /** e1 in the bind pose */
  e1Bind: [number, number, number];
}

/** Pose-independent data of one body (segments that have skin and joints on this rig), cached per body. */
export interface Contact3Prepared {
  segments: SegmentData[];
  skipped: string[];
  /** bind-pose depth of each vertex in each prepared segment (negative: outside), segments × vertices */
  bindDepth: Float64Array;
  /** vertices that test (not head), as a flag per vertex */
  tester: Uint8Array;
  /** vertices that are skin of a prepared segment (their partner moves too) */
  inSegment: Uint8Array;
  vertexTris: number[][];
  /** each face's bind normal, for the fold guard */
  bindNormals: Float64Array;
}

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
function smoothstep(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}
/** C¹ ramp: 0 below −w/2, x above w/2, a parabola between. */
function onsetRamp(x: number, w: number): number {
  if (w <= 0) return Math.max(0, x);
  const h = w / 2;
  if (x <= -h) return 0;
  if (x >= h) return x;
  return ((x + h) * (x + h)) / (2 * w);
}
const head = (M: ArrayLike<number>, b: number): V3 => [M[b * 16 + 3], M[b * 16 + 7], M[b * 16 + 11]];
const rot = (M: ArrayLike<number>, b: number, v: V3): V3 => {
  const o = b * 16;
  return [M[o] * v[0] + M[o + 1] * v[1] + M[o + 2] * v[2], M[o + 4] * v[0] + M[o + 5] * v[1] + M[o + 6] * v[2], M[o + 8] * v[0] + M[o + 9] * v[1] + M[o + 10] * v[2]];
};
/** Rotation part of pose · rest⁻¹ applied to v (rest and pose are rigid: rest⁻¹'s rotation is restᵀ). */
function deformRot(rest: ArrayLike<number>, pose: ArrayLike<number>, b: number, v: V3): V3 {
  const o = b * 16;
  // restᵀ v
  const w: V3 = [rest[o] * v[0] + rest[o + 4] * v[1] + rest[o + 8] * v[2], rest[o + 1] * v[0] + rest[o + 5] * v[1] + rest[o + 9] * v[2], rest[o + 2] * v[0] + rest[o + 6] * v[1] + rest[o + 10] * v[2]];
  return rot(pose, b, w);
}

interface Frame {
  o: V3;
  u: V3;
  e1: V3;
  e2: V3;
  len: number;
}

function frameOf(d: SegmentData, rig: SkinRig, M: ArrayLike<number>, bindPose: boolean): Frame {
  const mid = (ids: number[]): V3 => {
    const p: V3 = [0, 0, 0];
    for (const b of ids) {
      const h = head(M, b);
      p[0] += h[0] / ids.length;
      p[1] += h[1] / ids.length;
      p[2] += h[2] / ids.length;
    }
    return p;
  };
  const o = mid(d.from),
    e = mid(d.to);
  const axis = sub(e, o);
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  const u = norm(axis);
  const e1raw = bindPose ? d.e1Bind : deformRot(rig.rest, M, d.primary, d.e1Bind);
  const e1 = norm(sub(e1raw, [u[0] * dot(e1raw, u), u[1] * dot(e1raw, u), u[2] * dot(e1raw, u)]));
  return { o, u, e1, e2: cross(u, e1), len };
}

/** Axial coordinate (axis lengths), angle and radius of p in a frame. */
function cyl(f: Frame, p: V3): [number, number, number] {
  const q = sub(p, f.o);
  const a = dot(q, f.u);
  const x = dot(q, f.e1),
    y = dot(q, f.e2);
  return [a / f.len, Math.atan2(y, x), Math.hypot(x, y)];
}

interface Profile {
  R: Float64Array;
  C: Float64Array;
}

const TWO_PI = 2 * Math.PI;
const wrap = (a: number) => a - TWO_PI * Math.round(a / TWO_PI);

function buildProfile(d: SegmentData, f: Frame, X: ArrayLike<number>, o: Contact3Options): Profile {
  const nt = o.gridT,
    na = o.gridTheta;
  const dt = (d.t1 - d.t0) / nt,
    da = TWO_PI / na;
  const ht = o.kernelCells * dt,
    ha = o.kernelCells * da;
  const sumW = new Float64Array(nt * na),
    sumR = new Float64Array(nt * na);
  for (let k = 0; k < d.members.length; k++) {
    const v = d.members[k];
    const [t, th, r] = cyl(f, [X[v * 3], X[v * 3 + 1], X[v * 3 + 2]]);
    // the nodes within the kernel's support (a superset by index; the weight is 0 outside, so the choice does not matter)
    const i0 = Math.max(0, Math.floor((t - ht - d.t0) / dt - 0.5)),
      i1 = Math.min(nt - 1, Math.ceil((t + ht - d.t0) / dt - 0.5));
    const jc = Math.round(th / da),
      jr = Math.ceil(ha / da) + 1;
    for (let i = i0; i <= i1; i++) {
      const ti = d.t0 + (i + 0.5) * dt;
      const qt = (t - ti) / ht;
      if (qt * qt >= 1) continue;
      for (let jj = jc - jr; jj <= jc + jr; jj++) {
        const j = ((jj % na) + na) % na;
        const qa = wrap(th - j * da) / ha;
        const q = qt * qt + qa * qa;
        if (q >= 1) continue;
        const w = (1 - q) * (1 - q) * (1 - q);
        sumW[i * na + j] += w;
        sumR[i * na + j] += w * r;
      }
    }
  }
  // A node's radius is the kernel-weighted mean of its members, pulled towards the segment's mean radius by a small
  // constant weight. Without it a node whose weight rises from 0 would jump from 0 to its first member's radius (the
  // weighted mean of one tiny weight is that member's whole radius): a discontinuity found by bisection on e2e-02
  // frame 28 (0.11 mm kept down to 2e-6 of a frame). With it R is continuous in every member position.
  let allW = 0,
    allR = 0;
  for (let c = 0; c < sumW.length; c++) {
    allW += sumW[c];
    allR += sumR[c];
  }
  const fill = allW > 0 ? allR / allW : 0;
  const R = new Float64Array(nt * na);
  for (let c = 0; c < R.length; c++) R[c] = (sumR[c] + o.fillWeight * fill) / (sumW[c] + o.fillWeight);
  return { R, C: sumW };
}

/** Catmull–Rom weights and their derivatives for parameter s ∈ [0, 1). */
function crWeights(s: number): [number[], number[]] {
  const s2 = s * s,
    s3 = s2 * s;
  return [
    [-0.5 * s3 + s2 - 0.5 * s, 1.5 * s3 - 2.5 * s2 + 1, -1.5 * s3 + 2 * s2 + 0.5 * s, 0.5 * s3 - 0.5 * s2],
    [-1.5 * s2 + 2 * s - 0.5, 4.5 * s2 - 5 * s, -4.5 * s2 + 4 * s + 0.5, 1.5 * s2 - s],
  ];
}

/** R, ∂R/∂t (per axis length) and ∂R/∂θ at (t, θ), and the bilinear confidence. */
function sampleProfile(d: SegmentData, p: Profile, o: Contact3Options, t: number, th: number): { R: number; dRdt: number; dRda: number; C: number } {
  const nt = o.gridT,
    na = o.gridTheta;
  const dt = (d.t1 - d.t0) / nt,
    da = TWO_PI / na;
  const gt = Math.min(Math.max((t - d.t0) / dt - 0.5, 0), nt - 1);
  const ga = (((th / da) % na) + na) % na;
  const it = Math.min(Math.floor(gt), nt - 2),
    ia = Math.floor(ga) % na;
  const st = Math.min(Math.max(gt - it, 0), 1),
    sa = ga - Math.floor(ga);
  const [wt, dwt] = crWeights(st);
  const [wa, dwa] = crWeights(sa);
  let R = 0,
    Rt = 0,
    Ra = 0;
  for (let a = 0; a < 4; a++) {
    const i = Math.min(Math.max(it - 1 + a, 0), nt - 1);
    for (let b = 0; b < 4; b++) {
      const j = (((ia - 1 + b) % na) + na) % na;
      const val = p.R[i * na + j];
      R += wt[a] * wa[b] * val;
      Rt += dwt[a] * wa[b] * val;
      Ra += wt[a] * dwa[b] * val;
    }
  }
  // the axial derivative fades to 0 over the cell next to the first and last node, beyond which t is clamped: a
  // yes-or-no cut there turned the push direction by a step
  const g = (t - d.t0) / dt - 0.5;
  const taper = smoothstep(g) * smoothstep(nt - 1 - g);
  // bilinear confidence
  const i0 = Math.min(Math.floor(gt), nt - 1),
    i1 = Math.min(i0 + 1, nt - 1),
    j0 = ia,
    j1 = (ia + 1) % na;
  const C = (1 - st) * ((1 - sa) * p.C[i0 * na + j0] + sa * p.C[i0 * na + j1]) + st * ((1 - sa) * p.C[i1 * na + j0] + sa * p.C[i1 * na + j1]);
  return { R, dRdt: (taper * Rt) / dt, dRda: Ra / da, C };
}

/** Pose-independent preparation (segments present on the rig, bind depths). */
export function prepareContact3(body: Contact3Body, o: Contact3Options = DEFAULT_CONTACT3): Contact3Prepared {
  const { rig, weights, labels, bind, topo } = body;
  const nv = topo.vertexCount;
  const index = new Map(rig.bones.map((b, i) => [b, i] as [string, number]));
  const segments: SegmentData[] = [];
  const skipped: string[] = [];
  for (const id of o.segments) {
    const seg = CONTACT3_SEGMENTS.find((s) => s.id === id);
    if (!seg) throw new Error(`skin-contact 3.0.0: unknown segment "${id}" (${CONTACT3_SEGMENTS.map((s) => s.id).join(', ')})`);
    const boneSet = new Set(seg.bones);
    const from = seg.from.map((b) => index.get(b));
    const to = seg.to.map((b) => index.get(b));
    const primary = index.get(seg.bones.find((b) => index.has(b)) ?? '');
    const members: number[] = [];
    for (let v = 0; v < nv; v++) if (boneSet.has(labels[v])) members.push(v);
    if (from.some((b) => b === undefined) || to.some((b) => b === undefined) || primary === undefined || members.length < 8) {
      skipped.push(id);
      continue;
    }
    const own = new Float64Array(nv);
    const boneIdx = new Set(seg.bones.map((b) => index.get(b)).filter((b): b is number => b !== undefined));
    for (let v = 0; v < nv; v++)
      for (let k = 0; k < weights.stride; k++) {
        const w = weights.value[v * weights.stride + k];
        if (w > 0 && boneIdx.has(weights.index[v * weights.stride + k])) own[v] += w;
      }
    const d: SegmentData = { seg, members: Int32Array.from(members), primary, from: from as number[], to: to as number[], t0: 0, t1: 1, own, e1Bind: [1, 0, 0] };
    // reference direction: the world axis least aligned with the bind axis, made perpendicular to it
    const o0 = d.from.map((b) => head(rig.rest, b)),
      o1 = d.to.map((b) => head(rig.rest, b));
    const avg = (ps: V3[]): V3 => [ps.reduce((s, p) => s + p[0], 0) / ps.length, ps.reduce((s, p) => s + p[1], 0) / ps.length, ps.reduce((s, p) => s + p[2], 0) / ps.length];
    const u = norm(sub(avg(o1), avg(o0)));
    const cand: V3[] = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    let a = cand[0];
    for (const c of cand) if (Math.abs(dot(c, u)) < Math.abs(dot(a, u))) a = c;
    d.e1Bind = norm(sub(a, [u[0] * dot(a, u), u[1] * dot(a, u), u[2] * dot(a, u)]));
    const f = frameOf(d, rig, rig.rest, true);
    let t0 = Infinity,
      t1 = -Infinity;
    for (const v of members) {
      const [t] = cyl(f, [bind[v * 3], bind[v * 3 + 1], bind[v * 3 + 2]]);
      if (t < t0) t0 = t;
      if (t > t1) t1 = t;
    }
    d.t0 = t0;
    d.t1 = t1;
    segments.push(d);
  }
  const tester = new Uint8Array(nv);
  for (let v = 0; v < nv; v++) tester[v] = /^(neck|head|jaw|eye|levator|oculi|oris|orbicularis|risorius|special|temporalis|tongue)/.test(labels[v]) ? 0 : 1;
  const vertexTris: number[][] = Array.from({ length: nv }, () => []);
  const nt = topo.tris.length / 3;
  for (let t = 0; t < nt; t++) for (let c = 0; c < 3; c++) vertexTris[topo.tris[t * 3 + c]].push(t);
  const inSegment = new Uint8Array(nv);
  for (const d of segments) for (const v of d.members) inSegment[v] = 1;
  const prepared: Contact3Prepared = { segments, skipped, bindDepth: new Float64Array(segments.length * nv), tester, inSegment, vertexTris, bindNormals: faceNormalsOf(bind, topo.tris) };
  // bind-pose depths: the reference every pose's depth is measured from
  segments.forEach((d, si) => {
    const f = frameOf(d, rig, rig.rest, true);
    const p = buildProfile(d, f, bind, o);
    for (let v = 0; v < nv; v++) prepared.bindDepth[si * nv + v] = depthAt(d, f, p, o, [bind[v * 3], bind[v * 3 + 1], bind[v * 3 + 2]]).depth;
  });
  return prepared;
}

function faceNormalsOf(X: ArrayLike<number>, tris: Int32Array): Float64Array {
  const nt = tris.length / 3;
  const out = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const a = tris[t * 3] * 3,
      b = tris[t * 3 + 1] * 3,
      c = tris[t * 3 + 2] * 3;
    const n = norm(cross([X[b] - X[a], X[b + 1] - X[a + 1], X[b + 2] - X[a + 2]], [X[c] - X[a], X[c + 1] - X[a + 1], X[c + 2] - X[a + 2]]));
    out.set(n, t * 3);
  }
  return out;
}

/** Raw depth of p inside a segment's profile (R − r; negative outside) and the profile's outward normal there. */
function depthAt(d: SegmentData, f: Frame, p: Profile, o: Contact3Options, x: V3): { depth: number; weight: number; n: V3 } {
  const [t, th, r] = cyl(f, x);
  const span = d.t1 - d.t0;
  const fade = smoothstep((t - d.t0) / (o.endFade * span)) * smoothstep((d.t1 - t) / (o.endFade * span));
  if (!(fade > 0) || !(r > 1e-9)) return { depth: -Infinity, weight: 0, n: [0, 0, 0] };
  const s = sampleProfile(d, p, o, t, th);
  const conf = smoothstep(s.C / o.confidenceMass);
  // outward normal of r = R(t, θ): ∇(r − R) = e_r − (∂R/∂θ / r) e_θ − (∂R/∂t / len) u
  const c = Math.cos(th),
    sn = Math.sin(th);
  const er: V3 = [f.e1[0] * c + f.e2[0] * sn, f.e1[1] * c + f.e2[1] * sn, f.e1[2] * c + f.e2[2] * sn];
  const et: V3 = [-f.e1[0] * sn + f.e2[0] * c, -f.e1[1] * sn + f.e2[1] * c, -f.e1[2] * sn + f.e2[2] * c];
  const g = s.dRda / r,
    h = s.dRdt / f.len;
  const n = norm([er[0] - g * et[0] - h * f.u[0], er[1] - g * et[1] - h * f.u[1], er[2] - g * et[2] - h * f.u[2]]);
  return { depth: s.R - r, weight: fade * conf, n };
}

export interface Contact3Result {
  positions: Float64Array;
  /** new intersecting triangle pairs (not in the bind pose) before and after; −1 when not counted */
  pairsBefore: number;
  pairsAfter: number;
  /** vertices moved, largest push before smoothing, and largest effective depth found, per pass */
  byPass: { pushed: number; maxPush: number; maxDepth: number }[];
  /** vertices whose displacement the fold guard reduced */
  guarded: number;
  /** faces folded (against their bind orientation turned by the vertices' skinning rotation) after, not before */
  newFolds: number;
  /** segment ids present on this body, and those skipped (no skin or no joints on the rig) */
  segments: string[];
  skipped: string[];
}

export function resolveContacts3(
  body: Contact3Body,
  prepared: Contact3Prepared,
  posed: ArrayLike<number>,
  boneMatrices: ArrayLike<number>,
  rotations: ArrayLike<number>,
  bindPairs: ReadonlySet<string> | null,
  o: Contact3Options,
  trace?: (e: Contact3TraceEvent) => void,
): Contact3Result {
  const { topo, rig } = body;
  const nv = topo.vertexCount;
  const tris = topo.tris;
  const nt = tris.length / 3;
  // expected orientation of each face: its bind normal turned by the mean skinning rotation of its corners (as 2.0.0)
  const expected = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const bn: V3 = [prepared.bindNormals[t * 3], prepared.bindNormals[t * 3 + 1], prepared.bindNormals[t * 3 + 2]];
    const e: V3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const R = tris[t * 3 + k] * 9;
      e[0] += rotations[R] * bn[0] + rotations[R + 1] * bn[1] + rotations[R + 2] * bn[2];
      e[1] += rotations[R + 3] * bn[0] + rotations[R + 4] * bn[1] + rotations[R + 5] * bn[2];
      e[2] += rotations[R + 6] * bn[0] + rotations[R + 7] * bn[1] + rotations[R + 8] * bn[2];
    }
    expected.set(norm(e), t * 3);
  }
  const cosOf = (P: ArrayLike<number>, t: number): number => {
    const a = tris[t * 3] * 3,
      b = tris[t * 3 + 1] * 3,
      c = tris[t * 3 + 2] * 3;
    const n = cross([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]);
    const l = Math.hypot(n[0], n[1], n[2]);
    if (!(l > 0)) return 0;
    return (n[0] * expected[t * 3] + n[1] * expected[t * 3 + 1] + n[2] * expected[t * 3 + 2]) / l;
  };
  const relevant = (X: ArrayLike<number>) => (bindPairs ? selfIntersectingPairs(X, tris).filter(([a, b]) => !bindPairs.has(`${a},${b}`)).length : -1);
  const pairsBefore = o.countPairs ? relevant(posed) : -1;
  let X = Float64Array.from(posed);
  const byPass: Contact3Result['byPass'] = [];
  const guardedSet = new Uint8Array(nv);
  for (let pass = 0; pass < o.passes; pass++) {
    const D = new Float64Array(nv * 3);
    let pushed = 0,
      maxPush = 0,
      maxDepth = 0;
    prepared.segments.forEach((d, si) => {
      const f = frameOf(d, rig, boneMatrices, false);
      const prof = buildProfile(d, f, X, o);
      const reach = Math.max(...prof.R) + o.onset;
      for (let v = 0; v < nv; v++) {
        if (!prepared.tester[v]) continue;
        const ownW = d.own[v];
        const keep = 1 - smoothstep(ownW / o.ownWeightCut);
        if (!(keep > 0)) continue;
        const x: V3 = [X[v * 3], X[v * 3 + 1], X[v * 3 + 2]];
        // cheap reject: beyond the largest radius or outside the axial range
        const q = sub(x, f.o);
        const a = dot(q, f.u) / f.len;
        if (a < d.t0 || a > d.t1) continue;
        const rr = Math.hypot(q[0] - f.u[0] * a * f.len, q[1] - f.u[1] * a * f.len, q[2] - f.u[2] * a * f.len);
        if (rr > reach) continue;
        const s = depthAt(d, f, prof, o, x);
        if (!(s.weight > 0)) continue;
        const base = prepared.bindDepth[si * nv + v];
        const depth = s.depth - Math.max(0, Number.isFinite(base) ? base : 0);
        const ramp = onsetRamp(depth + o.clearance, o.onset);
        if (!(ramp > 0)) continue;
        const raw = (prepared.inSegment[v] ? o.share : o.unpairedShare) * ramp * s.weight * keep;
        const m = o.maxPush * Math.tanh(raw / o.maxPush);
        trace?.({ pass, segment: d.seg.id, vertex: v, depth, push: m, weight: s.weight * keep });
        if (depth > maxDepth) maxDepth = depth;
        if (m > maxPush) maxPush = m;
        D[v * 3] += m * s.n[0];
        D[v * 3 + 1] += m * s.n[1];
        D[v * 3 + 2] += m * s.n[2];
      }
    });
    // smoothing: a linear average with the neighbours (gain ≤ 1)
    let S = D;
    for (let k = 0; k < o.smoothSweeps; k++) {
      const next = new Float64Array(nv * 3);
      for (let v = 0; v < nv; v++) {
        const s0 = topo.adjStart[v],
          s1 = topo.adjStart[v + 1];
        let mx = 0,
          my = 0,
          mz = 0;
        for (let j = s0; j < s1; j++) {
          const u = topo.adj[j];
          mx += S[u * 3];
          my += S[u * 3 + 1];
          mz += S[u * 3 + 2];
        }
        const n = s1 - s0;
        const al = n ? o.smoothAlpha : 0;
        next[v * 3] = (1 - al) * S[v * 3] + (n ? (al * mx) / n : 0);
        next[v * 3 + 1] = (1 - al) * S[v * 3 + 1] + (n ? (al * my) / n : 0);
        next[v * 3 + 2] = (1 - al) * S[v * 3 + 2] + (n ? (al * mz) / n : 0);
      }
      S = next;
    }
    const Y = Float64Array.from(X);
    for (let v = 0; v < nv; v++) {
      if (S[v * 3] === 0 && S[v * 3 + 1] === 0 && S[v * 3 + 2] === 0) continue;
      pushed++;
      Y[v * 3] += S[v * 3];
      Y[v * 3 + 1] += S[v * 3 + 1];
      Y[v * 3 + 2] += S[v * 3 + 2];
    }
    // fold guard, one evaluation
    const scale = new Float64Array(nv).fill(1);
    const seen = new Uint8Array(nt);
    for (let v = 0; v < nv; v++) {
      if (Y[v * 3] === X[v * 3] && Y[v * 3 + 1] === X[v * 3 + 1] && Y[v * 3 + 2] === X[v * 3 + 2]) continue;
      for (const t of prepared.vertexTris[v]) {
        if (seen[t]) continue;
        seen[t] = 1;
        const limit = Math.min(cosOf(X, t), o.foldCos);
        const cy = cosOf(Y, t);
        if (cy >= limit) continue;
        const k = 1 - smoothstep((limit - cy) / o.guardSoftness);
        for (let c = 0; c < 3; c++) {
          const u = tris[t * 3 + c];
          if (k < scale[u]) scale[u] = k;
        }
      }
    }
    for (let v = 0; v < nv; v++) {
      const k = scale[v];
      if (k === 1) continue;
      guardedSet[v] = 1;
      for (let c = 0; c < 3; c++) Y[v * 3 + c] = X[v * 3 + c] + k * (Y[v * 3 + c] - X[v * 3 + c]);
    }
    byPass.push({ pushed, maxPush, maxDepth });
    X = Y;
  }
  let guarded = 0,
    newFolds = 0;
  for (let v = 0; v < nv; v++) if (guardedSet[v]) guarded++;
  for (let t = 0; t < nt; t++) if (cosOf(X, t) < 0 && cosOf(posed, t) >= 0) newFolds++;
  return {
    positions: X,
    pairsBefore,
    pairsAfter: o.countPairs ? relevant(X) : -1,
    byPass,
    guarded,
    newFolds,
    segments: prepared.segments.map((d) => d.seg.id),
    skipped: prepared.skipped,
  };
}
