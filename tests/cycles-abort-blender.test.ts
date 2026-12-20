/**
 * An abort stops the real Blender in the middle of a Cycles shot (the production Blender of config/blender.json, 5.0.1):
 * tests/cycles-abort.test.ts with Blender itself. The contract is the small walking one of tests/cycles-blender5.test.ts
 * (the hybrid testbed's S02 character on an empty set, one spot light), twelve frames at the draft profile; the scene
 * build is stubbed (no runtime). Blender is asked to stop after its third frame: it must be gone within 5 s (a Blender
 * that is not stopped draws the nine frames left, about 1.5 s each here), the render throws the abort reason, the three
 * frames are kept and no frame is recorded as failed, and a second render draws only frames 3-11 and encodes the shot.
 *
 * Heavy (two Blender processes that each build a MakeHuman character): runs only where Blender, the MakeHuman assets
 * (FAE_MAKEHUMAN_DIR or assets/cache/makehuman) and ffmpeg exist; skipped otherwise, as in CI.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadRenderConfig } from '../src/core/config.js';
import { Logger } from '../src/core/logger.js';
import { paths } from '../src/core/paths.js';
import type { ProductionSpec, ShotSpec } from '../src/core/schema.js';
import type { TimelineShot } from '../src/core/timeline.js';
import type { RuntimeSession } from '../src/engines/render/host/index.js';
import type { QualityProfile } from '../src/engines/render/index.js';
import { findBlender } from '../src/engines/cycles/blender.js';
import { renderShotCycles } from '../src/engines/cycles/render-shot.js';
import { frameName, readManifest } from '../src/lib/media/frames.js';
import { alive } from './cycles-stand-in.js';

const cfg = loadRenderConfig();
const blender = findBlender(cfg, process.env, 'production').install;
const MAKEHUMAN = process.env.FAE_MAKEHUMAN_DIR ?? path.join(paths.root, 'assets', 'cache', 'makehuman');
const assets = fs.existsSync(path.join(MAKEHUMAN, 'base.obj'));
const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;

vi.mock('../src/engines/cycles/contract.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/engines/cycles/contract.js')>();
  const { SceneContract: Contract, SCENE_CONTRACT_VERSION: version } = await import('../src/core/scene-contract.js');
  const { parseProductionSpec: parse } = await import('../src/core/schema.js');
  const { projectDir: dirOf } = await import('../src/core/paths.js');
  return {
    ...real,
    // the walking contract of tests/cycles-blender5.test.ts at the size and frame count of the render it is built for
    buildSceneContract: async (o: { dir: string; spec: ProductionSpec; timing: { renderFrames: number }; profile: unknown }) => {
      const hybrid = parse(JSON.parse(fs.readFileSync(path.join(dirOf('testbed-hybrid-control'), 'project.json'), 'utf8')));
      const shot = hybrid.shots.find((s) => s.id === 'S02')!;
      const frames = o.timing.renderFrames;
      const sample = {
        camera: { position: [2, 1.6, 9.5], quaternion: [0, 0, 0, 1], fovDeg: 40, near: 0.05, far: 200, focus: 4, fStop: 8 },
        lights: [{ id: 'L0:key', type: 'spot', color: [1, 1, 1], intensity: 40, position: [2, 4, 7], direction: [0, -1, -0.5], angle: 0.8, penumbra: 0.4, distance: 0, castShadow: true }],
        exposure: 1.0,
        background: [0.05, 0.05, 0.05],
        fogDensity: 0,
      };
      const contract = Contract.parse({
        contractVersion: version,
        project: hybrid.id,
        shot: shot.id,
        fps: o.spec.format.fps,
        frames,
        width: o.spec.format.width,
        height: o.spec.format.height,
        environment: { template: shot.environment.template, params: {}, setFile: 'set.glb', setSha256: 'none', setFrame: 0, space: 'interior' },
        lighting: { preset: shot.lighting.preset },
        samples: Array.from({ length: frames }, (_, frame) => ({ frame, ...sample })),
        characters: real.resolveCharacters(hybrid, shot, frames),
        profile: o.profile,
        device: 'cpu',
        seed: 1,
      });
      fs.mkdirSync(o.dir, { recursive: true });
      const file = path.join(o.dir, 'scene.json');
      fs.writeFileSync(file, JSON.stringify(contract));
      const setFile = path.join(o.dir, 'set.glb');
      fs.writeFileSync(setFile, emptyGlb());
      const diagnostics = { ok: true, controls: [], unknownTracks: [], drawCalls: 1, triangles: 0, lights: 1, errors: [] };
      return { contract, file, setFile, diagnostics };
    },
  };
});

const TOTAL = 12;
// 360x640 at the draft profile's resolutionScale 0.3: Blender renders 108x192, as tests/cycles-blender5.test.ts does
const spec = { id: 'cycles-abort-blender-test', seed: 1, format: { width: 360, height: 640, fps: 30 }, shots: [] } as unknown as ProductionSpec;
const shot = { id: 'S02', characters: [] } as unknown as ShotSpec;
const timing = { id: 'S02', frames: TOTAL, renderFrames: TOTAL } as unknown as TimelineShot;
const quality = { width: 72, height: 128 } as QualityProfile;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-abort-blender-'));
const workDir = path.join(tmp, 'cycles', 'draft', 'S02');
const framesDir = path.join(workDir, 'frames');
const outFile = path.join(tmp, 'shots', 'draft', 'S02.mp4');

beforeAll(() => {
  vi.stubEnv('FAE_MAKEHUMAN_DIR', MAKEHUMAN);
  // the second render reuses the character the first one built (blender/builder.py build cache), in this test's folder
  vi.stubEnv('FAE_BUILD_CACHE', path.join(tmp, 'build-cache'));
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const render = (o: { runId: string; log: Logger; signal?: AbortSignal; onFrame?: (f: number) => void }) =>
  renderShotCycles({
    session: {} as RuntimeSession,
    spec,
    shot,
    timing,
    quality,
    runQuality: 'draft',
    blender: blender!,
    device: 'cpu',
    outFile,
    workDir,
    log: o.log,
    runId: o.runId,
    ...(o.signal ? { signal: o.signal } : {}),
    ...(o.onFrame ? { onFrame: o.onFrame } : {}),
  });

/** The pids of Blender processes rendering this test's scene contract (its path is in their command line). */
const blenderPids = () =>
  (spawnSync('pgrep', ['-f', path.join(workDir, 'scene.json')], { encoding: 'utf8' }).stdout ?? '')
    .split('\n')
    .filter(Boolean)
    .map(Number)
    .filter((pid) => pid !== process.pid);

describe.skipIf(!blender || !assets || !HAS_FFMPEG)('an abort stops the production Blender in the middle of a Cycles shot', () => {
  it('Blender is gone within 5 s of the abort, three frames are kept, none failed, and the next render draws only frames 3-11', async () => {
    const log = new Logger('test', { quiet: true });
    const info = vi.spyOn(log, 'info');
    const stop = new AbortController();
    const reason = new Error('cancelled by the test');
    let finished = 0;
    let abortedAt = 0;
    let running: number[] = [];
    const t0 = Date.now();
    const first = await render({
      runId: 'run-1',
      log,
      signal: stop.signal,
      onFrame: () => {
        if (++finished !== 3) return;
        running = blenderPids();
        abortedAt = Date.now();
        stop.abort(reason);
      },
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    const endedAfterMs = Date.now() - abortedAt;
    console.log(`cycles-abort-blender: first render ${((abortedAt - t0) / 1000).toFixed(1)} s to the abort, ended ${endedAfterMs} ms after it, Blender pids ${running.join(',')}`);
    expect(first).toBe(reason);
    expect(running.length).toBeGreaterThan(0); // positive control: Blender was found while it drew
    expect(endedAfterMs).toBeLessThan(5_000);
    for (const pid of running) expect(alive(pid)).toBe(false);
    const stopped = info.mock.calls.find(([msg]) => msg === 'cycles: Blender stopped by the abort')?.[1];
    console.log(`cycles-abort-blender: ${JSON.stringify(stopped)}`);
    expect(stopped).toMatchObject({ shot: 'S02', framesFinished: 3, of: TOTAL });
    const m = readManifest(framesDir)!;
    expect(Object.keys(m.frames).sort()).toEqual([0, 1, 2].map(frameName));
    expect(m.failed).toEqual({});

    const t1 = Date.now();
    const r = await render({ runId: 'run-2', log });
    console.log(
      `cycles-abort-blender: second render ${((Date.now() - t1) / 1000).toFixed(1)} s, report ${JSON.stringify({ buildSeconds: r.report.buildSeconds, frameSeconds: r.report.frameSeconds, blender: r.report.blender })}`,
    );
    expect(r).toMatchObject({ resumedFrames: 3, frameSet: { count: TOTAL, reused: 3, rendered: TOTAL - 3 } });
    expect(r.report.frameSeconds).toHaveLength(TOTAL - 3);
    expect(r.report.blender.split(' ')[0]).toBe(blender!.version);
    expect(fs.statSync(outFile).size).toBeGreaterThan(0);
    const after = readManifest(framesDir)!;
    expect(Object.keys(after.frames)).toHaveLength(TOTAL);
    expect(after.failed).toEqual({});
    expect(after.runs).toEqual(['run-1', 'run-2']);
  }, 1_500_000);
});

/** A glTF binary with one empty scene: the set of a contract that tests only the character. */
function emptyGlb(): Buffer {
  let json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }] }));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0); // glTF
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + json.length, 8);
  head.writeUInt32LE(json.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16); // JSON
  return Buffer.concat([head, json]);
}
