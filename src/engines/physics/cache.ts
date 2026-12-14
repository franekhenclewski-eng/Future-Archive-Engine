/**
 * Simulation cache: a result is stored under output/_physics/<world id>/<input fingerprint>/result.json and reused
 * when the same spec, solver, settings, materials and engine version are simulated again (the fingerprint covers all
 * of them: fingerprint.ts). FAE_PHYSICS_CACHE=off always re-simulates. The cache is output: it never goes into git.
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../../core/paths.js';
import { parseWorld, PHYSICS_CONTRACT, type SimulationResult } from './contracts.js';
import { inputFingerprint } from './fingerprint.js';
import { rapierAdapter } from './adapters/rapier.js';
import { simulate, type SimulateOptions } from './simulate.js';

export const PHYSICS_OUTPUT = '_physics';

export function physicsDir(worldId: string, fingerprint: string, root = paths.output): string {
  return path.join(root, PHYSICS_OUTPUT, worldId, fingerprint);
}

export function cacheEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.FAE_PHYSICS_CACHE ?? '').toLowerCase() !== 'off';
}

export interface CachedRun {
  result: SimulationResult;
  dir: string;
  /** true when the stored result was reused instead of simulating */
  reused: boolean;
}

/** Simulate, or reuse a stored result with the same input fingerprint. Checkpoint/resume runs are not cached. */
export async function simulateCached(input: unknown, opts: Omit<SimulateOptions, 'resume' | 'checkpointSteps' | 'onCheckpoint'> & { root?: string; cache?: boolean } = {}): Promise<CachedRun> {
  const spec = parseWorld(input);
  const adapter = opts.adapter ?? rapierAdapter;
  const fingerprint = inputFingerprint(spec, adapter.identity);
  const dir = physicsDir(spec.id, fingerprint, opts.root);
  const file = path.join(dir, 'result.json');
  const useCache = opts.cache ?? cacheEnabled();
  if (useCache && fs.existsSync(file)) {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as SimulationResult;
    // a stored result from another contract or a different fingerprint is ignored, never trusted
    if (stored.schema === PHYSICS_CONTRACT && stored.fingerprint === fingerprint) return { result: stored, dir, reused: true };
  }
  const result = await simulate(spec, { adapter });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(spec, null, 2) + '\n');
  fs.writeFileSync(file, JSON.stringify(result) + '\n');
  return { result, dir, reused: false };
}
