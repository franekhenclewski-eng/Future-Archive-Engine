/**
 * The production plan (docs/production/SCENES_AND_SHOTS.md, docs/production/adr/ADR-047-derived-scenes-explicit-shots.md):
 * one pure function from a production spec to its scenes, its sequences and, for every shot, each item a shot defines
 * (brief §5.1 and §5.2) with its value and where the value comes from.
 *
 *   scene     derived, not a spec field: the shots that share one environment (template and params). Its `sceneKey` is
 *             the content hash of its configuration (the visual fields of its shots, their place in the film and the
 *             frames each renders, the cast they show, the production's visual settings), so an edit of narration,
 *             captions or audio changes no scene key, and an edit of one shot's lighting changes the key of that
 *             shot's scene only. It does not depend on where the output folder is.
 *   sequence  two or more consecutive shots of one scene joined by cuts.
 *   shot      explicit: the spec's shot, every value resolved and labelled with its source.
 *
 * Sources: `spec` (the parsed spec, schema defaults included), `tier` (the quality profile, QUALITY), `config`
 * (config/render.json), `derived` (computed here from the others by the function named in `from`). A value inside a
 * `spec` value that is not itself written in the spec carries its own source. A value that does not apply is `null`
 * with the reason.
 *
 * Reads only: no render, no write, no default in place of a value that does not resolve (an unknown quality, shot,
 * environment, anchor, lighting preset, cast member or look reference throws, naming the shot and the field). The
 * result is deep-frozen; its JSON (`planJson`) is byte-identical for one spec whatever the key order of the spec file.
 * The numbers come from their single sources: frames from buildTimeline, sizes from QUALITY and the Cycles profile,
 * paths from shotFile and threeFramesDir (tests/production-plan.test.ts ties each to its source).
 */
import path from 'node:path';
import type { PointRef, ProductionSpec, ShotSpec } from '../core/schema.js';
import { QC_DECLARABLE_CHECKS } from '../core/schema.js';
import { buildTimeline, type TimelineShot } from '../core/timeline.js';
import { hashOf, sortedJson } from '../core/canonical.js';
import { sceneKeyOf, setSeedOf } from '../core/scenes.js';
import { lensGrammar } from '../core/style.js';
import { loadRenderConfig, type RenderBackendName, type RenderConfig } from '../core/config.js';
import { outDir } from '../core/paths.js';
import { LOOK_LIBRARY_VERSION, resolveLook, type ResolvedLook } from '../core/look/index.js';
import { environments, floorAt, isQualityName, QUALITY, QUALITY_ORDER, QUALITY_VERSIONS, resolveAnchor, resolveTarget, type QualityName } from '../engines/render/index.js';
import { castCharacter, characters as characterLibrary, identityHash, LOCOMOTION_LABEL, LOCOMOTION_VERSION, type CharacterDef } from '../engines/character/index.js';
import { profileFor, renderSize } from '../engines/cycles/index.js';
import { NOT_AUTOMATED, VIDEO_CHECKS } from '../engines/qc/index.js';
import { backendChecks, cyclesCandidates } from './backends.js';
import { NON_VISUAL_SHOT_FIELDS } from './cache.js';
import { BRIEF_COVERAGE, PREFLIGHT_CHECKS } from './preflight.js';
import { scriptHash } from './production.js';
import { frameModeOf, threeFramesDir } from './shot-render.js';
import { finalFileOf } from './stages/compose.js';
import { shotFile } from './state.js';

export const PRODUCTION_PLAN_SCHEMA = 'fae.production.plan/1';

/** Where a value comes from (see the module comment). */
export type PlanSource = 'spec' | 'tier' | 'config' | 'derived';
export const PLAN_SOURCES: readonly PlanSource[] = Object.freeze(['spec', 'tier', 'config', 'derived'] as const);

/** One planned value: the value, its source, where exactly it is read or computed, and why it is null when it is. */
export interface Planned<T> {
  value: T;
  source: PlanSource;
  /** the spec field, profile, configuration key or function the value comes from */
  from: string;
  /** why the value is null (it does not apply, or cannot be known before the render) */
  reason?: string;
  /** a qualification of a non-null value */
  note?: string;
}

const planned = <T>(value: T, source: PlanSource, from: string, extra: { reason?: string; note?: string } = {}): Planned<T> => ({
  value,
  source,
  from,
  ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
  ...(extra.note !== undefined ? { note: extra.note } : {}),
});
const none = <T>(source: PlanSource, from: string, reason: string): Planned<T | null> => ({ value: null, source, from, reason });

/** The brief's per-shot items (§5.2) and the plan field that answers each. */
export const SHOT_ITEMS = Object.freeze({
  'shot identity': 'id',
  'scene reference': 'scene',
  camera: 'camera',
  'frame range': 'frameRange',
  resolution: 'resolution',
  fps: 'fps',
  'visibility requirements': 'visibility',
  'animation references': 'animation',
  'lighting configuration': 'lighting',
  'render quality': 'renderQuality',
  'output destination': 'output',
  'validation requirements': 'validation',
} as const);

/** The brief's scene items (§5.1) and the plan field that answers each, per shot (the scene's are the union of its shots'). */
export const SCENE_ITEMS = Object.freeze({
  environment: 'environment',
  characters: 'characters',
  'objects and props': 'props',
  equipment: 'equipment',
  materials: 'materials',
  lighting: 'lighting',
  cameras: 'camera',
  'animation references': 'animation',
  'simulation requirements': 'simulation',
  'renderer settings': 'renderer',
  'frame range': 'frameRange',
  'output configuration': 'output',
} as const);

type V3 = [number, number, number];

export interface CharacterPlan {
  cast: string;
  /** the character library entry the cast member names */
  character: string;
  /** identity hash of the character the renderers draw (castCharacter: a generated body changes it) */
  identity: Planned<string>;
  body: Planned<string | null>;
  appearance: Planned<string | null>;
  at: PointRef;
  rotationY: number;
  expression: string;
  framing: Planned<'required' | 'optional' | 'offscreen'>;
}

export interface CameraPlan {
  rig: Planned<ShotSpec['camera']['rig']>;
  size: Planned<string>;
  lens: Planned<number>;
  handheld: Planned<number>;
  roll: Planned<number>;
  depthOfField: Planned<{ mode: 'auto' | 'on' | 'off'; fStop: number | null; focus: PointRef | null }>;
  /** whether the tier renders depth of field at all (QUALITY[q].dof) */
  depthOfFieldRendered: Planned<boolean>;
  /** the look library's camera profile, when the shot or the production names one */
  profile: Planned<string | null>;
  lensGrammar: Planned<{ range: [number, number]; within: boolean }>;
  /**
   * report-only fact: a fixed camera end point, or a place on the way between two of them, below the local floor
   * (floorAt). `points` has the end points and the deepest place of the way that is below; `below` covers the tested
   * places only; `untested` names what has no floor to compare with (an end point on a runtime target, anything outside
   * the set's walkable area). Null, with the reason, when both end points are among those and no place on the way
   * between them is below its floor.
   */
  belowFloor: Planned<{ below: boolean; points: Array<{ at: string; point: V3; floor: number; surface: string }>; untested: string[] } | null>;
}

export interface ShotPlan {
  index: number;
  id: Planned<string>;
  scene: Planned<string>;
  sequence: Planned<string | null>;
  environment: Planned<{ template: string; params: Record<string, number | string | boolean>; version: string }>;
  characters: Planned<CharacterPlan[]>;
  visibility: Planned<Array<{ cast: string; framing: string }>>;
  props: Planned<Array<{ id: string; asset: string; at: PointRef; rotationY: number; scale: number; params: Record<string, number | string | boolean> }>>;
  equipment: Planned<Array<{ cast: string; worn: Planned<{ outfit: string; headgear: string; visor: string | null; gear: string[] }>; holding: string; grip: Planned<'read' | 'carry' | null> }>>;
  materials: Planned<{ library: string; set: string; props: string[] }>;
  camera: Planned<CameraPlan>;
  lighting: Planned<{
    preset: string;
    presetDescription: string;
    exposure: number;
    intent: Planned<'normal' | 'low-key' | 'high-key'>;
    look: Planned<ResolvedLook['refs'] | null>;
  }>;
  animation: Planned<{
    /** what moves the characters and holds their feet (docs/FOOT_CONTACT.md) */
    locomotion: Planned<typeof LOCOMOTION_LABEL>;
    actions: Array<{ cast: string; clip: string; start: number; end: number | null; target: PointRef | null; path: PointRef[] | null }>;
    tracks: Array<{ control: string; keys: number; from: number; to: number }>;
  }>;
  frameRange: Planned<{ startFrame: number; frames: number; renderFrames: number; handleSeconds: number; start: number; end: number }>;
  fps: Planned<number>;
  resolution: Planned<{ render: Planned<[number, number]>; intermediate: Planned<[number, number]>; delivery: Planned<[number, number]> }>;
  renderer: Planned<{
    asked: Planned<RenderBackendName>;
    eligible: Planned<RenderBackendName>;
    cyclesProfile: Planned<{ name: string; settings: Record<string, unknown> } | null>;
  }>;
  renderQuality: Planned<{ tier: QualityName; version: string; settings: Record<string, unknown> }>;
  output: Planned<{ shot: Planned<string>; frames: Planned<string | null> }>;
  validation: Planned<{
    declared: Planned<NonNullable<ShotSpec['qc']>['intentional'] | null>;
    declarable: Planned<string[]>;
    shotQc: Planned<string[]>;
    shotQcNotRun: Planned<string[]>;
    backend: Planned<string[]>;
  }>;
}

export interface SceneRecord {
  id: string;
  environment: { template: string; params: Record<string, number | string | boolean>; version: string };
  shots: string[];
  /** cast members seen in the scene's shots, in order of first appearance */
  cast: string[];
  /** prop assets placed in the scene's shots */
  props: string[];
  lightingPresets: string[];
  /** look references the scene's shots resolve (preset, rig, atmosphere, camera, grade, falloff, bloom clamp) */
  looks: string[];
  simulation: { required: boolean; reason: string };
  sceneKey: string;
}

export interface SequenceRecord {
  id: string;
  scene: string;
  shots: string[];
}

export interface ProductionPlan {
  schema: typeof PRODUCTION_PLAN_SCHEMA;
  project: string;
  /** the spec's content hash (scriptHash: the run history's spec hash) */
  specHash: string;
  quality: Planned<{ tier: QualityName; version: string }>;
  backends: Planned<{ default: RenderBackendName; cyclesEnabled: boolean }>;
  output: Planned<{ film: Planned<string>; format: Planned<{ width: number; height: number; fps: number }>; deliveryColor: Planned<string> }>;
  checks: Planned<{ preflight: string[]; video: string[]; notAutomated: string[] }>;
  scenes: SceneRecord[];
  sequences: SequenceRecord[];
  shots: ShotPlan[];
  planKey: string;
}

export interface PlanOptions {
  quality: string;
  /** the Cycles backend switch for the run being planned (default: config/render.json backends.cycles.enabled) */
  cyclesEnabled?: boolean;
  /** the render configuration (default: config/render.json) */
  renderConfig?: RenderConfig;
}

/**
 * The shot-QC detectors of src/engines/qc/shot-qc.ts (analyseShot), by the check id their findings carry; `exposure-*`
 * is one detector whose id ends in its verdict. No list of them is exported there, so this one is tied to the detector
 * source by tests/production-plan.test.ts: a detector added or removed there fails that test until this list follows.
 */
export const SHOT_QC_DETECTORS: readonly string[] = Object.freeze([
  'blank-frame',
  'missing-texture',
  'corrupt-frame',
  'duplicated-frame',
  'exposure-*',
  'clipping',
  'exposure-jump',
  'shimmer',
  'popping',
  'fireflies',
  'grain',
  'focus',
  'colour-shift',
  'silhouette',
]);

/** Detectors production QC does not run on a shot, with the reason (runShotQc in src/pipeline/shot-qc.ts passes no matte). */
const SHOT_QC_NOT_RUN: Readonly<Record<string, string>> = Object.freeze({ silhouette: 'needs an object-ID matte, which production QC does not pass (runShotQc); NOT_AUTOMATED lists it for a person' });

class PlanError extends Error {}
const fail = (shot: string | null, field: string, msg: string): never => {
  throw new PlanError(`production plan: ${shot ? `shot ${shot} ` : ''}field ${field}: ${msg}`);
};

/**
 * A copy of JSON data with object keys in sorted order at every level and `undefined` object values left out: the
 * plan's bytes never depend on the spec file's key order. The key sort is core's sortedJson (src/core/canonical.ts,
 * ADR-049: tests/canonical.test.ts allows no second copy of it); an absent value stays `undefined`.
 */
function sortedCopy<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(sortedJson(v)) as T);
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

const posix = (p: string) => p.split(path.sep).join('/');

function requireQuality(q: string): QualityName {
  if (!isQualityName(q)) fail(null, 'quality', `unknown quality "${q}" (${QUALITY_ORDER.join(', ')})`);
  return q as QualityName;
}

function requireEnvironment(shot: ShotSpec) {
  // own entries only: a name such as "toString" is not an environment
  if (!Object.hasOwn(environments, shot.environment.template)) fail(shot.id, 'environment.template', `unknown environment "${shot.environment.template}" (${Object.keys(environments).join(', ')})`);
  return environments[shot.environment.template];
}

/** The character a cast member is drawn as; a member, library character or generated body that does not resolve throws, naming the shot and the field. */
function drawnCharacter(spec: ProductionSpec, shot: string, field: string, castId: string): CharacterDef {
  const member = spec.cast.find((m) => m.id === castId) ?? fail(shot, field, `no cast member "${castId}"`);
  if (!Object.hasOwn(characterLibrary, member.character)) fail(shot, field, `cast member "${castId}" names character "${member.character}", which is not in the character library`);
  try {
    return castCharacter(spec, castId)!;
  } catch (e) {
    return fail(shot, `cast[${castId}].body`, `generated body "${member.body}": ${(e as Error).message.split('\n')[0]}`);
  }
}

/** The plan's content keys (`sceneKey`, `planKey`), in the encoding of a new key (ADR-049). */
const contentKey = (v: unknown): string => hashOf('stable-strict', v, 16);

/** Shot ids are the plan's keys: two shots with one id would be filed under one scene and sequence. */
function requireUniqueIds(spec: ProductionSpec): void {
  const seen = new Set<string>();
  for (const shot of spec.shots) {
    if (seen.has(shot.id)) fail(shot.id, 'id', `two shots have the id "${shot.id}"`);
    seen.add(shot.id);
  }
}

/** The look of a shot, resolved; an unresolvable reference throws naming the shot and the field. */
function shotLook(spec: ProductionSpec, shot: ShotSpec): ResolvedLook | undefined {
  try {
    return resolveLook(spec.look, shot.look, shot.environment.template);
  } catch (e) {
    return fail(shot.id, shot.look ? 'look' : 'look (production)', (e as Error).message);
  }
}

/** The visual configuration of a shot: the shot without the fields that never reach its pixels (cache.ts NON_VISUAL_SHOT_FIELDS). */
function visualShot(shot: ShotSpec): Record<string, unknown> {
  const v: Record<string, unknown> = { ...shot };
  for (const k of NON_VISUAL_SHOT_FIELDS) delete v[k];
  return v;
}

/**
 * The scenes of a spec: the shots that share one environment template with equal params, in order of first appearance.
 * Ids are `<template>#<n>` (n counts the distinct param sets of one template). Shots of one scene need not be adjacent.
 */
export function deriveScenes(spec: ProductionSpec): SceneRecord[] {
  requireUniqueIds(spec);
  const timeline = buildTimeline(spec);
  const groups = new Map<string, ShotSpec[]>();
  for (const shot of spec.shots) {
    requireEnvironment(shot);
    const k = sceneKeyOf(shot);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(shot);
  }
  const perTemplate = new Map<string, number>();
  const simulation = BRIEF_COVERAGE.find((c) => c.item === 'simulation data');
  if (!simulation) fail(null, 'simulation', 'preflight BRIEF_COVERAGE has no "simulation data" item');
  return [...groups.values()].map((shots) => {
    const env = requireEnvironment(shots[0]);
    const template = shots[0].environment.template;
    const n = (perTemplate.get(template) ?? 0) + 1;
    perTemplate.set(template, n);
    const cast = [...new Set(shots.flatMap((s) => s.characters.map((c) => c.cast)))];
    // each cast member as drawn: the library character (a generated body changes it; what it records of that body does
    // not depend on where the output folder is), the body and appearance files
    const members = cast.map((id) => {
      const where = shots.find((s) => s.characters.some((c) => c.cast === id))!.id;
      const def = drawnCharacter(spec, where, 'characters.cast', id);
      const m = spec.cast.find((x) => x.id === id)!;
      return { id, character: m.character, drawn: def, body: m.body ?? null, appearance: m.appearance ?? null };
    });
    const looks = shots.flatMap((s) => Object.values(shotLook(spec, s)?.refs ?? {}).filter((r): r is string => typeof r === 'string'));
    const environment = { template, params: sortedCopy(shots[0].environment.params), version: env.version };
    // the configuration a scene is: its set, the visual fields of its shots with their place in the film (the runtime
    // seed follows it) and the frames each renders (a transition's handle is rendered), the cast they show and the
    // production's visual settings (look, locomotion version, size and fps, seed). Not a render-cache key: visualShotKey
    // stays that.
    const sceneKey = contentKey({
      v: 3,
      environment,
      shots: shots.map((s) => {
        const t = timeline.shots.find((x) => x.id === s.id)!;
        return { visual: visualShot(s), index: t.index, renderFrames: t.renderFrames };
      }),
      cast: members,
      production: { look: spec.look ?? null, locomotion: LOCOMOTION_VERSION, format: { width: spec.format.width, height: spec.format.height, fps: spec.format.fps }, seed: spec.seed },
    });
    return {
      id: `${template}#${n}`,
      environment,
      shots: shots.map((s) => s.id),
      cast,
      props: [...new Set(shots.flatMap((s) => s.props.map((p) => p.asset)))].sort(),
      lightingPresets: [...new Set(shots.map((s) => s.lighting.preset))].sort(),
      looks: [...new Set(looks)].sort(),
      simulation: { required: simulation!.status !== 'n/a', reason: simulation!.note ?? '' },
      sceneKey,
    };
  });
}

/** Runs of two or more consecutive shots of one scene joined by cuts (`transitionOut` of every shot but the last is a cut). */
export function deriveSequences(spec: ProductionSpec, scenes: readonly SceneRecord[]): SequenceRecord[] {
  const sceneOf = new Map(scenes.flatMap((s) => s.shots.map((id) => [id, s.id] as const)));
  const out: SequenceRecord[] = [];
  let run: ShotSpec[] = [];
  const close = () => {
    if (run.length >= 2) out.push({ id: `${run[0].id}-${run[run.length - 1].id}`, scene: sceneOf.get(run[0].id)!, shots: run.map((s) => s.id) });
    run = [];
  };
  spec.shots.forEach((shot, i) => {
    const prev = spec.shots[i - 1];
    if (prev && !(sceneOf.get(prev.id) === sceneOf.get(shot.id) && prev.transitionOut.type === 'cut')) close();
    run.push(shot);
  });
  close();
  return out;
}

function point(shot: ShotSpec, field: string, ref: PointRef, seed: number): V3 | null {
  try {
    if (typeof ref === 'string' && ref.startsWith('@')) {
      // a point of a prop or of the set has a fixed place; one on a character or a moving part only the runtime knows
      const t = resolveTarget(shot.environment.template, ref, { props: shot.props, cast: shot.characters, seed });
      return t.kind === 'static' ? (t.position as V3) : null;
    }
    return resolveAnchor(shot.environment.template, ref as V3 | string) as V3;
  } catch (e) {
    return fail(shot.id, field, (e as Error).message);
  }
}

/** Distance between two looks at the floor under a camera's path (m). */
const PATH_STEP = 0.05;

/**
 * The fixed end points of the camera (static position, dolly/crane from and to, orbit at both angles), the names of
 * those that sit on a runtime target (`@cast…`, known only per frame in the runtime) and, for a camera that moves
 * between two fixed ones, its path as a function of the share of the way (the easing changes only when it is where).
 * Null for a camera that follows a character (track, pov).
 */
function cameraEndPoints(shot: ShotSpec, seed: number): { points: Array<{ at: string; point: V3 }>; runtime: string[]; path?: { length: number; along: (share: number) => V3 } } | null {
  const rig = shot.camera.rig;
  const points: Array<{ at: string; point: V3 }> = [];
  const runtime: string[] = [];
  const at = (name: string, ref: PointRef) => {
    const p = point(shot, `camera.rig.${name}`, ref, seed);
    if (p) points.push({ at: name, point: p });
    else runtime.push(name);
  };
  switch (rig.type) {
    case 'static':
      at('position', rig.position);
      break;
    case 'dolly':
    case 'crane':
      at('from.position', rig.from.position);
      at('to.position', rig.to.position);
      if (points.length === 2) {
        const [a, b] = points.map((p) => p.point);
        const along = (share: number) => a.map((v, i) => v + (b[i] - v) * share) as V3;
        return { points, runtime, path: { length: Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), along } };
      }
      break;
    case 'orbit': {
      const c = point(shot, 'camera.rig.center', rig.center, seed);
      if (!c) {
        runtime.push('fromAngle, toAngle');
        break;
      }
      // the runtime's orbit (src/engines/render/runtime/camera.ts): centre + (sin a · r, height, cos a · r)
      const end = (deg: number): V3 => [c[0] + Math.sin((deg * Math.PI) / 180) * rig.radius, c[1] + rig.height, c[2] + Math.cos((deg * Math.PI) / 180) * rig.radius];
      points.push({ at: 'fromAngle', point: end(rig.fromAngle) }, { at: 'toAngle', point: end(rig.toAngle) });
      const turn = rig.toAngle - rig.fromAngle;
      return { points, runtime, path: { length: (Math.abs(turn) * Math.PI * rig.radius) / 180, along: (share) => end(rig.fromAngle + turn * share) } };
    }
    default:
      return null; // track, pov: the camera follows a character
  }
  return { points, runtime };
}

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

function cameraPlan(shot: ShotSpec, quality: QualityName, look: ResolvedLook | undefined, seed: number): CameraPlan {
  const S = `shots[${shot.id}].camera`;
  const cam = shot.camera;
  const range = lensGrammar[cam.size];
  if (!range) fail(shot.id, 'camera.size', `no lens grammar for "${cam.size}"`);
  const ends = cameraEndPoints(shot, seed);
  let belowFloor: CameraPlan['belowFloor'];
  if (ends === null) belowFloor = none('derived', 'floorAt', `a ${cam.rig.type} camera follows a character: its position is known only per frame in the runtime`);
  else {
    const untested = ends.runtime.map((at) => `${at}: on a runtime target`);
    const points: Array<{ at: string; point: V3; floor: number; surface: string; below: boolean }> = [];
    // judged by the heights that the plan hands out: a reader who compares them finds the same places
    const under = (y: number, floor: number) => r4(floor) - r4(y);
    let depth = 0; // of the deepest place so far under its floor
    for (const { at, point: p } of ends.points) {
      const f = floorAt(shot.environment.template, p[0], p[2], seed);
      // outside the walkable area there is no floor to compare with: the point is named, not judged
      if (f.range === null || f.y === null) untested.push(`${at}: outside the set's walkable area`);
      else {
        points.push({ at, point: p.map(r4) as V3, floor: r4(f.y), surface: f.surface, below: under(p[1], f.y) > 0 });
        depth = Math.max(depth, under(p[1], f.y));
      }
    }
    // the way between them: its deepest place is named when it is deeper than both ends
    const steps = ends.path ? Math.ceil(ends.path.length / PATH_STEP) : 0;
    let deepest: { at: string; point: V3; floor: number; surface: string; below: boolean } | undefined;
    let outside = 0;
    for (let i = 1; i < steps; i++) {
      const p = ends.path!.along(i / steps);
      const f = floorAt(shot.environment.template, p[0], p[2], seed);
      if (f.range === null || f.y === null) outside++;
      else if (under(p[1], f.y) > depth) {
        depth = under(p[1], f.y);
        // never 0 or 100: those are the end points, and this is a place between them
        deepest = { at: `${Math.min(99, Math.max(1, Math.round((i / steps) * 100)))} % of the way`, point: p.map(r4) as V3, floor: r4(f.y), surface: f.surface, below: true };
      }
    }
    if (deepest) points.push(deepest);
    if (outside) untested.push(`${Math.max(1, Math.round((outside / steps) * 100))} % of the way: outside the set's walkable area`);
    belowFloor = points.length
      ? planned({ below: points.some((p) => p.below), points: points.map(({ below: _b, ...rest }) => rest), untested }, 'derived', 'floorAt (src/engines/render/library/floors.ts)', {
          note: 'the end points, and the way between two fixed ones every 5 cm; report-only, never a QC verdict',
        })
      : none(
          'derived',
          'floorAt (src/engines/render/library/floors.ts)',
          `no end point to test against a floor${steps - 1 > outside ? ', and nothing below it on the way' : ''} (${untested.join('; ')})`,
        );
  }
  return {
    rig: planned(sortedCopy(cam.rig), 'spec', `${S}.rig`),
    size: planned(cam.size, 'spec', `${S}.size`),
    lens: planned(cam.lens, 'spec', `${S}.lens`),
    handheld: planned(cam.handheld, 'spec', `${S}.handheld`),
    roll: planned(cam.roll, 'spec', `${S}.roll`),
    depthOfField: planned({ mode: cam.dof, fStop: cam.fStop ?? null, focus: cam.focus !== undefined ? sortedCopy(cam.focus) : null }, 'spec', `${S}.dof, fStop, focus`),
    depthOfFieldRendered: planned(QUALITY[quality].dof, 'tier', `QUALITY.${quality}.dof`),
    profile: look?.refs.camera
      ? planned(look.refs.camera, 'spec', 'look.camera (resolveLook)')
      : none('spec', 'look.camera (resolveLook)', 'no camera profile: the camera block alone sets the optics'),
    lensGrammar: planned({ range: [range![0], range![1]] as [number, number], within: cam.lens >= range![0] && cam.lens <= range![1] }, 'derived', `lensGrammar['${cam.size}'] (src/core/style.ts)`),
    belowFloor,
  };
}

/** The validation that applies to a shot: its declarations and the check ids of the lists QC and the backends use. */
function validationPlan(spec: ProductionSpec, shot: ShotSpec, eligible: RenderBackendName): ShotPlan['validation'] {
  const declared = shot.qc?.intentional;
  // the backend checks' own ids, from backendChecks itself: a Cycles record with a measured contact gives every one
  const record = eligible === 'cycles' ? { backend: 'cycles' as const, cycles: { identities: {}, contactMaxMm: 0, warnings: [] } } : { backend: 'threejs' as const };
  const backend = backendChecks(spec, { [shot.id]: record }).map((c) => c.id);
  return planned(
    {
      declared: declared
        ? planned(sortedCopy(declared), 'spec', `shots[${shot.id}].qc.intentional`)
        : none('spec', `shots[${shot.id}].qc.intentional`, 'no declared intentional effect: every finding keeps its class'),
      declarable: planned([...QC_DECLARABLE_CHECKS], 'derived', 'QC_DECLARABLE_CHECKS (src/core/schema.ts)'),
      shotQc: planned(
        SHOT_QC_DETECTORS.filter((d) => !(d in SHOT_QC_NOT_RUN)),
        'derived',
        'analyseShot (src/engines/qc/shot-qc.ts) through runShotQc',
      ),
      shotQcNotRun: planned(
        SHOT_QC_DETECTORS.filter((d) => d in SHOT_QC_NOT_RUN),
        'derived',
        'runShotQc (src/pipeline/shot-qc.ts)',
        {
          note: Object.entries(SHOT_QC_NOT_RUN)
            .map(([d, why]) => `${d}: ${why}`)
            .join('; '),
        },
      ),
      backend: planned(
        backend,
        'derived',
        'backendChecks (src/pipeline/backends.ts)',
        eligible === 'cycles' ? { note: 'cycles-contact is reported only when the adapter measured a fingertip contact' } : {},
      ),
    },
    'derived',
    'the shot QC, backend and declaration lists',
  );
}

/** Per shot, every item of brief §5.1 and §5.2 with its value and source. */
export function shotManifest(spec: ProductionSpec, opts: PlanOptions): ShotPlan[] {
  const quality = requireQuality(opts.quality);
  const cfg = opts.renderConfig ?? loadRenderConfig();
  const scenes = deriveScenes(spec);
  return manifest(spec, quality, cfg, opts.cyclesEnabled ?? cfg.backends.cycles.enabled, scenes, deriveSequences(spec, scenes));
}

function manifest(spec: ProductionSpec, quality: QualityName, cfg: RenderConfig, enabled: boolean, scenes: readonly SceneRecord[], sequences: readonly SequenceRecord[]): ShotPlan[] {
  const timeline = buildTimeline(spec);
  const sceneOf = new Map(scenes.flatMap((s) => s.shots.map((id) => [id, s.id] as const)));
  const sequenceOf = new Map(sequences.flatMap((q) => q.shots.map((id) => [id, q.id] as const)));
  const candidates = cyclesCandidates(spec, enabled, cfg.backends.default);
  const persist = cfg.frames.persist;
  const dirs = outDir(spec.id);
  const rel = (p: string) => posix(path.relative(dirs.base, p));
  const tier = QUALITY[quality];
  return spec.shots.map((shot, index) => {
    const S = `shots[${shot.id}]`;
    const ts: TimelineShot = timeline.shots[index];
    const env = requireEnvironment(shot);
    const look = shotLook(spec, shot);
    // own entries only: a name such as "constructor" is not a lighting preset
    const presetDescription: string =
      (Object.hasOwn(env.lightingPresets, shot.lighting.preset) ? env.lightingPresets[shot.lighting.preset] : undefined) ??
      fail(shot.id, 'lighting.preset', `"${shot.lighting.preset}" is not a lighting preset of ${env.id} (${Object.keys(env.lightingPresets).join(', ')})`);
    const characters: CharacterPlan[] = shot.characters.map((c, i) => {
      const def = drawnCharacter(spec, shot.id, `characters[${i}].cast`, c.cast);
      const member = spec.cast.find((m) => m.id === c.cast)!;
      return {
        cast: c.cast,
        character: member.character,
        identity: planned(identityHash(def), 'derived', 'identityHash(castCharacter) (src/engines/character)'),
        body: member.body ? planned(member.body, 'spec', `cast[${c.cast}].body`) : none('spec', `cast[${c.cast}].body`, 'no generated body: the library body'),
        appearance: member.appearance ? planned(member.appearance, 'spec', `cast[${c.cast}].appearance`) : none('spec', `cast[${c.cast}].appearance`, 'no production appearance'),
        at: sortedCopy(c.at),
        rotationY: c.rotationY,
        expression: c.expression,
        framing: c.framing
          ? planned(c.framing, 'spec', `${S}.characters[${i}].framing`)
          : planned('required' as const, 'derived', 'CharacterPlacement.framing (src/core/schema.ts)', { note: 'omitted in the spec: required' }),
      };
    });
    const asked: RenderBackendName = shot.render?.backend ?? cfg.backends.default;
    const eligible: RenderBackendName = candidates.wanted.includes(shot.id) ? 'cycles' : 'threejs';
    let cyclesProfile: ShotPlan['renderer']['value']['cyclesProfile'] = none('config', 'config/render.json cycles.qualityToProfile', 'the shot is drawn by Three.js');
    let renderPx: Planned<[number, number]> = planned([tier.width, tier.height], 'tier', `QUALITY.${quality}.width, height`);
    if (eligible === 'cycles') {
      let profile: ReturnType<typeof profileFor>;
      try {
        profile = profileFor(cfg, quality);
      } catch (e) {
        return fail(shot.id, 'render.backend', (e as Error).message);
      }
      const size = renderSize(spec.format.width, spec.format.height, profile.spec);
      cyclesProfile = planned({ name: profile.name, settings: sortedCopy({ ...profile.spec }) }, 'config', `config/render.json cycles.profiles.${profile.name}`);
      renderPx = planned([size.width, size.height], 'config', `renderSize(format, cycles.profiles.${profile.name}.resolutionScale)`);
    }
    const frameMode = frameModeOf({ quality }, eligible, persist);
    const frames: Planned<string | null> =
      eligible === 'cycles'
        ? planned(posix(path.join('cycles', quality, shot.id, 'frames')), 'derived', 'the Cycles backend (src/pipeline/render-backends/cycles.ts)', { note: 'Cycles always keeps its frames' })
        : frameMode === 'png'
          ? planned(rel(threeFramesDir(dirs.frames, quality, shot.id)), 'config', `config/render.json frames.persist.${quality} (threeFramesDir)`)
          : none('config', `config/render.json frames.persist.${quality}`, 'frames are piped into the encoder, not kept (`--frames png` keeps them)');
    const ownProps = shot.props.map((p) => ({ id: p.id, asset: p.asset, at: sortedCopy(p.at), rotationY: p.rotationY, scale: p.scale, params: sortedCopy(p.params) }));
    return {
      index,
      id: planned(shot.id, 'spec', `${S}.id`),
      scene: planned(sceneOf.get(shot.id)!, 'derived', 'deriveScenes'),
      sequence: sequenceOf.has(shot.id)
        ? planned(sequenceOf.get(shot.id)!, 'derived', 'deriveSequences')
        : none('derived', 'deriveSequences', 'no cut joins this shot to a neighbouring shot of its scene'),
      environment: planned({ template: shot.environment.template, params: sortedCopy(shot.environment.params), version: env.version }, 'spec', `${S}.environment`, {
        note: 'version: the set version in the catalog',
      }),
      characters: planned(characters, 'spec', `${S}.characters, cast`),
      visibility: planned(
        characters.map((c) => ({ cast: c.cast, framing: c.framing.value })),
        'derived',
        `${S}.characters[].framing`,
        characters.length ? {} : { note: 'no character in the shot' },
      ),
      props: planned(ownProps, 'spec', `${S}.props`),
      equipment: planned(
        shot.characters.map((c, i) => {
          const def = drawnCharacter(spec, shot.id, `characters[${i}].cast`, c.cast);
          return {
            cast: c.cast,
            worn: planned({ outfit: def.outfit.base, headgear: def.outfit.headgear, visor: def.outfit.visor ?? null, gear: [...def.outfit.gear] }, 'derived', `character library: ${def.id}.outfit`),
            holding: c.holding,
            grip:
              c.holding === 'tablet' || c.holding === 'clipboard'
                ? c.grip
                  ? planned(c.grip, 'spec', `${S}.characters[${c.cast}].grip`)
                  : none('spec', `${S}.characters[${c.cast}].grip`, 'no grip: each renderer keeps its legacy grip (Three.js read, Cycles carry)')
                : none('spec', `${S}.characters[${c.cast}].grip`, `nothing to grip (holding ${c.holding})`),
          };
        }),
        'spec',
        `${S}.characters[].holding, grip; the character library`,
      ),
      materials: planned(
        { library: `look@${LOOK_LIBRARY_VERSION}`, set: `${shot.environment.template}@${env.version}`, props: [...new Set(shot.props.map((p) => p.asset))].sort() },
        'derived',
        'environment template, prop assets, look library',
        {
          note: 'the spec chooses no material: the set and each prop asset carry their own, drawn with the look library PBR presets',
        },
      ),
      camera: planned(cameraPlan(shot, quality, look, setSeedOf(spec, index)), 'spec', `${S}.camera`),
      lighting: planned(
        {
          preset: shot.lighting.preset,
          presetDescription,
          exposure: shot.lighting.exposure,
          intent: shot.lighting.intent
            ? planned(shot.lighting.intent, 'spec', `${S}.lighting.intent`)
            : planned('normal' as const, 'derived', 'LightingSpec.intent (src/core/schema.ts)', { note: 'omitted in the spec: normal' }),
          look: look ? planned(sortedCopy(look.refs), 'spec', 'look (production and shot, resolveLook)') : none('spec', 'look', 'no look selection: the set preset and the house grade'),
        },
        'spec',
        `${S}.lighting`,
      ),
      animation: planned(
        {
          locomotion: planned(LOCOMOTION_LABEL, 'derived', 'LOCOMOTION_LABEL (src/engines/character/gait/types.ts)'),
          actions: shot.characters.flatMap((c) =>
            c.actions.map((a) => ({
              cast: c.cast,
              clip: a.clip,
              start: a.start,
              end: a.end ?? null,
              target: a.target !== undefined ? sortedCopy(a.target) : null,
              path: a.path ? sortedCopy(a.path) : null,
            })),
          ),
          tracks: Object.keys(shot.tracks)
            .sort()
            .map((control) => {
              const keys = shot.tracks[control];
              return { control, keys: keys.length, from: keys[0][0], to: keys[keys.length - 1][0] };
            }),
        },
        'spec',
        `${S}.characters[].actions, tracks`,
      ),
      frameRange: planned(
        { startFrame: ts.startFrame, frames: ts.frames, renderFrames: ts.renderFrames, handleSeconds: ts.handle, start: ts.start, end: ts.end },
        'derived',
        'buildTimeline (src/core/timeline.ts)',
      ),
      fps: planned(spec.format.fps, 'spec', 'format.fps'),
      resolution: planned(
        {
          render: renderPx,
          intermediate: planned([tier.width, tier.height], 'tier', `QUALITY.${quality}.width, height`),
          delivery: planned([spec.format.width, spec.format.height], 'spec', 'format.width, height'),
        },
        'derived',
        'tier, Cycles profile, format',
      ),
      renderer: planned(
        {
          asked: shot.render?.backend ? planned(asked, 'spec', `${S}.render.backend`) : planned(asked, 'config', 'config/render.json backends.default'),
          eligible:
            asked === 'cycles' && eligible === 'threejs'
              ? planned(eligible, 'derived', 'cyclesCandidates (src/pipeline/backends.ts)', { note: candidates.refused[shot.id] })
              : planned(
                  eligible,
                  'derived',
                  'cyclesCandidates (src/pipeline/backends.ts)',
                  eligible === 'cycles' ? { note: 'drawn by Cycles if a usable Blender is installed at run time, else Three.js' } : {},
                ),
          cyclesProfile,
        },
        'derived',
        'render.backend, config/render.json',
      ),
      renderQuality: planned({ tier: quality, version: QUALITY_VERSIONS[quality], settings: sortedCopy({ ...tier }) }, 'tier', `QUALITY.${quality}`),
      output: planned(
        {
          shot: planned(rel(shotFile(dirs.shots, quality, shot.id)), 'derived', 'shotFile (src/pipeline/state.ts)'),
          frames,
        },
        'derived',
        'relative to the project output folder <output>/<id>',
      ),
      validation: validationPlan(spec, shot, eligible),
    };
  });
}

/** The production plan of a spec at one quality: scenes, sequences, every shot, and a content hash of the whole. */
export function productionPlan(spec: ProductionSpec, opts: PlanOptions): ProductionPlan {
  const quality = requireQuality(opts.quality);
  const cfg = opts.renderConfig ?? loadRenderConfig();
  const enabled = opts.cyclesEnabled ?? cfg.backends.cycles.enabled;
  const scenes = deriveScenes(spec);
  const sequences = deriveSequences(spec, scenes);
  const shots = manifest(spec, quality, cfg, enabled, scenes, sequences);
  const dirs = outDir(spec.id);
  const film = posix(path.relative(dirs.base, finalFileOf({ projectId: spec.id, opts: { quality }, dirs })));
  const body: Omit<ProductionPlan, 'planKey'> = {
    schema: PRODUCTION_PLAN_SCHEMA,
    project: spec.id,
    specHash: scriptHash(spec),
    quality: planned({ tier: quality, version: QUALITY_VERSIONS[quality] }, 'tier', `QUALITY_VERSIONS.${quality}`),
    backends: planned(
      { default: cfg.backends.default, cyclesEnabled: enabled },
      'config',
      'config/render.json backends',
      opts.cyclesEnabled !== undefined && opts.cyclesEnabled !== cfg.backends.cycles.enabled ? { note: 'cyclesEnabled set for this plan (FAE_CYCLES=1 for a session)' } : {},
    ),
    output: planned(
      {
        film: planned(film, 'derived', 'finalFileOf (src/pipeline/stages/compose.ts)'),
        format: planned({ width: spec.format.width, height: spec.format.height, fps: spec.format.fps }, 'spec', 'format'),
        deliveryColor: spec.delivery?.color
          ? planned(spec.delivery.color, 'spec', 'delivery.color')
          : planned('legacy', 'derived', 'ProductionSpec.delivery.color (src/core/schema.ts)', { note: 'omitted in the spec: legacy' }),
      },
      'derived',
      'relative to the project output folder <output>/<id>',
    ),
    checks: planned(
      { preflight: [...PREFLIGHT_CHECKS], video: Object.keys(VIDEO_CHECKS), notAutomated: NOT_AUTOMATED.map((x) => x.check) },
      'derived',
      'PREFLIGHT_CHECKS (src/pipeline/preflight.ts), VIDEO_CHECKS and NOT_AUTOMATED (src/engines/qc)',
      { note: 'checks of the run and of the film: every shot is part of both' },
    ),
    scenes,
    sequences,
    shots,
  };
  return deepFreeze({ ...body, planKey: contentKey(body) });
}

/** The plan as JSON text (two-space indent, trailing newline): byte-identical for one spec. */
export function planJson(plan: ProductionPlan): string {
  return JSON.stringify(plan, null, 2) + '\n';
}

/** The plan's entries for the named shots, in film order; an unknown id throws naming it. */
export function planShots(plan: ProductionPlan, ids: readonly string[]): ShotPlan[] {
  const known = plan.shots.map((s) => s.id.value);
  if (!ids.length) fail(null, 'shot', `the selection names no shot (${known.join(', ')})`);
  for (const id of ids) if (!known.includes(id)) fail(id, 'shot', `no shot "${id}" in ${plan.project} (${known.join(', ')})`);
  return plan.shots.filter((s) => ids.includes(s.id.value));
}

/** Every Planned value inside `v`, with its path (the test checks each has a value or a reason). */
export function plannedValues(v: unknown, at = ''): Array<{ path: string; planned: Planned<unknown> }> {
  if (!v || typeof v !== 'object') return [];
  const out: Array<{ path: string; planned: Planned<unknown> }> = [];
  if (isPlanned(v)) out.push({ path: at, planned: v });
  for (const [k, x] of Object.entries(v)) out.push(...plannedValues(x, at ? `${at}.${k}` : k));
  return out;
}

export function isPlanned(v: unknown): v is Planned<unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && 'value' in v && 'source' in v && 'from' in v && PLAN_SOURCES.includes((v as Planned<unknown>).source);
}
