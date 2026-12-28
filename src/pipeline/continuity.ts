/**
 * Continuity across shots (docs/production/CONTINUITY.md; brief §5.5): every continuity item is either an invariant
 * that fails loudly or a change that is listed with both values, so nothing is reset between shots without a record.
 *
 *  facts     continuityFacts(spec, plan), pure. Per shot, the value of every attribute a cut has to carry: per cast
 *            member the identity hash of the drawn character, body, appearance, held object, grip and expression; the
 *            place (the derived scene, src/pipeline/production-plan.ts); the lighting preset, exposure, intent and light
 *            rig; the look references (preset, atmosphere, grade, falloff, bloom clamp) and the camera profile; the
 *            value of every animation track on the shot's first and last frame. Then every change of a value, with
 *            both values, compared across (CHANGE_SCOPE):
 *              production  adjacent shots of the film: the place (each scene boundary) and the camera profile;
 *              scene       consecutive shots of one scene, which need not be adjacent: lighting and look;
 *              sequence    inside one sequence (consecutive shots of one scene joined by cuts): each cast member's
 *                          consecutive appearances (equipment, expression) and adjacent shots (tracks).
 *            `review: true` marks what a person has to look at: an exposure step above CONTINUITY_LIMITS.exposureStops
 *            inside a scene, a held object that appears, disappears or is swapped inside a sequence, a track whose value
 *            jumps across a cut.
 *  resolved  resolvedContinuity(facts, records): from what the renderer was given or built per shot (an identity hash
 *            per cast member, the seed of the set, the content hash of the exported set, each cast member's root on the
 *            first and the last frame), the invariants and the measurements across cuts:
 *              identity     one identity hash per cast member over the whole run;
 *              environment  a shot's set is reproducible: exported again after the shot is loaded anew (same inputs,
 *                           same seed), it has the same content hash; and consecutive shots of one scene with equal set
 *                           inputs export one set (its dressing, props and materials are drawn from the seed of the
 *                           scene, core/scenes.ts setSeedOf);
 *              sets         the set hashes of consecutive shots of one scene, both values listed, a difference marked
 *                           for review: with other set inputs (another light target, a prop that is gone) it is a change
 *                           and no violation (CONTINUITY.md, "The set across a cut");
 *              state        distance (m) and heading difference (°) of each cast member across each cut of a sequence;
 *                           above CONTINUITY_LIMITS an entry is marked for review (a measurement, not an invariant).
 *            resolveShots(session, spec, facts) makes the records of a Three.js resolution with the existing runtime
 *            calls (RuntimeSession load, sample, feet, exportSet: no second sampler), and the camera continuity of
 *            each shot (src/engines/qc/camera-continuity.ts); runRecords(spec, shots, models?) the identity
 *            records of a run's shot states.
 *  check     continuityCheck(facts, resolved?): QC CheckResult `continuity`. `fail` only when an invariant is violated
 *            (naming the shots, the cast member and both hashes), otherwise `pass` with the counts in the detail. Never
 *            `warn`: a review item is for a person and moves no verdict (a warning would need the owner's agreement, as
 *            it would add one to films that pass today).
 *
 * Production QC runs the check over the run's shot states with the models the render stage passed to the runtime
 * (src/pipeline/character-qc.ts `runContinuity`; CONTINUITY.md, "In production QC").
 */
import type { ProductionSpec, ShotSpec } from '../core/schema.js';
import { sampleTrack } from '../core/math.js';
import { hashOf } from '../core/canonical.js';
import { setSeedOf } from '../core/scenes.js';
import { resolveLook, resolveRig } from '../core/look/index.js';
import { buildTimeline } from '../core/timeline.js';
import { castCharacter, identityHash, planShot, rootAt } from '../engines/character/index.js';
import { cameraContinuity, type CameraContinuityResult, type CameraPose, type CheckResult } from '../engines/qc/index.js';
import { buildPayload } from '../engines/render/host/index.js';
import { QUALITY, fixedPoint, movedBy, resolveAnchor, type QualityProfile } from '../engines/render/index.js';
import { glbContentHash } from '../lib/media/frames.js';
import type { BackendShotRecord } from './backends.js';
import type { ProductionPlan } from './production-plan.js';
import { scriptHash } from './production.js';

export const CONTINUITY_FACTS_SCHEMA = 'fae.continuity.facts/1';
/** The file `npx tsx src/cli/continuity.ts <id> --resolve` writes (output/<id>/qc/continuity.json). */
export const CONTINUITY_SCHEMA = 'fae.continuity/1';
export const CONTINUITY_FILE = 'continuity.json';

/** What marks a change or a state entry for review. Never a QC verdict (see the module comment). */
export const CONTINUITY_LIMITS = Object.freeze({
  /** an exposure step inside a scene above this many stops (docs/HOWTO.md: ±0.3 stops keeps continuity) */
  exposureStops: 0.3,
  /** a cast member's root moved further than this across a cut of a sequence (m) */
  distanceM: 0.05,
  /** a cast member's heading turned further than this across a cut of a sequence (°) */
  headingDeg: 5,
});

export type ChangeScope = 'production' | 'scene' | 'sequence';

/** Each kind of change and what it is compared across (see the module comment). */
export const CHANGE_SCOPE = Object.freeze({
  place: 'production',
  'camera.profile': 'production',
  'lighting.preset': 'scene',
  'lighting.exposure': 'scene',
  'lighting.intent': 'scene',
  'lighting.rig': 'scene',
  'look.preset': 'scene',
  'look.atmosphere': 'scene',
  'look.grade': 'scene',
  'look.falloff': 'scene',
  'look.bloomClamp': 'scene',
  'cast.holding': 'sequence',
  'cast.grip': 'sequence',
  'cast.expression': 'sequence',
  track: 'sequence',
} as const satisfies Record<string, ChangeScope>);

export type ChangeKind = keyof typeof CHANGE_SCOPE;
export const CHANGE_KINDS = Object.freeze(Object.keys(CHANGE_SCOPE) as ChangeKind[]);

type Value = string | number | null;

export interface ContinuityChange {
  kind: ChangeKind;
  /** the shot that has the new value */
  shot: string;
  /** the shot it is compared with: the previous shot of the film, of the scene, or of the cast member in the sequence */
  previousShot: string;
  /** the scene or sequence the comparison is inside (null: the production) */
  within: string | null;
  cast?: string;
  /** the animation control of a `track` change */
  control?: string;
  from: Value;
  to: Value;
  review: boolean;
  /** why the change is marked for review, or what a null value means */
  note?: string;
}

export interface CastFacts {
  cast: string;
  /** the character library entry */
  character: string;
  /** identity hash of the drawn character (the production plan's: castCharacter) */
  identity: string;
  body: string | null;
  appearance: string | null;
  holding: string;
  grip: string | null;
  expression: string;
}

export interface LookFacts {
  preset: string | null;
  atmosphere: string | null;
  grade: string | null;
  falloff: string | null;
  bloomClamp: string | null;
}

export interface ShotFacts {
  shot: string;
  index: number;
  scene: string;
  sequence: string | null;
  environment: { template: string; version: string };
  /**
   * Content hash of what the spec gives the runtime to build the exported set from: the environment (template, params,
   * set version), the props, the lighting preset, the value of every set track (every track but `post.*`) on the frame
   * the set is exported from (frame 0), what the cast changes in the set (movedBy: a stool pushed aside, an entrance that
   * stands open), and the look's light targets (lightTargets: where the light rig's spot and
   * directional lights aim, at the first-listed cast member unless the look names a subject). The runtime adds one
   * input of its own, the scene's seed (core/scenes.ts), so equal set inputs of one scene make one set.
   */
  setInputs: string;
  lighting: { preset: string; exposure: number; intent: string; rig: string | null };
  look: LookFacts;
  cameraProfile: string | null;
  cast: CastFacts[];
  /**
   * each animation track's value where the shot starts (t = 0) and where it is cut (t = frames / fps, the time the next
   * shot's first frame stands for): a track that keeps moving up to the cut and goes on from there in the next shot is
   * continuous, though its last drawn frame is one frame short of the cut
   */
  tracks: Record<string, { first: number; last: number }>;
  /** editorial frames and the frames the renderer draws (a transition handle included) */
  frames: number;
  renderFrames: number;
  fps: number;
}

export interface ContinuityFacts {
  schema: typeof CONTINUITY_FACTS_SCHEMA;
  project: string;
  /** scriptHash of the spec */
  specHash: string;
  scenes: Array<{ id: string; shots: string[] }>;
  sequences: Array<{ id: string; scene: string; shots: string[] }>;
  shots: ShotFacts[];
  /** each cast member's distinct identity hashes over the spec, in film order (one each, unless the spec is broken) */
  identities: Record<string, string[]>;
  changes: ContinuityChange[];
  counts: { changes: number; review: number; byKind: Partial<Record<ChangeKind, number>> };
}

const SCOPE_ORDER: Record<ChangeScope, number> = { production: 0, scene: 1, sequence: 2 };
const KIND_ORDER = new Map(CHANGE_KINDS.map((k, i) => [k, i]));

/** The set tracks: `post.*` controls act on the picture after the scene is drawn and never reach the exported set. */
const isSetTrack = (control: string) => !control.startsWith('post.');

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

/**
 * The continuity facts of a spec from its production plan (any quality: the facts do not depend on it). The plan must be
 * the plan of this spec (its specHash and shot ids), otherwise this throws.
 */
export function continuityFacts(spec: ProductionSpec, plan: ProductionPlan): ContinuityFacts {
  const specHash = scriptHash(spec);
  if (plan.specHash !== specHash || plan.project !== spec.id) throw new Error(`continuity: the production plan is of ${plan.project} ${plan.specHash}, not of ${spec.id} ${specHash}`);
  const ids = spec.shots.map((s) => s.id);
  if (plan.shots.map((s) => s.id.value).join('\n') !== ids.join('\n')) throw new Error(`continuity: the plan's shots are not the spec's shots (${ids.join(', ')})`);
  const timeline = buildTimeline(spec);
  const fps = spec.format.fps;
  const shots: ShotFacts[] = spec.shots.map((shot, index) => {
    const p = plan.shots[index];
    const t = timeline.shots[index];
    const look = p.lighting.value.look.value;
    const cutT = t.frames / fps;
    const tracks: ShotFacts['tracks'] = {};
    for (const control of Object.keys(shot.tracks).sort()) tracks[control] = { first: sampleTrack(shot.tracks[control], 0), last: sampleTrack(shot.tracks[control], cutT) };
    const equipment = new Map(p.equipment.value.map((e) => [e.cast, e]));
    return {
      shot: shot.id,
      index,
      scene: p.scene.value,
      sequence: p.sequence.value,
      environment: { template: shot.environment.template, version: p.environment.value.version },
      setInputs: setInputsKey(spec, index, p.environment.value.version),
      lighting: { preset: shot.lighting.preset, exposure: shot.lighting.exposure, intent: p.lighting.value.intent.value, rig: look?.lighting ?? null },
      look: { preset: look?.preset ?? null, atmosphere: look?.atmosphere ?? null, grade: look?.grade ?? null, falloff: look?.falloff ?? null, bloomClamp: look?.bloomClamp ?? null },
      cameraProfile: p.camera.value.profile.value,
      cast: p.characters.value.map((c) => {
        const e = equipment.get(c.cast)!;
        return {
          cast: c.cast,
          character: c.character,
          identity: c.identity.value,
          body: c.body.value,
          appearance: c.appearance.value,
          holding: e.holding,
          grip: e.grip.value,
          expression: c.expression,
        };
      }),
      tracks,
      frames: t.frames,
      renderFrames: t.renderFrames,
      fps,
    };
  });
  const identities: Record<string, string[]> = {};
  for (const s of shots) for (const c of s.cast) if (!(identities[c.cast] ??= []).includes(c.identity)) identities[c.cast].push(c.identity);
  const changes = listChanges(shots, plan);
  // in CHANGE_KINDS order, so the facts' bytes never depend on which change came first
  const byKind: Partial<Record<ChangeKind, number>> = {};
  for (const k of CHANGE_KINDS) {
    const n = changes.filter((c) => c.kind === k).length;
    if (n) byKind[k] = n;
  }
  return deepFreeze({
    schema: CONTINUITY_FACTS_SCHEMA,
    project: spec.id,
    specHash,
    scenes: plan.scenes.map((s) => ({ id: s.id, shots: [...s.shots] })),
    sequences: plan.sequences.map((q) => ({ id: q.id, scene: q.scene, shots: [...q.shots] })),
    shots,
    identities,
    changes,
    counts: { changes: changes.length, review: changes.filter((c) => c.review).length, byKind },
  });
}

/** See ShotFacts.setInputs. */
function setInputsKey(spec: ProductionSpec, index: number, version: string): string {
  const shot = spec.shots[index];
  const env = shot.environment.template;
  const tracks = Object.fromEntries(
    Object.keys(shot.tracks)
      .filter(isSetTrack)
      .sort()
      .map((k) => [k, sampleTrack(shot.tracks[k], 0)]),
  );
  return hashOf(
    'stable-strict',
    {
      environment: { template: shot.environment.template, params: shot.environment.params, version },
      props: shot.props,
      lightingPreset: shot.lighting.preset,
      tracks,
      // the furniture people have pushed aside and the entrance they come through (library/floors.ts)
      moved: movedBy(env, shot.characters, fixedPoint(env, { props: shot.props, cast: shot.characters, seed: setSeedOf(spec, index) })),
      lightTargets: lightTargets(spec, shot),
    },
    16,
  );
}

const mm = (v: readonly number[]) => v.map((x) => Math.round(x * 1e3) / 1e3);

/**
 * The look's light targets, which are part of the exported set: the runtime adds the target of every spot and
 * directional light of the look's light rig to the scene as an empty node (src/engines/render/runtime/look.ts,
 * applyLook), aimed at the rig's subject (`look.subject`, else the first-listed cast member's feet on frame 0, else a
 * static camera's target on the floor) plus the light's aim height (resolveRig). Null when the rig has no such light.
 * A subject named by a runtime target (`@<id>.<part>`) is kept as its name and, for a cast member, with their place;
 * for a part other than the feet (the root) also with their whole placement, as its position on frame 0 follows the
 * pose (rotation, actions, held object). This errs towards listing equal sets as other inputs; it is meant never to list
 * other sets as equal inputs (read from the runtime's set builders, measured on testbed-production-film).
 */
function lightTargets(spec: ProductionSpec, shot: ShotSpec): unknown {
  const look = resolveLook(spec.look, shot.look, shot.environment.template);
  const aimed = (look?.lighting?.lights ?? []).filter((l) => l.type === 'spot' || l.type === 'directional').length;
  if (!look?.lighting || !aimed) return null;
  const env = shot.environment.template;
  const { plans } = planShot(spec, spec.shots.indexOf(shot));
  const placeOf = (cast: string): Vec3 | null => (plans[cast] ? (mm(rootAt(plans[cast], 0).position) as Vec3) : null);
  // a runtime target (`@<id>.<part>`) is resolved in the runtime only: its name, and the place of a cast member it names
  // (with the whole placement unless the part is the root, `feet`)
  const named = (ref: string) => {
    const [id, part] = ref.slice(1).split('.');
    const placement = part === 'feet' ? undefined : shot.characters.find((x) => x.cast === id);
    return { subject: ref, place: placeOf(id), aimed, ...(placement ? { placement } : {}) };
  };
  const rig = shot.camera.rig;
  let subject: Vec3;
  if (typeof look.subject === 'string' && look.subject.startsWith('@')) return named(look.subject);
  else if (look.subject !== undefined) subject = resolveAnchor(env, look.subject);
  else if (shot.characters[0]) subject = placeOf(shot.characters[0].cast)!;
  else if (rig.type === 'static') {
    if (typeof rig.target === 'string' && rig.target.startsWith('@')) return named(rig.target);
    const p = resolveAnchor(env, rig.target);
    subject = [p[0], 0, p[2]];
  } else subject = [0, 0, 0];
  const targets = resolveRig(look.lighting, subject, [subject[0], subject[1], subject[2] + 1]).filter((l) => l.type === 'spot' || l.type === 'directional');
  return targets.map((l) => mm(l.target));
}

/** Track values closer than this are equal (float noise of an eased key, never a visible step). */
const TRACK_EPSILON = 1e-9;
const exposureStops = (from: number, to: number) => (from > 0 && to > 0 ? Math.abs(Math.log2(to / from)) : Infinity);
const r3 = (x: number) => Math.round(x * 1e3) / 1e3;
/** Code-unit order (as Array.prototype.sort): localeCompare follows the machine's locale, the facts must not. */
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function listChanges(shots: ShotFacts[], plan: ProductionPlan): ContinuityChange[] {
  const out: ContinuityChange[] = [];
  const byId = new Map(shots.map((s) => [s.shot, s]));
  const add = (c: ContinuityChange) => out.push(c);
  const differ = (a: Value, b: Value) => a !== b;

  // production: adjacent shots of the film
  for (let i = 1; i < shots.length; i++) {
    const a = shots[i - 1];
    const b = shots[i];
    if (a.scene !== b.scene)
      add({ kind: 'place', shot: b.shot, previousShot: a.shot, within: null, from: a.scene, to: b.scene, review: false, note: `${a.environment.template} → ${b.environment.template}: another scene` });
    if (differ(a.cameraProfile, b.cameraProfile)) add({ kind: 'camera.profile', shot: b.shot, previousShot: a.shot, within: null, from: a.cameraProfile, to: b.cameraProfile, review: false });
  }

  // scene: consecutive shots of one scene
  for (const scene of plan.scenes) {
    for (let i = 1; i < scene.shots.length; i++) {
      const a = byId.get(scene.shots[i - 1])!;
      const b = byId.get(scene.shots[i])!;
      const at = { shot: b.shot, previousShot: a.shot, within: scene.id };
      if (differ(a.lighting.preset, b.lighting.preset)) add({ kind: 'lighting.preset', ...at, from: a.lighting.preset, to: b.lighting.preset, review: false });
      if (differ(a.lighting.exposure, b.lighting.exposure)) {
        const stops = exposureStops(a.lighting.exposure, b.lighting.exposure);
        const review = stops > CONTINUITY_LIMITS.exposureStops;
        add({
          kind: 'lighting.exposure',
          ...at,
          from: a.lighting.exposure,
          to: b.lighting.exposure,
          review,
          note: `${Number.isFinite(stops) ? r3(stops) : 'unbounded'} stop(s)${review ? `, above ${CONTINUITY_LIMITS.exposureStops} inside a scene` : ''}`,
        });
      }
      if (differ(a.lighting.intent, b.lighting.intent)) add({ kind: 'lighting.intent', ...at, from: a.lighting.intent, to: b.lighting.intent, review: false });
      if (differ(a.lighting.rig, b.lighting.rig)) add({ kind: 'lighting.rig', ...at, from: a.lighting.rig, to: b.lighting.rig, review: false });
      for (const k of ['preset', 'atmosphere', 'grade', 'falloff', 'bloomClamp'] as const)
        if (differ(a.look[k], b.look[k])) add({ kind: `look.${k}`, ...at, from: a.look[k], to: b.look[k], review: false });
    }
  }

  // sequence: each cast member's consecutive appearances, and adjacent shots for the tracks
  for (const seq of plan.sequences) {
    const inSeq = seq.shots.map((id) => byId.get(id)!);
    const last = new Map<string, { shot: ShotFacts; c: CastFacts }>();
    for (const b of inSeq) {
      for (const c of b.cast) {
        const prev = last.get(c.cast);
        last.set(c.cast, { shot: b, c });
        if (!prev) continue;
        const at = { shot: b.shot, previousShot: prev.shot.shot, within: seq.id, cast: c.cast };
        if (differ(prev.c.holding, c.holding)) {
          const what = prev.c.holding === 'none' ? `${c.holding} appears` : c.holding === 'none' ? `${prev.c.holding} disappears` : `${prev.c.holding} is swapped for ${c.holding}`;
          add({ kind: 'cast.holding', ...at, from: prev.c.holding, to: c.holding, review: true, note: `a held object changes inside a sequence: ${what}` });
        }
        if (differ(prev.c.grip, c.grip)) add({ kind: 'cast.grip', ...at, from: prev.c.grip, to: c.grip, review: false });
        if (differ(prev.c.expression, c.expression)) add({ kind: 'cast.expression', ...at, from: prev.c.expression, to: c.expression, review: false });
      }
    }
    for (let i = 1; i < inSeq.length; i++) {
      const a = inSeq[i - 1];
      const b = inSeq[i];
      const at = { shot: b.shot, previousShot: a.shot, within: seq.id };
      for (const control of [...new Set([...Object.keys(a.tracks), ...Object.keys(b.tracks)])].sort()) {
        const ta = a.tracks[control];
        const tb = b.tracks[control];
        if (ta && tb) {
          if (Math.abs(ta.last - tb.first) > TRACK_EPSILON) add({ kind: 'track', ...at, control, from: ta.last, to: tb.first, review: true, note: 'the value jumps across the cut' });
        } else if (ta) add({ kind: 'track', ...at, control, from: ta.last, to: null, review: false, note: `no track in ${b.shot}: the control takes its runtime default there` });
        else add({ kind: 'track', ...at, control, from: null, to: tb.first, review: false, note: `no track in ${a.shot}: the control had its runtime default there` });
      }
    }
  }

  return out.sort(
    (x, y) =>
      byId.get(x.shot)!.index - byId.get(y.shot)!.index ||
      SCOPE_ORDER[CHANGE_SCOPE[x.kind]] - SCOPE_ORDER[CHANGE_SCOPE[y.kind]] ||
      KIND_ORDER.get(x.kind)! - KIND_ORDER.get(y.kind)! ||
      byCodeUnit(x.cast ?? '', y.cast ?? '') ||
      byCodeUnit(x.control ?? '', y.control ?? ''),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// resolved data

export type Vec3 = [number, number, number];

/** A cast member's root (ground point) and heading (radians, facing (sin h, 0, cos h)) on one frame. */
export interface ResolvedPose {
  position: Vec3;
  heading: number;
}

/** What one shot resolved to: what the renderer was given or built. */
export interface ResolvedShotRecord {
  shot: string;
  backend: 'threejs' | 'cycles';
  /** identity hash per cast member of the shot, as the renderer received (Three.js) or built (Cycles) it */
  identities: Record<string, string>;
  /** the seed the runtime built the set with: the scene's (core/scenes.ts setSeedOf, buildPayload) */
  seed?: number;
  /** content hash (glbContentHash) of the set the runtime exported on frame 0, when it was exported */
  setSha256?: string;
  /** the same, exported again after the shot was loaded anew (same inputs, same seed): the environment invariant */
  setSha256Repeat?: string;
  /** each cast member's root on the first and the last editorial frame */
  poses?: Record<string, { first: ResolvedPose; last: ResolvedPose }>;
}

export type InvariantId = 'identity' | 'environment';

export interface InvariantViolation {
  invariant: InvariantId;
  /** the shot whose value differs */
  shot: string;
  /** the first shot with the value it differs from (environment: the shot before it in the scene, or the shot itself, exported twice) */
  firstShot: string;
  cast?: string;
  scene?: string;
  /** [the first shot's value, this shot's value] (one shot's set twice: [the first export, the repeated export]) */
  hashes: [string, string];
}

export interface InvariantResult {
  id: InvariantId;
  /** values compared */
  tested: number;
  /** values the records do not hold, named */
  untested: string[];
  violations: InvariantViolation[];
}

export interface StateEntry {
  sequence: string;
  shot: string;
  previousShot: string;
  cast: string;
  /** the previous shot's last editorial frame */
  from: ResolvedPose;
  /** this shot's first frame */
  to: ResolvedPose;
  distanceM: number;
  headingDeg: number;
  review: boolean;
}

/** The set of two consecutive shots of one scene (they need not be adjacent in the film). */
export interface SetEntry {
  scene: string;
  shot: string;
  previousShot: string;
  from: { set: string; seed: number | null };
  to: { set: string; seed: number | null };
  /** the two shots have equal ShotFacts.setInputs (what the spec gives the runtime) */
  sameSetInputs: boolean;
  /** the two sets differ */
  review: boolean;
}

export interface ResolvedContinuity {
  invariants: InvariantResult[];
  /** one entry per pair of consecutive shots of one scene whose sets were both exported */
  sets: SetEntry[];
  /** pairs of consecutive shots of one scene without both set hashes, named */
  unmeasuredSets: string[];
  /** one entry per cast member present on both sides of each cut of a sequence */
  state: StateEntry[];
  /** cuts × cast members without poses on both sides, or with a pose that is not finite (with that reason), named */
  unmeasured: string[];
}

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const isFinitePose = (p: ResolvedPose) => Array.isArray(p.position) && p.position.length === 3 && p.position.every(Number.isFinite) && Number.isFinite(p.heading);

/** Smallest angle between two headings (radians in), in degrees. */
export function headingDifferenceDeg(a: number, b: number): number {
  let d = (((b - a) * 180) / Math.PI) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return Math.abs(d);
}

/** Records keyed by shot; a record of an unknown shot, or two records of one shot, throw. */
function recordsByShot(facts: ContinuityFacts, records: readonly ResolvedShotRecord[]): Map<string, ResolvedShotRecord> {
  const known = new Set(facts.shots.map((s) => s.shot));
  const out = new Map<string, ResolvedShotRecord>();
  for (const r of records) {
    if (!known.has(r.shot)) throw new Error(`continuity: a record names shot "${r.shot}", which ${facts.project} does not have`);
    if (out.has(r.shot)) throw new Error(`continuity: two records of shot ${r.shot}`);
    out.set(r.shot, r);
  }
  return out;
}

/** The invariants and the state across cuts, from the per-shot records (see the module comment). Pure. */
export function resolvedContinuity(facts: ContinuityFacts, records: readonly ResolvedShotRecord[]): ResolvedContinuity {
  const rec = recordsByShot(facts, records);
  const byId = new Map(facts.shots.map((s) => [s.shot, s]));

  // identity: one hash per cast member over the run (film order: the first shot sets the reference)
  const identity: InvariantResult = { id: 'identity', tested: 0, untested: [], violations: [] };
  const firstIdentity = new Map<string, { shot: string; hash: string }>();
  for (const s of facts.shots)
    for (const c of s.cast) {
      const h = rec.get(s.shot)?.identities[c.cast];
      if (!h) {
        identity.untested.push(`${s.shot} ${c.cast}: ${rec.has(s.shot) ? 'no identity in the record' : 'no record'}`);
        continue;
      }
      identity.tested++;
      const ref = firstIdentity.get(c.cast);
      if (!ref) firstIdentity.set(c.cast, { shot: s.shot, hash: h });
      else if (ref.hash !== h) identity.violations.push({ invariant: 'identity', shot: s.shot, firstShot: ref.shot, cast: c.cast, hashes: [ref.hash, h] });
    }

  // environment: a shot's set, exported twice from two loads of the shot, is one set; the pairs of shots follow below
  const environment: InvariantResult = { id: 'environment', tested: 0, untested: [], violations: [] };
  for (const scene of facts.scenes) {
    let tested = false;
    for (const id of scene.shots) {
      const r = rec.get(id);
      if (!r?.setSha256 || !r.setSha256Repeat) continue;
      tested = true;
      environment.tested++;
      if (r.setSha256 !== r.setSha256Repeat) environment.violations.push({ invariant: 'environment', shot: id, firstShot: id, scene: scene.id, hashes: [r.setSha256, r.setSha256Repeat] });
    }
    if (!tested) environment.untested.push(`${scene.id}: no set exported twice`);
  }

  // sets: consecutive shots of one scene, both hashes listed
  const sets: SetEntry[] = [];
  const unmeasuredSets: string[] = [];
  for (const scene of facts.scenes)
    for (let i = 1; i < scene.shots.length; i++) {
      const a = rec.get(scene.shots[i - 1]);
      const b = rec.get(scene.shots[i]);
      if (!a?.setSha256 || !b?.setSha256) {
        unmeasuredSets.push(`${scene.shots[i - 1]}→${scene.shots[i]}`);
        continue;
      }
      const sameSetInputs = byId.get(scene.shots[i - 1])!.setInputs === byId.get(scene.shots[i])!.setInputs;
      const differ = a.setSha256 !== b.setSha256;
      sets.push({
        scene: scene.id,
        shot: scene.shots[i],
        previousShot: scene.shots[i - 1],
        from: { set: a.setSha256, seed: a.seed ?? null },
        to: { set: b.setSha256, seed: b.seed ?? null },
        sameSetInputs,
        review: differ,
      });
      // the scene has one seed, so two shots that give the runtime the same set inputs show one set
      if (sameSetInputs) {
        environment.tested++;
        if (differ) environment.violations.push({ invariant: 'environment', shot: b.shot, firstShot: a.shot, scene: scene.id, hashes: [a.setSha256, b.setSha256] });
      }
    }

  // state: each cast member across each cut of a sequence
  const state: StateEntry[] = [];
  const unmeasured: string[] = [];
  for (const seq of facts.sequences)
    for (let i = 1; i < seq.shots.length; i++) {
      const a = byId.get(seq.shots[i - 1])!;
      const b = byId.get(seq.shots[i])!;
      const inB = new Set(b.cast.map((c) => c.cast));
      for (const cast of a.cast.map((c) => c.cast).filter((c) => inB.has(c))) {
        const from = rec.get(a.shot)?.poses?.[cast]?.last;
        const to = rec.get(b.shot)?.poses?.[cast]?.first;
        if (!from || !to) {
          unmeasured.push(`${a.shot}→${b.shot} ${cast}`);
          continue;
        }
        // a pose that is not three finite coordinates and a finite heading would measure NaN, which is neither above nor
        // below a limit: named as not measured, never counted as measured and not for review
        if (!isFinitePose(from) || !isFinitePose(to)) {
          unmeasured.push(`${a.shot}→${b.shot} ${cast}: a pose that is not finite`);
          continue;
        }
        const distanceM = r4(Math.hypot(to.position[0] - from.position[0], to.position[1] - from.position[1], to.position[2] - from.position[2]));
        const headingDeg = r4(headingDifferenceDeg(from.heading, to.heading));
        state.push({
          sequence: seq.id,
          shot: b.shot,
          previousShot: a.shot,
          cast,
          from,
          to,
          distanceM,
          headingDeg,
          review: distanceM > CONTINUITY_LIMITS.distanceM || headingDeg > CONTINUITY_LIMITS.headingDeg,
        });
      }
    }
  return { invariants: [identity, environment], sets, unmeasuredSets, state, unmeasured };
}

/** The identity invariant over the spec alone: a cast member with two drawn identities (cannot happen while `cast` is production-level). */
function plannedViolations(facts: ContinuityFacts): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  for (const [cast, hashes] of Object.entries(facts.identities)) {
    if (hashes.length < 2) continue;
    const shotOf = (h: string) => facts.shots.find((s) => s.cast.some((c) => c.cast === cast && c.identity === h))!.shot;
    for (const h of hashes.slice(1)) out.push({ invariant: 'identity', shot: shotOf(h), firstShot: shotOf(hashes[0]), cast, hashes: [hashes[0], h] });
  }
  return out;
}

const describeViolation = (v: InvariantViolation) =>
  v.invariant === 'identity'
    ? `identity: ${v.cast} is ${v.hashes[1]} in ${v.shot} but ${v.hashes[0]} in ${v.firstShot}`
    : v.shot === v.firstShot
      ? `environment: ${v.shot} (scene ${v.scene}) exports set ${v.hashes[0]}, then ${v.hashes[1]} when loaded again with the same inputs and seed`
      : `environment: ${v.shot} (scene ${v.scene}) exports set ${v.hashes[1]}, but ${v.firstShot} exports ${v.hashes[0]} from the same set inputs`;

export const CONTINUITY_CHECK_ID = 'continuity';

/**
 * The QC check `continuity`: `fail` only when an invariant is violated, otherwise `pass` with the counts; never `warn`.
 * Without `resolved` only the spec is checked (no invariant can be violated from a spec alone).
 */
export function continuityCheck(facts: ContinuityFacts, resolved?: ResolvedContinuity): CheckResult {
  const violations = [...plannedViolations(facts), ...(resolved?.invariants.flatMap((i) => i.violations) ?? [])];
  const inv = (id: InvariantId) => resolved?.invariants.find((i) => i.id === id);
  const stateReview = resolved?.state.filter((s) => s.review).length ?? 0;
  const setsDiffer = resolved?.sets.filter((s) => s.review).length ?? 0;
  const data = {
    changes: facts.counts.changes,
    review: facts.counts.review,
    byKind: facts.counts.byKind,
    violations,
    ...(resolved
      ? {
          identity: { tested: inv('identity')!.tested, untested: inv('identity')!.untested.length },
          environment: { tested: inv('environment')!.tested, untested: inv('environment')!.untested.length },
          sets: { compared: resolved.sets.length, differ: setsDiffer, unmeasured: resolved.unmeasuredSets.length },
          state: { cuts: resolved.state.length, review: stateReview, unmeasured: resolved.unmeasured.length },
        }
      : {}),
  };
  const title = 'Continuity across shots: one identity per cast member, a reproducible set, every change listed';
  if (violations.length) return { id: CONTINUITY_CHECK_ID, title, status: 'fail', detail: violations.map(describeViolation).join('; '), data };
  const kinds = Object.entries(facts.counts.byKind)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  const members = Object.keys(facts.identities).length;
  const detail = [
    `${facts.counts.changes} change(s) listed${kinds ? ` (${kinds})` : ''}, ${facts.counts.review} for review`,
    `${facts.scenes.length} scene(s), ${facts.sequences.length} sequence(s)`,
    resolved
      ? `identity: one hash per cast member (${members} member(s), ${inv('identity')!.tested} resolved, ${inv('identity')!.untested.length} not)`
      : `identity: one hash per cast member in the spec (${members} member(s); not resolved)`,
    resolved
      ? `environment: ${inv('environment')!.tested} set(s) equal to one of the same inputs (the shot loaded again, or the shot before it in the scene); ${inv('environment')!.untested.length} scene(s) with no set exported twice`
      : 'environment: not resolved',
    resolved ? `sets: ${resolved.sets.length} pair(s) of shots of one scene compared, ${setsDiffer} differ, ${resolved.unmeasuredSets.length} not compared` : 'sets: not resolved',
    resolved ? `state: ${resolved.state.length} cut(s) measured, ${stateReview} for review, ${resolved.unmeasured.length} not measured` : 'state: not resolved',
  ].join('; ');
  return { id: CONTINUITY_CHECK_ID, title, status: 'pass', detail, data };
}

// ---------------------------------------------------------------------------------------------------------------------
// records

/**
 * The identity hash of each cast member of a shot as the Three.js runtime draws it: procedurally from the library
 * definition it receives (buildPayload's cast), or, for a cast member in `models` (cast id → shared identity asset,
 * src/pipeline/identity-models.ts, as the render stage passes them with FAE_CINEMATIC_IDENTITIES), from the shared
 * cinematic model, which is built from the cast member's character with its generated body (castCharacter).
 */
export function drawnIdentities(spec: ProductionSpec, shot: ShotSpec, models?: Readonly<Record<string, string>>): Record<string, string> {
  const payload = buildPayload(spec, shot, QUALITY.draft);
  return Object.fromEntries(shot.characters.map((c) => [c.cast, identityHash(models?.[c.cast] ? castCharacter(spec, c.cast)! : payload.cast[c.cast])]));
}

/**
 * Identity records of a run's shot states (state.shots[quality]): a Cycles shot carries what Blender built
 * (`cycles.identities`), a Three.js shot what the runtime drew (drawnIdentities, with the shared identity models the
 * render stage passed to the runtime when it used them; a shot state does not record them). A shot without a state is
 * left out.
 */
export function runRecords(spec: ProductionSpec, shots: Readonly<Record<string, BackendShotRecord | undefined>>, models?: Readonly<Record<string, string>>): ResolvedShotRecord[] {
  return spec.shots.flatMap((shot): ResolvedShotRecord[] => {
    const st = shots[shot.id];
    if (!st) return [];
    return st.backend === 'cycles'
      ? [{ shot: shot.id, backend: 'cycles', identities: { ...(st.cycles?.identities ?? {}) } }]
      : [{ shot: shot.id, backend: 'threejs', identities: drawnIdentities(spec, shot, models) }];
  });
}

/** The runtime calls the resolution uses (RuntimeSession has them; tests may pass their own). */
export interface ContinuitySession {
  load(payload: ReturnType<typeof buildPayload>): Promise<unknown>;
  sample(frame: number): Promise<{ camera: CameraPose }>;
  feet(frames: number[]): Promise<Record<string, Array<{ frame: number; root: Vec3; heading: number }>>>;
  exportSet(frame: number): Promise<{ glb: Buffer }>;
}

export interface ResolveOptions {
  /** the quality profile the shots are loaded at (default: draft) */
  quality?: QualityProfile;
  /** shots to resolve (default: every shot) */
  shots?: readonly string[];
  /**
   * export the set (frame 0) of: `testable` (default) every shot of a scene with two or more shots, `all`, or `none`.
   * The first exported shot of each scene is loaded and exported once more at the end (the environment invariant).
   */
  sets?: 'testable' | 'all' | 'none';
  /** sample the camera of every drawn frame and run camera continuity (default true) */
  camera?: boolean;
  /** called after each shot's first pass (`ms.repeat` is filled later, in the returned results) */
  onShot?: (shot: string, ms: ResolvedShot['ms']) => void;
}

export interface ResolvedShot {
  record: ResolvedShotRecord;
  /** camera continuity over every frame the renderer draws (report-only, src/engines/qc/camera-continuity.ts) */
  camera?: CameraContinuityResult;
  /** milliseconds; `repeat`: loading the shot again and exporting its set a second time */
  ms: { load: number; poses: number; camera: number; set: number; repeat: number };
}

/**
 * Resolve shots in the Three.js runtime: load each shot (buildPayload), read each cast member's root on the first and the
 * last editorial frame (feet), sample the camera of every drawn frame (sample) and export the set on frame 0 (exportSet,
 * see ResolveOptions.sets); then load the first exported shot of each scene again and export its set a second time.
 * Renders no frame and writes nothing.
 */
export async function resolveShots(session: ContinuitySession, spec: ProductionSpec, facts: ContinuityFacts, opts: ResolveOptions = {}): Promise<ResolvedShot[]> {
  if (facts.specHash !== scriptHash(spec)) throw new Error(`continuity: the facts are of spec ${facts.specHash}, not of ${spec.id} ${scriptHash(spec)}`);
  const quality = opts.quality ?? QUALITY.draft;
  const wanted = opts.shots ?? facts.shots.map((s) => s.shot);
  for (const id of wanted) if (!facts.shots.some((s) => s.shot === id)) throw new Error(`continuity: no shot "${id}" in ${spec.id}`);
  const sceneSize = new Map(facts.scenes.map((s) => [s.id, s.shots.length]));
  const sets = opts.sets ?? 'testable';
  const out: ResolvedShot[] = [];
  for (const f of facts.shots) {
    if (!wanted.includes(f.shot)) continue;
    const shot = spec.shots[f.index];
    const ms = { load: 0, poses: 0, camera: 0, set: 0, repeat: 0 };
    let t = Date.now();
    const payload = buildPayload(spec, shot, quality);
    await session.load(payload);
    ms.load = Date.now() - t;
    const identities = Object.fromEntries(shot.characters.map((c) => [c.cast, identityHash(payload.cast[c.cast])]));
    t = Date.now();
    const lastFrame = Math.max(0, f.frames - 1);
    const roots = shot.characters.length ? await session.feet([0, lastFrame]) : {};
    const poses: NonNullable<ResolvedShotRecord['poses']> = {};
    for (const c of shot.characters) {
      const samples = roots[c.cast] ?? [];
      const at = (frame: number) => samples.find((x) => x.frame === frame);
      const first = at(0);
      const last = at(lastFrame);
      if (first && last) poses[c.cast] = { first: { position: [...first.root], heading: first.heading }, last: { position: [...last.root], heading: last.heading } };
    }
    ms.poses = Date.now() - t;
    let camera: CameraContinuityResult | undefined;
    if (opts.camera ?? true) {
      t = Date.now();
      const samples: CameraPose[] = [];
      for (let frame = 0; frame < f.renderFrames; frame++) samples.push((await session.sample(frame)).camera);
      const shake = shot.tracks['post.shake'];
      camera = cameraContinuity(samples, {
        fps: f.fps,
        handheld: shot.camera.handheld,
        ...(shake ? { shake: samples.map((_, frame) => sampleTrack(shake, frame / f.fps)) } : {}),
      });
      ms.camera = Date.now() - t;
    }
    let setSha256: string | undefined;
    if (sets === 'all' || (sets === 'testable' && (sceneSize.get(f.scene) ?? 0) >= 2)) {
      t = Date.now();
      setSha256 = glbContentHash((await session.exportSet(0)).glb);
      ms.set = Date.now() - t;
    }
    out.push({ record: { shot: f.shot, backend: 'threejs', identities, seed: payload.setSeed, ...(setSha256 ? { setSha256 } : {}), poses }, ...(camera ? { camera } : {}), ms });
    opts.onShot?.(f.shot, ms);
  }
  // the environment invariant: the first exported shot of each scene, loaded anew after other shots, exports its set again
  const repeated = new Set<string>();
  for (const r of out) {
    const f = facts.shots.find((s) => s.shot === r.record.shot)!;
    if (!r.record.setSha256 || repeated.has(f.scene)) continue;
    repeated.add(f.scene);
    const t = Date.now();
    await session.load(buildPayload(spec, spec.shots[f.index], quality));
    r.record.setSha256Repeat = glbContentHash((await session.exportSet(0)).glb);
    r.ms.repeat = Date.now() - t;
  }
  return out;
}
