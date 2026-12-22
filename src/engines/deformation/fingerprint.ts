/**
 * Deformation fingerprints (Stage III Part III, global stage 4). A deformed pose is reused only if everything that
 * shapes it is the same:
 *
 * - body: bind positions, topology (faces), skin weights, skeleton (bone names, parents, rest matrices) and the
 *   dominant-bone label of every vertex (the correctives scope by it);
 * - configuration: skinning mode and its algorithm version, the corrective stack (ids, versions, options, enabled),
 *   hybrid weights, quality profile, the engine contract and version;
 * - pose: the posed bone matrices.
 *
 * On a track whose corrections are blended over time, the poses of the frames blended belong to it too: temporal-blend.ts
 * adds them and the mode; `config.temporal` is not in `configFingerprint`, because a single pose is the same under both.
 *
 * Names, labels for display, the character id, appearance (garments, hair, colours), output paths and the run mode are
 * not inputs and never invalidate a result. Numbers are hashed as float64 bit patterns, so equal fingerprints mean bit-equal
 * inputs. The default stack's output bits are pinned on a small body (tests/deformation-temporal.test.ts), which CI checks on
 * a second machine; another CPU architecture has not been tested (docs/deformation/CACHE.md).
 */
import { stableJson } from '../../core/generation/artifact.js';
import { sha256Hex } from '../../core/canonical.js';
import { manifest } from './manifest.js';
import { DEFORMATION_CONTRACT, type DeformationConfig } from './contracts.js';
import type { SkinRig, SkinWeights } from './skinning.js';

/**
 * Version of the skinning algorithms in skinning.ts: LBS, and DQS in two phases (stretch, then rigid motion).
 * 2.0.0: written again from the published method; positions differ from 1.0.0's by up to 0.023 mm (ADR-016).
 */
export const SKINNING_VERSION = '2.0.0';

export const sha256 = (s: string | Uint8Array): string => sha256Hex(s);

/** SHA-256 (24 hex) of numbers as float64 bit patterns. */
export function hashNumbers(values: ArrayLike<number>): string {
  const a = values instanceof Float64Array ? values : Float64Array.from(values);
  return sha256(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)).slice(0, 24);
}

/** SHA-256 (24 hex) of integers as int32. */
export function hashInts(values: ArrayLike<number>): string {
  const a = values instanceof Int32Array ? values : Int32Array.from(values);
  return sha256(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)).slice(0, 24);
}

/** Topology hash: vertex count and the face list. */
export function topologyHash(vertexCount: number, faces: readonly (readonly number[])[]): string {
  return sha256(stableJson({ vertexCount, faces })).slice(0, 24);
}

export interface BodyIdentity {
  topology: string;
  bind: string;
  weights: string;
  skeleton: string;
  labels: string;
}

export function bodyIdentity(bind: ArrayLike<number>, faces: readonly (readonly number[])[], weights: SkinWeights, rig: SkinRig, labels: readonly string[]): BodyIdentity {
  return {
    topology: topologyHash(bind.length / 3, faces),
    labels: sha256(stableJson(labels)).slice(0, 24),
    bind: hashNumbers(bind),
    weights: sha256(`${weights.stride}:${hashInts(weights.index)}:${hashNumbers(weights.value)}`).slice(0, 24),
    skeleton: sha256(stableJson({ bones: rig.bones, parents: Array.from(rig.parents), rest: hashNumbers(rig.rest) })).slice(0, 24),
  };
}

/** Fingerprint of one configuration (independent of body and pose). */
export function configFingerprint(config: DeformationConfig): string {
  return sha256(
    stableJson({
      contract: DEFORMATION_CONTRACT,
      engine: manifest.version,
      skinning: { mode: config.skinning, version: SKINNING_VERSION, hybridByPart: config.hybridByPart, hybridDefault: config.hybridDefault },
      correctives: config.correctives.filter((c) => c.enabled).map((c) => ({ id: c.id, version: c.version, options: c.options })),
      quality: config.quality,
    }),
  ).slice(0, 24);
}

/** Fingerprint of one deformed pose: body + configuration + posed bone matrices. */
export function poseFingerprint(body: BodyIdentity, config: DeformationConfig, boneMatrices: ArrayLike<number>): string {
  return sha256(stableJson({ body, config: configFingerprint(config), pose: hashNumbers(boneMatrices) })).slice(0, 24);
}
