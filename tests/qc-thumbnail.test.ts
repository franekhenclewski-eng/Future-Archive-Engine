/**
 * The QC thumbnail is a frame of the film's sixth shot (its last, in a shorter film), 30 frames in, and never a frame
 * outside that shot (src/engines/qc/report.ts). Before, the frame was the shot's start + 30 whatever the shot's length:
 * when that shot was the last and 30 frames or shorter (one second at 30 fps; the schema allows shots from 0.5 s), the
 * frame was past the film's end, ffmpeg selected nothing and wrote no file while exiting 0, and makePreviews then failed
 * renaming the missing thumbnail, so the QC stage, and with it the run, failed for a valid spec. When that shot was not
 * the last, the thumbnail showed a frame of a later shot. Found in the Part VI rehearsal of the first testbed film through
 * QC (queue slot Q1).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTimeline } from '../src/core/timeline.js';
import { makePreviews, thumbnailFrame } from '../src/engines/qc/report.js';
import { twoShotSpec } from './film-fixtures.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-qc-thumb-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A silent 72x128 film at 30 fps: one flat colour per shot, `frames[i]` frames of `colours[i]`. */
function colourFilm(name: string, frames: number[], colours: string[]): string {
  const file = path.join(tmp, name);
  const inputs = frames.flatMap((n, i) => ['-f', 'lavfi', '-i', `color=c=${colours[i]}:size=72x128:rate=30:duration=${n / 30}`]);
  const concat = `${frames.map((_, i) => `[${i}:v]`).join('')}concat=n=${frames.length}:v=1:a=0[v]`;
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-v',
    'error',
    ...inputs,
    '-filter_complex',
    concat,
    '-map',
    '[v]',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    file,
  ]);
  return file;
}

/** The mean red and blue of a JPEG (decoded by ffmpeg to raw RGB). */
function meanRedBlue(file: string): { r: number; b: number } {
  const rgb = execFileSync('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  let r = 0;
  let b = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    r += rgb[i];
    b += rgb[i + 2];
  }
  const n = rgb.length / 3;
  return { r: r / n, b: b / n };
}

describe('QC thumbnail frame', () => {
  it('is 30 frames into the sixth shot when that shot is long enough (unchanged for every film that had a thumbnail)', () => {
    const spec = twoShotSpec();
    const timeline = buildTimeline({ ...spec, shots: Array.from({ length: 8 }, (_, i) => ({ ...spec.shots[i % 2], id: `S0${i + 1}`, duration: 1.5 })) });
    expect(thumbnailFrame(timeline)).toBe(timeline.shots[5].startFrame + 30);
  });

  it('stays inside the sixth shot when it is 30 frames or shorter', () => {
    const spec = twoShotSpec();
    // S06 is 0.5 s (15 frames): 30 frames in would be a frame of S07
    const timeline = buildTimeline({ ...spec, shots: Array.from({ length: 7 }, (_, i) => ({ ...spec.shots[i % 2], id: `S0${i + 1}`, duration: i === 5 ? 0.5 : 1 })) });
    const s6 = timeline.shots[5];
    expect(s6.frames).toBe(15);
    expect(thumbnailFrame(timeline)).toBe(s6.startFrame + 14);
  });

  it('makes the previews of a film whose last shot is one second long, the thumbnail a frame of that shot', async () => {
    // the fixture's two one-second shots: the old frame (second shot's start + 30 = 60) is past the film's 60 frames
    const timeline = buildTimeline(twoShotSpec());
    expect(timeline.shots.map((s) => s.frames)).toEqual([30, 30]);
    const dir = path.join(tmp, 'qc');
    const p = await makePreviews(colourFilm('short.mp4', [30, 30], ['red', 'blue']), timeline, dir, { audio: false });
    expect(fs.readdirSync(dir).sort()).toEqual(['contact-sheet.jpg', 'thumbnail.jpg']);
    const c = meanRedBlue(p.thumbnail);
    expect(c.b, 'the thumbnail shows the last shot (blue), not the first (red)').toBeGreaterThan(c.r + 100);
  });
});
