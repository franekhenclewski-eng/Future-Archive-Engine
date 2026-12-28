/**
 * The motion track contract (`fae.motion.track/1`): what every generator of the motion engine produces and what motion
 * QC, the deformation engine and the Blender diagnostics read.
 *
 * A track is a fixed-rate sequence of poses of one validated skeleton, plus everything needed to judge it without
 * re-running the generator: the stages the sequence was built from (each required or optional, with its status), the
 * contacts it claims, the objects it moves and the attachments that tie them to the body. Contacts are explicit about
 * what they are (docs/motion/INTERACTION.md): visual proximity, geometric contact, constrained attachment and
 * physically simulated contact are different claims and are never reported as one another.
 */
import { xMul, type V3, type Xform } from './math.js';
import type { CanonicalJoint, MotionPose } from './skeleton.js';

export const MOTION_TRACK_SCHEMA = 'fae.motion.track/1';

/**
 * What a contact claims, weakest first:
 * - visual-proximity: the parts are near each other in the frame; nothing is touching;
 * - geometric-contact: the surfaces touch within tolerance (measured), nothing holds them together;
 * - constrained-attachment: a kinematic constraint carries one with the other (a held cup follows the hand);
 * - physically-simulated: a solver produced the contact (not produced by the motion engine in Part IV).
 */
export type ContactKind = 'visual-proximity' | 'geometric-contact' | 'constrained-attachment' | 'physically-simulated';
export const CONTACT_KINDS: readonly ContactKind[] = ['visual-proximity', 'geometric-contact', 'constrained-attachment', 'physically-simulated'];

/** A foot planted on a surface over a frame range: its contact point(s) must not slide or sink while planted. */
export interface FootPlant {
  side: 'L' | 'R';
  /** first and last frame (inclusive) of the stance */
  frames: [number, number];
  /** world pose of the foot bone while planted (the lock target) */
  lock: Xform;
  /** surface height under the foot, metres */
  ground: number;
  /** heel-strike / flat / toe-off sub-phases, frames (inclusive), for the roll of the foot */
  phases?: { heel: [number, number]; flat: [number, number]; toe: [number, number] };
}

/** A declared contact between a body part and an object or surface. */
export interface ContactSpan {
  id: string;
  kind: ContactKind;
  /** the body part (a canonical joint: a hand, a finger, a foot) */
  joint: CanonicalJoint;
  /** what it touches: an object id or a surface id */
  target: string;
  frames: [number, number];
  /** tolerance of a geometric contact, metres (the gap allowed) */
  tolerance?: number;
}

/** A rigid object the track moves (a cup) or keeps still (a table): world pose per frame. */
export interface ObjectTrack {
  id: string;
  /** shape for contact and support checks (object frame, origin at its centre) */
  shape: { kind: 'box'; size: V3 } | { kind: 'cylinder'; radius: number; length: number; axis: 'x' | 'y' | 'z' };
  mass?: number;
  /** world pose per frame (same length as the track's frames) */
  poses: Xform[];
  /** static surfaces only: the top face the object offers as support; `centre` in the world, `halfSize` along the object's own x axis and across it */
  supportTop?: { height: number; halfSize: [number, number]; centre: [number, number] };
}

/** A kinematic attachment: from frame a to b the object follows the bone with a fixed offset. */
export interface Attachment {
  object: string;
  /** the bone (index in the skeleton) the object is carried by */
  bone: number;
  joint: CanonicalJoint;
  frames: [number, number];
  /** the object's pose in the bone's frame (constant while attached) */
  offset: Xform;
}

export type StageStatus = 'done' | 'skipped' | 'failed' | 'not-run';

/** One stage of a sequence (approach, reach, grip, lift, …). A required stage that is not done fails the sequence. */
export interface StageRecord {
  name: string;
  required: boolean;
  status: StageStatus;
  frames: [number, number] | null;
  /** why a stage is skipped, failed or not run; what was measured when it is done */
  reason: string;
  /** measured values of the stage (reach shortfall, grip verdict, …) */
  measures?: Record<string, number | string | boolean>;
}

export interface MotionTrack {
  schema: typeof MOTION_TRACK_SCHEMA;
  /** generator id and version ("motion.scenario.cup@1.0.0") */
  generator: string;
  /** the skeleton the poses belong to (rig fingerprint) and its bone count */
  skeleton: { fingerprint: string; bones: number };
  fps: number;
  frames: MotionPose[];
  stages: StageRecord[];
  plants: FootPlant[];
  contacts: ContactSpan[];
  objects: ObjectTrack[];
  attachments: Attachment[];
  /** free-form notes the generator wants a reader to see (assumptions, estimates) */
  notes: string[];
}

/** The sequence verdict from its stages: every required stage must be done; a failed optional stage is a warning. */
export function stageVerdict(stages: readonly StageRecord[]): { ok: boolean; failedRequired: string[]; warnings: string[] } {
  const failedRequired = stages.filter((s) => s.required && s.status !== 'done').map((s) => `${s.name}: ${s.status} (${s.reason})`);
  const warnings = stages.filter((s) => !s.required && (s.status === 'failed' || s.status === 'not-run')).map((s) => `${s.name}: ${s.status} (${s.reason})`);
  return { ok: failedRequired.length === 0, failedRequired, warnings };
}

/** World pose of an attached object at a frame from the bone's world transform. */
export const attachedPose = (bone: Xform, offset: Xform): Xform => xMul(bone, offset);
