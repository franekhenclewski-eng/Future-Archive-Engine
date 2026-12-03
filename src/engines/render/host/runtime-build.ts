/**
 * Builds the browser runtime bundle on demand and caches it by source hash,
 * so a fresh cloud session rebuilds automatically and an unchanged tree
 * costs nothing.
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

export async function ensureRuntimeBuilt(log?: Logger): Promise<string> {
  const hash = runtimeSourceHash();
  const stamp = path.join(paths.runtimeDist, '.build-hash');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === hash) return hash;
  log?.info('building 3D runtime bundle', { hash });
  const { build } = await import('vite');
  await build({ configFile: path.join(paths.root, 'vite.runtime.config.ts'), logLevel: 'warn' });
  fs.writeFileSync(stamp, hash);
  return hash;
}
