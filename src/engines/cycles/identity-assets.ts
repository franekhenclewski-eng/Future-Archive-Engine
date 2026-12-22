/**
 * Identity assets: the Blender builder's output for one cinematic identity, made once and reused by every renderer.
 *
 *   output/_assets/identities/<identity>-<identityHash>-<sourceHash>/
 *     model.glb          skinned model (body, costume, helmet) in the reference pose P0, shared material spec
 *     measurements.json  reference measurements taken in P0 (identity_asset.py) and the bent knee (identity-knee.ts)
 *
 * The directory name (character identity-build.ts) is the cache key: a changed definition (identity hash) or a changed
 * builder (source hash of the Python files that shape the character) makes a new asset; nothing is overwritten. The GLB is
 * ~6 MB per identity and is never committed (docs/ASSET_STRATEGY.md); the measurements are, as
 * src/engines/character/measurements.json (`fae characters measure`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { outputTail, paths } from '../../core/paths.js';
import type { Logger } from '../../core/logger.js';
import { IDENTITY_SOURCES, identityAssetBase, identityAssetName, identityHash, identitySourceHash, type CharacterDef } from '../character/index.js';
import { PY_DIR, runBlender } from './blender.js';
import { identityKnee } from './identity-knee.js';
import { identitySole } from './identity-sole.js';

/** The build's name and what it is made from (the character engine's: its measurements name the same build). */
export { IDENTITY_SOURCES, identityAssetName, identitySourceHash };

export const IDENTITY_ASSET_ROOT = () => path.join(paths.output, '_assets', 'identities');

export interface IdentityAsset {
  name: string;
  dir: string;
  glb: string;
  measurements: string;
}

export function identityAsset(def: CharacterDef, sourceHash?: string): IdentityAsset {
  const name = identityAssetName(def, sourceHash);
  const dir = path.join(IDENTITY_ASSET_ROOT(), name);
  return { name, dir, glb: path.join(dir, 'model.glb'), measurements: path.join(dir, 'measurements.json') };
}

export function identityAssetReady(a: IdentityAsset): boolean {
  return fs.existsSync(a.glb) && fs.existsSync(a.measurements);
}

/**
 * Add to an asset's measurements what is read from the finished model, not by the builder: the front of the bent knee
 * (identity-knee.ts), the soles and the direction of the knees (identity-sole.ts). An asset that was built before gets
 * them too, without Blender.
 */
export function recordFromModel(dir: string): void {
  const file = path.join(dir, 'measurements.json');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const glb = path.join(dir, 'model.glb');
  const bytes = fs.readFileSync(glb);
  const { foot } = doc.measurements;
  const read = { knee: identityKnee(glb, bytes), ...(foot ? identitySole(glb, bytes, foot) : {}) };
  if (Object.entries(read).every(([k, v]) => JSON.stringify(doc.measurements[k]) === JSON.stringify(v))) return;
  Object.assign(doc.measurements, read);
  fs.writeFileSync(`${file}.partial-${process.pid}`, JSON.stringify(doc, null, 2));
  fs.renameSync(`${file}.partial-${process.pid}`, file);
}

/**
 * Build the asset with Blender unless it exists. Written to a temporary directory and renamed when complete. `signal`
 * stops the Blender that builds it: the temporary directory is removed and the abort reason is thrown. Two runs that
 * need the same asset may build it at once: each build has its own directory, and the asset finished first stays.
 */
export async function ensureIdentityAsset(def: CharacterDef, blender: string, log?: Logger, signal?: AbortSignal): Promise<IdentityAsset> {
  if (!def.cinematic) throw new Error(`${def.id} has no cinematic identity`);
  const a = identityAsset(def);
  if (identityAssetReady(a)) {
    recordFromModel(a.dir);
    return a;
  }
  const tmp = `${a.dir}.partial-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const t0 = Date.now();
  log?.info('building identity asset', { identity: def.id, asset: a.name });
  // a generated body is not in identities.json: the record goes with the call (the shot adapter does the same)
  const args = [def.id, tmp];
  if (def.cinematic.generated) {
    fs.mkdirSync(tmp, { recursive: true });
    const recFile = path.join(tmp, 'record.json');
    fs.writeFileSync(recFile, JSON.stringify({ height: def.height, identityHash: identityHash(def), cinematic: def.cinematic }));
    args.push(recFile);
  }
  const run = await runBlender(blender, path.join(PY_DIR, 'identity_asset.py'), args, {
    onLine: (l) => /^(Traceback|Error)/.test(l) && log?.warn('blender', { line: l.slice(0, 300) }),
    signal,
  });
  if (run.code !== 0 || !fs.existsSync(path.join(tmp, 'model.glb'))) {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (run.aborted) signal!.throwIfAborted();
    throw new Error(`identity asset ${def.id}: blender exit ${run.code}: ${outputTail(run.lines.slice(-10).join(' | '), 1200, ' | ')}`);
  }
  recordFromModel(tmp);
  publish(tmp, a);
  log?.info('identity asset built', { identity: def.id, seconds: Math.round((Date.now() - t0) / 1000), bytes: fs.statSync(a.glb).size });
  // keep the asset just built even if the sources changed during the build (its name was fixed when it started;
  // recomputing it here once deleted the model this very run was about to serve)
  const pruned = pruneSuperseded(def, a.name);
  if (pruned.length) log?.info('removed superseded identity assets', { identity: def.id, removed: pruned });
  return a;
}

/** Delete every complete asset of this identity except `keep` (the one just built); returns the names removed. */
export function pruneSuperseded(def: CharacterDef, keep: string, root = IDENTITY_ASSET_ROOT()): string[] {
  const pruned = staleIdentityAssets(def, root, keep);
  for (const old of pruned) fs.rmSync(path.join(root, old), { recursive: true, force: true });
  return pruned;
}

/** Move a finished build to its place. A complete asset there (another run built it meanwhile) stays: a shot may read it. */
function publish(built: string, a: IdentityAsset): void {
  try {
    fs.renameSync(built, a.dir); // fails when files are there
  } catch {
    if (identityAssetReady(a)) {
      fs.rmSync(built, { recursive: true, force: true });
      return;
    }
    fs.rmSync(a.dir, { recursive: true, force: true });
    fs.renameSync(built, a.dir);
  }
}

/**
 * Complete assets of the same identity that the current definition and builder no longer produce (~6 MB each).
 * They are a rebuildable cache, never an approved output; a shot rendered from one keeps its own cache key.
 * Partial builds (`.partial-<pid>-<random>`) are left to their process.
 */
export function staleIdentityAssets(def: CharacterDef, root = IDENTITY_ASSET_ROOT(), current = identityAssetName(def)): string[] {
  if (!fs.existsSync(root)) return [];
  // the base must match exactly: a prefix test once took `ana-b-…` (another identity) for a stale asset of `ana`
  const base = identityAssetBase(def);
  return fs.readdirSync(root).filter((n) => n !== current && !n.includes('.partial-') && /^[a-z0-9-]+-[0-9a-f]{16}-[0-9a-f]{12}$/.test(n) && n.slice(0, -30) === base);
}
