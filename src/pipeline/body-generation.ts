/**
 * Body generation runner (internal Stage 2 Part II, global stage 3;
 * docs/character-system/BLENDER_GENERATION_PIPELINE.md).
 *
 * character spec → resolve (character engine) → body request (generation.ts) → Blender, role `generation`
 * (config/blender.json) running the provider's script headless → result.json (measurements, integrity, deformation in
 * reference poses, geometry hash, GLB, views) → C1 / C4 / C10 judged here → report.json.
 *
 * Deterministic: equal requests give equal geometry hashes (checked by `character generate --repeat`). Cached: a
 * result is reused when its request hash, provider version and Blender version all match the current ones and the
 * provider's script and the Python modules it imports are the ones it was made with (`source.key` beside result.json,
 * generatorSourceKey); any change of the anatomy (spec body, generator) gives a new request hash and so a new build.
 * Clothing is not part of the request, so it never invalidates a body (docs/character-system/
 * BLENDER_GENERATION_PIPELINE.md "Versioning").
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { characterSystem as cs, generatedBodyDir } from '../engines/character/index.js';
import { PY_DIR, findBlender, runBlender } from '../engines/cycles/index.js';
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

/** Beside result.json: the key of the generator sources the result was made with (generatorSourceKey). */
export const GENERATOR_SOURCE_KEY_FILE = 'source.key';

/** A Python import statement at any depth: `from x import …` (group 1) or `import x, y as z` (group 2). */
const PY_IMPORT = /^[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import|import[ \t]+([\w., \t]+))/gm;

/**
 * The files a provider's Blender script runs: the script, every module it imports statically (`import x`,
 * `from x import …`, at any depth, followed transitively) that its own folder or one of `importDirs` holds, and every
 * .json beside a module found (data the modules read). This is the rule of the Cycles render key (cyclesSourceFiles),
 * over more than one folder: body_gen.py puts the Cycles adapter's folder on sys.path and imports `mh` and
 * `identity_asset` from it. Modules loaded by name at run time (importlib) are not followed; a module that two folders
 * hold is taken from both. Each file is named by the index of its folder (0 = the script's own, then `importDirs`) and
 * its name, so the list, and the key, are the same wherever the checkout is.
 */
export function generatorSourceFiles(script: string, importDirs: readonly string[] = [PY_DIR]): Array<{ dir: number; name: string; file: string }> {
  const dirs = [path.dirname(path.resolve(script)), ...importDirs.map((d) => path.resolve(d))];
  const modules = dirs.map((d) => new Set(fs.readdirSync(d).filter((f) => f.endsWith('.py'))));
  const found = new Map<string, { dir: number; name: string; file: string }>();
  const add = (dir: number, name: string) => {
    const file = path.join(dirs[dir]!, name);
    if (found.has(file)) return false;
    found.set(file, { dir, name, file });
    return true;
  };
  add(0, path.basename(script));
  const queue = [path.resolve(script)];
  while (queue.length) {
    const src = fs.readFileSync(queue.pop()!, 'utf8');
    for (const m of src.matchAll(PY_IMPORT)) {
      const names = m[1] ? [m[1]] : m[2]!.split(',').map((x) => x.trim().split(/\s+/)[0]!);
      for (const n of names) {
        const py = `${n.split('.')[0]}.py`;
        modules.forEach((set, i) => {
          if (set.has(py) && add(i, py)) queue.push(path.join(dirs[i]!, py));
        });
      }
    }
  }
  const used = new Set([...found.values()].map((f) => f.dir));
  for (const i of used) for (const f of fs.readdirSync(dirs[i]!).filter((x) => x.endsWith('.json'))) add(i, f);
  return [...found.values()].sort((a, b) => a.dir - b.dir || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Hash of the files a provider's script runs (generatorSourceFiles): their folder index, name and bytes. A changed
 * comment changes it, as it changes the Cycles render key: the rule is "the same bytes", not "the same geometry".
 */
export function generatorSourceKey(script: string, importDirs?: readonly string[]): string {
  const h = crypto.createHash('sha256');
  for (const f of generatorSourceFiles(script, importDirs)) {
    h.update(`${f.dir}/${f.name}\n`);
    h.update(fs.readFileSync(f.file));
  }
  return h.digest('hex').slice(0, 16);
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
  /** the source.key beside it (undefined when there is none) */
  sourceKey?: string;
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
}

/**
 * Why the earlier result in a body's directory may not be reused, or undefined when it may (pure: tests). It is reused
 * when its request hash, provider version and Blender version are the current ones, it has the views asked for, and
 * the key of the generator sources written beside it is the current one. A result without a key is never reused: it
 * was made before the key existed, or by a generation that did not finish.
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
  return undefined;
}

/** The earlier result in `dir` and the source key beside it (undefined when there is no result). */
export function readStoredBody(dir: string): StoredBody | undefined {
  const resultFile = path.join(dir, 'result.json');
  if (!fs.existsSync(resultFile)) return undefined;
  const keyFile = path.join(dir, GENERATOR_SOURCE_KEY_FILE);
  return {
    result: JSON.parse(fs.readFileSync(resultFile, 'utf8')) as BodyResultFacts,
    ...(fs.existsSync(keyFile) ? { sourceKey: fs.readFileSync(keyFile, 'utf8').trim() } : {}),
  };
}

export async function generateBody(
  specInput: unknown,
  opts: {
    specFile?: string;
    outDir?: string;
    views?: boolean;
    /** generate again even when the earlier result could be reused; a string is the reason, logged as `because` */
    force?: boolean | string;
    log?: Logger;
    env?: NodeJS.ProcessEnv;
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
  const resultFile = path.join(dir, 'result.json');
  const keyFile = path.join(dir, GENERATOR_SOURCE_KEY_FILE);
  const script = path.join(paths.root, provider.script);
  // computed before the run: a source edited while Blender runs is not in this key, so the next call generates again
  const sourceKey = generatorSourceKey(script);
  let cached = false;
  // a forced generation with no earlier result is a first one, and is logged as such
  let refusal: string | undefined = !fs.existsSync(resultFile) ? 'no earlier result' : typeof opts.force === 'string' ? opts.force : 'forced';
  if (!opts.force) {
    const want: BodyReuseWant = { requestHash: req.requestHash!, generatorVersion: provider.version, blender: install.version, views: opts.views ?? true, sourceKey };
    refusal = bodyReuseRefusal(readStoredBody(dir), want);
    cached = refusal === undefined;
  }
  if (!cached) {
    // the key goes first and comes back only with a complete result, so an unfinished generation leaves nothing to reuse
    fs.rmSync(keyFile, { force: true });
    fs.rmSync(resultFile, { force: true });
    const reqFile = path.join(dir, 'request.json');
    fs.writeFileSync(reqFile, JSON.stringify(req, null, 1));
    opts.log?.info('generating body', { id: req.id, hash: req.requestHash, blender: install.version, sources: sourceKey, because: refusal });
    const env = Object.fromEntries(Object.entries(provider.env ?? {}).map(([k, v]) => [k, opts.env?.[k] ?? process.env[k] ?? v.replace(/^~(?=\/)/, os.homedir())]));
    const run = await runBlender(install.path, script, [reqFile, dir], {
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
  if (!cached) fs.writeFileSync(keyFile, sourceKey + '\n');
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
