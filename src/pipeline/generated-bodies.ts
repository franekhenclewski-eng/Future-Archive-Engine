/**
 * Generated bodies used by a production (cast[].body, docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md):
 * make sure each one exists as `body.blend` before the Blender builder (Cycles shots, identity assets) needs it.
 *
 * The body is generated with the `generation` Blender role exactly as `character generate` does, into the same
 * directory (output/_characters/<id>/<requestHash>/), so a body generated and reviewed there is the one a film uses.
 * A body that fails C1 or C4 is refused: a production never draws a body the gates rejected. C10 is reported, not
 * refused (it is relative to the unproportioned reference and documents base-asset limits; DEFORMATION.md).
 *
 * A body on disk is used only by the generator's own reuse rule (bodyReuseRefusal: the request, the versions, and the
 * keys of the generator's sources and assets written beside it): a body made from anything else is generated again.
 *
 * A generated body in its costume has its own legs and soles, so it is measured as it is prepared (its identity asset:
 * reference-measurements.ts), unless the committed measurements hold it for the current build: the locomotion plan then
 * stands on the foot that is drawn. The measurement is `measurements.json` beside body.blend, where the character engine
 * reads it.
 *
 * `inspectGeneratedBody` reads what exists (the result with its keys, the report and body.blend) and generates nothing:
 * the preflight checks use it to say, before the render, whether a body will be generated, and why, or would be refused.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import type { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { bodyMeasurementsFile, castCharacter, characterSystem as cs, generatedBodyRef, type GeneratedBodyRef } from '../engines/character/index.js';
import { blenderForRole, findBlender, identityAsset, identityAssetName, identityAssetReady } from '../engines/cycles/index.js';
import { bodyReuseRefusal, generateBody, readStoredBody, type GenerationReport } from './body-generation.js';
import { loadMeasurements, measure, staleMeasurements, writeMeasurements, type MeasurementsFile } from './reference-measurements.js';

/** What exists of one cast member's generated body, without generating anything. */
export interface GeneratedBodyInspection {
  cast: string;
  /** the character spec file (cast[].body) */
  spec: string;
  ref: GeneratedBodyRef;
  /**
   * `ready`: body.blend and its report exist and the generator's reuse rule allows them; `to-generate`: either is
   * missing, or they were made from something else (generated in stage bodies)
   */
  state: 'ready' | 'to-generate';
  /** why the body is generated (`to-generate`) */
  because?: string;
  /** the report, when it exists and is of the body a run would use */
  report?: GenerationReport;
  /** the gates of the existing report that refuse the body (C1, C4); empty when none fails or there is no report */
  refused: string[];
  /** C10 fails in the existing report: reported, never refused */
  c10Fails: boolean;
}

/** The gates of a generation report that refuse the body in a production (C1, C4). */
export function refusingGates(report: GenerationReport): string[] {
  return Object.entries({ C1: report.c1, C4: report.c4 })
    .filter(([, c]) => c && !c.pass)
    .map(([k]) => k);
}

/**
 * The version of the Blender a generation would run with: an explicit choice (FAE_BLENDER, `cycles.blender`) as it
 * answers, else the role's pin, the only version findBlender accepts without one. No Blender is started for the pin.
 */
function generationBlender(provider: cs.BodyProvider, env: NodeJS.ProcessEnv = process.env): string {
  const cfg = loadRenderConfig();
  const explicit = env.FAE_BLENDER || cfg.cycles.blender !== 'auto' ? findBlender(cfg, env, provider.blenderRole).install?.version : undefined;
  return explicit ?? blenderForRole(provider.blenderRole).version;
}

/**
 * The generated body of a cast member as it is on disk now: its request (directory and hash), whether a run would use
 * it (the generator's reuse rule, body.blend and the report), and what the report's gates say. Reads only; throws when
 * the character spec, or what the generator left, cannot be read.
 */
export function inspectGeneratedBody(member: { id: string; body: string }): GeneratedBodyInspection {
  const ref = generatedBodyRef(member.body);
  const provider = cs.BODY_PROVIDERS[cs.DEFAULT_PROVIDER]!;
  const stored = readStoredBody(ref.dir);
  const refusal = bodyReuseRefusal(stored, {
    requestHash: ref.requestHash,
    generatorVersion: provider.version,
    blender: stored ? generationBlender(provider) : '',
    views: false,
    sourceKey: ref.sourceKey,
    assetsKey: ref.assetsKey,
  });
  // the report of a body that is generated again says nothing about the body a run will use
  const reportFile = path.join(ref.dir, 'report.json');
  const report: GenerationReport | undefined = !refusal && fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile, 'utf8')) : undefined;
  const because = refusal ?? (!fs.existsSync(ref.blend) ? 'no body.blend beside it' : !report ? 'no report.json beside it' : undefined);
  return {
    cast: member.id,
    spec: member.body,
    ref,
    state: because === undefined ? 'ready' : 'to-generate',
    ...(because !== undefined ? { because } : {}),
    ...(report ? { report } : {}),
    refused: report ? refusingGates(report) : [],
    c10Fails: !!report?.c10 && !report.c10.pass,
  };
}

/**
 * Measure the legs and the foot of one cast member's generated body, unless they are measured on the current build: in the
 * committed file, or beside the body. The build is Blender's only when its asset is not there yet; its measurements need
 * no Blender.
 */
async function ensureMeasured(spec: ProductionSpec, castId: string, ref: GeneratedBodyRef, log?: Logger, signal?: AbortSignal): Promise<void> {
  const def = castCharacter(spec, castId);
  const file = bodyMeasurementsFile(ref.blend);
  const beside = readable(file);
  const stale = (m?: MeasurementsFile) => staleMeasurements(identityAssetName, m, [def!]).length > 0;
  if (!def || !stale() || !stale(beside)) return;
  const blender = findBlender(loadRenderConfig()).install;
  if (!blender && !identityAssetReady(identityAsset(def))) {
    log?.warn('generated body not measured (no usable Blender): its locomotion is planned on an estimated foot', { cast: castId, spec: ref.spec });
    return;
  }
  const m = await measure([def], blender?.path ?? '', log, signal);
  // one file per body: it keeps what was measured of the other characters drawn with this body
  writeMeasurements(file, { ...m, generated: { ...beside.generated, ...m.generated } });
  log?.info('generated body measured', { cast: castId, spec: ref.spec });
}

/** The measurements beside a body, empty when there are none or the file cannot be read (it is then written again). */
function readable(file: string): MeasurementsFile {
  try {
    return loadMeasurements(file);
  } catch {
    return { $comment: '', schema: 1, pose: '', characters: {}, generated: {} };
  }
}

/**
 * Every generated body of the cast, generated when a run may not use what is on disk. `signal` stops the generation in
 * flight; the abort reason is thrown, and what it had written is not reused.
 */
export async function ensureGeneratedBodies(spec: ProductionSpec, log?: Logger, signal?: AbortSignal): Promise<GeneratedBodyRef[]> {
  const out: GeneratedBodyRef[] = [];
  for (const m of spec.cast) {
    if (!m.body) continue;
    const found = inspectGeneratedBody({ id: m.id, body: m.body });
    const ref = found.ref;
    let report = found.report;
    if (found.state === 'to-generate' || !report) {
      log?.info('generating body for cast member', { cast: m.id, spec: m.body, request: ref.requestHash, because: found.because });
      const json = JSON.parse(fs.readFileSync(path.resolve(paths.root, m.body), 'utf8'));
      // a result of the same request without body.blend (made before the builder needed it) is regenerated
      report = await generateBody(json, { specFile: m.body, outDir: ref.dir, views: false, force: () => !fs.existsSync(ref.blend) && 'no body.blend beside it', log, signal });
      if (!fs.existsSync(ref.blend)) throw new Error(`cast "${m.id}": generation of ${m.body} wrote no body.blend in ${ref.dir}`);
    }
    const refused = refusingGates(report);
    if (refused.length) throw new Error(`cast "${m.id}": generated body ${m.body} fails ${refused.join(', ')}: a production never draws it`);
    if (report.c10 && !report.c10.pass) log?.warn('generated body: C10 fails against its reference (reported, not refused)', { cast: m.id, spec: m.body });
    await ensureMeasured(spec, m.id, ref, log, signal);
    out.push(ref);
  }
  return out;
}
