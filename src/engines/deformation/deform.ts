/**
 * The deformation pipeline (Stage III Part III, global stage 4): skinning, then the corrective stack, for one body and
 * one pose.
 *
 *   bind positions ──skinning (config.skinning)──▶ skinned ──corrective 1──▶ … ──corrective n──▶ deformed
 *
 * Every corrective is a pure function of the body, the pose and its options (pose-space also of the model it is given),
 * identified by id and version; a config that names a version this build does not have, an option the corrective does
 * not know or an option value of the wrong kind is refused rather than silently reinterpreted. The fingerprint hashes
 * the options a config sets, not the defaults: a corrective's defaults belong to its version, so changing one needs a
 * version bump. The content of a pose-space model is in the run fingerprint (run.ts). Per-vertex skinning rotations (the
 * normalised blended dual quaternion rotation) are given to every corrective that needs the orientation skinning
 * gives the surface; for 'linear' skinning they are the same DQS rotations (LBS has no per-vertex rotation of its own).
 */
import { DeformationConfigSchema, type CorrectiveDiagnostics, type CorrectiveSpec, type DeformationConfig, type DeformationConfigInput, type PoseDeformation } from './contracts.js';
import { bodyIdentity, type BodyIdentity } from './fingerprint.js';
import { boneDualQuaternions, deformMatrices, skinDualQuaternion, skinHybrid, skinLinear, vertexRotations, type SkinRig, type SkinWeights } from './skinning.js';
import { meshTopology, partOfBone, type BodyPart, type MeshTopology } from './topology.js';
import { bodySupport, unsupportedReason, type BodySupport } from './support.js';
import { selfIntersectingPairs } from './tri-intersect.js';
import { invert4, mul4, rotation3Normalized } from './math.js';
import { DEFAULT_TENSION_RELAX, TENSION_RELAX_ID, TENSION_RELAX_VERSION, tensionRelax, type TensionRelaxOptions } from './correctives/tension-relax.js';
import { CONTACT_ID, CONTACT_VERSION, DEFAULT_CONTACT, resolveContacts, type ContactOptions } from './correctives/contact.js';
import { DEFAULT_TENSION_RELAX2, TENSION_RELAX2_VERSION, tensionRelax2, type TensionRelax2Options } from './correctives/tension-relax2.js';
import { DEFAULT_TENSION_RELAX3, TENSION_RELAX3_VERSION, tensionRelax3, type TensionRelax3Options } from './correctives/tension-relax3.js';
import { CONTACT2_VERSION, CONTACT21_VERSION, DEFAULT_CONTACT2, resolveContacts2, type Contact2Options } from './correctives/contact2.js';
import { CONTACT3_VERSION, DEFAULT_CONTACT3, prepareContact3, resolveContacts3, type Contact3Options, type Contact3Prepared } from './correctives/contact3.js';
import {
  CONTACT4_VERSION,
  CONTACT41_VERSION,
  DEFAULT_CONTACT4,
  DEFAULT_CONTACT41,
  prepareContact4,
  resolveContacts4,
  type Contact4Body,
  type Contact4Options,
  type Contact4Prepared,
} from './correctives/contact4.js';
import { POSE_SPACE_ID, POSE_SPACE_VERSION, evaluatePoseSpace, type PoseSpaceModel } from './correctives/pose-space.js';
import {
  DEFAULT_JOINT_VOLUME,
  JOINT_VOLUME_ID,
  JOINT_VOLUME_VERSION,
  JOINT_VOLUME11_VERSION,
  fadeFromHead,
  jointPatchData,
  jointVolume,
  type JointPatchData,
  type JointVolumeOptions,
} from './correctives/joint-volume.js';

/** A body as the engine needs it: rig, weights, bind positions, faces and each vertex's dominant bone. */
export interface DeformationBody {
  rig: SkinRig;
  weights: SkinWeights;
  bind: Float64Array;
  faces: number[][];
  labels: readonly string[];
}

export interface PreparedBody {
  body: DeformationBody;
  topo: MeshTopology;
  parts: BodyPart[];
  /** "i,j" keys of triangle pairs that intersect in the bind pose */
  bindPairs: Set<string>;
  /** rig bone index of each polygon face's dominant bone (most common vertex label, ties to the alphabetically first, as C10) */
  faceBone: Int32Array;
  identity: BodyIdentity;
  /** rig identity and measured-range check (support.ts) */
  support: BodySupport;
}

/** Dominant bone of each face, as the C10 measure picks it. */
function faceBones(faces: readonly (readonly number[])[], labels: readonly string[], bones: readonly string[]): Int32Array {
  const index = new Map(bones.map((b, i) => [b, i] as [string, number]));
  return Int32Array.from(
    faces.map((f) => {
      const count = new Map<string, number>();
      for (const v of f) count.set(labels[v], (count.get(labels[v]) ?? 0) + 1);
      const names = [...count.keys()].sort();
      let best = names[0];
      for (const n of names) if ((count.get(n) ?? 0) > (count.get(best) ?? 0)) best = n;
      const i = index.get(best);
      if (i === undefined) throw new Error(`deformation: label ${best} is not a bone of the rig`);
      return i;
    }),
  );
}

/** Each face's expected rotation in a pose: the normalised rotation of its dominant bone's pose · rest⁻¹ (9 per face). */
export function faceRotations(prepared: PreparedBody, boneMatrices: ArrayLike<number>): Float64Array {
  const { rig } = prepared.body;
  const byBone = new Map<number, number[]>();
  const out = new Float64Array(prepared.faceBone.length * 9);
  prepared.faceBone.forEach((b, k) => {
    let R = byBone.get(b);
    if (!R) {
      const D = mul4(Array.prototype.slice.call(boneMatrices, b * 16, b * 16 + 16), invert4(Array.prototype.slice.call(rig.rest, b * 16, b * 16 + 16)));
      R = Array.from(rotation3Normalized(D));
      byBone.set(b, R);
    }
    out.set(R, k * 9);
  });
  return out;
}

export function prepareBody(body: DeformationBody): PreparedBody {
  const nv = body.bind.length / 3;
  if (body.labels.length !== nv) throw new Error(`deformation: ${body.labels.length} labels for ${nv} vertices`);
  const support = bodySupport(body); // refuses an invalid hierarchy before anything reads the rig
  const topo = meshTopology(nv, body.faces);
  return {
    body,
    topo,
    parts: body.labels.map(partOfBone),
    bindPairs: new Set(selfIntersectingPairs(body.bind, topo.tris).map(([a, b]) => `${a},${b}`)),
    faceBone: faceBones(body.faces, body.labels, body.rig.bones),
    identity: bodyIdentity(body.bind, body.faces, body.weights, body.rig, body.labels),
    support,
  };
}

/**
 * Refuses a configuration whose enabled correctives cannot run as designed on the prepared body (support.ts). A
 * required correction never silently does nothing: the run stops with the reason.
 */
export function assertSupported(prepared: PreparedBody, config: DeformationConfig): void {
  for (const spec of config.correctives) {
    if (!spec.enabled) continue;
    const why = unsupportedReason(prepared.support, spec.id, resolvedOptions(spec));
    if (why) throw new Error(`deformation: corrective "${spec.id}@${spec.version}" cannot run on this body: ${why}`);
  }
}

/** Context a corrective runs in. */
export interface CorrectiveContext {
  prepared: PreparedBody;
  boneMatrices: ArrayLike<number>;
  /** skinned positions before any corrective */
  skinned: Float64Array;
  rotations: Float64Array;
  /** trained pose-space models by name (pose-space corrective only) */
  models: Readonly<Record<string, PoseSpaceModel>>;
}

interface CorrectiveRun {
  positions: Float64Array;
  detail: Record<string, unknown>;
  outOfRange?: string[];
}

interface CorrectiveImpl {
  version: string;
  defaults: Record<string, unknown>;
  run(ctx: CorrectiveContext, input: Float64Array, options: Record<string, unknown>): CorrectiveRun;
}

const TENSION_RELAX_1: CorrectiveImpl = {
  version: TENSION_RELAX_VERSION,
  defaults: { ...DEFAULT_TENSION_RELAX },
  run(ctx, input, options) {
    const r = tensionRelax(ctx.prepared.topo, ctx.prepared.body.bind, input, ctx.rotations, ctx.prepared.body.labels, options as unknown as TensionRelaxOptions);
    return { positions: r.positions, detail: { activeVertices: r.activeVertices, guardRoundsUsed: r.guardRoundsUsed, guardViolations: r.guardViolations } };
  },
};

const TENSION_RELAX_2: CorrectiveImpl = {
  version: TENSION_RELAX2_VERSION,
  defaults: { ...DEFAULT_TENSION_RELAX2 },
  run(ctx, input, options) {
    const r = tensionRelax2(ctx.prepared.topo, ctx.prepared.body.bind, input, ctx.rotations, ctx.prepared.body.labels, options as unknown as TensionRelax2Options);
    return { positions: r.positions, detail: { activeVertices: r.activeVertices, violations: r.violations, worstLogExcess: r.worstLogExcess } };
  },
};

const TENSION_RELAX_3: CorrectiveImpl = {
  version: TENSION_RELAX3_VERSION,
  defaults: { ...DEFAULT_TENSION_RELAX3 },
  run(ctx, input, options) {
    const r = tensionRelax3(ctx.prepared.topo, ctx.prepared.body.bind, input, ctx.rotations, ctx.prepared.body.labels, options as unknown as TensionRelax3Options);
    return { positions: r.positions, detail: { activeVertices: r.activeVertices, violations: r.violations, worstLogExcess: r.worstLogExcess } };
  },
};

const CONTACT_1: CorrectiveImpl = {
  version: CONTACT_VERSION,
  defaults: { ...DEFAULT_CONTACT },
  run(ctx, input, options) {
    const c = resolveContacts(
      ctx.prepared.topo,
      ctx.prepared.body.bind,
      input,
      ctx.rotations,
      ctx.prepared.parts,
      ctx.prepared.bindPairs,
      options as unknown as ContactOptions,
      faceRotations(ctx.prepared, ctx.boneMatrices),
    );
    return {
      positions: c.positions,
      detail: {
        pairsBefore: c.pairsBefore,
        pairsAfter: c.pairsAfter,
        iterations: c.iterations,
        stop: c.stop,
        byParts: c.byParts,
        clusterSteps: c.steps.length,
        acceptedSteps: c.steps.filter((s) => s.accepted).length,
      },
    };
  },
};

const CONTACT_2: CorrectiveImpl = {
  version: CONTACT2_VERSION,
  defaults: { ...DEFAULT_CONTACT2 },
  run(ctx, input, options) {
    const c = resolveContacts2(ctx.prepared.topo, ctx.prepared.body.bind, input, ctx.rotations, ctx.prepared.parts, ctx.prepared.bindPairs, options as unknown as Contact2Options);
    return {
      positions: c.positions,
      detail: { pairsBefore: c.pairsBefore, pairsAfter: c.pairsAfter, pairsByIteration: c.pairsByIteration, guarded: c.guarded, held: c.held, newFolds: c.newFolds },
    };
  },
};

/** Head vertices of a prepared body (body part `head`, as 4.x's head segment), for skin-contact 2.1.0 and joint-volume 1.1.0. */
const headPinCache = new WeakMap<PreparedBody, Uint8Array>();
function headPins(prepared: PreparedBody): Uint8Array {
  let r = headPinCache.get(prepared);
  if (!r) headPinCache.set(prepared, (r = Uint8Array.from(prepared.parts, (p) => (p === 'head' ? 1 : 0))));
  return r;
}

/**
 * skin-contact 2.1.0 (the default stack's since engine 0.6.0): 2.0.0 with the head pinned as in 3.0.0 and 4.x (head
 * vertices never test and never move; contact2.ts header). Same options and defaults as 2.0.0.
 */
const CONTACT_21: CorrectiveImpl = {
  version: CONTACT21_VERSION,
  defaults: { ...DEFAULT_CONTACT2 },
  run(ctx, input, options) {
    const c = resolveContacts2(
      ctx.prepared.topo,
      ctx.prepared.body.bind,
      input,
      ctx.rotations,
      ctx.prepared.parts,
      ctx.prepared.bindPairs,
      options as unknown as Contact2Options,
      headPins(ctx.prepared),
    );
    return {
      positions: c.positions,
      detail: { pairsBefore: c.pairsBefore, pairsAfter: c.pairsAfter, pairsByIteration: c.pairsByIteration, guarded: c.guarded, held: c.held, newFolds: c.newFolds },
    };
  },
};

/** skin-contact 3.0.0 preparation per prepared body and preparation options (pose-independent, computed once). */
const contact3Cache = new WeakMap<PreparedBody, Map<string, Contact3Prepared>>();
function contact3For(prepared: PreparedBody, o: Contact3Options): Contact3Prepared {
  let byKey = contact3Cache.get(prepared);
  if (!byKey) contact3Cache.set(prepared, (byKey = new Map()));
  const key = JSON.stringify([o.segments, o.gridT, o.gridTheta, o.kernelCells, o.endFade, o.fillWeight]);
  let r = byKey.get(key);
  if (!r) {
    const b = prepared.body;
    r = prepareContact3({ topo: prepared.topo, rig: b.rig, weights: b.weights, labels: b.labels, bind: b.bind }, o);
    byKey.set(key, r);
  }
  return r;
}

const CONTACT_3: CorrectiveImpl = {
  version: CONTACT3_VERSION,
  defaults: { ...DEFAULT_CONTACT3 },
  run(ctx, input, options) {
    const o = options as unknown as Contact3Options;
    const b = ctx.prepared.body;
    const c = resolveContacts3(
      { topo: ctx.prepared.topo, rig: b.rig, weights: b.weights, labels: b.labels, bind: b.bind },
      contact3For(ctx.prepared, o),
      input,
      ctx.boneMatrices,
      ctx.rotations,
      ctx.prepared.bindPairs,
      o,
    );
    return {
      positions: c.positions,
      detail: { pairsBefore: c.pairsBefore, pairsAfter: c.pairsAfter, byPass: c.byPass, guarded: c.guarded, newFolds: c.newFolds, segments: c.segments, skipped: c.skipped },
    };
  },
};

const contact4Body = (prepared: PreparedBody): Contact4Body => {
  const b = prepared.body;
  return { topo: prepared.topo, weights: b.weights, labels: b.labels, bones: b.rig.bones, parts: prepared.parts, bind: b.bind };
};

/** skin-contact 4.0.0 preparation per prepared body and options (pose-independent: bind-pose depths, weight lists). */
const contact4Cache = new WeakMap<PreparedBody, Map<string, Contact4Prepared>>();
function contact4For(prepared: PreparedBody, o: Contact4Options): Contact4Prepared {
  let byKey = contact4Cache.get(prepared);
  if (!byKey) contact4Cache.set(prepared, (byKey = new Map()));
  // every option but the diagnostics flag and the pass count can shape the bind-pose depths
  const { countPairs: _c, passes: _p, ...shaping } = o;
  const key = JSON.stringify(shaping);
  let r = byKey.get(key);
  if (!r) {
    r = prepareContact4(contact4Body(prepared), o);
    byKey.set(key, r);
  }
  return r;
}

const CONTACT_4: CorrectiveImpl = {
  version: CONTACT4_VERSION,
  defaults: { ...DEFAULT_CONTACT4 },
  run(ctx, input, options) {
    const o = options as unknown as Contact4Options;
    const c = resolveContacts4(contact4Body(ctx.prepared), contact4For(ctx.prepared, o), input, ctx.rotations, ctx.prepared.bindPairs, o);
    return {
      positions: c.positions,
      detail: { pairsBefore: c.pairsBefore, pairsAfter: c.pairsAfter, byPass: c.byPass, guarded: c.guarded, newFolds: c.newFolds },
    };
  },
};

/**
 * skin-contact 4.1.0 (EXPERIMENTAL, opt-in only): 4.0.0's code with the partner-normal smoothing `normalSweeps`
 * (contact4.ts header). Its options include `normalSweeps`, so its prepared data is cached under its own keys.
 */
const CONTACT_41: CorrectiveImpl = {
  version: CONTACT41_VERSION,
  defaults: { ...DEFAULT_CONTACT41 },
  run: CONTACT_4.run,
};

/** Joint patches per prepared body, joint list and version (pose-independent, computed once). */
const jointPatchCache = new WeakMap<PreparedBody, Map<string, { patches: JointPatchData[]; skipped: string[] }>>();
function patchesFor(prepared: PreparedBody, joints: readonly string[], version: string): { patches: JointPatchData[]; skipped: string[] } {
  let byKey = jointPatchCache.get(prepared);
  if (!byKey) jointPatchCache.set(prepared, (byKey = new Map()));
  const key = `${version}:${joints.join(',')}`;
  let r = byKey.get(key);
  if (!r) {
    const b = prepared.body;
    r = jointPatchData({ faces: b.faces, faceBone: prepared.faceBone, bones: b.rig.bones, rest: b.rig.rest, bind: b.bind, weights: b.weights }, joints);
    if (version === JOINT_VOLUME11_VERSION) r.patches = fadeFromHead(r.patches, prepared.topo, headPins(prepared));
    byKey.set(key, r);
  }
  return r;
}

/** joint-volume 1.0.0, and 1.1.0 (the default stack's), whose weights fade to zero at the head (joint-volume.ts header) */
const jointVolumeImpl = (version: string): CorrectiveImpl => ({
  version,
  defaults: { ...DEFAULT_JOINT_VOLUME },
  run(ctx, input, options) {
    const o = options as unknown as JointVolumeOptions;
    const { patches, skipped } = patchesFor(ctx.prepared, o.joints, version);
    const r = jointVolume(ctx.prepared.topo, patches, skipped, input, ctx.boneMatrices, o);
    return { positions: r.positions, detail: { joints: r.joints.map((j) => ({ joint: j.joint, before: j.before, after: j.after, offsetM: j.offset })), skipped: r.skipped } };
  },
});
const JOINT_VOLUME_1 = jointVolumeImpl(JOINT_VOLUME_VERSION);
const JOINT_VOLUME_11 = jointVolumeImpl(JOINT_VOLUME11_VERSION);

const POSE_SPACE_1: CorrectiveImpl = {
  version: POSE_SPACE_VERSION,
  defaults: { model: '' },
  run(ctx, input, options) {
    const name = String(options.model ?? '');
    const model = ctx.models[name];
    if (!model) throw new Error(`deformation: pose-space model "${name}" is not loaded`);
    // a pose-space model stores per-vertex corrections of one body: another mesh or another body shape is unsupported
    const id = ctx.prepared.identity;
    if (model.body.topology !== id.topology) throw new Error(`deformation: pose-space model "${name}" was trained on another mesh (topology ${model.body.topology}, this body ${id.topology})`);
    if (model.body.bind !== id.bind)
      throw new Error(
        `deformation: pose-space model "${name}" was trained on another body shape (bind ${model.body.bind}, this body ${id.bind}); a pose-space model is valid only for the body it was trained on`,
      );
    const r = evaluatePoseSpace(model, ctx.prepared.body.rig, ctx.boneMatrices, ctx.rotations, input);
    return { positions: r.positions, detail: { model: name, regions: r.regions }, outOfRange: r.outOfRange };
  },
};

/**
 * Every corrective version this build implements, by id and version. Older versions stay selectable so a run recorded
 * with them can be reproduced (Part III's results used tension-relax 1.0.0 and skin-contact 1.0.0).
 */
export const CORRECTIVE_VERSIONS: Readonly<Record<string, Readonly<Record<string, CorrectiveImpl>>>> = {
  [TENSION_RELAX_ID]: { [TENSION_RELAX_VERSION]: TENSION_RELAX_1, [TENSION_RELAX2_VERSION]: TENSION_RELAX_2, [TENSION_RELAX3_VERSION]: TENSION_RELAX_3 },
  [CONTACT_ID]: {
    [CONTACT_VERSION]: CONTACT_1,
    [CONTACT2_VERSION]: CONTACT_2,
    [CONTACT21_VERSION]: CONTACT_21,
    [CONTACT3_VERSION]: CONTACT_3,
    [CONTACT4_VERSION]: CONTACT_4,
    [CONTACT41_VERSION]: CONTACT_41,
  },
  [POSE_SPACE_ID]: { [POSE_SPACE_VERSION]: POSE_SPACE_1 },
  [JOINT_VOLUME_ID]: { [JOINT_VOLUME_VERSION]: JOINT_VOLUME_1, [JOINT_VOLUME11_VERSION]: JOINT_VOLUME_11 },
};

/**
 * The version of each corrective that a corrective named without a version gets when the default stack does not name
 * it (src/cli/deformation.ts): for the correctives of the default stack the version it uses. 3.0.0 and 4.x are selected
 * only by naming them (`skin-contact@3.0.0`).
 */
export const CORRECTIVES: Readonly<Record<string, CorrectiveImpl>> = {
  [TENSION_RELAX_ID]: TENSION_RELAX_2,
  [CONTACT_ID]: CONTACT_21,
  [POSE_SPACE_ID]: POSE_SPACE_1,
  [JOINT_VOLUME_ID]: JOINT_VOLUME_11,
};

/**
 * The default corrective stack (engine 0.6.0, ADR-051; its second stage as in engine 0.7.0, ADR-052), in the versions
 * without yes-or-no decisions:
 *
 * 1. `tension-relax` 2.0.0 at the hips and lower spine (its own default) and at the shoulder;
 * 2. `tension-relax` 2.0.0 at the base of the thumb, where the skinning alone presses the skin of the hand into itself.
 *    Three iterations: with the usual 120 one of the sixteen bodies fails its `walk` pairs (403, limit 401). Stretched
 *    skin only: in a held grip the ball of the thumb is squeezed, and evening that out pushed it into the skin beside it
 *    (264 pairs inside the hands of e2e-02 instead of 257; 255 without);
 * 3. `joint-volume` 1.1.0 at the shoulder, on skin that the first stage has evened out: without that any gain folds a face
 *    on one of the bodies. The gain is the largest in steps of 0.05 with which no C10 check that passed before fails;
 * 4. `skin-contact` 2.1.0.
 *
 * No stage moves a vertex of the head (neck, head, jaw, eyes, face).
 *
 * Solved for every pose of a track on its own, the contact stage moves deep sliding contact up to about 35 times faster
 * than the skin (docs/deformation/TEMPORAL.md §9.1). `temporal: 'path-envelope'` (temporal-blend.ts), the default on a
 * track, keeps that change inside a budget of the motion of the skin (§12).
 */
export const DEFAULT_CORRECTIVES: CorrectiveSpec[] = [
  { id: TENSION_RELAX_ID, version: TENSION_RELAX2_VERSION, enabled: true, options: { bones: [...DEFAULT_TENSION_RELAX2.bones, 'clavicle', 'shoulder01', 'upperarm01'] } },
  { id: TENSION_RELAX_ID, version: TENSION_RELAX2_VERSION, enabled: true, options: { bones: ['finger1-1', 'finger1-2', 'metacarpal1'], iterations: 3, strain: 'stretch' } },
  { id: JOINT_VOLUME_ID, version: JOINT_VOLUME11_VERSION, enabled: true, options: { joints: ['shoulder'], gain: 0.4 } },
  { id: CONTACT_ID, version: CONTACT21_VERSION, enabled: true, options: {} },
];

/** Parse a config; without `correctives` the default stack is used (an explicit empty list means none). */
export function deformationConfig(input: DeformationConfigInput = {}): DeformationConfig {
  const parsed = DeformationConfigSchema.parse(input);
  if (input.correctives === undefined) parsed.correctives = structuredClone(DEFAULT_CORRECTIVES);
  for (const c of parsed.correctives) resolvedOptions(c);
  return parsed;
}

const optionKind = (x: unknown): string => (Array.isArray(x) ? 'array' : x === null ? 'null' : typeof x);

/**
 * The corrective spec a command line names: `id` (as in the default stack, its first stage of that name; else the
 * registered current version with its defaults) or `id@version` (any registered version, with its defaults).
 */
export function correctiveSpecFromArg(arg: string): CorrectiveSpec {
  const [id, version] = arg.split('@');
  if (version !== undefined) {
    if (!CORRECTIVE_VERSIONS[id]) throw new Error(`deformation: unknown corrective "${id}"`);
    if (!CORRECTIVE_VERSIONS[id][version]) throw new Error(`deformation: corrective ${id} has no version ${version} (registered: ${Object.keys(CORRECTIVE_VERSIONS[id]).join(', ')})`);
    return { id, version, enabled: true, options: {} };
  }
  const spec = deformationConfig({}).correctives.find((s) => s.id === id);
  if (spec) return structuredClone(spec);
  const impl = CORRECTIVES[id];
  if (!impl) throw new Error(`deformation: unknown corrective "${id}"`);
  return { id, version: impl.version, enabled: true, options: {} };
}

/**
 * The options a corrective runs with: its defaults overridden by the spec. Unknown ids, versions and options throw, and
 * so does a value of another kind than the option's default (a number for a number, a string for a string, an array for
 * an array; numbers must be finite), so a config that would be silently misread is refused.
 */
export function resolvedOptions(spec: CorrectiveSpec): Record<string, unknown> {
  const versions = CORRECTIVE_VERSIONS[spec.id];
  if (!versions) throw new Error(`deformation: unknown corrective "${spec.id}" (${Object.keys(CORRECTIVE_VERSIONS).join(', ')})`);
  const impl = versions[spec.version];
  if (!impl) throw new Error(`deformation: corrective ${spec.id}@${spec.version} is not available (this build has ${Object.keys(versions).join(', ')})`);
  for (const [k, v] of Object.entries(spec.options)) {
    if (!(k in impl.defaults)) throw new Error(`deformation: corrective ${spec.id} has no option "${k}"`);
    const want = optionKind(impl.defaults[k]);
    if (optionKind(v) !== want || (typeof v === 'number' && !Number.isFinite(v)))
      throw new Error(`deformation: option ${spec.id}.${k} must be a${want === 'array' ? 'n' : ''} ${want === 'number' ? 'finite number' : want}`);
  }
  return { ...impl.defaults, ...spec.options };
}

/** Per-vertex DQS share for hybrid skinning (1 = DQS), by body part. */
export function hybridAlpha(prepared: PreparedBody, config: DeformationConfig): Float64Array {
  return Float64Array.from(prepared.parts, (p) => config.hybridByPart[p] ?? config.hybridDefault);
}

/** Skinned positions for a pose under the config's skinning mode, and the per-vertex skinning rotations. */
export function skinPose(prepared: PreparedBody, config: DeformationConfig, boneMatrices: ArrayLike<number>): { skinned: Float64Array; rotations: Float64Array } {
  const { rig, weights, bind } = prepared.body;
  const dq = boneDualQuaternions(rig, boneMatrices);
  const rotations = vertexRotations(weights, dq, bind.length / 3);
  let skinned: Float64Array;
  if (config.skinning === 'dual-quaternion') skinned = skinDualQuaternion(bind, weights, dq);
  else if (config.skinning === 'linear') skinned = skinLinear(bind, weights, deformMatrices(rig, boneMatrices));
  else skinned = skinHybrid(skinLinear(bind, weights, deformMatrices(rig, boneMatrices)), skinDualQuaternion(bind, weights, dq), hybridAlpha(prepared, config));
  return { skinned, rotations };
}

function displacement(a: Float64Array, b: Float64Array): { moved: number; max: number; mean: number } {
  let moved = 0,
    max = 0,
    sum = 0;
  for (let v = 0; v < a.length / 3; v++) {
    const d = Math.hypot(a[v * 3] - b[v * 3], a[v * 3 + 1] - b[v * 3 + 1], a[v * 3 + 2] - b[v * 3 + 2]);
    if (d > 0) {
      moved++;
      sum += d;
      if (d > max) max = d;
    }
  }
  return { moved, max, mean: moved ? sum / moved : 0 };
}

/** Deform one pose: skinning, then each enabled corrective in order, with per-corrective diagnostics. */
export function deformPose(
  prepared: PreparedBody,
  config: DeformationConfig,
  pose: { name: string; boneMatrices: ArrayLike<number> },
  models: Readonly<Record<string, PoseSpaceModel>> = {},
): PoseDeformation {
  assertSupported(prepared, config);
  const { skinned, rotations } = skinPose(prepared, config, pose.boneMatrices);
  const ctx: CorrectiveContext = { prepared, boneMatrices: pose.boneMatrices, skinned, rotations, models };
  let X = skinned;
  const diagnostics: CorrectiveDiagnostics[] = [];
  const outOfRange: string[] = [];
  for (const spec of config.correctives) {
    if (!spec.enabled) continue;
    const options = resolvedOptions(spec);
    const t0 = performance.now();
    const r = CORRECTIVE_VERSIONS[spec.id][spec.version].run(ctx, X, options);
    const ms = performance.now() - t0;
    const d = displacement(X, r.positions);
    diagnostics.push({ id: spec.id, version: spec.version, movedVertices: d.moved, maxDisplacement: d.max, meanDisplacement: d.mean, detail: r.detail, ms });
    if (r.outOfRange) outOfRange.push(...r.outOfRange.map((f) => `${spec.id}:${f}`));
    X = r.positions;
  }
  return { pose: pose.name, positions: X, correctives: diagnostics, maxCorrection: displacement(skinned, X).max, outOfRange };
}
