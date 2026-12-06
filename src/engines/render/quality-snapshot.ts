/**
 * Prints the current quality-profile snapshot (docs/QUALITY_PROFILES.md): every Three.js tier and every Cycles
 * profile of config/render.json with its version and content hash, appended to the history in
 * quality-snapshots.json. Run after publishing a new profile version:
 *   npx tsx src/engines/render/quality-snapshot.ts > src/engines/render/quality-snapshots.json
 * Cycles profile versions live here (config/render.json carries the settings only): pass --bump=<profile>@<version>
 * for a changed Cycles profile.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRenderConfig } from '../../core/config.js';
import { QUALITY, QUALITY_ORDER, QUALITY_VERSIONS, profileHash } from './profiles.js';

export interface ProfileVersion {
  version: string;
  hash: string;
}
export interface QualitySnapshots {
  threejs: Record<string, ProfileVersion[]>;
  cycles: Record<string, ProfileVersion[]>;
}

export const SNAPSHOT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'quality-snapshots.json');

export function readSnapshots(file = SNAPSHOT_FILE): QualitySnapshots {
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as QualitySnapshots) : { threejs: {}, cycles: {} };
}

/** The snapshot with the current profiles appended where their hash is new. */
export function nextSnapshots(prev: QualitySnapshots, bumps: Record<string, string> = {}): QualitySnapshots {
  const add = (hist: ProfileVersion[] = [], v: ProfileVersion): ProfileVersion[] => (hist.at(-1)?.hash === v.hash ? hist : [...hist, v]);
  const threejs: QualitySnapshots['threejs'] = {};
  for (const q of QUALITY_ORDER) threejs[q] = add(prev.threejs[q], { version: QUALITY_VERSIONS[q], hash: profileHash(QUALITY[q]) });
  const cycles: QualitySnapshots['cycles'] = {};
  for (const [name, spec] of Object.entries(loadRenderConfig().cycles.profiles)) {
    if (!spec) continue;
    const hist = prev.cycles[name];
    cycles[name] = add(hist, { version: bumps[name] ?? hist?.at(-1)?.version ?? '1.0.0', hash: profileHash(spec) });
  }
  return { threejs, cycles };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bumps = Object.fromEntries(process.argv.filter((a) => a.startsWith('--bump=')).map((a) => a.slice(7).split('@') as [string, string]));
  process.stdout.write(JSON.stringify(nextSnapshots(readSnapshots(), bumps), null, 2) + '\n');
}
