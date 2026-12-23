/**
 * Render cache and resource control for the pipeline:
 *
 *  - visualShotKey: the content hash of everything that changes a shot's *pixels*. Narration, captions,
 *    overlays (burned in at compose), audio, beats, descriptions and story metadata are left out, so editing a
 *    line or a sound never re-renders 3D.
 *  - verifyShotFile: integrity of a cached intermediate (exists, decodable header, exact frame count, size,
 *    checksum) — a truncated or corrupted file is re-rendered instead of being composed into the film.
 *  - planWorkers: parallel render workers limited by CPUs *and* by available memory (cgroup-aware).
 *  - engineVersion: the versions of everything that produced an output (asset versioning).
 */
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import type { ProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { castCharacter, planShot } from '../engines/character/index.js';
import { run } from '../lib/media/ffmpeg.js';
import { QUALITY_VERSIONS, type QualityName } from '../engines/render/index.js';
import { fileSha256, hashJson } from './production.js';
import { engineVersions } from './engines.js';

/** Shot fields that never reach the 3D runtime's pixels. */
export const NON_VISUAL_SHOT_FIELDS = ['beat', 'description', 'narration', 'audio', 'overlays', 'story', 'transitionOut'] as const;

/**
 * `backend` is set only for a shot drawn by a backend other than Three.js (its sources, profile and version), so the
 * keys of Three.js shots — every shot of every existing film — are unchanged by the hybrid pipeline.
 */
export function visualShotKey(spec: ProductionSpec, shotId: string, runtimeHash: string, quality: QualityName, backend?: Record<string, unknown>): string {
  const idx = spec.shots.findIndex((s) => s.id === shotId);
  if (idx < 0) throw new Error(`unknown shot ${shotId}`);
  const shot = spec.shots[idx];
  const visual: Record<string, unknown> = { ...shot };
  for (const k of NON_VISUAL_SHOT_FIELDS) delete visual[k];
  // the transition only matters through the length of the rendered handle
  const renderFrames = buildTimeline(spec).shots[idx].renderFrames;
  // the drawn character (a generated cinematic body changes it; without one this is the library definition, so the keys
  // of existing films are unchanged)
  const cast = shot.characters.map((c) => castCharacter(spec, c.cast) ?? c.cast);
  // the runtime seed depends on the shot index (buildPayload)
  // locomotion (design D10): the per-cast plans the runtime draws, hashed here because the runtime bundle hash does not
  // capture the node-side planner; a production pinned to legacy 1.0.0 has no plan. The retired `animation.contact`
  // model only still counts for a pinned production (its keys stay as they were); the plan ignores it.
  const plan = planShot(spec, idx);
  const loco = plan.mode === 'plan' ? { v: plan.version, plans: hashJson(plan.plans) } : { v: plan.version };
  const contact = plan.mode === 'legacy' && (spec.animation?.contact === 2 || spec.animation?.contact === 3) ? { contact: spec.animation.contact } : {};
  // the quality profile's version only once it is not 1.0.0 (a changed tier re-renders; existing keys unchanged)
  const profile = QUALITY_VERSIONS[quality] !== '1.0.0' ? { profile: QUALITY_VERSIONS[quality] } : {};
  // the look of the whole production, which a shot does not carry (absent: existing keys unchanged)
  const look = spec.look ? { look: spec.look } : {};
  const base = { v: 2, visual, renderFrames, cast, runtimeHash, quality, fps: spec.format.fps, seed: spec.seed, idx, ...contact, loco, ...profile, ...look };
  return hashJson(backend ? { ...base, backend } : base);
}

export interface ShotFileExpectation {
  frames: number;
  width: number;
  height: number;
  sha256?: string;
}

/** Check a cached shot file. Returns null when it is intact, else the reason it cannot be used. */
export async function verifyShotFile(file: string, want: ShotFileExpectation): Promise<string | null> {
  if (!fs.existsSync(file)) return 'missing';
  if (fs.statSync(file).size < 1024) return 'truncated (< 1 KB)';
  if (want.sha256 && fileSha256(file) !== want.sha256) return 'checksum mismatch';
  const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=width,height,nb_read_packets', '-of', 'json', file], { allowFail: true });
  if (r.code !== 0) return `unreadable: ${r.stderr.trim().slice(0, 200)}`;
  const s = (JSON.parse(r.stdout || '{}').streams ?? [])[0];
  if (!s) return 'no video stream';
  if (s.width !== want.width || s.height !== want.height) return `size ${s.width}x${s.height}, expected ${want.width}x${want.height}`;
  if (Number(s.nb_read_packets) !== want.frames) return `${s.nb_read_packets} frames, expected ${want.frames}`;
  return null;
}

/** Memory this process may still use, in MB: the smaller of the cgroup budget and free system memory. */
export function availableMemoryMB(): number {
  let mb = os.freemem() / 2 ** 20;
  try {
    const max = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
    const cur = Number(fs.readFileSync('/sys/fs/cgroup/memory.current', 'utf8').trim());
    if (max !== 'max') mb = Math.min(mb, (Number(max) - cur) / 2 ** 20);
  } catch {
    /* no cgroup v2 limit */
  }
  return Math.max(0, Math.floor(mb));
}

export interface WorkerPlan {
  workers: number;
  limitedBy: 'cpu' | 'memory' | 'request' | 'pending';
  cpuLimit: number;
  memoryLimit: number;
}

/**
 * How many render workers to start. CPU: one per core minus one for the encoders and the host. Memory: what is
 * available minus a reserve, divided by one worker's measured footprint. Always at least one worker; when even
 * one does not fit, the caller logs a warning (the render still runs, slowly, rather than not at all).
 */
export function planWorkers(o: { requested?: number; cpus: number; availableMB: number; perWorkerMB: number; pending: number; reserveMB?: number }): WorkerPlan {
  const cpuLimit = Math.max(1, o.cpus - 1);
  const memoryLimit = Math.max(1, Math.floor((o.availableMB - (o.reserveMB ?? 1024)) / o.perWorkerMB));
  const candidates: Array<[WorkerPlan['limitedBy'], number]> = [
    ['cpu', cpuLimit],
    ['memory', memoryLimit],
    ['pending', Math.max(1, o.pending)],
  ];
  if (o.requested) candidates.push(['request', Math.max(1, o.requested)]);
  // a requested count may lower the CPU default, but never exceed the memory limit
  const usable = o.requested ? candidates.filter(([k]) => k !== 'cpu') : candidates;
  const [limitedBy, workers] = usable.reduce((a, b) => (b[1] < a[1] ? b : a));
  return { workers, limitedBy, cpuLimit, memoryLimit };
}

export interface EngineVersion {
  engine: string;
  git: string;
  dirty: boolean;
  /** Render-runtime bundle hash (what render cache keys use). */
  runtime: string;
  node: string;
  /** SemVer of every engine and integration (each engine manifest.ts). */
  engines: Record<string, string>;
}

/** Everything that identifies the code that produced an output. */
export function engineVersion(runtimeHash: string): EngineVersion {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  let git = 'unknown';
  let dirty = false;
  try {
    git = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no', '--', 'src'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().length > 0;
  } catch {
    /* not a git checkout */
  }
  return { engine: pkg.version, git, dirty, runtime: runtimeHash, node: process.version, engines: engineVersions() };
}

/**
 * Run fn, retrying transient failures (ffmpeg/browser hiccups) with a short backoff. Errors that retrying cannot
 * fix (a validation error, a missing approval) should be thrown as `PermanentError`.
 */
export class PermanentError extends Error {}

export async function withRetries<T>(fn: (attempt: number) => Promise<T>, o: { attempts: number; backoffMs?: number; onRetry?: (attempt: number, e: Error) => void }): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      if (e instanceof PermanentError || attempt >= o.attempts) throw e;
      o.onRetry?.(attempt, e as Error);
      await new Promise((r) => setTimeout(r, (o.backoffMs ?? 500) * attempt));
    }
  }
}
