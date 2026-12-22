/**
 * Render cost estimate for a film or testbed: time per shot / film, CPU or GPU, and disk, before rendering.
 *
 * Every number says where it comes from, and the three kinds are never mixed into one figure silently:
 *   - "measured (this shot)": this shot was rendered on this machine with the same backend and quality (state.json);
 *   - "measured (benchmark)": a per-frame cost recorded in config/render-benchmarks.json for that backend + quality
 *     on a named machine, applied to this shot's frame count;
 *   - "theoretical": no measurement for this combination; derived from a measured one by a stated rule (pixel and
 *     sample scaling for Cycles profiles, an assumed GPU speed-up). Treat as an order of magnitude only.
 * Cycles character builds (body, costume, rig) are a per-shot fixed cost, reported separately from per-frame cost.
 *
 * Disk: `diskBytes` counts only sizes measured for the backend and quality (null when any is missing; never 0 for an
 * unknown); `disk` always has a figure, with its basis: the benchmark where one exists, else an upper bound
 * (resources.ts DISK_BOUNDS), so `fae estimate` says "unknown (bound N MB)" instead of a number nobody measured.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { CONFIG_DIR, loadRenderConfig } from '../core/config.js';
import { outDir } from '../core/paths.js';
import { blenderForRole, profileFor, renderSize, type RunQuality } from '../engines/cycles/index.js';
import { cyclesCandidates } from './backends.js';
import { cyclesFramesFigure, shotIntermediateFigure, sumFigures, type DiskFigure } from './resources.js';

const Cost = z
  .object({
    backend: z.enum(['threejs', 'cycles']),
    quality: z.enum(['draft', 'preview', 'high', 'final']),
    /** wall-clock seconds per rendered frame (render only, no encode) */
    secondsPerFrame: z.number().positive(),
    /** Cycles: fixed seconds per shot to build characters and import the set */
    buildSeconds: z.number().nonnegative().default(0),
    /** Cycles: render size and samples the cost was measured at (for theoretical scaling to other profiles) */
    pixels: z.number().int().positive().optional(),
    samples: z.number().int().positive().optional(),
    /** characters in the measured shot (Cycles build cost scales with it) */
    characters: z.number().int().nonnegative().optional(),
    /** bytes per frame of Cycles PNG frames (work dir, deleted or kept per run) */
    frameBytes: z.number().int().positive().optional(),
    /** bytes per second of the intermediate shot MP4 */
    mp4BytesPerSecond: z.number().int().positive().optional(),
    /** Cycles: the Blender versions the times and the sizes above were measured on; compared with the production role */
    blender: z.object({ times: z.string(), sizes: z.string() }).optional(),
    source: z.string(),
  })
  .refine((c) => c.backend !== 'cycles' || c.blender, { message: 'a Cycles cost names the Blender versions it was measured on', path: ['blender'] });
export const RenderBenchmarks = z.object({
  machine: z.string(),
  measuredAt: z.string(),
  costs: z.array(Cost),
  /** GPU speed-up over this machine's CPU, by assumption — NOT measured here (no GPU). */
  gpuAssumption: z.object({ speedup: z.number().positive(), basis: z.string() }),
});
export type RenderBenchmarks = z.infer<typeof RenderBenchmarks>;
export type CostBasis = 'measured (this shot)' | 'measured (benchmark)' | 'theoretical' | 'unknown';

export function loadBenchmarks(dir = CONFIG_DIR): RenderBenchmarks {
  return RenderBenchmarks.parse(JSON.parse(fs.readFileSync(path.join(dir, 'render-benchmarks.json'), 'utf8')));
}

export interface ShotEstimate {
  shot: string;
  backend: 'threejs' | 'cycles';
  frames: number;
  seconds: number | null;
  basis: CostBasis;
  note: string;
  /** bytes of the shot MP4 (and, for Cycles, its PNG frames); null when no size was measured for this backend and quality */
  diskBytes: number | null;
  /** the same bytes, always with a figure: benchmarked where measured, else an upper bound (never 0) */
  disk: DiskFigure;
}
export interface FilmEstimate {
  project: string;
  quality: RunQuality;
  device: 'cpu' | 'gpu';
  shots: ShotEstimate[];
  /** sum of per-shot render time (one worker) */
  totalSeconds: number | null;
  /** wall clock: Cycles shots run one at a time, Three.js shots spread over `workers` (the runner's behaviour) */
  wallSeconds: number | null;
  workers: number;
  /** seconds per basis, so a reader sees how much of the total is measured */
  byBasis: Record<CostBasis, number>;
  /** sum of the shots' diskBytes; null when any shot's is unknown (an unknown size is never counted as 0) */
  diskBytes: number | null;
  /** sum of the shots' `disk`: a bound where no size was measured, with the weakest basis among them */
  disk: DiskFigure;
  assumptions: string[];
}

interface MeasuredShot {
  backend?: string;
  frames: number;
  seconds: number;
  msPerFrame: number;
  cycles?: { secondsPerFrame: number; buildSeconds: number };
}

export function estimateFilm(
  spec: ProductionSpec,
  opts: { quality: RunQuality; cyclesOn: boolean; device?: 'cpu' | 'gpu'; workers?: number; bench: RenderBenchmarks; measured?: Record<string, MeasuredShot> },
): FilmEstimate {
  const device = opts.device ?? 'cpu';
  const cfg = loadRenderConfig();
  const profile = profileFor(cfg, opts.quality);
  const size = renderSize(spec.format.width, spec.format.height, profile.spec);
  const pixels = size.width * size.height;
  const timeline = buildTimeline(spec);
  const { wanted } = cyclesCandidates(spec, opts.cyclesOn, cfg.backends.default);
  const assumptions = new Set<string>();
  const production = blenderForRole('production').version;
  /** Figures of a Cycles cost measured on another Blender than the production role are named as such. */
  const checkBlender = (c: z.infer<typeof Cost>, used: 'times' | 'sizes') => {
    const on = c.blender?.[used];
    if (on && on !== production) assumptions.add(`Cycles ${c.quality} ${used} were measured on Blender ${on}; production runs on ${production}`);
  };
  const shots: ShotEstimate[] = spec.shots.map((shot) => {
    const frames = timeline.shots.find((t) => t.id === shot.id)!.renderFrames;
    const backend = wanted.includes(shot.id) ? 'cycles' : 'threejs';
    const seconds = shot.duration;
    const m = opts.measured?.[shot.id];
    const exact = opts.bench.costs.find((c) => c.backend === backend && c.quality === opts.quality);
    // sizes measured for this backend at this quality: the MP4 rate, and for Cycles also its PNG frames; unknown
    // (null) when either is missing, never a partial figure
    const disk = (c?: z.infer<typeof Cost>) =>
      c?.mp4BytesPerSecond && (backend !== 'cycles' || c.frameBytes) ? c.mp4BytesPerSecond * seconds + (backend === 'cycles' ? c.frameBytes! * frames : 0) : null;
    // always a figure: the benchmark where it exists, else the upper bound at this shot's render size
    const diskFigure = sumFigures(
      [
        shotIntermediateFigure({ backend, quality: opts.quality, seconds, bench: opts.bench }),
        ...(backend === 'cycles' ? [cyclesFramesFigure({ spec, quality: opts.quality, frames, bench: opts.bench, cfg })] : []),
      ],
      backend === 'cycles' ? 'shot MP4 + PNG frames' : 'shot MP4',
    );
    const gpu = (s: number) => (device === 'gpu' && backend === 'cycles' ? s / opts.bench.gpuAssumption.speedup : s);
    const gpuNote = device === 'gpu' && backend === 'cycles' ? ` ÷ ${opts.bench.gpuAssumption.speedup} (assumed GPU speed-up)` : '';
    if (backend === 'cycles' && (exact?.frameBytes || exact?.mp4BytesPerSecond)) checkBlender(exact, 'sizes');
    if (device === 'gpu' && backend === 'cycles') assumptions.add(`GPU: ${opts.bench.gpuAssumption.speedup}× the CPU — ${opts.bench.gpuAssumption.basis}`);
    if (m && (m.backend ?? 'threejs') === backend && device === 'cpu')
      return {
        shot: shot.id,
        backend,
        frames,
        seconds: Math.round(m.seconds),
        basis: 'measured (this shot)',
        note: `${(m.msPerFrame / 1000).toFixed(2)} s/frame`,
        diskBytes: disk(exact),
        disk: diskFigure,
      };
    if (exact) {
      checkBlender(exact, 'times');
      const chars = shot.characters.length;
      const build = backend === 'cycles' ? exact.buildSeconds * (exact.characters ? chars / Math.max(1, exact.characters) : 1) : 0;
      const s = gpu(frames * exact.secondsPerFrame) + build;
      const basis: CostBasis = gpuNote ? 'theoretical' : 'measured (benchmark)';
      return {
        shot: shot.id,
        backend,
        frames,
        seconds: Math.round(s),
        basis,
        note: `${frames} × ${exact.secondsPerFrame} s${gpuNote}${build ? ` + build ${Math.round(build)} s` : ''}`,
        diskBytes: disk(exact),
        disk: diskFigure,
      };
    }
    // Cycles at a profile nobody measured: scale a measured Cycles cost by pixels × samples (path tracing is roughly
    // linear in both; denoising and fixed per-frame costs make this an over-estimate at low sizes)
    const ref = backend === 'cycles' ? opts.bench.costs.find((c) => c.backend === 'cycles' && c.pixels && c.samples) : undefined;
    if (ref) {
      checkBlender(ref, 'times');
      const k = (pixels / ref.pixels!) * (profile.spec.samples / ref.samples!);
      assumptions.add('Cycles cost scales linearly with pixels × samples (theoretical, from the measured draft profile)');
      const s = gpu(frames * ref.secondsPerFrame * k) + ref.buildSeconds;
      return {
        shot: shot.id,
        backend,
        frames,
        seconds: Math.round(s),
        basis: 'theoretical',
        note: `${frames} × ${ref.secondsPerFrame} s × ${k.toFixed(2)} (pixels × samples vs ${ref.quality})${gpuNote}`,
        // the sizes of the measured profile are not this profile's (another frame size): unknown
        diskBytes: null,
        disk: diskFigure,
      };
    }
    return { shot: shot.id, backend, frames, seconds: null, basis: 'unknown', note: `no measurement for ${backend} at ${opts.quality}`, diskBytes: null, disk: diskFigure };
  });
  const byBasis: Record<CostBasis, number> = { 'measured (this shot)': 0, 'measured (benchmark)': 0, theoretical: 0, unknown: 0 };
  for (const s of shots) byBasis[s.basis] += s.seconds ?? 0;
  const totalSeconds = shots.some((s) => s.seconds === null) ? null : shots.reduce((a, s) => a + (s.seconds ?? 0), 0);
  const workers = Math.max(1, opts.workers ?? 3);
  const sum = (b: string) => shots.filter((x) => x.backend === b).reduce((a, x) => a + (x.seconds ?? 0), 0);
  const wallSeconds = totalSeconds === null ? null : Math.round(sum('cycles') + sum('threejs') / workers);
  return {
    project: spec.id,
    quality: opts.quality,
    device,
    shots,
    totalSeconds,
    wallSeconds,
    workers,
    byBasis,
    diskBytes: shots.some((s) => s.diskBytes === null) ? null : shots.reduce((a, s) => a + s.diskBytes!, 0),
    disk: sumFigures(
      shots.map((s) => s.disk),
      'shot MP4s + Cycles frames',
    ),
    assumptions: [...assumptions],
  };
}

/** Why the measured disk total is unknown: the backends and shots without a measured size, and the known rest. */
function unknownDiskReason(e: FilmEstimate): string {
  const unknown = e.shots.filter((s) => s.diskBytes === null);
  const known = e.shots.reduce((a, s) => a + (s.diskBytes ?? 0), 0);
  const backends = [...new Set(unknown.map((s) => s.backend))].join(' and ');
  return `no size measured for ${backends} at ${e.quality} (${unknown.map((s) => s.shot).join(', ')})${known ? `; the other shots ${(known / 1e6).toFixed(0)} MB` : ''}`;
}

/** The measured disk total in MB, or "unknown" with the shots that have no measured size. */
export function diskSummary(e: FilmEstimate): string {
  if (e.diskBytes !== null) return `${(e.diskBytes / 1e6).toFixed(0)} MB`;
  return `unknown: ${unknownDiskReason(e)}`;
}

/**
 * The disk line of `fae estimate`: the measured total in MB, or "unknown (bound N MB)" — the upper bound of the whole
 * film with every unmeasured size at its bound — and the shots that have no measured size. Never "0 MB" for an unknown.
 */
export function diskLine(e: FilmEstimate): string {
  if (e.diskBytes !== null) return `${(e.diskBytes / 1e6).toFixed(0)} MB (${e.disk.basis})`;
  return `unknown (bound ${Math.ceil(e.disk.bytes / 1e6)} MB): ${unknownDiskReason(e)}`;
}

/** Shots of this project already rendered at `quality` on this machine (output/<id>/state.json). */
export function measuredShots(projectId: string, quality: RunQuality): Record<string, MeasuredShot> {
  const f = outDir(projectId).state;
  if (!fs.existsSync(f)) return {};
  return (JSON.parse(fs.readFileSync(f, 'utf8')).shots?.[quality] ?? {}) as Record<string, MeasuredShot>;
}
