/**
 * Reader for the rig export written by src/engines/deformation/blender/rig_tool.py (export mode) (Stage III Part III,
 * global stage 4): a generated body and its unproportioned reference, each with bones, rest matrices, skin weights,
 * bind positions, faces and, per reference pose, the posed bone matrices and Blender's own deformed positions (DQS and
 * LBS). The large arrays are in `rig.bin`; `rig.json` holds the shapes, offsets and everything small.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { SkinRig, SkinWeights } from './skinning.js';

export const RIG_EXPORT_SCHEMA = 'fae.deformation.rig-export/1';

const count = z.number().int().min(0);
const arraySpec = <T extends 'float64' | 'int32'>(dtype: T) => z.object({ dtype: z.literal(dtype), shape: z.array(count), offset: count });
type ArraySpec = z.infer<ReturnType<typeof arraySpec<'float64' | 'int32'>>>;

/** The fields of one body of rig.json that the reader uses; body_gen's own C10 measures are passed through. */
const BodySchema = z.object({
  vertices: count,
  maxInfluences: count,
  bones: z.array(z.string()),
  parents: z.array(z.number().int().min(-1)),
  rigWorld: z.array(z.array(z.number()).length(4)).length(4),
  restMatrices: arraySpec('float64'),
  bind: arraySpec('float64'),
  weightIndex: arraySpec('int32'),
  weightValue: arraySpec('float64'),
  faces: z.array(z.array(count).min(3)),
  poses: z.record(z.string(), z.object({ boneMatrices: arraySpec('float64'), dqs: arraySpec('float64'), lbs: arraySpec('float64') })),
  /** body_gen `deformation()` on this body, as Blender measured it in the export run */
  c10: z.record(z.string(), z.unknown()),
  geometryHash: z.string().nullable(),
});
type BodySpec = z.infer<typeof BodySchema>;

const RigExportSchema = z.object({
  schema: z.literal(RIG_EXPORT_SCHEMA),
  request: z.string(),
  generatorVersion: z.string(),
  blender: z.string(),
  labels: z.array(z.string()),
  geometryHashStored: z.string().nullish(),
  bodies: z.object({ generated: BodySchema, reference: BodySchema }),
});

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

const byteLength = (s: ArraySpec): number => s.shape.reduce((a, b) => a * b, 1) * (s.dtype === 'int32' ? 4 : 8);

function view(raw: Buffer, s: ArraySpec): Float64Array | Int32Array {
  const copy = Uint8Array.from(raw.subarray(s.offset, s.offset + byteLength(s)));
  return s.dtype === 'int32' ? new Int32Array(copy.buffer) : new Float64Array(copy.buffer);
}

/** The arrays of a body that have another shape than its counts say, or lie outside a `rig.bin` of `size` bytes. */
function arrayProblems(at: string, b: BodySpec, size: number): string[] {
  const nb = b.bones.length;
  const arrays: Array<[string, ArraySpec, number[]]> = [
    ['restMatrices', b.restMatrices, [nb, 4, 4]],
    ['bind', b.bind, [b.vertices, 3]],
    ['weightIndex', b.weightIndex, [b.vertices, b.maxInfluences]],
    ['weightValue', b.weightValue, [b.vertices, b.maxInfluences]],
    ...Object.entries(b.poses).flatMap(([pose, p]): Array<[string, ArraySpec, number[]]> => [
      [`poses.${pose}.boneMatrices`, p.boneMatrices, [nb, 4, 4]],
      [`poses.${pose}.dqs`, p.dqs, [b.vertices, 3]],
      [`poses.${pose}.lbs`, p.lbs, [b.vertices, 3]],
    ]),
  ];
  const out: string[] = b.parents.length === nb ? [] : [`${at}.parents: ${b.parents.length} entries for ${nb} bones`];
  for (const [name, s, shape] of arrays) {
    if (s.shape.join() !== shape.join()) out.push(`${at}.${name}: shape [${s.shape.join(', ')}], expected [${shape.join(', ')}]`);
    else if (s.offset + byteLength(s) > size) out.push(`${at}.${name}: bytes ${s.offset} to ${s.offset + byteLength(s)} are outside rig.bin (${size} bytes)`);
  }
  return out;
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

/**
 * Read `<dir>/rig.json` and `<dir>/rig.bin`. A file that is not JSON, not a rig export of this schema, lacks a field the
 * reader uses, or names an array that is not in rig.bin is refused with its path and every problem; nothing is repaired.
 */
export function readRigExport(dir: string): RigExport {
  const file = join(dir, 'rig.json');
  const refuse = (problems: string[]): never => {
    throw new Error(`${file} is not a rig export (${RIG_EXPORT_SCHEMA}): ${problems.slice(0, 8).join('; ')}${problems.length > 8 ? ` (+${problems.length - 8} more)` : ''}`);
  };
  const text = readFileSync(file, 'utf8');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return refuse([`not JSON: ${(e as Error).message}`]);
  }
  const parsed = RigExportSchema.safeParse(json);
  if (!parsed.success) return refuse(parsed.error.issues.map((i) => `${i.path.join('.') || 'the document'}: ${i.message}`));
  const m = parsed.data;
  const raw = readFileSync(join(dir, 'rig.bin'));
  const { generated, reference } = m.bodies;
  const problems = [...arrayProblems('bodies.generated', generated, raw.length), ...arrayProblems('bodies.reference', reference, raw.length)];
  if (problems.length) return refuse(problems);
  return {
    schema: m.schema,
    id: m.request,
    generatorVersion: m.generatorVersion,
    blender: m.blender,
    labels: m.labels,
    geometryHashStored: m.geometryHashStored ?? null,
    generated: body(raw, generated),
    reference: body(raw, reference),
  };
}
