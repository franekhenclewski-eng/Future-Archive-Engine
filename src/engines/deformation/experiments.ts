/**
 * Measured experiments of the deformation engine (Stage III Part III): the skinning benchmark, temporal continuity
 * and the pose-space corrective trained on a procedural pose grid. Used by src/cli/deformation.ts; results are
 * recorded under docs/deformation/benchmarks/. Measures are the C10 mirror (c10-mirror.ts) against the reference body
 * as Blender deformed it (DQS, the production C10 reference), so every number is comparable with the C10 gate.
 */
import { measureC10Pose, c10Topology, type C10PoseMeasure, type C10Topology } from './c10-mirror.js';
import { DEFAULT_CORRECTIVES, deformationConfig, deformPose, prepareBody, skinPose, type DeformationBody, type PreparedBody } from './deform.js';
import { basisRotation, localBases, poseFromBases, quatExp, quatLog, restBases } from './fk.js';
import { hashNumbers } from './fingerprint.js';
import { mat4FromQuat, mul4, type Quat } from './math.js';
import { bodyFromExport } from './run.js';
import type { RigExport } from './rig-export.js';
import { SKINNING_MODES, type SkinRig } from './skinning.js';
import { evaluatePoseSpace, trainPoseSpace, DEFAULT_POSE_SPACE_TRAINING, type PoseSpaceModel, type PoseSpaceRegionSpec, type TrainingSample } from './correctives/pose-space.js';
import type { CorrectiveSpec, DeformationConfigInput } from './contracts.js';
import { JOINT_REGIONS, JOINT_VOLUME_ID, JOINT_VOLUME_VERSION, jointPatchData, volumeAbout } from './correctives/joint-volume.js';

const POSES = ['P0', 'stand', 'walk', 'sit', 'reach', 'overhead'];

type Log = (line: string) => void;

interface Check {
  folded: boolean;
  inter: boolean;
  eMin: boolean;
  eMax: boolean;
}

/** The four C10 checks of one pose (the rule of c10Checks in the character engine, DEFORMATION_TOLERANCE 0.15). */
function c10Pass(g: C10PoseMeasure, r: C10PoseMeasure): Check {
  return {
    folded: g.foldedFaces <= r.foldedFaces,
    inter: g.newIntersections <= r.newIntersections,
    eMin: g.edgeStretch.min >= r.edgeStretch.min * 0.85,
    eMax: g.edgeStretch.max <= r.edgeStretch.max * 1.15,
  };
}
const count = (c: Check): number => Object.values(c).filter(Boolean).length;

function referenceMeasures(ex: RigExport): Record<string, C10PoseMeasure> {
  const R = ex.reference;
  const topo = c10Topology(R.faces, ex.labels, R.bind);
  const index = new Map(R.rig.bones.map((n, i) => [n, i] as [string, number]));
  return Object.fromEntries(POSES.map((p) => [p, measureC10Pose(topo, R.poses[p].blenderDqs, R.rig.rest, R.poses[p].boneMatrices, index)]));
}

/** Approximate enclosed volume (divergence theorem over the triangles; the body mesh has small openings). */
function volume(X: ArrayLike<number>, tris: Int32Array): number {
  let v = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3,
      b = tris[t + 1] * 3,
      c = tris[t + 2] * 3;
    v += X[a] * (X[b + 1] * X[c + 2] - X[b + 2] * X[c + 1]) - X[a + 1] * (X[b] * X[c + 2] - X[b + 2] * X[c]) + X[a + 2] * (X[b] * X[c + 1] - X[b + 1] * X[c]);
  }
  return v / 6;
}

function maxDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let m = 0;
  for (let v = 0; v < a.length / 3; v++) m = Math.max(m, Math.hypot(a[v * 3] - b[v * 3], a[v * 3 + 1] - b[v * 3 + 1], a[v * 3 + 2] - b[v * 3 + 2]));
  return m;
}

/**
 * Major joints of the brief's anatomical list, as skin patches: the polygons whose dominant bone is one of `bones`,
 * measured about the head of `centre` (the joint's centre: the shoulder joint at the upper arm's head, the elbow at
 * the forearm's, ...). A patch is open, so its signed volume about the centre is a local measure, not a physical
 * volume: it is exactly unchanged when the patch moves rigidly with the joint, and it drops where skinning collapses
 * the joint (the "candy wrapper" of linear blending under twist, the inside of a bent elbow or knee).
 */
const JOINTS: Array<{ joint: string; bones: string[]; centre: string; sided: boolean }> = [
  { joint: 'shoulder', bones: ['clavicle', 'shoulder01', 'upperarm01'], centre: 'upperarm01', sided: true },
  { joint: 'elbow', bones: ['upperarm02', 'lowerarm01'], centre: 'lowerarm01', sided: true },
  { joint: 'wrist', bones: ['lowerarm02', 'wrist'], centre: 'wrist', sided: true },
  { joint: 'spine', bones: ['spine01', 'spine02', 'spine03', 'spine04'], centre: 'spine03', sided: false },
  { joint: 'hip', bones: ['pelvis', 'upperleg01'], centre: 'upperleg01', sided: true },
  { joint: 'knee', bones: ['upperleg02', 'lowerleg01'], centre: 'lowerleg01', sided: true },
  { joint: 'ankle', bones: ['lowerleg02', 'foot'], centre: 'foot', sided: true },
];

export interface JointPatch {
  name: string;
  tris: Int32Array;
  centre: number;
  bindVolume: number;
}

/** The joint patches of a body (joints whose bones the rig lacks are left out). */
export function jointPatches(rig: SkinRig, topo: C10Topology, bind: ArrayLike<number>): JointPatch[] {
  const index = new Map(rig.bones.map((n, i) => [n, i] as [string, number]));
  const out: JointPatch[] = [];
  for (const j of JOINTS)
    for (const side of j.sided ? ['.L', '.R'] : ['']) {
      const bones = new Set(j.bones.map((b) => b + side));
      const centre = index.get(j.centre + side);
      if (centre === undefined) continue;
      const tris: number[] = [];
      for (let t = 0; t < topo.tris.length / 3; t++) if (bones.has(topo.faceBone[topo.triFace[t]])) tris.push(topo.tris[t * 3], topo.tris[t * 3 + 1], topo.tris[t * 3 + 2]);
      if (!tris.length) continue;
      const patch = { name: j.joint + side, tris: Int32Array.from(tris), centre, bindVolume: 0 };
      patch.bindVolume = patchVolume(bind, patch.tris, rig.rest, centre);
      out.push(patch);
    }
  return out;
}

/** Signed volume of a patch about the head of bone `centre` in the given armature-space bone matrices. */
export function patchVolume(X: ArrayLike<number>, tris: Int32Array, bones: ArrayLike<number>, centre: number): number {
  const px = bones[centre * 16 + 3],
    py = bones[centre * 16 + 7],
    pz = bones[centre * 16 + 11];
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

/** Per-part hybrid used by the benchmark: DQS where joints twist and bend widely, LBS on hands and feet. */
export const BENCH_HYBRID_BY_PART: Record<string, number> = { 'hand.L': 0, 'hand.R': 0, 'foot.L': 0, 'foot.R': 0 };

export function benchSkinning(id: string, ex: RigExport, log: Log): Record<string, unknown> {
  const body = bodyFromExport(ex);
  const prepared = prepareBody(body);
  const G = ex.generated;
  const ref = referenceMeasures(ex);
  const topo = c10Topology(G.faces, ex.labels, G.bind);
  const index = new Map(G.rig.bones.map((n, i) => [n, i] as [string, number]));
  const bindVolume = volume(G.bind, topo.tris);
  const joints = jointPatches(G.rig, topo, G.bind);
  const variants: Array<{ name: string; config: DeformationConfigInput }> = [
    ...SKINNING_MODES.filter((m) => m !== 'hybrid').map((m) => ({ name: m, config: { skinning: m, correctives: [] } as DeformationConfigInput })),
    { name: 'hybrid-0.5', config: { skinning: 'hybrid', hybridDefault: 0.5, correctives: [] } },
    { name: 'hybrid-by-part', config: { skinning: 'hybrid', hybridByPart: BENCH_HYBRID_BY_PART, correctives: [] } },
    ...SKINNING_MODES.filter((m) => m !== 'hybrid').map((m) => ({ name: `${m}+correctives`, config: { skinning: m } as DeformationConfigInput })),
    { name: 'hybrid-by-part+correctives', config: { skinning: 'hybrid', hybridByPart: BENCH_HYBRID_BY_PART } },
  ];
  const rows = variants.map(({ name, config: input }) => {
    const config = deformationConfig(input);
    let pass = 0;
    let skinMs = 0,
      corrMs = 0,
      vsBlender = 0;
    const poses: Record<string, unknown> = {};
    let worstJoint = { joint: '', pose: '', change: 0 };
    for (const p of POSES) {
      const t0 = performance.now();
      const { skinned } = skinPose(prepared, config, G.poses[p].boneMatrices);
      skinMs += performance.now() - t0;
      const d = deformPose(prepared, config, { name: p, boneMatrices: G.poses[p].boneMatrices });
      corrMs += d.correctives.reduce((s, c) => s + c.ms, 0);
      vsBlender = Math.max(vsBlender, maxDiff(skinned, G.poses[p].blenderDqs));
      const m = measureC10Pose(topo, d.positions, G.rig.rest, G.poses[p].boneMatrices, index);
      const c = c10Pass(m, ref[p]);
      pass += count(c);
      poses[p] = {
        foldedFaces: m.foldedFaces,
        newIntersections: m.newIntersections,
        edgeMin: m.edgeStretch.min,
        edgeMax: m.edgeStretch.max,
        volumeChange: +(volume(d.positions, topo.tris) / bindVolume - 1).toFixed(4),
        jointVolumeChange: Object.fromEntries(
          joints.map((j) => {
            const change = patchVolume(d.positions, j.tris, G.poses[p].boneMatrices, j.centre) / j.bindVolume - 1;
            if (change < worstJoint.change) worstJoint = { joint: j.name, pose: p, change };
            return [j.name, +change.toFixed(4)];
          }),
        ),
        fails: Object.entries(c)
          .filter(([, v]) => !v)
          .map(([k]) => k),
      };
    }
    log(
      `${id} ${name.padEnd(28)} C10 ${pass}/24  max |skinned − Blender DQS| ${(vsBlender * 1000).toFixed(2)} mm  skinning ${(skinMs / POSES.length).toFixed(0)} ms/pose  correctives ${(corrMs / POSES.length).toFixed(0)} ms/pose  worst joint volume ${(worstJoint.change * 100).toFixed(1)} % (${worstJoint.joint} ${worstJoint.pose})`,
    );
    return {
      variant: name,
      config: input,
      c10Pass: pass,
      maxSkinnedVsBlenderDqsMm: +(vsBlender * 1000).toFixed(3),
      skinningMsPerPose: +(skinMs / POSES.length).toFixed(1),
      correctivesMsPerPose: +(corrMs / POSES.length).toFixed(1),
      worstJointVolumeChange: { ...worstJoint, change: +worstJoint.change.toFixed(4) },
      poses,
    };
  });
  return { id, vertices: G.bind.length / 3, maxInfluences: G.weights.stride, reference: 'reference body, Blender DQS (production C10 reference)', rows };
}

/** Interpolate two poses' local bases (rotation by slerp, location linearly) and rebuild armature matrices. */
export function interpolatePose(rig: SkinRig, a: ArrayLike<number>, b: ArrayLike<number>, t: number): Float64Array {
  const A = localBases(rig, a),
    B = localBases(rig, b);
  const out = restBases(rig);
  for (let i = 0; i < rig.bones.length; i++) {
    const qa = basisRotation(A, i);
    let qb = basisRotation(B, i);
    const dot = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
    if (dot < 0) qb = [-qb[0], -qb[1], -qb[2], -qb[3]];
    // slerp via the log of the relative rotation
    const rel: Quat = mulQ(conjQ(qa), qb);
    const v = quatLog(rel[0] < 0 ? [-rel[0], -rel[1], -rel[2], -rel[3]] : rel);
    const q = mulQ(qa, quatExp([v[0] * t, v[1] * t, v[2] * t]));
    const m = mat4FromQuat(q);
    m[3] = A[i * 16 + 3] + (B[i * 16 + 3] - A[i * 16 + 3]) * t;
    m[7] = A[i * 16 + 7] + (B[i * 16 + 7] - A[i * 16 + 7]) * t;
    m[11] = A[i * 16 + 11] + (B[i * 16 + 11] - A[i * 16 + 11]) * t;
    out.set(m, i * 16);
  }
  return poseFromBases(rig, out);
}

function mulQ(a: Quat, b: Quat): Quat {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}
const conjQ = (q: Quat): Quat => [q[0], -q[1], -q[2], -q[3]];

/** Mulberry32: a small seeded generator, so a "random" pose sequence is the same on every run with the same seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The three keyframes of the seeded random sequence of {@link temporalSequence}: each a blend of two C10 poses picked,
 * with its blend weight, by {@link seededRandom}.
 */
export function randomKeys(ex: RigExport, seed: number): Array<{ a: string; b: string; t: number; pose: Float64Array }> {
  const rig = ex.generated.rig;
  const poseNames = Object.keys(ex.generated.poses).sort();
  const random = seededRandom(seed);
  const keys: Array<{ a: string; b: string; t: number; pose: Float64Array }> = [];
  for (let k = 0; k < 3; k++) {
    const a = poseNames[Math.floor(random() * poseNames.length)];
    const b = poseNames[Math.floor(random() * poseNames.length)];
    const t = +random().toFixed(3);
    keys.push({ a, b, t, pose: interpolatePose(rig, ex.generated.poses[a].boneMatrices, ex.generated.poses[b].boneMatrices, t) });
  }
  return keys;
}

/**
 * Temporal continuity: deform `frames` + 1 frames from the bind pose to each target pose (and from one pose to
 * another) and report, per frame step, the largest change of the correction field (corrected − skinned) against the
 * largest skinned motion. A corrective that jumps (switches on or off between two nearly equal poses) shows as a
 * correction change much larger than the motion. Each frame is also deformed twice to check repeatability
 * (bit-identical positions). The last sequence passes through three keyframes, each a blend of two C10 poses picked,
 * with its blend weight, by a generator seeded with `seed`: randomized, but the same on every run.
 */
export function temporalSequence(
  id: string,
  ex: RigExport,
  frames: number,
  log: Log,
  models: Record<string, PoseSpaceModel> = {},
  configInput: DeformationConfigInput = {},
  seed = 1,
): Record<string, unknown> {
  const prepared = prepareBody(bodyFromExport(ex));
  const config = deformationConfig(configInput);
  const rig = ex.generated.rig;
  const keys = randomKeys(ex, seed);
  const sequences: Array<{ name: string; keys: ArrayLike<number>[]; perSegment: number; keyframes?: Array<{ a: string; b: string; t: number }> }> = [
    { name: 'bind→sit', keys: [rig.rest, ex.generated.poses.sit.boneMatrices], perSegment: frames },
    { name: 'bind→P0', keys: [rig.rest, ex.generated.poses.P0.boneMatrices], perSegment: frames },
    { name: 'stand→walk', keys: [ex.generated.poses.stand.boneMatrices, ex.generated.poses.walk.boneMatrices], perSegment: frames },
    { name: `random(seed ${seed})`, keys: keys.map((k) => k.pose), perSegment: Math.max(1, Math.round(frames / 2)), keyframes: keys.map(({ a, b, t }) => ({ a, b, t })) },
  ];
  const out = sequences.map((s) => {
    const total = s.perSegment * (s.keys.length - 1);
    const poseAt = (f: number): Float64Array => {
      const seg = Math.min(Math.floor(f / s.perSegment), s.keys.length - 2);
      return interpolatePose(rig, s.keys[seg], s.keys[seg + 1], (f - seg * s.perSegment) / s.perSegment);
    };
    let prevCorr: Float64Array | null = null,
      prevSkin: Float64Array | null = null;
    let worstRatio = 0,
      worstJump = 0,
      repeatable = true;
    const steps: Array<{ frame: number; motionMm: number; correctionChangeMm: number; maxCorrectionMm: number }> = [];
    for (let f = 0; f <= total; f++) {
      const pose = poseAt(f);
      const d = deformPose(prepared, config, { name: `${s.name}#${f}`, boneMatrices: pose }, models);
      if (f % 6 === 0 && hashNumbers(deformPose(prepared, config, { name: 'again', boneMatrices: pose }, models).positions) !== hashNumbers(d.positions)) repeatable = false;
      const { skinned } = skinPose(prepared, config, pose);
      const corr = new Float64Array(skinned.length);
      for (let i = 0; i < corr.length; i++) corr[i] = d.positions[i] - skinned[i];
      if (prevCorr && prevSkin) {
        const motion = maxDiff(skinned, prevSkin);
        const change = maxDiff(corr, prevCorr);
        worstJump = Math.max(worstJump, change);
        worstRatio = Math.max(worstRatio, change / Math.max(motion, 1e-6));
        steps.push({ frame: f, motionMm: +(motion * 1000).toFixed(2), correctionChangeMm: +(change * 1000).toFixed(2), maxCorrectionMm: +(d.maxCorrection * 1000).toFixed(2) });
      }
      prevCorr = corr;
      prevSkin = skinned;
    }
    log(`${id} ${s.name.padEnd(11)} ${total} steps: largest correction change ${(worstJump * 1000).toFixed(2)} mm per frame; worst change/motion ${worstRatio.toFixed(2)}; repeatable ${repeatable}`);
    return {
      sequence: s.name,
      frames: total,
      ...(s.keyframes ? { seed, keyframes: s.keyframes } : {}),
      worstCorrectionChangeMm: +(worstJump * 1000).toFixed(3),
      worstChangeToMotion: +worstRatio.toFixed(3),
      repeatable,
      steps,
    };
  });
  return { id, correctives: config.correctives.map((c) => c.id), sequences: out };
}

/**
 * Jump probe: one frame step (frame − 1 → frame of `frames`) of the sequence `from` → `to` (`from` may be `bind`),
 * split into `sub` sub-steps and deformed with the configured stack and with each of its correctives alone. Per
 * sub-step it reports the largest change of the correction field, the vertex and bone where it happens, the skin
 * motion of that vertex over the sub-step, and the vertex's correction before and after. A corrective that is
 * continuous in the pose has sub-step changes that shrink with the sub-step; a switch puts a change much larger than
 * the vertex's own motion into one sub-step, however small the sub-step is. The corrective diagnostics at both ends of
 * the largest sub-step say which decision changed (guard rounds, pairs, accepted steps).
 */
export function jumpProbe(
  id: string,
  ex: RigExport,
  probe: { from: string; to: string; frame: number },
  log: Log,
  frames = 24,
  sub = 8,
  configInput: DeformationConfigInput = {},
): Record<string, unknown> {
  const prepared = prepareBody(bodyFromExport(ex));
  const rig = ex.generated.rig;
  const poseOf = (name: string): ArrayLike<number> => {
    if (name === 'bind') return rig.rest;
    const p = ex.generated.poses[name];
    if (!p) throw new Error(`jump probe: ${id} has no pose ${name}`);
    return p.boneMatrices;
  };
  // `random:<seed>` probes the seeded random sequence of temporalSequence (two segments of frames / 2 each); `to` is ignored.
  const randomSeed = probe.from.startsWith('random') ? Number(probe.from.split(':')[1] ?? 1) : null;
  if (randomSeed !== null && !Number.isInteger(randomSeed)) throw new Error(`jump probe: random seed must be an integer (${probe.from})`);
  const perSegment = Math.max(1, Math.round(frames / 2));
  const total = randomSeed === null ? frames : perSegment * 2;
  if (!Number.isInteger(probe.frame) || probe.frame < 1 || probe.frame > total) throw new Error(`jump probe: frame must be 1–${total}`);
  const keys = randomSeed === null ? [poseOf(probe.from), poseOf(probe.to)] : randomKeys(ex, randomSeed).map((k) => k.pose);
  const poseAt = (f: number): Float64Array => {
    if (randomSeed === null) return interpolatePose(rig, keys[0], keys[1], f / frames);
    const seg = Math.min(Math.floor(f / perSegment), keys.length - 2);
    return interpolatePose(rig, keys[seg], keys[seg + 1], (f - seg * perSegment) / perSegment);
  };
  const stack = deformationConfig(configInput);
  const variants = [
    { name: stack.correctives.map((c) => c.id).join(' + ') || 'none', config: stack },
    ...(stack.correctives.length > 1 ? stack.correctives.map((c) => ({ name: `${c.id} alone`, config: { ...stack, correctives: [c] } })) : []),
  ];
  const mm = (x: number): number => +(x * 1000).toFixed(3);
  const configs = variants.map(({ name, config }) => {
    let prev: { corr: Float64Array; skinned: Float64Array; correctives: unknown[] } | null = null;
    const subSteps: Array<Record<string, unknown>> = [];
    let worst: Record<string, unknown> & { changeMm: number } = { changeMm: -1 };
    for (let s = 0; s <= sub; s++) {
      const t = (probe.frame - 1 + s / sub) / total;
      const pose = poseAt(probe.frame - 1 + s / sub);
      const d = deformPose(prepared, config, { name: `${probe.from}→${probe.to}@${t}`, boneMatrices: pose });
      const { skinned } = skinPose(prepared, config, pose);
      const corr = new Float64Array(skinned.length);
      for (let i = 0; i < corr.length; i++) corr[i] = d.positions[i] - skinned[i];
      const correctives = d.correctives.map((c) => ({ id: c.id, movedVertices: c.movedVertices, maxMm: mm(c.maxDisplacement), detail: c.detail }));
      if (prev) {
        let best = 0,
          bv = 0;
        for (let v = 0; v < corr.length / 3; v++) {
          const c = Math.hypot(corr[v * 3] - prev.corr[v * 3], corr[v * 3 + 1] - prev.corr[v * 3 + 1], corr[v * 3 + 2] - prev.corr[v * 3 + 2]);
          if (c > best) {
            best = c;
            bv = v;
          }
        }
        const len = (x: Float64Array, v: number): number => Math.hypot(x[v * 3], x[v * 3 + 1], x[v * 3 + 2]);
        const motion = Math.hypot(skinned[bv * 3] - prev.skinned[bv * 3], skinned[bv * 3 + 1] - prev.skinned[bv * 3 + 1], skinned[bv * 3 + 2] - prev.skinned[bv * 3 + 2]);
        const row = {
          t0: +((probe.frame - 1 + (s - 1) / sub) / total).toFixed(6),
          t1: +t.toFixed(6),
          changeMm: mm(best),
          vertex: bv,
          bone: ex.labels[bv],
          vertexMotionMm: mm(motion),
          correctionBeforeMm: mm(len(prev.corr, bv)),
          correctionAfterMm: mm(len(corr, bv)),
        };
        subSteps.push(row);
        if (row.changeMm > worst.changeMm) worst = { ...row, before: prev.correctives, after: correctives };
      }
      prev = { corr, skinned, correctives };
    }
    const changeSum = subSteps.reduce((sum, r) => sum + (r.changeMm as number), 0);
    const largestShare = changeSum > 0 ? +(worst.changeMm / changeSum).toFixed(3) : 0;
    log(
      `${id} ${randomSeed === null ? `${probe.from}→${probe.to}` : `random(seed ${randomSeed})`} frame ${probe.frame}/${total} ${name}: sub-step changes ${subSteps.map((r) => (r.changeMm as number).toFixed(2)).join(' ')} mm; largest ${worst.changeMm.toFixed(2)} mm at ${String(worst.bone)} (vertex motion ${Number(worst.vertexMotionMm).toFixed(2)} mm, correction ${Number(worst.correctionBeforeMm).toFixed(2)} → ${Number(worst.correctionAfterMm).toFixed(2)} mm)`,
    );
    return { correctives: name, subSteps, largestShare, worst };
  });
  return { id, from: probe.from, to: randomSeed === null ? probe.to : null, frame: probe.frame, frames: total, sub, configs };
}

// ---------------------------------------------------------------------------------------------------------------------
// Pose-space corrective on a procedural grid

type V3 = [number, number, number];

function rot3(m: ArrayLike<number>, o: number): number[] {
  return [m[o], m[o + 1], m[o + 2], m[o + 4], m[o + 5], m[o + 6], m[o + 8], m[o + 9], m[o + 10]];
}

/** Basis (bone-local rotation) that turns a bone, whose parents are at rest, about armature axes by the given angles. */
function worldTurnBasis(rig: SkinRig, bone: number, turns: Array<{ axis: V3; angle: number }>): Float64Array {
  let W: Float64Array = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  for (const t of turns) W = mul4(mat4FromQuat(quatExp([t.axis[0] * t.angle, t.axis[1] * t.angle, t.axis[2] * t.angle])), W);
  const R = rot3(rig.rest, bone * 16);
  // R_local = R_restᵀ · W · R_rest
  const out = new Float64Array(16);
  out[15] = 1;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) s += R[k * 3 + i] * W[k * 4 + l] * R[l * 3 + j];
      out[i * 4 + j] = s;
    }
  return out;
}

/** Sign that makes a turn about `axis` move the bone's tip along `towards` (armature space). */
function turnSign(rig: SkinRig, bone: number, axis: V3, towards: V3): number {
  const R = rot3(rig.rest, bone * 16);
  const dir: V3 = [R[1], R[4], R[7]]; // bone Y axis (head → tail)
  const cross: V3 = [axis[1] * dir[2] - axis[2] * dir[1], axis[2] * dir[0] - axis[0] * dir[2], axis[0] * dir[1] - axis[1] * dir[0]];
  return cross[0] * towards[0] + cross[1] * towards[1] + cross[2] * towards[2] >= 0 ? 1 : -1;
}

const DEG = Math.PI / 180;

/** The procedural training grid: legs (flexion × abduction, both legs and each alone) and each arm (lowering × swing). */
export function trainingGrid(rig: SkinRig): Array<{ name: string; region: 'hips' | 'shoulder.L' | 'shoulder.R'; pose: Float64Array }> {
  const idx = (n: string): number => {
    const i = rig.bones.indexOf(n);
    if (i < 0) throw new Error(`training grid: bone ${n} missing`);
    return i;
  };
  const out: Array<{ name: string; region: 'hips' | 'shoulder.L' | 'shoulder.R'; pose: Float64Array }> = [];
  const X: V3 = [1, 0, 0],
    Y: V3 = [0, 1, 0];
  const leg = (side: 'L' | 'R', flex: number, abd: number): Float64Array => {
    const b = idx(`upperleg01.${side}`);
    const sx = side === 'L' ? 1 : -1;
    return worldTurnBasis(rig, b, [
      { axis: X, angle: turnSign(rig, b, X, [0, -1, 0]) * flex * DEG },
      { axis: Y, angle: turnSign(rig, b, Y, [sx, 0, 0]) * abd * DEG },
    ]);
  };
  const flexes = [0, 30, 60, 90, 110],
    abds = [-8, 0, 15];
  for (const f of flexes)
    for (const a of abds) {
      if (f === 0 && a === 0) continue;
      const bases = restBases(rig);
      bases.set(leg('L', f, a), idx('upperleg01.L') * 16);
      bases.set(leg('R', f, a), idx('upperleg01.R') * 16);
      out.push({ name: `legs f${f} a${a}`, region: 'hips', pose: poseFromBases(rig, bases) });
    }
  for (const side of ['L', 'R'] as const)
    for (const f of [30, 60, 90]) {
      const bases = restBases(rig);
      bases.set(leg(side, f, 0), idx(`upperleg01.${side}`) * 16);
      out.push({ name: `leg.${side} f${f}`, region: 'hips', pose: poseFromBases(rig, bases) });
    }
  for (const side of ['L', 'R'] as const) {
    const b = idx(`upperarm01.${side}`);
    for (const down of [0, 15, 30, 45, 55])
      for (const swing of [-20, 0, 25, 50]) {
        if (down === 0 && swing === 0) continue;
        const bases = restBases(rig);
        bases.set(
          worldTurnBasis(rig, b, [
            { axis: Y, angle: turnSign(rig, b, Y, [0, 0, -1]) * down * DEG },
            { axis: X, angle: turnSign(rig, b, X, [0, -1, 0]) * swing * DEG },
          ]),
          b * 16,
        );
        out.push({ name: `arm.${side} d${down} s${swing}`, region: `shoulder.${side}`, pose: poseFromBases(rig, bases) });
      }
  }
  return out;
}

function regionVertices(prepared: PreparedBody, region: string): number[] {
  const out: number[] = [];
  const { parts, body } = prepared;
  for (let v = 0; v < parts.length; v++) {
    const p = parts[v];
    const x = body.bind[v * 3];
    if (region === 'hips' && (p === 'pelvis' || p === 'leg.L' || p === 'leg.R')) out.push(v);
    if (region === 'shoulder.L' && (p === 'arm.L' || (p === 'torso' && x > 0))) out.push(v);
    if (region === 'shoulder.R' && (p === 'arm.R' || (p === 'torso' && x <= 0))) out.push(v);
  }
  return out;
}

export const PSD_DRIVERS: Record<string, string[]> = { hips: ['upperleg01.L', 'upperleg01.R'], 'shoulder.L': ['upperarm01.L'], 'shoulder.R': ['upperarm01.R'] };

export function psdExperiment(id: string, ex: RigExport, log: Log): { model: PoseSpaceModel; report: Record<string, unknown> } {
  const prepared = prepareBody(bodyFromExport(ex));
  const teacher = deformationConfig({});
  const rig = ex.generated.rig;
  const grid = trainingGrid(rig);
  const t0 = performance.now();
  const samples = new Map<string, TrainingSample[]>();
  const touched = new Map<string, Set<number>>();
  for (const g of grid) {
    const { skinned, rotations } = skinPose(prepared, teacher, g.pose);
    const d = deformPose(prepared, teacher, { name: g.name, boneMatrices: g.pose });
    const list = samples.get(g.region) ?? [];
    list.push({ name: g.name, boneMatrices: g.pose, skinned, corrected: d.positions, rotations });
    samples.set(g.region, list);
    const set = touched.get(g.region) ?? new Set<number>();
    for (let v = 0; v < skinned.length / 3; v++)
      if (skinned[v * 3] !== d.positions[v * 3] || skinned[v * 3 + 1] !== d.positions[v * 3 + 1] || skinned[v * 3 + 2] !== d.positions[v * 3 + 2]) set.add(v);
    touched.set(g.region, set);
  }
  const teacherMs = (performance.now() - t0) / grid.length;
  const regions = Object.keys(PSD_DRIVERS).map((name) => {
    const allowed = new Set(regionVertices(prepared, name));
    const vertices = [...(touched.get(name) ?? [])].filter((v) => allowed.has(v)).sort((a, b) => a - b);
    const spec: PoseSpaceRegionSpec = { name, drivers: PSD_DRIVERS[name], vertices };
    return { spec, samples: samples.get(name) ?? [] };
  });
  const model = trainPoseSpace(
    rig,
    prepared.identity,
    teacher.correctives.map((c) => ({ id: c.id, version: c.version })),
    regions,
    DEFAULT_POSE_SPACE_TRAINING,
  );
  log(
    `${id} pose-space: ${grid.length} training poses (teacher ${teacherMs.toFixed(0)} ms/pose); regions ${model.regions.map((r) => `${r.name} ${r.vertices.length} v / ${r.rbf.centers.length / r.rbf.dim} samples`).join(', ')}`,
  );
  // held-out evaluation on the C10 poses
  const ref = referenceMeasures(ex);
  const G = ex.generated;
  const topo = c10Topology(G.faces, ex.labels, G.bind);
  const index = new Map(rig.bones.map((n, i) => [n, i] as [string, number]));
  const psdConfig = deformationConfig({ correctives: [] });
  let passTeacher = 0,
    passPsd = 0,
    passNone = 0;
  const poses = POSES.map((p) => {
    const t = deformPose(prepared, teacher, { name: p, boneMatrices: G.poses[p].boneMatrices });
    const { skinned, rotations } = skinPose(prepared, psdConfig, G.poses[p].boneMatrices);
    const t1 = performance.now();
    const e = evaluatePoseSpace(model, rig, G.poses[p].boneMatrices, rotations, skinned);
    const psdMs = performance.now() - t1;
    let err = 0,
      sq = 0,
      n = 0;
    for (const r of model.regions)
      for (const v of r.vertices) {
        const d = Math.hypot(e.positions[v * 3] - t.positions[v * 3], e.positions[v * 3 + 1] - t.positions[v * 3 + 1], e.positions[v * 3 + 2] - t.positions[v * 3 + 2]);
        err = Math.max(err, d);
        sq += d * d;
        n++;
      }
    const mt = measureC10Pose(topo, t.positions, rig.rest, G.poses[p].boneMatrices, index);
    const mp = measureC10Pose(topo, e.positions, rig.rest, G.poses[p].boneMatrices, index);
    const m0 = measureC10Pose(topo, skinned, rig.rest, G.poses[p].boneMatrices, index);
    const ct = count(c10Pass(mt, ref[p])),
      cp = count(c10Pass(mp, ref[p])),
      c0 = count(c10Pass(m0, ref[p]));
    passTeacher += ct;
    passPsd += cp;
    passNone += c0;
    log(
      `${id} ${p.padEnd(9)} PSD vs teacher: max ${(err * 1000).toFixed(2)} mm, rms ${((Math.sqrt(sq / Math.max(n, 1)) * 1000) as number).toFixed(2)} mm; C10 none ${c0}/4 teacher ${ct}/4 PSD ${cp}/4; ${psdMs.toFixed(0)} ms; ${e.regions.map((r) => `${r.name} d=${r.distance.toFixed(2)}${r.outOfRange ? ' OUT' : ''}`).join(' ')}`,
    );
    return {
      pose: p,
      maxErrorMm: +(err * 1000).toFixed(3),
      rmsErrorMm: +(Math.sqrt(sq / Math.max(n, 1)) * 1000).toFixed(3),
      c10: { none: c0, teacher: ct, psd: cp },
      psdMs: +psdMs.toFixed(1),
      regions: e.regions.map((r) => ({ ...r, distance: +r.distance.toFixed(3), maxActivation: +r.maxActivation.toFixed(3) })),
    };
  });
  log(`${id} C10 (24 checks): skinning only ${passNone}, teacher ${passTeacher}, pose-space ${passPsd}`);
  return {
    model,
    report: {
      id,
      trainingPoses: grid.length,
      teacherMsPerPose: +teacherMs.toFixed(1),
      training: DEFAULT_POSE_SPACE_TRAINING,
      drivers: PSD_DRIVERS,
      regions: model.regions.map((r) => ({ name: r.name, vertices: r.vertices.length, samples: r.rbf.centers.length / r.rbf.dim })),
      c10: { skinningOnly: passNone, teacher: passTeacher, poseSpace: passPsd },
      poses,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Performance and scaling

/**
 * One level of linear subdivision of a body for the scaling benchmark: every polygon of n corners becomes n quads
 * through its edge midpoints and centroid. Positions are interpolated linearly (the shape is unchanged, only denser);
 * a new vertex's weights are the mean of its sources' weights, cut to the `stride` largest and renormalised; its label
 * is its largest weight's bone.
 */
export function subdivideBody(body: DeformationBody): DeformationBody {
  const { bind, faces, weights, rig } = body;
  const nv = bind.length / 3;
  const pos: number[] = Array.from(bind);
  const sources: number[][] = Array.from({ length: nv }, (_, v) => [v]);
  const edgeVertex = new Map<number, number>();
  const add = (src: number[]): number => {
    const v = pos.length / 3;
    for (let c = 0; c < 3; c++) pos.push(src.reduce((s, u) => s + bind[u * 3 + c], 0) / src.length);
    sources.push(src);
    return v;
  };
  const mid = (a: number, b: number): number => {
    const key = Math.min(a, b) * nv + Math.max(a, b);
    let m = edgeVertex.get(key);
    if (m === undefined) {
      m = add([a, b]);
      edgeVertex.set(key, m);
    }
    return m;
  };
  const out: number[][] = [];
  for (const f of faces) {
    const c = add([...f]);
    for (let i = 0; i < f.length; i++) out.push([f[i], mid(f[i], f[(i + 1) % f.length]), c, mid(f[(i + f.length - 1) % f.length], f[i])]);
  }
  const n = pos.length / 3;
  const stride = weights.stride;
  const index = new Int32Array(n * stride).fill(-1);
  const value = new Float64Array(n * stride);
  const labels: string[] = new Array(n);
  for (let v = 0; v < n; v++) {
    const acc = new Map<number, number>();
    for (const u of sources[v])
      for (let k = 0; k < stride; k++) {
        const b = weights.index[u * stride + k];
        if (b >= 0) acc.set(b, (acc.get(b) ?? 0) + weights.value[u * stride + k] / sources[v].length);
      }
    const top = [...acc].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, stride);
    const sum = top.reduce((s, [, w]) => s + w, 0) || 1;
    top.forEach(([b, w], k) => {
      index[v * stride + k] = b;
      value[v * stride + k] = w / sum;
    });
    labels[v] = v < nv ? body.labels[v] : top.length ? rig.bones[top[0][0]] : body.labels[sources[v][0]];
  }
  return { rig, weights: { stride, index, value }, bind: Float64Array.from(pos), faces: out, labels };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/**
 * Timing and memory of one body: preparation, skinning per mode, each corrective and the corrective stack per pose
 * (median of `repeats` runs), the stack's cost as correctives are added, and one level of subdivision (four times
 * the polygons) for mesh-density scaling. Single-threaded CPU, as everywhere in the engine.
 */
export function perfScaling(id: string, ex: RigExport, log: Log, repeats = 3, poses: readonly string[] = ['P0', 'sit', 'overhead']): Record<string, unknown> {
  const mem = () => process.memoryUsage();
  const m0 = mem();
  const body = bodyFromExport(ex);
  let t = performance.now();
  const prepared = prepareBody(body);
  const prepareMs = performance.now() - t;
  const m1 = mem();
  const G = ex.generated;
  const nv = body.bind.length / 3;
  const time = (f: () => void): number => {
    const ts: number[] = [];
    for (let r = 0; r < repeats; r++) {
      const s = performance.now();
      f();
      ts.push(performance.now() - s);
    }
    return +median(ts).toFixed(2);
  };
  const stacks: Array<{ name: string; config: DeformationConfigInput }> = [
    { name: 'skinning only', config: { correctives: [] } },
    { name: 'tension-relax', config: { correctives: [{ id: 'tension-relax', version: DEFAULT_CORRECTIVES[0].version }] } },
    { name: 'skin-contact', config: { correctives: [{ id: 'skin-contact', version: DEFAULT_CORRECTIVES[1].version }] } },
    { name: 'tension-relax + skin-contact (default)', config: {} },
  ];
  const perPose = poses.map((p) => {
    const bm = G.poses[p].boneMatrices;
    const skinning = Object.fromEntries(SKINNING_MODES.filter((m) => m !== 'hybrid').map((m) => [m, time(() => skinPose(prepared, deformationConfig({ skinning: m, correctives: [] }), bm))]));
    const stack = Object.fromEntries(stacks.map((s) => [s.name, time(() => deformPose(prepared, deformationConfig(s.config), { name: p, boneMatrices: bm }))]));
    const d = deformPose(prepared, deformationConfig({}), { name: p, boneMatrices: bm });
    log(`${id} ${p.padEnd(9)} skinning ${JSON.stringify(skinning)} ms; stacks ${JSON.stringify(stack)} ms`);
    return { pose: p, skinningMs: skinning, stackMs: stack, correctives: d.correctives.map((c) => ({ id: c.id, ms: +c.ms.toFixed(1), moved: c.movedVertices })) };
  });
  const m2 = mem();
  // mesh density: one subdivision level, the default stack on `sit`
  t = performance.now();
  const dense = subdivideBody(body);
  const densePrepared = prepareBody(dense);
  const densePrepareMs = performance.now() - t;
  const bm = G.poses.sit.boneMatrices;
  const denseSkin = time(() => skinPose(densePrepared, deformationConfig({ correctives: [] }), bm));
  t = performance.now();
  const dd = deformPose(densePrepared, deformationConfig({}), { name: 'sit', boneMatrices: bm });
  const denseStack = performance.now() - t;
  const baseSit = perPose.find((r) => r.pose === 'sit');
  const density = [
    {
      level: 0,
      vertices: nv,
      polygons: body.faces.length,
      skinningMs: baseSit?.skinningMs['dual-quaternion'],
      stackMs: baseSit?.stackMs['tension-relax + skin-contact (default)'],
      correctives: baseSit?.correctives,
    },
    {
      level: 1,
      vertices: dense.bind.length / 3,
      polygons: dense.faces.length,
      prepareMs: +densePrepareMs.toFixed(1),
      skinningMs: denseSkin,
      stackMs: +denseStack.toFixed(1),
      correctives: dd.correctives.map((c) => ({ id: c.id, ms: +c.ms.toFixed(1), moved: c.movedVertices, ...(c.detail as object) })),
    },
  ];
  log(`${id} density: level 0 ${nv} vertices, level 1 ${dense.bind.length / 3} vertices: skinning ${denseSkin} ms, stack ${denseStack.toFixed(0)} ms`);
  const mb = (x: number) => +(x / 1048576).toFixed(1);
  return {
    id,
    vertices: nv,
    polygons: body.faces.length,
    bones: body.rig.bones.length,
    maxInfluences: body.weights.stride,
    repeats,
    prepareMs: +prepareMs.toFixed(1),
    memoryMb: { prepareHeap: mb(m1.heapUsed - m0.heapUsed), prepareArrayBuffers: mb(m1.arrayBuffers - m0.arrayBuffers), afterPosesRss: mb(m2.rss) },
    perPose,
    density,
  };
}

/** The two stacks the joint benchmark compares: the default, and the default with joint-volume before skin-contact. */
export function jointBenchStacks(): Array<{ name: string; correctives: CorrectiveSpec[] }> {
  const d = DEFAULT_CORRECTIVES.map((c) => ({ ...c, options: { ...c.options } }));
  const jv: CorrectiveSpec = { id: JOINT_VOLUME_ID, version: JOINT_VOLUME_VERSION, enabled: true, options: {} };
  return [
    { name: 'dqs', correctives: [] },
    { name: 'dqs+default', correctives: d },
    { name: 'dqs+joint-volume', correctives: [d[0], jv, ...d.slice(1)] },
    { name: 'dqs+joint-volume-0.9', correctives: [d[0], { ...jv, options: { gain: 0.9 } }, ...d.slice(1)] },
  ];
}

/**
 * Joint benchmark (Stage III Part IV, D4/E1): per stack, the C10 checks of the six poses (mirror, production rule) and
 * the volume change of every joint patch (JOINT_REGIONS, both sides), worst per joint over the poses.
 */
export function jointBench(id: string, ex: RigExport, log: Log, stacks = jointBenchStacks()): Record<string, unknown> {
  const body = bodyFromExport(ex);
  const prepared = prepareBody(body);
  const G = ex.generated;
  const ref = referenceMeasures(ex);
  const topo = c10Topology(G.faces, ex.labels, G.bind);
  const index = new Map(G.rig.bones.map((n, i) => [n, i] as [string, number]));
  const { patches } = jointPatchData(
    { faces: G.faces, faceBone: prepared.faceBone, bones: G.rig.bones, rest: G.rig.rest, bind: G.bind, weights: G.weights },
    JOINT_REGIONS.map((r) => r.joint),
  );
  const rows = stacks.map(({ name, correctives }) => {
    const config = deformationConfig({ correctives });
    let pass = 0;
    let ms = 0;
    const fails: string[] = [];
    const worst: Record<string, { pose: string; change: number }> = {};
    const poses: Record<string, unknown> = {};
    for (const p of POSES) {
      const B = G.poses[p].boneMatrices;
      const d = deformPose(prepared, config, { name: p, boneMatrices: B });
      ms += d.correctives.reduce((s, c) => s + c.ms, 0);
      const m = measureC10Pose(topo, d.positions, G.rig.rest, B, index);
      const c = c10Pass(m, ref[p]);
      pass += count(c);
      for (const [k, v] of Object.entries(c)) if (!v) fails.push(`${p}.${k}`);
      const joints: Record<string, number> = {};
      for (const j of patches) {
        const change = volumeAbout(d.positions, j.tris, B[j.centre * 16 + 3], B[j.centre * 16 + 7], B[j.centre * 16 + 11]) / j.bindVolume - 1;
        joints[j.name] = +change.toFixed(4);
        const key = j.name.replace(/\.[LR]$/, '');
        if (!worst[key] || Math.abs(change) > Math.abs(worst[key].change)) worst[key] = { pose: p, change: +change.toFixed(4) };
      }
      poses[p] = { foldedFaces: m.foldedFaces, newIntersections: m.newIntersections, edgeMin: m.edgeStretch.min, edgeMax: m.edgeStretch.max, joints };
    }
    log(
      `${id} ${name.padEnd(18)} C10 ${pass}/24${fails.length ? ` (fails ${fails.join(' ')})` : ''}  correctives ${(ms / POSES.length).toFixed(0)} ms/pose  ` +
        Object.entries(worst)
          .filter(([k]) => !/^finger[2-5]$/.test(k))
          .map(([k, w]) => `${k} ${(w.change * 100).toFixed(1)}%`)
          .join(' '),
    );
    return {
      stack: name,
      correctives: correctives.map((c) => `${c.id}@${c.version}`),
      c10Pass: pass,
      c10Fails: fails,
      correctivesMsPerPose: +(ms / POSES.length).toFixed(1),
      worstJointChange: worst,
      poses,
    };
  });
  return { id, rows };
}
