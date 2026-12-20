/**
 * Character visual benchmark runner (internal Stage 2 Part III, global stage 3;
 * docs/character-system/VISUAL_QUALITY_BENCHMARK.md).
 *
 * Renders the fixed benchmark views of a generated body (`body.blend`) or a dressed character (`dressed.blend`, or
 * `dressed.glb`) in the generation Blender (visual_benchmark.py), measures topology, UV and skinning readiness, makes
 * a labelled contact sheet, and, given an earlier run, compares every shot with it (`compareRuns`, pure).
 *
 * A reference run is only ever read: this never writes into it, so an accepted reference is not overwritten.
 * Opt-in tool, not part of production. One Blender process.
 */
import fs from 'node:fs';
import path from 'node:path';
import { characterSystem as cs } from '../engines/character/index.js';
import { findBlender, runBlender } from '../engines/cycles/index.js';
import { loadRenderConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import type { Logger } from '../core/logger.js';
import { readRgb } from '../lib/media/image.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';

const SCRIPT = 'src/engines/character/generation/blender/visual_benchmark.py';
const THUMB: [number, number] = [40, 60];

type Stats = cs.visualBenchmark.ShotStats;

export interface VisualBenchmarkReport {
  schema: '0.1.0';
  model: string;
  blender: string;
  benchmark: string;
  quick: boolean;
  seconds: number;
  shots: Array<{ name: string; kind: string; light: string; view: string; pose?: string; seconds: number }>;
  readiness: ReturnType<typeof cs.readiness.readinessSummary>;
  meshes: cs.readiness.MeshReadiness[];
  stats: Stats[];
  sheet: string;
  reference?: { dir: string; comparisons: cs.visualBenchmark.ShotComparison[] };
}

/** Mean colour and a luma thumbnail of a shot (`thumbSize`: the benchmark's 40×60 unless given). */
export async function shotStats(file: string, name: string, thumbSize: [number, number] = THUMB): Promise<Stats> {
  const img = await readRgb(file, { width: thumbSize[0], height: thumbSize[1] });
  const n = thumbSize[0] * thumbSize[1];
  const mean: [number, number, number] = [0, 0, 0];
  const thumb: number[] = [];
  for (let i = 0; i < n; i++) {
    const [r, g, b] = [img.data[3 * i]! / 255, img.data[3 * i + 1]! / 255, img.data[3 * i + 2]! / 255];
    mean[0] += r / n;
    mean[1] += g / n;
    mean[2] += b / n;
    thumb.push(Math.round((0.2126 * r + 0.7152 * g + 0.0722 * b) * 1000) / 1000);
  }
  return { name, mean: mean.map((v) => Math.round(v * 1000) / 1000) as [number, number, number], thumb, thumbSize };
}

/** A labelled grid of every shot (9 per row unless `perRow` is given). */
export async function contactSheet(dir: string, names: string[], out: string, title: string, perRow = 9, tile: { w: number; h: number } = { w: 200, h: 300 }): Promise<void> {
  const font = path.join(paths.fonts, 'JetBrainsMono-Bold.ttf');
  const { w, h } = tile;
  const cols = Math.min(perRow, names.length);
  const rows = Math.ceil(names.length / cols);
  const chains = names.map((n, i) => `[${i}]scale=${w}:${h},drawtext=fontfile=${font}:text='${n}':x=4:y=4:fontsize=11:fontcolor=white:box=1:boxcolor=black@0.6[s${i}]`);
  const layout = names.map((_n, i) => `${(i % cols) * w}_${Math.floor(i / cols) * h}`).join('|');
  const grid = `${names.map((_n, i) => `[s${i}]`).join('')}xstack=inputs=${names.length}:layout=${layout}:fill=black[g]`;
  const titled = `[g]pad=${cols * w}:${rows * h + 22}:0:22:color=black,drawtext=fontfile=${font}:text='${title.replace(/[':\\%]/g, ' ')}':x=6:y=5:fontsize=12:fontcolor=white`;
  await ffmpeg([...names.flatMap((n) => ['-i', path.join(dir, `${n}.png`)]), '-filter_complex', [...chains, grid, titled].join(';'), '-frames:v', '1', '-q:v', '4', '-update', '1', out]);
}

export async function runVisualBenchmark(model: string, opts: { outDir: string; quick?: boolean; reference?: string; title?: string; log?: Logger }): Promise<VisualBenchmarkReport> {
  const t0 = Date.now();
  const out = path.resolve(opts.outDir);
  if (opts.reference && path.resolve(opts.reference) === out) throw new Error('the output directory is the reference run: an accepted reference is never overwritten; choose another --out');
  if (!fs.existsSync(model)) throw new Error(`model not found: ${model}`);
  fs.mkdirSync(out, { recursive: true });
  const { install, tried, pinned } = findBlender(loadRenderConfig(), process.env, 'generation');
  if (!install) throw new Error(`no Blender ${pinned} for role generation (scripts/setup-blender.sh): ${tried.join('; ') || 'nothing found'}`);
  const run = await runBlender(install.path, path.join(paths.root, SCRIPT), [out, path.resolve(model), ...(opts.quick ? ['quick=1'] : [])], {
    timeoutMs: 60 * 60_000,
    onLine: (l) => (l.startsWith('FAE_BENCH') ? opts.log?.info(l.slice(0, 200)) : undefined),
  });
  const metaFile = path.join(out, 'benchmark.json');
  if (run.code !== 0 || !fs.existsSync(metaFile))
    throw new Error(`visual benchmark failed (exit ${run.code}): ${run.lines.find((l) => l.startsWith('FAE_BENCH_ERROR')) ?? run.lines.slice(-6).join(' | ')}`);
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { blender: string; benchmark: string; quick: boolean; shots: VisualBenchmarkReport['shots']; readiness: cs.readiness.MeshReadiness[] };
  const stats: Stats[] = [];
  for (const s of meta.shots) stats.push(await shotStats(path.join(out, `${s.name}.png`), s.name));
  const sheet = path.join(out, 'sheet.jpg');
  await contactSheet(
    out,
    meta.shots.map((s) => s.name),
    sheet,
    opts.title ?? `${path.relative(paths.root, path.resolve(model))}  Blender ${meta.blender}  benchmark ${meta.benchmark}${meta.quick ? ' (quick)' : ''}`,
  );
  let reference: VisualBenchmarkReport['reference'];
  if (opts.reference) {
    const refReport = path.join(opts.reference, 'visual-benchmark.json');
    if (!fs.existsSync(refReport)) throw new Error(`no visual-benchmark.json in the reference run ${opts.reference}`);
    const ref = JSON.parse(fs.readFileSync(refReport, 'utf8')) as VisualBenchmarkReport;
    reference = { dir: path.relative(paths.root, path.resolve(opts.reference)), comparisons: cs.visualBenchmark.compareRuns(stats, ref.stats) };
  }
  const report: VisualBenchmarkReport = {
    schema: '0.1.0',
    model: path.relative(paths.root, path.resolve(model)),
    blender: meta.blender,
    benchmark: meta.benchmark,
    quick: meta.quick,
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    shots: meta.shots,
    readiness: cs.readiness.readinessSummary(meta.readiness),
    meshes: meta.readiness,
    stats,
    sheet: path.relative(paths.root, sheet),
    ...(reference ? { reference } : {}),
  };
  fs.writeFileSync(path.join(out, 'visual-benchmark.json'), JSON.stringify(report, null, 1));
  return report;
}
