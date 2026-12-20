import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ffmpeg } from '../src/lib/media/ffmpeg.js';
import { DELIVERY_FPS, DELIVERY_LEVEL, DELIVERY_VIDEO_ARGS, H264_LEVELS, REVIEW_VIDEO_ARGS, frameMacroblocks } from '../src/lib/media/encoding.js';
import { QUALITY } from '../src/engines/render/index.js';

describe('delivery encode', () => {
  it('holds the highest frame rate a film may have at the final size within the H.264 level of the delivery encode', () => {
    expect(DELIVERY_VIDEO_ARGS[DELIVERY_VIDEO_ARGS.indexOf('-level:v') + 1]).toBe('4.2');
    // H.264 Table A-1: level 4.2 allows 522,240 macroblocks (16x16) a second
    const macroblocks = Math.ceil(QUALITY.final.width / 16) * Math.ceil(QUALITY.final.height / 16);
    expect(macroblocks * DELIVERY_FPS.max).toBeLessThanOrEqual(522_240);
    expect(DELIVERY_FPS.min).toBeGreaterThan(0);
    expect(Number.isInteger(DELIVERY_FPS.min) && Number.isInteger(DELIVERY_FPS.max)).toBe(true);
  });

  it('states the limits of the level the delivery encode declares, and a frame inside them is inside the rate at every fps', () => {
    expect(DELIVERY_VIDEO_ARGS[DELIVERY_VIDEO_ARGS.indexOf('-level:v') + 1]).toBe(DELIVERY_LEVEL.level);
    // H.264 Table A-1, level 4.2: MaxFS 8,704 macroblocks, MaxMBPS 522,240
    expect(DELIVERY_LEVEL).toEqual({ level: '4.2', maxFrameMacroblocks: 8704, maxMacroblocksPerSecond: 522_240 });
    // the validator checks the frame only: that is enough while the largest frame at the highest fps fits the rate
    expect(DELIVERY_LEVEL.maxFrameMacroblocks * DELIVERY_FPS.max).toBeLessThanOrEqual(DELIVERY_LEVEL.maxMacroblocksPerSecond);
    expect(frameMacroblocks(QUALITY.final.width, QUALITY.final.height)).toBe(8160);
    expect(frameMacroblocks(1080, 1922)).toBe(68 * 121); // a partial macroblock counts whole
  });

  it('takes the limits of the delivery level from H264_LEVELS: the level 4.2 limits are written once', () => {
    expect(Object.isFrozen(DELIVERY_LEVEL)).toBe(true);
    expect(Object.keys(DELIVERY_LEVEL)).toEqual(['level', 'maxFrameMacroblocks', 'maxMacroblocksPerSecond']);
    const { level, ...limits } = DELIVERY_LEVEL;
    expect(limits).toEqual(H264_LEVELS[Number(level.replace('.', ''))]);
    // one source: a change to the table's row is the delivery level's change too
    const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'lib', 'media', 'encoding.ts'), 'utf8');
    expect(source.match(/\b8_?704\b/g)).toHaveLength(1);
    expect(source.match(/\b522_?240\b/g)).toHaveLength(1);
  });

  it('review args differ from delivery only in preset and CRF', () => {
    const diff = DELIVERY_VIDEO_ARGS.map((a, i) => (a === REVIEW_VIDEO_ARGS[i] ? null : `${DELIVERY_VIDEO_ARGS[i - 1]} ${a}→${REVIEW_VIDEO_ARGS[i]}`)).filter(Boolean);
    expect(diff).toEqual(['-preset slow→veryfast', '-crf 22→23']);
  });

  it.each([
    ['delivery', DELIVERY_VIDEO_ARGS],
    ['review', REVIEW_VIDEO_ARGS],
  ])('%s is bit-reproducible (same input → same file, no VBV)', async (_name, ARGS) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-enc-'));
    // What is under test is the argument set (CRF, no VBV), not the frame size: VBV made multi-threaded x264
    // non-deterministic at every size we measured. 540x960 still runs x264 frame-threaded with lookahead, at a
    // quarter of the pixels; at 1080x1920 the slow preset took ~16 s per encode under CPU load and this test
    // (2 encodes + 2 decodes per case, in parallel with other test files) ran into the 60 s test timeout.
    // See docs/character-visual/06-iteration-2.md §6.10 for the measurements.
    const src = ['-f', 'lavfi', '-i', 'testsrc2=size=540x960:rate=30:duration=1.5,noise=alls=12:allf=t:all_seed=7'];
    const hashes: string[] = [];
    for (const n of [1, 2]) {
      const out = path.join(dir, `e${n}.mp4`);
      await ffmpeg([...src, ...ARGS, '-fflags', '+bitexact', '-map_metadata', '-1', out]);
      // compare the decoded video (container timestamps/metadata are not the subject here)
      const r = await ffmpeg(['-v', 'error', '-i', out, '-map', '0:v', '-f', 'md5', '-']);
      hashes.push(r.stdout.trim());
    }
    fs.rmSync(dir, { recursive: true });
    expect(hashes[0]).toMatch(/^MD5=/);
    expect(hashes[0]).toBe(hashes[1]);
  });
});
