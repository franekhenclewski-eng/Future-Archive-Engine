/**
 * Transparency in kept frames (src/engines/qc/alpha.ts): the share of pixels with alpha below 255 per frame and the
 * worst frame. The decoding tests need ffmpeg (skipped without it, as SKIPPED, never counted as passed).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alphaShare, alphaStats } from '../src/engines/qc/index.js';
import { ffmpeg } from '../src/lib/media/ffmpeg.js';

const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;

describe('alpha share (pure)', () => {
  it('counts pixels below 255 and fully clear pixels', () => {
    expect(alphaShare(new Uint8Array([255, 255, 255, 255]))).toEqual({ transparentShare: 0, clearShare: 0, minAlpha: 255 });
    expect(alphaShare(new Uint8Array([255, 254, 0, 128]))).toEqual({ transparentShare: 0.75, clearShare: 0.25, minAlpha: 0 });
    expect(alphaShare(new Uint8Array([]))).toEqual({ transparentShare: 0, clearShare: 0, minAlpha: 255 });
  });
});

describe.skipIf(!HAS_FFMPEG)('alphaStats on PNG files (ffmpeg)', () => {
  const W = 16;
  const H = 12;
  let dir = '';
  const png = async (name: string, alphaAt: (x: number, y: number) => number, pixFmt: 'rgba' | 'rgb24' = 'rgba') => {
    const raw = path.join(dir, `${name}.raw`);
    const out = path.join(dir, `${name}.png`);
    const px = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.set([40 + x * 8, 60 + y * 10, 120, alphaAt(x, y)], (y * W + x) * 4);
    fs.writeFileSync(raw, px);
    await ffmpeg(['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', raw, '-pix_fmt', pixFmt, out]);
    return out;
  };
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-alpha-'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('an opaque RGBA frame gives 0; a frame with a transparent quarter gives 0.25 and is the worst', async () => {
    const opaque = await png('opaque', () => 255);
    const quarter = await png('quarter', (x, y) => (x < W / 2 && y < H / 2 ? 0 : 255));
    const s = await alphaStats([opaque, quarter, opaque]);
    expect(s.frames.map((f) => f.transparentShare)).toEqual([0, 0.25, 0]);
    expect(s.frames[1]).toMatchObject({ width: W, height: H, alphaChannel: true, clearShare: 0.25, minAlpha: 0 });
    expect(s.frames[0]).toMatchObject({ alphaChannel: true, minAlpha: 255 });
    expect(s.worst).toEqual({ index: 1, file: quarter, transparentShare: 0.25 });
    expect(s.framesWithTransparency).toBe(1);
  });

  it('partial alpha counts as transparent but not as clear; an RGB frame (no alpha channel) reads as opaque', async () => {
    const soft = await png('soft', (x) => (x === 0 ? 200 : 255));
    const rgb = await png('rgb', (x, y) => (x < W / 2 && y < H / 2 ? 0 : 255), 'rgb24');
    const s = await alphaStats([soft, rgb]);
    expect(s.frames[0]).toMatchObject({ transparentShare: 1 / W, clearShare: 0, minAlpha: 200 });
    expect(s.frames[1]).toMatchObject({ alphaChannel: false, transparentShare: 0, minAlpha: 255 });
    expect(s.worst?.index).toBe(0);
  });

  it('no frames: no worst frame; a missing file is an error', async () => {
    expect(await alphaStats([])).toEqual({ frames: [], worst: null, framesWithTransparency: 0 });
    await expect(alphaStats([path.join(dir, 'nope.png')])).rejects.toThrow(/not found/);
  });
});
