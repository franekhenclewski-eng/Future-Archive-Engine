/**
 * The Cycles backend with kept frames (src/engines/cycles/render-shot.ts over src/lib/media/frames.ts), driven through a
 * stand-in for Blender: a script that speaks render_contract.py's protocol (`FAE_BUILD`, one `FAE_FRAME` line per
 * written frame, report.json) and, like Blender, writes the render time into every PNG, so two renders of one picture
 * are different files. Each test tells it where to fail and which picture to change; the scene build is stubbed (no
 * runtime). Resume after a failure (in a frame or after the last one), failed-frame tracking up to FRAME_ATTEMPTS, a
 * changed input, report reuse, a selected-frame re-render, a folder re-prepared by another writer and an abort run
 * without Blender. A render that reaches the encode needs ffmpeg (skipped without it).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductionSpec, ShotSpec } from '../src/core/schema.js';
import type { TimelineShot } from '../src/core/timeline.js';
import { Logger } from '../src/core/logger.js';
import { loadRenderConfig } from '../src/core/config.js';
import type { RuntimeSession } from '../src/engines/render/host/index.js';
import type { QualityProfile } from '../src/engines/render/index.js';
import { renderShotCycles } from '../src/engines/cycles/render-shot.js';
import { profileFor, renderSize } from '../src/engines/cycles/profiles.js';
import { cyclesBackend, type CyclesShotPlan } from '../src/pipeline/render-backends/cycles.js';
import type { ShotRenderRequest } from '../src/pipeline/render-backends/index.js';
import { FLUSH_EVERY_FRAMES, FRAME_ATTEMPTS, FRAME_MANIFEST, FrameFailedError, FrameKeyMismatchError, FrameRangeError, frameName, readManifest } from '../src/lib/media/frames.js';

/** what the stubbed scene build writes into scene.json (a change of it is a change of the render's inputs) */
const scene = vi.hoisted(() => ({ version: 'v1' }));

vi.mock('../src/engines/cycles/contract.js', async (importOriginal) => {
  const { glb } = await import('./helpers.js');
  return {
    ...(await importOriginal<typeof import('../src/engines/cycles/contract.js')>()),
    buildSceneContract: async (o: { dir: string; timing: { renderFrames: number } }) => {
      fs.mkdirSync(o.dir, { recursive: true });
      const contract = { contractVersion: '1.0.0', frames: o.timing.renderFrames, scene: scene.version, samples: [{ lights: [] }] };
      const file = path.join(o.dir, 'scene.json');
      fs.writeFileSync(file, JSON.stringify(contract));
      const setFile = path.join(o.dir, 'set.glb');
      fs.writeFileSync(setFile, glb([Buffer.from('set')], [0]));
      const diagnostics = { ok: true, controls: [], unknownTracks: [], drawCalls: 9, triangles: 900, lights: 2, errors: [] };
      return { contract, file, setFile, diagnostics };
    },
  };
});

/** `blender -b … --python render_contract.py -- scene.json frames/ report.json [f,f,…]`, as far as the caller can tell */
const FAKE_BLENDER = String.raw`
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
const [sceneFile, framesDir, reportFile, list] = process.argv.slice(process.argv.indexOf('--') + 1);
const ctl = JSON.parse(fs.readFileSync(process.env.FAE_FAKE_BLENDER, 'utf8'));
const frames = JSON.parse(fs.readFileSync(sceneFile, 'utf8')).frames;
const todo = list ? list.split(',').map(Number) : Array.from({ length: frames }, (_, i) => i);
fs.appendFileSync(ctl.calls, JSON.stringify(todo) + '\n');
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
};
const png = (w, h, picture) => {
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = y * stride + 1 + x * 3;
      raw[o] = (x * 7 + picture * 31) & 255;
      raw[o + 1] = (y * 5 + picture * 17) & 255;
      raw[o + 2] = (picture * 13) & 255;
    }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const when = Buffer.from('Date\0' + new Date().toISOString() + ' ' + process.hrtime.bigint(), 'latin1');
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('tEXt', when), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
};
if (ctl.buildFails) {
  console.log('Traceback (most recent call last): the scene build failed');
  process.exit(1);
}
console.log('FAE_BUILD 0.1s device=CPU ' + ctl.width + 'x' + ctl.height);
fs.mkdirSync(framesDir, { recursive: true });
for (const f of todo) {
  const file = path.join(framesDir, 'f' + String(f).padStart(4, '0') + '.png');
  if (ctl.failAt === f) {
    fs.writeFileSync(file, png(ctl.width, ctl.height, f).subarray(0, 60)); // torn: Blender died while writing it
    console.log('Error: out of memory');
    process.exit(1);
  }
  fs.writeFileSync(file, png(ctl.width, ctl.height, (ctl.changed ?? []).includes(f) ? f + 1000 : f));
  console.log('FAE_FRAME ' + f + ' 0.01s');
  if (ctl.rekeyAfter === f) {
    // another writer prepares the folder for its own render meanwhile
    const m = JSON.parse(fs.readFileSync(path.join(framesDir, 'frames.json'), 'utf8'));
    fs.writeFileSync(path.join(framesDir, 'frames.json'), JSON.stringify({ ...m, key: 'another-render', frames: {} }));
  }
}
if (ctl.reportFails) {
  console.log('Error: the report could not be written');
  process.exit(1);
}
fs.writeFileSync(reportFile, JSON.stringify({ device: 'CPU', blender: '5.0.1', samples: 1, width: ctl.width, height: ctl.height, buildSeconds: 0.1, frameSeconds: todo.map(() => 0.01), identities: {}, contactMaxMm: null, warnings: [] }));
console.log('FAE_DONE');
`;

const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-frames-'));
const bin = path.join(tmp, 'blender');
const ctlFile = path.join(tmp, 'ctl.json');
const callsFile = path.join(tmp, 'calls.jsonl');

beforeAll(() => {
  const script = path.join(tmp, 'fake-blender.mjs');
  fs.writeFileSync(script, FAKE_BLENDER);
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  vi.stubEnv('FAE_FAKE_BLENDER', ctlFile);
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  scene.version = 'v1';
});

const TOTAL = 12;
const spec = { id: 'cycles-frames-test', seed: 1, format: { width: 360, height: 640, fps: 30 }, shots: [] } as unknown as ProductionSpec;
const shot = { id: 'S01', characters: [] } as unknown as ShotSpec;
const timing = { id: 'S01', frames: TOTAL, renderFrames: TOTAL } as unknown as TimelineShot;
const quality = { width: 72, height: 128 } as QualityProfile;
const size = renderSize(spec.format.width, spec.format.height, profileFor(loadRenderConfig(), 'draft').spec);
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const quietLog = () => new Logger('test', { quiet: true });

/** What the stand-in Blender does on its next runs; forgets the runs so far. */
function blender(ctl: { failAt?: number; buildFails?: boolean; reportFails?: boolean; changed?: number[]; rekeyAfter?: number } = {}) {
  fs.writeFileSync(ctlFile, JSON.stringify({ width: size.width, height: size.height, calls: callsFile, ...ctl }));
  fs.rmSync(callsFile, { force: true });
}
/** the frame lists Blender was started with since the last `blender()` */
const calls = (): number[][] =>
  fs.existsSync(callsFile)
    ? fs
        .readFileSync(callsFile, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as number[])
    : [];

let cases = 0;
function shotCase() {
  const dir = path.join(tmp, `case-${++cases}`);
  const workDir = path.join(dir, 'cycles', 'draft', 'S01');
  return { workDir, framesDir: path.join(workDir, 'frames'), outFile: path.join(dir, 'shots', 'draft', 'S01.mp4') };
}
type Case = ReturnType<typeof shotCase>;

const render = (c: Case, o: { runId: string; log?: Logger; frameRange?: { first: number; last: number }; signal?: AbortSignal; onFrame?: (f: number) => void }) =>
  renderShotCycles({
    session: {} as RuntimeSession,
    spec,
    shot,
    timing,
    quality,
    runQuality: 'draft',
    blender: { path: bin, version: '5.0.1' },
    device: 'CPU',
    outFile: c.outFile,
    workDir: c.workDir,
    log: o.log ?? quietLog(),
    runId: o.runId,
    ...(o.frameRange ? { frameRange: o.frameRange } : {}),
    ...(o.signal ? { signal: o.signal } : {}),
    ...(o.onFrame ? { onFrame: o.onFrame } : {}),
  });

describe('Cycles kept frames with a stand-in Blender', () => {
  it.skipIf(!HAS_FFMPEG)('a render that failed resumes: Blender draws only the frames that are missing, and the shot encodes from all of them', async () => {
    const c = shotCase();
    blender({ failAt: 5 });
    await expect(render(c, { runId: 'run-1' })).rejects.toThrow(/^blender failed for S01 \(exit 1\)/);
    const m = readManifest(c.framesDir)!;
    expect(Object.keys(m.frames).sort()).toEqual(range(0, 4).map(frameName));
    expect(m.failed[frameName(5)]).toMatchObject({ attempts: 1 });
    expect(fs.existsSync(path.join(c.framesDir, frameName(5)))).toBe(true); // the torn file, unrecorded

    blender();
    const r = await render(c, { runId: 'run-2' });
    expect(calls()).toEqual([range(5, TOTAL - 1)]);
    // the torn frame was unrecorded: the resume deleted it, and says so (X19 O3: the render report counts it)
    expect(r).toMatchObject({ resumedFrames: 5, frameSet: { count: TOTAL, reused: 5, rendered: TOTAL - 5, discarded: 1 }, nondeterministic: [] });
    expect(fs.statSync(c.outFile).size).toBeGreaterThan(0);
    const after = readManifest(c.framesDir)!;
    expect(Object.keys(after.frames)).toHaveLength(TOTAL);
    expect(after.failed).toEqual({}); // the frame that failed rendered: its failure record is gone
    expect(after.runs).toEqual(['run-1', 'run-2']);
    expect(fs.readdirSync(path.dirname(c.outFile))).toEqual(['S01.mp4']); // no partial encode left
  });

  it.skipIf(!HAS_FFMPEG)('Blender that fails after its last frame: every frame it drew is kept (no frame is blamed), and the next render draws the last one again for the report', async () => {
    const c = shotCase();
    blender({ reportFails: true });
    await expect(render(c, { runId: 'run-1' })).rejects.toThrow(/^blender failed for S01 \(exit 1\)/);
    // more frames than one batched flush holds: the last records reach the disk when Blender ends
    expect(TOTAL).toBeGreaterThan(FLUSH_EVERY_FRAMES);
    const m = readManifest(c.framesDir)!;
    expect(Object.keys(m.frames)).toHaveLength(TOTAL);
    expect(m.failed).toEqual({});
    blender();
    const r = await render(c, { runId: 'run-2' });
    expect(calls()).toEqual([[TOTAL - 1]]);
    expect(r.frameSet).toMatchObject({ reused: TOTAL - 1, rendered: 1 });
  });

  it('a frame that fails FRAME_ATTEMPTS times fails the shot for good, naming it; a failed scene build blames no frame', async () => {
    const c = shotCase();
    blender({ buildFails: true });
    const built = await render(c, { runId: 'run-0' }).catch((e: unknown) => e);
    expect(built).not.toBeInstanceOf(FrameFailedError);
    expect((built as Error).message).toMatch(/^blender failed for S01 \(exit 1\)/);
    expect(readManifest(c.framesDir)!.failed).toEqual({});

    blender({ failAt: 3 });
    for (let attempt = 1; attempt < FRAME_ATTEMPTS; attempt++) {
      const e = await render(c, { runId: `run-${attempt}` }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(Error);
      expect(e).not.toBeInstanceOf(FrameFailedError);
      expect(readManifest(c.framesDir)!.failed[frameName(3)].attempts).toBe(attempt);
    }
    const e = await render(c, { runId: `run-${FRAME_ATTEMPTS}` }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FrameFailedError);
    expect((e as Error).message).toMatch(/^frame S01\/f0003 failed 3 times \(last: blender failed for S01 \(exit 1\)/);
    // frames 0-2 were drawn once: every later attempt asked Blender for frame 3 onwards
    expect(calls()).toEqual([range(0, TOTAL - 1), range(3, TOTAL - 1), range(3, TOTAL - 1)]);
  });

  it.skipIf(!HAS_FFMPEG)('a changed input discards every kept frame, and the log says which input changed', async () => {
    const c = shotCase();
    blender();
    const first = await render(c, { runId: 'run-1' });
    scene.version = 'v2';
    const log = quietLog();
    const warn = vi.spyOn(log, 'warn');
    blender();
    const r = await render(c, { runId: 'run-2', log });
    expect(calls()).toEqual([range(0, TOTAL - 1)]);
    expect(r.frameSet.key).not.toBe(first.frameSet.key);
    expect(r).toMatchObject({ resumedFrames: 0, frameSet: { reused: 0, rendered: TOTAL } });
    const call = warn.mock.calls.find(([msg]) => msg === 'cycles frames discarded: the render inputs changed');
    expect(call?.[1]).toMatchObject({ shot: 'S01', discarded: TOTAL });
    expect(String(call?.[1]?.changes)).toMatch(/^scene [0-9a-f]{16} → [0-9a-f]{16}$/);
    expect(readManifest(c.framesDir)!.runs).toEqual(['run-2']);
  });

  it.skipIf(!HAS_FFMPEG)('every frame kept with the report of their render: Blender does not run; without the report it draws the last frame again for it', async () => {
    const c = shotCase();
    blender();
    const first = await render(c, { runId: 'run-1' });
    blender();
    const again = await render(c, { runId: 'run-2' });
    expect(calls()).toEqual([]);
    expect(again).toMatchObject({ resumedFrames: TOTAL, frameSet: { key: first.frameSet.key, reused: TOTAL, rendered: 0 } });

    fs.rmSync(path.join(c.workDir, 'report.json'));
    blender();
    const third = await render(c, { runId: 'run-3' });
    expect(calls()).toEqual([[TOTAL - 1]]);
    expect(third).toMatchObject({ resumedFrames: TOTAL - 1, frameSet: { reused: TOTAL - 1, rendered: 1 }, nondeterministic: [] });
  });

  it.skipIf(!HAS_FFMPEG)('a selected-frame re-render draws only those frames and names the one whose picture changed, not those whose file did', async () => {
    const c = shotCase();
    blender();
    await render(c, { runId: 'run-1' });
    const before = readManifest(c.framesDir)!;
    blender({ changed: [3] });
    const log = quietLog();
    const warn = vi.spyOn(log, 'warn');
    const r = await render(c, { runId: 'run-2', log, frameRange: { first: 2, last: 4 } });
    expect(calls()).toEqual([[2, 3, 4]]);
    expect(r.nondeterministic).toEqual([3]);
    expect(r.frameSet).toMatchObject({ count: TOTAL, reused: TOTAL - 3, rendered: 3 });
    expect(warn.mock.calls.filter(([msg]) => msg.startsWith('nondeterministic frame')).map(([msg]) => msg)).toEqual(['nondeterministic frame S01/f0003']);
    const after = readManifest(c.framesDir)!;
    // the files of frames 2 and 4 differ (their render time), their pictures do not
    for (const f of [2, 4]) expect(after.frames[frameName(f)].sha256).not.toBe(before.frames[frameName(f)].sha256);
    for (const f of [0, 1, 5, 11]) expect(after.frames[frameName(f)]).toEqual(before.frames[frameName(f)]);
  });

  it.skipIf(!HAS_FFMPEG)('the encode of that re-render fails: the retry of the run still records the frame whose picture changed, once', async () => {
    const dir = path.join(tmp, `case-${++cases}`);
    const events: Record<string, unknown>[] = [];
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(dir, 'output'));
    const state = { project: spec.id, shots: {}, stages: {} };
    // the attempts of one run share its state, and each has a copy of its context (stages/render.ts)
    const attempt = (runTag: string, o: { frameRange?: { first: number; last: number }; encodeFails?: boolean } = {}) =>
      cyclesBackend.render(
        {
          ctx: { spec, opts: { quality: 'draft' }, dirs: { base: dir }, quality, state },
          shotId: 'S01',
          shot,
          timing,
          session: {} as RuntimeSession,
          outFile: path.join(dir, 'shots', 'draft', 'S01.mp4'),
          runTag,
          key: 'shot-key',
          log: quietLog(),
          onFrame: () => undefined,
          blender: (f: () => Promise<unknown>) => f(),
          event: (e: Record<string, unknown>) => events.push(e),
          verify: async () => {
            if (o.encodeFails) throw new Error('rendered file failed verification: 11 frames, expected 12');
          },
          ...(o.frameRange ? { frameRange: o.frameRange } : {}),
        } as unknown as ShotRenderRequest,
        { backend: 'cycles', blender: { path: bin, version: '5.0.1' }, device: 'CPU', profile: { name: 'draft' }, salt: {} } as unknown as CyclesShotPlan,
      );
    blender();
    await attempt('run-1');
    blender({ changed: [3] });
    await expect(attempt('run-2', { frameRange: { first: 2, last: 4 }, encodeFails: true })).rejects.toThrow(/failed verification/);
    // the retry draws the range again: frame 3 is now the same as the one it replaced, which was the changed one
    const st = await attempt('run-2', { frameRange: { first: 2, last: 4 } });
    expect(st.frameSet!.nondeterministic).toEqual([3]);
    expect(events).toEqual([{ type: 'frames.nondeterministic', shot: 'S01', backend: 'cycles', frames: [3] }]);
    expect((await attempt('run-2', { frameRange: { first: 2, last: 4 } })).frameSet!.nondeterministic).toBeUndefined();
  });

  it('a selected-frame re-render of a set that is not complete outside the range is refused before Blender starts', async () => {
    const c = shotCase();
    blender({ failAt: 5 });
    await expect(render(c, { runId: 'run-1' })).rejects.toThrow(/blender failed/);
    blender();
    const e = await render(c, { runId: 'run-2', frameRange: { first: 1, last: 2 } }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FrameRangeError);
    expect((e as Error).message).toMatch(/frames of S01 are incomplete outside 1-2 \(missing f0005, f0006/);
    expect(calls()).toEqual([]);
    expect(Object.keys(readManifest(c.framesDir)!.frames)).toHaveLength(5); // nothing was dropped
  });

  it('a folder prepared for another render while Blender draws: the render fails on the key, and the other manifest is not overwritten', async () => {
    const c = shotCase();
    blender({ rekeyAfter: 1 });
    const e = await render(c, { runId: 'run-1' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FrameKeyMismatchError);
    const m = JSON.parse(fs.readFileSync(path.join(c.framesDir, FRAME_MANIFEST), 'utf8')) as { key: string; frames: object };
    expect(m).toMatchObject({ key: 'another-render', frames: {} });
  });

  it.skipIf(!HAS_FFMPEG)('an abort while Blender draws: the frames it finished are recorded, and the next render draws only the rest', async () => {
    const c = shotCase();
    const stop = new AbortController();
    blender();
    await expect(render(c, { runId: 'run-1', signal: stop.signal, onFrame: (f) => f === 2 && stop.abort() })).rejects.toThrow(/aborted/i);
    // the abort stops Blender (tests/cycles-abort.test.ts times it with a slow stand-in); this one draws fast, so it may
    // have finished more frames before it ended: every frame it finished is kept, and none is recorded as failed
    const kept = Object.keys(readManifest(c.framesDir)!.frames).sort();
    expect(kept.length).toBeGreaterThanOrEqual(3);
    expect(kept).toEqual(range(0, kept.length - 1).map(frameName));
    expect(readManifest(c.framesDir)!.failed).toEqual({});
    expect(fs.existsSync(c.outFile)).toBe(false);
    // a Blender that had already ended when the abort came wrote its report: nothing is left to draw
    const reportKept = fs.existsSync(path.join(c.workDir, 'report.json.key'));
    blender();
    const r = await render(c, { runId: 'run-2' });
    // the rest; with every frame kept, nothing, or the last frame again for the report it did not write
    expect(calls()).toEqual(kept.length < TOTAL ? [range(kept.length, TOTAL - 1)] : reportKept ? [] : [[TOTAL - 1]]);
    expect(r.frameSet).toMatchObject({ count: TOTAL, reused: kept.length < TOTAL ? kept.length : reportKept ? TOTAL : TOTAL - 1 });
  });
});
