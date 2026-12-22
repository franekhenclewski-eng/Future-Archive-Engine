/**
 * Unified character preparation (brief §3.2; docs/production/CHARACTER_PIPELINE.md,
 * docs/production/adr/ADR-045-character-production-contract.md): every cast member of a run resolved into one
 * character production contract (`fae.character.production/1`, src/engines/character/production-contract.ts).
 *
 *  - `inspectCharacters` reads only: what exists on disk, what would be generated, what is refused, what each renderer
 *    would draw and what it would stand in for. Nothing is generated, built or written.
 *  - `prepareCharacters` refuses what the validator and the rig check refuse, and a cinematic body that would be drawn on a
 *    foot that was not measured on its current build (`footRefusal`), then does what the render stage did
 *    before it called it, with the same functions in the same order (`ensureGeneratedBodies` when the cast has a
 *    generated body, `prepareIdentityModels` when a shot of the run is drawn by a backend that draws the shared models:
 *    Three.js), and returns the contracts with the `models` the render stage passes on. It re-implements none of them.
 *
 * Wired (Stage III Part VI, global stage 4): the render stage makes one `prepareCharacters` call instead of the two
 * calls, takes the `models` it returns and writes the record to the run's `characters.json`; preflight inspects the
 * cast (`characters.contract`) and QC reports the record (`character-contract`, src/pipeline/character-qc.ts).
 * Production code here loads no validation-only engine: `UPSTREAM_ENGINES` reads their manifests through the engine
 * registry, as src/pipeline/engines.ts does.
 *
 * Every refusal names the cast member, the spec field, the reason (the existing function's own words) and a remedy, and
 * `prepareCharacters` throws them together as one `CharacterPreparationError` (a `PermanentError`: retrying cannot fix
 * a spec). A substitution (a cinematic cast member drawn procedurally, a Cycles shot drawn by Three.js) is never silent:
 * it is in the contract and the record with its reason.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import { paths } from '../core/paths.js';
import type { GateRecord } from '../core/generation/artifact.js';
import { Logger } from '../core/logger.js';
import { PROTECTED_PRODUCTIONS } from '../core/delivery.js';
import { locomotionLabel, locomotionModeFor } from '../core/locomotion-pin.js';
import { cinematicIdentitiesEnabled, cyclesEnabled, loadRenderConfig, type RenderBackendName } from '../core/config.js';
import {
  PRODUCTION_RENDERERS_DRAW_APPEARANCE,
  PRODUCTION_RIG_BONES,
  TABLET_GRIPS,
  castAppearanceIssues,
  castBodyIssues,
  castCharacter,
  characterContract,
  characters,
  cinematicFootSource,
  generatedBodyRef,
  loadLookApprovals,
  lookApprovalKey,
  manifest as characterManifest,
  readAppearanceFile,
  rigIssues,
  rigRequirementHash,
  type CharacterDef,
  type CharacterProductionContract,
  type CharacterRefusal,
  type GeneratedBodyRef,
  type LimitationId,
  type LookApprovals,
  type Substitution,
  type UpstreamRef,
} from '../engines/character/index.js';
import { cyclesBlockers, identityAsset, identityAssetReady } from '../engines/cycles/index.js';
import { ensureGeneratedBodies, inspectGeneratedBody, refusingGates, type GeneratedBodyInspection } from './generated-bodies.js';
import { prepareIdentityModels } from './identity-models.js';
import { cyclesCandidates } from './backends.js';
import { PermanentError } from './cache.js';
import { makehumanRoot } from './makehuman.js';
import { ENGINES } from './engines.js';
import { runModeActivation, type EngineManifest } from '../core/engine.js';

export const CHARACTER_PREPARATION_SCHEMA = 'fae.character.preparation/1' as const;

type CastMember = ProductionSpec['cast'][number];

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

/** The open limitations the contract refers to for each validation-only engine a character depends on (by engine id). */
export const UPSTREAM_LIMITATIONS: Readonly<Record<string, readonly LimitationId[]>> = deepFreeze({
  deformation: ['H1', 'H2', 'C10'],
  motion: ['motion-running', 'motion-grasp'],
  physics: ['C5'],
  'character-detail': ['hair-dynamics'],
});

/**
 * The name of a run-mode engine's production flag, from its run-mode variable (ADR-048): `FAE_GARMENT_PHYSICS` →
 * `PRODUCTION_STAGES_USE_GARMENT_PHYSICS`. Each engine's `modes.ts` exports the flag under that name, with the value of
 * its manifest's `activation.production` (tests/character-production.test.ts holds both).
 */
export const productionFlagOf = (env: string): string => `PRODUCTION_STAGES_USE_${env.replace(/^FAE_/, '')}`;

/**
 * The validation-only engines a character depends on upstream, derived from the engine registry: every engine whose
 * manifest is switched by a run mode (`activation.switch: 'run-mode'`, ADR-048), in the registry's order, with its
 * version and contract, its production flag's name, `consumed` equal to the manifest's `activation.production` and the
 * limitations of `UPSTREAM_LIMITATIONS` (none for an engine it does not name; the test requires an entry for each).
 */
export function upstreamEngines(manifests: readonly EngineManifest[] = ENGINES): UpstreamRef[] {
  return manifests
    .filter((m) => m.activation?.switch === 'run-mode')
    .map((m) => {
      const a = runModeActivation(m);
      return { engine: m.id, ref: `${m.id}@${m.version}`, contract: m.contract, flag: productionFlagOf(a.env), consumed: a.production, limitations: [...(UPSTREAM_LIMITATIONS[m.id] ?? [])] };
    });
}

/**
 * The validation-only engines a character depends on upstream, which a production run does not load: the registry's
 * run-mode engines (`upstreamEngines()`), read once and deep-frozen.
 */
export const UPSTREAM_ENGINES: readonly UpstreamRef[] = deepFreeze(upstreamEngines());
const upstreamOf = (id: string) => UPSTREAM_ENGINES.filter((u) => u.engine === id);

/** The skeleton both the macro build (mh.py) and the body generator (body_gen.py) build from. */
export const RIG_SOURCE_NAME = 'makehuman:default.mhskel';

export interface RigSource {
  state: 'found' | 'missing' | 'unreadable';
  bones?: readonly string[];
  /** sha256 (16 hex) of the skeleton file */
  hash?: string;
  error?: string;
}

/** Read the MakeHuman default skeleton's bone names (FAE_MAKEHUMAN_DIR or assets/cache/makehuman). Reads only. */
export function readRigSource(dir: string = makehumanRoot()): RigSource {
  const file = path.join(dir, 'default.mhskel');
  if (!fs.existsSync(file)) return { state: 'missing' };
  try {
    const bytes = fs.readFileSync(file);
    const bones = Object.keys((JSON.parse(bytes.toString('utf8')) as { bones?: Record<string, unknown> }).bones ?? {});
    return { state: 'found', bones, hash: crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16) };
  } catch (e) {
    return { state: 'unreadable', error: (e as Error).message.split('\n')[0] };
  }
}

export interface ShotBackendChoice {
  /** the backend's name (the render stage hands its plan over as it is, whatever backends the registry holds) */
  backend: RenderBackendName;
  fallback?: string;
}

export interface CharacterPreparationOptions {
  /** run quality (recorded) */
  quality?: string;
  /** the run's backend plan (`planBackends`); without it, the shots that ask for Cycles and may have it (no Blender probe) */
  backends?: { shots: Record<string, ShotBackendChoice> };
  /** the shots of the run (`--shot`); every shot when absent */
  only?: readonly string[];
  /**
   * whether a shot's backend draws the shared identity models (the render stage passes its registry's `models`); default:
   * the shot is drawn by Three.js. The identity models are prepared when a shot of the run is.
   */
  drawsModels?: (shot: string) => boolean;
  log?: Logger;
  env?: NodeJS.ProcessEnv;
  /** look approvals (config/characters/look-approvals.json when absent) */
  approvals?: LookApprovals;
  /** the run's abort signal: it stops the Blender that generates a body or builds a model, and its reason is thrown */
  signal?: AbortSignal;
}

export interface PreparationRecord {
  schema: typeof CHARACTER_PREPARATION_SCHEMA;
  project: string;
  mode: 'inspect' | 'prepare';
  quality?: string;
  /** `plan`: the backend plan given; `candidates`: derived from the spec and the switches, Blender not probed */
  backends: 'plan' | 'candidates';
  shots: readonly string[];
  rig: { source: string; state: RigSource['state']; hash?: string; requirement: string; required: number };
  upstream: readonly UpstreamRef[];
  contracts: readonly CharacterProductionContract[];
  substitutions: readonly Substitution[];
  models: Readonly<Record<string, string>>;
  /** every refusal, including cast members no contract could be made for (an unknown library character) */
  refusals: readonly CharacterRefusal[];
}

export interface CharacterPreparation {
  contracts: readonly CharacterProductionContract[];
  /** cast id → identity asset name, as `prepareIdentityModels` returns them (the render stage passes them to `shotModels`) */
  models: Readonly<Record<string, string>>;
  substitutions: readonly Substitution[];
  record: PreparationRecord;
}

/** Every refusal of a preparation, thrown together; retrying cannot fix a spec. */
export class CharacterPreparationError extends PermanentError {
  constructor(
    readonly project: string,
    readonly refusals: readonly CharacterRefusal[],
  ) {
    super(
      `character preparation refused for ${project} (${refusals.length} problem${refusals.length === 1 ? '' : 's'}):\n` +
        refusals.map((r) => `  - cast "${r.cast}" ${r.field}: ${r.reason}. Remedy: ${r.remedy}`).join('\n'),
    );
    this.name = 'CharacterPreparationError';
  }
}

/** The remedy for a refusal, by field and by the reason the refusing function gave. */
const REMEDIES: Record<CharacterRefusal['field'], Array<[RegExp, string]>> = {
  'cast[].character': [
    [/^the foot of /, 'npm run fae -- characters measure (needs Blender), then commit src/engines/character/measurements.json'],
    [/./, 'cast a character of the library (src/engines/character/characters.ts)'],
  ],
  'cast[].body': [
    [/^the foot of /, 'start the run again: it measures the body on the current build'],
    [/is a protected production/, 'remove cast[].body: ARCHIVE 001–003 keep the bodies they were approved with (a generated body belongs in a new production or a testbed)'],
    [/has no cinematic build/, 'cast a library character that has a cinematic build (src/engines/character/characters.ts), or remove cast[].body'],
    [/^stature /, "use a character spec whose stature equals the library character's height within 5 mm, or cast a library character of that height"],
    [/fails C[14]/, 'change the character spec until its body passes C1 and C4 (npx tsx src/cli/character.ts generate <spec> reports the gates)'],
    [/^the generation report in .* cannot be read/, 'delete that directory, so that the next run generates the body again'],
    [/./, 'fix cast[].body: it must name a readable character spec (config/characters/…)'],
  ],
  'cast[].appearance': [
    [/is a protected production/, 'remove cast[].appearance: ARCHIVE 001–003 keep the costumes they were approved with'],
    [/name one in cast\[\]\.body/, 'name a generated body in cast[].body, or remove cast[].appearance'],
    [/look not approved/, 'the owner reviews the sheets and records an approval in config/characters/look-approvals.json (an agent never writes one); until then remove cast[].appearance'],
    [/do not draw generated clothing and hair/, 'remove cast[].appearance until the production renderers draw generated clothing and hair (S3-9, docs/character-system/PRODUCTION_APPEARANCE.md)'],
    [/./, 'fix cast[].appearance: it must name a readable appearance file whose items are in the appearance catalogue'],
  ],
  rig: [
    [/cannot be read/, 'restore the MakeHuman default skeleton (scripts/fetch-makehuman.sh, or FAE_MAKEHUMAN_DIR pointing at a complete copy)'],
    [/./, 'restore the MakeHuman default skeleton (scripts/fetch-makehuman.sh, or FAE_MAKEHUMAN_DIR pointing at a complete copy): the Blender modules address these bones by name'],
  ],
};

function refusal(cast: string, field: CharacterRefusal['field'], reason: string): CharacterRefusal {
  return { cast, field, reason, remedy: REMEDIES[field].find(([re]) => re.test(reason))![1] };
}

/** The refusals of the existing cast checks for one member, without the `cast "x" body "y": ` prefix they carry. */
function castRefusals(spec: ProductionSpec, m: CastMember, approvals: LookApprovals): CharacterRefusal[] {
  const one: ProductionSpec = { ...spec, cast: [m] };
  const strip = (msg: string, at: string) => (msg.startsWith(`${at}: `) ? msg.slice(at.length + 2) : msg);
  return [
    ...castBodyIssues(one, PROTECTED_PRODUCTIONS).map((msg) => refusal(m.id, 'cast[].body', strip(msg, `cast "${m.id}" body "${m.body}"`))),
    ...castAppearanceIssues(one, PROTECTED_PRODUCTIONS, approvals).map((msg) => refusal(m.id, 'cast[].appearance', strip(msg, `cast "${m.id}" appearance "${m.appearance}"`))),
  ];
}

const gateRecords = (b: GeneratedBodyInspection | undefined): GateRecord[] => {
  const gate = (id: string, c: { pass: boolean } | undefined, detail?: string): GateRecord =>
    c ? { id, verdict: c.pass ? 'pass' : 'fail', ...(detail && !c.pass ? { detail } : {}) } : { id, verdict: 'not-run' };
  if (!b) return [];
  return [gate('C1', b.report?.c1), gate('C4', b.report?.c4), gate('C10', b.report?.c10, 'reported, not refused')];
};

const KINEMATIC = new Set(['type', 'reach', 'operate', 'press', 'kneel', 'sit']);
/** prepareIdentityModels' own words for a run with identity models off, so an inspection and a preparation record agree */
const MODELS_OFF = 'threejs.cinematicIdentities is off (FAE_CINEMATIC_IDENTITIES=1 for a session)';

interface Facts {
  mode: 'inspect' | 'prepare';
  /** cast id → the generated body as it is on disk, or why it cannot be inspected (`ref`: its request, when the spec can be read) */
  bodies: Map<string, GeneratedBodyInspection | { error: string; ref?: GeneratedBodyRef }>;
  models: Record<string, string>;
  /** cast id → why prepareIdentityModels left it procedural (prepare), or the predicted reason (inspect) */
  skipped: Record<string, string>;
  /** the generated bodies are made and measured (the end of a preparation): what their foot is now is what is drawn */
  bodiesReady?: true;
}

/**
 * Why the feet of a drawn cinematic body cannot stand on the locomotion plan: the plan's foot is not measured on the build
 * that is drawn (character measurements.ts), so the boot would hover and slide. Undefined when it is, and in a production
 * pinned to legacy locomotion, which has no plan.
 */
function footRefusal(spec: ProductionSpec, m: CastMember, drawn: CharacterDef, shots: readonly string[]): CharacterRefusal | undefined {
  const source = cinematicFootSource(drawn);
  if (!shots.length || !source || source === 'measured' || locomotionModeFor(spec.id) !== 'plan') return undefined;
  const of = m.body ? `the generated body ${m.body}` : `"${drawn.id}"`;
  const why = source === 'estimated' ? 'was measured on another build of it than the one that is drawn' : 'was never measured';
  return refusal(m.id, m.body ? 'cast[].body' : 'cast[].character', `the foot of ${of} ${why} (drawn from its cinematic body in ${shots.join(', ')})`);
}

/** The parts both modes share: the run's shots and backends, the rig source, the switches. */
function runOf(spec: ProductionSpec, opts: CharacterPreparationOptions) {
  const env = opts.env ?? process.env;
  const shots = spec.shots.filter((s) => !opts.only || opts.only.includes(s.id));
  let backendSource: PreparationRecord['backends'] = 'plan';
  let plan = opts.backends?.shots;
  if (!plan) {
    backendSource = 'candidates';
    const { wanted, refused } = cyclesCandidates(spec, cyclesEnabled(env), loadRenderConfig().backends.default);
    plan = Object.fromEntries(
      spec.shots.map((s): [string, ShotBackendChoice] => [s.id, wanted.includes(s.id) ? { backend: 'cycles' } : { backend: 'threejs', ...(refused[s.id] ? { fallback: refused[s.id] } : {}) }]),
    );
  }
  const backendOf = (id: string): ShotBackendChoice => plan![id] ?? { backend: 'threejs' };
  return {
    env,
    shots,
    backendSource,
    backendOf,
    modelsOn: cinematicIdentitiesEnabled(env),
    needModels: shots.some((s) => (opts.drawsModels ? opts.drawsModels(s.id) : backendOf(s.id).backend === 'threejs')),
    rig: readRigSource(),
    approvals: opts.approvals ?? loadLookApprovals(),
  };
}
type Run = ReturnType<typeof runOf>;

/** The rig check of one cast member: needed when a Blender build uses the skeleton for it in this run. */
function rigCheck(run: Run, m: CastMember, library: CharacterDef, members: ProductionSpec['shots'], refusals: CharacterRefusal[]) {
  if (!library.cinematic) return undefined;
  const uses = [
    ...(m.body ? ['the generated body'] : []),
    ...(members.some((s) => run.backendOf(s.id).backend === 'cycles') ? ['a Cycles shot'] : []),
    ...(run.modelsOn && members.some((s) => run.backendOf(s.id).backend === 'threejs') ? ['the identity model'] : []),
  ];
  const base = { source: RIG_SOURCE_NAME, ...(run.rig.hash ? { sourceHash: run.rig.hash } : {}), required: PRODUCTION_RIG_BONES.length, requirement: rigRequirementHash() };
  if (!uses.length) return { ...base, check: 'not-needed' as const, reason: 'no Blender build for this cast member in this run', issues: [] };
  if (run.rig.state === 'missing')
    return { ...base, check: 'not-checked' as const, reason: `the MakeHuman skeleton is not installed (scripts/fetch-makehuman.sh; FAE_MAKEHUMAN_DIR); needed for ${uses.join(', ')}`, issues: [] };
  if (run.rig.state === 'unreadable') {
    refusals.push(refusal(m.id, 'rig', `the MakeHuman skeleton cannot be read (${run.rig.error}); needed for ${uses.join(', ')}`));
    return { ...base, check: 'fail' as const, reason: run.rig.error, issues: [] };
  }
  const issues = rigIssues(run.rig.bones!);
  if (issues.length)
    refusals.push(
      refusal(
        m.id,
        'rig',
        `the MakeHuman skeleton lacks ${issues.length} bone${issues.length === 1 ? '' : 's'} the Blender modules address (${issues.map((i) => i.bone).join(', ')}); needed for ${uses.join(', ')}`,
      ),
    );
  return { ...base, check: issues.length ? ('fail' as const) : ('pass' as const), issues };
}

/** The approval state of a cast member's appearance (the refusal itself is castAppearanceIssues'). */
function appearanceFacts(m: CastMember, approvals: LookApprovals): Pick<CharacterProductionContract['appearance'], 'file' | 'lookApprovalKey' | 'approval'> {
  if (!m.appearance) return { approval: 'n/a' };
  if (!m.body) return { file: m.appearance, approval: 'none' };
  let key: string;
  try {
    key = lookApprovalKey(JSON.parse(fs.readFileSync(path.resolve(paths.root, m.body), 'utf8')), readAppearanceFile(m.appearance));
  } catch {
    return { file: m.appearance, approval: 'unreadable' };
  }
  const same = approvals.approvals.filter((a) => a.character === m.body && a.appearance === m.appearance);
  return { file: m.appearance, lookApprovalKey: key, approval: same.some((a) => a.key === key) ? 'approved' : same.length ? 'stale' : 'none' };
}

/**
 * The spec with every body that cannot be drawn (unreadable spec, no cinematic build) taken off its cast member, so the
 * functions that resolve a whole shot (`cyclesBlockers`) still answer for the others; the members concerned are
 * refused by `castBodyIssues` already.
 */
function drawableCast(spec: ProductionSpec): ProductionSpec {
  const cast = spec.cast.map((m) => {
    try {
      castCharacter(spec, m.id);
      return m;
    } catch {
      const { body: _unusable, ...rest } = m;
      return rest;
    }
  });
  return { ...spec, cast };
}

function contractsOf(spec: ProductionSpec, run: Run, facts: Facts): { contracts: CharacterProductionContract[]; refusals: CharacterRefusal[] } {
  const contracts: CharacterProductionContract[] = [];
  const all: CharacterRefusal[] = [];
  const drawable = drawableCast(spec);
  for (const m of spec.cast) {
    const library = characters[m.character];
    if (!library) {
      all.push(refusal(m.id, 'cast[].character', `unknown library character "${m.character}"`));
      continue;
    }
    const issues = castRefusals(spec, m, run.approvals);
    let drawn: CharacterDef = library;
    try {
      drawn = castCharacter(spec, m.id) ?? library;
    } catch {
      // an unreadable body spec: castBodyIssues has refused it; the library definition stands in for the key
    }
    const members = run.shots.filter((s) => s.characters.some((c) => c.cast === m.id));
    const placements = members.flatMap((s) => s.characters.filter((c) => c.cast === m.id).map((c) => ({ shot: s, c })));
    const rig = rigCheck(run, m, library, members, issues);

    const body = facts.bodies.get(m.id);
    let generated: CharacterProductionContract['body']['generated'];
    if (m.body && body && 'error' in body) {
      generated = { spec: m.body, ...(body.ref ? { requestHash: body.ref.requestHash, generator: body.ref.generator } : {}), state: 'unreadable' };
      // the spec can be read, but what the generator left cannot (a truncated report.json): ensureGeneratedBodies throws on
      // it (inspectGeneratedBody parses the report) at every run until the directory is removed, so it is refused like a
      // body that fails its gates; an unreadable spec is castBodyIssues' refusal
      if (body.ref && !issues.some((i) => i.field === 'cast[].body')) issues.push(refusal(m.id, 'cast[].body', `the generation report in ${body.ref.dir} cannot be read (${body.error})`));
    } else if (m.body && body && !('error' in body)) {
      const a = body.report?.artifact;
      generated = {
        spec: m.body,
        requestHash: body.ref.requestHash,
        generator: body.ref.generator,
        state: body.state,
        ...(body.report?.result?.geometryHash ? { geometryHash: body.report.result.geometryHash } : {}),
        ...(a ? { artifact: `${a.domain}/${a.id}@${a.version}` } : {}),
      };
      if (body.refused.length && !issues.some((i) => i.field === 'cast[].body'))
        issues.push(refusal(m.id, 'cast[].body', `generated body ${m.body} fails ${body.refused.join(', ')}: a production never draws it`));
    }

    const cinematic = !!library.cinematic;
    const model = cinematic ? identityAsset(drawn) : undefined;
    const usesModel = (shot: string) => run.backendOf(shot).backend === 'threejs' && !!facts.models[m.id];
    // an inspection does not know whether Blender can build a missing model (Three.js then draws the procedural figure)
    const fromBuild = members.filter((s) => run.backendOf(s.id).backend === 'cycles' || (usesModel(s.id) && (facts.mode === 'prepare' || identityAssetReady(model!)))).map((s) => s.id);
    const foot = !m.body || facts.bodiesReady ? footRefusal(spec, m, drawn, fromBuild) : undefined;
    if (foot) issues.push(foot);
    const threejsShots = members.filter((s) => run.backendOf(s.id).backend === 'threejs').map((s) => s.id);
    const substitutions: Substitution[] = [];
    for (const s of members) {
      const b = run.backendOf(s.id);
      if (b.backend === 'threejs' && b.fallback) substitutions.push({ kind: 'backend-fallback', cast: m.id, shots: [s.id], requested: 'cycles', used: 'threejs', reason: b.fallback });
    }
    const standIn = threejsShots.filter((s) => !usesModel(s));
    if (cinematic && standIn.length && facts.skipped[m.id])
      substitutions.push({
        kind: 'procedural-stand-in',
        cast: m.id,
        shots: standIn,
        requested: drawn.cinematic?.generated ? `identity model ${model!.name} (generated body ${drawn.cinematic.generated.requestHash})` : `identity model ${model!.name}`,
        used: 'procedural (library numbers)',
        reason: facts.skipped[m.id],
      });

    const blockers: Record<string, string[]> = {};
    for (const s of members) {
      const own = cyclesBlockers(drawable, s)
        .filter((l) => l.startsWith(`${m.id}: `))
        .map((l) => l.slice(m.id.length + 2));
      if (own.length) blockers[s.id] = own;
    }
    const held = [...new Set(placements.map((p) => p.c.holding).filter((h) => h !== 'none'))].sort();
    const interactions = [
      ...new Set(
        placements.flatMap(({ c }) => [
          ...(c.holding === 'tablet' ? [c.grip ? `tablet-grip:${TABLET_GRIPS[c.grip].id}@${TABLET_GRIPS[c.grip].version}` : 'tablet-grip:legacy (each renderer its own)'] : []),
          ...(c.holding !== 'none' && c.holding !== 'tablet' ? [`held:${c.holding}`] : []),
          ...c.actions.filter((a) => KINEMATIC.has(a.clip)).map((a) => `kinematic:${a.clip}`),
        ]),
      ),
    ].sort();

    const contract = characterContract({
      cast: m.id,
      library,
      drawn,
      libraryRef: `${characterManifest.id}@${characterManifest.version}`,
      ...(generated ? { generated } : {}),
      gates: gateRecords(body && !('error' in body) ? body : undefined),
      ...(rig ? { rig } : {}),
      clips: [...new Set(placements.flatMap((p) => p.c.actions.map((a) => a.clip)))].sort(),
      cyclesBlockers: blockers,
      appearance: appearanceFacts(m, run.approvals),
      drawAppearance: PRODUCTION_RENDERERS_DRAW_APPEARANCE,
      held,
      interactions,
      footContact: locomotionLabel(spec.id),
      upstream: { animation: upstreamOf('motion'), deformation: upstreamOf('deformation'), hair: upstreamOf('character-detail'), collision: upstreamOf('physics') },
      renderers: {
        threejs: {
          representation: facts.models[m.id] ? 'identity-model' : 'procedural',
          ...(model ? { model: facts.models[m.id] ?? model.name, modelReady: identityAssetReady(model) } : {}),
        },
        cycles: cinematic ? { supported: true } : { supported: false, reason: `character "${library.id}" has no cinematic build (Three.js only)` },
      },
      usedBy: members.map((s) => {
        const b = run.backendOf(s.id);
        return {
          shot: s.id,
          backend: b.backend,
          representation: b.backend === 'cycles' ? 'cinematic-build' : usesModel(s.id) ? 'identity-model' : 'procedural',
          ...(b.fallback ? { fallback: b.fallback } : {}),
        };
      }),
      substitutions,
      issues,
    });
    contracts.push(contract);
    all.push(...issues);
  }
  return { contracts, refusals: all };
}

function preparation(spec: ProductionSpec, opts: CharacterPreparationOptions, run: Run, facts: Facts): CharacterPreparation {
  const { contracts, refusals } = contractsOf(spec, run, facts);
  const substitutions = contracts.flatMap((c) => c.substitutions);
  const models = { ...facts.models };
  const record: PreparationRecord = {
    schema: CHARACTER_PREPARATION_SCHEMA,
    project: spec.id,
    mode: facts.mode,
    ...(opts.quality ? { quality: opts.quality } : {}),
    backends: run.backendSource,
    shots: run.shots.map((s) => s.id),
    rig: { source: RIG_SOURCE_NAME, state: run.rig.state, ...(run.rig.hash ? { hash: run.rig.hash } : {}), requirement: rigRequirementHash(), required: PRODUCTION_RIG_BONES.length },
    upstream: UPSTREAM_ENGINES,
    contracts,
    substitutions,
    models,
    refusals,
  };
  return deepFreeze({ contracts, models, substitutions, record });
}

function inspectBodies(spec: ProductionSpec): Facts['bodies'] {
  const out: Facts['bodies'] = new Map();
  for (const m of spec.cast) {
    if (!m.body) continue;
    try {
      out.set(m.id, inspectGeneratedBody({ id: m.id, body: m.body }));
    } catch (e) {
      let ref: GeneratedBodyRef | undefined;
      try {
        ref = generatedBodyRef(m.body);
      } catch {
        // the spec itself cannot be read: castBodyIssues refuses it
      }
      out.set(m.id, { error: (e as Error).message.split('\n')[0], ...(ref ? { ref } : {}) });
    }
  }
  return out;
}

/**
 * What a run would prepare, from what exists now: generated bodies on disk (`inspectGeneratedBody`), identity models
 * already built, the refusals of the validator's cast checks and of the rig check. Reads only.
 */
export function inspectCharacters(spec: ProductionSpec, opts: CharacterPreparationOptions = {}): CharacterPreparation {
  const run = runOf(spec, opts);
  const models: Record<string, string> = {};
  const skipped: Record<string, string> = {};
  if (run.needModels)
    for (const m of spec.cast) {
      const def = characters[m.character];
      if (!def?.cinematic) continue;
      if (!run.modelsOn) {
        skipped[m.id] = MODELS_OFF;
        continue;
      }
      let drawn: CharacterDef = def;
      try {
        drawn = castCharacter(spec, m.id) ?? def;
      } catch {
        continue;
      }
      // the model the run would use: built already, or built in stage render (`modelReady` in the contract says which)
      models[m.id] = identityAsset(drawn).name;
    }
  return preparation(spec, opts, run, { mode: 'inspect', bodies: inspectBodies(spec), models, skipped });
}

/**
 * Prepare every cast member of a run: refuse what cannot be drawn, generate the missing bodies and build the identity
 * models exactly as the render stage does today, and return the contracts with the models. Throws
 * `CharacterPreparationError` for a refusal; any other failure (a Blender run that crashed) is passed on unchanged.
 */
export async function prepareCharacters(spec: ProductionSpec, opts: CharacterPreparationOptions = {}): Promise<CharacterPreparation> {
  const run = runOf(spec, opts);
  const log = opts.log ?? new Logger('characters');
  // steps 1–2 and 10 before anything is built: the validator's cast checks, the rig check, and the gates of a body that
  // is ready (ensureGeneratedBodies would not regenerate it, so its failing report is final). A failing report without
  // body.blend is left to ensureGeneratedBodies, which regenerates it first, as the render stage does today.
  const bodies = inspectBodies(spec);
  const before = preparation(spec, opts, run, { mode: 'prepare', bodies, models: {}, skipped: {} });
  const regenerated = (r: CharacterRefusal) => {
    const b = bodies.get(r.cast);
    return r.field === 'cast[].body' && / fails C[14]/.test(r.reason) && !!b && !('error' in b) && b.state !== 'ready';
  };
  const early = before.record.refusals.filter((r) => !regenerated(r));
  if (early.length) throw new CharacterPreparationError(spec.id, early);
  // the render stage's order: generated bodies first (a body the gates refuse stops the run), then the identity models
  if (spec.cast.some((m) => m.body))
    try {
      await ensureGeneratedBodies(spec, log, opts.signal);
    } catch (e) {
      // ensureGeneratedBodies' own refusal of a regenerated body becomes a refusal; any other failure is passed on
      const failing = [...inspectBodies(spec)].flatMap(([cast, b]) =>
        'error' in b || !b.refused.length || b.state !== 'ready' || !(e as Error).message?.includes(`cast "${cast}": generated body ${b.spec} fails `)
          ? []
          : [refusal(cast, 'cast[].body', `generated body ${b.spec} fails ${refusingGates(b.report!).join(', ')}: a production never draws it`)],
      );
      if (failing.length) throw new CharacterPreparationError(spec.id, failing);
      throw e;
    }
  const { models, skipped } = run.needModels ? await prepareIdentityModels(spec, log, run.env, opts.signal) : { models: {}, skipped: {} };
  const prep = preparation(spec, opts, run, { mode: 'prepare', bodies: inspectBodies(spec), models, skipped, bodiesReady: true });
  if (prep.record.refusals.length) throw new CharacterPreparationError(spec.id, prep.record.refusals);
  return prep;
}
