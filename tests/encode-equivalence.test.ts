/**
 * Output neutrality of kept frames (ADR-037): a shot encoded from its frame files (encodeShotFromFrames, the image2
 * demuxer) is byte-identical to the same frames streamed into ffmpeg (renderShot's image2pipe) with the same encoder
 * arguments and x264's threaded lookahead off. The threaded lookahead (x264's default) makes a streamed encode depend on
 * how fast frames arrive, so the reference streamed encode here is the deterministic one (deterministicX264); the default
 * arguments reading the same files are logged beside it, not asserted (short sequences match, 75 real Cycles frames did
 * not). The Cycles backend keeps its arguments as given: its encode is the one it made before. Proven per ffmpeg build:
 * each case logs encoderInfo() (version and -buildconf hash) next to its result.
 *
 * Synthetic frames always run (ffmpeg); real Three.js frames of a testbed shot at draft and preview need Chromium
 * (skipped without it, as in CI until it has a Chromium job).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { deterministicX264, encodeFromFramesArgs, encodeShotFromFrames, partialFile } from '../src/lib/media/encode-frames.js';
import { INTERMEDIATE_ARGS } from '../src/lib/media/encoding.js';
import { encoderInfo, ffmpeg, ffmpegPipe } from '../src/lib/media/ffmpeg.js';
import { frameName } from '../src/lib/media/frames.js';
import { framePng, HAS_CHROMIUM } from './frame-helpers.js';

const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-encode-eq-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/** The streamed path of renderShot (PNG bytes piped into ffmpeg, image2pipe) with deterministic x264 arguments. */
async function encodeStreamed(pngs: Buffer[], fps: number, out: string): Promise<void> {
  const enc = ffmpegPipe(['-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-', ...deterministicX264(INTERMEDIATE_ARGS), '-r', String(fps), '-an', out]);
  for (const png of pngs) if (!enc.stdin.write(png)) await new Promise((r) => enc.stdin.once('drain', r));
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
  // the gate result names the ffmpeg build it holds for (byte identity is specific to one build)
  console.log(`encode-equivalence ${label}: ${sha(a) === sha(b) ? 'identical' : 'DIFFERENT'} ${sha(a).slice(0, 16)} (${e.version}; buildconf ${e.buildconfHash})`);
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
    await gateRecord('synthetic rgba 180x320 (streamed, lookahead off)', streamed, fromFrames);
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
});

// Real runtime frames: the bytes a production render hands ffmpeg, at the two tiers kept frames will be used first.
describe.skipIf(!HAS_FFMPEG || !HAS_CHROMIUM)('encode from frames: byte identity on real Three.js frames (Chromium)', () => {
  it.each(['draft', 'preview'] as const)(
    '%s: testbed-cinematic-reference S03, frames 0–11',
    async (q) => {
      const { RuntimeSession, buildPayload, ensureRuntimeBuilt } = await import('../src/engines/render/host/index.js');
      const { QUALITY } = await import('../src/engines/render/index.js');
      const { parseProductionSpec } = await import('../src/core/schema.js');
      const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join('testbeds', 'testbed-cinematic-reference', 'project.json'), 'utf8')));
      const shot = spec.shots.find((s) => s.id === 'S03')!;
      await ensureRuntimeBuilt();
      const session = await RuntimeSession.open(QUALITY[q]);
      const pngs: Buffer[] = [];
      try {
        await session.load(buildPayload(spec, shot, QUALITY[q]));
        for (let f = 0; f < 12; f++) pngs.push(await session.renderPng(f));
      } finally {
        await session.close();
      }
      const dir = path.join(tmp, `real-${q}`);
      writeFrames(dir, pngs);
      const streamed = path.join(tmp, `real-${q}-streamed.mp4`);
      await encodeStreamed(pngs, spec.format.fps, streamed);
      const fromFrames = path.join(tmp, `real-${q}-frames.mp4`);
      await encodeShotFromFrames({ dir, fps: spec.format.fps, count: pngs.length, outFile: fromFrames, runId: 'run-a' });
      await gateRecord(`three.js ${q} S03 ×12 (streamed, lookahead off)`, streamed, fromFrames);
      expect(sha(fromFrames)).toBe(sha(streamed));
      // logged only, as for the synthetic frames
      const byDefault = path.join(tmp, `real-${q}-default.mp4`);
      await encodeDefaultFromFiles(dir, pngs.length, spec.format.fps, byDefault);
      await gateRecord(`three.js ${q} S03 ×12 (default arguments, files)`, byDefault, fromFrames);
    },
    240_000,
  );
});
