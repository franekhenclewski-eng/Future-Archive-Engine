/**
 * Pose-space corrective (Stage III Part III, global stage 4): pose space deformation (Lewis, Cordner and Fong 2000)
 * with Gaussian RBF interpolation, written for this engine.
 *
 * A model is trained from a *teacher* (the solver correctives: tension relaxation and skin contact) on a set of
 * training poses: for each pose the teacher's correction of each vertex is turned into the bind-space frame by the
 * inverse of the vertex's skinning rotation and stored per region against the region's pose features (the rotation
 * vectors of its driver bones' local rotations). The bind pose is always a training sample with zero correction. At run
 * time the correction is interpolated from the pose features, turned back by the vertex's skinning rotation and added.
 *
 * Unlike the solvers it replaces, it is smooth in the pose (no discrete accept/reject steps), so it is the candidate for
 * animation (Stage III Part IV); it is an approximation of its teacher, and its error is measured on poses it was not
 * trained on. Outside the trained range the Gaussian kernel makes the correction fade to zero rather than extrapolate,
 * and the pose is reported out of range.
 */
import { evalRbf, fitRbf, nearestCenterDistance, rbfActivations, type RbfModel } from '../rbf.js';
import { basisRotation, localBases, quatLog } from '../fk.js';
import type { SkinRig } from '../skinning.js';

export const POSE_SPACE_ID = 'pose-space';
export const POSE_SPACE_VERSION = '1.0.0';
export const POSE_SPACE_SCHEMA = 'fae.deformation.pose-space/1';

export interface PoseSpaceRegionSpec {
  name: string;
  /** bones whose local rotations drive the region */
  drivers: string[];
  /** vertices the region may correct */
  vertices: number[];
}

export interface PoseSpaceRegion {
  name: string;
  drivers: string[];
  vertices: number[];
  rbf: RbfModel;
  /** a pose farther than this from every training pose (feature units, radians) is out of range */
  range: number;
}

export interface PoseSpaceModel {
  schema: typeof POSE_SPACE_SCHEMA;
  version: string;
  /** topology hash and bind hash of the body it was trained on */
  body: { topology: string; bind: string };
  /** the teacher stack and the training poses, for provenance */
  teacher: Array<{ id: string; version: string }>;
  trainingPoses: string[];
  regions: PoseSpaceRegion[];
}

/** Pose features of a region: the rotation vector of each driver's local rotation, concatenated. */
export function poseFeatures(rig: SkinRig, pose: ArrayLike<number>, drivers: readonly string[]): Float64Array {
  const bases = localBases(rig, pose);
  const out = new Float64Array(drivers.length * 3);
  drivers.forEach((name, i) => {
    const b = rig.bones.indexOf(name);
    if (b < 0) throw new Error(`pose-space: driver bone ${name} is not in the rig`);
    out.set(quatLog(basisRotation(bases, b)), i * 3);
  });
  return out;
}

export interface TrainingSample {
  name: string;
  boneMatrices: ArrayLike<number>;
  /** skinned and teacher-corrected positions, and the per-vertex skinning rotations (9 per vertex) */
  skinned: ArrayLike<number>;
  corrected: ArrayLike<number>;
  rotations: ArrayLike<number>;
}

/** Bind-space correction of the listed vertices: Rᵥᵀ (corrected − skinned), 3 per vertex. */
function bindSpaceDelta(s: TrainingSample, vertices: readonly number[]): Float64Array {
  const out = new Float64Array(vertices.length * 3);
  vertices.forEach((v, i) => {
    const dx = s.corrected[v * 3] - s.skinned[v * 3],
      dy = s.corrected[v * 3 + 1] - s.skinned[v * 3 + 1],
      dz = s.corrected[v * 3 + 2] - s.skinned[v * 3 + 2];
    const R = v * 9;
    out[i * 3] = s.rotations[R] * dx + s.rotations[R + 3] * dy + s.rotations[R + 6] * dz;
    out[i * 3 + 1] = s.rotations[R + 1] * dx + s.rotations[R + 4] * dy + s.rotations[R + 7] * dz;
    out[i * 3 + 2] = s.rotations[R + 2] * dx + s.rotations[R + 5] * dy + s.rotations[R + 8] * dz;
  });
  return out;
}

export interface PoseSpaceTrainOptions {
  radius: number;
  regularization: number;
  /** out-of-range distance as a multiple of the radius */
  rangeFactor: number;
}

export const DEFAULT_POSE_SPACE_TRAINING: PoseSpaceTrainOptions = { radius: 0.6, regularization: 1e-6, rangeFactor: 1 };

/**
 * Fit one RBF per region on that region's samples plus the bind pose (zero correction). A sample whose features
 * coincide with the bind pose's or an earlier sample's (within 1e-9 rad) is skipped: it adds no information and would
 * make the kernel matrix singular.
 */
export function trainPoseSpace(
  rig: SkinRig,
  body: PoseSpaceModel['body'],
  teacher: PoseSpaceModel['teacher'],
  regions: Array<{ spec: PoseSpaceRegionSpec; samples: TrainingSample[] }>,
  options: PoseSpaceTrainOptions = DEFAULT_POSE_SPACE_TRAINING,
): PoseSpaceModel {
  const restPose = new Float64Array(rig.rest);
  const names = new Set<string>();
  const out: PoseSpaceRegion[] = regions.map(({ spec, samples }) => {
    const dim = spec.drivers.length * 3;
    const centers: Float64Array[] = [poseFeatures(rig, restPose, spec.drivers)];
    const values: Float64Array[] = [new Float64Array(spec.vertices.length * 3)];
    for (const s of samples) {
      const f = poseFeatures(rig, s.boneMatrices, spec.drivers);
      if (centers.some((c) => c.every((x, k) => Math.abs(x - f[k]) < 1e-9))) continue;
      centers.push(f);
      values.push(bindSpaceDelta(s, spec.vertices));
      names.add(s.name);
    }
    const C = new Float64Array(centers.length * dim);
    centers.forEach((c, i) => C.set(c, i * dim));
    const V = new Float64Array(values.length * spec.vertices.length * 3);
    values.forEach((v, i) => V.set(v, i * spec.vertices.length * 3));
    const rbf = fitRbf(C, dim, V, spec.vertices.length * 3, options);
    return { name: spec.name, drivers: [...spec.drivers], vertices: [...spec.vertices], rbf, range: options.radius * options.rangeFactor };
  });
  return { schema: POSE_SPACE_SCHEMA, version: POSE_SPACE_VERSION, body, teacher, trainingPoses: [...names].sort(), regions: out };
}

export interface PoseSpaceEvaluation {
  positions: Float64Array;
  regions: Array<{ name: string; distance: number; maxActivation: number; outOfRange: boolean }>;
  outOfRange: string[];
}

/** Add the interpolated correction to `input` (skinned positions, or the output of earlier correctives). */
export function evaluatePoseSpace(model: PoseSpaceModel, rig: SkinRig, pose: ArrayLike<number>, rotations: ArrayLike<number>, input: ArrayLike<number>): PoseSpaceEvaluation {
  const X = Float64Array.from(input);
  const regions: PoseSpaceEvaluation['regions'] = [];
  const outOfRange: string[] = [];
  for (const r of model.regions) {
    const f = poseFeatures(rig, pose, r.drivers);
    const distance = nearestCenterDistance(r.rbf, f);
    const act = rbfActivations(r.rbf, f);
    const far = distance > r.range;
    regions.push({ name: r.name, distance, maxActivation: Math.max(...act), outOfRange: far });
    if (far) outOfRange.push(`${r.name}(${distance.toFixed(2)} rad from the nearest training pose)`);
    const d = evalRbf(r.rbf, f);
    r.vertices.forEach((v, i) => {
      const x = d[i * 3],
        y = d[i * 3 + 1],
        z = d[i * 3 + 2];
      const R = v * 9;
      X[v * 3] += rotations[R] * x + rotations[R + 1] * y + rotations[R + 2] * z;
      X[v * 3 + 1] += rotations[R + 3] * x + rotations[R + 4] * y + rotations[R + 5] * z;
      X[v * 3 + 2] += rotations[R + 6] * x + rotations[R + 7] * y + rotations[R + 8] * z;
    });
  }
  return { positions: X, regions, outOfRange };
}

/**
 * The model as plain JSON. `JSON.stringify` would write each `Float64Array` as an object keyed by index, which reads
 * back as an object without `length`: such a model evaluates to no correction at all. Write models with this and read
 * them with `poseSpaceModelFromJson`.
 */
export function poseSpaceModelToJson(model: PoseSpaceModel): unknown {
  return { ...model, regions: model.regions.map((r) => ({ ...r, rbf: { ...r.rbf, centers: Array.from(r.rbf.centers), weights: Array.from(r.rbf.weights) } })) };
}

const isNumberArray = (x: unknown): x is number[] => Array.isArray(x) && x.every((v) => typeof v === 'number' && Number.isFinite(v));
const isStringArray = (x: unknown): x is string[] => Array.isArray(x) && x.every((v) => typeof v === 'string');

/**
 * Read a model written by `poseSpaceModelToJson`, checking its schema, its version and the shape of every region, so
 * that a model that cannot be evaluated is refused instead of silently correcting nothing. Which body it was trained
 * on is checked where it is used (the corrective refuses another topology or bind hash).
 */
export function poseSpaceModelFromJson(data: unknown, source = 'pose-space model'): PoseSpaceModel {
  const fail = (why: string): never => {
    throw new Error(`${source}: ${why}`);
  };
  const m = (data ?? {}) as Record<string, unknown>;
  if (m.schema !== POSE_SPACE_SCHEMA) fail(`schema ${String(m.schema)} is not ${POSE_SPACE_SCHEMA}`);
  if (m.version !== POSE_SPACE_VERSION) fail(`version ${String(m.version)} is not ${POSE_SPACE_VERSION}; train it again with the psd command`);
  const body = (m.body ?? {}) as Record<string, unknown>;
  if (typeof body.topology !== 'string' || typeof body.bind !== 'string') fail('body.topology and body.bind must be hashes');
  if (!Array.isArray(m.teacher) || !m.teacher.every((t) => typeof t?.id === 'string' && typeof t?.version === 'string')) fail('teacher must list {id, version}');
  if (!isStringArray(m.trainingPoses)) fail('trainingPoses must be names');
  if (!Array.isArray(m.regions) || m.regions.length === 0) fail('it has no regions');
  const regions = (m.regions as unknown[]).map((raw, i): PoseSpaceRegion => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const rbf = (r.rbf ?? {}) as Record<string, unknown>;
    const where = `region ${typeof r.name === 'string' ? r.name : i}`;
    if (typeof r.name !== 'string' || !isStringArray(r.drivers) || !isNumberArray(r.vertices)) fail(`${where}: name, drivers and vertices are needed`);
    const drivers = r.drivers as string[];
    const vertices = r.vertices as number[];
    if (!isNumberArray(rbf.centers) || !isNumberArray(rbf.weights))
      fail(`${where}: rbf.centers and rbf.weights must be arrays of numbers (a model written with plain JSON.stringify has objects here; train it again)`);
    const centers = rbf.centers as number[];
    const weights = rbf.weights as number[];
    const dim = rbf.dim,
      outDim = rbf.outDim,
      radius = rbf.radius,
      regularization = rbf.regularization,
      range = r.range;
    if (dim !== drivers.length * 3 || outDim !== vertices.length * 3) fail(`${where}: rbf.dim must be 3 per driver and rbf.outDim 3 per vertex`);
    if (typeof radius !== 'number' || !(radius > 0) || typeof regularization !== 'number' || !(regularization >= 0) || typeof range !== 'number' || !(range > 0))
      fail(`${where}: radius and range must be positive and regularization not negative`);
    const n = centers.length / (dim as number);
    if (!Number.isInteger(n) || n < 1 || weights.length !== n * (outDim as number))
      fail(`${where}: ${centers.length} centre values and ${weights.length} weights do not fit dim ${dim} and outDim ${outDim}`);
    return {
      name: r.name as string,
      drivers: [...drivers],
      vertices: [...vertices],
      rbf: {
        dim: dim as number,
        outDim: outDim as number,
        centers: Float64Array.from(centers),
        weights: Float64Array.from(weights),
        radius: radius as number,
        regularization: regularization as number,
      },
      range: range as number,
    };
  });
  return {
    schema: POSE_SPACE_SCHEMA,
    version: POSE_SPACE_VERSION,
    body: { topology: body.topology as string, bind: body.bind as string },
    teacher: (m.teacher as Array<{ id: string; version: string }>).map((t) => ({ id: t.id, version: t.version })),
    trainingPoses: [...(m.trainingPoses as string[])],
    regions,
  };
}
