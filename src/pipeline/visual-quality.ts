/**
 * Human visual-quality run (Stage 2 Part V; docs/character-system/STAGE2_VISUAL_QUALITY_REPORT.md).
 *
 * For a dressed character (an appearance directory with dressed.blend and appearance.json): render the seven camera
 * distances under the six lighting setups in Cycles plus an ID mask per camera (quality_views.py), measure every
 * picture per mask class, run the objective checks of dimensions A–G, list the flagged checks as defects with their
 * component, fix and status, and write a contact sheet (rows = distances, columns = lights) and quality.json.
 *
 * Subjective review notes are read from an optional review.json (a list of ReviewNote) and kept apart from the
 * objective checks. With `reference`, each picture is compared with the same picture of an earlier run (regression:
 * changed / unchanged, the visual-benchmark rule).
 */
import fs from 'node:fs';
import path from 'node:path';
import { characterSystem as cs } from '../engines/character/index.js';
import { findBlender, runBlender } from '../engines/cycles/index.js';
import { loadRenderConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import type { Logger } from '../core/logger.js';
import { readRgb } from '../lib/media/image.js';
import { contactSheet } from './visual-benchmark.js';
type AppearanceReportLike = cs.visualQuality.AppearanceReportLike;
type GateLike = cs.visualQuality.GateLike;
type ReviewNote = cs.visualQuality.ReviewNote;
type ShotMeasure = cs.visualQuality.ShotMeasure;
type VisualQualityReport = cs.visualQuality.VisualQualityReport;

const SCRIPT = 'src/engines/character/generation/blender/quality_views.py';
const THUMB: [number, number] = [32, 48];

export interface QualityRunOptions {
  outDir?: string;
  samples?: number;
  width?: number;
  height?: number;
  distances?: string[];
  lights?: string[];
  pose?: 'stand' | 'present' | 'bind';
  /** an e2e-report.json whose gate results feed dimension A */
  e2eReport?: string;
  /** an earlier quality run directory to compare each picture with */
  reference?: string;
  /** review.json: subjective notes (ReviewNote[]) */
  review?: string;
  log?: Logger;
}

export type QualityRun = VisualQualityReport & { regression?: cs.visualBenchmark.ShotComparison[] };

async function thumbStats(file: string, name: string): Promise<cs.visualBenchmark.ShotStats> {
  const img = await readRgb(file, { width: THUMB[0], height: THUMB[1] });
  const n = THUMB[0] * THUMB[1];
  const mean: [number, number, number] = [0, 0, 0];
  const thumb: number[] = [];
  for (let i = 0; i < n; i++) {
    const [r, g, b] = [img.data[3 * i]! / 255, img.data[3 * i + 1]! / 255, img.data[3 * i + 2]! / 255];
    mean[0] += r / n;
    mean[1] += g / n;
    mean[2] += b / n;
    thumb.push(Math.round((0.2126 * r + 0.7152 * g + 0.0722 * b) * 1000) / 1000);
  }
  return { name, mean: mean.map((v) => Math.round(v * 1000) / 1000) as [number, number, number], thumb, thumbSize: THUMB };
}

export async function runVisualQuality(appDir: string, opts: QualityRunOptions = {}): Promise<QualityRun> {
  const t0 = Date.now();
  const dir = path.resolve(appDir);
  const blend = path.join(dir, 'dressed.blend');
  const appFile = path.join(dir, 'appearance.json');
  if (!fs.existsSync(blend) || !fs.existsSync(appFile)) throw new Error(`${dir}: not an appearance directory (dressed.blend and appearance.json expected)`);
  const out = path.resolve(opts.outDir ?? path.join(dir, 'quality'));
  if (opts.reference && path.resolve(opts.reference) === out) throw new Error('the output directory is the reference run; choose another --out');
  fs.mkdirSync(out, { recursive: true });
  const plan = cs.visualQuality.qualityPlan({ pose: opts.pose, samples: opts.samples, width: opts.width, height: opts.height, distances: opts.distances, lights: opts.lights });
  fs.writeFileSync(path.join(out, 'plan.json'), JSON.stringify(plan, null, 1));

  const { install, tried, pinned } = findBlender(loadRenderConfig(), process.env, 'generation');
  if (!install) throw new Error(`no Blender ${pinned} for role generation (scripts/setup-blender.sh): ${tried.join('; ') || 'nothing found'}`);
  const run = await runBlender(install.path, path.join(paths.root, SCRIPT), [blend, path.join(out, 'plan.json'), out], {
    timeoutMs: 90 * 60_000,
    onLine: (l) => (l.startsWith('FAE_QV') ? opts.log?.info(l.slice(0, 200)) : undefined),
  });
  if (run.code !== 0 || !run.lines.some((l) => l.startsWith('FAE_QV ok')))
    throw new Error(`quality_views.py failed (exit ${run.code}): ${run.lines.find((l) => l.startsWith('FAE_QV_ERROR')) ?? run.lines.slice(-6).join(' | ')}`);
  const views = JSON.parse(fs.readFileSync(path.join(out, 'views.json'), 'utf8')) as { pose: string };

  const shots: ShotMeasure[] = [];
  const names: string[] = [];
  const masks = new Map<string, Awaited<ReturnType<typeof readRgb>>>();
  for (const d of plan.distances) masks.set(d.id, await readRgb(path.join(out, `id__${d.id}.png`), { alpha: 'drop' }));
  for (const d of plan.distances)
    for (const L of plan.lights) {
      const name = `${L.id}__${d.id}`;
      names.push(name);
      const img = await readRgb(path.join(out, `${name}.png`), { alpha: 'drop' });
      shots.push(cs.visualQuality.measureShot(name, L.id, d.id, img, masks.get(d.id)!));
    }

  const app = JSON.parse(fs.readFileSync(appFile, 'utf8')) as AppearanceReportLike & { id?: string };
  const gate = opts.e2eReport ? (JSON.parse(fs.readFileSync(opts.e2eReport, 'utf8')) as { gate?: GateLike }).gate : undefined;
  const objective = [
    ...cs.visualQuality.dimensionChecks(app, gate),
    ...cs.visualQuality.imageChecks(shots, {
      wearsEquipment: Object.keys(app.equipment ?? {}).length > 0,
      faceCoveredBy: Object.values(app.equipment ?? {}).find((e) => e.visorPreset)?.visorPreset,
    }),
  ];
  const defects = cs.visualQuality.defectsFrom(objective);
  const subjective = opts.review && fs.existsSync(opts.review) ? (JSON.parse(fs.readFileSync(opts.review, 'utf8')) as ReviewNote[]) : [];

  // sheet: one row per distance, one column per light (the masks in a last column)
  const order = plan.distances.flatMap((d) => [...plan.lights.map((L) => `${L.id}__${d.id}`), `id__${d.id}`]);
  const sheet = path.join(out, 'sheet.jpg');
  await contactSheet(
    out,
    order,
    sheet,
    `${app.id ?? path.basename(dir)}  pose ${views.pose}  rows: ${plan.distances.map((d) => d.id).join(' ')}  columns: ${plan.lights.map((l) => l.id).join(' ')} id`,
    plan.lights.length + 1,
    { w: 160, h: 240 },
  );

  let regression: cs.visualBenchmark.ShotComparison[] | undefined;
  const stats = await Promise.all(names.map((n) => thumbStats(path.join(out, `${n}.png`), n)));
  fs.writeFileSync(path.join(out, 'stats.json'), JSON.stringify(stats));
  if (opts.reference) {
    const ref = path.join(path.resolve(opts.reference), 'stats.json');
    if (fs.existsSync(ref)) regression = cs.visualBenchmark.compareRuns(stats, JSON.parse(fs.readFileSync(ref, 'utf8')));
  }

  const report: QualityRun = {
    schema: '0.1.0',
    version: cs.visualQuality.VISUAL_QUALITY_VERSION,
    character: app.id ?? path.basename(dir),
    appearanceDir: path.relative(paths.root, dir),
    pose: views.pose,
    plan: { distances: plan.distances.map((d) => d.id), lights: plan.lights.map((l) => l.id), samples: plan.samples, size: [plan.width, plan.height] },
    objective,
    shots,
    defects,
    subjective,
    summary: cs.visualQuality.summarise(objective),
    sheet: path.relative(paths.root, sheet),
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    ...(regression ? { regression } : {}),
  };
  fs.writeFileSync(path.join(out, 'quality.json'), JSON.stringify(report, null, 1));
  return report;
}
