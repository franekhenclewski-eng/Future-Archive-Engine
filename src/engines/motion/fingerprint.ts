/**
 * Cache keys of the motion engine (Stage III Part IV, global stage 4). A motion track is reused only if everything that
 * shapes it is the same:
 *
 * - the engine: its version and contract, the track schema and the generator id with its version;
 * - the skeleton: its fingerprint (`skeletonFingerprint`: bones, parents, rest transforms, joint mapping);
 * - the request: the scenario spec as given (surfaces, object, start, hand, timing overrides, recovery on or off);
 * - the constants the generator reads: stage timing, scenario ratios, gait parameters, the locomotion planning
 *   constants, the motion QC thresholds (the recovery the track went through depends on them) and the object model.
 *
 * Constants are hashed by value, so changing one invalidates the key even when a version was not bumped. The run mode,
 * output paths, the sheet settings and the time of the run are not inputs and never invalidate a track.
 *
 * `trackHash` hashes a built track's numbers as float64 bit patterns: two equal hashes mean bit-identical tracks. It
 * is how same-machine determinism is checked; cross-machine equality has not been tested (docs/motion/README.md).
 */
import { stableJson } from '../../core/generation/artifact.js';
import { sha256Hex } from '../../core/canonical.js';
import { manifest } from './manifest.js';
import { MOTION_TRACK_SCHEMA, type MotionTrack } from './track.js';
import { CUP_SCENARIO_GENERATOR, CUP_SCENARIO_GENERATOR_1_1, CUP_SCENARIO_RATIOS, CUP_TIMING, MOTION_SCENARIO_VERSION, type CupScenarioSpec } from './scenario.js';
import {
  EXTRA_ROLL_ITERATIONS,
  GAITS,
  HEEL_RISE,
  HIP_CREST,
  HIP_PLAN_RATE,
  HIP_TURN,
  HIP_VERTICAL_SPEED,
  LEG_REACH,
  MAX_STANCE_PIVOT,
  PELVIS_DROP_WINDOW,
  PIVOT_HOLD_ITERATIONS,
  ROLL_WINDOW,
  RUN_FLAT_SOFTNESS,
  RUN_FLIGHT_RISE,
  RUN_HEEL_SOFTNESS,
  RUN_LANDING_AHEAD,
  RUN_STANCE_DORSIFLEXION,
  RUN_TURN_FIRST,
  STANCE_PIVOT_PITCH,
  SWING_REACH_SOFTNESS,
  TOE_RELEASE,
  WALK_LEGS,
} from './locomotion.js';
import { STANDING_KNEE } from './stance.js';
import { MOTION_QC_THRESHOLDS } from './qc.js';
import { MOTION_CUP } from './objects.js';
import { GRASP_TOLERANCES, MOTION_GRASP_VERSION, OPEN_HAND, SUPPORT_ADDUCTION_MAX_DEG } from './grasp.js';
import { GRASP_POLES, KNEE_BEND, MOTION_INTERACTION_VERSION, ORIENTATION_TOLERANCE_DEG, PRE_GRASP_SAMPLES } from './interaction.js';
import { MOTION_RECOVERY_VERSION, RECOVERY_GUARD_MM } from './recovery.js';
import { JOINT_LIMITS, LIMIT_TOLERANCE_DEG } from './anatomy.js';
import { manifest as characterManifest } from '../character/manifest.js';
import { characterSystem } from '../character/index.js';

const sha = (s: string | Uint8Array): string => sha256Hex(s);

/**
 * The generator-side constants of the cup scenario, by value: timing, ratios, gaits, locomotion, QC thresholds, the
 * cup, the grasp and interaction tolerances (with the support adduction limit, the knee bend and the pre-grasp
 * sampling of 1.1.0), the recovery rules' version and guard, the joint limits, the module versions of grasp and
 * interaction, and the character engine whose grasp solver `chooseGrasp` calls: its version, its grasp engine version
 * and, by value, the grasp strategies the cup's affordances list with the working limits of their grasp types.
 */
export function cupScenarioConstants(): Record<string, unknown> {
  return {
    timing: CUP_TIMING,
    ratios: CUP_SCENARIO_RATIOS,
    gaits: GAITS,
    locomotion: {
      STANDING_KNEE,
      LEG_REACH,
      SWING_REACH_SOFTNESS,
      PELVIS_DROP_WINDOW,
      ROLL_WINDOW,
      TOE_RELEASE,
      EXTRA_ROLL_ITERATIONS,
      MAX_STANCE_PIVOT,
      STANCE_PIVOT_PITCH,
      PIVOT_HOLD_ITERATIONS,
      HIP_VERTICAL_SPEED,
      HIP_TURN,
      HIP_CREST,
      HIP_PLAN_RATE,
      HEEL_RISE,
      WALK_LEGS,
      RUN_LANDING_AHEAD,
      RUN_FLIGHT_RISE,
      RUN_TURN_FIRST,
      RUN_STANCE_DORSIFLEXION,
      RUN_HEEL_SOFTNESS,
      RUN_FLAT_SOFTNESS,
    },
    qc: MOTION_QC_THRESHOLDS,
    cup: MOTION_CUP,
    grasp: { version: MOTION_GRASP_VERSION, tolerances: GRASP_TOLERANCES, openHand: OPEN_HAND, supportAdductionMaxDeg: SUPPORT_ADDUCTION_MAX_DEG },
    interaction: { version: MOTION_INTERACTION_VERSION, poles: GRASP_POLES, orientationToleranceDeg: ORIENTATION_TOLERANCE_DEG, kneeBend: KNEE_BEND, preGraspSamples: PRE_GRASP_SAMPLES },
    recovery: { version: MOTION_RECOVERY_VERSION, guardMm: RECOVERY_GUARD_MM },
    anatomy: { limits: JOINT_LIMITS, limitToleranceDeg: LIMIT_TOLERANCE_DEG },
    character: { id: characterManifest.id, version: characterManifest.version, grasp: cupGraspDefinitions() },
  };
}

/** The character engine's grasp definitions the cup scenario reads: engine version, listed strategies and their limits. */
function cupGraspDefinitions(): Record<string, unknown> {
  const { GRASP_ENGINE_VERSION, GRASP_STRATEGIES } = characterSystem.grasp;
  const { GRASP_LIMITS } = characterSystem;
  const ids = [...new Set(MOTION_CUP.affordances.flatMap((a) => a.strategies))].sort();
  const strategies = Object.fromEntries(ids.map((id) => [id, GRASP_STRATEGIES[id] ?? null]));
  const types = [...new Set(ids.map((id) => GRASP_STRATEGIES[id]?.grasp).filter((g): g is NonNullable<typeof g> => !!g))].sort();
  return { engine: GRASP_ENGINE_VERSION, strategies, limits: Object.fromEntries(types.map((g) => [g, GRASP_LIMITS[g]])) };
}

/** Cache key (24 hex) of a cup scenario track: engine, generator, skeleton, spec and constants. */
export function cupScenarioKey(skeletonFingerprint: string, ground: number, spec: CupScenarioSpec): string {
  return sha(
    stableJson({
      engine: { id: manifest.id, version: manifest.version, contract: manifest.contract },
      schema: MOTION_TRACK_SCHEMA,
      generator: { scenario: MOTION_SCENARIO_VERSION, ids: [CUP_SCENARIO_GENERATOR, CUP_SCENARIO_GENERATOR_1_1] },
      skeleton: skeletonFingerprint,
      ground,
      spec,
      constants: cupScenarioConstants(),
    }),
  ).slice(0, 24);
}

/**
 * Content hash (24 hex) of a built track: every number of every frame, object pose and attachment as float64 bits,
 * plus the structural records (stages, plants, contacts, notes) as stable JSON.
 */
export function trackHash(track: MotionTrack): string {
  const nums: number[] = [];
  for (const f of track.frames) {
    nums.push(...f.root.q, ...f.root.t);
    for (const q of f.local) nums.push(...q);
  }
  for (const o of track.objects) for (const p of o.poses) nums.push(...p.q, ...p.t);
  for (const a of track.attachments) nums.push(...a.offset.q, ...a.offset.t);
  const bits = Float64Array.from(nums);
  const numeric = sha(new Uint8Array(bits.buffer, bits.byteOffset, bits.byteLength));
  const { frames: _f, objects, attachments, ...rest } = track;
  void _f;
  const structure = stableJson({ ...rest, objects: objects.map(({ poses: _p, ...o }) => (void _p, o)), attachments: attachments.map(({ offset: _o, ...a }) => (void _o, a)) });
  return sha(`${numeric}:${sha(structure)}`).slice(0, 24);
}
