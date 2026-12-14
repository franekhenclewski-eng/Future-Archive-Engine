/**
 * Shared post stage for Cycles frames: the look's display-referred grade and lens character (src/core/look/grade.ts
 * gradeImage, the CPU twin of the Three.js ArchiveGradeShader) applied to the rendered PNG sequence on its way to
 * the intermediate MP4. One decode process, the grade in Node, one encode process; no intermediate files.
 *
 * Used only when the scene contract carries `look.grade` (a spec `look`); production Cycles shots without a look are
 * encoded exactly as before (no grade, docs/COLOR_MANAGEMENT.md). Per-frame post controls (flash, glitch, fade) are
 * not in the contract and therefore not applied here.
 */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { gradeImage, type GradeParams } from '../../core/look/grade.js';
import { outputTail } from '../../core/paths.js';
import { ffmpegBin, ffmpegPipe } from '../../lib/media/ffmpeg.js';
import { INTERMEDIATE_ARGS } from '../../lib/media/encoding.js';

export async function encodeGraded(opts: {
  framesDir: string;
  width: number;
  height: number;
  fps: number;
  grade: GradeParams;
  outFile: string;
  scale: { width: number; height: number };
}): Promise<{ frames: number; gradeMs: number }> {
  const { width: w, height: h } = opts;
  const size = w * h * 3;
  const enc = ffmpegPipe([
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    `${w}x${h}`,
    '-framerate',
    String(opts.fps),
    '-i',
    'pipe:0',
    '-vf',
    `scale=${opts.scale.width}:${opts.scale.height}:flags=lanczos`,
    ...INTERMEDIATE_ARGS,
    '-r',
    String(opts.fps),
    '-an',
    opts.outFile,
  ]);
  const dec = spawn(ffmpegBin(), [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-framerate',
    String(opts.fps),
    '-i',
    path.join(opts.framesDir, 'f%04d.png'),
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ]);
  let pending: Buffer = Buffer.alloc(0);
  let frame = 0;
  let gradeMs = 0;
  const write = (b: Uint8Array) => new Promise<void>((res, rej) => enc.stdin.write(b, (e) => (e ? rej(e) : res())));
  for await (const chunk of dec.stdout as AsyncIterable<Buffer>) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= size) {
      const t = Date.now();
      const graded = gradeImage(new Uint8Array(pending.buffer, pending.byteOffset, size), w, h, frame, opts.grade);
      gradeMs += Date.now() - t;
      await write(graded);
      pending = pending.subarray(size);
      frame++;
    }
  }
  const code = await new Promise<number>((res) => (dec.exitCode !== null ? res(dec.exitCode) : dec.on('close', (c) => res(c ?? 1))));
  enc.stdin.end();
  const done = await enc.done;
  if (code !== 0 || done.code !== 0) throw new Error(`graded encode failed (decode ${code}, encode ${done.code}): ${outputTail(done.stderr ?? '', 400)}`);
  return { frames: frame, gradeMs };
}
