// Stacking sheet rows into one image (src/lib/media/ffmpeg.ts stackArgs). ffmpeg's vstack and hstack filters refuse
// fewer than two inputs, so a benchmark of one shot (`cycles-sampling <id> S05`, `cycles-temporal <id> S01`) measured
// every setting, wrote its report and then exited 1 at the sheet without its line in docs/benchmarks/history.jsonl.
// The delivery colour check (src/cli/colorcheck.ts) had the same filter: run without a frame argument (the chart
// alone, its documented usage) it exited 1 at the sheet before it wrote report.json.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ffmpeg, stackArgs } from '../src/lib/media/ffmpeg.js';
import { probeImage } from '../src/lib/media/image.js';

const REPO = path.join(import.meta.dirname, '..');
const TSX = path.join(REPO, 'node_modules', '.bin', 'tsx');
const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function solid(dir: string, name: string, color: string, size = '32x16'): Promise<string> {
  const file = path.join(dir, name);
  await ffmpeg(['-f', 'lavfi', '-i', `color=${color}:s=${size}`, '-frames:v', '1', file]);
  return file;
}

describe('stackArgs', () => {
  it('stacks two or more images with the filter and copies a single image without one', () => {
    expect(stackArgs(['a.png'], 'out.png')).toEqual(['-i', 'a.png', 'out.png']);
    expect(stackArgs(['a.png', 'b.png'], 'out.png')).toEqual(['-i', 'a.png', '-i', 'b.png', '-filter_complex', '[0:v][1:v]vstack=inputs=2', 'out.png']);
    expect(stackArgs(['a.png', 'b.png', 'c.png'], 'out.png', 'h')).toEqual(['-i', 'a.png', '-i', 'b.png', '-i', 'c.png', '-filter_complex', '[0:v][1:v][2:v]hstack=inputs=3', 'out.png']);
    expect(() => stackArgs([], 'out.png')).toThrow(/no image/);
  });

  it.skipIf(!HAS_FFMPEG)('gives a sheet for one row and for two rows (ffmpeg refuses vstack=inputs=1)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-stack-'));
    dirs.push(dir);
    const red = await solid(dir, 'red.png', 'red');
    const blue = await solid(dir, 'blue.png', 'blue');
    const one = path.join(dir, 'one.png');
    await ffmpeg(stackArgs([red], one));
    expect(await probeImage(one)).toMatchObject({ width: 32, height: 16 });
    const two = path.join(dir, 'two.png');
    await ffmpeg(stackArgs([red, blue], two));
    expect(await probeImage(two)).toMatchObject({ width: 32, height: 32 });
    // the filter the benchmarks wrote before, for the record of why one image is copied
    const old = await ffmpeg(['-i', red, '-filter_complex', '[0:v]vstack=inputs=1', path.join(dir, 'old.png')], { allowFail: true });
    expect(old.code).not.toBe(0);
  });

  it('is what the Cycles benchmarks use for their sheet', () => {
    for (const file of ['src/cli/cycles-sampling.ts', 'src/cli/cycles-temporal.ts']) {
      const src = fs.readFileSync(path.join(REPO, file), 'utf8');
      expect(src, file).toMatch(/stackArgs\(sheetRows, path\.join\(out, 'sheet\.png'\)\)/);
      expect(src, file).not.toMatch(/vstack=inputs=\$\{sheetRows\.length\}/);
    }
  });

  it.skipIf(!HAS_FFMPEG)(
    'lets the colour check run on the chart alone (one sheet row)',
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-colorcheck-'));
      dirs.push(dir);
      const env = { ...process.env, FAE_OUTPUT_DIR: dir };
      const r = spawnSync(TSX, [path.join(REPO, 'src', 'cli', 'colorcheck.ts')], { encoding: 'utf8', timeout: 120_000, env });
      expect(r.status, r.stderr).toBe(0);
      const runs = fs.readdirSync(path.join(dir, '_color'));
      expect(runs).toHaveLength(1);
      const run = path.join(dir, '_color', runs[0]);
      const report = JSON.parse(fs.readFileSync(path.join(run, 'report.json'), 'utf8')) as { inputs: Record<string, unknown> };
      expect(Object.keys(report.inputs)).toEqual(['chart']);
      expect(await probeImage(path.join(run, 'sheet.png'))).toMatchObject({ width: 1640, height: 368 });
    },
    150_000,
  );
});
