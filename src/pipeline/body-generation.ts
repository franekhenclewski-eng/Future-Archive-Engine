/**
 * Body generation runner (Stage 2 Part II, docs/character-system/BLENDER_GENERATION_PIPELINE.md).
 *
 * character spec → resolve (character engine) → body request (generation.ts) → Blender, role `generation`
 * (config/blender.json) running the provider's script headless → result.json (measurements, integrity, deformation in
 * reference poses, geometry hash, GLB, views) → C1 / C4 / C10 judged here → report.json.
 *
 * Deterministic: equal requests give equal geometry hashes (checked by `character generate --repeat`). Cached: a
 * result is reused when its request hash, provider version and Blender version all match the current ones; any
 * change of the anatomy (spec body, generator) gives a new request hash and so a new build. Clothing is not part of
 * the request, so it never invalidates a body (docs/character-system/BLENDER_GENERATION_PIPELINE.md "Versioning").
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { characterSystem as cs, generatedBodyDir } from '../engines/character/index.js';
import { findBlender, runBlender } from '../engines/cycles/index.js';
import { loadRenderConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import type { ArtifactRecord } from '../core/generation/artifact.js';
import { recordInIndexFile } from './artifact-index.js';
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
}

/**
 * Why the earlier result in a body's directory may not be reused, or undefined when it may (pure: tests). It is reused
 * when its request hash, provider version and Blender version are the current ones and it has the views asked for.
 */
export function bodyReuseRefusal(stored: StoredBody | undefined, want: BodyReuseWant): string | undefined {
  if (!stored) return 'no earlier result';
  const prev = stored.result;
  if (prev.requestHash !== want.requestHash) return `made for request ${String(prev.requestHash)}, not ${want.requestHash}`;
  if (prev.generatorVersion !== want.generatorVersion) return `made by generator ${String(prev.generatorVersion)}, not ${want.generatorVersion}`;
  if (prev.blender !== want.blender) return `made with Blender ${String(prev.blender)}, not ${want.blender}`;
  if (want.views && !Object.keys(prev.files?.views ?? {}).length) return 'made without the views asked for';
  return undefined;
}

/** The earlier result in `dir` (undefined when there is none). */
export function readStoredBody(dir: string): StoredBody | undefined {
  const resultFile = path.join(dir, 'result.json');
  if (!fs.existsSync(resultFile)) return undefined;
  return { result: JSON.parse(fs.readFileSync(resultFile, 'utf8')) as BodyResultFacts };
}

export async function generateBody(
  specInput: unknown,
  opts: { specFile?: string; outDir?: string; views?: boolean; force?: boolean; log?: Logger; env?: NodeJS.ProcessEnv; provider?: string; index?: string } = {},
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
  const resultFile = path.join(dir, 'result.json');
  let cached = false;
  if (!opts.force) {
    const want: BodyReuseWant = { requestHash: req.requestHash!, generatorVersion: provider.version, blender: install.version, views: opts.views ?? true };
    cached = bodyReuseRefusal(readStoredBody(dir), want) === undefined;
  }
  if (!cached) {
    fs.rmSync(resultFile, { force: true });
    const reqFile = path.join(dir, 'request.json');
    fs.writeFileSync(reqFile, JSON.stringify(req, null, 1));
    opts.log?.info('generating body', { id: req.id, hash: req.requestHash, blender: install.version });
    const env = Object.fromEntries(Object.entries(provider.env ?? {}).map(([k, v]) => [k, opts.env?.[k] ?? process.env[k] ?? v.replace(/^~(?=\/)/, os.homedir())]));
    const run = await runBlender(install.path, path.join(paths.root, provider.script), [reqFile, dir], {
      env,
      timeoutMs: 30 * 60_000,
      onLine: (l) => {
        if (l.startsWith('FAE_')) opts.log?.info(l);
      },
    });
    const err = run.lines.find((l) => l.startsWith('FAE_GEN_ERROR'));
    if (run.code !== 0 || !fs.existsSync(resultFile)) throw new Error(`body generation failed (exit ${run.code}): ${err ?? run.lines.slice(-8).join(' | ')}`);
  }
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as GenerationReport['result'];
  if (result.requestHash !== req.requestHash) throw new Error(`result.json in ${dir} belongs to request ${String(result.requestHash)}, not ${req.requestHash}`);
  if (result.generatorVersion !== provider.version)
    throw new Error(`result.json in ${dir} was made by generator ${String(result.generatorVersion)}, but provider ${provider.id} is ${provider.version} (the script and BODY_PROVIDERS disagree)`);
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
    wallMs: Date.now() - t0,
  };
  report.artifact = cs.artifacts.bodyArtifact(report);
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  if (opts.index) recordInIndexFile(opts.index, [{ record: report.artifact, report: path.join(dir, 'report.json') }]);
  return report;
}
