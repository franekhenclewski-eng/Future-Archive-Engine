/**
 * Encode a shot's intermediate from its kept frames (frames.ts): `f0000.png` … in one folder → the per-shot MP4 the
 * editor composes. The arguments are the ones the streamed path gives ffmpeg (INTERMEDIATE_ARGS at the spec's frame
 * rate, no audio), by default with x264's threaded lookahead off (deterministicX264): the image2 demuxer decodes the
 * same PNG bytes the streamed path pipes, and the encode is a function of those frames and the arguments only; it equals
 * a streamed encode with the lookahead off (tests/encode-equivalence.test.ts;
 * docs/production/adr/ADR-037-frame-persistence.md). The Cycles backend keeps its arguments as given (`lookahead:
 * 'as-given'`), so its intermediates are the bytes it encoded before frames were shared.
 *
 * The output is written under a per-run partial name (`<shot>.<runId>.partial.mp4`) and renamed over the target, so two
 * runs never share a partial file. Checking the encoded file (frame count, size) is the caller's: this module may not
 * import the pipeline (`verify` lets the caller check the partial before the rename).
 */
import fs from 'node:fs';
import path from 'node:path';
import { ffmpeg } from './ffmpeg.js';
import { INTERMEDIATE_ARGS } from './encoding.js';

export interface EncodeFromFramesOptions {
  /** the frame folder: f0000.png … f(count−1).png */
  dir: string;
  fps: number;
  /** frames to encode (from f0000); later files in the folder are never read */
  count: number;
  /** encoder arguments; default INTERMEDIATE_ARGS */
  args?: readonly string[];
  /** scale to this size (lanczos), e.g. Cycles frames to the run's size */
  scale?: { width: number; height: number };
  outFile: string;
  /** the run that encodes (names the partial file) */
  runId: string;
  /** checks the encoded partial before it replaces `outFile`; throws to refuse it */
  verify?: (partial: string) => Promise<void> | void;
  /**
   * x264's threaded lookahead: `off` (default) turns it off (deterministicX264); `as-given` keeps the arguments as they
   * are (the Cycles backend: the encode it made before frames were shared, byte for byte).
   */
  lookahead?: 'off' | 'as-given';
}

/** The per-run partial file of an encode of `outFile`: `<dir>/<name>.<runId>.partial.mp4`. */
export function partialFile(outFile: string, runId: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(runId)) throw new Error(`encode: run id "${runId}" may hold letters, digits and "-" only`);
  return path.join(path.dirname(outFile), `${path.basename(outFile, path.extname(outFile))}.${runId}.partial.mp4`);
}

/**
 * Encoder arguments with x264's threaded lookahead off (`sync-lookahead=0`) when they encode with libx264; others are
 * returned unchanged. With the threaded lookahead on (x264's default), frame-type decisions depend on how fast frames
 * arrive, so the same frames can encode to different bytes: with ffmpeg 6.1.1, nine encodes of one 24-frame sequence
 * piped with 0 to 500 ms between frames gave four different files, and two encodes at the same pacing differed. Off,
 * the encode depends on the frames and the arguments only. It is not the default's encode: from files, short sequences
 * (12 to 45 frames) gave the same bytes either way, but 75 real Cycles frames gave other bytes (ADR-037).
 */
export function deterministicX264(args: readonly string[]): string[] {
  const out = [...args];
  const codec = out.findIndex((a, i) => (a === '-c:v' || a === '-vcodec' || a === '-codec:v') && out[i + 1] === 'libx264');
  if (codec < 0) return out;
  const p = out.indexOf('-x264-params');
  if (p < 0) return [...out, '-x264-params', 'sync-lookahead=0'];
  if (!/(^|:)sync-lookahead=/.test(out[p + 1] ?? '')) out[p + 1] = out[p + 1] ? `${out[p + 1]}:sync-lookahead=0` : 'sync-lookahead=0';
  return out;
}

/** The ffmpeg arguments of an encode from frames (exported for the equivalence test and for logs). */
export function encodeFromFramesArgs(o: Pick<EncodeFromFramesOptions, 'dir' | 'fps' | 'count' | 'args' | 'scale' | 'lookahead'>, out: string): string[] {
  const args = o.args ?? INTERMEDIATE_ARGS;
  return [
    '-framerate',
    String(o.fps),
    '-start_number',
    '0',
    '-i',
    path.join(o.dir, 'f%04d.png'),
    '-frames:v',
    String(o.count),
    ...(o.scale ? ['-vf', `scale=${o.scale.width}:${o.scale.height}:flags=lanczos`] : []),
    ...(o.lookahead === 'as-given' ? args : deterministicX264(args)),
    '-r',
    String(o.fps),
    '-an',
    out,
  ];
}

/** Encode the frames of `dir` into `outFile` (via a per-run partial file and a rename). */
export async function encodeShotFromFrames(o: EncodeFromFramesOptions): Promise<{ file: string; frames: number; seconds: number }> {
  if (!Number.isInteger(o.count) || o.count < 1) throw new Error(`encode: ${o.count} frames`);
  const t0 = Date.now();
  fs.mkdirSync(path.dirname(o.outFile), { recursive: true });
  const partial = partialFile(o.outFile, o.runId);
  try {
    await ffmpeg(encodeFromFramesArgs(o, partial));
    await o.verify?.(partial);
    fs.renameSync(partial, o.outFile);
  } catch (e) {
    fs.rmSync(partial, { force: true });
    throw e;
  }
  return { file: o.outFile, frames: o.count, seconds: (Date.now() - t0) / 1000 };
}
