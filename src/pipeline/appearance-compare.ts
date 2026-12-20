/**
 * Appearance comparison, Cycles vs Three.js (internal Stage 2 Part IV, global stage 3;
 * docs/character-system/THREEJS_APPEARANCE.md).
 *
 * For a dressed character (an appearance directory: request.json, dressed.blend, dressed.glb): render the same
 * orthographic views under the same light in Cycles (appearance_views.py, from the .blend) and in Three.js
 * (appearance-view.ts, from the GLB, materials converted by surface preset), then measure per view:
 *  - silhouette IoU of the two alpha masks (geometry, skinning export, alpha handling of hair);
 *  - mean colour difference inside the shared silhouette (sRGB code values 0–255, per channel and overall), and the
 *    mean luminance ratio Three.js / Cycles (exposure and light-unit agreement);
 *  - the same inside a head box (hair, skin, eyes) where most material differences show;
 * and write a side-by-side sheet with an absolute-difference image. Verdicts are not given here: the numbers and the
 * sheet are the evidence, judged in the doc against the differences each renderer is known to have.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { build } from 'vite';
import { characterSystem as cs } from '../engines/character/index.js';
import { loadBlenderEnv, runBlender } from '../engines/cycles/index.js';
import { paths } from '../core/paths.js';
import type { Logger } from '../core/logger.js';
import { readRgba, writeRgbPng, type RgbaImage } from '../lib/media/image.js';
import { CHROMIUM_ARGS } from '../engines/render/host/index.js';
import type { AppearanceLightSpec as LightSpec, AppearanceViewSpec as ViewSpec } from '../engines/character/index.js';

const SCRIPT = 'src/engines/character/generation/blender/appearance_views.py';
const VIEWER = 'src/engines/character/runtime/appearance-view.ts';

/** Neutral comparison light: sun from front-left-above, a dim grey world (linear). */
export const COMPARE_LIGHT: LightSpec = { sun: [-0.45, -0.75, 0.55], irradiance: 3, world: [0.18, 0.18, 0.19] };

/** Views for a figure of stature H (m) standing at the origin, facing −Y (Blender front). */
export function compareViews(H: number, px = 512): ViewSpec[] {
  const d = 6;
  const full = (name: string, ax: number, ay: number): ViewSpec => ({ name, eye: [ax * d, ay * d, H * 0.5], target: [0, 0, H * 0.5], orthoScale: H * 1.08, width: Math.round(px / 2), height: px });
  const head = (name: string, ax: number, ay: number): ViewSpec => ({ name, eye: [ax * d, ay * d, H * 0.925], target: [0, 0, H * 0.925], orthoScale: H * 0.2, width: px, height: px });
  const s = Math.SQRT1_2;
  return [full('full-front', 0, -1), full('full-34', -s, -s), full('full-back', 0, 1), head('head-front', 0, -1), head('head-34', -s, -s), head('head-side', -1, 0)];
}

export interface ViewCompare {
  view: string;
  iou: number;
  cyclesCoverage: number;
  threeCoverage: number;
  meanAbs: [number, number, number];
  meanAbsAll: number;
  luminanceRatio: number;
}

export interface AppearanceCompareReport {
  schema: '0.1.0';
  dir: string;
  three: string;
  blender: string;
  light: LightSpec;
  views: ViewCompare[];
  materials: Array<{ name: string; surface?: string; cls?: string; alpha: string; physical: boolean }>;
  seconds: { cycles: number; three: number };
  sheet: string;
}

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** IoU of the alpha masks and colour differences inside their intersection (pure; exported for the tests). */
export function compareImages(view: string, a: RgbaImage, b: RgbaImage): ViewCompare {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`${view}: sizes differ (${a.width}×${a.height} vs ${b.width}×${b.height})`);
  let inter = 0;
  let uni = 0;
  let ca = 0;
  let cb = 0;
  const sum = [0, 0, 0];
  let la = 0;
  let lb = 0;
  for (let i = 0; i < a.width * a.height; i++) {
    const ia = a.data[i * 4 + 3]! > 127;
    const ib = b.data[i * 4 + 3]! > 127;
    if (ia) ca++;
    if (ib) cb++;
    if (ia || ib) uni++;
    if (ia && ib) {
      inter++;
      for (let c = 0; c < 3; c++) sum[c] += Math.abs(a.data[i * 4 + c]! - b.data[i * 4 + c]!);
      la += lum(a.data[i * 4]!, a.data[i * 4 + 1]!, a.data[i * 4 + 2]!);
      lb += lum(b.data[i * 4]!, b.data[i * 4 + 1]!, b.data[i * 4 + 2]!);
    }
  }
  const n = Math.max(inter, 1);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const meanAbs = sum.map((x) => r2(x / n)) as [number, number, number];
  return {
    view,
    iou: Math.round((inter / Math.max(uni, 1)) * 1e4) / 1e4,
    cyclesCoverage: Math.round((ca / (a.width * a.height)) * 1e4) / 1e4,
    threeCoverage: Math.round((cb / (b.width * b.height)) * 1e4) / 1e4,
    meanAbs,
    meanAbsAll: r2((sum[0]! + sum[1]! + sum[2]!) / (3 * n)),
    luminanceRatio: Math.round((lb / Math.max(la, 1)) * 1000) / 1000,
  };
}

/** Over a mid-grey backdrop, RGB: Cycles | Three.js | |difference|×4. */
export function sideBySide(a: RgbaImage, b: RgbaImage): { width: number; height: number; data: Uint8Array } {
  const w = a.width;
  const h = a.height;
  const out = new Uint8Array(w * 3 * h * 3);
  const bg = 46;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const va = Math.round((a.data[i + c]! * a.data[i + 3]!) / 255 + (bg * (255 - a.data[i + 3]!)) / 255);
        const vb = Math.round((b.data[i + c]! * b.data[i + 3]!) / 255 + (bg * (255 - b.data[i + 3]!)) / 255);
        const o = (y * w * 3 + x) * 3 + c;
        out[o] = va;
        out[o + w * 3] = vb;
        out[o + w * 6] = Math.min(255, Math.abs(va - vb) * 4);
      }
    }
  return { width: w * 3, height: h, data: out };
}

/** Bundle a browser-side viewer (an iife exposing `globalThis[globalName]`), run it in Chromium and return its result. */
export async function runViewer<T>(entry: string, globalName: string, args: unknown[]): Promise<T> {
  const bundle = (await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, lib: { entry: path.join(paths.root, entry), formats: ['iife'], name: 'FaeViewer' }, minify: false },
  })) as Array<{ output: Array<{ type: string; code?: string }> }>;
  const code = bundle[0]!.output.find((o) => o.type === 'chunk')!.code!;
  const browser = await chromium.launch({ args: CHROMIUM_ARGS });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ content: code });
    return (await page.evaluate(([g, a]) => (globalThis as unknown as Record<string, (...x: unknown[]) => unknown>)[g as string]!(...(a as unknown[])), [globalName, args] as const)) as T;
  } finally {
    await browser.close();
  }
}

async function threeRender(glb: string, views: ViewSpec[], light: LightSpec, surfaces: Record<string, cs.surfaces.ThreeSurface>) {
  const b64 = fs.readFileSync(glb).toString('base64');
  return runViewer<{ views: Array<{ name: string; png: string }>; materials: AppearanceCompareReport['materials']; meshes: number }>(VIEWER, 'faeAppearanceView', [b64, views, light, surfaces]);
}

export async function runAppearanceCompare(appDir: string, opts: { outDir?: string; px?: number; samples?: number; log?: Logger } = {}): Promise<AppearanceCompareReport> {
  const dir = path.resolve(appDir);
  const req = JSON.parse(fs.readFileSync(path.join(dir, 'request.json'), 'utf8')) as cs.appearance.AppearanceRequest;
  const H = (req.body.request as { height: number }).height;
  const out = path.resolve(opts.outDir ?? path.join(dir, 'compare'));
  fs.mkdirSync(path.join(out, 'cycles'), { recursive: true });
  fs.mkdirSync(path.join(out, 'three'), { recursive: true });
  const views = compareViews(H, opts.px ?? 512);
  const light = COMPARE_LIGHT;
  fs.writeFileSync(path.join(out, 'views.json'), JSON.stringify({ views, light, samples: opts.samples ?? 64 }, null, 1));

  const env = loadBlenderEnv();
  const bin = path.join(env.installs[env.roles.generation]!.dir, 'blender');
  let t = Date.now();
  const r = await runBlender(bin, path.join(paths.root, SCRIPT), [path.join(dir, 'dressed.blend'), path.join(out, 'views.json'), path.join(out, 'cycles')], { timeoutMs: 30 * 60_000 });
  if (r.code !== 0 || !r.lines.some((l) => l.includes('FAE_VIEWS_OK'))) throw new Error(`appearance_views.py failed (exit ${r.code}): ${r.lines.slice(-6).join(' | ')}`);
  const cyclesSeconds = (Date.now() - t) / 1000;
  opts.log?.info('cycles views done', { seconds: cyclesSeconds });

  // the Three.js parameters of every preset the request uses, by reference
  const surfaces: Record<string, cs.surfaces.ThreeSurface> = {};
  for (const s of [...req.items.map((i) => i.surface), ...Object.values(req.surfaces ?? {})]) if (s) surfaces[s.preset] = s.three;
  t = Date.now();
  const th = await threeRender(path.join(dir, 'dressed.glb'), views, light, surfaces);
  const threeSeconds = (Date.now() - t) / 1000;
  for (const v of th.views) fs.writeFileSync(path.join(out, 'three', `${v.name}.png`), Buffer.from(v.png.split(',')[1]!, 'base64'));

  const results: ViewCompare[] = [];
  const rows: Array<{ width: number; height: number; data: Uint8Array }> = [];
  for (const v of views) {
    const a = await readRgba(path.join(out, 'cycles', `${v.name}.png`));
    const b = await readRgba(path.join(out, 'three', `${v.name}.png`));
    results.push(compareImages(v.name, a, b));
    const sb = sideBySide(a, b);
    await writeRgbPng(sb, path.join(out, `pair-${v.name}.png`));
    rows.push(sb);
  }
  const three = JSON.parse(fs.readFileSync(path.join(paths.root, 'node_modules', 'three', 'package.json'), 'utf8')).version as string;
  const report: AppearanceCompareReport = {
    schema: '0.1.0',
    dir: path.relative(paths.root, dir),
    three,
    blender: env.roles.generation,
    light,
    views: results,
    materials: th.materials,
    seconds: { cycles: Math.round(cyclesSeconds * 10) / 10, three: Math.round(threeSeconds * 10) / 10 },
    sheet: 'pair-*.png',
  };
  fs.writeFileSync(path.join(out, 'compare.json'), JSON.stringify(report, null, 1));
  return report;
}
