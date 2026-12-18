/**
 * Shared post stage for Cycles frames: the look's display-referred grade and lens character (src/core/look/grade.ts
 * gradeImage, the CPU twin of the Three.js ArchiveGradeShader) applied to the rendered PNG sequence on its way to
 * the intermediate MP4. One decode process, the grade in Node, one encode process; no intermediate files.
 *
 * Used only when the scene contract carries `look.grade` (a spec `look`); production Cycles shots without a look are
 * encoded exactly as before (no grade, docs/COLOR_MANAGEMENT.md). Per-frame post controls (flash, glitch, fade) are
 * not in the contract and therefore not applied here.
 *
 * A frame that cannot be graded or written ends both processes, and waits for them, before the error is thrown. A
 * decode that fails is reported with the decoder's own output, an encode that fails with the encoder's.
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
  // the decoder's own words for a decode that fails, and its end: its exit code, or -1 when it could not be started
  let decErr = '';
  dec.stderr.on('data', (d) => {
    decErr = (decErr + d).slice(-4000);
  });
  const decoded = new Promise<number>((res) => {
    dec.on('error', (e) => {
      decErr += e.message;
      res(-1);
    });
    dec.on('close', (c) => res(c ?? 1));
  });
  let pending: Buffer = Buffer.alloc(0);
  let frame = 0;
  let gradeMs = 0;
  try {
    for await (const chunk of dec.stdout as AsyncIterable<Buffer>) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= size) {
        const t = Date.now();
        const graded = gradeImage(new Uint8Array(pending.buffer, pending.byteOffset, size), w, h, frame, opts.grade);
        gradeMs += Date.now() - t;
        await enc.write(graded); // rejects with the encoder's own error when the encoder has exited
        pending = pending.subarray(size);
        frame++;
      }
    }
  } catch (e) {
    // a frame that could not be graded or written: neither process outlives the error (an encoder left waiting for
    // input keeps the Node process alive after the failure is reported)
    enc.stdin.destroy();
    dec.kill();
    await Promise.all([enc.done.catch(() => undefined), decoded]);
    throw e;
  }
  const code = await decoded;
  enc.stdin.end();
  if (code !== 0) {
    await enc.done.catch(() => undefined); // an encoder without frames fails too: the decoder's reason is the cause
    throw new Error(`graded encode failed (decode ${code}): ${outputTail(decErr, 400)}`);
  }
  await enc.done; // rejects with the encoder's own error
  return { frames: frame, gradeMs };
}
