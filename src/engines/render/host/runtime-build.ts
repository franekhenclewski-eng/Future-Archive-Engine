/**
 * Builds the browser runtime bundle on demand and caches it by source hash,
 * so a fresh cloud session rebuilds automatically and an unchanged tree
 * costs nothing.
 *
 * Two hashes:
 *  - source hash: decides whether to rebuild (any file the bundle could include).
 *  - bundle hash: the sha256 of the *built* files. This is what render cache keys use, so an edit that does not
 *    change the bundle (a comment, a Node-only module in src/core) does not invalidate rendered shots.
 *    The Vite build is deterministic (verified: two builds of one tree are byte-identical).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { paths } from '../../../core/paths.js';
import type { Logger } from '../../../core/logger.js';

const SOURCE_DIRS = ['src/engines/render/runtime', 'src/engines/render/library', 'src/engines/character', 'src/core', 'assets/fonts'];

function listFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? listFiles(p) : [p];
  });
}

export function runtimeSourceHash(): string {
  const h = crypto.createHash('sha256');
  for (const d of SOURCE_DIRS) {
    for (const f of listFiles(path.join(paths.root, d)).sort()) {
      h.update(path.relative(paths.root, f));
      h.update(fs.readFileSync(f));
    }
  }
  h.update(fs.readFileSync(path.join(paths.root, 'vite.runtime.config.ts')));
  return h.digest('hex').slice(0, 16);
}

/** sha256 (16 hex) of the built runtime files, excluding the stamp. */
export function runtimeBundleHash(dir = paths.runtimeDist): string {
  const h = crypto.createHash('sha256');
  for (const f of listFiles(dir)
    .filter((f) => path.basename(f) !== STAMP)
    .sort()) {
    h.update(path.relative(dir, f));
    h.update(fs.readFileSync(f));
  }
  return h.digest('hex').slice(0, 16);
}

const STAMP = '.build-hash';

/** Build the runtime if its sources changed. Returns the *bundle* hash (the render cache key component). */
/** Is the built runtime bundle current (ensureRuntimeBuilt would not rebuild it)? */
export function runtimeBuildCurrent(): boolean {
  const stamp = path.join(paths.runtimeDist, STAMP);
  if (!fs.existsSync(stamp)) return false;
  const [stampSource, stampBundle] = fs.readFileSync(stamp, 'utf8').trim().split(/\s+/);
  return stampSource === runtimeSourceHash() && !!stampBundle && runtimeBundleHash() === stampBundle;
}

export async function ensureRuntimeBuilt(log?: Logger): Promise<string> {
  const source = runtimeSourceHash();
  const stamp = path.join(paths.runtimeDist, STAMP);
  if (fs.existsSync(stamp)) {
    const [stampSource, stampBundle] = fs.readFileSync(stamp, 'utf8').trim().split(/\s+/);
    // the stamp is trusted only if the files on disk still match the bundle hash it recorded
    if (stampSource === source && stampBundle && runtimeBundleHash() === stampBundle) return stampBundle;
  }
  log?.info('building 3D runtime bundle', { source });
  const { build } = await import('vite');
  await build({ configFile: path.join(paths.root, 'vite.runtime.config.ts'), logLevel: 'warn' });
  const bundle = runtimeBundleHash();
  fs.writeFileSync(stamp, `${source} ${bundle}\n`);
  log?.info('runtime bundle ready', { source, bundle });
  return bundle;
}
