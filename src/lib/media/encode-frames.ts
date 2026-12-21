/**
 * Encode a shot's intermediate from its kept frames (frames.ts): `f0000.png` … in one folder → the per-shot MP4 the
 * editor composes. By default the arguments are the ones the streamed path of the Three.js backend gives ffmpeg
 * (deterministicIntermediateArgs: INTERMEDIATE_ARGS made deterministic with the CPU capabilities x264 detects, at the
 * spec's frame rate, no audio): x264's threaded lookahead off and, on an AVX-512 CPU, x264's AVX-512 code off. The image2
 * demuxer decodes the same PNG bytes the streamed path pipes, and the encode is a function of those frames and the
 * arguments only; it equals the streamed encode of the same frames (tests/encode-equivalence.test.ts,
 * tests/shot-render-frames.test.ts; docs/production/adr/ADR-037-frame-persistence.md). The Cycles backend keeps its
 * arguments as given (`lookahead: 'as-given'`), so its intermediates are the bytes it encoded before frames were shared.
 *
 * The output is written under a per-run partial name (`<shot>.<runId>.partial.mp4`) and renamed over the target, so two
 * runs never share a partial file. Checking the encoded file (frame count, size) is the caller's: this module may not
 * import the pipeline (`verify` lets the caller check the partial before the rename).
 */
import fs from 'node:fs';
import path from 'node:path';
import { ffmpeg, ffmpegBin, run } from './ffmpeg.js';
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
  /**
   * x264's CPU capabilities for the deterministic arguments (x264Capabilities); encodeShotFromFrames reads them itself
   * when they are not given. Not used with `lookahead: 'as-given'`.
   */
  x264Cpu?: readonly string[];
}

/** The per-run partial file of an encode of `outFile`: `<dir>/<name>.<runId>.partial.mp4`. */
export function partialFile(outFile: string, runId: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(runId)) throw new Error(`encode: run id "${runId}" may hold letters, digits and "-" only`);
  return path.join(path.dirname(outFile), `${path.basename(outFile, path.extname(outFile))}.${runId}.partial.mp4`);
}

/**
 * Encoder arguments that make a libx264 encode a function of its frames and arguments only; others are returned
 * unchanged. Two x264 parameters are added to `-x264-params`, each unless it is given there already:
 *
 * - `sync-lookahead=0`: x264's threaded lookahead off. With it on (x264's default), frame-type decisions depend on how
 *   fast frames arrive: with ffmpeg 6.1.1, nine encodes of one 24-frame sequence piped with 0 to 500 ms between frames
 *   gave four different files. It is not the default's encode: from files, short sequences (12 to 45 frames) gave the
 *   same bytes either way, but 75 real Cycles frames gave other bytes (ADR-037).
 * - `asm=<cpu without AVX512>`, only when `cpu` (x264Capabilities) holds AVX512: x264 164 r3108's AVX-512 macroblock-tree
 *   code reads memory it allocated and never wrote, so the same frames and arguments gave as many files as heap fills
 *   (glibc MALLOC_PERTURB_ 1, 85 and 170: three files, each reproducible; mbtree off, AVX-512 off or no asm: one file
 *   for every fill). The image2 and image2pipe processes have other heap histories, so they encoded the same frames
 *   differently (CI of pull request 18). The other capabilities stay as x264 detected them: 30 frames at 1080×1920
 *   took 13.9 s with AVX2 against 15.1 s with AVX-512 (no asm: 37.2 s).
 */
export function deterministicX264(args: readonly string[], cpu: readonly string[] = []): string[] {
  const out = [...args];
  const codec = out.findIndex((a, i) => (a === '-c:v' || a === '-vcodec' || a === '-codec:v') && out[i + 1] === 'libx264');
  if (codec < 0) return out;
  const params = ['sync-lookahead=0'];
  if (cpu.includes('AVX512')) params.push(`asm=${cpu.filter((c) => c !== 'AVX512').join(',') || '0'}`);
  const p = out.indexOf('-x264-params');
  if (p < 0) return [...out, '-x264-params', params.join(':')];
  const given = out[p + 1] ?? '';
  const added = params.filter((kv) => !new RegExp(`(^|:)${kv.slice(0, kv.indexOf('='))}=`).test(given));
  if (added.length) out[p + 1] = [given, ...added].filter(Boolean).join(':');
  return out;
}

/**
 * The CPU capabilities x264 detects, as libx264 logs them (`using cpu capabilities: MMX2 SSE2Fast … AVX2 AVX512`); []
 * for `none!` or when the line is missing.
 */
export function parseX264Capabilities(log: string): string[] {
  const m = /using cpu capabilities: *([^\r\n]*)/.exec(log);
  const names = m?.[1]?.trim() ?? '';
  return names === '' || names === 'none!' ? [] : names.split(/\s+/);
}

const capabilities = new Map<string, Promise<string[]>>();

/**
 * The CPU capabilities libx264 detects in the configured ffmpeg (ffmpegBin), from a one-frame encode, once per ffmpeg
 * binary. [] when it cannot tell (no libx264, a failed run): deterministicX264 then leaves x264's CPU code as it is.
 * Only an answer is kept (x264's capability line, or an exit 0 such as `none!`): a probe that could not start, or that
 * ended in an error before x264 logged the line (a kill, no libx264), gives [] to its callers and the next call asks
 * the binary again, so one failure does not leave every later encode of the process with x264's AVX-512 code.
 */
export function x264Capabilities(): Promise<string[]> {
  const bin = ffmpegBin();
  let p = capabilities.get(bin);
  if (!p) {
    const frame = Buffer.alloc(16 * 16 * 1.5); // one black 16×16 yuv420p frame
    p = run('ffmpeg', ['-hide_banner', '-loglevel', 'info', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', '16x16', '-i', 'pipe:0', '-frames:v', '1', '-c:v', 'libx264', '-f', 'null', '-'], {
      input: frame,
      allowFail: true,
    })
      .then((r) => {
        if (r.code !== 0 && !/using cpu capabilities:/.test(r.stderr)) throw new Error(`x264 probe: ffmpeg exited ${r.code}`);
        return parseX264Capabilities(r.stderr);
      })
      .catch(() => {
        capabilities.delete(bin);
        return [];
      });
    capabilities.set(bin, p);
  }
  return p;
}

/**
 * The encoder arguments of a Three.js shot intermediate, one function for both of its encodes: the frames streamed into
 * ffmpeg as they are drawn (renderShot) and the kept frames encoded from their files (encodeShotFromFrames' default).
 * `args` (default INTERMEDIATE_ARGS) made deterministic (deterministicX264) with `cpu`, else with the capabilities x264
 * detects (x264Capabilities: one probe per ffmpeg binary, so one await per shot, never per frame). With the same
 * arguments on both paths a shot's intermediate is a function of its frames only, whichever path encoded it: before,
 * the streamed path passed INTERMEDIATE_ARGS as they are, so on an AVX-512 CPU its bytes depended on x264's heap and
 * differed from the encode of the same frames from files (ADR-037, activation of `frames.persist`).
 */
export async function deterministicIntermediateArgs(args: readonly string[] = INTERMEDIATE_ARGS, cpu?: readonly string[]): Promise<string[]> {
  return deterministicX264(args, cpu ?? (await x264Capabilities()));
}

/** The ffmpeg command of an encode from frames with these encoder arguments. */
function framesCommand(o: Pick<EncodeFromFramesOptions, 'dir' | 'fps' | 'count' | 'scale'>, encoder: readonly string[], out: string): string[] {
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
    ...encoder,
    '-r',
    String(o.fps),
    '-an',
    out,
  ];
}

/**
 * The ffmpeg arguments of an encode from frames, which encodeShotFromFrames runs (exported for its tests). The one place
 * that decides its encoder arguments: as given with `lookahead: 'as-given'` (Cycles), else made deterministic
 * (deterministicX264) with `x264Cpu`; with the capabilities x264 detects, those are the arguments renderShot streams with
 * (deterministicIntermediateArgs).
 */
export function encodeFromFramesArgs(o: Pick<EncodeFromFramesOptions, 'dir' | 'fps' | 'count' | 'args' | 'scale' | 'lookahead' | 'x264Cpu'>, out: string): string[] {
  const args = o.args ?? INTERMEDIATE_ARGS;
  return framesCommand(o, o.lookahead === 'as-given' ? args : deterministicX264(args, o.x264Cpu), out);
}

/** Encode the frames of `dir` into `outFile` (via a per-run partial file and a rename). */
export async function encodeShotFromFrames(o: EncodeFromFramesOptions): Promise<{ file: string; frames: number; seconds: number }> {
  if (!Number.isInteger(o.count) || o.count < 1) throw new Error(`encode: ${o.count} frames`);
  const t0 = Date.now();
  fs.mkdirSync(path.dirname(o.outFile), { recursive: true });
  const partial = partialFile(o.outFile, o.runId);
  // as given (the Cycles backend), else deterministic with the capabilities x264 detects: deterministicIntermediateArgs
  const x264Cpu = o.lookahead === 'as-given' ? undefined : (o.x264Cpu ?? (await x264Capabilities()));
  try {
    await ffmpeg(encodeFromFramesArgs({ ...o, x264Cpu }, partial));
    await o.verify?.(partial);
    fs.renameSync(partial, o.outFile);
  } catch (e) {
    fs.rmSync(partial, { force: true });
    throw e;
  }
  return { file: o.outFile, frames: o.count, seconds: (Date.now() - t0) / 1000 };
}
