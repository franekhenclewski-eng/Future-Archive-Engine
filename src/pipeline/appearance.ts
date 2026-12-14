/**
 * Appearance runner (experimental, opt-in; docs/character-system/CLOTHING_FIT_SYSTEM.md).
 *
 * generated body (result.json + request.json) + appearance spec → asset validation (asset-import.ts: every file
 * parsed as data, licence and fingerprints recorded) → request (appearance.ts) → Blender, role `generation`, running
 * appearance_gen.py → appearance.json → checks → report.json. Nothing here is reachable from a production.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { characterSystem as cs } from '../engines/character/index.js';
import { findBlender, runBlender } from '../engines/cycles/index.js';
import { loadRenderConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { artifactKey, type ArtifactRecord } from '../core/generation/artifact.js';
import { recordInIndexFile } from './artifact-index.js';
import type { Logger } from '../core/logger.js';

type AppearanceCheck = cs.appearance.AppearanceCheck;
type AppearanceRequest = cs.appearance.AppearanceRequest;
type AppearanceResult = cs.appearance.AppearanceResult;
type AppearanceSpec = cs.appearance.AppearanceSpec;
type ImportFinding = cs.assetImport.ImportFinding;
const { crossCheck, isContainedPath, validateMhclo, validateMhmat, validateObj } = cs.assetImport;

export const makehumanRoot = () => process.env.FAE_MAKEHUMAN_DIR ?? path.join(paths.root, 'assets', 'cache', 'makehuman');
const SCRIPT = 'src/engines/character/generation/blender/appearance_gen.py';

const sha256 = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

export interface AssetProvenance {
  item: string;
  files: Array<{ path: string; sha256: string }>;
  licence?: string;
  ignored: string[];
}

/** Validate every file an appearance request will read. Errors stop the run; nothing in an asset is executed. */
export function validateAppearanceAssets(req: AppearanceRequest, root = makehumanRoot()): { findings: ImportFinding[]; provenance: AssetProvenance[] } {
  const proxies = path.join(root, 'proxies');
  const findings: ImportFinding[] = [];
  const provenance: AssetProvenance[] = [];
  const baseVertices = fs
    .readFileSync(path.join(root, 'base.obj'), 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('v ')).length;
  const need = (rel: string, item: string): string | undefined => {
    if (!isContainedPath(rel)) {
      findings.push({ file: rel, severity: 'error', message: `${item}: path leaves the asset root` });
      return undefined;
    }
    const f = path.join(proxies, rel);
    if (!fs.existsSync(f)) {
      findings.push({ file: rel, severity: 'error', message: `${item}: missing (scripts/fetch-makehuman.sh --appearance)` });
      return undefined;
    }
    return f;
  };
  for (const it of req.items) {
    const p: AssetProvenance = { item: it.id, files: [], ignored: [] };
    const clo = need(it.mhclo, it.id);
    if (clo) {
      const m = validateMhclo(it.mhclo, fs.readFileSync(clo, 'utf8'), baseVertices);
      findings.push(...m.findings);
      p.licence = m.summary.licence;
      p.files.push({ path: it.mhclo, sha256: sha256(clo) });
      const dir = path.dirname(it.mhclo);
      if (m.summary.objFile) {
        const objRel = `${dir}/${m.summary.objFile}`;
        const obj = need(objRel, it.id);
        if (obj) {
          const o = validateObj(objRel, fs.readFileSync(obj, 'utf8'));
          findings.push(...o.findings, ...crossCheck(m.summary, o.summary, it.mhclo));
          p.files.push({ path: objRel, sha256: sha256(obj) });
        }
      }
      if (m.summary.material) {
        const matRel = path.posix.normalize(`${dir}/${m.summary.material}`);
        const mat = need(matRel, it.id);
        if (mat) {
          const mm = validateMhmat(matRel, fs.readFileSync(mat, 'utf8'));
          findings.push(...mm.findings);
          p.ignored.push(...mm.summary.ignored);
          p.files.push({ path: matRel, sha256: sha256(mat) });
        }
      }
    }
    for (const t of [it.material.diffuse, it.material.normal].filter((x): x is string => !!x)) {
      const f = need(t, it.id);
      if (f) p.files.push({ path: t, sha256: sha256(f) });
    }
    provenance.push(p);
  }
  if (req.skin) {
    const f = need(req.skin.diffuse, 'skin');
    if (f) provenance.push({ item: 'skin', files: [{ path: req.skin.diffuse, sha256: sha256(f) }], licence: 'CC0-1.0', ignored: [] });
  }
  if (req.eyes) need(`eyes/materials/${req.eyes}_eye.png`, 'eyes');
  return { findings, provenance };
}

/** Beside appearance.json: the key of the asset files it was built from (appearanceAssetsKey). */
export const APPEARANCE_ASSETS_KEY_FILE = 'assets.key';

/**
 * Key of the asset files an appearance is built from: every file the validation hashed (provenance) and the eye
 * texture. A file changed at the same path changes the key, while the request hash, which names paths only, does not.
 */
export function appearanceAssetsKey(req: AppearanceRequest, provenance: AssetProvenance[], root = makehumanRoot()): string {
  const files = provenance.flatMap((p) => p.files.map((f) => `${p.item}\t${f.path}\t${f.sha256}`));
  if (req.eyes) {
    const rel = `eyes/materials/${req.eyes}_eye.png`;
    const f = path.join(root, 'proxies', rel);
    files.push(`eyes\t${rel}\t${fs.existsSync(f) ? sha256(f) : 'missing'}`);
  }
  return crypto.createHash('sha256').update(files.join('\n')).digest('hex');
}

/**
 * Whether the appearance.json in `dir` may be reused: the same request, appearance version and Blender, built from the
 * same asset files (the key written beside it; a result without one is built again).
 */
export function reusableAppearance(dir: string, requestHash: string | undefined, blender: string, assetsKey: string): boolean {
  const out = path.join(dir, 'appearance.json');
  const keyFile = path.join(dir, APPEARANCE_ASSETS_KEY_FILE);
  if (!fs.existsSync(out) || !fs.existsSync(keyFile)) return false;
  const prev = JSON.parse(fs.readFileSync(out, 'utf8'));
  return (
    requestHash !== undefined &&
    prev.requestHash === requestHash &&
    prev.version === cs.appearance.APPEARANCE_VERSION &&
    prev.blender === blender &&
    fs.readFileSync(keyFile, 'utf8').trim() === assetsKey
  );
}

export interface AppearanceReport {
  schema: '0.1.0';
  id: string;
  body: { id: string; dir: string; geometryHash: string };
  request: AppearanceRequest;
  assets: { findings: ImportFinding[]; provenance: AssetProvenance[] };
  result: AppearanceResult;
  checks: AppearanceCheck[];
  pass: boolean;
  fingerprint: string;
  /** the same result as a shared artefact record, depending on the body's record when the body has a report */
  artifact?: ArtifactRecord;
  blender: string;
  cached: boolean;
  wallMs: number;
}

/** Read a generated body's directory (output/_characters/<id>/<requestHash>) as the body an appearance depends on. */
export function bodyRef(bodyDir: string): cs.appearance.BodyRef {
  const result = JSON.parse(fs.readFileSync(path.join(bodyDir, 'result.json'), 'utf8'));
  const request = JSON.parse(fs.readFileSync(path.join(bodyDir, 'request.json'), 'utf8'));
  return { id: result.id ?? request.id, generatorVersion: result.generatorVersion, geometryHash: result.geometryHash, request, factors: result.factors };
}

export async function dressBody(
  spec: AppearanceSpec,
  bodyDir: string,
  opts: { outDir?: string; force?: boolean; log?: Logger; env?: NodeJS.ProcessEnv; index?: string } = {},
): Promise<AppearanceReport> {
  const t0 = Date.now();
  const body = bodyRef(bodyDir);
  const req = cs.appearance.appearanceRequest(spec, body);
  const assets = validateAppearanceAssets(req);
  const errors = assets.findings.filter((f) => f.severity === 'error');
  if (errors.length) throw new Error(`appearance ${spec.id}: asset validation failed: ${errors.map((e) => `${e.file}: ${e.message}`).join('; ')}`);
  const { install, tried, pinned } = findBlender(loadRenderConfig(), opts.env ?? process.env, 'generation');
  if (!install) throw new Error(`no Blender ${pinned} for role generation: ${tried.join('; ') || 'nothing found'}`);
  const dir = opts.outDir ?? path.join(bodyDir, 'appearance', `${spec.id}-${req.requestHash}`);
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'appearance.json');
  const keyFile = path.join(dir, APPEARANCE_ASSETS_KEY_FILE);
  const assetsKey = appearanceAssetsKey(req, assets.provenance);
  const cached = !opts.force && reusableAppearance(dir, req.requestHash, install.version, assetsKey);
  if (!cached) {
    fs.rmSync(out, { force: true });
    fs.rmSync(keyFile, { force: true });
    const reqFile = path.join(dir, 'request.json');
    fs.writeFileSync(reqFile, JSON.stringify(req, null, 1));
    opts.log?.info('dressing body', { id: spec.id, body: body.geometryHash, blender: install.version });
    const run = await runBlender(install.path, path.join(paths.root, SCRIPT), [reqFile, dir], {
      env: { FAE_MAKEHUMAN_DIR: makehumanRoot() },
      timeoutMs: 60 * 60_000,
      onLine: (l) => {
        if (l.startsWith('FAE_')) opts.log?.info(l);
      },
    });
    const err = run.lines.find((l) => l.startsWith('FAE_APPEARANCE_ERROR'));
    if (run.code !== 0 || !fs.existsSync(out)) throw new Error(`appearance failed (exit ${run.code}): ${err ?? run.lines.slice(-8).join(' | ')}`);
    fs.writeFileSync(keyFile, assetsKey + '\n');
  }
  const result = JSON.parse(fs.readFileSync(out, 'utf8')) as AppearanceResult;
  const checks = cs.appearance.appearanceChecks(req, result);
  const report: AppearanceReport = {
    schema: '0.1.0',
    id: spec.id,
    body: { id: body.id, dir: path.relative(paths.root, bodyDir), geometryHash: body.geometryHash },
    request: req,
    assets,
    result,
    checks,
    pass: checks.every((c) => c.pass),
    fingerprint: cs.appearance.appearanceFingerprint(req, result),
    blender: install.version,
    cached,
    wallMs: Date.now() - t0,
  };
  const bodyReport = path.join(bodyDir, 'report.json');
  const bodyArtifact = fs.existsSync(bodyReport) ? (JSON.parse(fs.readFileSync(bodyReport, 'utf8')).artifact as ArtifactRecord | undefined) : undefined;
  if (bodyArtifact) {
    const bk = artifactKey(bodyArtifact);
    const licences = Object.fromEntries(assets.provenance.filter((p) => p.licence).map((p) => [p.item, p.licence!]));
    report.artifact = cs.artifacts.appearanceArtifact(req, result, checks, bk, { [bk]: bodyArtifact.fingerprint }, licences);
  }
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  if (opts.index && report.artifact)
    recordInIndexFile(opts.index, [
      ...cs.artifacts.appearanceMaterials(req).map((record) => ({ record })),
      ...(bodyArtifact ? [{ record: bodyArtifact, report: bodyReport }] : []),
      { record: report.artifact, report: path.join(dir, 'report.json') },
    ]);
  return report;
}
