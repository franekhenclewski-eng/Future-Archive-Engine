/**
 * Disk resources of a run, before it starts: the free space where it writes (`freeBytes`) and how much it will write
 * (`diskPlan`), item by item, each figure with its basis:
 *
 *   measured   a file of this project already on this machine (its size);
 *   benchmark  a size measured for this backend and quality (config/render-benchmarks.json), applied to this shot;
 *   bound      an upper bound (DISK_BOUNDS), when nothing better is known. Never 0.
 *
 * `checkDisk` turns a plan and the free space into the preflight verdict (docs/production/adr/ADR-038-preflight.md):
 * an error only when the figures that are measured or benchmarked, without any margin, already exceed the free space;
 * a shortfall that exists only because of the bounds, the 1.2 margin or the reserve is a warning, so a pessimistic
 * bound never blocks a run that would succeed.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { loadRenderConfig, type FrameRetention, type RenderConfig } from '../core/config.js';
import { QUALITY, type QualityName } from '../engines/render/index.js';
import { profileFor, renderSize } from '../engines/cycles/index.js';
import type { RenderBenchmarks } from './estimate.js';

export type DiskBasis = 'measured' | 'benchmark' | 'bound';

/** A size and where it comes from. */
export interface DiskFigure {
  bytes: number;
  basis: DiskBasis;
  /** how the figure was made (the rate, the count) */
  detail: string;
}

/**
 * Upper bounds used when no measurement exists (bytes; 1 MB = 10^6 bytes). Each was checked against the files ARCHIVE
 * 001–003 left on this machine:
 * - frames: an 8-bit RGBA frame, compressed by PNG to at most 60 % (Three.js frames measured 0.50 MB at 360x640 and up
 *   to 1.10 MB at 540x960, a grainy 1080x1920 frame 3.55 MB; Cycles draft frames 213 kB at 324x576);
 * - intermediates: a shot MP4 (CRF 12, tune grain) at 1080x1920, scaled by the square root of the pixel count of the
 *   render size. Linear scaling is no bound: at CRF 12 with film grain a small frame costs more bits per pixel. Per
 *   shot, the worst measured were 2.4 MB/s at draft (linear scaling of 16 MB/s gives 1.8), 5.8 MB/s at preview
 *   (linear: 4.0) and 14.6 MB/s at final (ARCHIVE 001 S08; whole films 1.4–1.8, 3.3–3.6 and 10.5 MB/s); the square
 *   root of 16 MB/s gives 5.3, 8, 12 and 16 MB/s for draft, preview, high and final, above every shot measured;
 * - film: the composed film (measured 1.0–1.5 MB/s for the draft films, 1.6–1.8 MB/s for the preview films, which are
 *   composed at the full format with the review encode, and 1.05 MB/s at final);
 * - preview and master: the derived preview and the ProRes 422 HQ master of the Part VI design (not produced yet, so
 *   not measured);
 * - audio: the soundtrack's 32-bit float WAV files (stereo mix, stems, narration takes; measured 1.9 MB per second of
 *   film).
 */
export const DISK_BOUNDS = Object.freeze({
  frameBytesPerPixel: 4 * 0.6,
  intermediateBytesPerSecondAt1080x1920: 16e6,
  filmBytesPerSecond: 2e6,
  previewBytesPerSecond: 0.3e6,
  masterBytesPerSecond: 30e6,
  audioBytesPerSecond: 2e6,
});

const FULL_PIXELS = 1080 * 1920;

/** The bound of one PNG frame of this size. */
export const frameBytesBound = (width: number, height: number): number => Math.ceil(width * height * DISK_BOUNDS.frameBytesPerPixel);

/** The bound of a shot MP4 of this size and length (scaled by the square root of the pixel count, see DISK_BOUNDS). */
export const intermediateBytesBound = (width: number, height: number, seconds: number): number =>
  Math.ceil(DISK_BOUNDS.intermediateBytesPerSecondAt1080x1920 * Math.sqrt((width * height) / FULL_PIXELS) * seconds);

const BASIS_ORDER: DiskBasis[] = ['measured', 'benchmark', 'bound'];

/** The least certain of these bases (`bound` if any part is a bound). */
export function weakestBasis(bases: DiskBasis[]): DiskBasis {
  return bases.reduce<DiskBasis>((a, b) => (BASIS_ORDER.indexOf(b) > BASIS_ORDER.indexOf(a) ? b : a), 'measured');
}

/** The sum of several figures, with the weakest basis among them. */
export function sumFigures(figures: DiskFigure[], detail: string): DiskFigure {
  return { bytes: figures.reduce((a, f) => a + f.bytes, 0), basis: weakestBasis(figures.map((f) => f.basis)), detail };
}

/** The benchmark cost of a backend at a quality, if one was measured. */
function benchCost(bench: RenderBenchmarks | undefined, backend: 'threejs' | 'cycles', quality: QualityName) {
  return bench?.costs.find((c) => c.backend === backend && c.quality === quality);
}

/** The size of a shot's MP4: the benchmarked rate for its backend and quality, else the bound at its render size. */
export function shotIntermediateFigure(o: { backend: 'threejs' | 'cycles'; quality: QualityName; seconds: number; bench?: RenderBenchmarks }): DiskFigure {
  const c = benchCost(o.bench, o.backend, o.quality);
  if (c?.mp4BytesPerSecond) return { bytes: Math.ceil(c.mp4BytesPerSecond * o.seconds), basis: 'benchmark', detail: `${o.seconds} s × ${c.mp4BytesPerSecond} B/s (${o.backend} ${o.quality})` };
  const q = QUALITY[o.quality];
  const rate = intermediateBytesBound(q.width, q.height, 1);
  return {
    bytes: intermediateBytesBound(q.width, q.height, o.seconds),
    basis: 'bound',
    detail: `${o.seconds} s × ${(rate / 1e6).toFixed(1)} MB/s (the bound at ${q.width}x${q.height})`,
  };
}

/** The size of a Cycles shot's PNG frames: the benchmarked frame size, else the bound at the Cycles render size. */
export function cyclesFramesFigure(o: { spec: ProductionSpec; quality: QualityName; frames: number; bench?: RenderBenchmarks; cfg?: RenderConfig }): DiskFigure {
  const c = benchCost(o.bench, 'cycles', o.quality);
  if (c?.frameBytes) return { bytes: c.frameBytes * o.frames, basis: 'benchmark', detail: `${o.frames} × ${c.frameBytes} B (cycles ${o.quality})` };
  const size = renderSize(o.spec.format.width, o.spec.format.height, profileFor(o.cfg ?? loadRenderConfig(), o.quality).spec);
  return { bytes: o.frames * frameBytesBound(size.width, size.height), basis: 'bound', detail: `${o.frames} × PNG bound at ${size.width}x${size.height}` };
}

/** One item of a disk plan: what is written, for which shot, how much. */
export interface DiskItem extends DiskFigure {
  item: 'frames' | 'intermediates' | 'audio' | 'film' | 'preview' | 'master';
  /** the shot (or shots) it concerns */
  subject?: string;
  /** it replaces a file that exists now: the net growth is about 0 once it is renamed over it, unless it is re-rendered */
  replaces?: boolean;
}

/** What a run will write under its output directory, before it starts. */
export interface DiskPlan {
  items: DiskItem[];
  /** the sum of every item */
  need: number;
  /** the sum of the measured and benchmarked items that write a new file: what the run needs at least */
  confident: number;
  /** the safety factor on `need` */
  margin: number;
  /** bytes kept free (config/render.json frames.reserveMB, in MiB) */
  reserve: number;
  /** need × margin + reserve: what should be free for the run to start without a warning */
  target: number;
}

export interface DiskPlanOptions {
  /** Three.js shots keep their frames as PNG (`png`) or stream them into the encoder (`none`) */
  frames: 'png' | 'none';
  /** how long kept Three.js frames stay: until the shot is verified (at most `workers` shots at once), or longer */
  retain: FrameRetention;
  workers: number;
  /** what the run writes after the render */
  outputs: { film: boolean; preview?: boolean; master?: boolean };
  /** whether the run writes the soundtrack (it reaches the audio stage and `--audio none` is not set) */
  audio?: boolean;
  /** whether the run renders shots (it reaches the render stage); default true */
  render?: boolean;
  /** the shots the run renders (default: every shot) */
  shots?: string[];
  /** the backend each shot is drawn by (default threejs) */
  backends?: Record<string, 'threejs' | 'cycles'>;
  bench?: RenderBenchmarks;
  /** sizes of this project's files at this quality that exist now: shot MP4s by shot id, and the film */
  existing?: { shots?: Record<string, number>; film?: number };
  /** the disk reserve in MiB (default: config/render.json frames.reserveMB) */
  reserveMB?: number;
  cfg?: RenderConfig;
}

export const DISK_MARGIN = 1.2;

/** The plan of a run that writes nothing (or whose plan could not be made): only the reserve is wanted. */
export function emptyDiskPlan(reserveMB: number): DiskPlan {
  const reserve = reserveMB * 2 ** 20;
  return { items: [], need: 0, confident: 0, margin: DISK_MARGIN, reserve, target: reserve };
}

/** What a run of `spec` at `quality` will write, item by item, each with its basis. */
export function diskPlan(spec: ProductionSpec, quality: QualityName, o: DiskPlanOptions): DiskPlan {
  const cfg = o.cfg ?? loadRenderConfig();
  const timeline = buildTimeline(spec);
  const items: DiskItem[] = [];
  const q = QUALITY[quality];
  const shots = spec.shots.filter((s) => !o.shots || o.shots.includes(s.id));
  const framesOf = (id: string) => timeline.shots.find((t) => t.id === id)!.renderFrames;
  const backendOf = (id: string) => o.backends?.[id] ?? 'threejs';
  if (o.render !== false) {
    // Three.js frames, when they are kept: until the shot's MP4 is verified, at most one shot per worker holds frames
    if (o.frames === 'png') {
      const per = shots
        .filter((s) => backendOf(s.id) === 'threejs')
        .map((s) => ({ id: s.id, frames: framesOf(s.id), bytes: framesOf(s.id) * frameBytesBound(q.width, q.height) }))
        .sort((a, b) => b.bytes - a.bytes || a.id.localeCompare(b.id));
      const held = o.retain === 'until-shot-verified' ? per.slice(0, Math.max(1, o.workers)) : per;
      for (const f of held)
        items.push({
          item: 'frames',
          subject: f.id,
          bytes: f.bytes,
          basis: 'bound',
          detail: `${f.frames} × PNG bound at ${q.width}x${q.height}${o.retain === 'until-shot-verified' ? ` (kept until the shot is verified: at most ${Math.max(1, o.workers)} shot(s) at once)` : ` (kept ${o.retain})`}`,
        });
    }
    // Cycles keeps every frame of its shots (frame-level resume)
    for (const s of shots.filter((x) => backendOf(x.id) === 'cycles'))
      items.push({ item: 'frames', subject: s.id, ...cyclesFramesFigure({ spec, quality, frames: framesOf(s.id), bench: o.bench, cfg }) });
    for (const s of shots) {
      const existing = o.existing?.shots?.[s.id];
      if (existing !== undefined) items.push({ item: 'intermediates', subject: s.id, bytes: existing, basis: 'measured', detail: 'the shot MP4 on disk now', replaces: true });
      else items.push({ item: 'intermediates', subject: s.id, ...shotIntermediateFigure({ backend: backendOf(s.id), quality, seconds: s.duration, bench: o.bench }) });
    }
  }
  const seconds = timeline.duration;
  if (o.audio)
    items.push({
      item: 'audio',
      bytes: Math.ceil(DISK_BOUNDS.audioBytesPerSecond * seconds),
      basis: 'bound',
      detail: `${seconds.toFixed(1)} s × ${DISK_BOUNDS.audioBytesPerSecond / 1e6} MB/s (WAV mix, stems, narration)`,
    });
  if (o.outputs.film) {
    if (o.existing?.film !== undefined) items.push({ item: 'film', bytes: o.existing.film, basis: 'measured', detail: 'the film on disk now', replaces: true });
    else items.push({ item: 'film', bytes: Math.ceil(DISK_BOUNDS.filmBytesPerSecond * seconds), basis: 'bound', detail: `${seconds.toFixed(1)} s × ${DISK_BOUNDS.filmBytesPerSecond / 1e6} MB/s` });
  }
  if (o.outputs.preview)
    items.push({ item: 'preview', bytes: Math.ceil(DISK_BOUNDS.previewBytesPerSecond * seconds), basis: 'bound', detail: `${seconds.toFixed(1)} s × ${DISK_BOUNDS.previewBytesPerSecond / 1e6} MB/s` });
  if (o.outputs.master)
    items.push({ item: 'master', bytes: Math.ceil(DISK_BOUNDS.masterBytesPerSecond * seconds), basis: 'bound', detail: `${seconds.toFixed(1)} s × ${DISK_BOUNDS.masterBytesPerSecond / 1e6} MB/s` });
  const need = items.reduce((a, i) => a + i.bytes, 0);
  const confident = items.filter((i) => i.basis !== 'bound' && !i.replaces).reduce((a, i) => a + i.bytes, 0);
  const reserve = (o.reserveMB ?? cfg.frames.reserveMB) * 2 ** 20;
  return { items, need, confident, margin: DISK_MARGIN, reserve, target: Math.ceil(need * DISK_MARGIN + reserve) };
}

/** The preflight verdict on the free space for a plan. */
export interface DiskCheck {
  severity: 'error' | 'warn' | 'info';
  /** free bytes where the run writes; null when they cannot be read */
  free: number | null;
  detail: string;
  remedy?: string;
}

const mb = (b: number) => `${Math.ceil(b / 1e6)} MB`;

/**
 * Info when the free space covers need × margin + reserve; an error when it is less than the measured and
 * benchmarked new files alone (no margin, no reserve: the run cannot finish); otherwise a warning (the shortfall
 * exists only through bounds, the margin, the reserve or files that the run may only replace).
 */
export function checkDisk(plan: DiskPlan, free: number | null, where: string): DiskCheck {
  const breakdown = summariseItems(plan.items);
  if (free === null) return { severity: 'warn', free, detail: `the free space of ${where} cannot be read; the run writes about ${mb(plan.need)} (${breakdown})` };
  const remedy = `free space in ${where}, or set FAE_OUTPUT_DIR to a disk with more room${plan.items.some((i) => i.item === 'frames' && i.basis === 'bound') ? '; --frames none streams Three.js frames instead of keeping them' : ''}`;
  if (free >= plan.target) return { severity: 'info', free, detail: `${mb(free)} free ≥ ${mb(plan.need)} × ${plan.margin} + ${mb(plan.reserve)} reserve (${breakdown})` };
  if (free < plan.confident) return { severity: 'error', free, detail: `${mb(free)} free < ${mb(plan.confident)} that the run writes by measured and benchmarked sizes alone (${breakdown})`, remedy };
  return {
    severity: 'warn',
    free,
    detail: `${mb(free)} free < ${mb(plan.target)} wanted (${mb(plan.need)} × ${plan.margin} + ${mb(plan.reserve)} reserve; ${mb(plan.confident)} of it measured or benchmarked): the shortfall rests on upper bounds, the margin or the reserve (${breakdown})`,
    remedy,
  };
}

/** "intermediates 12 MB (benchmark), audio 90 MB (bound), …": one entry per item kind and basis. */
export function summariseItems(items: DiskItem[]): string {
  if (!items.length) return 'nothing to write';
  const groups = new Map<string, { item: string; note: string; bytes: number }>();
  for (const i of items) {
    const note = `${i.basis}${i.replaces ? ', replaces a file' : ''}`;
    const g = groups.get(`${i.item} ${note}`) ?? { item: i.item, note, bytes: 0 };
    g.bytes += i.bytes;
    groups.set(`${i.item} ${note}`, g);
  }
  return [...groups.values()].map((g) => `${g.item} ${mb(g.bytes)} (${g.note})`).join(', ');
}

/**
 * Free bytes for an unprivileged writer on the filesystem of `dir` (the nearest directory that exists, so a run's
 * output directory need not exist yet); null when the platform cannot tell (fs.statfsSync unavailable).
 */
export function freeBytes(dir: string): number | null {
  let d = path.resolve(dir);
  while (!fs.existsSync(d)) {
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  try {
    const s = fs.statfsSync(d);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}
