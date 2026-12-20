/**
 * The character checks of a production run's QC (Stage III Part VI, global stage 4; ADR-045,
 * docs/production/CHARACTER_PIPELINE.md, docs/production/CONTINUITY.md). The QC stage (src/pipeline/stages/qc.ts)
 * pushes them after the backend checks; each is computed here from what the run already holds, and is pure apart from
 * reading files the run wrote.
 *
 *  character-contract     the run's preparation record (stage render, `prepareCharacters`; runs/<runId>/characters.json):
 *                         `pass` with the contracts, their states and every substitution listed; `fail` when the record
 *                         holds a refusal (a run's preparation throws on one, so a run reaches QC without; a record
 *                         computed from a spec with `inspectCharacters` can hold one).
 *  continuity             `continuityFacts` of the spec, the identity records of the run's shot states (`runRecords`) with
 *                         the models the render stage passed to the runtime (taken from the run, never prepared again here:
 *                         that can build identity assets with Blender) and, where output/<id>/qc/continuity.json was
 *                         resolved for the same spec and the same runtime bundle, its set hashes and poses merged into
 *                         those records shot by shot: `continuityCheck`, `fail` only on a violated invariant.
 *  character-detail-plan  only with `FAE_CHARACTER_DETAIL=validation` (refused for ARCHIVE 001–003 by the engine's gate,
 *                         and before the run by preflight `characters.detail`): the visibility and level-of-detail plan of
 *                         every cast member of every shot (src/pipeline/character-plan.ts), from the Cycles scene contract
 *                         or the Three.js framing samples, and gate G-B3 against the shot's framing samples. `pass` with
 *                         the numbers whatever they are (G-B3 is reported, as CHARACTER_PIPELINE.md says, not turned into
 *                         a verdict of the film); `fail` when a plan cannot be computed (the planner refuses or throws).
 *                         Nothing is handed to a renderer, and no key changes.
 *
 * None of them is ever `warn`: a new warning would add one to films that pass today (PLAN rule 7).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import { lensToFov } from '../core/framing.js';
import { castCharacter, characters as LIBRARY } from '../engines/character/index.js';
import type { CheckResult } from '../engines/qc/index.js';
import type { CharacterPreparation, PreparationRecord } from './character-production.js';
import {
  CONTINUITY_FILE,
  CONTINUITY_SCHEMA,
  continuityCheck,
  continuityFacts,
  resolvedContinuity,
  runRecords,
  type ContinuityFacts,
  type ResolvedContinuity,
  type ResolvedShotRecord,
} from './continuity.js';
import { productionPlan } from './production-plan.js';
import {
  CHARACTER_PLAN_SCHEMA,
  characterPlanner,
  detailModeEnv,
  type CharacterPlanner,
  type ContractShot,
  type CrossCheck,
  type DetailImporter,
  type FramingSample,
  type ShotPlanRecord,
} from './character-plan.js';
import type { ShotState } from './state.js';

export const CHARACTER_CONTRACT_CHECK_ID = 'character-contract';
export const CHARACTER_DETAIL_PLAN_CHECK_ID = 'character-detail-plan';

// ---------------------------------------------------------------------------------------------------------------------
// character-contract

const countBy = <T>(items: readonly T[], key: (t: T) => string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const i of items) out[key(i)] = (out[key(i)] ?? 0) + 1;
  return out;
};

/** One line per substitution: who, where, what is used instead of what was requested, and why. */
export const substitutionLine = (s: PreparationRecord['substitutions'][number]): string => `${s.cast} ${s.kind} in ${s.shots.join(', ')}: ${s.used} instead of ${s.requested} (${s.reason})`;

/** The QC check `character-contract` of a preparation record: `pass`, or `fail` on a refusal; never `warn`. */
export function characterContractCheck(record: PreparationRecord): CheckResult {
  const title = 'Every cast member prepared through the character production contract, every substitution listed';
  const states = countBy(record.contracts, (c) => c.validation.state);
  const data = {
    schema: record.schema,
    mode: record.mode,
    contracts: record.contracts.length,
    states,
    substitutions: record.substitutions.map((s) => ({ kind: s.kind, cast: s.cast, shots: [...s.shots], requested: s.requested, used: s.used, reason: s.reason })),
    refusals: record.refusals.map((r) => ({ cast: r.cast, field: r.field, reason: r.reason, remedy: r.remedy })),
  };
  if (record.refusals.length)
    return {
      id: CHARACTER_CONTRACT_CHECK_ID,
      title,
      status: 'fail',
      detail: `${record.refusals.length} refusal(s): ${record.refusals.map((r) => `cast "${r.cast}" ${r.field}: ${r.reason}`).join('; ')}`,
      data,
    };
  const stateText = Object.entries(states)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  const subs = record.substitutions.length ? `${record.substitutions.length} substitution(s): ${record.substitutions.map(substitutionLine).join('; ')}` : 'no substitution';
  return {
    id: CHARACTER_CONTRACT_CHECK_ID,
    title,
    status: 'pass',
    detail: `${record.contracts.length} cast member(s) (${stateText || 'none'}); ${subs}`,
    data,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// continuity

/** Where the resolution of a run's continuity came from: output/<id>/qc/continuity.json merged, or why it was not. */
export type ContinuityResolution = { merged: true; file: string; resolvedAt?: string; shots: number } | { merged: false; reason: string };

/** What QC's continuity check was computed from (RunContext.continuity). */
export interface RunContinuity {
  facts: ContinuityFacts;
  records: ResolvedShotRecord[];
  resolved: ResolvedContinuity;
  resolution: ContinuityResolution;
}

interface ResolutionDoc {
  schema?: unknown;
  specHash?: unknown;
  runtime?: unknown;
  resolvedAt?: unknown;
  records?: unknown;
}

/** The records of `continuity.json` when it was resolved for this spec and (when given) this runtime bundle; else why not. */
function readResolution(file: string, specHash: string, runtime: string | undefined): { records: ResolvedShotRecord[]; resolvedAt?: string } | { reason: string } {
  const how = 'npx tsx src/cli/continuity.ts <id> --resolve writes it';
  if (!fs.existsSync(file)) return { reason: `no ${path.basename(file)} (${how})` };
  let doc: ResolutionDoc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8')) as ResolutionDoc;
  } catch (e) {
    return { reason: `${path.basename(file)} cannot be read (${(e as Error).message.split('\n')[0]})` };
  }
  if (doc.schema !== CONTINUITY_SCHEMA) return { reason: `${path.basename(file)} is not ${CONTINUITY_SCHEMA}` };
  if (doc.specHash !== specHash) return { reason: `${path.basename(file)} was resolved for another version of the spec (${String(doc.specHash)}, now ${specHash})` };
  if (runtime !== undefined && doc.runtime !== runtime) return { reason: `${path.basename(file)} was resolved with another runtime bundle (${String(doc.runtime)}, now ${runtime})` };
  if (!Array.isArray(doc.records)) return { reason: `${path.basename(file)} has no records` };
  return { records: doc.records as ResolvedShotRecord[], ...(typeof doc.resolvedAt === 'string' ? { resolvedAt: doc.resolvedAt } : {}) };
}

/**
 * The continuity of a run and its QC check: the facts of the spec (planned at draft with Cycles off, as the continuity
 * CLI plans them: the facts depend on neither), the identity records of the run's shot states with the models the
 * render stage passed to the runtime, and the set hashes and poses of `resolutionFile` merged into them shot by shot
 * when it was resolved for this spec and this runtime bundle (without it the environment invariant and the sets are
 * reported as not tested, never as passed).
 */
export function runContinuity(
  spec: ProductionSpec,
  shots: Readonly<Record<string, ShotState | undefined>>,
  models: Readonly<Record<string, string>> | undefined,
  opts: { resolutionFile?: string; runtime?: string } = {},
): RunContinuity & { check: CheckResult } {
  const facts = continuityFacts(spec, productionPlan(spec, { quality: 'draft', cyclesEnabled: false }));
  const records = runRecords(spec, shots, models);
  let resolution: ContinuityResolution = { merged: false, reason: 'no resolution file given' };
  if (opts.resolutionFile) {
    const r = readResolution(opts.resolutionFile, facts.specHash, opts.runtime);
    if ('reason' in r) resolution = { merged: false, reason: r.reason };
    else {
      let merged = 0;
      for (const rec of records) {
        const from = r.records.find((x) => x && x.shot === rec.shot);
        if (!from) continue;
        merged++;
        if (typeof from.seed === 'number') rec.seed = from.seed;
        if (typeof from.setSha256 === 'string') rec.setSha256 = from.setSha256;
        if (typeof from.setSha256Repeat === 'string') rec.setSha256Repeat = from.setSha256Repeat;
        if (from.poses && typeof from.poses === 'object') rec.poses = from.poses;
      }
      resolution = { merged: true, file: opts.resolutionFile, ...(r.resolvedAt ? { resolvedAt: r.resolvedAt } : {}), shots: merged };
    }
  }
  const resolved = resolvedContinuity(facts, records);
  const check = continuityCheck(facts, resolved);
  const note = resolution.merged
    ? `resolution: ${resolution.shots} shot(s) of ${path.basename(resolution.file)} merged${resolution.resolvedAt ? ` (resolved ${resolution.resolvedAt})` : ''}`
    : `resolution: not merged (${resolution.reason})`;
  return { facts, records, resolved, resolution, check: { ...check, detail: `${check.detail}; ${note}`, data: { ...check.data, resolution } } };
}

// ---------------------------------------------------------------------------------------------------------------------
// character-detail-plan

/** The mode in which QC computes the character plan: FAE_CHARACTER_DETAIL=validation, nothing else. */
export const DETAIL_PLAN_MODE = 'validation';

/** Whether a run computes the character plan: its run-mode variable (the engine's manifest) is `validation`. */
export function detailPlanRequested(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[detailModeEnv()] ?? '').trim() === DETAIL_PLAN_MODE;
}

/** The G-B3 numbers of one cross-check, as recorded with the plan (the per-sample flags stay out of the record). */
export interface CrossCheckSummary {
  shot: string;
  cast: string;
  basis: CrossCheck['basis'];
  inFrame: CrossCheck['inFrame'];
  height: CrossCheck['height'];
  unplanned: number[];
  headOffset: number | null;
  agrees: boolean | null;
}

/** The plans of a run (characters.json `detail`), written by QC in validation mode. */
export interface DetailPlanRun {
  schema: typeof CHARACTER_PLAN_SCHEMA;
  mode: CharacterPlanner['mode'];
  feedsRenderer: false;
  engine: string;
  contract: string;
  plans: ShotPlanRecord[];
  crossChecks: CrossCheckSummary[];
  /** shot/cast pairs no plan was made for, with the reason (no scene contract, no framing samples) */
  unplanned: string[];
  /** shot/cast pairs whose plan could not be computed, with the error */
  errors: string[];
}

export interface DetailPlanInput {
  spec: ProductionSpec;
  /** the run's shot states at its quality */
  shots: Readonly<Record<string, ShotState | undefined>>;
  /** the scene contract a Cycles shot was rendered from (undefined: none on disk) */
  sceneContract: (shot: string) => ContractShot | undefined;
  planner: CharacterPlanner;
}

const summary = (c: CrossCheck): CrossCheckSummary => ({
  shot: c.shot,
  cast: c.cast,
  basis: c.basis,
  inFrame: c.inFrame,
  height: c.height,
  unplanned: c.unplanned,
  headOffset: c.headOffset,
  agrees: c.agrees,
});

/**
 * The plan of every cast member of every shot of the run that has a state: a Cycles shot from its scene contract, a
 * Three.js shot from its framing samples; each cross-checked against the shot's framing samples (gate G-B3) where it
 * has them. One planner cache for the run. A plan that throws is listed in `errors`, the others are still made.
 */
export function characterDetailPlans(i: DetailPlanInput): DetailPlanRun {
  const { spec, planner } = i;
  const cache = planner.newCache();
  const rig = planner.referenceRig();
  const out: DetailPlanRun = {
    schema: CHARACTER_PLAN_SCHEMA,
    mode: planner.mode,
    feedsRenderer: false,
    engine: planner.engine,
    contract: planner.contract,
    plans: [],
    crossChecks: [],
    unplanned: [],
    errors: [],
  };
  for (const shot of spec.shots) {
    const st = i.shots[shot.id];
    if (!st) continue;
    const framing = (st.framing ?? []) as readonly FramingSample[];
    for (const cast of [...new Set(shot.characters.map((c) => c.cast))]) {
      const at = `${shot.id}/${cast}`;
      try {
        const member = spec.cast.find((m) => m.id === cast);
        const def = castCharacter(spec, cast) ?? (member ? LIBRARY[member.character] : undefined);
        if (!def) throw new Error(`no library character for cast "${cast}"`);
        let plan;
        if (st.backend === 'cycles') {
          const contract = i.sceneContract(shot.id);
          if (!contract) {
            out.unplanned.push(`${at}: no scene contract on disk`);
            continue;
          }
          plan = planner.shotPlanFromContract(contract, cast, { def, cache, rig });
        } else {
          if (!framing.length) {
            out.unplanned.push(`${at}: no framing samples in the shot state`);
            continue;
          }
          const size = { width: st.width ?? spec.format.width, height: st.height ?? spec.format.height };
          plan = planner.shotPlanFromSamples(framing, cast, size, { def, shot: shot.id, fovYDeg: lensToFov(shot.camera.lens), project: spec.id, rig });
        }
        out.plans.push(plan.record);
        if (framing.length) out.crossChecks.push(summary(planner.crossCheck(plan, framing)));
      } catch (e) {
        out.errors.push(`${at}: ${(e as Error).message.split('\n')[0]}`);
      }
    }
  }
  return out;
}

/** The QC check `character-detail-plan`: `pass` with the numbers, `fail` when the planner refused or a plan threw; never `warn`. */
export function characterDetailPlanCheck(r: DetailPlanRun | { error: string }): CheckResult {
  const title = 'Character visibility and level-of-detail plan (validation mode: recorded, not handed to a renderer)';
  if ('error' in r) return { id: CHARACTER_DETAIL_PLAN_CHECK_ID, title, status: 'fail', detail: `the plan cannot be computed: ${r.error}`, data: { error: r.error } };
  const compared = r.crossChecks.filter((c) => c.agrees !== null);
  const agree = compared.filter((c) => c.agrees).length;
  const data = {
    mode: r.mode,
    engine: r.engine,
    feedsRenderer: false,
    plans: r.plans.length,
    gb3: { compared: compared.length, agree, disagree: compared.length - agree, notComparable: r.crossChecks.length - compared.length },
    unplanned: r.unplanned,
    errors: r.errors,
  };
  if (r.errors.length) return { id: CHARACTER_DETAIL_PLAN_CHECK_ID, title, status: 'fail', detail: `${r.errors.length} plan(s) cannot be computed: ${r.errors.join('; ')}`, data };
  const detail = [
    `${r.plans.length} plan(s) by ${r.engine} in ${r.mode} mode, not handed to a renderer`,
    `G-B3 (reported, not a verdict): ${agree} of ${compared.length} cross-check(s) agree, ${compared.length - agree} disagree, ${r.crossChecks.length - compared.length} with nothing comparable`,
    r.unplanned.length ? `not planned: ${r.unplanned.join('; ')}` : 'every cast member of every shot planned',
  ].join('; ');
  return { id: CHARACTER_DETAIL_PLAN_CHECK_ID, title, status: 'pass', detail, data };
}

/** Where the Cycles backend writes a shot's scene contract (render-backends/cycles.ts: `<base>/cycles/<quality>/<shot>`). */
export const sceneContractFile = (base: string, quality: string, shot: string): string => path.join(base, 'cycles', quality, shot, 'scene.json');

/**
 * The run's character plan when the run asks for it (`FAE_CHARACTER_DETAIL=validation`), or null (no check). The
 * planner's gate decides: it refuses a protected production, and that refusal is the check's `fail`.
 */
export async function runDetailPlan(r: {
  spec: ProductionSpec;
  projectId: string;
  quality: string;
  base: string;
  shots: Readonly<Record<string, ShotState | undefined>>;
  env?: NodeJS.ProcessEnv;
  importer?: DetailImporter;
}): Promise<{ run: DetailPlanRun | { error: string }; check: CheckResult } | null> {
  const env = r.env ?? process.env;
  if (!detailPlanRequested(env)) return null;
  let run: DetailPlanRun | { error: string };
  try {
    const planner = await characterPlanner({ projectId: r.projectId, env, ...(r.importer ? { importer: r.importer } : {}) });
    if (planner.mode === 'disabled') run = { error: planner.reason };
    else
      run = characterDetailPlans({
        spec: r.spec,
        shots: r.shots,
        planner,
        sceneContract: (shot) => {
          const f = sceneContractFile(r.base, r.quality, shot);
          return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as ContractShot) : undefined;
        },
      });
  } catch (e) {
    run = { error: (e as Error).message.split('\n')[0] };
  }
  return { run, check: characterDetailPlanCheck(run) };
}

// ---------------------------------------------------------------------------------------------------------------------
// the QC stage's character checks

export interface CharacterChecksInput {
  spec: ProductionSpec;
  projectId: string;
  quality: string;
  /** the render stage's preparation (RunContext.characters): its record and the models it passed to the runtime */
  characters: Pick<CharacterPreparation, 'record' | 'models'>;
  /** the run's shot states at its quality */
  shots: Readonly<Record<string, ShotState | undefined>>;
  /** output/<id>/qc (where `continuity.json` is resolved to) */
  qcDir: string;
  /** output/<id> (where the Cycles backend writes its scene contracts) */
  base: string;
  /** the run's runtime bundle hash (a resolution made with another bundle is not merged) */
  runtime?: string;
  env?: NodeJS.ProcessEnv;
  importer?: DetailImporter;
}

/**
 * The character checks of a run's QC, in order: `character-contract`, `continuity` and, only when the run asks for the
 * plan (FAE_CHARACTER_DETAIL=validation), `character-detail-plan`. Computed from what the run holds; nothing is
 * prepared, generated or built here.
 */
export async function characterChecks(i: CharacterChecksInput): Promise<{ checks: CheckResult[]; continuity: RunContinuity; detail?: DetailPlanRun | { error: string } }> {
  const checks = [characterContractCheck(i.characters.record)];
  const { check, ...continuity } = runContinuity(i.spec, i.shots, i.characters.models, {
    resolutionFile: path.join(i.qcDir, CONTINUITY_FILE),
    ...(i.runtime !== undefined ? { runtime: i.runtime } : {}),
  });
  checks.push(check);
  const detail = await runDetailPlan({
    spec: i.spec,
    projectId: i.projectId,
    quality: i.quality,
    base: i.base,
    shots: i.shots,
    ...(i.env ? { env: i.env } : {}),
    ...(i.importer ? { importer: i.importer } : {}),
  });
  if (!detail) return { checks, continuity };
  checks.push(detail.check);
  return { checks, continuity, detail: detail.run };
}

// ---------------------------------------------------------------------------------------------------------------------
// tables (src/cli/character.ts contract / plan)

/** The contract table `character.ts contract <project>` prints: one line per cast member, then the substitutions and refusals. */
export function contractTable(record: PreparationRecord): string[] {
  const lines = [`${record.project}: ${record.contracts.length} cast member(s), backends ${record.backends}, shots ${record.shots.join(', ')}`];
  for (const c of record.contracts) {
    const shots = c.usedBy.map((u) => `${u.shot}:${u.backend}/${u.representation}`).join(' ');
    const body = c.body.generated ? `generated:${c.body.generated.state}` : c.body.cinematic;
    lines.push(`  ${c.identity.cast.padEnd(14)} ${c.identity.character.padEnd(22)} ${c.validation.state.padEnd(16)} body ${body.padEnd(22)} rig ${c.rig.cinematic?.check ?? '-'}  ${shots}`);
  }
  for (const s of record.substitutions) lines.push(`  substitution: ${substitutionLine(s)}`);
  for (const r of record.refusals) lines.push(`  refused: cast "${r.cast}" ${r.field}: ${r.reason}. Remedy: ${r.remedy}`);
  lines.push(`  ${characterContractCheck(record).status.toUpperCase()} character-contract`);
  return lines;
}

/**
 * The character plan QC recorded in a run (runs/<runId>/characters.json `detail`): the given run's, or else the latest
 * run's that holds one (by the file's time); or why there is none. Reads only.
 */
export function recordedDetailPlan(runsDir: string, runId?: string): { runId: string; detail: DetailPlanRun } | { reason: string } {
  const read = (id: string): { detail: DetailPlanRun; at: number } | undefined => {
    const f = path.join(runsDir, id, 'characters.json');
    try {
      const detail = (JSON.parse(fs.readFileSync(f, 'utf8')) as { detail?: DetailPlanRun }).detail;
      return detail && Array.isArray(detail.plans) ? { detail, at: fs.statSync(f).mtimeMs } : undefined;
    } catch {
      return undefined;
    }
  };
  const how = `QC records it when the run sets ${detailModeEnv()}=${DETAIL_PLAN_MODE}`;
  if (runId) {
    const r = read(runId);
    return r ? { runId, detail: r.detail } : { reason: `run ${runId} recorded no character plan in characters.json (${how})` };
  }
  const found = (fs.existsSync(runsDir) ? fs.readdirSync(runsDir) : [])
    .map((id) => ({ id, r: read(id) }))
    .filter((x): x is { id: string; r: { detail: DetailPlanRun; at: number } } => !!x.r)
    .sort((a, b) => b.r.at - a.r.at || b.id.localeCompare(a.id));
  return found.length ? { runId: found[0].id, detail: found[0].r.detail } : { reason: `no run of this project recorded a character plan (${how})` };
}

/** The plan table `character.ts plan <project> [--shot S]` prints from a run's characters.json `detail`. */
export function planTable(detail: DetailPlanRun, shot?: string): string[] {
  const plans = detail.plans.filter((p) => !shot || p.shot === shot);
  const lines = [`${detail.engine} (${detail.mode}, contract ${detail.contract}): ${plans.length} plan(s), not handed to a renderer`];
  for (const p of plans) {
    const visible = p.components.filter((c) => (c.states.visible ?? 0) + (c.states.partial ?? 0) > 0).map((c) => c.component);
    const enclosed = p.components.filter((c) => c.enclosedFrames > 0).map((c) => c.component);
    const x = detail.crossChecks.find((c) => c.shot === p.shot && c.cast === p.cast);
    const gb3 = x
      ? x.agrees === null
        ? 'G-B3 nothing comparable'
        : `G-B3 ${x.agrees ? 'agrees' : 'disagrees'} (in-frame ${x.inFrame.agreed}/${x.inFrame.compared}, height ${x.height.within}/${x.height.compared})`
      : 'G-B3 not run';
    lines.push(
      `  ${p.shot} ${p.cast.padEnd(14)} ${p.renderer.padEnd(7)} ${p.basis.padEnd(15)} ${String(p.frames.count).padStart(4)} frame(s)  visible ${visible.join(',') || '-'}  enclosed ${enclosed.join(',') || '-'}  unmet ${p.unmet.length}  ${gb3}`,
    );
  }
  for (const u of detail.unplanned.filter((x) => !shot || x.startsWith(`${shot}/`))) lines.push(`  not planned: ${u}`);
  for (const e of detail.errors.filter((x) => !shot || x.startsWith(`${shot}/`))) lines.push(`  error: ${e}`);
  return lines;
}
