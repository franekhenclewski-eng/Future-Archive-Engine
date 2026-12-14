/**
 * Running the deformation engine on a rig export and writing its output (`fae.deformation.output/1`), with a cache
 * keyed by the run fingerprint (docs/deformation/CACHE.md). Output goes under output/_deformation/<character>/; nothing
 * here is read by a production stage.
 */
import fs from 'node:fs';
import path from 'node:path';
import { stableJson } from '../../core/generation/artifact.js';
import { DEFORMATION_FRAME, DEFORMATION_OUTPUT_SCHEMA, DeformationOutputSchema, type DeformationConfig, type DeformationOutput, type PoseDeformation } from './contracts.js';
import { assertSupported, deformPose, prepareBody, type DeformationBody, type PreparedBody } from './deform.js';
import { configFingerprint, hashNumbers, poseFingerprint, sha256 } from './fingerprint.js';
import { manifest } from './manifest.js';
import type { RigExport } from './rig-export.js';
import { POSE_SPACE_ID, poseSpaceModelToJson, type PoseSpaceModel } from './correctives/pose-space.js';

export function bodyFromExport(ex: RigExport, which: 'generated' | 'reference' = 'generated'): DeformationBody {
  const b = ex[which];
  return { rig: b.rig, weights: b.weights, bind: b.bind, faces: b.faces, labels: ex.labels };
}

export interface DeformationRun {
  fingerprint: string;
  /** where it was written, if anywhere */
  dir?: string;
  prepared: PreparedBody;
  poses: PoseDeformation[];
  output: DeformationOutput;
  cached: boolean;
}

/**
 * Content hash of every pose-space model an enabled corrective names (undefined when none does). A model is named in
 * the config only by its file name, so without its content in the fingerprint a retrained model under the same name
 * would be served the old cached result.
 */
export function modelFingerprints(config: DeformationConfig, models: Readonly<Record<string, PoseSpaceModel>> = {}): Record<string, string> | undefined {
  const names = config.correctives.filter((c) => c.enabled && c.id === POSE_SPACE_ID).map((c) => String(c.options.model ?? ''));
  if (names.length === 0) return undefined;
  return Object.fromEntries(
    names.map((name) => {
      const model = models[name];
      if (!model) throw new Error(`deformation: pose-space model "${name}" is not loaded`);
      return [name, sha256(stableJson(poseSpaceModelToJson(model))).slice(0, 24)];
    }),
  );
}

/**
 * Fingerprint of a run: body, configuration, every pose's bone matrices (names of poses included) and the content of
 * the pose-space models the configuration uses. Runs without a pose-space corrective hash exactly as before models were
 * included.
 */
export function runFingerprint(
  prepared: PreparedBody,
  config: DeformationConfig,
  poses: Array<{ name: string; boneMatrices: ArrayLike<number> }>,
  models: Readonly<Record<string, PoseSpaceModel>> = {},
): string {
  const used = modelFingerprints(config, models);
  return sha256(
    stableJson({
      body: prepared.identity,
      config: configFingerprint(config),
      poses: poses.map((p) => [p.name, poseFingerprint(prepared.identity, config, p.boneMatrices)]),
      ...(used ? { models: used } : {}),
    }),
  ).slice(0, 16);
}

function outputOf(prepared: PreparedBody, config: DeformationConfig, fingerprint: string, poses: PoseDeformation[]): DeformationOutput {
  return DeformationOutputSchema.parse({
    schema: DEFORMATION_OUTPUT_SCHEMA,
    engine: `${manifest.id}@${manifest.version}`,
    frame: DEFORMATION_FRAME,
    vertexIdentity: { vertexCount: prepared.body.bind.length / 3, topologyHash: prepared.identity.topology, bindHash: prepared.identity.bind, order: 'blender-generator' },
    skinning: { mode: config.skinning, weightSet: 'all', maxInfluences: prepared.body.weights.stride },
    correctives: config.correctives.filter((c) => c.enabled).map((c) => ({ id: c.id, version: c.version })),
    body: { measures: prepared.support.measures, outsideMeasuredRange: prepared.support.outsideMeasuredRange, unknownBones: prepared.support.unknownBones },
    fingerprint,
    poses: poses.map((p) => ({
      pose: p.pose,
      positionsHash: hashNumbers(p.positions),
      maxCorrectionM: p.maxCorrection,
      outOfRange: p.outOfRange,
      correctives: p.correctives.map((c) => ({
        id: c.id,
        version: c.version,
        movedVertices: c.movedVertices,
        maxDisplacementM: c.maxDisplacement,
        meanDisplacementM: c.meanDisplacement,
        ms: Math.round(c.ms),
        detail: c.detail,
      })),
    })),
  });
}

/**
 * Deform every pose of `poses` and, with `dir`, write deformation.json, positions.bin (float64, poses in order) and
 * positions.json (the layout, read by the Blender C10 measurement). With `cache`, a directory whose deformation.json
 * has the same fingerprint is read back instead of recomputed.
 */
export function runDeformation(
  body: DeformationBody,
  config: DeformationConfig,
  poses: Array<{ name: string; boneMatrices: ArrayLike<number> }>,
  opts: { dir?: string | ((fingerprint: string) => string); cache?: boolean; models?: Record<string, PoseSpaceModel>; source?: string } = {},
): DeformationRun {
  const prepared = prepareBody(body);
  assertSupported(prepared, config);
  const fingerprint = runFingerprint(prepared, config, poses, opts.models ?? {});
  const dir = typeof opts.dir === 'function' ? opts.dir(fingerprint) : opts.dir;
  const nv = body.bind.length / 3;
  if (dir && opts.cache) {
    const f = path.join(dir, 'deformation.json');
    if (fs.existsSync(f)) {
      const parsed = DeformationOutputSchema.safeParse(JSON.parse(fs.readFileSync(f, 'utf8')));
      const output = parsed.success ? parsed.data : null;
      if (output && output.fingerprint === fingerprint) {
        const raw = fs.readFileSync(path.join(dir, 'positions.bin'));
        const all = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8);
        const restored: PoseDeformation[] = output.poses.map((p, i) => ({
          pose: p.pose,
          positions: Float64Array.from(all.subarray(i * nv * 3, (i + 1) * nv * 3)),
          correctives: p.correctives.map((c) => ({
            id: c.id,
            version: c.version,
            movedVertices: c.movedVertices,
            maxDisplacement: c.maxDisplacementM,
            meanDisplacement: c.meanDisplacementM,
            detail: c.detail,
            ms: c.ms,
          })),
          maxCorrection: p.maxCorrectionM,
          outOfRange: p.outOfRange,
        }));
        if (restored.every((p, i) => hashNumbers(p.positions) === output.poses[i].positionsHash)) return { fingerprint, dir, prepared, poses: restored, output, cached: true };
      }
    }
  }
  const results = poses.map((p) => deformPose(prepared, config, p, opts.models ?? {}));
  const output = outputOf(prepared, config, fingerprint, results);
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    const all = new Float64Array(results.length * nv * 3);
    results.forEach((p, i) => all.set(p.positions, i * nv * 3));
    fs.writeFileSync(path.join(dir, 'positions.bin'), Buffer.from(all.buffer));
    fs.writeFileSync(
      path.join(dir, 'positions.json'),
      JSON.stringify({ bin: 'positions.bin', dtype: 'float64', vertexCount: nv, poses: results.map((p) => p.pose), source: opts.source ?? null }, null, 1),
    );
    fs.writeFileSync(path.join(dir, 'deformation.json'), JSON.stringify({ ...output, config }, null, 1));
  }
  return { fingerprint, dir, prepared, poses: results, output, cached: false };
}
