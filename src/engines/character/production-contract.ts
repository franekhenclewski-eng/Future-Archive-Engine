/**
 * Character production contract (`fae.character.production/1`; docs/production/CHARACTER_PIPELINE.md,
 * docs/production/adr/ADR-045-character-production-contract.md).
 *
 * One record per cast member of a production run, made of references to the contracts that already exist: the library
 * definition and its identity hash (characters.ts, identity.ts), the generated body's request and generation report
 * (cast.ts, src/pipeline/body-generation.ts), the look approval (look-approval.ts), the renderer representations
 * (identity assets, the Cycles blockers), the validation-only engines a production does not load. Every section holds
 * ids, hashes, paths and `id@version` strings: never a copy of another contract's data. Nothing here generates,
 * renders or reads a file; src/pipeline/character-production.ts gathers the facts and calls `characterContract`.
 *
 * Pure: imports the character engine and src/core only. Not imported by the render runtime (the bundle is unchanged).
 */
import { hashOf } from '../../core/canonical.js';
import type { GateRecord } from '../../core/generation/artifact.js';
import type { CharacterDef } from './characters.js';
import { LOCOMOTION_LABEL } from './gait/types.js';
import { identityHash } from './identity.js';

export const CHARACTER_PRODUCTION_SCHEMA = 'fae.character.production/1' as const;

/**
 * The bones of the MakeHuman default skeleton that the Blender modules of a production run address by name: the
 * modules a Cycles shot (render_contract.py) and an identity model (identity_asset.py) run, among them
 * src/engines/cycles/blender/{acting,legs,locomotion,pose,grip,costume,secondary}.py (legs.py: the toe bone whose head
 * is the MTP joint). A rig without one of them fails inside
 * Blender, mid-render; `rigIssues` refuses it before anything is built. Derived from the Python sources and held equal
 * to them by tests/character-production-rig.test.ts.
 */
export const PRODUCTION_RIG_BONES: readonly string[] = Object.freeze([
  'clavicle.L',
  'clavicle.R',
  'finger1-1.L',
  'finger1-1.R',
  'finger1-2.L',
  'finger1-2.R',
  'finger1-3.L',
  'finger1-3.R',
  'finger2-1.L',
  'finger2-1.R',
  'finger2-2.L',
  'finger2-2.R',
  'finger2-3.L',
  'finger2-3.R',
  'finger3-1.L',
  'finger3-1.R',
  'finger3-2.L',
  'finger3-2.R',
  'finger3-3.L',
  'finger3-3.R',
  'finger4-1.L',
  'finger4-1.R',
  'finger4-2.L',
  'finger4-2.R',
  'finger4-3.L',
  'finger4-3.R',
  'finger5-1.L',
  'finger5-1.R',
  'finger5-2.L',
  'finger5-2.R',
  'finger5-3.L',
  'finger5-3.R',
  'foot.L',
  'foot.R',
  'head',
  'lowerarm01.L',
  'lowerarm01.R',
  'lowerarm02.L',
  'lowerarm02.R',
  'lowerleg01.L',
  'lowerleg01.R',
  'lowerleg02.L',
  'lowerleg02.R',
  'metacarpal1.L',
  'metacarpal1.R',
  'metacarpal2.L',
  'metacarpal2.R',
  'metacarpal3.L',
  'metacarpal3.R',
  'metacarpal4.L',
  'metacarpal4.R',
  'neck01',
  'neck02',
  'shoulder01.L',
  'shoulder01.R',
  'spine01',
  'spine02',
  'spine03',
  'spine04',
  'spine05',
  'toe3-1.L',
  'toe3-1.R',
  'upperarm01.L',
  'upperarm01.R',
  'upperarm02.L',
  'upperarm02.R',
  'upperleg01.L',
  'upperleg01.R',
  'upperleg02.L',
  'upperleg02.R',
  'wrist.L',
  'wrist.R',
]);

export interface RigIssue {
  code: 'missing-bone';
  bone: string;
}

/** What a rig lacks for the production Blender modules (empty = compatible), sorted by bone name. */
export function rigIssues(bones: Iterable<string>): RigIssue[] {
  const have = new Set(bones);
  return PRODUCTION_RIG_BONES.filter((b) => !have.has(b)).map((bone) => ({ code: 'missing-bone' as const, bone }));
}

/** Hash of the required bone list (recorded with each rig check, so a changed requirement is visible in a record). */
export const rigRequirementHash = (): string => hashOf('stable-strict', PRODUCTION_RIG_BONES, 16);

/**
 * The configuration key of a cast member: what the production renderers draw for it, nothing else. It changes exactly
 * when the drawn definition changes (library entry, cinematic build, generated body request), which is exactly when
 * the character part of `visualShotKey` changes (src/pipeline/cache.ts hashes the same `castCharacter` definition).
 * The renderer-side salts (identity-model asset name, Cycles sources) stay in the shot key and in `renderers`.
 */
export function characterContractKey(drawn: CharacterDef): string {
  return hashOf('stable-strict', { schema: CHARACTER_PRODUCTION_SCHEMA, identity: identityHash(drawn) }, 16);
}

/**
 * Known limitations a contract refers to by id. Sources are tracked documents, and `quote` is the text in the source
 * the statement rests on (tests check that the source holds it). `drawn`: a property of what the production renderers
 * draw today; `upstream`: open in an engine a production does not load.
 */
export const LIMITATIONS = Object.freeze({
  'lod-none': {
    scope: 'drawn',
    source: 'docs/production/CHARACTER_PIPELINE.md',
    statement: 'neither production renderer has a level of detail: every character is drawn at full detail; the Part V planner has no production consumer',
    quote: 'Neither production renderer has a level of detail: every character is drawn at full detail',
  },
  'sealed-suit-only': {
    scope: 'drawn',
    source: 'docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md',
    statement: 'the cinematic build dresses every cast member in the sealed-suit costume (body hidden, helmet on): no uncovered face, no hair',
    quote: "the sealed suit's hood and visor cover the face",
  },
  'appearance-not-drawn': {
    scope: 'drawn',
    source: 'docs/character-system/PRODUCTION_APPEARANCE.md',
    statement: 'generated clothing and hair are not drawn by the production renderers (S3-9): an appearance is refused, never replaced by the costume silently',
    quote: 'The production renderers do not draw generated clothing and hair yet.',
  },
  'procedural-stand-in': {
    scope: 'drawn',
    source: 'docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md',
    statement: 'without an identity model Three.js draws a cinematic cast member procedurally from the library numbers, not its cinematic build or generated body',
    quote: 'otherwise it draws the procedural character',
  },
  H1: {
    scope: 'upstream',
    source: 'docs/production/CHARACTER_CARRYOVER.md',
    statement: 'deformation correctives keep to the motion of the skin (H1) on the three tracks of their rule; not measured on the tracks of motion engine 0.4.0',
    quote: 'H1 passes for the default on the three tracks of its rule.',
  },
  H2: {
    scope: 'upstream',
    source: 'docs/character-detail/CARRYOVER.md',
    statement: 'deformation jumps explained for the measured worst steps only (PARTIAL)',
    quote: '| H2 explained jumps | deformation, Part III–IV | PARTIAL |',
  },
  C10: {
    scope: 'upstream',
    source: 'docs/KNOWN_LIMITATIONS.md',
    statement:
      'most generated bodies do not pass C10 in every pose as they are drawn; with the positions of the deformation engine, which no production uses, 381 of 384 checks pass (every one on the three e2e bodies)',
    quote: "The generator's own C10 verdict is unchanged.",
  },
  C5: {
    scope: 'upstream',
    source: 'docs/KNOWN_LIMITATIONS.md',
    statement: 'garments that the skinning alone carries fail the layer fit (C5); the fitted ones pass it in the reference poses, and no production uses them',
    quote: 'The skinned garments still fail C5; the fitted ones do not reach a film.',
  },
  'motion-running': {
    scope: 'upstream',
    source: 'docs/character-detail/CARRYOVER.md',
    statement: 'the run gait of the motion engine is a validation gait (tested against recorded runners), not the run that productions draw',
    quote: '| running | motion, Part IV | not validated |',
  },
  'motion-grasp': {
    scope: 'upstream',
    source: 'docs/character-detail/CARRYOVER.md',
    statement: 'grasping beyond the reference cup scenario is not built',
    quote: '| grasping beyond the cup | motion, Part IV | not built |',
  },
  'hair-dynamics': {
    scope: 'upstream',
    source: 'docs/character-detail/README.md',
    statement: 'hair and secondary motion of the character-detail engine are approximate dynamics, not a physical hair simulation; several hair motion items are open',
    quote: 'Approximate dynamics, labelled `APPROXIMATION_LABEL` in every result; not a physical hair simulation.',
  },
} as const);
export type LimitationId = keyof typeof LIMITATIONS;

/** A validation-only engine a character depends on upstream, and whether a production consumes it (it does not). */
export interface UpstreamRef {
  engine: string;
  /** `id@version` of the engine and its contract version, from its manifest */
  ref: string;
  contract: string;
  /** name of the engine's production flag */
  flag: string;
  consumed: boolean;
  limitations: readonly LimitationId[];
}

/** One refusal: which cast member, which field, why, and what to do. */
export interface CharacterRefusal {
  cast: string;
  field: 'cast[].character' | 'cast[].body' | 'cast[].appearance' | 'rig';
  reason: string;
  remedy: string;
}

export type Representation = 'procedural' | 'identity-model' | 'cinematic-build';

export interface Substitution {
  kind: 'procedural-stand-in' | 'backend-fallback';
  cast: string;
  shots: readonly string[];
  requested: string;
  used: string;
  reason: string;
}

export type ContractState = 'ready' | 'needs-generation' | 'refused';

export interface CharacterProductionContract {
  schema: typeof CHARACTER_PRODUCTION_SCHEMA;
  identity: { cast: string; character: string; identityHash: string; library: string };
  body: {
    threejs: 'procedural-library';
    cinematic: 'none' | 'makehuman-macro' | 'generated';
    /** `unreadable`: the spec, or what the generator left (report.json), cannot be read; the request only when the spec can */
    generated?: { spec: string; requestHash?: string; generator?: string; state: 'ready' | 'to-generate' | 'unreadable'; geometryHash?: string; artifact?: string };
  };
  rig: {
    threejs: 'procedural-runtime-rig';
    cinematic?: {
      source: string;
      sourceHash?: string;
      required: number;
      requirement: string;
      check: 'pass' | 'fail' | 'not-checked' | 'not-needed';
      reason?: string;
      issues: readonly RigIssue[];
    };
  };
  /** `upstream`: `id@version` of the validation-only engines behind the section (the record lists them once, in full) */
  animation: { clips: readonly string[]; cyclesBlockers: Readonly<Record<string, readonly string[]>>; upstream: readonly string[] };
  deformation: { skinning: 'renderer-native'; correctives: 'none'; upstream: readonly string[] };
  appearance: {
    costume: { threejs: string; cycles?: string };
    file?: string;
    lookApprovalKey?: string;
    approval: 'n/a' | 'none' | 'stale' | 'approved' | 'unreadable';
    drawn: boolean;
    flag: 'PRODUCTION_RENDERERS_DRAW_APPEARANCE';
  };
  hair: { threejs: string; cycles?: 'covered by the sealed-suit helmet'; dynamics: 'none'; upstream: readonly string[] };
  equipment: { headgear: string; gear: readonly string[]; helmet?: string; held: readonly string[] };
  visibility: { lod: 'none'; plan: 'off'; limitation: 'lod-none' };
  /** `footContact`: the locomotion that holds the feet (docs/FOOT_CONTACT.md) */
  collision: { footContact: typeof LOCOMOTION_LABEL; interactions: readonly string[]; upstream: readonly string[] };
  renderers: {
    threejs: { representation: 'procedural' | 'identity-model'; model?: string; modelReady?: boolean };
    cycles: { supported: boolean; reason?: string; identityAsset?: string; assetReady?: boolean };
  };
  usedBy: ReadonlyArray<{ shot: string; backend: 'threejs' | 'cycles'; representation: Representation; fallback?: string }>;
  substitutions: readonly Substitution[];
  limitations: ReadonlyArray<{ id: LimitationId; scope: 'drawn' | 'upstream'; source: string }>;
  validation: { state: ContractState; gates: readonly GateRecord[]; issues: readonly CharacterRefusal[] };
  key: string;
}

/** Facts about one cast member, gathered by the pipeline (src/pipeline/character-production.ts). */
export interface ContractInputs {
  cast: string;
  /** library definition (`characters[cast.character]`) and the drawn one (`castCharacter`: with the generated body) */
  library: CharacterDef;
  drawn: CharacterDef;
  /** `character@<engine version>` */
  libraryRef: string;
  generated?: NonNullable<CharacterProductionContract['body']['generated']>;
  gates: readonly GateRecord[];
  rig?: NonNullable<CharacterProductionContract['rig']['cinematic']>;
  clips: readonly string[];
  cyclesBlockers: Readonly<Record<string, readonly string[]>>;
  appearance: Pick<CharacterProductionContract['appearance'], 'file' | 'lookApprovalKey' | 'approval'>;
  drawAppearance: boolean;
  /** props held in the run's shots (`holding`, without `none`) */
  held: readonly string[];
  /** grip contracts (`tablet-grip:read@1.0.0`) and the kinematic interactions of the run's actions (`kinematic:press`) */
  interactions: readonly string[];
  /** the validation-only engines behind each section */
  upstream: { animation: readonly UpstreamRef[]; deformation: readonly UpstreamRef[]; hair: readonly UpstreamRef[]; collision: readonly UpstreamRef[] };
  renderers: CharacterProductionContract['renderers'];
  usedBy: CharacterProductionContract['usedBy'];
  substitutions: readonly Substitution[];
  issues: readonly CharacterRefusal[];
}

/** Assemble one contract from its facts (pure; the state follows from the issues and the generated body). */
export function characterContract(i: ContractInputs): CharacterProductionContract {
  const cin = i.library.cinematic;
  const lims = new Set<LimitationId>(['lod-none']);
  if (cin) lims.add('sealed-suit-only');
  if (i.appearance.file) lims.add('appearance-not-drawn');
  if (i.substitutions.some((s) => s.kind === 'procedural-stand-in')) lims.add('procedural-stand-in');
  for (const u of Object.values(i.upstream).flat()) for (const l of u.limitations) lims.add(l);
  const refs = (us: readonly UpstreamRef[]) => us.map((u) => u.ref);
  const state: ContractState = i.issues.length ? 'refused' : i.generated && i.generated.state !== 'ready' ? 'needs-generation' : 'ready';
  return {
    schema: CHARACTER_PRODUCTION_SCHEMA,
    identity: { cast: i.cast, character: i.library.id, identityHash: identityHash(i.drawn), library: i.libraryRef },
    body: { threejs: 'procedural-library', cinematic: !cin ? 'none' : i.generated ? 'generated' : 'makehuman-macro', ...(i.generated ? { generated: i.generated } : {}) },
    rig: { threejs: 'procedural-runtime-rig', ...(i.rig ? { cinematic: i.rig } : {}) },
    animation: { clips: i.clips, cyclesBlockers: i.cyclesBlockers, upstream: refs(i.upstream.animation) },
    deformation: { skinning: 'renderer-native', correctives: 'none', upstream: refs(i.upstream.deformation) },
    appearance: {
      costume: { threejs: `library-outfit:${i.library.outfit.base}`, ...(cin ? { cycles: `${cin.system}@${cin.systemVersion}:${cin.preset}` } : {}) },
      ...(i.appearance.file ? { file: i.appearance.file } : {}),
      ...(i.appearance.lookApprovalKey ? { lookApprovalKey: i.appearance.lookApprovalKey } : {}),
      approval: i.appearance.approval,
      drawn: !!i.appearance.file && i.drawAppearance,
      flag: 'PRODUCTION_RENDERERS_DRAW_APPEARANCE',
    },
    hair: {
      threejs: i.library.outfit.headgear === 'none' ? `procedural:${i.library.hair.style}` : `procedural:${i.library.hair.style} under ${i.library.outfit.headgear}`,
      ...(cin ? { cycles: 'covered by the sealed-suit helmet' as const } : {}),
      dynamics: 'none',
      upstream: refs(i.upstream.hair),
    },
    equipment: { headgear: i.library.outfit.headgear, gear: [...i.library.outfit.gear], ...(cin ? { helmet: cin.helmet } : {}), held: i.held },
    visibility: { lod: 'none', plan: 'off', limitation: 'lod-none' },
    collision: { footContact: LOCOMOTION_LABEL, interactions: i.interactions, upstream: refs(i.upstream.collision) },
    renderers: i.renderers,
    usedBy: i.usedBy,
    substitutions: i.substitutions,
    limitations: [...lims].sort().map((id) => ({ id, scope: LIMITATIONS[id].scope, source: LIMITATIONS[id].source })),
    validation: { state, gates: i.gates, issues: i.issues },
    key: characterContractKey(i.drawn),
  };
}
