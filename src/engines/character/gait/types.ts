/**
 * Contract types of the contact-space locomotion plan (locomotion 2.0.0).
 *
 * One pure plan per character and shot is the single source of truth for root motion, footprints, contact windows,
 * foot poses and the pelvis; the Three.js legs, the Blender legs, audio footsteps, the camera track, continuity and
 * QC all read it. Conventions (frozen):
 *  - world: spec world, y up, metres. Heading h faces (sin h, 0, cos h); left is (cos h, 0, −sin h);
 *  - time: shot-local seconds, continuous. The plan has no fps input (purity by type);
 *  - sole frame: origin = the ankle joint projected onto the sole plane at rest; +z forward, +y up, +x left.
 *    Pitch θ > 0 = toes up, θ < 0 = heel up; toe bend β ≥ 0 = toe segment dorsiflexed (toes up relative to the foot);
 *  - quaternions are [x, y, z, w] in the spec world; angles are radians and unwrapped.
 *
 * A plan is plain JSON: `JSON.parse(JSON.stringify(plan))` samples identically (tested).
 */
import type { CharacterPlacement } from '../../../core/schema.js';

/** The locomotion of every film: in the payload, the shot keys, the shot records and the reports. */
export const LOCOMOTION_VERSION = '2.0.0';
/** How a report names it (production plan, character contracts). */
export const LOCOMOTION_LABEL = `locomotion ${LOCOMOTION_VERSION} (plan)` as const;

export type Side = 'L' | 'R';
export const DRAWERS = ['procedural', 'identity'] as const;
export type Drawer = (typeof DRAWERS)[number];
export type V3 = [number, number, number];
export type Quat = [number, number, number, number];

/**
 * Register §5 closed list of reason codes. The plan emits 'turn-step', 'authored-step' and 'kneel-transition' (the
 * solvers emit 'out-of-reach').
 */
export type ReasonCode = 'out-of-reach' | 'turn-step' | 'authored-step' | 'kneel-transition';
export type ContactPoint = 'heel' | 'ball' | 'tip';
export type FootPhase = 'HS' | 'FF' | 'HO' | 'swing' | 'stand';

export interface GaitBody {
  height: number;
  /** hip joint height at rest (m): the leg length of the gait's Froude scaling */
  legLength: number;
  hipHalfWidth: number;
  /** half the lateral distance between the footprints' origins */
  stanceHalfWidth: number;
  /** the character's gait factor (CharacterDef.gait): walk speed = (action.speed ?? 1) · gait */
  gait: number;
}

export interface LegGeometry {
  /** hip joint height above the sole plane at rest (m) */
  hipHeight: number;
  hipHalfWidth: number;
  thigh: number;
  shin: number;
  /** height of the knee joint over the floor (m) when the drawn knee rests on it, in a kneel on the toes */
  knee: number;
}

/**
 * Sole vertices of one foot, chosen on the undeformed model by one rule (gait/sole.ts): the same vertices in every sample
 * of a shot, each group ordered medial, lateral, the rear pair before the front pair. Which of them stand on the floor
 * follows from the two-segment foot (gait/foot.ts).
 */
export interface SolePoints {
  /** the two at the heel-strike pivot line of the foot segment: on the floor while the heel is active, also in the heel roll */
  heel: V3[];
  /** the four corners of the foot segment's sole: on the floor while the foot is flat (heel and ball active, after HS-FF) */
  foot: V3[];
  /** the four corners of the toe segment's sole: on the floor while the ball (or only the tip) is active, also in heel-off */
  toe: V3[];
}

/** Sole frame of the rest foot, metres; points are [z, y] pairs (x = 0). */
export interface FootGeometry {
  /** ankle joint height above the sole plane */
  ankle: number;
  /** the register's heel point: the lowest envelope point at pitch θ_HS (foot segment) */
  heelPivot: [number, number];
  /** toe (MTP) joint */
  mtp: [number, number];
  /** sole under the MTP (toe segment) */
  ball: [number, number];
  /** front-most sole point (toe segment) */
  tip: [number, number];
  halfWidth: number;
  /** largest toe dorsiflexion (rad) */
  toeLimit: number;
  /** sagittal outline of the drawn foot: the foot segment (behind the MTP) and the toe segment */
  envelope: { foot: Array<[number, number]>; toe: Array<[number, number]> };
  /**
   * Where the sampled sole vertices of the drawn boot lie in the sole frame ([x to the character's left, y up, z forward]):
   * what the foot-contact metrics compare the picture of the boot with. Absent when the drawn boot is not known: a foot
   * that was estimated, or measured before this was.
   */
  sole?: Record<Side, SolePoints>;
  /**
   * `measured` on the identity build that is drawn, `estimated` (measured on another build, or the procedural boot at the
   * measured ankle height) or, never measured, `procedural-fallback`; `procedural` is the Three.js figure's own boot
   */
  source: 'procedural' | 'measured' | 'estimated' | 'procedural-fallback';
}

export interface DrawerGeometry {
  leg: LegGeometry;
  foot: FootGeometry;
}

/** The floor under (x, z): height (null outside the set), the level's name, and false on stairs (a range of heights). */
export interface FloorSample {
  y: number | null;
  level: string;
  single: boolean;
  /** open ground (dunes, not a built floor): its rise per metre toward +x and toward +z; [0, 0] where it is level */
  slope?: [number, number];
  /** on a tread: the middle of its width, its width (m) and the line its steps go along, up or down (rad, 0 = along z) */
  steps?: { at: [number, number]; width: number; heading: number };
}
export type FloorSampler = (x: number, z: number) => FloorSample;

export type ResolvedTarget = { kind: 'static'; position: V3 } | { kind: 'cast'; cast: string } | { kind: 'moving'; ref: string };

/** Pass-1 root track of another cast member (x, z) on a fixed grid anchored at t0. */
export interface RootTrack {
  cast: string;
  t0: number;
  dt: number;
  xz: Array<[number, number]>;
}

/**
 * The acting pelvis envelope: the weighted idle and acting clip pelvis offsets (runtime/acting-pelvis.ts), metres in
 * the character's heading frame, on a fixed grid. drop: down; back: backwards; side: to the left; bob: up.
 */
export interface PelvisEnvelope {
  t0: number;
  dt: number;
  drop: number[];
  back: number[];
  side: number[];
  bob: number[];
}

export interface PlanInput {
  envId: string;
  placement: CharacterPlacement;
  castDef: { id: string; height: number; gait: number };
  body: GaitBody;
  drawers: Record<Drawer, DrawerGeometry>;
  floor: FloorSampler;
  /** every `at` / `path` ref of the placement, keyed by `pointKey(ref)`, resolved to a world position */
  points: Record<string, V3>;
  /** every action target, keyed by `pointKey(ref)` */
  targets: Record<string, ResolvedTarget>;
  others: Record<string, RootTrack>;
  acting: PelvisEnvelope;
  /** the heading the character has at t = 0 before any facing turn (the path heading for a walk starting at 0) */
  initialHeading: number;
  /** seconds; the plan is defined on [0, horizon] and holds its last state beyond */
  horizon: number;
  /** the shot's duration (s): a sit whose `end` is not before it lasts through the tail of the shot's transition too */
  shotDuration?: number;
  /** when its last picture is shown (s): its duration and the tail of its transition. A walk that arrives later is cut on its way */
  shotEnd?: number;
}
/** An action of the placement a plan is made for. */
export type Action = PlanInput['placement']['actions'][number];

export interface Footprint {
  side: Side;
  /** sole-frame origin on the floor */
  origin: V3;
  yaw: number;
  level: string;
  /**
   * The plane of open ground under the whole sole, as the foot lies on it (rad): pitch (> 0: it rises toward the toes) and
   * roll (> 0: toward the character's left). Absent on a level floor.
   */
  tilt?: [number, number];
}

export interface Stance {
  side: Side;
  footprint: Footprint;
  /** heel strike, foot flat, heel off, toe off (s). A stance that never lifts has ho = to = horizon + 1. */
  hs: number;
  ff: number;
  ho: number;
  to: number;
  kind: 'walk' | 'run' | 'start' | 'closing' | 'turn' | 'balance' | 'stand' | 'kneel' | 'crouch' | 'seated';
  contact: 'sole' | 'toes';
  /**
   * Stepping foot of a turn / balance / kneel / sit step only: carried by the swing into this stance and its landing (to
   * FF).
   */
  reason?: ReasonCode;
  /** index of this side's next stance (the swing after `to` lands there), null when the foot never lifts again */
  next: number | null;
  /**
   * A foot on a tread (flight.ts): which of its points have the tread under them. The others hang over its edge: they are no
   * contact points. Absent: the whole sole is on the floor.
   */
  support?: Record<ContactPoint, boolean>;
  /**
   * Swing into this stance: clearance (m), raised as far as the floor under the swing needs, and the highest floor under it
   * (m). To another level it also has its own timing over the ground: the foot is at rest there until the share `xzFrom` of
   * the swing, and from the share `xzTo` on (absent: 0 and 1); `turnedBy`: the share of it after which the foot has the pitch it
   * lands with (absent: 1); `raisedBy` (up): the share after which it is as high as the level it lands on; `tuck` (up): how far
   * the toes hang down on the way (rad). `run`: how far it is the swing of a run (1), absent for a walk.
   */
  swing?: { clearance: number; floorMax: number; xzFrom?: number; xzTo?: number; turnedBy?: number; raisedBy?: number; tuck?: number; run?: number };
  /** heel raised about the MTP line while planted (a crouch, or a kneel on the toes): foot.ts poses it, so both renderers draw it */
  raise?: HeelRaise[];
}

/** The heel rises from t0 to `pitch` (rad, > 0 = heel up) at t1, holds it to t2 and is down at t3; the toe segment stays planted. */
export interface HeelRaise {
  t0: number;
  t1: number;
  t2: number;
  t3: number;
  pitch: number;
}

export interface ContactWindow {
  side: Side;
  t0: number;
  t1: number;
  stance: number | null;
  kind: 'HS-FF' | 'FF-HO' | 'HO-TO' | 'stand' | 'swing';
  /** every listed point must hold (the 'all' rule) */
  active: ContactPoint[];
  footprint: Footprint | null;
  /** part of the sole hangs over the edge of the tread it stands on (Stance.support): what does has nothing to hold it */
  onTread?: true;
  reason?: ReasonCode;
}

export interface ContactSchedule {
  cast: string;
  version: string;
  windows: ContactWindow[];
  /** the plan these windows are of (contactSchedule): the metrics compare the drawn frame steps with its steps */
  plan?: CharacterPlan;
}

/** Values on a fixed grid anchored at t0 (C1 cubic Hermite interpolation, Catmull-Rom tangents). */
export interface GridCurve {
  t0: number;
  dt: number;
  v: number[];
}

/** One piece of a planned walk path (arc length s0 … s0 + length). */
export type PlannedPathPiece =
  { kind: 'line'; s0: number; length: number; from: V3; to: V3 } | { kind: 'arc'; s0: number; length: number; center: [number, number]; radius: number; a0: number; sweep: number; y: number };

export type HeadingCurve = GridCurve;

/** A change of speed inside a walk: a raised-cosine ramp from `from` to `to` m/s over T s, begun at time t and path length s. */
export interface SpeedRamp {
  t: number;
  T: number;
  s: number;
  from: number;
  to: number;
}

/** Hip centre (midpoint of the hip joints) minus the root, world axes, with the pelvis yaw (relative to the root heading) and list. */
export interface PelvisCurve {
  t0: number;
  dt: number;
  x: number[];
  y: number[];
  z: number[];
  yaw: number[];
  list: number[];
}

/** Per stance index: the push-off pitch at toe off and the heel-strike pitch at landing (rad, both ≥ 0). */
export interface PitchCurve {
  toeOff: number[];
  heelStrike: number[];
  /** share of its rise in which the heel of a walker doubles its pitch; 0: it rises with the quintic smootherstep (foot.ts) */
  rise: number[];
}

/**
 * One sit (gait/sitting.ts). The hips leave the point over the root for the feet in front of the seat (`step`: the two
 * steps there), go down onto the seat (`down`), up over the same feet (`up`) and back with the steps under the body
 * (`home`): times in seconds, `horizon + 1` for what does not happen in the plan, −1 for what lies before it.
 */
export interface PlannedSit {
  /** the start of the `sit` action */
  start: number;
  /** height of the hip centre on the seat (world) */
  hipY: number;
  step: [number, number];
  down: [number, number];
  up: [number, number];
  home: [number, number];
  /** the hips' place as [x, z] from the root (world axes): before the sit, over the feet, on the seat, afterwards */
  from: [number, number];
  front: [number, number];
  seat: [number, number];
  to: [number, number];
}

/** A change of the root's height during a walk: `dy` m from t0 to t1. */
export interface Climb {
  t0: number;
  t1: number;
  dy: number;
}

/** A change of gait during a walk: the body goes from the one to the other from t0 to t1 (s). */
export interface GaitChange {
  t0: number;
  t1: number;
  to: 'walk' | 'run';
}

/** The run in a walk (gait/run.ts): its changes of gait and its flights, from toe off to heel strike (s), in time order. */
export interface PlannedRun {
  changes: GaitChange[];
  flights: Array<[number, number]>;
}

/** Per footprint of a walk with a run in it: the share of a step both feet are down before it lands (< 0: a flight), and 1 for a running step. */
export interface RunSteps extends PlannedRun {
  support: number[];
  run: number[];
  /** the run has its flights, and walking steps before and after them */
  room: boolean;
  /** it has no room for them after the first heel strike that follows the change, and begins before that */
  early: boolean;
  /** height of the pelvis (m) at time t over the mean one of the lift-offs and landings of the run */
  bob: (t: number) => number;
}

export interface PlannedWalk {
  start: number;
  tGo: number;
  tArrive: number;
  arrivalTarget: number;
  arrivalShift: number;
  /** a walk over steps, with a run in it, or cut by the end of the shot, without an authored `end`: when its speeds alone would have it at rest (s) */
  asked?: number;
  cruise: number;
  cruiseRatio: number;
  /** duration of the start turn steps (s) */
  startTurn: number;
  path: PlannedPathPiece[];
  cornerCutMax: number;
  /** speed profile: raised-cosine ramps (s), the speed the start ramp reaches (m/s; < cruise on a walk too short to cruise), total length (m) */
  accel: number;
  decel: number;
  peak: number;
  length: number;
  /** changes of speed on the way (the action's `pace`), in time order; absent on a walk of one speed */
  ramps?: SpeedRamp[];
  /** the speed the action asks for at the start of the walk (m/s) */
  speed: number;
  /** root height on the walk's level, or, with `climb`, on the one it starts from */
  y: number;
  /** the changes of the root's height on the way over steps, in time order; absent on a walk on one level */
  climb?: Climb[];
  /** open ground: root height over the path length (t0 and dt in metres); absent on a level floor (gait/ground.ts) */
  ground?: GridCurve;
  /** the run in this walk (`gait: 'run'`); absent when nothing of it is run */
  run?: PlannedRun;
  /** first lift, cadence scale of the step fit, number of footprints */
  tLift: number;
  cadenceScale: number;
  steps: number;
  /** largest pelvis drop for leg reach during this walk, both drawers (share of the height; limit maxDropFrac) */
  reachDrop?: number;
}

export interface PlanIssue {
  code:
    | 'arrival-shift'
    | 'arrival-past-shot-end'
    | 'corner-cut'
    | 'speed-band'
    | 'reach'
    | 'stairs'
    | 'off-floor'
    | 'turn-slow'
    | 'moving-target'
    /** the floor under the whole sole is not level, or a swing cannot clear what is under it: the foot cannot be placed */
    | 'uneven-floor'
    /** a footprint on open ground steeper than a foot can lie on (value: degrees) */
    | 'steep'
    /** a planted foot is twisted more than hipTwistMax away from the root heading */
    | 'hip-twist'
    /** a change of speed (`pace`) had to move away from its path point (value: metres), or there is no room for it */
    | 'pace-shift'
    | 'pace-room'
    /** a speed of a walk with several (`pace`) that it has no room for at a corner or steps (value: the one it goes at there, m/s) */
    | 'pace-lost'
    /** a walk to the place where the character stands already: it is no walk */
    | 'no-way'
    /** a run without room for its flights between the walking steps before and after it (value: the path length, metres), or on steps or open ground */
    | 'run-room'
    | 'run-ground'
    /** a kneel or crouch that overlaps a walk, a sit, or another kneel or crouch; a recoil that begins during a kneel (value: seconds) */
    | 'acting-walk'
    /** the body moves back over its heels and no level floor behind it takes a balance step (value: metres) */
    | 'no-balance'
    /** a kneel that ends before the rear foot has stepped back and the pose is complete (value: the seconds that are missing) */
    | 'kneel-room'
    /** a sit that cannot be planned: no time to sit down and get up again, or no seat behind the character (value: the seconds or metres that are missing) */
    | 'sit-room'
    /** a sit that begins later, or ends earlier, than its action, because of a walk (value: seconds) */
    | 'sit-shift';
  t: number;
  detail: string;
  value: number;
  /** of a refused sit, as long as the plan is laid: the start that its message is to name (plan.ts `tryStart`) */
  start?: SitStart;
}

/** A start at which a refused sit works. */
export interface SitStart {
  /** the start of the sit as it is written, and the one that works (s) */
  sit: number;
  to: number;
  /** the actions that have to move by as much with it */
  along: readonly Action[];
  /** how long the sit has to last at the least, when its own end is too early for one of these starts or it is too short for them (s) */
  lasts?: number;
  /** for how many tenths of a second later starts work as well (at most ten) */
  more: number;
  /** what the message says when there is no such start */
  none: string;
}

export interface CharacterPlan {
  version: string;
  cast: string;
  envId: string;
  horizon: number;
  body: GaitBody;
  /** the geometry the plan was built with; sampleAt reads it (no mismatch possible) */
  drawers: Record<Drawer, DrawerGeometry>;
  /** standing root position before the first walk */
  origin: V3;
  walks: PlannedWalk[];
  /** the sits, in time order; absent when the character never sits */
  sits?: PlannedSit[];
  stances: Stance[];
  heading: HeadingCurve;
  /** upper-body walk-cycle phase (cycles; 1 cycle = 2 steps, a left heel strike at an integer) */
  cycle: GridCurve;
  /** includes the acting envelope (§1.4.9) */
  pelvis: Record<Drawer, PelvisCurve>;
  pushOff: Record<Drawer, PitchCurve>;
  /** per drawer: largest reach drop (share of H), largest push-off (rad), smallest reach margin (m) */
  reach: Record<Drawer, ReachReport>;
  windows: Array<{ t0: number; t1: number; kind: 'walk' | 'stand' | 'turn' | 'kneel' | 'crouch' | 'seated' | 'acting'; reason?: ReasonCode }>;
  issues: PlanIssue[];
}

export interface FootPose {
  sole: { origin: V3; quat: Quat };
  /** toe bend β (rad) */
  toe: number;
  /** world position of the ankle joint */
  ankleTarget: V3;
  phase: FootPhase;
  stance: number | null;
  contact: ContactPoint[];
  reason?: ReasonCode;
  /** where the active points are planned (their footprint positions) */
  planned: Partial<Record<ContactPoint, V3>>;
}

export interface PlanSample {
  t: number;
  root: V3;
  heading: number;
  walking: boolean;
  speed: number;
  cyclePhase: number;
  /** offset: hip centre minus root, world; includes the acting offsets. yaw: relative to the root heading. */
  pelvis: { offset: V3; yaw: number; list: number };
  feet: Record<Side, FootPose>;
  /**
   * how far the character sits: 0 (absent) standing, 1 on the seat, between them while it sits down or gets up. What the
   * renderers do differently in a sitting body (its lean, the pelvis rotation of its clips) fades with it.
   */
  seat?: number;
  /** forward lean of the trunk while it sits down or gets up (rad), added to the reach lean */
  lean?: number;
  /** the pelvis rests on the seat (`seat` is 1) */
  seated?: true;
  /** how far the character runs: 0 (absent) a walk, 1 a run, between them over the two steps of a change of gait */
  pace?: number;
  /** a flight of a run: neither foot is on the ground, and the plan has it so (PlannedRun.flights) */
  flight?: true;
}

export interface RootState {
  position: V3;
  heading: number;
  walking: boolean;
  speed: number;
  cyclePhase: number;
}

export interface FootstepEvent {
  t: number;
  side: Side;
  kind: 'heel-strike' | 'scuff';
  /** a running step */
  gait?: 'run';
  stance: number;
  reason?: ReasonCode;
}

export interface ReachReport {
  maxDropFrac: number;
  maxPushOff: number;
  minMargin: number;
}

/** The key of a point ref in PlanInput.points / targets. */
export function pointKey(ref: unknown): string {
  return typeof ref === 'string' ? ref : JSON.stringify(ref);
}
