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
import type { MeasuredLeg } from './gait/index.js';
import { DEG } from './gait/frame.js';
import { identityHash } from './identity.js';
import type { LegChain } from './posture.js';

export const MEASUREMENTS_FILE = 'src/engines/character/measurements.json';

const SolePoint = z.tuple([z.number(), z.number()]);
const Vertex = z.tuple([z.number(), z.number(), z.number()]);
const BootSole = z.object({ heel: z.array(Vertex).length(2), foot: z.array(Vertex).length(4), toe: z.array(Vertex).length(4) });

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
  /**
   * where the sampled sole vertices of each boot lie in the sole frame, [left, up, forward] (metres), and how far each knee
   * points outwards of its foot at rest (degrees); cycles identity-sole.ts, read from the finished model. The foot-contact
   * metrics judge the drawn boot and the drawn knee by them
   */
  sole: z.object({ L: BootSole, R: BootSole }).optional(),
  kneeOut: z.object({ L: z.number(), R: z.number() }).optional(),
});
export type ReferenceMeasurements = z.infer<typeof ReferenceMeasurements>;

/** One measured character. */
const Measured = z.object({
  /** identity hash of the library definition; for a record of `generated`, the body is in its key */
  identityHash: z.string(),
  /** the build the values come from (identity + builder source hash; cycles identityAssetName) */
  asset: z.string(),
  blender: z.string(),
  metres: ReferenceMeasurements,
});
type Measured = z.infer<typeof Measured>;

export const MeasurementsFile = z.object({
  $comment: z.string(),
  schema: z.literal(1),
  /** neutral standing pose the values were taken in (identity_asset.py P0) */
  pose: z.string(),
  characters: z.record(z.string(), Measured),
  /**
   * The same characters drawn with a generated body (`cast[].body`), by `<character id>-gen-<request hash>`: another body
   * in the same costume has another foot and other legs. The committed file holds the bodies the committed specs name; a
   * body is also measured when it is generated, into a file of this form beside it (src/pipeline/generated-bodies.ts).
   */
  generated: z.record(z.string(), Measured).default({}),
});
export type MeasurementsFile = z.infer<typeof MeasurementsFile>;

let cache: MeasurementsFile | null = null;

export function loadMeasurements(file = path.join(paths.root, MEASUREMENTS_FILE)): MeasurementsFile {
  if (file === path.join(paths.root, MEASUREMENTS_FILE) && cache) return cache;
  const m = MeasurementsFile.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (file === path.join(paths.root, MEASUREMENTS_FILE)) cache = m;
  return m;
}

/**
 * The record measured for exactly this character: a library character's by its id, a generated body's by its request,
 * from the committed file or, for a body no committed spec names, from the file beside the body. A record of another
 * definition (identity hash) is no record.
 */
function measuredRecord(def: CharacterDef, file: MeasurementsFile = loadMeasurements()): Measured | null {
  const generated = def.cinematic?.generated;
  if (!generated) return current(file.characters[def.id], identityHash(def));
  const { generated: _body, ...cinematic } = def.cinematic!;
  const hash = identityHash({ ...def, cinematic });
  const key = `${def.id}-gen-${generated.requestHash}`;
  const committed = current(file.generated[key], hash);
  if (committed) return committed;
  const beside = path.join(path.dirname(path.resolve(paths.root, generated.blend)), path.basename(MEASUREMENTS_FILE));
  return fs.existsSync(beside) ? current(loadMeasurements(beside).generated[key], hash) : null;
}

const current = (m: Measured | undefined, hash: string): Measured | null => (m && m.identityHash === hash ? m : null);

/**
 * The legs and the foot the locomotion plan is built for when this character is drawn from its cinematic body: its rest
 * legs and its rest foot as the identity build measured them. Null (the plan falls back to the procedural foot) for a
 * character without a cinematic build, and for a definition or a generated body that was never measured.
 */
export function measuredLegFor(def: CharacterDef, file?: MeasurementsFile): MeasuredLeg | null {
  if (!def.cinematic) return null;
  const { foot, restLeg, knee, sole, kneeOut } = measuredRecord(def, file)?.metres ?? {};
  if (!foot || !restLeg) return null;
  return {
    hipHeight: restLeg.hipHeight,
    hipHalfWidth: restLeg.hipHalfWidth,
    thigh: restLeg.thigh,
    shin: restLeg.shin,
    ankleHeight: foot.ankleSole,
    foot: {
      ankle: foot.ankleSole,
      heelPivot: foot.heelPivot,
      mtp: foot.mtp,
      ball: foot.ball,
      tip: foot.tip,
      halfWidth: foot.halfWidth,
      toeLimit: foot.toeLimit,
      envelope: foot.envelope,
      ...(sole ? { sole } : {}),
    },
    ...(knee ? { knee } : {}),
    ...(kneeOut ? { kneeOut: { L: kneeOut.L * DEG, R: kneeOut.R * DEG } } : {}),
  };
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

/**
 * What is wrong with the measurements of `defs` (default: the library's cinematic characters; a character drawn with a
 * generated body is given as castCharacter resolves it): not measured, measured for an older definition, taken before
 * the plan's foot, legs, soles and knees were (`foot`, `restLeg`, `knee`, `sole`, `kneeOut`), or taken from another build than the current one. The builder is the
 * cycles engine's, which this engine does not import, so the caller names the current build (cycles identityAssetName).
 */
export function staleMeasurements(currentAsset: (def: CharacterDef) => string, file: MeasurementsFile = loadMeasurements(), defs: readonly CharacterDef[] = Object.values(characters)): string[] {
  const out: string[] = [];
  for (const d of defs) {
    if (!d.cinematic) continue;
    const body = d.cinematic.generated;
    const name = body ? `${d.id} with the body ${body.spec}` : d.id;
    const m = measuredRecord(d, file);
    if (!m) {
      const older = body ? undefined : file.characters[d.id];
      out.push(older ? `${name}: measured for identity ${older.identityHash}, now ${identityHash(d)}` : `${name}: not measured`);
      continue;
    }
    const missing = (['foot', 'restLeg', 'knee', 'sole', 'kneeOut'] as const).filter((k) => !m.metres[k]);
    if (missing.length) out.push(`${name}: measured without ${missing.join(' and ')}`);
    const asset = currentAsset(d);
    if (m.asset !== asset) out.push(`${name}: measured on ${m.asset}, the current build is ${asset}`);
  }
  return out;
}
