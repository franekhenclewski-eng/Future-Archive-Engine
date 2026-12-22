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
import { outDir } from '../core/paths.js';
import { QUALITY, QUALITY_ORDER, QUALITY_VERSIONS, profileHash, type QualityName } from '../engines/render/index.js';
import { payloadHashOf, runtimeBuildCurrent, runtimeBundleHash } from '../engines/render/host/index.js';
import { cyclesAssetPinsHash, cyclesSourceHash, profileFor, renderSize } from '../engines/cycles/index.js';
import { frameResumeCapable, inspectFrames, readManifest, FRAME_RESUME_CAPABLE, type FrameBackend, type FrameInspection } from '../lib/media/frames.js';
import type { RenderBenchmarks } from './estimate.js';
import type { FrameInspectionSummary, InspectFrames } from './run-context.js';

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
 *   to 1.10 MB at 540x960, a grainy 1080x1920 frame 3.55 MB; Cycles draft frames 213 kB at 324x576; the kept frame
 *   sets of the WP11 activation, 102 frames of ARCHIVE 001 S07, 002 S01 and 003 S01 at each tier, averaged at most
 *   0.50 MB at draft, 1.09 MB at preview, 2.38 MB at high and 4.11 MB at final, 83 to 90 % of this bound);
 * - intermediates: a shot MP4 (CRF 12, tune grain) at 1080x1920, scaled by the square root of the pixel count of the
 *   render size. Linear scaling is no bound: at CRF 12 with film grain a small frame costs more bits per pixel. Per
 *   shot, the worst measured were 2.4 MB/s at draft (linear scaling of 16 MB/s gives 1.8), 5.8 MB/s at preview
 *   (linear: 4.0) and 14.6 MB/s at final (ARCHIVE 001 S08; whole films 1.4–1.8, 3.3–3.6 and 10.5 MB/s); the square
 *   root of 16 MB/s gives 5.3, 8, 12 and 16 MB/s for draft, preview, high and final, above every shot measured;
 * - film: the composed film (measured 1.0–1.5 MB/s for the draft films, 1.6–1.8 MB/s for the preview films, which are
 *   composed at the full format with the review encode, and 1.05 MB/s at final);
 * - preview: the half-size review copy the register stage derives of every film (three previews of a 5.4 s testbed
 *   measured at most 0.08 MB/s); master: the ProRes 422 HQ editing master, encoded only when the spec asks for it. ProRes
 *   codes every frame on its own, so its size grows with the frame rate: the same 5.4 s testbed at 1080x1920 and 30 fps
 *   measured 0.95 MB a frame, 0.98 MB with noise added to every frame, both with the soundtrack (28.4 and 29.4 MB/s);
 * - audio: the soundtrack's 32-bit float WAV files (stereo mix, stems, narration takes; measured 1.9 MB per second of
 *   film).
 */
export const DISK_BOUNDS = Object.freeze({
  frameBytesPerPixel: 4 * 0.6,
  intermediateBytesPerSecondAt1080x1920: 16e6,
  filmBytesPerSecond: 2e6,
  previewBytesPerSecond: 0.3e6,
  masterBytesPerFrame: 1.05e6,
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
    items.push({
      item: 'master',
      bytes: Math.ceil(DISK_BOUNDS.masterBytesPerFrame * seconds * spec.format.fps),
      basis: 'bound',
      detail: `${seconds.toFixed(1)} s × ${spec.format.fps} fps × ${DISK_BOUNDS.masterBytesPerFrame / 1e6} MB a frame`,
    });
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

// ------------------------------------------------------------------------------------------- run-time admission
// (ADR-043, docs/production/adr/ADR-043-resources-retention.md)

const mbOf = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.ceil(b / 1e6)} MB`);

/** The answer of the disk check before a render job starts (the scheduler's `disk` option). */
export interface DiskAdmissionCheck {
  ok: boolean;
  /** `need X (…), free Y`: the reason the run ends with when it does not fit */
  detail: string;
  /** free bytes where the job writes (null: cannot be read; the job is admitted, the full disk is still caught) */
  free: number | null;
  /** bytes + inFlight + reserve */
  need: number;
}

/**
 * Whether a job that writes `bytes` fits on the file system of `dir` beside `inFlight` bytes the jobs in flight have
 * still to write and the reserve (config/render.json frames.reserveMB, in MiB). A free space that cannot be read admits
 * the job (a prediction is not needed for correctness: a full disk is still caught as ENOSPC, DiskFullError). Never a
 * mode change: a job that does not fit is refused, and the run ends interrupted with `disk: need X, free Y`.
 */
export function diskCheck(o: { dir: string; bytes: number; inFlight?: number; reserveMB: number; free?: (dir: string) => number | null }): DiskAdmissionCheck {
  const reserve = Math.max(0, o.reserveMB) * 2 ** 20;
  const inFlight = Math.max(0, o.inFlight ?? 0);
  const bytes = Math.max(0, o.bytes);
  const need = Math.ceil(bytes + inFlight + reserve);
  const free = (o.free ?? freeBytes)(o.dir);
  const parts = `${mbOf(bytes)} for this job${inFlight ? `, ${mbOf(inFlight)} still to be written by the jobs in flight` : ''}, ${mbOf(reserve)} reserve`;
  if (free === null) return { ok: true, free, need, detail: `free space unknown (not checked): need ${mbOf(need)} (${parts})` };
  return { ok: free >= need, free, need, detail: `need ${mbOf(need)} (${parts}), free ${mbOf(free)}` };
}

/** The bytes of one kept frame of a backend at a quality: the benchmark where one was measured, else the bound. */
export function frameBytesFigure(o: { spec: ProductionSpec; quality: QualityName; backend: 'threejs' | 'cycles'; bench?: RenderBenchmarks; cfg?: RenderConfig }): DiskFigure {
  if (o.backend === 'cycles') return cyclesFramesFigure({ spec: o.spec, quality: o.quality, frames: 1, bench: o.bench, cfg: o.cfg });
  const c = benchCost(o.bench, 'threejs', o.quality);
  if (c?.frameBytes) return { bytes: c.frameBytes, basis: 'benchmark', detail: `${c.frameBytes} B (threejs ${o.quality})` };
  const q = QUALITY[o.quality];
  return { bytes: frameBytesBound(q.width, q.height), basis: 'bound', detail: `PNG bound at ${q.width}x${q.height}` };
}

/**
 * What a render job will write to disk that the disk check admits: the frames it keeps (`frames` frames to render;
 * none when a Three.js shot streams them into the encoder). The intermediate a job writes is small next to its frames
 * and is not predicted: a full disk while it is written is caught as ENOSPC (DiskFullError).
 */
export function renderJobDiskBytes(o: {
  spec: ProductionSpec;
  quality: QualityName;
  backend: 'threejs' | 'cycles';
  kept: boolean;
  frames: number;
  bench?: RenderBenchmarks;
  cfg?: RenderConfig;
}): number {
  if (!o.kept || o.frames <= 0) return 0;
  return Math.ceil(o.frames * frameBytesFigure(o).bytes);
}

// ------------------------------------------------------------------------------------------------------ memory

/** Resident memory of one process (MB), from /proc/<pid>/status: now (VmRSS) and its peak so far (VmHWM). */
export interface ProcessMemory {
  pid: number;
  rssMB: number;
  /** the process's own peak resident memory (VmHWM) */
  peakMB: number;
}

/** Linux: /proc/<pid>/status VmRSS and VmHWM of `pid` in MB; null elsewhere, or when there is no such process. */
export function sampleRss(pid: number, root = '/proc'): ProcessMemory | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(root, String(pid), 'status'), 'utf8');
  } catch {
    return null;
  }
  const kb = (field: string) => {
    const m = new RegExp(`^${field}:\\s+(\\d+)\\s+kB`, 'm').exec(text);
    return m ? Number(m[1]) : null;
  };
  const rss = kb('VmRSS');
  if (rss === null) return null; // a kernel thread or a zombie: no memory of its own
  return { pid, rssMB: rss / 1024, peakMB: (kb('VmHWM') ?? rss) / 1024 };
}

/** Linux: `pid` and every process descended from it (by the parent pid in /proc/<n>/stat); [pid] when /proc cannot be listed. */
export function processTree(pid: number, root = '/proc'): number[] {
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [pid];
  }
  const children = new Map<number, number[]>();
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    let stat: string;
    try {
      stat = fs.readFileSync(path.join(root, n, 'stat'), 'utf8');
    } catch {
      continue; // ended meanwhile
    }
    // the command name (field 2) may hold spaces and parentheses: the parent pid is field 4, the second after its ')'
    const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    if (!Number.isFinite(ppid)) continue;
    const list = children.get(ppid) ?? [];
    list.push(Number(n));
    children.set(ppid, list);
  }
  const out: number[] = [];
  const seen = new Set<number>();
  for (const queue = [pid]; queue.length;) {
    const p = queue.shift()!;
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    queue.push(...(children.get(p) ?? []));
  }
  return out;
}

/** The resident memory of a process and its descendants now: their summed VmRSS (MB), and how many were counted. */
export interface TreeMemory {
  mb: number;
  processes: number;
  /** pages shared between the processes (libraries, shared memory) are counted once per process: an upper bound */
  basis: 'sum of VmRSS';
}

/**
 * Linux: the resident memory of `pid` (this process by default) and every process descended from it (Chromium, ffmpeg,
 * Blender), summed; null where /proc is not there (macOS, Windows). An upper bound: shared pages count once per
 * process. Sampled every 2 s it gives the run's peak (ADR-043).
 */
export function treeMemory(pid = process.pid, root = '/proc'): TreeMemory | null {
  if (!sampleRss(pid, root)) return null;
  let mb = 0;
  let processes = 0;
  for (const p of processTree(pid, root)) {
    const m = sampleRss(p, root);
    if (!m) continue;
    mb += m.rssMB;
    processes++;
  }
  return { mb, processes, basis: 'sum of VmRSS' };
}

/** treeMemory's MB (null off Linux): the scheduler's `rss` option. */
export const treeRssMB = (pid = process.pid): number | null => treeMemory(pid)?.mb ?? null;

/**
 * Linux: the CPU time of the processes this one started and has reaped (ffmpeg, Blender, a closed browser), in seconds,
 * from /proc/self/stat (cutime + cstime, at USER_HZ = 100 ticks a second, the Linux ABI); null elsewhere. A process
 * still running is not in it yet.
 */
export function reapedChildrenCpuSeconds(root = '/proc'): number | null {
  try {
    const stat = fs.readFileSync(path.join(root, 'self', 'stat'), 'utf8');
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    // fields 16 and 17 (cutime, cstime) are at 13 and 14 counted from field 3 (the state)
    const ticks = Number(f[13]) + Number(f[14]);
    return Number.isFinite(ticks) ? ticks / 100 : null;
  } catch {
    return null;
  }
}

/** A running record of a run's memory and free disk, sampled by the runner (render report, ADR-043). */
export interface ResourceSampler {
  /** take one sample, counted for `stage` (null: between stages) */
  sample(stage: string | null): void;
  /** what was sampled so far */
  summary(): ResourceSummary;
}

export interface ResourceSummary {
  samples: number;
  /** the highest summed resident memory of this process and its descendants (MB); null off Linux */
  peakRssMB: number | null;
  /** the same, per stage */
  stagePeakRssMB: Record<string, number>;
  /** this process's own peak resident memory (VmHWM, MB); null off Linux */
  nodePeakRssMB: number | null;
  disk: { freeAtStart: number | null; freeMin: number | null; freeNow: number | null };
}

/** A sampler of the run's process tree and the free space of `dir` (its output directory). */
export function resourceSampler(dir: string, probes: { tree?: () => TreeMemory | null; self?: () => ProcessMemory | null; free?: (dir: string) => number | null } = {}): ResourceSampler {
  const tree = probes.tree ?? (() => treeMemory());
  const self = probes.self ?? (() => sampleRss(process.pid));
  const free = probes.free ?? freeBytes;
  const freeAtStart = free(dir);
  let freeMin = freeAtStart;
  let freeNow = freeAtStart;
  let peak: number | null = null;
  let nodePeak: number | null = null;
  let samples = 0;
  const stagePeak: Record<string, number> = {};
  return {
    sample(stage) {
      samples++;
      const t = tree();
      if (t) {
        const mb = Math.round(t.mb);
        peak = Math.max(peak ?? 0, mb);
        if (stage) stagePeak[stage] = Math.max(stagePeak[stage] ?? 0, mb);
      }
      const s = self();
      if (s) nodePeak = Math.max(nodePeak ?? 0, Math.round(s.peakMB));
      freeNow = free(dir);
      if (freeNow !== null) freeMin = freeMin === null ? freeNow : Math.min(freeMin, freeNow);
    },
    summary: () => ({ samples, peakRssMB: peak, stagePeakRssMB: { ...stagePeak }, nodePeakRssMB: nodePeak, disk: { freeAtStart, freeMin, freeNow } }),
  };
}

// ------------------------------------------------------------------------------------------------ kept frames

/** A recorded input as a message shows it: a long hash by its first 12 characters, anything else whole. */
export const shortFact = (v: string): string => (v.length > 16 && /^[0-9a-f]+$/i.test(v) ? v.slice(0, 12) : v);

/** Where a shot keeps its frames: Three.js output/<id>/frames/<quality>/<shot>/, Cycles output/<id>/cycles/<quality>/<shot>/frames/. */
export function keptFramesDir(id: string, quality: string, shot: string, backend: FrameBackend): string {
  const dirs = outDir(id);
  return backend === 'threejs' ? path.join(dirs.frames, quality, shot) : path.join(dirs.base, 'cycles', quality, shot, 'frames');
}

/** A shot's kept-frame folder, inspected without changing it, and whether it still fits the project. */
export interface KeptFrameSet {
  shot: string;
  quality: QualityName;
  backend: FrameBackend;
  dir: string;
  /** against the folder's own set (its key, size and layout), over the shot's frame count now */
  inspection: FrameInspection;
  /**
   * recorded inputs of the set that differ from the project now: the next render discards these frames (stale).
   * A folder of a shot the spec no longer has is stale too (fact `shot`), and so is a Cycles folder of a shot that no
   * longer asks for Cycles (fact `backend`, keptFrameSets): no render uses either.
   */
  stale: Array<{ fact: string; was: string; now: string }>;
  /** recorded inputs that cannot be re-checked here (a browser, Blender or the identity models would be needed) */
  unchecked: string[];
}

/** What is known now of the inputs of a project's frame sets, beyond the spec (all optional). */
export interface FrameFactsNow {
  /** the runtime bundle's hash; undefined: read it when the bundle is current; null: unknown */
  runtimeHash?: string | null;
  /** the render key of each shot (visualShotKey), as the render stage computes it */
  shotKeys?: Readonly<Record<string, string>>;
}

const safeHash = (f: () => string): string | null => {
  try {
    return f();
  } catch {
    return null;
  }
};

/**
 * Inspect one kept-frame folder (null when it does not exist) and compare its recorded inputs (`facts`) with what can be
 * computed now without a browser or Blender: for Three.js the frame count, fps, seed, quality profile, host payload,
 * runtime bundle, size and (when given) the shot key; for Cycles the frame count, profile, render size and adapter
 * sources. A difference proves the set stale; what cannot be computed is listed as unchecked, never as matching. Reads
 * only (`hash: false` checks file sizes instead of hashes).
 */
export function keptFrameSet(
  id: string,
  spec: ProductionSpec,
  quality: QualityName,
  shot: string,
  backend: FrameBackend,
  now: FrameFactsNow & { hash?: boolean; cfg?: RenderConfig; runtime?: () => string | null; cycles?: () => { source: string | null; assets: string | null } } = {},
): KeptFrameSet | null {
  const dir = keptFramesDir(id, quality, shot, backend);
  if (!fs.existsSync(dir)) return null;
  const s = spec.shots.find((x) => x.id === shot);
  const timing = s ? buildTimeline(spec).shots.find((t) => t.id === shot) : undefined;
  const own = readManifest(dir);
  const total = timing?.renderFrames ?? own?.total ?? 0;
  const inspection = inspectFrames(dir, own ? { key: own.key, width: own.width, height: own.height, total, ...(own.channels ? { channels: own.channels } : {}) } : undefined, {
    hash: now.hash !== false,
  });
  const stale: KeptFrameSet['stale'] = [];
  const unchecked: string[] = [];
  if (!s) {
    stale.push({ fact: 'shot', was: shot, now: '(not in the spec)' });
    return { shot, quality, backend, dir, inspection, stale, unchecked };
  }
  if (!own) return { shot, quality, backend, dir, inspection, stale, unchecked: ['every input (no manifest: the files are unrecorded)'] };
  const facts = own.facts ?? {};
  const want: Record<string, string> = { renderFrames: String(total) };
  if (backend === 'threejs') {
    let models: Record<string, string> | undefined;
    try {
      models = facts.models && facts.models !== 'none' ? (JSON.parse(facts.models) as Record<string, string>) : undefined;
    } catch {
      models = undefined;
    }
    Object.assign(want, {
      fps: String(spec.format.fps),
      seed: String(spec.seed),
      qualityProfile: `${QUALITY_VERSIONS[quality]} ${profileHash(QUALITY[quality])}`,
      payloadHash: payloadHashOf(spec, s, QUALITY[quality], models),
    });
    const runtime = now.runtimeHash !== undefined ? now.runtimeHash : (now.runtime ?? (() => (runtimeBuildCurrent() ? runtimeBundleHash() : null)))();
    if (runtime) want.runtimeHash = runtime;
    else unchecked.push('runtimeHash (the runtime bundle is not built or not current)');
    if (now.shotKeys?.[shot]) want.shotKey = now.shotKeys[shot];
    else unchecked.push('shotKey (identity models, generated bodies)');
    unchecked.push('chromium', 'gl');
    const q = QUALITY[quality];
    if (own.width !== q.width || own.height !== q.height) stale.push({ fact: 'size', was: `${own.width}x${own.height}`, now: `${q.width}x${q.height}` });
  } else {
    const profile = profileFor(now.cfg ?? loadRenderConfig(), quality);
    const size = renderSize(spec.format.width, spec.format.height, profile.spec);
    Object.assign(want, { profile: profile.name, renderSize: `${size.width}x${size.height}` });
    const c = (now.cycles ?? (() => ({ source: safeHash(() => cyclesSourceHash()), assets: safeHash(() => cyclesAssetPinsHash()) })))();
    if (c.source) want.source = c.source;
    else unchecked.push('source');
    if (c.assets) want.assets = c.assets;
    else unchecked.push('assets');
    unchecked.push('blender', 'scene', 'set', 'device');
  }
  if (!Object.keys(facts).length) unchecked.unshift('every input (the frames were recorded before their inputs were)');
  else for (const [fact, v] of Object.entries(want)) if (facts[fact] !== undefined && facts[fact] !== v) stale.push({ fact, was: facts[fact], now: v });
  return { shot, quality, backend, dir, inspection, stale, unchecked };
}

/**
 * Every kept-frame folder of a project (at `quality`, or at every tier), including folders of shots the spec no longer
 * has, inspected and compared (keptFrameSet). A Cycles set of a shot that does not ask for Cycles (`render.backend`,
 * else backends.default) is stale: that shot is drawn by Three.js. What the shot asks for decides, never what drew it
 * last or could draw it now: a session without Cycles makes no Cycles set stale, and a Three.js set of a Cycles shot,
 * which a fallback may have made, stays. Reads only.
 */
export function keptFrameSets(id: string, spec: ProductionSpec, o: FrameFactsNow & { quality?: QualityName; hash?: boolean; cfg?: RenderConfig } = {}): KeptFrameSet[] {
  const out: KeptFrameSet[] = [];
  const dirs = outDir(id);
  const list = (d: string) => {
    try {
      return fs.readdirSync(d).filter((n) => fs.statSync(path.join(d, n)).isDirectory());
    } catch {
      return [];
    }
  };
  // the runtime bundle and the Cycles sources are read once, not per folder
  let runtime: string | null | undefined = o.runtimeHash;
  const runtimeOnce = () => (runtime === undefined ? (runtime = runtimeBuildCurrent() ? runtimeBundleHash() : null) : runtime);
  let cycles: { source: string | null; assets: string | null } | undefined;
  const cyclesOnce = () => (cycles ??= { source: safeHash(() => cyclesSourceHash()), assets: safeHash(() => cyclesAssetPinsHash()) });
  let cfg = o.cfg;
  for (const q of o.quality ? [o.quality] : QUALITY_ORDER) {
    const shots = new Set([...list(path.join(dirs.frames, q)), ...list(path.join(dirs.base, 'cycles', q))]);
    for (const shot of [...shots].sort()) {
      for (const backend of ['threejs', 'cycles'] as const) {
        const set = keptFrameSet(id, spec, q, shot, backend, { ...o, runtime: runtimeOnce, cycles: cyclesOnce });
        if (!set) continue;
        const s = backend === 'cycles' ? spec.shots.find((x) => x.id === shot) : undefined;
        const asked = s && (s.render?.backend ?? (cfg ??= loadRenderConfig()).backends.default);
        if (asked && asked !== backend) set.stale.unshift({ fact: 'backend', was: backend, now: asked });
        out.push(set);
      }
    }
  }
  return out;
}

/**
 * The planner's view of a shot's kept frames (run-context.ts InspectFrames; jobs.ts planJobs), built on keptFrameSet:
 * null when the shot keeps none this run would use (none kept, released by the retention rule, or a Three.js shot
 * that streams this run); stale when a recorded input differs; the frames a resume reuses otherwise (none for a partial
 * Three.js set on a tier that is not resume-capable: it renders again from frame 0). Evidence only (progress, the
 * render report): the shot render itself decides with the full key (prepareFrames).
 */
export function keptFrameInspector(
  id: string,
  spec: ProductionSpec,
  o: FrameFactsNow & {
    threejsKept: boolean;
    capable?: typeof FRAME_RESUME_CAPABLE;
    hash?: boolean;
    cfg?: RenderConfig;
    /** hears every shot inspected: its set (null: none kept) and the summary the planner gets */
    onInspect?: (shot: string, set: KeptFrameSet | null, summary: FrameInspectionSummary | null) => void;
  },
): InspectFrames {
  let cycles: { source: string | null; assets: string | null } | undefined;
  const cyclesOnce = () => (cycles ??= { source: safeHash(() => cyclesSourceHash()), assets: safeHash(() => cyclesAssetPinsHash()) });
  return (q) => {
    const set = keptFrameSet(id, spec, q.quality, q.shot, q.backend, { ...o, cycles: cyclesOnce, shotKeys: { ...o.shotKeys, [q.shot]: q.key } });
    // a Three.js shot that streams this run uses no kept frame (its folder is left as it is)
    const summary = set && (q.backend === 'cycles' || o.threejsKept) ? frameSummary(set, q.total, o.capable) : null;
    o.onInspect?.(q.shot, set, summary);
    return summary;
  };
}

/** A kept set as the planner sees it (keptFrameInspector). */
export function frameSummary(set: KeptFrameSet, total: number, capable: typeof FRAME_RESUME_CAPABLE = FRAME_RESUME_CAPABLE): FrameInspectionSummary | null {
  const i = set.inspection;
  if (!i.manifest || i.released) return null;
  const all = Array.from({ length: total }, (_, f) => f);
  if (set.stale.length) return { total, reusable: 0, missing: all, failed: i.failed, stale: true };
  const partial = i.reusable > 0 && i.missing.length > 0;
  if (set.backend === 'threejs' && partial && !frameResumeCapable('threejs', set.quality, capable)) return { total, reusable: 0, missing: all, failed: i.failed, stale: false };
  return { total, reusable: i.reusable, missing: i.missing, failed: i.failed, stale: false };
}
