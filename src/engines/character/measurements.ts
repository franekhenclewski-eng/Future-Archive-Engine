/**
 * Reference measurements of the cinematic identities, taken in the neutral standing reference pose P0 by the
 * identity asset build (src/engines/cycles/blender/identity_asset.py), never in an animated frame.
 *
 * The committed file src/engines/character/measurements.json is written by `npm run fae -- characters measure`
 * (builds missing identity assets with Blender) and read here without Blender, so the validator, staging and the
 * composition tools work in CI. A test fails when an identity changed and the file was not re-measured.
 *
 * It lives in the character engine (src/pipeline/reference-measurements.ts re-exports it) because the locomotion plan
 * and its callers in other engines need the measured legs, and an engine never imports the pipeline.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { paths } from '../../core/paths.js';
import { PROPORTIONS } from './body-geometry.js';
import { characters, type CharacterDef } from './characters.js';
import { identityHash } from './identity.js';
import type { LegChain } from './posture.js';

export const MEASUREMENTS_FILE = 'src/engines/character/measurements.json';

const SolePoint = z.tuple([z.number(), z.number()]);

/**
 * The locomotion plan's foot of an identity (identity_asset.py → legs.measure, rest pose): sole frame (origin = the
 * ankle projected onto the sole plane; [forward, up] pairs), metres. The plan's identity drawer uses it (gait/body.ts).
 */
export const MeasuredFoot = z.object({
  ankleSole: z.number().positive(),
  heelPivot: SolePoint,
  mtp: SolePoint,
  /** the toe bone whose head is the MTP joint line and whose frame carries the ball and tip */
  mtpBone: z.string(),
  ball: SolePoint,
  tip: SolePoint,
  halfWidth: z.number().positive(),
  toeBones: z.array(z.string()),
  toeLimit: z.number().positive(),
  envelope: z.object({ foot: z.array(SolePoint).min(1).max(24), toe: z.array(SolePoint).min(1).max(24) }),
});
export type MeasuredFoot = z.infer<typeof MeasuredFoot>;

export const ReferenceMeasurements = z.object({
  height: z.number().positive(),
  bodyMeshHeight: z.number().positive(),
  shoulderHeight: z.number().positive(),
  shoulderHalfWidth: z.number().positive(),
  shoulderForward: z.number(),
  upperArm: z.number().positive(),
  forearm: z.number().positive(),
  handIndex: z.number().positive(),
  handMiddle: z.number().positive(),
  reach: z.number().positive(),
  hipHeight: z.number().positive(),
  hipHalfWidth: z.number().positive(),
  thigh: z.number().positive(),
  shin: z.number().positive(),
  kneeHeight: z.number().positive(),
  ankleHeight: z.number().positive(),
  eyeHeight: z.number().positive().nullable(),
  /** the rest-pose foot of the locomotion plan (scene contract 2.0.0); absent in records measured before it */
  foot: MeasuredFoot.optional(),
  /** the rest-pose leg the Cycles adapter solves on: joint distances, hip height above the sole plane (metres) */
  restLeg: z.object({ hipHeight: z.number().positive(), hipHalfWidth: z.number().positive(), thigh: z.number().positive(), shin: z.number().positive() }).optional(),
  /**
   * the front of the bent knee with the suit and the knee guard, [up along the shin, forward] of the knee joint (metres;
   * cycles identity-knee.ts, read from the finished model): the locomotion plan kneels on it (gait/body.ts)
   */
  knee: z.array(SolePoint).min(1).max(24).optional(),
});
export type ReferenceMeasurements = z.infer<typeof ReferenceMeasurements>;

export const MeasurementsFile = z.object({
  $comment: z.string(),
  schema: z.literal(1),
  /** neutral standing pose the values were taken in (identity_asset.py P0) */
  pose: z.string(),
  characters: z.record(
    z.string(),
    z.object({
      identityHash: z.string(),
      /** identity asset the values come from (identity + builder source hash) */
      asset: z.string(),
      blender: z.string(),
      metres: ReferenceMeasurements,
    }),
  ),
});
export type MeasurementsFile = z.infer<typeof MeasurementsFile>;

let cache: MeasurementsFile | null = null;

export function loadMeasurements(file = path.join(paths.root, MEASUREMENTS_FILE)): MeasurementsFile {
  if (file === path.join(paths.root, MEASUREMENTS_FILE) && cache) return cache;
  const m = MeasurementsFile.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (file === path.join(paths.root, MEASUREMENTS_FILE)) cache = m;
  return m;
}

/** Measurements of one identity (metres), or null when it has no cinematic build or none were taken. */
export function referenceMeasurements(def: CharacterDef, file?: MeasurementsFile): ReferenceMeasurements | null {
  const m = (file ?? loadMeasurements()).characters[def.id];
  return m ? m.metres : null;
}

/**
 * Leg chain of a character in metres: measured (cinematic identities) or the procedural rig's proportions
 * (body-geometry.ts PROPORTIONS: hip joint 0.535, thigh = shin = 0.245, ankle 0.045 of the height).
 */
export function legChainFor(def: CharacterDef, file?: MeasurementsFile): LegChain {
  const m = referenceMeasurements(def, file);
  if (m) return { hipHeight: m.hipHeight, thigh: m.thigh, shin: m.shin, ankleHeight: m.ankleHeight };
  const h = def.height;
  const P = PROPORTIONS;
  return { hipHeight: (P.pelvis + P.hipY) * h, thigh: P.thigh * h, shin: P.shin * h, ankleHeight: P.ankle * h };
}

/** Identities whose committed measurements are missing or belong to an older definition. */
export function staleMeasurements(file: MeasurementsFile = loadMeasurements(), lib: Record<string, CharacterDef> = characters): string[] {
  const out: string[] = [];
  for (const d of Object.values(lib)) {
    if (!d.cinematic) continue;
    const m = file.characters[d.id];
    if (!m) out.push(`${d.id}: not measured`);
    else if (m.identityHash !== identityHash(d)) out.push(`${d.id}: measured for identity ${m.identityHash}, now ${identityHash(d)}`);
  }
  return out;
}
