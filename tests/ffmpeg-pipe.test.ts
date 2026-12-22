// A child process fed through stdin (src/lib/media/ffmpeg.ts ffmpegPipe and run, the host frame loop, the Cycles grade
// stage, pngToLuma): a child that exits before its input ended fails its caller with the child's own error. It never
// ends the Node process (an unhandled rejection, an EPIPE on a stream without an 'error' listener), and no wait for
// the pipe hangs. The stand-ins for ffmpeg are shell scripts set through FAE_FFMPEG. The grade stage also ends both
// of its processes when a frame fails, and reports a decode that fails in the decoder's words.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import type { GradeParams } from '../src/core/look/grade.js';
import type { TimelineShot } from '../src/core/timeline.js';
import { encodeGraded } from '../src/engines/cycles/grade-stage.js';
import { renderShot, type RuntimeSession } from '../src/engines/render/host/index.js';
import { QUALITY } from '../src/engines/render/index.js';
import { deterministicIntermediateArgs } from '../src/lib/media/encode-frames.js';
import { ffmpeg, ffmpegPipe, run } from '../src/lib/media/ffmpeg.js';
import { pngToLuma } from '../src/pipeline/exposure.js';
import { loadSpec } from '../src/pipeline/production.js';

const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;
const POSIX = process.platform !== 'win32';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-pipe-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// what ended the production process: an error nothing handled
const unhandled: unknown[] = [];
const note = (e: unknown) => unhandled.push(e);
beforeEach(() => {
  unhandled.length = 0;
  process.on('uncaughtException', note);
  process.on('unhandledRejection', note);
});
afterEach(() => {
  process.off('uncaughtException', note);
  process.off('unhandledRejection', note);
  vi.unstubAllEnvs();
});
/** Nothing was left unhandled, also a moment later (a stream error or a rejection can arrive after the caller's catch). */
async function expectNothingUnhandled() {
  await new Promise((r) => setTimeout(r, 150));
  expect(unhandled).toEqual([]);
}

let scripts = 0;
/** A stand-in for ffmpeg: creates its output file (an .mp4 as the last argument), reads `bytes` of its input, then ends as `end` says. */
function standIn(end: string, bytes = 20_000): string {
  const bin = path.join(dir, `ffmpeg-${scripts++}.sh`);
  const output = 'for last; do :; done\ncase "$last" in *.mp4) : >"$last" ;; esac';
  fs.writeFileSync(bin, `#!/bin/sh\n${output}\n${bytes ? `head -c ${bytes} >/dev/null\n` : ''}${end}\n`, { mode: 0o755 });
  return bin;
}
const FULL_DISK = 'echo "No space left on device" >&2\nexit 1';
/** how an encoder ends early, and the error its caller gets */
const ENDS: Array<[string, string, RegExp]> = [
  ['fails as on a full disk', FULL_DISK, /^ffmpeg exited 1\n[\s\S]*No space left on device/],
  ['is killed', 'kill -9 $$', /^ffmpeg exited null/],
  ['exits 0 before its input ended', 'exit 0', /^ffmpeg exited before its input ended: /],
];
/** a frame the pipe takes whole, and one a write has to wait for */
const FRAMES: Array<[string, number]> = [
  ['frames that fit the pipe', 2_000],
  ['frames larger than the pipe', 700_000],
];
const CASES = ENDS.flatMap(([how, end, message]) => FRAMES.map(([what, size]): [string, string, string, RegExp, number] => [how, what, end, message, size]));

describe.skipIf(!POSIX)('ffmpegPipe', () => {
  it.each(CASES)(
    'write rejects with the error of an encoder that %s (%s)',
    async (_how, _what, end, message, size) => {
      vi.stubEnv('FAE_FFMPEG', standIn(end));
      const enc = ffmpegPipe(['-i', '-', path.join(dir, 'out.mp4')]);
      const feed = async () => {
        for (let i = 0; i < 400; i++) {
          await new Promise((r) => setTimeout(r, 5)); // the caller is busy (rendering) while the encoder exits
          await enc.write(Buffer.alloc(size, 7));
        }
      };
      await expect(feed()).rejects.toThrow(message);
      await expectNothingUnhandled();
    },
    20_000,
  );

  it('done rejects for every later await when nobody awaited it at the exit, and a write names a binary that did not start', async () => {
    vi.stubEnv('FAE_FFMPEG', standIn(FULL_DISK, 0));
    const enc = ffmpegPipe(['-i', '-', path.join(dir, 'out.mp4')]);
    await new Promise((r) => setTimeout(r, 400)); // the encoder is gone before anything awaits `done`
    await expect(enc.done).rejects.toThrow(/^ffmpeg exited 1\n[\s\S]*No space left on device/);
    await expect(enc.done).rejects.toThrow(/^ffmpeg exited 1/);
    await expect(enc.write(Buffer.alloc(10))).rejects.toThrow(/^ffmpeg exited 1\n[\s\S]*No space left on device/);

    vi.stubEnv('FAE_FFMPEG', path.join(dir, 'no-such-ffmpeg'));
    const missing = ffmpegPipe(['-i', '-', path.join(dir, 'out.mp4')]);
    await new Promise((r) => setTimeout(r, 100));
    await expect(missing.write(Buffer.alloc(10))).rejects.toThrow(/no-such-ffmpeg ENOENT/);
    await expect(missing.done).rejects.toThrow(/no-such-ffmpeg ENOENT/);
    await expectNothingUnhandled();
  }, 20_000);
});

describe.skipIf(!POSIX)('the host frame loop (renderShot)', () => {
  const spec = loadSpec('archive-001-the-last-signal');
  let shots = 0;
  /** renderShot on a session that hands out `frame(f)` after 5 ms, as a browser would after rendering */
  function shot(frames: number, frame: (f: number) => Buffer) {
    let rendered = 0;
    const session = {
      load: async () => ({ unknownTracks: [], drawCalls: 1, triangles: 1, lights: 0, errors: [] }),
      renderPng: async (f: number) => {
        rendered++;
        await new Promise((r) => setTimeout(r, 5));
        return frame(f);
      },
      inspect: async () => [],
    } as unknown as RuntimeSession;
    const outFile = path.join(dir, `shot-${shots++}`, 'S01.mp4');
    const timing = { frames, renderFrames: frames } as TimelineShot;
    const result = renderShot({ session, spec, shot: spec.shots[0]!, timing, quality: QUALITY.draft, outFile, log: new Logger('test', { quiet: true }) });
    return { result, outFile, rendered: () => rendered };
  }
  /** neither the film nor the partial file the encoder had created */
  const nothingLeft = (outFile: string) => expect(fs.readdirSync(path.dirname(outFile))).toEqual([]);

  it.each(CASES)(
    'an encoder that %s fails the shot with its own error (%s)',
    async (_how, _what, end, message, size) => {
      vi.stubEnv('FAE_FFMPEG', standIn(end));
      const png = Buffer.alloc(size, 7);
      const s = shot(400, () => png);
      await expect(s.result).rejects.toThrow(message);
      // the shot stops at the failed write: the rest of its frames are not rendered into an encoder that is gone
      expect(s.rendered()).toBeLessThan(400);
      nothingLeft(s.outFile);
      await expectNothingUnhandled();
    },
    20_000,
  );

  it('an encoder that cannot be started fails the shot', async () => {
    vi.stubEnv('FAE_FFMPEG', path.join(dir, 'no-such-ffmpeg'));
    const s = shot(400, () => Buffer.alloc(2_000, 7));
    await expect(s.result).rejects.toThrow(/no-such-ffmpeg ENOENT/);
    expect(s.rendered()).toBeLessThan(400);
    nothingLeft(s.outFile);
    await expectNothingUnhandled();
  }, 20_000);

  it.skipIf(!HAS_FFMPEG)('an encode that succeeds gets every frame, complete and in order: the same pictures as encoding the files', async () => {
    const fps = String(spec.format.fps);
    const frames = path.join(dir, 'pictures');
    fs.mkdirSync(frames);
    await ffmpeg(['-f', 'lavfi', '-i', `testsrc2=size=64x112:rate=${fps}`, '-frames:v', '12', path.join(frames, 'f%04d.png')]);
    const pngs = fs
      .readdirSync(frames)
      .sort()
      .map((f) => fs.readFileSync(path.join(frames, f)));
    expect(pngs).toHaveLength(12);
    const s = shot(12, (f) => pngs[f]!);
    expect((await s.result).frames).toBe(12);
    const reference = path.join(dir, 'reference.mp4');
    // the arguments renderShot encodes with (since render 2.6.1): with x264's defaults on an AVX-512 CPU the pictures of
    // the reference would depend on what x264's memory held (ADR-037), so a heap fill could tell the two apart
    await ffmpeg(['-framerate', fps, '-i', path.join(frames, 'f%04d.png'), ...(await deterministicIntermediateArgs()), '-r', fps, '-an', reference]);
    const framemd5 = async (file: string) => (await ffmpeg(['-v', 'error', '-i', file, '-map', '0:v', '-f', 'framemd5', '-'])).stdout.split('\n').filter((l) => l && !l.startsWith('#'));
    const piped = await framemd5(s.outFile);
    expect(piped).toHaveLength(12);
    expect(piped).toEqual(await framemd5(reference));
    expect(fs.readdirSync(path.dirname(s.outFile))).toEqual(['S01.mp4']);
    await expectNothingUnhandled();
  });
});

describe.skipIf(!POSIX || !HAS_FFMPEG)('the Cycles grade stage (encodeGraded)', () => {
  const NEUTRAL: GradeParams = { saturation: 1, contrast: 1, shadowTint: [1, 1, 1], highlightTint: [1, 1, 1], vignette: 0, grain: 0, chromaticAberration: 0, distortion: 0 };
  const framesDir = path.join(dir, 'cycles-frames');
  const graded = (outFile: string, grade = NEUTRAL, from = framesDir) => encodeGraded({ framesDir: from, width: 64, height: 64, fps: 24, grade, outFile, scale: { width: 64, height: 64 } });
  const frames = async () => {
    if (fs.existsSync(framesDir)) return;
    fs.mkdirSync(framesDir);
    await ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=24', '-frames:v', '24', path.join(framesDir, 'f%04d.png')]);
  };

  it('an encoder that cannot write its output fails the graded encode with its own error', async () => {
    await frames();
    await expect(graded(path.join(dir, 'no-such-directory', 'graded.mp4'))).rejects.toThrow(/^ffmpeg exited \d+\n[\s\S]*No such file or directory/);
    await expectNothingUnhandled();
  });

  it('a graded encode that succeeds holds every frame', async () => {
    await frames();
    const out = path.join(dir, 'graded.mp4');
    expect((await graded(out)).frames).toBe(24);
    const counted = await run('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', out]);
    expect(counted.stdout.trim()).toBe('24');
    await expectNothingUnhandled();
  });

  it('a frame that cannot be graded ends the encoder and the decoder before the graded encode rejects', async () => {
    await frames();
    // the real ffmpeg, behind a script that notes the process it becomes
    const pidList = path.join(dir, 'grade-pids');
    const bin = path.join(dir, 'ffmpeg-noted.sh');
    fs.writeFileSync(bin, `#!/bin/sh\necho $$ >>"${pidList}"\nexec ffmpeg "$@"\n`, { mode: 0o755 });
    vi.stubEnv('FAE_FFMPEG', bin);
    const pids = () => fs.readFileSync(pidList, 'utf8').trim().split('\n').map(Number);
    const running = (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    try {
      const noTint = { ...NEUTRAL, shadowTint: undefined } as unknown as GradeParams; // gradeImage throws on the first frame
      await expect(graded(path.join(dir, 'graded-throw.mp4'), noTint)).rejects.toThrow(TypeError);
      expect(pids()).toHaveLength(2); // the encoder and the decoder
      // an encoder left waiting for input keeps the Node process alive after the failure was reported
      expect(pids().filter(running)).toEqual([]);
      await expectNothingUnhandled();
    } finally {
      for (const pid of pids().filter(running)) process.kill(pid, 'SIGKILL');
    }
  });

  it('a decode that fails rejects with the reason of the decoder, not the statistics of the encoder', async () => {
    const empty = path.join(dir, 'no-frames');
    fs.mkdirSync(empty);
    const error: Error | null = await graded(path.join(dir, 'graded-none.mp4'), NEUTRAL, empty).then(
      () => null,
      (e: Error) => e,
    );
    expect(error?.message).toMatch(/^graded encode failed \(decode \d+\): /);
    expect(error?.message).toMatch(/No such file or directory/); // what the decoder said about the frames it did not find
    expect(error?.message).not.toMatch(/nothing was encoded|frame=/);
    await expectNothingUnhandled();
  });

  it('a decoder that cannot be started fails the graded encode', async () => {
    await frames();
    vi.stubEnv('FAE_FFMPEG', path.join(dir, 'no-such-ffmpeg'));
    await expect(graded(path.join(dir, 'graded-missing.mp4'))).rejects.toThrow(/^graded encode failed \(decode -1\): spawn .*no-such-ffmpeg ENOENT/);
    await expectNothingUnhandled();
  });
});

describe.skipIf(!POSIX)('other children fed through stdin', () => {
  it('pngToLuma: a decoder that exits before it has read the PNG rejects with its error', async () => {
    vi.stubEnv('FAE_FFMPEG', standIn(FULL_DISK, 0));
    await expect(pngToLuma(Buffer.alloc(4_000_000, 7))).rejects.toThrow(/^ffmpeg png decode failed: No space left on device/);
    await expectNothingUnhandled();
  });

  it('run with input: a child that exits before it has read its input rejects with its exit', async () => {
    vi.stubEnv('FAE_FFMPEG', standIn(FULL_DISK, 0));
    await expect(run('ffmpeg', [], { input: Buffer.alloc(4_000_000, 7) })).rejects.toThrow(/^ffmpeg exited 1\nNo space left on device/);
    // a child that needs only the start of its input is not a failure
    vi.stubEnv('FAE_FFMPEG', standIn('echo done', 10));
    expect((await run('ffmpeg', [], { input: Buffer.alloc(4_000_000, 7) })).stdout).toBe('done\n');
    await expectNothingUnhandled();
  });
});
