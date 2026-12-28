/**
 * Visibility, level-of-detail and dependency plan of a production's characters, computed from production data by the
 * character-detail engine in validation mode (brief §3.2 steps 6 and 8; docs/production/CHARACTER_PIPELINE.md,
 * "Visibility and level of detail"). The Part V planner's first production input.
 *
 * What it is: a validation record. Nothing here is handed to a renderer (the engine's run mode never feeds one, and
 * this module refuses one that would), no shot key, cache key, frame or default changes, and nothing is written: the
 * caller decides where a record goes. Both production renderers still draw every character at full detail.
 *
 * The gate. This is the only production module that may load the character-detail engine, and it loads it only by a
 * dynamic `import()` after a cheap gate: with the engine's run-mode variable (`FAE_CHARACTER_DETAIL`, read from the
 * manifest's activation through the engine registry) unset or `disabled`, `characterPlanner` returns
 * `{ mode: 'disabled' }` without importing anything. Any other value loads the engine and passes through its own gate
 * (`resolveDetailMode`), which throws for the protected productions (ARCHIVE 001–003), for `production-opt-in` and for
 * an unknown mode; nothing falls back.
 *
 * The functions of a planner (all pure apart from reading the reference rig once):
 *  - `castCoverage(def, renderer)`: the worn items a renderer draws on a library character: the Three.js library outfit
 *    (headgear through the engine's own `legacyHeadgearItems`, the garment family from `OUTFIT_COVERAGE`), or the
 *    Cycles sealed suit (`SEALED_SUIT_COVERAGE`);
 *  - `staticDependencyPlan(def, renderer)`: the engine's coverage and dependency graph (`planDetail`) over canonical
 *    views of the character: what each component needs, against what the renderer provides (`RENDERER_PROVIDES`):
 *    `unmet[]`, in plain words;
 *  - `shotPlanFromContract(contract, cast)`: a Cycles shot, per frame, from the scene contract's camera samples and the
 *    character's root track; the body is the reference rig standing at the track (`pose: 'standing-proxy'`); set and
 *    other characters are not modelled as occluders;
 *  - `shotPlanFromSamples(framing, cast, size, opts)`: a Three.js shot from the run's own framing samples
 *    (`ShotState.framing`, `basis: 'sampled-runtime'`): a level camera rebuilt from each sample's projected height and
 *    head position, the character facing it;
 *  - `crossCheck(plan, framing)`: the plan against the runtime's `FAE.inspect` facts (in-frame flags of head, chest and
 *    feet where the plan's point is clearly inside or outside the frame; projected height within ± 10 %): gate G-B3.
 *
 * Coordinates: the scene contract's are the runtime's (metres, Y up, a character faces +Z at heading 0); the engine's
 * are the motion engine's (Z up, a character faces −Y, its left is +X). `toDetail` maps one to the other.
 */
import fs from 'node:fs';
import path from 'node:path';
import { hashOf } from '../core/canonical.js';
import { runModeActivation } from '../core/engine.js';
import { clamp } from '../core/math.js';
import { paths } from '../core/paths.js';
import { characters as LIBRARY, type CharacterDef } from '../engines/character/index.js';
import { ENGINES } from './engines.js';

// ---------------------------------------------------------------------------------------------------------------
// The engine, by type only (erased) and by one dynamic import

type DetailEngine = typeof import('../engines/character-detail/index.js');
/** Loads the character-detail engine (tests inject a spy to prove the disabled gate never calls it). */
export type DetailImporter = () => Promise<DetailEngine>;
const importDetailEngine: DetailImporter = () => import('../engines/character-detail/index.js');

type PlanShotArgs = Parameters<DetailEngine['planShot']>;
type DetailShot = PlanShotArgs[0];
/** The engine's per-frame visibility cache; share one between the cast members and shots of a run. */
export type PlanCache = NonNullable<PlanShotArgs[1]>;
/** The engine's whole-shot plan (per-frame visibility, plans, LOD schedule, stats). */
export type EngineShotPlan = ReturnType<DetailEngine['planShot']>;
export type WornItem = Parameters<DetailEngine['coverageOf']>[0];
type ComponentVisibility = ReturnType<DetailEngine['componentVisibility']>[number];
export type DetailComponent = ComponentVisibility['component'];
export type VisibilityState = ComponentVisibility['state'];
type ComponentPlan = ReturnType<DetailEngine['planDetail']>[number];
export type DetailClass = ComponentPlan['class'];
export type LodLevel = ComponentPlan['render'];
type DetailCamera = Parameters<DetailEngine['cameraBasis']>[0];
type RigidFrame = ReturnType<DetailEngine['frameFromMatrix']>;
type V3 = [number, number, number];
export type HairStyle = Parameters<DetailEngine['hairProxies']>[0];
type Occluder = NonNullable<DetailShot['occluders']>[number];

export const CHARACTER_PLAN_SCHEMA = 'fae.character.plan/1' as const;
export const CHARACTER_DEPENDENCIES_SCHEMA = 'fae.character.dependencies/1' as const;

export type Renderer = 'threejs' | 'cycles';
type OutfitBase = CharacterDef['outfit']['base'];

// ---------------------------------------------------------------------------------------------------------------
// The gate

const DETAIL_ENGINE_ID = 'character-detail';

/** The run-mode variable of the character-detail engine, from its manifest (ADR-048), read through the registry. */
export function detailModeEnv(): string {
  const m = ENGINES.find((e) => e.id === DETAIL_ENGINE_ID);
  if (!m) throw new Error(`character plan: the engine registry has no "${DETAIL_ENGINE_ID}" manifest`);
  return runModeActivation(m).env;
}

export interface PlannerRequest {
  /** the production the plan is for (the engine's gate refuses the protected productions) */
  projectId: string;
  env?: NodeJS.ProcessEnv;
  /** loads the engine (default: the dynamic import); never called while the gate is disabled */
  importer?: DetailImporter;
}

export interface DisabledPlanner {
  mode: 'disabled';
  reason: string;
}

export interface CharacterPlanner {
  mode: 'preview' | 'validation';
  /** always false: the plan is recorded, never handed to a renderer */
  feedsRenderer: false;
  /** `character-detail@<version>` and the engine's contract version */
  engine: string;
  contract: string;
  newCache(): PlanCache;
  /** the reference rig the bodies are posed from (read once) */
  referenceRig(): ReferenceRig;
  castCoverage(def: CharacterDef, renderer: Renderer): CastCoverage;
  staticDependencyPlan(def: CharacterDef, renderer: Renderer): StaticDependencyPlan;
  shotPlanFromContract(contract: ContractShot, cast: string, opts?: ContractPlanOptions): ShotCharacterPlan;
  shotPlanFromSamples(framing: readonly FramingSample[], cast: string, size: FrameSize, opts: SamplesPlanOptions): ShotCharacterPlan;
  crossCheck(plan: ShotCharacterPlan, framing: readonly FramingSample[]): CrossCheck;
}

/**
 * The planner a run may use, or `{ mode: 'disabled' }`. Disabled (the variable unset, empty or `disabled`) never loads
 * the engine. Otherwise the engine's own gate decides and throws for a protected production, `production-opt-in` and an
 * unknown mode.
 */
export async function characterPlanner(r: PlannerRequest): Promise<DisabledPlanner | CharacterPlanner> {
  const env = r.env ?? process.env;
  const name = detailModeEnv();
  const raw = (env[name] ?? '').trim();
  if (raw === '' || raw === 'disabled') return { mode: 'disabled', reason: `${name} is ${raw ? 'disabled' : 'not set'}: no plan is computed and the engine is not loaded` };
  const engine = await (r.importer ?? importDetailEngine)();
  const resolved = engine.resolveDetailMode({ projectId: r.projectId, env });
  if (resolved.feedsRenderer) throw new Error(`character plan: mode ${resolved.mode} would hand detail to a renderer; the plan is validation only`);
  if (!resolved.runs || (resolved.mode !== 'validation' && resolved.mode !== 'preview')) return { mode: 'disabled', reason: `${name}: mode ${resolved.mode} computes no plan` };
  return makePlanner(engine, resolved.mode);
}

// ---------------------------------------------------------------------------------------------------------------
// Coverage of a library character as each renderer draws it

/**
 * What each library outfit family covers in the Three.js builder (src/engines/character/runtime/outfits.ts `dress`),
 * in the engine's canonical regions. From the families' own descriptions (src/engines/character/characters.ts
 * OUTFIT_BASES): every family has sleeves to the wrist and trousers (or a suit) to the boots; the biosuit is one piece
 * with a collar under the helmet's neck ring. Hands and feet are separate items (gloves when the outfit names a glove
 * colour; boots or shoes always).
 */
export const OUTFIT_COVERAGE: Readonly<Record<OutfitBase, readonly string[]>> = Object.freeze({
  'expedition-parka': ['shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins'],
  biosuit: ['neck', 'shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins'],
  'lab-coat': ['shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins'],
  'tech-uniform': ['shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins'],
  civilian: ['shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins'],
});

/**
 * The Cycles costume of every cinematic build (sealed-suit system, src/engines/cycles/blender/costume.py): a suit shell
 * from the neck to the boots, gloves, boots and a helmet whose visor is opaque ("No variant shows an uncovered face:
 * dome/slot visors are opaque coatings; the halo visor is tinted and covers a hood and a respirator mask"); the body is
 * not rendered (`body.hide_render`). The helmet seals onto the suit, so no hair can emerge below it: its rim is given
 * as 0.4 m below the head joint (the largest the engine accepts, below the longest hair extent it knows, 0.30 m).
 */
export const SEALED_SUIT_COVERAGE: readonly WornItem[] = Object.freeze([
  { id: 'sealed-suit:helmet', kind: 'helmet', visor: 'opaque', rimDrop: 0.4 },
  { id: 'sealed-suit:suit', kind: 'garment', covers: ['neck', 'shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins'] },
  { id: 'sealed-suit:gloves', kind: 'gloves' },
  { id: 'sealed-suit:boots', kind: 'boots' },
] satisfies WornItem[]);

/**
 * The engine's hair style for each library hair style (the Three.js builder draws all of them as static meshes,
 * src/engines/character/runtime/body.ts `buildHair`): cropped and shaved are the closest-cut style the engine knows,
 * a bun gathers the hair at the back of the head (nothing below the nape), swept is short hair with a quiff.
 */
export const LIBRARY_HAIR_STYLE: Readonly<Record<CharacterDef['hair']['style'], HairStyle>> = Object.freeze({
  short: 'short',
  cropped: 'buzz',
  bun: 'short',
  ponytail: 'ponytail',
  shaved: 'buzz',
  swept: 'short',
});

export interface CastCoverage {
  renderer: Renderer;
  character: string;
  source: 'library-outfit' | 'sealed-suit';
  items: WornItem[];
  hair: { library: string; style: HairStyle };
  /** Three.js: the builder's own two flags (`headgear()` in outfits.ts), reproduced from the items */
  builder?: { coversHair: boolean; coversFace: boolean };
  notes: string[];
}

/**
 * What each production renderer provides for a component the plan would simulate or draw at a reduced level: no
 * renderer simulates anything and neither has a level of detail (every component is drawn at full detail).
 */
export const RENDERER_PROVIDES = Object.freeze({
  threejs: {
    levelOfDetail: 'none: every component is drawn at full detail',
    simulates: [] as readonly DetailComponent[],
    hair: 'a static procedural hair mesh (body.ts buildHair), no simulation',
    hairCovered: 'no hair: the builder builds no hair under headgear that covers it (character.ts: buildHair only without coversHair)',
    clothing: 'the procedural outfit on the runtime rig (outfits.ts), no cloth simulation',
  },
  cycles: {
    levelOfDetail: 'none: every component is drawn at full detail',
    simulates: [] as readonly DetailComponent[],
    hair: 'no hair: the sealed-suit costume hides the body and head (costume.py)',
    hairCovered: 'no hair: the sealed-suit costume hides the body and head (costume.py)',
    clothing: 'the sealed-suit shell skinned to the rig (costume.py), no cloth simulation',
  },
} satisfies Record<Renderer, { levelOfDetail: string; simulates: readonly DetailComponent[]; hair: string; hairCovered: string; clothing: string }>);

export interface Unmet {
  component: DetailComponent;
  need: 'simulation';
  /** what the renderer draws instead */
  drawnInstead: string;
  text: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Inputs from a run

/** The parts of a scene contract (src/core/scene-contract.ts) the plan reads: a full contract qualifies. */
export interface ContractShot {
  project?: string;
  shot: string;
  fps: number;
  frames: number;
  width: number;
  height: number;
  samples: ReadonlyArray<{ frame: number; camera: { position: readonly number[]; quaternion: readonly number[]; fovDeg: number } }>;
  characters: ReadonlyArray<{
    cast: string;
    characterId: string;
    height: number;
    cinematic?: { system: string };
    /** scene contract 1.x: the root track */
    track?: ReadonlyArray<{ frame: number; position: readonly number[]; heading: number }>;
    /** scene contract 2.0.0: the locomotion plan's samples (`samplesPerFrame` per frame; the root of each frame is read) */
    locomotion?: { samplesPerFrame: number; frames: ReadonlyArray<{ f: number; root: readonly number[]; heading: number }> };
  }>;
}

/** A contract character's root per frame: the 1.x track, or the whole-frame samples of the 2.0.0 locomotion block. */
export function contractRootTrack(ch: ContractShot['characters'][number]): Array<{ frame: number; position: readonly number[]; heading: number }> {
  if (ch.track) return [...ch.track];
  const loco = ch.locomotion;
  if (!loco) return [];
  return loco.frames.filter((e) => Number.isInteger(e.f)).map((e) => ({ frame: e.f, position: e.root, heading: e.heading }));
}

/** One framing sample of a shot (`ShotState.framing`, from `FAE.inspect`): the shape QC reads. */
export interface FramingSample {
  frame: number;
  views: ReadonlyArray<{ cast: string; head: boolean; chest: boolean; feet: boolean; headOccluded: boolean; height: number; headNdc?: readonly number[] }>;
}

export interface FrameSize {
  width: number;
  height: number;
}

export interface ContractPlanOptions {
  /** the drawn definition (default: the library entry the contract names) */
  def?: CharacterDef;
  /** share one between the cast members and shots of a run (the engine keys it by content) */
  cache?: PlanCache;
  /** the rest rig the body is posed from (default: the reference rig) */
  rig?: ReferenceRig;
}

export interface SamplesPlanOptions {
  def: CharacterDef;
  shot: string;
  /** the shot's vertical field of view in degrees (`lensToFov(shot.camera.lens)`): the samples do not carry it */
  fovYDeg: number;
  project?: string;
  rig?: ReferenceRig;
}

// ---------------------------------------------------------------------------------------------------------------
// The reference rig

/**
 * The rig the engine's body proxies were measured on (the engine's visibility module, BODY_PROXIES: the rest
 * pose of the CC0 MakeHuman default skeleton rebuilt for the body e2e-01-standard, tests/fixtures/motion/README.md),
 * read once: bone names and row-major armature-space rest matrices (Z up, facing −Y, the origin on the floor).
 */
export const REFERENCE_RIG = Object.freeze({
  file: 'tests/fixtures/motion/makehuman-rig.json',
  body: 'e2e-01-standard',
  /** the body's stature (config/characters/e2e/e2e-01-standard.json body.height) */
  stature: 1.75,
});

/**
 * Where the runtime's `FAE.inspect` takes a character's chest (src/engines/character/runtime/character.ts PROPORTIONS:
 * pelvis + spine + chest, as a share of the height); the plan takes its chest point on the reference rig's spine at the
 * same height. Its head point is the centre of the engine's scalp proxy (the runtime takes the skull's centre), its feet
 * point the root on the floor (the runtime's root).
 */
export const CHEST_HEIGHT_SHARE = 0.705;

export interface ReferenceRig {
  source: string;
  stature: number;
  bones: Readonly<Record<string, RigidFrame>>;
}

// ---------------------------------------------------------------------------------------------------------------
// Records

export interface ComponentSummary {
  component: DetailComponent;
  /** planned frames per measured visibility state */
  states: Partial<Record<VisibilityState, number>>;
  /** frames on which the component is sealed (inside an opaque worn item or behind the closed lips) */
  enclosedFrames: number;
  /** planned frames per level (`off`: nothing drawn); the sampled-runtime basis has levels without the schedule */
  levels: Partial<Record<LodLevel, number>>;
  classes: Partial<Record<DetailClass, number>>;
  simulatedFrames: number;
  /** level changes over the shot (scene-contract basis only) */
  transitions?: number;
}

export interface ShotPlanRecord {
  schema: typeof CHARACTER_PLAN_SCHEMA;
  project?: string;
  shot: string;
  cast: string;
  character: string;
  renderer: Renderer;
  basis: 'scene-contract' | 'sampled-runtime';
  pose: 'standing-proxy' | 'facing-camera-proxy';
  mode: 'preview' | 'validation';
  feedsRenderer: false;
  engine: string;
  contract: string;
  /**
   * the planned frames: every frame of the shot, or the sampled ones; `unfitted`: samples in which the runtime saw the
   * cast member but no level camera fits them (sampled-runtime basis), not planned
   */
  frames: { count: number; sampled?: number[]; unfitted?: number[] };
  coverage: CastCoverage;
  /** what the plan does not model, stated */
  assumptions: string[];
  components: ComponentSummary[];
  lod: { transitions: number; maxStep: number; prewarmFrames: number } | null;
  /** the engine's relative cost units (not measured time): this plan against every component at full detail */
  work: { planCost: number; fullDetailCost: number; costShare: number } | null;
  unmet: Unmet[];
  /** sha256 of the planned inputs (camera, bones, coverage, engine version) and of the plan's deterministic digest */
  inputKey: string;
  digest: string;
}

/** A point the runtime also inspects, as the plan projects it (NDC; `front`: in front of the camera). */
interface PointNdc {
  x: number;
  y: number;
  front: boolean;
}
export interface PlanPoints {
  frame: number;
  head: PointNdc;
  chest: PointNdc;
  feet: PointNdc;
}

export interface ShotCharacterPlan {
  record: ShotPlanRecord;
  /** the engine's plan (scene-contract basis) */
  plan?: EngineShotPlan;
  /** head, chest and feet as the plan projects them, per planned frame (for crossCheck) */
  points: PlanPoints[];
}

export interface StaticDependencyPlan {
  schema: typeof CHARACTER_DEPENDENCIES_SCHEMA;
  character: string;
  renderer: Renderer;
  engine: string;
  /** how the static visibility was taken */
  views: string;
  coverage: CastCoverage;
  components: Array<{ component: DetailComponent; state: VisibilityState; enclosed: boolean; class: DetailClass; simulate: boolean; collision: boolean }>;
  simulation: {
    /** components the engine's graph simulates for this character */
    needed: DetailComponent[];
    /** hidden components a simulation still needs (class `hidden-simulation-relevant`) */
    hidden: DetailComponent[];
  };
  provides: (typeof RENDERER_PROVIDES)[Renderer];
  unmet: Unmet[];
}

export interface CrossCheck {
  shot: string;
  cast: string;
  basis: ShotPlanRecord['basis'];
  rule: string;
  samples: Array<{
    frame: number;
    flags: Array<{ point: 'head' | 'chest' | 'feet'; plan: boolean; runtime: boolean; compared: boolean; agree: boolean | null; ndc: [number, number] | null }>;
    height: { plan: number | null; runtime: number; ratio: number | null; within: boolean | null };
    /** the plan's head point against the runtime's head position on screen (NDC distance): reported, not gated */
    head: { plan: [number, number] | null; runtime: [number, number] | null; offset: number | null };
  }>;
  inFrame: { compared: number; agreed: number; ambiguous: number };
  height: { compared: number; within: number; worstRatio: number | null };
  /** samples in which the runtime has the cast member but the plan has no point (an unfitted sample): not compared */
  unplanned: number[];
  /** the largest head offset over the samples (NDC; reported, not part of the gate) */
  headOffset: number | null;
  /** every compared flag equal and every compared height within the tolerance; null when nothing could be compared */
  agrees: boolean | null;
}

/** Gate G-B3 (pre-registered; docs/production/CHARACTER_PIPELINE.md): a band around the frame edge is not compared. */
export const CROSS_CHECK_RULE = Object.freeze({ inside: 0.9, outside: 1.1, heightTolerance: 0.1, nearDepth: 0.05 });

// ---------------------------------------------------------------------------------------------------------------
// Geometry helpers (local: plain vectors)

const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: readonly number[], k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: readonly number[]): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: readonly number[]): V3 => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

/**
 * Runtime coordinates (Y up, facing +Z at heading 0) → the engine's (Z up, facing −Y): (x, y, z) → (x, −z, y), the
 * mapping the Cycles adapter uses for the same contract (render_contract.py) and glTF uses. A proper rotation: a
 * character's left (+X at heading 0) stays +X.
 */
export const toDetail = (p: readonly number[]): V3 => [p[0], -p[2], p[1]];

/** Rotate a vector by a unit quaternion (x, y, z, w). */
function qRotate(q: readonly number[], v: readonly number[]): V3 {
  const [x, y, z, w] = q;
  const u: V3 = [x, y, z];
  const t = mul(cross(u, v), 2);
  return add(add(v, mul(t, w)), cross(u, t));
}

/** Rotation about the engine's Z (up) by `h`: a runtime heading `h` turns the rig by `h` about the vertical. */
function rotZ(h: number, v: readonly number[]): V3 {
  const c = Math.cos(h);
  const s = Math.sin(h);
  return [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
}

/**
 * The rest rig scaled to `height`, turned by the runtime heading `heading` (the runtime turns a character's root about
 * its vertical by it: at heading h it faces (sin h, 0, cos h)) and stood at `ground` (engine coordinates).
 */
export function poseReferenceRig(rig: ReferenceRig, bones: readonly string[], ground: V3, heading: number, height: number): Record<string, RigidFrame> {
  const s = height / rig.stature;
  const out: Record<string, RigidFrame> = {};
  for (const b of bones) {
    const f = rig.bones[b];
    if (!f) throw new Error(`character plan: the reference rig has no bone "${b}"`);
    out[b] = { origin: add(ground, rotZ(heading, mul(f.origin, s))), x: rotZ(heading, f.x), y: rotZ(heading, f.y), z: rotZ(heading, f.z) };
  }
  return out;
}

function counts<K extends string>(keys: readonly K[], values: readonly K[]): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  for (const k of keys) {
    const n = values.filter((v) => v === k).length;
    if (n) out[k] = n;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The planner

function makePlanner(E: DetailEngine, mode: 'preview' | 'validation'): CharacterPlanner {
  const engine = `${E.manifest.id}@${E.manifest.version}`;
  let defaultRig: ReferenceRig | undefined;
  const referenceRig = (): ReferenceRig => (defaultRig ??= loadReferenceRig(E));

  /** Every bone a proxy of the engine is placed on (head, body, hair of each style, worn items). */
  const proxyBones = (items: readonly WornItem[], hair: HairStyle | null): string[] => {
    const ps = [...E.HEAD_PROXIES, ...E.BODY_PROXIES, ...(hair ? E.hairProxies(hair) : []), ...E.itemProxies(items)];
    const s = new Set<string>(['head', 'eye.L', 'eye.R', 'jaw']);
    for (const p of ps) {
      s.add(p.bone);
      if (p.facingBone) s.add(p.facingBone);
      if (p.fallback) s.add(p.fallback.bone);
    }
    for (const b of ['spine01', 'spine02']) s.add(b);
    return [...s].sort();
  };

  const castCoverage = (def: CharacterDef, renderer: Renderer): CastCoverage => {
    const style = LIBRARY_HAIR_STYLE[def.hair.style];
    if (!style) throw new Error(`character plan: ${def.id}: no engine hair style for the library style "${def.hair.style}"`);
    const hair = { library: def.hair.style, style };
    if (renderer === 'cycles') {
      if (!def.cinematic) throw new Error(`character plan: ${def.id} has no cinematic build: Cycles cannot draw it`);
      if (def.cinematic.system !== 'sealed-suit') throw new Error(`character plan: ${def.id}: costume system "${def.cinematic.system}" has no coverage table`);
      return {
        renderer,
        character: def.id,
        source: 'sealed-suit',
        items: SEALED_SUIT_COVERAGE.map((i) => structuredClone(i)),
        hair,
        notes: [`sealed suit (${def.cinematic.preset}, ${def.cinematic.helmet} helmet): the library hair (${def.hair.style}) is planned inside the helmet; Cycles draws no head or hair`],
      };
    }
    const o = def.outfit;
    const items: WornItem[] = [
      { id: `outfit:${o.base}`, kind: 'garment', covers: [...OUTFIT_COVERAGE[o.base]] },
      { id: 'outfit:boots', kind: 'boots' },
    ];
    const notes: string[] = [];
    if (o.gloves) items.push({ id: 'outfit:gloves', kind: 'gloves' });
    if (o.gear.includes('glasses')) items.push({ id: 'gear:glasses', kind: 'glasses' });
    const headgear = E.legacyHeadgearItems(o.headgear, o.visor);
    items.push(...headgear);
    for (const g of o.gear) if (g !== 'glasses') notes.push(`gear ${g}: not modelled as coverage`);
    if (o.headgear === 'headset') notes.push('headgear headset: not modelled as coverage (the builder covers neither hair nor face)');
    const builder = E.legacyFlags(E.combineCoverage(headgear));
    return { renderer, character: def.id, source: 'library-outfit', items, hair, builder, notes };
  };

  const hairDrawn = (cov: CastCoverage): string => (cov.renderer === 'threejs' && !cov.builder?.coversHair ? RENDERER_PROVIDES.threejs.hair : RENDERER_PROVIDES[cov.renderer].hairCovered);

  const unmetOf = (cov: CastCoverage, simulated: readonly DetailComponent[], state: (c: DetailComponent) => string): Unmet[] => {
    const prov = RENDERER_PROVIDES[cov.renderer];
    const out: Unmet[] = [];
    for (const c of E.DETAIL_COMPONENTS) {
      if (!simulated.includes(c) || prov.simulates.includes(c)) continue;
      const drawnInstead = c === 'hair' ? hairDrawn(cov) : c === 'clothing' ? prov.clothing : 'nothing simulated';
      const what = c === 'hair' ? 'a hair simulation' : c === 'clothing' ? 'a cloth simulation' : 'a simulation';
      out.push({
        component: c,
        need: 'simulation',
        drawnInstead,
        text: `${c} (${state(c)}): the engine's dependency graph draws it from ${what}; ${cov.renderer} draws ${drawnInstead}`,
      });
    }
    return out;
  };

  const staticDependencyPlan = (def: CharacterDef, renderer: Renderer): StaticDependencyPlan => {
    const cov = castCoverage(def, renderer);
    const rig = referenceRig();
    const H = def.height;
    const bones = poseReferenceRig(rig, proxyBones(cov.items, cov.hair.style), [0, 0, 0], 0, H);
    const fov = 40;
    const d = (1.15 * (H / 2)) / Math.tan((fov * Math.PI) / 360);
    const target: V3 = [0, 0, 0.55 * H];
    // four sides (the character faces −Y; its left is +X), the mouth closed and speaking (12°)
    const sides: Array<[string, V3]> = [
      ['front', [0, -d, 0]],
      ['left', [d, 0, 0]],
      ['back', [0, d, 0]],
      ['right', [-d, 0, 0]],
    ];
    const rank = (s: VisibilityState) => E.STATE_PRECEDENCE.indexOf(s);
    const best = new Map<DetailComponent, ComponentVisibility>();
    for (const [, off] of sides)
      for (const jawDeg of [0, 12]) {
        const camera: DetailCamera = { position: add(target, off), target, fovYDeg: fov, width: 1080, height: 1920 };
        for (const v of E.componentVisibility({ camera, bones, items: cov.items, hair: { style: cov.hair.style }, jawDeg })) {
          const b = best.get(v.component);
          if (!b || rank(v.state) > rank(b.state) || (rank(v.state) === rank(b.state) && v.screenPx > b.screenPx)) best.set(v.component, v);
        }
      }
    const vis = E.DETAIL_COMPONENTS.filter((c) => best.has(c)).map((c) => best.get(c)!);
    const plans = E.planDetail(vis);
    const components = plans.map((p) => {
      const v = best.get(p.component)!;
      return { component: p.component, state: v.state, enclosed: v.enclosed === true, class: p.class, simulate: p.simulate, collision: p.collision };
    });
    const needed = components.filter((c) => c.simulate).map((c) => c.component);
    const hidden = components.filter((c) => c.class === 'hidden-simulation-relevant').map((c) => c.component);
    return {
      schema: CHARACTER_DEPENDENCIES_SCHEMA,
      character: def.id,
      renderer,
      engine,
      views: 'the most visible state of each component over eight views of the rest pose: front, left, back and right at full-body distance, the mouth closed and at 12°',
      coverage: cov,
      components,
      simulation: { needed, hidden },
      provides: RENDERER_PROVIDES[renderer],
      unmet: unmetOf(cov, needed, (c) => best.get(c)!.state),
    };
  };

  /** Head, chest and feet of a posed rig in engine coordinates (the points crossCheck compares). */
  const checkPoints = (bones: Readonly<Record<string, RigidFrame>>, rig: ReferenceRig, ground: V3, heading: number, height: number): Record<'head' | 'chest' | 'feet', V3> => {
    const s = height / rig.stature;
    const scalp = E.HEAD_PROXIES.find((p) => p.component === 'scalp' && p.part === 'scalp')!;
    const head = E.toWorld(bones.head, mul(scalp.center, E.headScaleFromBones(bones)));
    const a = rig.bones.spine02.origin;
    const b = rig.bones.spine01.origin;
    const z = CHEST_HEIGHT_SHARE * rig.stature;
    const t = (z - a[2]) / (b[2] - a[2]);
    const chestRest: V3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, z];
    const chest = add(ground, rotZ(heading, mul(chestRest, s)));
    return { head, chest, feet: [...ground] as V3 };
  };

  const ndc = (camera: DetailCamera, p: V3): PointNdc => {
    const basis = E.cameraBasis(camera);
    const v = sub(p, basis.position);
    const depth = dot(v, basis.forward);
    if (depth <= CROSS_CHECK_RULE.nearDepth) return { x: 0, y: 0, front: false };
    return { x: r6(dot(v, basis.right) / (depth * basis.tanH)), y: r6(dot(v, basis.up) / (depth * basis.tanV)), front: true };
  };

  const summarize = (
    plans: ReadonlyArray<readonly ComponentPlan[]>,
    visibility: ReadonlyArray<readonly ComponentVisibility[]>,
    components: readonly DetailComponent[],
    lod?: EngineShotPlan['lod'],
  ): ComponentSummary[] =>
    components.map((c) => {
      const vs = visibility.map((fr) => fr.find((v) => v.component === c)!);
      const ps = plans.map((fr) => fr.find((p) => p.component === c)!);
      const sched = lod?.[c];
      return {
        component: c,
        states: counts(
          E.VISIBILITY_STATES,
          vs.map((v) => v.state),
        ),
        enclosedFrames: vs.filter((v) => v.enclosed === true).length,
        levels: counts(E.LOD_LEVELS, sched ? sched.map((l) => l.level) : ps.map((p) => p.render)),
        classes: counts(
          E.DETAIL_CLASSES,
          ps.map((p) => p.class),
        ),
        simulatedFrames: ps.filter((p) => p.simulate).length,
        ...(sched ? { transitions: E.lodTransitions(sched).changes } : {}),
      };
    });

  const shotPlanFromContract = (contract: ContractShot, cast: string, opts: ContractPlanOptions = {}): ShotCharacterPlan => {
    const ch = contract.characters.find((c) => c.cast === cast);
    if (!ch) throw new Error(`character plan: ${contract.shot} has no cast member "${cast}" in its scene contract`);
    const def = opts.def ?? LIBRARY[ch.characterId];
    if (!def) throw new Error(`character plan: ${contract.shot}/${cast}: unknown library character "${ch.characterId}"`);
    const cov = castCoverage(def, 'cycles');
    const rig = opts.rig ?? referenceRig();
    const n = contract.frames;
    const track = contractRootTrack(ch);
    if (contract.samples.length !== n || track.length !== n)
      throw new Error(`character plan: ${contract.shot}: ${contract.samples.length} camera samples and ${track.length} track samples for ${n} frames`);
    const boneNames = proxyBones(cov.items, cov.hair.style);
    const cameras: DetailCamera[] = [];
    const bones: Array<Record<string, RigidFrame>> = [];
    const points: PlanPoints[] = [];
    let maxRoll = 0;
    for (let f = 0; f < n; f++) {
      const s = contract.samples[f];
      const t = track[f];
      if (s.frame !== f || t.frame !== f) throw new Error(`character plan: ${contract.shot}: samples out of order at frame ${f}`);
      const pos = toDetail(s.camera.position);
      const forward = toDetail(qRotate(s.camera.quaternion, [0, 0, -1]));
      const camera: DetailCamera = { position: pos, target: add(pos, forward), fovYDeg: s.camera.fovDeg, width: contract.width, height: contract.height };
      // the engine's camera has no roll; how far the contract's camera is rolled from it is recorded
      const up = toDetail(qRotate(s.camera.quaternion, [0, 1, 0]));
      const basis = E.cameraBasis(camera);
      maxRoll = Math.max(maxRoll, (Math.acos(clamp(dot(norm(up), basis.up), -1, 1)) * 180) / Math.PI);
      const ground = toDetail(t.position);
      const posed = poseReferenceRig(rig, boneNames, ground, t.heading, ch.height);
      cameras.push(camera);
      bones.push(posed);
      const p = checkPoints(posed, rig, ground, t.heading, ch.height);
      points.push({ frame: f, head: ndc(camera, p.head), chest: ndc(camera, p.chest), feet: ndc(camera, p.feet) });
    }
    const shot: DetailShot = { id: `${contract.shot}/${cast}`, frames: n, fps: contract.fps, camera: cameras, bones, items: cov.items, hair: { style: cov.hair.style } };
    const plan = E.planShot(shot, opts.cache ?? new E.DetailCache());
    const digest = hashOf('stable-strict', E.planDigest(plan));
    const inputKey = hashOf('stable-strict', { engine, contract: E.manifest.contract, shot });
    const st = plan.stats;
    const simulated = plan.components.filter((c) => plan.plans.some((fr) => fr.find((p) => p.component === c)?.simulate));
    const record: ShotPlanRecord = {
      schema: CHARACTER_PLAN_SCHEMA,
      ...(contract.project ? { project: contract.project } : {}),
      shot: contract.shot,
      cast,
      character: def.id,
      renderer: 'cycles',
      basis: 'scene-contract',
      pose: 'standing-proxy',
      mode,
      feedsRenderer: false,
      engine,
      contract: E.manifest.contract,
      frames: { count: n },
      coverage: cov,
      assumptions: [
        `body: the reference rig (${REFERENCE_RIG.body}) standing at the character's root track, scaled to ${ch.height} m; a seated, crouching or leaning character is lower on screen than planned`,
        'occlusion: the set and the other characters are not modelled',
        `camera: the engine's camera has no roll; the contract's camera is rolled up to ${r6(maxRoll)}° from it`,
        'mouth: closed (a sealed suit shows no mouth)',
      ],
      components: summarize(plan.plans, plan.visibility, plan.components, plan.lod),
      lod: st.lod,
      work: { planCost: r6(st.plan.cost), fullDetailCost: r6(st.fullDetail.cost), costShare: r6(st.workAvoided.costShare) },
      unmet: unmetOf(cov, simulated, (c) => `simulated on ${plan.plans.filter((fr) => fr.find((p) => p.component === c)?.simulate).length} of ${n} frames`),
      inputKey,
      digest,
    };
    return { record, plan, points };
  };

  const shotPlanFromSamples = (framing: readonly FramingSample[], cast: string, size: FrameSize, opts: SamplesPlanOptions): ShotCharacterPlan => {
    if (!(opts.fovYDeg > 0 && opts.fovYDeg < 180)) throw new Error(`character plan: ${opts.shot}: field of view ${opts.fovYDeg} (degrees, 0..180)`);
    const def = opts.def;
    const cov = castCoverage(def, 'threejs');
    const rig = opts.rig ?? referenceRig();
    const H = def.height;
    const boneNames = proxyBones(cov.items, cov.hair.style);
    // the character stands at the origin facing −Y (towards the camera): the facing is not in the samples
    const bones = poseReferenceRig(rig, boneNames, [0, 0, 0], 0, H);
    const pts = checkPoints(bones, rig, [0, 0, 0], 0, H);
    const tanV = Math.tan((opts.fovYDeg * Math.PI) / 360);
    const tanH = tanV * (size.width / size.height);
    const zh = pts.head[2];
    const sampled: number[] = [];
    const unfitted: number[] = [];
    const plans: ComponentPlan[][] = [];
    const visibility: ComponentVisibility[][] = [];
    const points: PlanPoints[] = [];
    const inputs: unknown[] = [];
    for (const s of framing) {
      const v = s.views.find((x) => x.cast === cast);
      if (!v) continue;
      let camera: DetailCamera;
      const occluders: Occluder[] = [];
      if (!v.head && !v.chest && !v.feet) {
        // not in frame: a camera looking away from the character
        camera = { position: [0, -3, 0.5 * H], target: [0, -4, 0.5 * H], fovYDeg: opts.fovYDeg, width: size.width, height: size.height };
      } else {
        // a level camera looking along +Y (at the character's face) that puts the plan's head point at the runtime's
        // head position and the head-to-feet height at the runtime's: the head at depth d, the feet (the root, on the
        // floor at y = 0) δ further away; solving both projections for d gives d = (zh + (hy − 2h)·δ·tanV) / (2h·tanV).
        // In frame without a head position or a positive height, or with a solution that puts the head or the feet
        // at or behind the camera, no such camera exists: the sample is listed as unfitted, never planned as unseen.
        const delta = -pts.head[1];
        const [hx, hy] = v.headNdc ?? [Number.NaN, Number.NaN];
        const d = (zh + (hy - 2 * v.height) * delta * tanV) / (2 * v.height * tanV);
        if (!v.headNdc || !(v.height > 0) || !(d > CROSS_CHECK_RULE.nearDepth && d + delta > CROSS_CHECK_RULE.nearDepth)) {
          unfitted.push(s.frame);
          continue;
        }
        const cy = pts.head[1] - d;
        const zc = zh - hy * d * tanV;
        const xc = pts.head[0] - hx * d * tanH;
        camera = { position: [xc, cy, zc], target: [xc, cy + 1, zc], fovYDeg: opts.fovYDeg, width: size.width, height: size.height };
        if (v.headOccluded) {
          // the runtime saw something on the line of sight to the head: an opaque sphere close to it stands in
          const toHead = sub(pts.head, camera.position);
          const scalp = E.HEAD_PROXIES.find((p) => p.component === 'scalp' && p.part === 'scalp')!;
          const r = scalp.radius * E.headScaleFromBones(bones) * 1.6;
          occluders.push({ id: 'runtime:head-occluded', center: add(camera.position, mul(toHead, Math.max(0.5, 1 - (3 * r) / len(toHead)))), radius: r, transmission: 0 });
        }
      }
      sampled.push(s.frame);
      const input = { camera, bones, items: cov.items, hair: { style: cov.hair.style }, occluders, jawDeg: 0 };
      inputs.push({ frame: s.frame, camera, occluders });
      const vis = E.componentVisibility(input);
      visibility.push(vis);
      plans.push(E.planDetail(vis));
      points.push({ frame: s.frame, head: ndc(camera, pts.head), chest: ndc(camera, pts.chest), feet: ndc(camera, pts.feet) });
    }
    const components = E.DETAIL_COMPONENTS.filter((c) => visibility.some((fr) => fr.some((v) => v.component === c)));
    const simulated = components.filter((c) => plans.some((fr) => fr.find((p) => p.component === c)?.simulate));
    const digest = hashOf('stable-strict', { components, visibility, plans });
    const inputKey = hashOf('stable-strict', { engine, contract: E.manifest.contract, bones, coverage: cov.items, hair: cov.hair.style, samples: inputs, unfitted });
    const record: ShotPlanRecord = {
      schema: CHARACTER_PLAN_SCHEMA,
      ...(opts.project ? { project: opts.project } : {}),
      shot: opts.shot,
      cast,
      character: def.id,
      renderer: 'threejs',
      basis: 'sampled-runtime',
      pose: 'facing-camera-proxy',
      mode,
      feedsRenderer: false,
      engine,
      contract: E.manifest.contract,
      frames: { count: sampled.length, sampled, unfitted },
      coverage: cov,
      assumptions: [
        `camera: a level camera rebuilt from each sample's projected height and head position (vertical field of view ${r6(opts.fovYDeg)}°); a sample in which the runtime saw the character but no such camera exists (no head position, no positive height, the head or feet at or behind the camera) is not planned (frames.unfitted)`,
        `body: the reference rig (${REFERENCE_RIG.body}) standing and facing the camera, scaled to ${H} m: the facing is not in the samples, so the face is planned seen (the most demanding case)`,
        'occlusion: only what the runtime reported (head occluded), as an opaque sphere before the head',
        'levels: per sample from the screen size, without the whole-shot schedule (the samples are not every frame)',
        'mouth: closed',
      ],
      components: summarize(plans, visibility, components),
      lod: null,
      work: null,
      unmet: unmetOf(cov, simulated, (c) => `simulated in ${plans.filter((fr) => fr.find((p) => p.component === c)?.simulate).length} of ${sampled.length} samples`),
      inputKey,
      digest,
    };
    return { record, points };
  };

  const crossCheck = (plan: ShotCharacterPlan, framing: readonly FramingSample[]): CrossCheck => {
    const R = CROSS_CHECK_RULE;
    const cast = plan.record.cast;
    const samples: CrossCheck['samples'] = [];
    const unplanned: number[] = [];
    let compared = 0;
    let agreed = 0;
    let ambiguous = 0;
    let hCompared = 0;
    let hWithin = 0;
    let worst: number | null = null;
    let maxOffset: number | null = null;
    for (const s of framing) {
      const v = s.views.find((x) => x.cast === cast);
      const p = plan.points.find((x) => x.frame === s.frame);
      if (!v) continue;
      if (!p) {
        unplanned.push(s.frame);
        continue;
      }
      const flags = (['head', 'chest', 'feet'] as const).map((point) => {
        const q = p[point];
        const m = Math.max(Math.abs(q.x), Math.abs(q.y));
        const inFrame = q.front && m <= 1;
        const clear = (q.front && m <= R.inside) || !q.front || m >= R.outside;
        if (clear) compared++;
        else ambiguous++;
        const agree = clear ? inFrame === v[point] : null;
        if (agree) agreed++;
        return { point, plan: inFrame, runtime: v[point], compared: clear, agree, ndc: q.front ? ([q.x, q.y] as [number, number]) : null };
      });
      let hp: number | null = null;
      let ratio: number | null = null;
      let within: boolean | null = null;
      if (p.head.front && p.feet.front && v.height > 0) {
        hp = r6(Math.abs(p.head.y - p.feet.y) / 2);
        ratio = r6(hp / v.height);
        within = Math.abs(ratio - 1) <= R.heightTolerance;
        hCompared++;
        if (within) hWithin++;
        if (worst === null || Math.abs(ratio - 1) > Math.abs(worst - 1)) worst = ratio;
      }
      const hPlan: [number, number] | null = p.head.front ? [p.head.x, p.head.y] : null;
      const hRun: [number, number] | null = v.headNdc && v.head ? [v.headNdc[0], v.headNdc[1]] : null;
      const offset = hPlan && hRun ? r6(Math.hypot(hPlan[0] - hRun[0], hPlan[1] - hRun[1])) : null;
      if (offset !== null) maxOffset = Math.max(maxOffset ?? 0, offset);
      samples.push({ frame: s.frame, flags, height: { plan: hp, runtime: r6(v.height), ratio, within }, head: { plan: hPlan, runtime: hRun, offset } });
    }
    const any = compared + hCompared > 0;
    return {
      shot: plan.record.shot,
      cast,
      basis: plan.record.basis,
      rule: `in-frame flags of head, chest and feet compared where the plan's point is clearly inside (|NDC| ≤ ${R.inside}) or outside (|NDC| ≥ ${R.outside}, or behind the camera); projected head-to-feet height within ± ${R.heightTolerance * 100} %`,
      samples,
      inFrame: { compared, agreed, ambiguous },
      height: { compared: hCompared, within: hWithin, worstRatio: worst },
      unplanned,
      headOffset: maxOffset,
      agrees: any ? agreed === compared && hWithin === hCompared : null,
    };
  };

  return {
    mode,
    feedsRenderer: false,
    engine,
    contract: E.manifest.contract,
    newCache: () => new E.DetailCache(),
    referenceRig,
    castCoverage,
    staticDependencyPlan,
    shotPlanFromContract,
    shotPlanFromSamples,
    crossCheck,
  };
}

/** Read the reference rig (bone names, row-major rest matrices) into rigid frames with the engine's own reader. */
function loadReferenceRig(E: DetailEngine, file = path.join(paths.root, REFERENCE_RIG.file)): ReferenceRig {
  const r = JSON.parse(fs.readFileSync(file, 'utf8')) as { bones: string[]; rest: number[] };
  if (!Array.isArray(r.bones) || !Array.isArray(r.rest) || r.rest.length !== r.bones.length * 16) throw new Error(`character plan: ${file} is not a rig fixture (bones and 16 rest values per bone)`);
  const bones: Record<string, RigidFrame> = {};
  r.bones.forEach((b, i) => (bones[b] = E.frameFromMatrix(r.rest, i * 16)));
  return { source: `${REFERENCE_RIG.file} (${REFERENCE_RIG.body})`, stature: REFERENCE_RIG.stature, bones };
}
