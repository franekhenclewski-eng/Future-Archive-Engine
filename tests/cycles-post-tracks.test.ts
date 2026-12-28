/**
 * The per-frame post tracks of a shot (`post.flash`, `post.glitch`, `post.fade`) reach the frames Blender drew
 * (src/engines/cycles/grade-stage.ts, POST-CYCLES). Before, they were drawn by Three.js alone: a shot with a flash had
 * none when Cycles rendered it.
 *
 * Driven through renderShotCycles with a stand-in Blender that draws plain grey frames; the scene build is stubbed (no
 * runtime). The encoded intermediate is decoded again and its pixels are read. Needs ffmpeg.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { gradeImage } from '../src/core/look/grade.js';
import type { ProductionSpec, ShotSpec } from '../src/core/schema.js';
import type { TimelineShot } from '../src/core/timeline.js';
import { NO_GRADE, postControls } from '../src/engines/cycles/grade-stage.js';
import { renderShotCycles } from '../src/engines/cycles/render-shot.js';
import type { RuntimeSession } from '../src/engines/render/host/index.js';
import type { QualityProfile } from '../src/engines/render/index.js';
import { standInBlender } from './cycles-stand-in.js';

vi.mock('../src/engines/cycles/contract.js', async (importOriginal) => {
  const { glb } = await import('./helpers.js');
  return {
    ...(await importOriginal<typeof import('../src/engines/cycles/contract.js')>()),
    buildSceneContract: async (o: { dir: string; spec: ProductionSpec; shot: ShotSpec & { look?: { grade: unknown } }; timing: { renderFrames: number }; profile: unknown }) => {
      fs.mkdirSync(o.dir, { recursive: true });
      const { width, height } = o.spec.format;
      const contract = { contractVersion: '1.0.0', frames: o.timing.renderFrames, width, height, profile: o.profile, samples: [{ lights: [] }], ...(o.shot.look ? { look: o.shot.look } : {}) };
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-cycles-post-'));
const blender = standInBlender(path.join(tmp, 'bin'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const SIZE = { width: 72, height: 128 };
const GREY = 96;
const spec = { id: 'cycles-post-test', seed: 1, format: { ...SIZE, fps: 30 }, shots: [] } as unknown as ProductionSpec;

let cases = 0;
/** Render three grey frames of a shot with these tracks (and grade), and read back the mean RGB of each encoded frame. */
async function draw(tracks: ShotSpec['tracks'], grade?: typeof NO_GRADE): Promise<number[][]> {
  const dir = path.join(tmp, `case-${++cases}`);
  const outFile = path.join(dir, 'shots', 'S01.mp4');
  blender.set({ grey: GREY });
  await renderShotCycles({
    session: {} as RuntimeSession,
    spec,
    shot: { id: 'S01', characters: [], tracks, ...(grade ? { look: { grade } } : {}) } as unknown as ShotSpec,
    timing: { id: 'S01', frames: 3, renderFrames: 3 } as unknown as TimelineShot,
    quality: SIZE as QualityProfile,
    runQuality: 'draft',
    blender: { path: blender.bin, version: '5.0.1' },
    device: 'CPU',
    outFile,
    workDir: path.join(dir, 'cycles', 'draft', 'S01'),
    log: new Logger('test', { quiet: true }),
    runId: 'run-1',
  });
  const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', outFile, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 }).stdout;
  const n = SIZE.width * SIZE.height * 3;
  expect(raw.length).toBe(3 * n);
  return [0, 1, 2].map((f) => {
    const sum = [0, 0, 0];
    for (let i = 0; i < n; i++) sum[i % 3] += raw[f * n + i];
    return sum.map((x) => x / (n / 3));
  });
}
const near = (rgb: number[], value: number) => rgb.forEach((x) => expect(Math.abs(x - value)).toBeLessThan(2.5));
/** a value on frame 1 of 30 fps alone */
const onSecond = (peak: number): ShotSpec['tracks'][string] => [
  [0, 0],
  [1 / 30, peak],
  [2 / 30, 0],
];

describe.skipIf(!HAS_FFMPEG)('post tracks of a Cycles shot', () => {
  it('a flash on the second of three grey frames makes the second white and leaves the others', async () => {
    const [a, b, c] = await draw({ 'post.flash': onSecond(1) });
    near(a, GREY);
    near(b, 254);
    near(c, GREY);
  });

  it('a fade to black at the end of the shot, half way at the second frame', async () => {
    const [a, b, c] = await draw({
      'post.fade': [
        [0, 0],
        [2 / 30, 1],
      ],
    });
    near(a, GREY);
    near(b, GREY / 2);
    near(c, 0);
  });

  it('a look keeps its grade under the flash', async () => {
    const warm = { ...NO_GRADE, shadowTint: [1.2, 1, 0.8] as [number, number, number], highlightTint: [1.2, 1, 0.8] as [number, number, number] };
    const [a, b, c] = await draw({ 'post.flash': onSecond(1) }, warm);
    for (const f of [a, c]) expect(f[0] - f[2]).toBeGreaterThan(30);
    near(b, 254);
  });

  it('other tracks, and post tracks that stay at zero, change nothing', async () => {
    const [a, b, c] = await draw({ 'lab.power': [[0, 1]], 'post.flash': [[0, 0]] });
    for (const f of [a, b, c]) near(f, GREY);
  });
});

describe('postControls', () => {
  it('samples each track at frame / fps as the runtime does, and is undefined when no frame has a value', () => {
    expect(postControls({ 'post.flash': onSecond(0.5), 'post.glitch': [[1 / 30, 0.2]] }, 4, 30)).toEqual([
      { flash: 0, glitch: 0.2, fade: 0 },
      { flash: 0.5, glitch: 0.2, fade: 0 },
      { flash: 0, glitch: 0.2, fade: 0 },
      { flash: 0, glitch: 0.2, fade: 0 },
    ]);
    expect(postControls({}, 4, 30)).toBeUndefined();
    // the flash comes after the frames of this shot
    expect(
      postControls(
        {
          'post.flash': [
            [1, 0],
            [2, 1],
          ],
        },
        4,
        30,
      ),
    ).toBeUndefined();
  });

  it('NO_GRADE returns the picture it was given, bit for bit', () => {
    const [w, h] = [37, 23];
    const src = Uint8Array.from({ length: w * h * 3 }, (_, i) => (i * 89 + (i >> 3) * 31) & 255);
    expect(Buffer.from(gradeImage(src, w, h, 5, NO_GRADE)).equals(Buffer.from(src))).toBe(true);
  });
});
