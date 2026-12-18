import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pixFmtInfo, probeImage, readFilter, readRgb, writeRgbPng } from '../src/lib/media/image.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-image-io-'));
const f = (n: string) => path.join(dir, n);
const ff = (args: string[]) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-y', ...args]);
  if (r.status !== 0) throw new Error(String(r.stderr));
};
/** the command line a consumer used before the shared reader (kept here as the reference) */
const legacy = (file: string, vf: string[] = []) =>
  new Uint8Array(spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-i', file, ...vf, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 1 << 28 }).stdout);
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

beforeAll(() => {
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=96x64', '-frames:v', '1', '-pix_fmt', 'rgb24', f('rgb.png')]);
  // alpha varies across the image: a left-to-right ramp
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=96x64',
    '-f',
    'lavfi',
    '-i',
    'gradients=size=96x64:c0=black:c1=white:x0=0:y0=0:x1=95:y1=0',
    '-filter_complex',
    '[1]format=gray[a];[0][a]alphamerge,format=rgba',
    '-frames:v',
    '1',
    f('rgba.png'),
  ]);
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=96x64', '-frames:v', '1', '-pix_fmt', 'gray', f('grey.png')]);
  // the 8-bit image widened to 16 bits (exact: × 257), so reading it back must give the 8-bit values
  ff(['-i', f('rgb.png'), '-pix_fmt', 'rgb48be', f('deep.png')]);
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=96x64:rate=25', '-frames:v', '3', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-qp', '0', f('clip.mp4')]);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('shared image reader: pixel formats', () => {
  it('names alpha, grey, YUV and depth from the pixel format', () => {
    expect(pixFmtInfo('rgb24')).toEqual({ alpha: false, grey: false, yuv: false, bitsPerComponent: 8 });
    expect(pixFmtInfo('rgba')).toMatchObject({ alpha: true, grey: false });
    expect(pixFmtInfo('ya8')).toMatchObject({ alpha: true, grey: true });
    expect(pixFmtInfo('gray16be')).toMatchObject({ grey: true, alpha: false, bitsPerComponent: 16 });
    expect(pixFmtInfo('rgb48be')).toMatchObject({ bitsPerComponent: 16 });
    expect(pixFmtInfo('yuv420p')).toMatchObject({ yuv: true, bitsPerComponent: 8 });
    expect(pixFmtInfo('yuv410p')).toMatchObject({ yuv: true, bitsPerComponent: 8 });
    expect(pixFmtInfo('yuv420p10le')).toMatchObject({ yuv: true, bitsPerComponent: 10 });
    expect(pixFmtInfo('yuva420p')).toMatchObject({ yuv: true, alpha: true });
    expect(pixFmtInfo('pal8').alpha).toBe(false);
  });

  // Regression (Graphify review of pull request 1): the digits before le/be were always read as the depth, so rgb565le
  // reported 65 bits a component, rgb444le 44, ayuv64le 64 and nv20le 20. The depths are ffmpeg's (`ffmpeg -pix_fmts`).
  it('reads no depth from digits that count the bits of a pixel, or of each component', () => {
    for (const [fmt, bits] of [
      ['rgb565le', 6],
      ['bgr565be', 6],
      ['rgb555le', 5],
      ['bgr555be', 5],
      ['rgb444le', 4],
      ['bgr444be', 4],
      ['ayuv64le', 16],
      ['xv36be', 12],
      ['xv30le', 10],
      ['nv20le', 10],
      // digits that are a depth still give it
      ['rgba64le', 16],
      ['bgr48be', 16],
      ['yuv444p16le', 16],
      ['gbrp12be', 12],
      ['p010le', 10],
      ['gray9le', 9],
      ['grayf32le', 32],
    ] as const)
      expect(pixFmtInfo(fmt).bitsPerComponent, fmt).toBe(bits);
  });

  it('builds the filter chain from the options', () => {
    expect(readFilter({ alpha: false, yuv: false }, {})).toEqual([]);
    expect(readFilter({ alpha: false, yuv: false }, { width: 10, height: 20 })).toEqual(['-vf', 'scale=10:20:flags=area']);
    expect(readFilter({ alpha: true, yuv: false }, { alpha: 'over-black' })).toEqual(['-vf', 'premultiply=inplace=1']);
    expect(readFilter({ alpha: false, yuv: true }, {})).toEqual(['-vf', 'scale=flags=accurate_rnd+full_chroma_int,format=rgb24']);
  });
});

describe('shared image reader: values', () => {
  it('reads RGB PNGs byte-identically to the earlier readers, with and without scaling', async () => {
    const full = await readRgb(f('rgb.png'));
    expect([full.width, full.height]).toEqual([96, 64]);
    expect(same(full.data, legacy(f('rgb.png')))).toBe(true);
    const small = await readRgb(f('rgb.png'), { width: 48, height: 32 });
    expect(same(small.data, legacy(f('rgb.png'), ['-vf', 'scale=48:32:flags=area']))).toBe(true);
  });

  it('refuses alpha unless told what it means; drop keeps the stored colour, over-black multiplies by alpha', async () => {
    await expect(readRgb(f('rgba.png'))).rejects.toThrow(/alpha channel/);
    const dropped = await readRgb(f('rgba.png'), { alpha: 'drop' });
    expect(same(dropped.data, legacy(f('rgba.png')))).toBe(true); // what lookref and parity did with Three.js frames
    const over = await readRgb(f('rgba.png'), { alpha: 'over-black' });
    // left column alpha ≈ 0: black; right column alpha ≈ 1: the stored colour
    const px = (img: { data: Uint8Array; width: number }, x: number, y: number) => [...img.data.slice((y * img.width + x) * 3, (y * img.width + x) * 3 + 3)];
    expect(Math.max(...px(over, 0, 30))).toBeLessThanOrEqual(3);
    const right = px(over, 95, 30);
    const stored = px(dropped, 95, 30);
    for (let c = 0; c < 3; c++) expect(Math.abs(right[c] - stored[c])).toBeLessThanOrEqual(2);
  });

  it('expands grey to R = G = B and reduces 16-bit to 8-bit', async () => {
    const g = await readRgb(f('grey.png'));
    for (let i = 0; i < g.data.length; i += 3) expect(g.data[i] === g.data[i + 1] && g.data[i] === g.data[i + 2]).toBe(true);
    const deep = await readRgb(f('deep.png'));
    const eight = await readRgb(f('rgb.png'));
    let worst = 0;
    for (let i = 0; i < deep.data.length; i++) worst = Math.max(worst, Math.abs(deep.data[i] - eight.data[i]));
    expect(worst).toBe(0);
  });

  it('decodes the first video frame as a tag-honouring player does (the colour check reader)', async () => {
    const info = await probeImage(f('clip.mp4'));
    expect(info.yuv).toBe(true);
    const v = await readRgb(f('clip.mp4'));
    const ref = legacy(f('clip.mp4'), ['-frames:v', '1', '-vf', 'scale=flags=accurate_rnd+full_chroma_int,format=rgb24']);
    expect(same(v.data, ref)).toBe(true);
  });

  it('rejects missing files, non-images and half-given sizes', async () => {
    await expect(readRgb(f('nope.png'))).rejects.toThrow(/not found/);
    fs.writeFileSync(f('text.png'), 'not an image');
    await expect(readRgb(f('text.png'))).rejects.toThrow();
    await expect(readRgb(f('rgb.png'), { width: 10 })).rejects.toThrow(/both width and height/);
  });

  it('writes what it reads (lossless round trip) and refuses a wrong byte count', async () => {
    const a = await readRgb(f('rgb.png'));
    await writeRgbPng(a, f('copy.png'));
    expect(same((await readRgb(f('copy.png'))).data, a.data)).toBe(true);
    await expect(writeRgbPng({ width: 2, height: 2, data: new Uint8Array(5) }, f('bad.png'))).rejects.toThrow(/bytes/);
  });
});
