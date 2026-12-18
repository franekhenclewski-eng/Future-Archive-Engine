/**
 * An abort stops a Cycles render while Blender draws (src/engines/cycles/blender.ts runBlender `signal`,
 * src/engines/cycles/render-shot.ts renderShotCycles). Before, runBlender took no signal: an aborted render (`fae cancel`,
 * an interrupted run) waited until Blender had drawn every frame of the shot, and only then threw.
 *
 * Driven through a stand-in Blender (tests/cycles-stand-in.ts) that pauses after each frame, so an abort lands while it
 * draws; the scene build is stubbed (no runtime). What must hold: Blender is gone within seconds of the abort (SIGTERM,
 * and SIGKILL for one that ignores it), the render throws the abort reason itself, the frames Blender finished are
 * recorded and the frame it was drawing is not recorded as failed, and the next render draws only the rest. The same
 * with the real Blender is tests/cycles-abort-blender.test.ts. A render that reaches the encode needs ffmpeg.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ProductionSpec, ShotSpec } from '../src/core/schema.js';
import type { TimelineShot } from '../src/core/timeline.js';
import { Logger } from '../src/core/logger.js';
import type { RuntimeSession } from '../src/engines/render/host/index.js';
import type { QualityProfile } from '../src/engines/render/index.js';
import { BLENDER_KILL_GRACE_MS, runBlender } from '../src/engines/cycles/blender.js';
import { renderShotCycles } from '../src/engines/cycles/render-shot.js';
import { frameName, readManifest } from '../src/lib/media/frames.js';
import { alive, standInBlender } from './cycles-stand-in.js';

vi.mock('../src/engines/cycles/contract.js', async (importOriginal) => {
  const { glb } = await import('./helpers.js');
  return {
    ...(await importOriginal<typeof import('../src/engines/cycles/contract.js')>()),
    // the scene build without a runtime: a contract with what the stand-in reads (frames, size, profile) and a set
    buildSceneContract: async (o: { dir: string; spec: ProductionSpec; timing: { renderFrames: number }; profile: unknown }) => {
      fs.mkdirSync(o.dir, { recursive: true });
      const contract = { contractVersion: '1.0.0', frames: o.timing.renderFrames, width: o.spec.format.width, height: o.spec.format.height, profile: o.profile, samples: [{ lights: [] }] };
      const file = path.join(o.dir, 'scene.json');
      fs.writeFileSync(file, JSON.stringify(contract));
      const setFile = path.join(o.dir, 'set.glb');
      fs.writeFileSync(setFile, glb([Buffer.from('set')], [0]));
      const diagnostics = { ok: true, controls: [], unknownTracks: [], drawCalls: 9, triangles: 900, lights: 2, errors: [] };
      return { contract, file, setFile, diagnostics };
    },
  };
});

const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-abort-'));
const blender = standInBlender(path.join(tmp, 'bin'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const TOTAL = 10;
/**
 * The pause after each frame: an abort after the third frame lands while the stand-in "draws" the fourth. Long enough
 * that a loaded machine still delivers the abort before the fourth frame is written.
 */
const PAUSE_MS = 1_500;
const spec = { id: 'cycles-abort-test', seed: 1, format: { width: 360, height: 640, fps: 30 }, shots: [] } as unknown as ProductionSpec;
const shot = { id: 'S01', characters: [] } as unknown as ShotSpec;
const timing = { id: 'S01', frames: TOTAL, renderFrames: TOTAL } as unknown as TimelineShot;
const quality = { width: 72, height: 128 } as QualityProfile;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

let cases = 0;
function shotCase() {
  const dir = path.join(tmp, `case-${++cases}`);
  const workDir = path.join(dir, 'cycles', 'draft', 'S01');
  return { workDir, framesDir: path.join(workDir, 'frames'), outFile: path.join(dir, 'shots', 'draft', 'S01.mp4') };
}

const render = (c: ReturnType<typeof shotCase>, o: { runId: string; log?: Logger; signal?: AbortSignal; onFrame?: (f: number) => void }) =>
  renderShotCycles({
    session: {} as RuntimeSession,
    spec,
    shot,
    timing,
    quality,
    runQuality: 'draft',
    blender: { path: blender.bin, version: '5.0.1' },
    device: 'CPU',
    outFile: c.outFile,
    workDir: c.workDir,
    log: o.log ?? new Logger('test', { quiet: true }),
    runId: o.runId,
    ...(o.signal ? { signal: o.signal } : {}),
    ...(o.onFrame ? { onFrame: o.onFrame } : {}),
  });

/** Render `c` and abort with `reason` once `after` frames are finished; when the render ended, and when the abort was. */
async function abortAfter(c: ReturnType<typeof shotCase>, after: number, reason: unknown, log?: Logger) {
  const stop = new AbortController();
  let finished = 0;
  let abortedAt = 0;
  const outcome = await render(c, {
    runId: 'run-1',
    signal: stop.signal,
    ...(log ? { log } : {}),
    onFrame: () => {
      if (++finished === after) {
        abortedAt = Date.now();
        stop.abort(reason);
      }
    },
  }).then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  return { outcome, endedAfterMs: Date.now() - abortedAt, abortedAt };
}

describe('an abort while Blender draws a Cycles shot', () => {
  it.skipIf(!HAS_FFMPEG)(
    'stops Blender within seconds; the render throws the abort reason, keeps the 3 finished frames, records no failed frame, and the next render draws only the rest',
    async () => {
      const c = shotCase();
      blender.set({ pauseMs: PAUSE_MS });
      const reason = new Error('cancelled by the test');
      const { outcome, endedAfterMs } = await abortAfter(c, 3, reason);
      expect(outcome.ok).toBe(false);
      expect(!outcome.ok && outcome.error).toBe(reason); // the reason itself, not a wrapped "blender failed"
      // the whole shot takes TOTAL × PAUSE_MS = 15 s; a stopped Blender ends at once
      expect(endedAfterMs).toBeLessThan(5_000);
      const [start] = blender.calls();
      expect(start.frames).toEqual(range(0, TOTAL - 1));
      expect(alive(start.pid)).toBe(false);
      const m = readManifest(c.framesDir)!;
      expect(Object.keys(m.frames).sort()).toEqual(range(0, 2).map(frameName));
      expect(m.failed).toEqual({}); // the frame it was drawing (f0003) is not a failed frame
      expect(fs.existsSync(c.outFile)).toBe(false);
      expect(fs.existsSync(path.join(c.workDir, 'report.json'))).toBe(false);

      blender.set();
      const r = await render(c, { runId: 'run-2' });
      expect(blender.calls().map((x) => x.frames)).toEqual([range(3, TOTAL - 1)]);
      expect(r).toMatchObject({ resumedFrames: 3, frameSet: { count: TOTAL, reused: 3, rendered: TOTAL - 3 }, nondeterministic: [] });
      expect(fs.statSync(c.outFile).size).toBeGreaterThan(0);
      const after = readManifest(c.framesDir)!;
      expect(Object.keys(after.frames)).toHaveLength(TOTAL);
      expect(after.failed).toEqual({});
      expect(after.runs).toEqual(['run-1', 'run-2']);
    },
    60_000,
  );

  it('kills a Blender that ignores SIGTERM after the grace period, and says so', async () => {
    const c = shotCase();
    // it would wake for its next frame only after the grace period: the kill finds it between frames
    blender.set({ pauseMs: 5_000, ignoreTerm: true });
    const log = new Logger('test', { quiet: true });
    const info = vi.spyOn(log, 'info');
    const reason = new Error('interrupted by the test');
    const { outcome, endedAfterMs } = await abortAfter(c, 1, reason, log);
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.error).toBe(reason);
    // SIGTERM did nothing; SIGKILL came BLENDER_KILL_GRACE_MS later (the shot would take TOTAL × 5 s = 50 s)
    expect(endedAfterMs).toBeGreaterThanOrEqual(BLENDER_KILL_GRACE_MS - 50);
    expect(endedAfterMs).toBeLessThan(BLENDER_KILL_GRACE_MS + 2_000);
    expect(alive(blender.calls()[0].pid)).toBe(false);
    const stopped = info.mock.calls.find(([msg]) => msg === 'cycles: Blender stopped by the abort');
    expect(stopped?.[1]).toMatchObject({ shot: 'S01', framesFinished: 1, of: TOTAL, signal: 'SIGKILL' });
    const m = readManifest(c.framesDir)!;
    expect(Object.keys(m.frames)).toEqual([frameName(0)]);
    expect(m.failed).toEqual({});
  }, 60_000);

  it('an abort before Blender starts starts no Blender and throws the abort reason', async () => {
    const c = shotCase();
    blender.set();
    const stop = new AbortController();
    const reason = new Error('cancelled before the render');
    stop.abort(reason);
    await expect(render(c, { runId: 'run-1', signal: stop.signal })).rejects.toBe(reason);
    expect(blender.calls()).toEqual([]);
  });
});

describe('runBlender and its signal', () => {
  const script = path.join(tmp, 'unused.py');
  const args = (dir: string, frames: number) => {
    fs.mkdirSync(dir, { recursive: true });
    const scene = path.join(dir, 'scene.json');
    fs.writeFileSync(scene, JSON.stringify({ frames, width: 20, height: 20, profile: { spec: { resolutionScale: 1 } } }));
    return [scene, path.join(dir, 'frames'), path.join(dir, 'report.json')];
  };

  it('a signal already aborted starts no Blender: the run is aborted, with no lines', async () => {
    blender.set();
    const stop = new AbortController();
    stop.abort();
    expect(await runBlender(blender.bin, script, args(path.join(tmp, 'rb-1'), 3), { signal: stop.signal })).toEqual({ code: -1, lines: [], aborted: true });
    expect(blender.calls()).toEqual([]);
  });

  it('an abort after Blender ended is not an abort of the run: exit code 0, not marked aborted', async () => {
    blender.set();
    const stop = new AbortController();
    const run = await runBlender(blender.bin, script, args(path.join(tmp, 'rb-2'), 2), { signal: stop.signal });
    stop.abort();
    expect(run.code).toBe(0);
    expect(run.aborted).toBeUndefined();
    expect(run.lines).toContain('FAE_DONE');
  });

  it('an abort while Blender runs ends it with SIGTERM and says so; the lines printed until then are kept', async () => {
    blender.set({ pauseMs: 1_500 });
    const stop = new AbortController();
    const run = await runBlender(blender.bin, script, args(path.join(tmp, 'rb-3'), 10), {
      signal: stop.signal,
      onLine: (l) => l.startsWith('FAE_FRAME 1 ') && stop.abort(),
    });
    expect(run).toMatchObject({ code: -1, aborted: true, signal: 'SIGTERM' });
    expect(run.lines.filter((l) => l.startsWith('FAE_FRAME'))).toEqual(['FAE_FRAME 0 0.01s', 'FAE_FRAME 1 0.01s']);
    expect(alive(blender.calls()[0].pid)).toBe(false);
  }, 30_000);
});
