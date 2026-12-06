/**
 * Shot QC (docs/SHOT_QC.md): run the shot detectors (src/engines/qc/shot-qc.ts) on rendered shots and write a report
 * with measurements, explanations and an annotated sheet for human review. Report only: it changes no production
 * state, approval or QC verdict.
 *
 *   npx tsx src/cli/shot-qc.ts <id> [--quality preview] [--shot S01,S02] [--width 360] [--from F] [--count N]
 *   npx tsx src/cli/shot-qc.ts --frames-dir <dir of PNGs> [--matte <png>] [--intent low-key|high-key] [--dof] [--dense]
 *
 * Output: output/<id>/qc/shots/<quality>/<shot>/ (or <dir>/shot-qc/): report.json, report.md, sheet.jpg.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec, type ProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { paths, projectDir } from '../core/paths.js';
import { resolveLook } from '../core/look/index.js';
import { lookPost } from '../core/look/grade.js';
import { grade as houseGrade } from '../core/style.js';
import { QUALITY, isQualityName } from '../engines/render/index.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { readFramesRgb, readRgb, writeRgbPng, type RgbImage } from '../lib/media/image.js';
import { analyseShot, gradeNoiseFloor, intentionalUniformWindows, NOT_AUTOMATED, type Finding, type FindingClass, type ShotQcContext, type ShotQcResult } from '../engines/qc/index.js';
import type { LightingIntent } from '../engines/qc/index.js';

const argv = process.argv.slice(2);
const opt = (k: string) => {
  const i = argv.findIndex((a) => a === `--${k}` || a.startsWith(`--${k}=`));
  if (i < 0) return undefined;
  return argv[i].includes('=') ? argv[i].split('=').slice(1).join('=') : argv[i + 1];
};
const has = (k: string) => argv.includes(`--${k}`);
const positional = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1]?.startsWith('--') && !argv[i - 1].includes('=') && !['--dof', '--dense'].includes(argv[i - 1])));

const CLASS_COLOUR: Record<FindingClass, [number, number, number]> = { 'hard-failure': [255, 40, 40], anomaly: [255, 150, 0], artistic: [255, 230, 0], intentional: [80, 160, 255] };

function drawRect(img: RgbImage, r: { x: number; y: number; w: number; h: number }, c: [number, number, number], t = 2) {
  const x0 = Math.max(0, Math.floor(r.x * img.width));
  const y0 = Math.max(0, Math.floor(r.y * img.height));
  const x1 = Math.min(img.width - 1, Math.ceil((r.x + r.w) * img.width) - 1);
  const y1 = Math.min(img.height - 1, Math.ceil((r.y + r.h) * img.height) - 1);
  const put = (x: number, y: number) => img.data.set(c, (y * img.width + x) * 3);
  for (let k = 0; k < t; k++) {
    for (let x = x0; x <= x1; x++) {
      put(x, Math.min(y1, y0 + k));
      put(x, Math.max(y0, y1 - k));
    }
    for (let y = y0; y <= y1; y++) {
      put(Math.min(x1, x0 + k), y);
      put(Math.max(x0, x1 - k), y);
    }
  }
}

const ORDER: FindingClass[] = ['hard-failure', 'anomaly', 'artistic', 'intentional'];

/** Up to `max` frames for the sheet: one per finding check (most severe first), then evenly spaced. */
function sheetFrames(frames: number, findings: Finding[], max = 6): number[] {
  const out: number[] = [];
  for (const c of ORDER) for (const f of findings.filter((x) => x.class === c)) if (out.length < max && !out.includes(f.frame)) out.push(f.frame);
  for (let k = 0; out.length < Math.min(max, frames) && k < max * 4; k++) {
    const f = Math.round(((k % max) + 0.5) * (frames / max) - 0.5);
    if (f >= 0 && f < frames && !out.includes(f)) out.push(f);
  }
  return out.sort((a, b) => a - b);
}

async function writeSheet(frames: RgbImage[], res: ShotQcResult, dir: string, title: string) {
  const picks = sheetFrames(frames.length, res.findings);
  const tmp = path.join(dir, 'sheet-tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const inputs: string[] = [];
  const labels: string[] = [];
  for (const [i, f] of picks.entries()) {
    const img: RgbImage = { ...frames[f], data: new Uint8Array(frames[f].data) };
    const here = res.findings.filter((x) => f >= x.frame && f <= (x.lastFrame ?? x.frame));
    for (const x of here) if (x.region) drawRect(img, x.region, CLASS_COLOUR[x.class]);
    const file = path.join(tmp, `f${i}.png`);
    await writeRgbPng(img, file);
    inputs.push('-i', file);
    const tag = here.length ? here.map((x) => `${x.check} (${x.class})`).join(' / ') : 'no finding';
    labels.push(`f${f} ${tag}`.replace(/[':\\%]/g, ' '));
  }
  const font = path.join(paths.fonts, 'JetBrainsMono-Bold.ttf');
  const W = 270;
  const H = Math.round((W * frames[0].height) / frames[0].width);
  const chains = picks.map((_f, i) => `[${i}]scale=${W}:${H},drawtext=fontfile=${font}:text='${labels[i]}':x=4:y=4:fontsize=10:fontcolor=white:box=1:boxcolor=black@0.6[s${i}]`);
  const stack = `${picks.map((_f, i) => `[s${i}]`).join('')}hstack=inputs=${picks.length},drawtext=fontfile=${font}:text='${title.replace(/[':\\%]/g, ' ')}':x=4:y=h-16:fontsize=11:fontcolor=white:box=1:boxcolor=black@0.6`;
  const filter = picks.length > 1 ? `${chains.join(';')};${stack}` : `${chains[0].replace('[s0]', '')}`;
  await ffmpeg([...inputs, '-filter_complex', filter, '-frames:v', '1', '-q:v', '3', path.join(dir, 'sheet.jpg')]);
  fs.rmSync(tmp, { recursive: true, force: true });
}

function markdown(title: string, res: ShotQcResult): string {
  const m = res.metrics;
  const rows = res.findings.map(
    (f) => `| ${f.class} | ${f.check} | ${f.frame}${f.lastFrame !== undefined ? `–${f.lastFrame}` : ''} | ${f.value} | ${f.limit} | ${f.unit} | ${f.humanReview ? 'yes' : 'no'} | ${f.explanation} |`,
  );
  return [
    `# Shot QC — ${title}`,
    '',
    `Frames: ${m.frames} at ${m.width}×${m.height}. Findings: ${ORDER.map((c) => `${c} ${res.counts[c]}`).join(', ')}.`,
    '',
    '![sheet](sheet.jpg)',
    '',
    res.findings.length ? '| Class | Check | Frames | Value | Limit | Unit | Human review | Explanation |\n|---|---|---|---|---|---|---|---|\n' + rows.join('\n') : 'No finding.',
    '',
    '## Measurements',
    '',
    `| Metric | Value |\n|---|---|\n| exposure verdict | ${m.exposure.verdict} (mean ${m.exposure.mean}, contrast ${m.exposure.contrast}, crushed ${m.exposure.crushed}, blown ${m.exposure.blown}) |\n| largest brightness jump | ${m.maxJumpEv} stops |\n| shimmer (mean / max) | ${m.shimmer.mean} / ${m.shimmer.max} |\n| grain (mean / max) | ${m.grain.mean} / ${m.grain.max} |\n| fireflies per Mpx (mean / max) | ${m.fireflies.meanPerMp} / ${m.fireflies.maxPerMp} |\n| sharpest tile (min / mean) | ${m.sharpness.min} / ${m.sharpness.mean} |\n| colour shift | ${m.chromaShift} |\n| popping | ${m.popping} |${m.silhouette !== undefined ? `\n| silhouette contrast | ${m.silhouette} |` : ''}`,
    '',
    '## Not automated: look at the sheet',
    '',
    ...NOT_AUTOMATED.map((n) => `- **${n.check}**: ${n.why} (${n.where}).`),
    '',
  ].join('\n');
}

function shotContext(spec: ProductionSpec, id: string, from: number, quality: string, analysis: { width: number; height: number }): ShotQcContext {
  const timeline = buildTimeline(spec);
  const idx = spec.shots.findIndex((s) => s.id === id);
  const shot = spec.shots[idx];
  const ts = timeline.shots[idx];
  const fps = timeline.fps;
  const windows = intentionalUniformWindows(spec, timeline)
    .filter(([a, b]) => b >= ts.start && a <= ts.start + ts.renderFrames / fps)
    .map(([a, b]) => [Math.floor((a - ts.start) * fps) - from, Math.ceil((b - ts.start) * fps) - from] as [number, number]);
  const look = resolveLook(spec.look, shot.look, shot.environment?.template);
  const dense = ['smoke', 'steam'].includes(look?.atmosphere?.id ?? '');
  const dof = shot.camera.dof === 'on' || (shot.camera.dof === 'auto' && shot.camera.fStop !== undefined && shot.camera.fStop <= 4);
  // the grain the shot's grade adds on purpose (a look's grade, else the house grade) at the tier's render size
  const grainAmount = lookPost(look)?.params.grain ?? houseGrade.grain;
  const render = isQualityName(quality) ? QUALITY[quality] : analysis;
  const noiseFloor = gradeNoiseFloor(grainAmount, render, analysis);
  // shot.render.backend asks for Cycles; a shot that fell back was drawn by Three.js (see the run's render-backends QC)
  const renderer = shot.render?.backend === 'cycles' ? 'cycles' : 'threejs';
  return { intent: shot.lighting?.intent as LightingIntent | undefined, intentional: windows, denseAtmosphere: dense, dof, noiseFloor, renderer };
}

async function report(frames: RgbImage[], ctx: ShotQcContext, dir: string, title: string): Promise<ShotQcResult> {
  fs.mkdirSync(dir, { recursive: true });
  const res = analyseShot(frames, ctx);
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ title, context: { ...ctx, matte: ctx.matte ? 'given' : undefined }, ...res, notAutomated: NOT_AUTOMATED }, null, 2));
  await writeSheet(frames, res, dir, title);
  fs.writeFileSync(path.join(dir, 'report.md'), markdown(title, res));
  const c = res.counts;
  console.log(`${title}: hard ${c['hard-failure']}, anomaly ${c.anomaly}, artistic ${c.artistic}, intentional ${c.intentional} → ${path.relative(process.cwd(), dir)}`);
  for (const f of res.findings) console.log(`  ${f.class.padEnd(12)} ${f.check.padEnd(18)} f${f.frame} ${f.value} (limit ${f.limit} ${f.unit})${f.humanReview ? ' [review]' : ''}`);
  return res;
}

async function main() {
  const dirArg = opt('frames-dir');
  if (dirArg) {
    const files = fs
      .readdirSync(dirArg)
      .filter((f) => f.endsWith('.png'))
      .sort();
    if (!files.length) throw new Error(`no PNG frames in ${dirArg}`);
    const frames = await Promise.all(files.map((f) => readRgb(path.join(dirArg, f), { alpha: 'drop' })));
    const ctx: ShotQcContext = { intent: opt('intent') as LightingIntent | undefined, dof: has('dof'), denseAtmosphere: has('dense') };
    const matte = opt('matte');
    if (matte) {
      const m = await readRgb(matte, { width: frames[0].width, height: frames[0].height, alpha: 'drop' });
      ctx.matte = Uint8Array.from({ length: m.width * m.height }, (_v, i) => m.data[i * 3]);
    }
    await report(frames, ctx, path.join(dirArg, 'shot-qc'), path.basename(path.resolve(dirArg)));
    return;
  }
  const [id] = positional;
  if (!id) throw new Error('usage: shot-qc <id> [--quality q] [--shot S01] | --frames-dir <dir>');
  const dir = fs.existsSync(path.join(projectDir(id), 'project.json')) ? projectDir(id) : path.join(paths.root, 'testbeds', id);
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')));
  const quality = opt('quality') ?? 'preview';
  const shots = (opt('shot')?.split(',') ?? spec.shots.map((s) => s.id)).filter((s) => spec.shots.some((x) => x.id === s));
  const width = Number(opt('width') ?? 360);
  const from = Number(opt('from') ?? 0);
  const count = opt('count') ? Number(opt('count')) : undefined;
  const summary: Record<string, Record<FindingClass, number>> = {};
  for (const s of shots) {
    const file = path.join(paths.output, id, 'shots', quality, `${s}.mp4`);
    if (!fs.existsSync(file)) {
      console.log(`${s}: no ${quality} render (${path.relative(process.cwd(), file)})`);
      continue;
    }
    const height = Math.round((width * spec.format.height) / spec.format.width / 2) * 2;
    const frames = await readFramesRgb(file, { width, height, from, count });
    const res = await report(frames, shotContext(spec, s, from, quality, { width, height }), path.join(paths.output, id, 'qc', 'shots', quality, s), `${id} ${s} ${quality}`);
    summary[s] = res.counts;
  }
  fs.writeFileSync(path.join(paths.output, id, 'qc', 'shots', quality, 'summary.json'), JSON.stringify(summary, null, 2));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
