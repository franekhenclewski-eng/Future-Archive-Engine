/**
 * Body generation runner (internal Stage 2 Part II, global stage 3;
 * docs/character-system/BLENDER_GENERATION_PIPELINE.md).
 *
 * character spec → resolve (character engine) → body request (generation.ts) → Blender, role `generation`
 * (config/blender.json) running the provider's script headless → result.json (measurements, integrity, deformation in
 * reference poses, geometry hash, GLB, views) → C1 / C4 / C10 judged here → report.json.
 *
 * Deterministic: equal requests give equal geometry hashes (checked by `character generate --repeat`). Cached: a
 * result is reused when its request hash, provider version and Blender version all match the current ones, the
 * provider's script and the Python modules it imports are the ones it was made with (`source.key` beside result.json,
 * generatorSourceKey), and so are the MakeHuman files and the add-on it read (`assets.key`, bodyAssetsKey); any change
 * of the anatomy (spec body, generator) gives a new request hash and so a new build.
 * One run at a time decides and generates in a body's directory (withDirLock): two films may share a character.
 * Clothing is not part of the request, so it never invalidates a body (docs/character-system/
 * BLENDER_GENERATION_PIPELINE.md "Versions").
 */
import fs from 'node:fs';
import path from 'node:path';
import { characterSystem as cs, generatedBodyDir } from '../engines/character/index.js';
import { findBlender, runBlender } from '../engines/cycles/index.js';
import { loadRenderConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import type { ArtifactRecord } from '../core/generation/artifact.js';
import { writeFileAtomic } from '../core/atomic-write.js';
import { recordInIndexFile } from './artifact-index.js';
import { withDirLock, type DirLockOwner } from './dir-lock.js';
import type { Logger } from '../core/logger.js';

export interface GenerationReport {
  schema: '1.0.0';
  id: string;
  spec: { file?: string; schema: string; fingerprints: cs.Fingerprints };
  provider: { id: string; version: string; licence: string };
  blender: { role: 'generation'; pinned: string; used: string; path: string };
  request: cs.BodyRequest;
  result: Record<string, unknown> & {
    geometryHash: string;
    measurements: cs.GeneratedMeasurements;
    integrity: cs.GeneratedIntegrity;
    deformation?: cs.GeneratedDeformation;
    surfaceTargets?: {
      resolved: Array<{ target: string; requested: number; built: number }>;
      separated?: { new: number; steps: number; movedVertices: number; maxMoveMm: number } | null;
    };
  };
  c1: { pass: boolean; checks: cs.Check[] };
  /** mesh integrity against the unproportioned body (providers that build one: mh-skeletal) */
  c4?: { pass: boolean; checks: cs.Check[] };
  /** pose compatibility (generator ≥ 1.2.0) */
  c10?: { pass: boolean; checks: cs.Check[] };
  /** things the build did differently from the request, on purpose (e.g. face targets reduced to stop the surface cutting through itself) */
  warnings: string[];
  /** the same result as a shared artefact record (src/core/generation; docs/UNIVERSAL_GENERATION_ARCHITECTURE.md) */
  artifact?: ArtifactRecord;
  cached: boolean;
  wallMs: number;
}

export const generationDir = generatedBodyDir;

/** Judge a provider's result against its request (pure: tests). */
export function judge(req: cs.BodyRequest, result: GenerationReport['result']) {
  const c1 = cs.c1Checks(req, result.measurements);
  const c4 = result.integrity.selfIntersections ? cs.c4Checks(result.integrity) : undefined;
  const c10 = result.deformation ? cs.c10Checks(result.deformation) : undefined;
  const sep = result.surfaceTargets?.separated;
  const warnings = [
    ...(sep ? [`the surface targets pressed the lips into each other (${sep.new} triangle pairs): ${sep.movedVertices} vertices moved apart by up to ${sep.maxMoveMm} mm`] : []),
    ...(result.surfaceTargets?.resolved ?? []).map((r) => `target ${r.target} built at ${r.built} instead of ${r.requested}: at full weight the surface targets cut the surface through itself`),
  ];
  return {
    c1: { pass: c1.every((c) => c.pass), checks: c1 },
    ...(c4 ? { c4: { pass: c4.every((c) => c.pass), checks: c4 } } : {}),
    ...(c10 ? { c10: { pass: c10.every((c) => c.pass), checks: c10 } } : {}),
    warnings,
  };
}

/** Beside result.json: the key of the generator sources the result was made with (generatorSourceKey). */
export const GENERATOR_SOURCE_KEY_FILE = 'source.key';

/** Beside result.json: the key of the MakeHuman files and the add-on the result was made from (bodyAssetsKey). */
export const BODY_ASSETS_KEY_FILE = 'assets.key';

export const generatorSourceFiles = cs.generatorSourceFiles;
export const generatorSourceKey = cs.generatorSourceKey;

/** The fields of an earlier result.json the reuse decision reads. */
export interface BodyResultFacts {
  requestHash?: unknown;
  generatorVersion?: unknown;
  blender?: unknown;
  files?: { views?: Record<string, unknown> };
}

/** What a body's directory holds from an earlier generation. */
export interface StoredBody {
  /** its result.json */
  result: BodyResultFacts;
  /** the source.key beside it (undefined when there is none) */
  sourceKey?: string;
  /** the assets.key beside it (undefined when there is none) */
  assetsKey?: string;
}

/** What an earlier result must have been made with to be reused now. */
export interface BodyReuseWant {
  requestHash: string;
  /** the provider's version (BODY_PROVIDERS) */
  generatorVersion: string;
  /** the Blender version that would run the provider now */
  blender: string;
  /** the views are asked for: a result without them is made again */
  views: boolean;
  /** generatorSourceKey of the provider's script now */
  sourceKey: string;
  /** bodyAssetsKey of the request now; a stored key without one here (or the reverse) is a difference, never ignored */
  assetsKey?: string;
}

/**
 * Why the earlier result in a body's directory may not be reused, or undefined when it may (pure: tests). It is reused
 * when its request hash, provider version and Blender version are the current ones, it has the views asked for, and
 * the keys of the generator sources and of the assets written beside it are the current ones. A result without a key is
 * never reused: it was made before the key existed, or by a generation that did not finish.
 */
export function bodyReuseRefusal(stored: StoredBody | undefined, want: BodyReuseWant): string | undefined {
  if (!stored) return 'no earlier result';
  const prev = stored.result;
  if (prev.requestHash !== want.requestHash) return `made for request ${String(prev.requestHash)}, not ${want.requestHash}`;
  if (prev.generatorVersion !== want.generatorVersion) return `made by generator ${String(prev.generatorVersion)}, not ${want.generatorVersion}`;
  if (prev.blender !== want.blender) return `made with Blender ${String(prev.blender)}, not ${want.blender}`;
  if (want.views && !Object.keys(prev.files?.views ?? {}).length) return 'made without the views asked for';
  if (stored.sourceKey === undefined) return `no ${GENERATOR_SOURCE_KEY_FILE} beside it (made before generator sources were keyed, or not finished)`;
  if (stored.sourceKey !== want.sourceKey) return `made from other generator sources (key ${stored.sourceKey}, now ${want.sourceKey})`;
  if (stored.assetsKey !== want.assetsKey)
    return stored.assetsKey === undefined
      ? `no ${BODY_ASSETS_KEY_FILE} beside it (made before the assets a body is built from were keyed, or not finished)`
      : `made from other asset files or another add-on version (key ${stored.assetsKey}, now ${want.assetsKey})`;
  return undefined;
}

/**
 * The earlier result in `dir` and the keys beside it (undefined when there is no result). Another run may be generating
 * there: a file it removes meanwhile is a file that is not there, and a result it has not finished writing (no key
 * beside it) is no result.
 */
export function readStoredBody(dir: string): StoredBody | undefined {
  const read = (name: string): string | undefined => {
    try {
      return fs.readFileSync(path.join(dir, name), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  };
  const [sourceKey, assetsKey] = [read(GENERATOR_SOURCE_KEY_FILE)?.trim(), read(BODY_ASSETS_KEY_FILE)?.trim()];
  const text = read('result.json');
  if (text === undefined) return undefined;
  let result: BodyResultFacts;
  try {
    result = JSON.parse(text) as BodyResultFacts;
  } catch (e) {
    if (sourceKey === undefined) return undefined;
    throw e;
  }
  return { result, ...(sourceKey !== undefined ? { sourceKey } : {}), ...(assetsKey !== undefined ? { assetsKey } : {}) };
}

export async function generateBody(
  specInput: unknown,
  opts: {
    specFile?: string;
    outDir?: string;
    views?: boolean;
    /**
     * generate again even when the earlier result could be reused; a string is the reason, logged as `because`; a
     * function is asked once no other run is generating in the directory
     */
    force?: boolean | string | (() => boolean | string);
    log?: Logger;
    env?: NodeJS.ProcessEnv;
    /** stops the Blender that generates, or the wait for another run's: the abort reason is thrown, and nothing is left to reuse */
    signal?: AbortSignal;
    provider?: string;
    index?: string;
  } = {},
): Promise<GenerationReport> {
  const t0 = Date.now();
  const spec = cs.parseCharacterSpec(specInput);
  const assembly = cs.resolve(spec);
  const req = cs.bodyRequest(spec, { skeletalForm: assembly.body.skeletalForm, views: { enabled: opts.views ?? true }, provider: opts.provider });
  const provider = cs.BODY_PROVIDERS[req.provider]!;
  const { install, tried, pinned } = findBlender(loadRenderConfig(), opts.env ?? process.env, provider.blenderRole);
  if (!install) throw new Error(`no Blender ${pinned} for role ${provider.blenderRole} (scripts/setup-blender.sh): ${tried.join('; ') || 'nothing found'}`);
  const dir = opts.outDir ?? generationDir(req.provider === cs.DEFAULT_PROVIDER ? req.id : `${req.id}@${req.provider}`, req.requestHash!);
  fs.mkdirSync(dir, { recursive: true });
  const queued = Date.now();
  const onWait = (holder: DirLockOwner | undefined) => opts.log?.info('waiting for another run that generates this body', { id: req.id, dir, pid: holder?.pid });
  // one run at a time in a body's directory, in this process and across processes: two films that share a character
  // would remove each other's result; the one that waited decides on what the other left, so it uses that body
  const generate = async () => {
    const waitedMs = Date.now() - queued;
    const resultFile = path.join(dir, 'result.json');
    const keyFile = path.join(dir, GENERATOR_SOURCE_KEY_FILE);
    const assetsKeyFile = path.join(dir, BODY_ASSETS_KEY_FILE);
    const script = path.join(paths.root, provider.script);
    // computed before the run: a source or an asset changed while Blender runs is not in these keys, so the next call
    // generates again
    const sourceKey = generatorSourceKey(script);
    const assetsKey = cs.bodyAssetsKey(req, { env: opts.env });
    let cached = false;
    // a forced generation with no earlier result is a first one, and is logged as such
    const force = typeof opts.force === 'function' ? opts.force() : opts.force;
    let refusal: string | undefined = !fs.existsSync(resultFile) ? 'no earlier result' : typeof force === 'string' ? force : 'forced';
    if (!force) {
      const want: BodyReuseWant = { requestHash: req.requestHash!, generatorVersion: provider.version, blender: install.version, views: opts.views ?? true, sourceKey, assetsKey };
      refusal = bodyReuseRefusal(readStoredBody(dir), want);
      cached = refusal === undefined;
    }
    if (!cached) {
      // the keys go first and come back only with a complete result, so an unfinished generation leaves nothing to reuse;
      // the report goes too: it judges the earlier result
      for (const f of [keyFile, assetsKeyFile, resultFile, path.join(dir, 'report.json')]) fs.rmSync(f, { force: true });
      const reqFile = path.join(dir, 'request.json');
      fs.writeFileSync(reqFile, JSON.stringify(req, null, 1));
      opts.log?.info('generating body', { id: req.id, hash: req.requestHash, blender: install.version, sources: sourceKey, assets: assetsKey, because: refusal });
      const run = await runBlender(install.path, script, [reqFile, dir], {
        env: cs.providerEnv(provider, opts.env),
        timeoutMs: 30 * 60_000,
        signal: opts.signal,
        onLine: (l) => {
          if (l.startsWith('FAE_')) opts.log?.info(l);
        },
      });
      if (run.aborted) opts.signal!.throwIfAborted();
      const err = run.lines.find((l) => l.startsWith('FAE_GEN_ERROR'));
      if (run.code !== 0 || !fs.existsSync(resultFile)) throw new Error(`body generation failed (exit ${run.code}): ${err ?? run.lines.slice(-8).join(' | ')}`);
    }
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as GenerationReport['result'];
    if (result.requestHash !== req.requestHash) throw new Error(`result.json in ${dir} belongs to request ${String(result.requestHash)}, not ${req.requestHash}`);
    if (result.generatorVersion !== provider.version)
      throw new Error(`result.json in ${dir} was made by generator ${String(result.generatorVersion)}, but provider ${provider.id} is ${provider.version} (the script and BODY_PROVIDERS disagree)`);
    if (!cached) {
      fs.writeFileSync(assetsKeyFile, assetsKey + '\n');
      fs.writeFileSync(keyFile, sourceKey + '\n');
    }
    const verdict = judge(req, result);
    const report: GenerationReport = {
      schema: '1.0.0',
      id: req.id,
      spec: { ...(opts.specFile ? { file: path.relative(paths.root, path.resolve(opts.specFile)) } : {}), schema: spec.schema, fingerprints: cs.fingerprints(spec) },
      provider: { id: provider.id, version: provider.version, licence: provider.licence },
      blender: { role: provider.blenderRole, pinned, used: install.version, path: install.path },
      request: req,
      result,
      ...verdict,
      cached,
      wallMs: Date.now() - t0 - waitedMs,
    };
    report.artifact = cs.artifacts.bodyArtifact(report);
    writeFileAtomic(path.join(dir, 'report.json'), JSON.stringify(report, null, 2)); // a run that uses this body may be reading it
    if (opts.index) recordInIndexFile(opts.index, [{ record: report.artifact, report: path.join(dir, 'report.json') }]);
    return report;
  };
  return withDirLock(dir, generate, { signal: opts.signal, onWait });
}
