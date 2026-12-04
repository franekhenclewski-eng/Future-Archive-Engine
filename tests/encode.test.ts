import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ffmpeg } from '../src/lib/media/ffmpeg.js';
import { DELIVERY_VIDEO_ARGS, REVIEW_VIDEO_ARGS } from '../src/lib/media/encoding.js';

describe('delivery encode', () => {
  it('review args differ from delivery only in preset and CRF', () => {
    const diff = DELIVERY_VIDEO_ARGS.map((a, i) => (a === REVIEW_VIDEO_ARGS[i] ? null : `${DELIVERY_VIDEO_ARGS[i - 1]} ${a}→${REVIEW_VIDEO_ARGS[i]}`)).filter(Boolean);
    expect(diff).toEqual(['-preset slow→veryfast', '-crf 22→23']);
  });

  it.each([
    ['delivery', DELIVERY_VIDEO_ARGS],
    ['review', REVIEW_VIDEO_ARGS],
  ])('%s is bit-reproducible (same input → same file, no VBV)', async (_name, ARGS) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-enc-'));
    const src = ['-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30:duration=1.5,noise=alls=12:allf=t:all_seed=7'];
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
