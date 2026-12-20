/**
 * Skeleton, canonical joint mapping, forward kinematics and rig validation (Stage III Part IV, G3; global stage 4).
 *
 * The motion engine works on the generated body's armature as the rig export carries it (`fae.deformation.rig-export/1`):
 * bones in parent-before-child order, rest matrices in armature space (row-major 4 × 4, Blender `bone.matrix_local`;
 * Z up, the character faces −Y, its left is +X; each bone's local +Y runs along the bone). Pose matrices are produced
 * in the same convention, so the deformation engine's skinning takes them unchanged.
 *
 * Motion is authored against canonical joints (pelvis, spine, thigh.L, …), never against bone names, and a skeleton
 * is usable only through an explicit, validated mapping from canonical joints to its bones. A rig whose bones are
 * renamed, missing or reordered, whose hierarchy contradicts the canonical one, or whose proportions are outside the
 * supported range is refused with every issue listed; nothing is guessed and no check is skipped silently.
 */
import crypto from 'node:crypto';
import { add, dist, normalize, qConj, qIdentity, qMul, qNormalize, qRotate, xFromMat4, xMul, xToMat4, type Q, type V3, type Xform } from './math.js';

/** A rig as the rig export gives it (the deformation engine's SkinRig). */
export interface MotionRig {
  bones: readonly string[];
  parents: ArrayLike<number>;
  /** rest matrices, 16 per bone, armature space, row-major */
  rest: ArrayLike<number>;
}

export type Side = 'L' | 'R';

/** Canonical joints. A chain maps to one or more bones (the first carries the joint, the others are segments of it). */
export const CANONICAL_JOINTS = [
  'pelvis',
  'spine',
  'neck',
  'head',
  'hip.L',
  'thigh.L',
  'shin.L',
  'foot.L',
  'toes.L',
  'hip.R',
  'thigh.R',
  'shin.R',
  'foot.R',
  'toes.R',
  'shoulder.L',
  'upperarm.L',
  'forearm.L',
  'hand.L',
  'thumb.L',
  'index.L',
  'middle.L',
  'ring.L',
  'pinky.L',
  'shoulder.R',
  'upperarm.R',
  'forearm.R',
  'hand.R',
  'thumb.R',
  'index.R',
  'middle.R',
  'ring.R',
  'pinky.R',
] as const;
export type CanonicalJoint = (typeof CANONICAL_JOINTS)[number];

/** Canonical parent of each joint (the joint's first bone must descend from the parent's last bone). */
export const CANONICAL_PARENT: Readonly<Record<CanonicalJoint, CanonicalJoint | null>> = {
  pelvis: null,
  spine: 'pelvis',
  neck: 'spine',
  head: 'neck',
  'hip.L': 'pelvis',
  'thigh.L': 'hip.L',
  'shin.L': 'thigh.L',
  'foot.L': 'shin.L',
  'toes.L': 'foot.L',
  'hip.R': 'pelvis',
  'thigh.R': 'hip.R',
  'shin.R': 'thigh.R',
  'foot.R': 'shin.R',
  'toes.R': 'foot.R',
  'shoulder.L': 'spine',
  'upperarm.L': 'shoulder.L',
  'forearm.L': 'upperarm.L',
  'hand.L': 'forearm.L',
  'thumb.L': 'hand.L',
  'index.L': 'hand.L',
  'middle.L': 'hand.L',
  'ring.L': 'hand.L',
  'pinky.L': 'hand.L',
  'shoulder.R': 'spine',
  'upperarm.R': 'shoulder.R',
  'forearm.R': 'upperarm.R',
  'hand.R': 'forearm.R',
  'thumb.R': 'hand.R',
  'index.R': 'hand.R',
  'middle.R': 'hand.R',
  'ring.R': 'hand.R',
  'pinky.R': 'hand.R',
};

/** Joints a skeleton must map; the others (toes, hip bones, fingers) are used when present. */
export const REQUIRED_JOINTS: readonly CanonicalJoint[] = [
  'pelvis',
  'spine',
  'neck',
  'head',
  'thigh.L',
  'shin.L',
  'foot.L',
  'thigh.R',
  'shin.R',
  'foot.R',
  'upperarm.L',
  'forearm.L',
  'hand.L',
  'upperarm.R',
  'forearm.R',
  'hand.R',
];

export type JointMapping = Partial<Record<CanonicalJoint, readonly string[]>>;

const sided = (m: (s: Side) => Partial<Record<string, readonly string[]>>): Record<string, readonly string[]> =>
  Object.fromEntries((['L', 'R'] as const).flatMap((s) => Object.entries(m(s)).map(([k, v]) => [`${k}.${s}`, v as readonly string[]])));

/**
 * Mapping of the MakeHuman default skeleton (163 bones) the body generator rigs every body with. Toes map to the big
 * toe's chain; the other toes and the metacarpals follow their parents.
 */
export const MAKEHUMAN_MAPPING: JointMapping = {
  pelvis: ['root'],
  spine: ['spine05', 'spine04', 'spine03', 'spine02', 'spine01'],
  neck: ['neck01', 'neck02', 'neck03'],
  head: ['head'],
  ...sided((s) => ({
    hip: [`pelvis.${s}`],
    thigh: [`upperleg01.${s}`, `upperleg02.${s}`],
    shin: [`lowerleg01.${s}`, `lowerleg02.${s}`],
    foot: [`foot.${s}`],
    toes: [`toe1-1.${s}`, `toe1-2.${s}`],
    shoulder: [`clavicle.${s}`, `shoulder01.${s}`],
    upperarm: [`upperarm01.${s}`, `upperarm02.${s}`],
    forearm: [`lowerarm01.${s}`, `lowerarm02.${s}`],
    hand: [`wrist.${s}`],
    thumb: [`finger1-1.${s}`, `finger1-2.${s}`, `finger1-3.${s}`],
    index: [`finger2-1.${s}`, `finger2-2.${s}`, `finger2-3.${s}`],
    middle: [`finger3-1.${s}`, `finger3-2.${s}`, `finger3-3.${s}`],
    ring: [`finger4-1.${s}`, `finger4-2.${s}`, `finger4-3.${s}`],
    pinky: [`finger5-1.${s}`, `finger5-2.${s}`, `finger5-3.${s}`],
  })),
} as JointMapping;

export const MAPPING_PRESETS: Readonly<Record<string, JointMapping>> = { makehuman: MAKEHUMAN_MAPPING };

export type RigIssueCode = 'invalid-hierarchy' | 'missing-bone' | 'duplicate-bone' | 'chain-broken' | 'ancestry' | 'out-of-range' | 'degenerate' | 'extra-bones';

export interface RigIssue {
  code: RigIssueCode;
  severity: 'error' | 'warning' | 'info';
  joint?: CanonicalJoint;
  bones?: string[];
  measure?: string;
  value?: number;
  range?: readonly [number, number];
  message: string;
}

/**
 * Supported proportions of a skeleton, as stature-free indices of joint-centre segment lengths. Ranges: the body
 * generator's plausible adult ranges for the same indices (character engine `plausibleFor('1.1.0')`, the bodies the
 * engine is validated on), widened by `RANGE_MARGIN` because joint centres of a rig differ slightly from the
 * generator's anthropometric segments. Outside: the motion is not validated for that body, so it is refused.
 */
export const RANGE_MARGIN = 0.05;

export interface ProportionMeasures {
  thigh: number;
  shin: number;
  upperArm: number;
  forearm: number;
  /** hip joint height in the rest pose (the rest pose stands on z = 0), m */
  legLength: number;
  shoulderWidth: number;
  hipWidth: number;
  cruralIndex: number;
  brachialIndex: number;
  intermembralIndex: number;
  shoulderHipRatio: number;
}

export interface SkeletonValidation {
  ok: boolean;
  issues: RigIssue[];
  measures?: ProportionMeasures;
}

export interface Skeleton {
  rig: MotionRig;
  bones: readonly string[];
  parents: Int32Array;
  index: ReadonlyMap<string, number>;
  /** rest transform of each bone relative to its parent (armature space for the root) */
  restLocal: Xform[];
  /** rest transform of each bone in armature space */
  restWorld: Xform[];
  /** bone length: distance to the first child's head; end bones copy their parent's length × 0.8 */
  lengths: Float64Array;
  /** canonical joint → bone indices */
  joints: ReadonlyMap<CanonicalJoint, readonly number[]>;
  mapping: JointMapping;
  validation: SkeletonValidation;
}

/** A pose: one rotation per bone (the basis, in the bone's local frame) and the root's placement in the world. */
export interface MotionPose {
  /** world transform of the armature (placement on the ground, heading, hip offsets) */
  root: Xform;
  /** per-bone basis rotation (w, x, y, z), identity = rest */
  local: Q[];
}

export function restPose(skel: Skeleton): MotionPose {
  return { root: { q: qIdentity(), t: [0, 0, 0] }, local: skel.bones.map(() => qIdentity()) };
}

export function clonePose(p: MotionPose): MotionPose {
  return { root: { q: [...p.root.q] as Q, t: [...p.root.t] as V3 }, local: p.local.map((q) => [...q] as Q) };
}

/** Hierarchy problems of a rig (integer parent indices, parents before children, one root, indices in range). */
export function hierarchyIssues(rig: MotionRig): RigIssue[] {
  const out: RigIssue[] = [];
  const n = rig.bones.length;
  if (rig.parents.length !== n) out.push({ code: 'invalid-hierarchy', severity: 'error', message: `rig has ${n} bones but ${rig.parents.length} parent entries` });
  if (rig.rest.length !== n * 16) out.push({ code: 'invalid-hierarchy', severity: 'error', message: `rig has ${n} bones but ${rig.rest.length / 16} rest matrices` });
  const seen = new Map<string, number>();
  let roots = 0;
  for (let b = 0; b < n; b++) {
    const name = rig.bones[b];
    if (seen.has(name)) out.push({ code: 'duplicate-bone', severity: 'error', bones: [name], message: `bone name ${name} appears twice` });
    seen.set(name, b);
    const p = rig.parents[b];
    if (typeof p !== 'number' || !Number.isInteger(p)) {
      out.push({ code: 'invalid-hierarchy', severity: 'error', bones: [name], message: `bone ${name} has parent index ${String(p)}, not an integer` });
      continue;
    }
    if (p < 0) roots++;
    else if (p >= n) out.push({ code: 'invalid-hierarchy', severity: 'error', bones: [name], message: `bone ${name} has parent index ${p} outside the rig` });
    else if (p >= b)
      out.push({ code: 'invalid-hierarchy', severity: 'error', bones: [name, rig.bones[p]], message: `bone ${name} comes before its parent ${rig.bones[p]} (a cycle or an unordered rig)` });
  }
  if (roots !== 1) out.push({ code: 'invalid-hierarchy', severity: 'error', message: `rig has ${roots} root bones; exactly one is supported` });
  return out;
}

function ancestorOf(parents: ArrayLike<number>, a: number, b: number): boolean {
  for (let x = parents[b]; x >= 0; x = parents[x]) if (x === a) return true;
  return false;
}

/** Mapping problems: required joints, missing or duplicated bones, broken chains, ancestry against the canonical tree. */
export function mappingIssues(rig: MotionRig, mapping: JointMapping): RigIssue[] {
  const out: RigIssue[] = [];
  const index = new Map(rig.bones.map((b, i) => [b, i]));
  const used = new Map<string, CanonicalJoint>();
  for (const j of CANONICAL_JOINTS) {
    const bones = mapping[j];
    const required = REQUIRED_JOINTS.includes(j);
    if (!bones || bones.length === 0) {
      if (required) out.push({ code: 'missing-bone', severity: 'error', joint: j, message: `required joint ${j} has no bone in the mapping` });
      continue;
    }
    const missing = bones.filter((b) => !index.has(b));
    if (missing.length) {
      out.push({
        code: 'missing-bone',
        severity: required ? 'error' : 'warning',
        joint: j,
        bones: missing,
        message: `${required ? 'required ' : ''}joint ${j}: bone${missing.length > 1 ? 's' : ''} ${missing.join(', ')} not in the rig (renamed or removed bones need an explicit mapping)`,
      });
      continue;
    }
    for (const b of bones) {
      const prev = used.get(b);
      if (prev) out.push({ code: 'duplicate-bone', severity: 'error', joint: j, bones: [b], message: `bone ${b} is mapped to both ${prev} and ${j}` });
      used.set(b, j);
    }
    for (let k = 1; k < bones.length; k++)
      if (rig.parents[index.get(bones[k])!] !== index.get(bones[k - 1]))
        out.push({ code: 'chain-broken', severity: 'error', joint: j, bones: [bones[k - 1], bones[k]], message: `joint ${j}: ${bones[k]} is not a child of ${bones[k - 1]}` });
  }
  for (const j of CANONICAL_JOINTS) {
    const bones = mapping[j];
    const parent = CANONICAL_PARENT[j];
    if (!bones?.length || !parent || !bones.every((b) => index.has(b))) continue;
    const pBones = mapping[parent];
    if (!pBones?.length || !pBones.every((b) => index.has(b))) continue;
    const first = index.get(bones[0])!;
    // a child joint hangs below the parent joint's last bone (spine's children below any spine bone: shoulders and neck
    // attach to the upper spine, not necessarily its last segment)
    const anchors = parent === 'spine' ? pBones : [pBones[pBones.length - 1]];
    if (!anchors.some((a) => ancestorOf(rig.parents, index.get(a)!, first)))
      out.push({
        code: 'ancestry',
        severity: 'error',
        joint: j,
        bones: [bones[0], ...anchors],
        message: `joint ${j} (${bones[0]}) does not descend from ${parent} (${anchors.join(' or ')}): the hierarchy contradicts the canonical skeleton`,
      });
  }
  return out;
}

function restXforms(rig: MotionRig): { world: Xform[]; local: Xform[] } {
  const n = rig.bones.length;
  const world: Xform[] = [];
  const local: Xform[] = [];
  for (let b = 0; b < n; b++) {
    const w = xFromMat4(rig.rest, b * 16);
    world.push(w);
    const p = rig.parents[b];
    if (p < 0) local.push(w);
    else {
      const pw = world[p];
      const pinv = { q: qConj(pw.q), t: qRotate(qConj(pw.q), [-pw.t[0], -pw.t[1], -pw.t[2]]) };
      local.push(xMul(pinv, w));
    }
  }
  return { world, local };
}

const headOf = (rig: MotionRig, b: number): V3 => [rig.rest[b * 16 + 3], rig.rest[b * 16 + 7], rig.rest[b * 16 + 11]];

/** Stature-free proportion measures of a mapped skeleton (rest pose). */
export function proportionMeasures(rig: MotionRig, mapping: JointMapping): ProportionMeasures {
  const idx = new Map(rig.bones.map((b, i) => [b, i]));
  const head = (j: CanonicalJoint): V3 => headOf(rig, idx.get(mapping[j]![0])!);
  const side = (s: Side) => {
    const thigh = dist(head(`thigh.${s}`), head(`shin.${s}`));
    const shin = dist(head(`shin.${s}`), head(`foot.${s}`));
    const upperArm = dist(head(`upperarm.${s}`), head(`forearm.${s}`));
    const forearm = dist(head(`forearm.${s}`), head(`hand.${s}`));
    return { thigh, shin, upperArm, forearm };
  };
  const L = side('L'),
    R = side('R');
  const avg = (k: keyof typeof L) => (L[k] + R[k]) / 2;
  const thigh = avg('thigh'),
    shin = avg('shin'),
    upperArm = avg('upperArm'),
    forearm = avg('forearm');
  const shoulderWidth = dist(head('upperarm.L'), head('upperarm.R'));
  const hipWidth = dist(head('thigh.L'), head('thigh.R'));
  const hipZ = (head('thigh.L')[2] + head('thigh.R')[2]) / 2;
  return {
    thigh,
    shin,
    upperArm,
    forearm,
    legLength: hipZ,
    shoulderWidth,
    hipWidth,
    cruralIndex: shin / thigh,
    brachialIndex: forearm / upperArm,
    intermembralIndex: (upperArm + forearm) / (thigh + shin),
    shoulderHipRatio: shoulderWidth / hipWidth,
  };
}

export type SupportedRanges = Readonly<Record<'cruralIndex' | 'brachialIndex' | 'intermembralIndex' | 'shoulderHipRatio' | 'legLength', readonly [number, number]>>;

/** Proportion issues against the supported ranges (an index outside is an error: the body is out of range). */
export function proportionIssues(m: ProportionMeasures, ranges: SupportedRanges): RigIssue[] {
  const out: RigIssue[] = [];
  for (const k of Object.keys(ranges) as Array<keyof SupportedRanges>) {
    const [lo, hi] = ranges[k];
    const v = m[k];
    if (!(v >= lo && v <= hi))
      out.push({ code: 'out-of-range', severity: 'error', measure: k, value: +v.toFixed(4), range: ranges[k], message: `${k} ${v.toFixed(3)} is outside the supported range ${lo}–${hi}` });
  }
  return out;
}

/** Build a skeleton from a rig and a mapping; `validation.ok` is false when anything required is missing or wrong. */
export function buildSkeleton(rig: MotionRig, mapping: JointMapping, ranges?: SupportedRanges): Skeleton {
  const issues: RigIssue[] = [...hierarchyIssues(rig)];
  if (!issues.some((i) => i.severity === 'error')) issues.push(...mappingIssues(rig, mapping));
  const n = rig.bones.length;
  const index = new Map(rig.bones.map((b, i) => [b, i]));
  const parents = Int32Array.from({ length: n }, (_, b) => rig.parents[b]);
  let restWorld: Xform[] = [];
  let restLocal: Xform[] = [];
  const lengths = new Float64Array(n);
  const joints = new Map<CanonicalJoint, number[]>();
  let measures: ProportionMeasures | undefined;
  const structural = issues.some((i) => i.severity === 'error');
  if (!structural) {
    ({ world: restWorld, local: restLocal } = restXforms(rig));
    const firstChild = new Int32Array(n).fill(-1);
    for (let b = n - 1; b >= 0; b--) if (parents[b] >= 0) firstChild[parents[b]] = b;
    for (let b = 0; b < n; b++) if (firstChild[b] >= 0) lengths[b] = dist(restWorld[b].t, restWorld[firstChild[b]].t);
    for (let b = 0; b < n; b++) if (firstChild[b] < 0) lengths[b] = parents[b] >= 0 ? lengths[parents[b]] * 0.8 : 0.1;
    for (const j of CANONICAL_JOINTS) {
      const bones = mapping[j];
      if (bones?.length && bones.every((x) => index.has(x)))
        joints.set(
          j,
          bones.map((x) => index.get(x)!),
        );
    }
    for (const [j, bs] of joints)
      for (const b of bs)
        if (!(lengths[b] > 1e-4))
          issues.push({ code: 'degenerate', severity: REQUIRED_JOINTS.includes(j) ? 'error' : 'warning', joint: j, bones: [rig.bones[b]], message: `bone ${rig.bones[b]} of ${j} has zero length` });
    measures = proportionMeasures(rig, mapping);
    if (ranges) issues.push(...proportionIssues(measures, ranges));
    const mapped = new Set([...joints.values()].flat());
    // bones under a mapped joint follow it (face, toes, twist helpers); bones outside the canonical tree are extra
    const extra = rig.bones.filter((_, b) => !mapped.has(b) && ![...mapped].some((m) => ancestorOf(parents, m, b)));
    if (extra.length)
      issues.push({
        code: 'extra-bones',
        severity: 'info',
        bones: extra,
        message: `${extra.length} bone(s) outside the canonical skeleton are kept at rest: ${extra.slice(0, 8).join(', ')}${extra.length > 8 ? ', …' : ''}`,
      });
  }
  const ok = !issues.some((i) => i.severity === 'error');
  return { rig, bones: rig.bones, parents, index, restLocal, restWorld, lengths, joints, mapping, validation: { ok, issues, measures } };
}

/** Throws with every error listed when a skeleton is not valid: motion never runs on an unvalidated rig. */
export function requireValid(skel: Skeleton): Skeleton {
  if (skel.validation.ok) return skel;
  const errors = skel.validation.issues.filter((i) => i.severity === 'error');
  throw new Error(`motion: skeleton refused (${errors.length} error${errors.length === 1 ? '' : 's'}):\n- ${errors.map((e) => e.message).join('\n- ')}`);
}

/** World (armature-space × root placement) transform of every bone for a pose. */
export function worldTransforms(skel: Skeleton, pose: MotionPose): Xform[] {
  const n = skel.bones.length;
  const out: Xform[] = new Array(n);
  for (let b = 0; b < n; b++) {
    const p = skel.parents[b];
    const basis: Xform = { q: pose.local[b], t: [0, 0, 0] };
    out[b] = p < 0 ? xMul(xMul(pose.root, skel.restWorld[b]), basis) : xMul(xMul(out[p], skel.restLocal[b]), basis);
  }
  return out;
}

/** Pose matrices (16 per bone, armature space, row-major) for skinning, as the rig export stores posed bones. */
export function poseMatrices(skel: Skeleton, pose: MotionPose, world = worldTransforms(skel, pose)): Float64Array {
  const out = new Float64Array(world.length * 16);
  world.forEach((w, b) => out.set(xToMat4(w), b * 16));
  return out;
}

/**
 * The pose whose world transforms are the given pose matrices (16 per bone, armature space, as the rig export stores
 * posed bones); the root placement is the identity. Inverse of {@link poseMatrices} up to floating point.
 */
export function poseFromMatrices(skel: Skeleton, mats: ArrayLike<number>): MotionPose {
  const n = skel.bones.length;
  if (mats.length !== n * 16) throw new Error(`motion: pose matrices for ${mats.length / 16} bones, skeleton has ${n}`);
  const world = Array.from({ length: n }, (_, b) => xFromMat4(mats, b * 16));
  const local: Q[] = world.map((w, b) => {
    const p = skel.parents[b];
    const frame = p < 0 ? skel.restWorld[b].q : qMul(world[p].q, skel.restLocal[b].q);
    const q = qNormalize(qMul(qConj(frame), w.q));
    return q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
  });
  return { root: { q: qIdentity(), t: [0, 0, 0] }, local };
}

/** Head (joint centre) of a bone in the world. */
export const headPos = (world: readonly Xform[], b: number): V3 => world[b].t;
/** Tail of a bone in the world: its head plus its length along its local +Y. */
export const tailPos = (skel: Skeleton, world: readonly Xform[], b: number): V3 => add(world[b].t, qRotate(world[b].q, [0, skel.lengths[b], 0]));

/** First bone of a canonical joint (throws if the skeleton does not map it). */
export function jointBone(skel: Skeleton, j: CanonicalJoint): number {
  const bs = skel.joints.get(j);
  if (!bs?.length) throw new Error(`motion: skeleton does not map ${j}`);
  return bs[0];
}

export const hasJoint = (skel: Skeleton, j: CanonicalJoint): boolean => !!skel.joints.get(j)?.length;

/** Direction of a bone in the rest pose (unit). */
export const restDir = (skel: Skeleton, b: number): V3 => normalize(qRotate(skel.restWorld[b].q, [0, 1, 0]));

/** Set a bone's basis so that its world rotation becomes R × (its rotation with the current parent and identity basis). */
export function setWorldDelta(skel: Skeleton, pose: MotionPose, world: readonly Xform[], b: number, R: Q): void {
  const p = skel.parents[b];
  const frame = p < 0 ? xMul(pose.root, skel.restWorld[b]) : xMul(world[p], skel.restLocal[b]);
  // world_b = frame.q · basis  →  want R · frame.q  →  basis = frame.q⁻¹ · R · frame.q
  pose.local[b] = qNormalize(qMul(qMul(qConj(frame.q), R), frame.q));
}

/** Rotation that takes the rest frame of a bone to its posed frame, in the world (delta from rest, root included). */
export const worldDelta = (skel: Skeleton, world: readonly Xform[], b: number): Q => qNormalize(qMul(world[b].q, qConj(skel.restWorld[b].q)));

/** Lowest point of the feet's joints in a pose (ankle heads and toe heads). */
export function lowestFootJoint(skel: Skeleton, world: readonly Xform[]): number {
  let z = Infinity;
  for (const j of ['foot.L', 'foot.R', 'toes.L', 'toes.R'] as const) for (const b of skel.joints.get(j) ?? []) z = Math.min(z, world[b].t[2]);
  return z;
}

/**
 * Identity of a skeleton for caches and track headers: sha256 of its bone names, parents and rest transforms (rounded
 * to 1e-6, so a re-export with float noise keeps its identity) and its joint mapping. 16 hex characters.
 */
export function skeletonFingerprint(skel: Skeleton): string {
  const r = (x: number): number => Math.round(x * 1e6) / 1e6;
  const rest = skel.restWorld.map((x) => [...x.q, ...x.t].map(r));
  const mapping = Object.keys(skel.mapping)
    .sort()
    .map((k) => [k, skel.mapping[k as CanonicalJoint]]);
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ bones: skel.bones, parents: Array.from(skel.parents), rest, mapping }))
    .digest('hex')
    .slice(0, 16);
}
