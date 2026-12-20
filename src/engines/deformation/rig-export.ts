/**
 * Reader for the rig export written by src/engines/deformation/blender/rig_tool.py (export mode) (Stage III Part III,
 * global stage 4): a generated body and its unproportioned reference, each with bones, rest matrices, skin weights,
 * bind positions, faces and, per reference pose, the posed bone matrices and Blender's own deformed positions (DQS and
 * LBS). The large arrays are in `rig.bin`; `rig.json` holds the shapes, offsets and everything small.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SkinRig, SkinWeights } from './skinning.js';

export const RIG_EXPORT_SCHEMA = 'fae.deformation.rig-export/1';

interface ArraySpec {
  name: string;
  dtype: string;
  shape: number[];
  offset: number;
}

interface PoseSpec {
  boneMatrices: ArraySpec;
  dqs: ArraySpec;
  lbs: ArraySpec;
}

interface BodySpec {
  vertices: number;
  maxInfluences: number;
  bones: string[];
  parents: number[];
  rigWorld: number[][];
  restMatrices: ArraySpec;
  bind: ArraySpec;
  weightIndex: ArraySpec;
  weightValue: ArraySpec;
  faces: number[][];
  triangles: number;
  poses: Record<string, PoseSpec>;
  /** body_gen `deformation()` on this body, as Blender measured it in the export run */
  c10: Record<string, unknown>;
  geometryHash: string | null;
}

export interface ExportedPose {
  /** posed armature-space bone matrices, 16 per bone */
  boneMatrices: Float64Array;
  /** Blender's positions with "preserve volume" (DQS) */
  blenderDqs: Float64Array;
  /** Blender's positions with linear blending */
  blenderLbs: Float64Array;
}

export interface ExportedBody {
  rig: SkinRig;
  weights: SkinWeights;
  bind: Float64Array;
  faces: number[][];
  poses: Record<string, ExportedPose>;
  blenderC10: Record<string, unknown>;
  geometryHash: string | null;
  rigWorldIdentity: boolean;
}

export interface RigExport {
  schema: typeof RIG_EXPORT_SCHEMA;
  id: string;
  generatorVersion: string;
  blender: string;
  /** dominant bone per vertex (the same labels body_gen gives C10) */
  labels: string[];
  geometryHashStored: string | null;
  generated: ExportedBody;
  reference: ExportedBody;
}

function view(raw: Buffer, s: ArraySpec): Float64Array | Int32Array {
  const n = s.shape.reduce((a, b) => a * b, 1);
  const bytes = raw.subarray(s.offset, s.offset + n * (s.dtype === 'int32' ? 4 : 8));
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  if (s.dtype === 'float64') return new Float64Array(copy.buffer, 0, n);
  if (s.dtype === 'int32') return new Int32Array(copy.buffer, 0, n);
  throw new Error(`rig export: unsupported dtype ${s.dtype} for ${s.name}`);
}

function isIdentity(m: number[][]): boolean {
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) if (Math.abs(m[r][c] - (r === c ? 1 : 0)) > 1e-12) return false;
  return true;
}

function body(raw: Buffer, b: BodySpec): ExportedBody {
  const poses: Record<string, ExportedPose> = {};
  for (const [name, p] of Object.entries(b.poses))
    poses[name] = {
      boneMatrices: view(raw, p.boneMatrices) as Float64Array,
      blenderDqs: view(raw, p.dqs) as Float64Array,
      blenderLbs: view(raw, p.lbs) as Float64Array,
    };
  return {
    rig: { bones: b.bones, parents: b.parents, rest: view(raw, b.restMatrices) as Float64Array },
    weights: { stride: b.maxInfluences, index: view(raw, b.weightIndex) as Int32Array, value: view(raw, b.weightValue) as Float64Array },
    bind: view(raw, b.bind) as Float64Array,
    faces: b.faces,
    poses,
    blenderC10: b.c10,
    geometryHash: b.geometryHash,
    rigWorldIdentity: isIdentity(b.rigWorld),
  };
}

/** Read `<dir>/rig.json` and `<dir>/rig.bin`. */
export function readRigExport(dir: string): RigExport {
  const m = JSON.parse(readFileSync(join(dir, 'rig.json'), 'utf8'));
  const raw = readFileSync(join(dir, 'rig.bin'));
  return {
    schema: RIG_EXPORT_SCHEMA,
    id: m.request,
    generatorVersion: m.generatorVersion,
    blender: m.blender,
    labels: m.labels,
    geometryHashStored: m.geometryHashStored ?? null,
    generated: body(raw, m.bodies.generated),
    reference: body(raw, m.bodies.reference),
  };
}
