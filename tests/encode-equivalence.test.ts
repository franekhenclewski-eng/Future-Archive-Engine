/**
 * Output neutrality of kept frames (ADR-037): a shot encoded from its frame files (encodeShotFromFrames, the image2
 * demuxer) is byte-identical to the same frames streamed into ffmpeg (renderShot's image2pipe) with the same encoder
 * arguments: deterministicIntermediateArgs, which both paths use since render 2.6.1 (tests/shot-render-frames.test.ts
 * checks renderShot's own command): deterministicX264 with x264Capabilities, x264's threaded lookahead off and, on an
 * AVX-512 CPU, its AVX-512 code off. With x264's defaults a streamed encode depends on how fast frames arrive (the
 * threaded lookahead) and, on an AVX-512 CPU, on what the encoder's memory held (the AVX-512 macroblock tree). The
 * default arguments reading the same files are logged beside each result, not asserted (short sequences match, 75 real
 * Cycles frames did not). The Cycles backend keeps its arguments as given: its encode is the one it made before. Proven
 * per ffmpeg build and CPU: each case logs encoderInfo() (version and -buildconf hash) and x264's CPU capabilities next
 * to its result.
 *
 * Synthetic frames always run (ffmpeg); real Three.js frames of a testbed shot at draft and preview need Chromium
 * (skipped without it, as in static-and-unit; they run in integration-render). Their browser session is the test's own
 * and closes when vitest aborts the test (tests/runtime-test-session.ts).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { deterministicIntermediateArgs, deterministicX264, encodeFromFramesArgs, encodeShotFromFrames, parseX264Capabilities, partialFile, x264Capabilities } from '../src/lib/media/encode-frames.js';
import { INTERMEDIATE_ARGS } from '../src/lib/media/encoding.js';
import { encoderInfo, ffmpeg, ffmpegPipe } from '../src/lib/media/ffmpeg.js';
import { frameName } from '../src/lib/media/frames.js';
import { framePng, HAS_CHROMIUM, withHeapPattern } from './frame-helpers.js';
import { withOwnSession } from './runtime-test-session.js';

const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-encode-eq-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/**
 * The streamed path of renderShot (PNG bytes piped into ffmpeg, image2pipe) with its arguments
 * (deterministicIntermediateArgs), fed as renderShot feeds it: ffmpegPipe's write, which rejects with ffmpeg's error once
 * ffmpeg has exited.
 */
async function encodeStreamed(pngs: Buffer[], fps: number, out: string): Promise<void> {
  const x264 = await deterministicIntermediateArgs();
  const enc = ffmpegPipe(['-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-', ...x264, '-r', String(fps), '-an', out]);
  for (const png of pngs) await enc.write(png);
  enc.stdin.end();
  await enc.done;
}

/** The default intermediate arguments (threaded lookahead on) reading the frame files: what Cycles did before Part VI. */
async function encodeDefaultFromFiles(dir: string, count: number, fps: number, out: string, scale?: string): Promise<void> {
  await ffmpeg(['-framerate', String(fps), '-i', path.join(dir, 'f%04d.png'), '-frames:v', String(count), ...(scale ? ['-vf', scale] : []), ...INTERMEDIATE_ARGS, '-r', String(fps), '-an', out]);
}

function writeFrames(dir: string, pngs: Buffer[]): void {
  fs.mkdirSync(dir, { recursive: true });
  pngs.forEach((png, f) => fs.writeFileSync(path.join(dir, frameName(f)), png));
}

async function gateRecord(label: string, a: string, b: string) {
  const e = await encoderInfo();
  const cpu = (await x264Capabilities()).join(' ') || 'unknown';
  // the gate result names the ffmpeg build and x264's CPU code it holds for (byte identity is specific to both)
  console.log(`encode-equivalence ${label}: ${sha(a) === sha(b) ? 'identical' : 'DIFFERENT'} ${sha(a).slice(0, 16)} (${e.version}; buildconf ${e.buildconfHash}; x264 cpu ${cpu})`);
}

describe('encode from frames: the per-run partial file and the arguments', () => {
  it('names the partial file per run and refuses a run id that cannot name a file', () => {
    expect(partialFile('/o/shots/draft/S05.mp4', '2026-12-17T10-00-00-000Z')).toBe(path.join('/o/shots/draft', 'S05.2026-12-17T10-00-00-000Z.partial.mp4'));
    expect(() => partialFile('/o/S05.mp4', '../x')).toThrow(/run id/);
  });

  it('reads exactly f0000 … f(count−1), at the frame rate, with the intermediate arguments and x264 lookahead off', () => {
    const args = encodeFromFramesArgs({ dir: '/f', fps: 30, count: 54 }, '/o.mp4');
    expect(args.slice(0, 8)).toEqual(['-framerate', '30', '-start_number', '0', '-i', path.join('/f', 'f%04d.png'), '-frames:v', '54']);
    expect(args.slice(8, 8 + INTERMEDIATE_ARGS.length)).toEqual([...INTERMEDIATE_ARGS]);
    expect(args.slice(8 + INTERMEDIATE_ARGS.length, 10 + INTERMEDIATE_ARGS.length)).toEqual(['-x264-params', 'sync-lookahead=0']);
    expect(args.slice(-4)).toEqual(['-r', '30', '-an', '/o.mp4']);
    expect(encodeFromFramesArgs({ dir: '/f', fps: 24, count: 3, scale: { width: 360, height: 640 } }, '/o.mp4')).toContain('scale=360:640:flags=lanczos');
    // the Cycles backend: the intermediate arguments as given
    const asGiven = encodeFromFramesArgs({ dir: '/f', fps: 30, count: 54, lookahead: 'as-given' }, '/o.mp4');
    expect(asGiven.slice(8, -4)).toEqual([...INTERMEDIATE_ARGS]);
  });

  it('turns x264’s threaded lookahead off once, keeping other x264 parameters and other codecs as given', () => {
    expect(deterministicX264(['-c:v', 'libx264', '-crf', '12'])).toEqual(['-c:v', 'libx264', '-crf', '12', '-x264-params', 'sync-lookahead=0']);
    expect(deterministicX264(['-c:v', 'libx264', '-x264-params', 'keyint=30'])).toEqual(['-c:v', 'libx264', '-x264-params', 'keyint=30:sync-lookahead=0']);
    expect(deterministicX264(['-c:v', 'libx264', '-x264-params', 'sync-lookahead=4'])).toEqual(['-c:v', 'libx264', '-x264-params', 'sync-lookahead=4']);
    expect(deterministicX264(['-c:v', 'prores_ks'])).toEqual(['-c:v', 'prores_ks']);
  });

  it('turns x264’s AVX-512 code off on an AVX-512 CPU, keeping the other capabilities x264 detects and an asm given', () => {
    const avx512 = ['MMX2', 'SSE2Fast', 'SSSE3', 'SSE4.2', 'AVX', 'FMA3', 'BMI2', 'AVX2', 'AVX512'];
    const asm = 'asm=MMX2,SSE2Fast,SSSE3,SSE4.2,AVX,FMA3,BMI2,AVX2';
    expect(deterministicX264(['-c:v', 'libx264', '-crf', '12'], avx512)).toEqual(['-c:v', 'libx264', '-crf', '12', '-x264-params', `sync-lookahead=0:${asm}`]);
    expect(deterministicX264(['-c:v', 'libx264', '-x264-params', 'keyint=30'], avx512)).toEqual(['-c:v', 'libx264', '-x264-params', `keyint=30:sync-lookahead=0:${asm}`]);
    expect(deterministicX264(['-c:v', 'libx264', '-x264-params', 'asm=0'], avx512)).toEqual(['-c:v', 'libx264', '-x264-params', 'asm=0:sync-lookahead=0']);
    // no AVX-512 (or capabilities unknown, or another CPU family): x264 keeps the code it detects
    for (const cpu of [avx512.slice(0, -1), [], ['ARMv8', 'NEON']]) expect(deterministicX264(['-c:v', 'libx264'], cpu)).toEqual(['-c:v', 'libx264', '-x264-params', 'sync-lookahead=0']);
    expect(deterministicX264(['-c:v', 'prores_ks'], avx512)).toEqual(['-c:v', 'prores_ks']);
    // the frames encode passes them on; the Cycles arguments stay as given
    expect(encodeFromFramesArgs({ dir: '/f', fps: 30, count: 54, x264Cpu: avx512 }, '/o.mp4')).toContain(`sync-lookahead=0:${asm}`);
    expect(encodeFromFramesArgs({ dir: '/f', fps: 30, count: 54, lookahead: 'as-given', x264Cpu: avx512 }, '/o.mp4').slice(8, -4)).toEqual([...INTERMEDIATE_ARGS]);
  });

  it('one set of arguments for both Three.js encodes: INTERMEDIATE_ARGS made deterministic with x264’s capabilities', async () => {
    const avx512 = ['MMX2', 'SSE2Fast', 'SSSE3', 'SSE4.2', 'AVX', 'FMA3', 'BMI2', 'AVX2', 'AVX512'];
    const asm = 'asm=MMX2,SSE2Fast,SSSE3,SSE4.2,AVX,FMA3,BMI2,AVX2';
    expect(await deterministicIntermediateArgs(undefined, avx512)).toEqual([...INTERMEDIATE_ARGS, '-x264-params', `sync-lookahead=0:${asm}`]);
    expect(await deterministicIntermediateArgs(undefined, [])).toEqual([...INTERMEDIATE_ARGS, '-x264-params', 'sync-lookahead=0']);
    // without capabilities given: those x264 detects in the configured ffmpeg (one probe per binary)
    expect(await deterministicIntermediateArgs()).toEqual(deterministicX264(INTERMEDIATE_ARGS, await x264Capabilities()));
    // the encode from frames by default (renderShot streams with deterministicIntermediateArgs())
    expect(encodeFromFramesArgs({ dir: '/f', fps: 30, count: 54, x264Cpu: avx512 }, '/o.mp4').slice(8, -4)).toEqual(await deterministicIntermediateArgs(undefined, avx512));
  });

  it('reads x264’s CPU capabilities from its log line', () => {
    const log = '[libx264 @ 0x55d0c1a2b3c0] using cpu capabilities: MMX2 SSE2Fast SSSE3 SSE4.2 AVX FMA3 BMI2 AVX2 AVX512\n[libx264 @ 0x55d0c1a2b3c0] profile High, level 1.0';
    expect(parseX264Capabilities(log)).toEqual(['MMX2', 'SSE2Fast', 'SSSE3', 'SSE4.2', 'AVX', 'FMA3', 'BMI2', 'AVX2', 'AVX512']);
    expect(parseX264Capabilities('[libx264 @ 0x1] using cpu capabilities: none!\n')).toEqual([]);
    expect(parseX264Capabilities('Unknown encoder libx264')).toEqual([]);
  });
});

// Graphify P18-6 (pull request 18, review 3 of 1e26298): a probe that failed once answered [] for every later encode of
// the process, so those encodes kept x264's AVX-512 code (and its heap dependence) on an AVX-512 CPU. Stand-ins for
// ffmpeg at one path (FAE_FFMPEG): the cache key is the binary, so the same path must be asked again after a failure.
describe.skipIf(process.platform === 'win32')('x264Capabilities: one probe per ffmpeg binary, a failed probe is not kept', () => {
  afterEach(() => vi.unstubAllEnvs());
  const AVX512 = ['MMX2', 'SSE2Fast', 'SSSE3', 'SSE4.2', 'AVX', 'FMA3', 'BMI2', 'AVX2', 'AVX512'];
  let n = 0;
  /** Puts a stand-in for ffmpeg at `bin` (a new file renamed over it, never a file being run): reads its input, then `end`. */
  const standIn = (bin: string, end: string) => {
    const next = `${bin}.${n++}`;
    fs.writeFileSync(next, `#!/bin/sh\ncat >/dev/null\n${end}\n`, { mode: 0o755 });
    fs.renameSync(next, bin);
  };
  const answers = (caps: string) => `echo "[libx264 @ 0x1] using cpu capabilities: ${caps}" >&2`;

  it('asks the same binary again after a probe that could not start or ended before x264 answered, then keeps the answer', async () => {
    const bin = path.join(tmp, 'ffmpeg-probe-retry');
    vi.stubEnv('FAE_FFMPEG', bin);
    // no binary at the path yet: the run rejects (spawn ENOENT)
    expect(await x264Capabilities()).toEqual([]);
    // killed before x264 logged its capabilities (no exit code), then exited with an error without them
    standIn(bin, 'kill -9 $$');
    expect(await x264Capabilities()).toEqual([]);
    standIn(bin, 'echo "Cannot allocate memory" >&2\nexit 1');
    expect(await x264Capabilities()).toEqual([]);
    // the same binary answers: its capabilities, the AVX-512 code off in the deterministic arguments
    standIn(bin, answers(AVX512.join(' ')));
    expect(await x264Capabilities()).toEqual(AVX512);
    // kept: once per binary, the binary is not asked again
    standIn(bin, answers('none!'));
    expect(await x264Capabilities()).toEqual(AVX512);
  });

  it('keeps an answer without capabilities (none!, exit 0) once per binary', async () => {
    const bin = path.join(tmp, 'ffmpeg-probe-none');
    vi.stubEnv('FAE_FFMPEG', bin);
    standIn(bin, answers('none!'));
    expect(await x264Capabilities()).toEqual([]);
    standIn(bin, answers(AVX512.join(' ')));
    expect(await x264Capabilities()).toEqual([]);
  });
});

// Review of part6-wp11a (6b7f185): encodeShotFromFrames chose its encoder arguments apart from encodeFromFramesArgs, so
// the argument tests above no longer reached the command it runs, and a Cycles encode with x264's lookahead off passed
// every test (short synthetic frames give the same bytes either way; 75 real Cycles frames did not, ADR-037). A
// stand-in for ffmpeg (FAE_FFMPEG) records the command encodeShotFromFrames starts and writes the file it names.
describe.skipIf(process.platform === 'win32')('encodeShotFromFrames: the ffmpeg command it runs', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('Cycles keeps INTERMEDIATE_ARGS as given; Three.js gets the arguments renderShot streams with', async () => {
    const avx512 = ['MMX2', 'SSE2Fast', 'SSSE3', 'SSE4.2', 'AVX', 'FMA3', 'BMI2', 'AVX2', 'AVX512'];
    const bin = path.join(tmp, 'ffmpeg-command-record');
    const record = path.join(tmp, 'ffmpeg-command.args');
    // every call's arguments (NUL-separated) replace the record, an .mp4 output is created empty, and x264's capability
    // line answers the probe as on an AVX-512 CPU
    const caps = `echo "[libx264 @ 0x1] using cpu capabilities: ${avx512.join(' ')}" >&2`;
    fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s\\0' "$@" > '${record}'\nfor a; do out=$a; done\ncase "$out" in *.mp4) : > "$out";; esac\n${caps}\n`, { mode: 0o755 });
    vi.stubEnv('FAE_FFMPEG', bin);
    const command = () => fs.readFileSync(record, 'utf8').split('\0').slice(0, -1);
    const dir = path.join(tmp, 'command');
    const outFile = path.join(tmp, 'command', 'S01.mp4');
    const head = ['-hide_banner', '-nostdin', '-y', '-framerate', '30', '-start_number', '0', '-i', path.join(dir, 'f%04d.png'), '-frames:v', '54'];
    const tail = (run: string) => ['-r', '30', '-an', partialFile(outFile, run)];
    // as the Cycles backend calls it (src/engines/cycles/render-shot.ts): the arguments as given, nothing added
    await encodeShotFromFrames({ dir, fps: 30, count: 54, scale: { width: 360, height: 640 }, outFile, runId: 'run-c', lookahead: 'as-given' });
    expect(command()).toEqual([...head, '-vf', 'scale=360:640:flags=lanczos', ...INTERMEDIATE_ARGS, ...tail('run-c')]);
    expect(command()).not.toContain('-x264-params');
    // with capabilities given too: still as given
    await encodeShotFromFrames({ dir, fps: 30, count: 54, outFile, runId: 'run-c2', lookahead: 'as-given', x264Cpu: avx512 });
    expect(command()).toEqual([...head, ...INTERMEDIATE_ARGS, ...tail('run-c2')]);
    // as the Three.js backend calls it (src/pipeline/render-backends/threejs.ts): deterministicIntermediateArgs, with the
    // capabilities x264 detects in the configured ffmpeg (here AVX-512: its AVX-512 code off) or those given
    await encodeShotFromFrames({ dir, fps: 30, count: 54, outFile, runId: 'run-t' });
    expect(command()).toEqual([...head, ...(await deterministicIntermediateArgs()), ...tail('run-t')]);
    expect(await deterministicIntermediateArgs()).toEqual(await deterministicIntermediateArgs(undefined, avx512));
    expect(command()).toContain('sync-lookahead=0:asm=MMX2,SSE2Fast,SSSE3,SSE4.2,AVX,FMA3,BMI2,AVX2');
    await encodeShotFromFrames({ dir, fps: 30, count: 54, outFile, runId: 'run-t2', x264Cpu: [] });
    expect(command()).toEqual([...head, ...(await deterministicIntermediateArgs(undefined, [])), ...tail('run-t2')]);
    expect(fs.existsSync(outFile)).toBe(true);
  });
});

describe.skipIf(!HAS_FFMPEG)('encode from frames: byte identity with the streamed encode (synthetic frames)', () => {
  it('RGBA frames at the run size: the image2 encode equals the image2pipe encode', async () => {
    const pngs = Array.from({ length: 24 }, (_, f) => framePng(180, 320, f));
    const dir = path.join(tmp, 'rgba');
    writeFrames(dir, pngs);
    const streamed = path.join(tmp, 'rgba-streamed.mp4');
    await encodeStreamed(pngs, 30, streamed);
    const fromFrames = path.join(tmp, 'rgba-frames.mp4');
    let verified = '';
    const r = await encodeShotFromFrames({ dir, fps: 30, count: pngs.length, outFile: fromFrames, runId: 'run-a', verify: (p) => void (verified = p) });
    expect(r.frames).toBe(24);
    expect(verified).toBe(partialFile(fromFrames, 'run-a'));
    expect(fs.existsSync(verified)).toBe(false);
    await gateRecord('synthetic rgba 180x320 (streamed, deterministic arguments)', streamed, fromFrames);
    expect(sha(fromFrames)).toBe(sha(streamed));
    // the default arguments reading the same files: logged only (the threaded lookahead decides differently on longer
    // sequences, so equality here would be a property of this sequence, not of the encode)
    const byDefault = path.join(tmp, 'rgba-default.mp4');
    await encodeDefaultFromFiles(dir, pngs.length, 30, byDefault);
    await gateRecord('synthetic rgba 180x320 (default arguments, files)', byDefault, fromFrames);
    // and an encode from frames is reproducible
    const again = path.join(tmp, 'rgba-frames-again.mp4');
    await encodeShotFromFrames({ dir, fps: 30, count: pngs.length, outFile: again, runId: 'run-b' });
    expect(sha(again)).toBe(sha(fromFrames));
  });

  it('frames beyond the count are never read (a stale f0024 left in the folder changes nothing)', async () => {
    const pngs = Array.from({ length: 12 }, (_, f) => framePng(180, 320, f));
    const dir = path.join(tmp, 'extra');
    writeFrames(dir, [...pngs, framePng(180, 320, 99)]);
    const a = path.join(tmp, 'extra-streamed.mp4');
    await encodeStreamed(pngs, 30, a);
    const b = path.join(tmp, 'extra-frames.mp4');
    await encodeShotFromFrames({ dir, fps: 30, count: 12, outFile: b, runId: 'run-a' });
    expect(sha(b)).toBe(sha(a));
  });

  // CI regression (pull request 18, run on 81af4c7): with x264's AVX-512 macroblock tree the bytes depended on memory the
  // encoder allocated and never wrote, so the image2 and image2pipe processes (other heap histories) encoded the same
  // frames differently. glibc's MALLOC_PERTURB_ fills that memory with a chosen byte: each pattern gave its own file
  // before the fix. Discriminating on an AVX-512 CPU with glibc (as the CI runner); elsewhere it passes either way.
  it('the encode does not depend on what the encoder’s memory held (x264’s AVX-512 macroblock tree)', async () => {
    const pngs = Array.from({ length: 24 }, (_, f) => framePng(180, 320, f));
    const dir = path.join(tmp, 'heap');
    writeFrames(dir, pngs);
    const fromFrames = async (pattern: number) => {
      const out = path.join(tmp, `heap-${pattern}.mp4`);
      await withHeapPattern(pattern, () => encodeShotFromFrames({ dir, fps: 30, count: pngs.length, outFile: out, runId: 'run-a' }));
      return sha(out);
    };
    const first = await fromFrames(85);
    expect(await fromFrames(170)).toBe(first);
    const streamed = path.join(tmp, 'heap-streamed.mp4');
    await withHeapPattern(1, () => encodeStreamed(pngs, 30, streamed));
    expect(sha(streamed)).toBe(first);
  });

  it('Cycles-style RGB frames scaled to the run size: the Cycles encode is the one it made before', async () => {
    const pngs = Array.from({ length: 12 }, (_, f) => framePng(90, 160, f, 'rgb'));
    const dir = path.join(tmp, 'rgb');
    writeFrames(dir, pngs);
    const before = path.join(tmp, 'rgb-before.mp4');
    // the Cycles encode before Part VI (render-shot.ts): no -start_number, no -frames:v, x264's default lookahead
    await ffmpeg(['-framerate', '30', '-i', path.join(dir, 'f%04d.png'), '-vf', 'scale=180:320:flags=lanczos', ...INTERMEDIATE_ARGS, '-r', '30', '-an', before]);
    const now = path.join(tmp, 'rgb-now.mp4');
    await encodeShotFromFrames({ dir, fps: 30, count: 12, scale: { width: 180, height: 320 }, outFile: now, runId: 'run-a', lookahead: 'as-given' });
    await gateRecord('synthetic rgb 90x160 → 180x320 (Cycles, arguments as given)', before, now);
    expect(sha(now)).toBe(sha(before));
  });

  it('a refused verification leaves neither the partial file nor a replaced target', async () => {
    const pngs = Array.from({ length: 6 }, (_, f) => framePng(64, 64, f));
    const dir = path.join(tmp, 'refused');
    writeFrames(dir, pngs);
    const out = path.join(tmp, 'refused.mp4');
    fs.writeFileSync(out, 'the previous intermediate');
    await expect(
      encodeShotFromFrames({
        dir,
        fps: 30,
        count: 6,
        outFile: out,
        runId: 'run-b',
        verify: () => {
          throw new Error('frame count 5, expected 6');
        },
      }),
    ).rejects.toThrow('frame count 5');
    expect(fs.readFileSync(out, 'utf8')).toBe('the previous intermediate');
    expect(fs.existsSync(partialFile(out, 'run-b'))).toBe(false);
  });

  // Graphify P18-7 (pull request 18, review 3 of 1e26298): the reference streamed encode waited for 'drain' after a full
  // pipe, and a pipe whose reader has exited never drains, so an ffmpeg that failed mid-input left the test waiting for
  // its timeout instead of failing with ffmpeg's error. ffmpeg reads the start of its input, then cannot open its output
  // and exits while the 120 frames (16 MB) are still being written; 24 frames (3.2 MB) were all read before the exit.
  it('the streamed reference encode fails with ffmpeg’s error when ffmpeg exits before its input ended', async () => {
    const pngs = Array.from({ length: 120 }, (_, f) => framePng(180, 320, f));
    await expect(encodeStreamed(pngs, 30, path.join(tmp, 'no-such-directory', 'streamed.mp4'))).rejects.toThrow(/^ffmpeg exited \d+\n[\s\S]*No such file or directory/);
  }, 20_000);
});

// Real runtime frames: the bytes a production render hands ffmpeg, at the two tiers kept frames will be used first.
// On CI the draft test took 35–126 s and the preview test 56–194 s, 81 % of the old 240 s limit in job 156329338066
// (docs/TESTING.md: each limit at least 1.5x the slowest time CI measured while it passed, and the time on a runner
// 3.0x as slow as the fastest CI runner seen). `it.for`, not `it.each`: vitest's it.each calls the test without its
// context (`signal`).
const REAL_FRAMES_TIMEOUT = 360_000;

describe.skipIf(!HAS_FFMPEG || !HAS_CHROMIUM)('encode from frames: byte identity on real Three.js frames (Chromium)', () => {
  it.for(['draft', 'preview'] as const)('%s: testbed-cinematic-reference S03, frames 0–11', { timeout: REAL_FRAMES_TIMEOUT }, async (q, { signal }) => {
    const { RuntimeSession, buildPayload, ensureRuntimeBuilt } = await import('../src/engines/render/host/index.js');
    const { QUALITY } = await import('../src/engines/render/index.js');
    const { parseProductionSpec } = await import('../src/core/schema.js');
    const t0 = performance.now();
    const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join('testbeds', 'testbed-cinematic-reference', 'project.json'), 'utf8')));
    const shot = spec.shots.find((s) => s.id === 'S03')!;
    await ensureRuntimeBuilt();
    const pngs = await withOwnSession(
      signal,
      () => RuntimeSession.open(QUALITY[q]),
      async (session) => {
        await session.load(buildPayload(spec, shot, QUALITY[q]));
        const out: Buffer[] = [];
        for (let f = 0; f < 12; f++) out.push(await session.renderPng(f));
        return out;
      },
    );
    console.log(`encode-equivalence ${q}: ${pngs.length} frames rendered at ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    const dir = path.join(tmp, `real-${q}`);
    writeFrames(dir, pngs);
    const streamed = path.join(tmp, `real-${q}-streamed.mp4`);
    await encodeStreamed(pngs, spec.format.fps, streamed);
    const fromFrames = path.join(tmp, `real-${q}-frames.mp4`);
    await encodeShotFromFrames({ dir, fps: spec.format.fps, count: pngs.length, outFile: fromFrames, runId: 'run-a' });
    await gateRecord(`three.js ${q} S03 ×12 (streamed, deterministic arguments)`, streamed, fromFrames);
    expect(sha(fromFrames)).toBe(sha(streamed));
    // logged only, as for the synthetic frames
    const byDefault = path.join(tmp, `real-${q}-default.mp4`);
    await encodeDefaultFromFiles(dir, pngs.length, spec.format.fps, byDefault);
    await gateRecord(`three.js ${q} S03 ×12 (default arguments, files)`, byDefault, fromFrames);
  });
});
