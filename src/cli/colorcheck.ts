/**
 * Delivery colour check: the legacy pipeline against bt709@1.0.0 (src/core/delivery.ts), on a patch chart and on
 * copies of rendered frames, through the real encode path (src/lib/media/colorcheck.ts).
 *
 *   npx tsx src/cli/colorcheck.ts [frame.png ...]
 *
 * Every input is first copied into output/_color/<run>/inputs/: the original files (ARCHIVE stills, reference scene
 * frames) are only read. Output: report.json (patch ΔE, per-image ΔE statistics, stream tags) and sheet.png (per
 * input: source | legacy | bt709@1.0.0, as a tag-honouring player shows them).
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../core/paths.js';
import { DELIVERY_COLORS, type DeliveryColor } from '../core/delivery.js';
import { ffmpeg, ffmpegBin } from '../lib/media/ffmpeg.js';
import { chartImage, colorTags, decodeRgb, deltaE8, encodeThroughDelivery, imageDeltaE, measurePatches, meanRgb, writeRgbPng, type RgbImage } from '../lib/media/colorcheck.js';

const runId = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const out = path.join(paths.output, '_color', runId);
const inputsDir = path.join(out, 'inputs');
fs.mkdirSync(inputsDir, { recursive: true });

async function probeSize(file: string): Promise<{ width: number; height: number }> {
  const { run } = await import('../lib/media/ffmpeg.js');
  const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]);
  const [width, height] = r.stdout.trim().split(',').map(Number);
  return { width, height };
}

async function main() {
  const report: Record<string, unknown> = { runId, ffmpeg: (await import('node:child_process')).execFileSync(ffmpegBin(), ['-version']).toString().split('\n')[0], inputs: {} };
  const inputs: { name: string; png: string }[] = [];
  const chart = chartImage();
  const chartPng = path.join(inputsDir, 'chart.png');
  await writeRgbPng(chart.image, chartPng);
  inputs.push({ name: 'chart', png: chartPng });
  process.argv.slice(2).forEach((f, i) => {
    const name = `${String(i + 1).padStart(2, '0')}-${path.basename(path.dirname(f))}-${path.basename(f, '.png')}`;
    const copy = path.join(inputsDir, `${name}.png`);
    fs.copyFileSync(f, copy); // the original is never written
    inputs.push({ name, png: copy });
  });

  const sheetRows: string[] = [];
  for (const inp of inputs) {
    const { width, height } = await probeSize(inp.png);
    // even sizes for yuv420p (the films are 1080×1920); crop odd edges off the copy
    const w = width & ~1;
    const h = height & ~1;
    let src = inp.png;
    if (w !== width || h !== height) {
      src = path.join(inputsDir, `${inp.name}-even.png`);
      await ffmpeg(['-i', inp.png, '-vf', `crop=${w}:${h}:0:0`, src]);
    }
    const source = await decodeRgb(src, w, h);
    const entry: Record<string, unknown> = { file: path.relative(paths.root, inp.png), size: `${w}x${h}` };
    const decoded: Partial<Record<DeliveryColor | 'intermediate', RgbImage>> = {};
    for (const color of DELIVERY_COLORS) {
      const enc = await encodeThroughDelivery(src, path.join(out, inp.name), color);
      decoded[color] = await decodeRgb(enc.delivery, w, h);
      decoded.intermediate ??= await decodeRgb(enc.intermediate, w, h);
      const res: Record<string, unknown> = { tags: await colorTags(enc.delivery), image: imageDeltaE(source, decoded[color]!) };
      if (inp.name === 'chart') {
        res.patches = measurePatches(decoded[color]!);
        res.ramps = chart.ramps.map((r) => {
          const pts = Array.from({ length: 24 }, (_, k) => Math.round((k / 23) * (w - 8)) + 4);
          const d = pts.map((x) => deltaE8(meanRgb(source, x - 2, r.y - 4, 4, 8), meanRgb(decoded[color]!, x - 2, r.y - 4, 4, 8)));
          return { name: r.name, meanDeltaE: Math.round((d.reduce((a, b) => a + b, 0) / d.length) * 100) / 100, maxDeltaE: Math.round(Math.max(...d) * 100) / 100 };
        });
      }
      entry[color] = res;
    }
    // the quantisation floor: the intermediate alone (8-bit 4:2:0 YUV), decoded with its own (BT.601) matrix
    entry.intermediateFloor = { tags: await colorTags(path.join(out, inp.name, 'intermediate.mp4')), image: imageDeltaE(source, decoded.intermediate!) };
    if (inp.name === 'chart') entry.intermediateFloorPatches = measurePatches(decoded.intermediate!);
    (report.inputs as Record<string, unknown>)[inp.name] = entry;

    // sheet row: source | legacy | bt709, each scaled to 360 px high
    const parts = [src];
    for (const color of DELIVERY_COLORS) {
      const p = path.join(out, inp.name, `decoded-${color.replace(/[^a-z0-9]+/gi, '_')}.png`);
      await writeRgbPng(decoded[color]!, p);
      parts.push(p);
    }
    const row = path.join(out, `${inp.name}-row.png`);
    await ffmpeg([
      ...parts.flatMap((p) => ['-i', p]),
      '-filter_complex',
      `${parts.map((_, i) => `[${i}:v]scale=-2:360,pad=iw+8:ih:0:0:white[p${i}]`).join(';')};${parts.map((_, i) => `[p${i}]`).join('')}hstack=inputs=${parts.length}`,
      row,
    ]);
    sheetRows.push(row);
  }
  const sheet = path.join(out, 'sheet.png');
  await ffmpeg([
    ...sheetRows.flatMap((p) => ['-i', p]),
    '-filter_complex',
    `${sheetRows.map((_, i) => `[${i}:v]pad=1640:368:0:0:white[r${i}]`).join(';')};${sheetRows.map((_, i) => `[r${i}]`).join('')}vstack=inputs=${sheetRows.length}`,
    sheet,
  ]);
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));

  // summary
  for (const [name, e] of Object.entries(report.inputs as Record<string, Record<string, { image: { mean: number; p95: number; max: number }; patches?: { name: string; deltaE: number }[] }>>)) {
    const line = [...DELIVERY_COLORS, 'intermediateFloor'].map((c) => `${c}: mean ${e[c].image.mean} p95 ${e[c].image.p95} max ${e[c].image.max}`).join(' | ');
    console.log(`${name}  ${line}`);
  }
  const ch = (report.inputs as Record<string, Record<string, { patches?: { name: string; deltaE: number }[] }>>).chart;
  for (const p of ch.legacy.patches!)
    console.log(`  ${p.name.padEnd(16)} legacy ${String(p.deltaE).padStart(6)}  bt709 ${String(ch['bt709@1.0.0'].patches!.find((q) => q.name === p.name)!.deltaE).padStart(6)}`);
  console.log(`report: ${path.relative(paths.root, path.join(out, 'report.json'))}\nsheet: ${path.relative(paths.root, sheet)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
