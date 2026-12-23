/**
 * Contracts of the deformation engine (Stage III Part III, global stage 4): the run configuration and the
 * renderer-independent deformation output (`fae.deformation.output/1`). Nothing here is read by a production stage: the
 * engine stays opt-in (docs/deformation/FEATURE_FLAGS.md).
 *
 * Frame. Every position is in the generated rig's armature space as Blender stores it: metres, +Z up, the character
 * facing −Y, right-handed, row-major 4×4 matrices. Conversion to a renderer (glTF/Three.js +Y up) happens only at a
 * renderer adapter (Stage III Part VI), never here.
 *
 * Vertex identity. Vertices are in the generator's Blender order (13 380 body vertices for the MakeHuman base); the
 * output carries a topology hash (face list) and the bind-position hash so a consumer can refuse a mismatch. glTF
 * splits vertices at UV seams and reorders them, so a renderer needs an explicit source-vertex map (Part VI).
 */
import { z } from 'zod';
import { SKINNING_MODES } from './skinning.js';

export const DEFORMATION_CONTRACT = 'fae.deformation/1';
export const DEFORMATION_OUTPUT_SCHEMA = 'fae.deformation.output/1';

export const DEFORMATION_FRAME = {
  space: 'armature',
  units: 'm',
  up: '+Z',
  forward: '-Y',
  handedness: 'right',
  matrixLayout: 'row-major',
} as const;

/** One corrective in the stack: its id, version and options (the options are part of the fingerprint). */
export const CorrectiveSpecSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  enabled: z.boolean().default(true),
  options: z.record(z.string(), z.unknown()).default({}),
});
export type CorrectiveSpec = z.infer<typeof CorrectiveSpecSchema>;

/**
 * How the correction behaves in time on a track (temporal-blend.ts): 'path-envelope' (default since engine 0.7.0,
 * ADR-052) solves it at whole frames and lets it change by no more than a share of the skin's own motion in a step;
 * 'per-pose' solves it afresh at every instant; 'key-blend' solves it at whole frames and blends those, and did not meet
 * the rule written for a mode over time (docs/deformation/TEMPORAL.md §11.2). A single pose (`deformPose`) is the same
 * under all of them.
 */
export const TEMPORAL_MODES = ['per-pose', 'key-blend', 'path-envelope'] as const;

export const DeformationConfigSchema = z.object({
  /** skinning the correctives were made for and run on; 'dual-quaternion' is within 0.023 mm of Blender's "preserve volume" */
  skinning: z.enum(SKINNING_MODES).default('dual-quaternion'),
  /** per-vertex DQS weight for 'hybrid' (1 = DQS), by body part; unspecified parts use `hybridDefault` */
  hybridByPart: z.record(z.string(), z.number().min(0).max(1)).default({}),
  hybridDefault: z.number().min(0).max(1).default(1),
  correctives: z.array(CorrectiveSpecSchema).default([]),
  temporal: z.enum(TEMPORAL_MODES).default('path-envelope'),
  quality: z.enum(['preview', 'validation']).default('validation'),
});
export type DeformationConfig = z.infer<typeof DeformationConfigSchema>;
export type DeformationConfigInput = z.input<typeof DeformationConfigSchema>;

/** Per-corrective activation and contribution for one pose. */
export interface CorrectiveDiagnostics {
  id: string;
  version: string;
  /** vertices the corrective moved, and by how much (m) */
  movedVertices: number;
  maxDisplacement: number;
  meanDisplacement: number;
  /** corrective-specific detail (mask size, pairs before/after, guard rounds, pose-space regions out of range, …) */
  detail: Record<string, unknown>;
  ms: number;
}

export interface PoseDeformation {
  pose: string;
  positions: Float64Array;
  correctives: CorrectiveDiagnostics[];
  /** largest total corrective displacement over the skinned position, m */
  maxCorrection: number;
  /** pose features outside the range the pose-space correctives were trained on */
  outOfRange: string[];
}

/** The JSON form of the output; positions are written beside it (positions.bin, float64, poses in order) or returned in memory. */
export const DeformationOutputSchema = z.object({
  schema: z.literal(DEFORMATION_OUTPUT_SCHEMA),
  engine: z.string(),
  frame: z.object({
    space: z.literal('armature'),
    units: z.literal('m'),
    up: z.literal('+Z'),
    forward: z.literal('-Y'),
    handedness: z.literal('right'),
    matrixLayout: z.literal('row-major'),
  }),
  vertexIdentity: z.object({ vertexCount: z.number().int().positive(), topologyHash: z.string(), bindHash: z.string(), order: z.literal('blender-generator') }),
  skinning: z.object({ mode: z.enum(SKINNING_MODES), weightSet: z.literal('all'), maxInfluences: z.number().int().positive() }),
  correctives: z.array(z.object({ id: z.string(), version: z.string() })),
  /** the body's measured proportions, the measures outside the range the engine was measured on (NOT VERIFIED there) and rig bones that are not MakeHuman bones (support.ts) */
  body: z
    .object({
      measures: z.record(z.string(), z.number().nullable()),
      outsideMeasuredRange: z.array(z.string()),
      unknownBones: z.array(z.string()),
    })
    .optional(),
  fingerprint: z.string(),
  poses: z.array(
    z.object({
      pose: z.string(),
      positionsHash: z.string(),
      maxCorrectionM: z.number(),
      outOfRange: z.array(z.string()),
      correctives: z.array(
        z.object({
          id: z.string(),
          version: z.string(),
          movedVertices: z.number(),
          maxDisplacementM: z.number(),
          meanDisplacementM: z.number(),
          ms: z.number(),
          detail: z.record(z.string(), z.unknown()),
        }),
      ),
    }),
  ),
});
export type DeformationOutput = z.infer<typeof DeformationOutputSchema>;
