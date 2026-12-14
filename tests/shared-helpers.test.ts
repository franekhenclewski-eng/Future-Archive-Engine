// Helpers that had identical copies in several modules (automated review, duplicate code) now have one implementation;
// the old names stay as re-exports. These tests pin that and the outputs the copies gave.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { prng, qMul } from '../src/core/math.js';
import { stableJson } from '../src/core/generation/artifact.js';
import { mulberry32 } from '../src/engines/character-detail/hair/groom.js';
import { rng } from '../src/engines/character/system/representation.js';
import { stableJson as identityStableJson } from '../src/engines/character/identity.js';
import { seededRandom } from '../src/engines/deformation/experiments.js';
import { qMul as motionQMul } from '../src/engines/motion/math.js';
import { lumaPlane } from '../src/engines/qc/temporal.js';
import { writeRgbPng } from '../src/lib/media/image.js';
import { shotStats } from '../src/pipeline/visual-benchmark.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-shared-helpers-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('shared helpers', () => {
  it('one mulberry32 PRNG under every name, with the sequence the copies gave', () => {
    for (const f of [mulberry32, rng, seededRandom]) expect(f).toBe(prng);
    const r = prng(42);
    expect([r(), r(), r()]).toEqual([0.6011037519201636, 0.44829055899754167, 0.8524657934904099]);
  });

  it('one quaternion product ([w, x, y, z]) for the motion and deformation engines', () => {
    expect(motionQMul).toBe(qMul);
    // i·j = k, j·i = −k
    expect(qMul([0, 1, 0, 0], [0, 0, 1, 0])).toEqual([0, 0, 0, 1]);
    expect(qMul([0, 0, 1, 0], [0, 1, 0, 0])).toEqual([0, 0, 0, -1]);
    expect(qMul([1, 2, 3, 4], [5, 6, 7, 8])).toEqual([-60, 12, 30, 24]);
  });

  it('one stableJson for identity hashes and artefact records', () => {
    expect(identityStableJson).toBe(stableJson);
    expect(stableJson({ b: 1, a: [{ d: 2, c: undefined }] })).toBe('{"a":[{"d":2}],"b":1}');
  });

  it('Rec. 709 luma per pixel', () => {
    expect(Array.from(lumaPlane({ width: 2, height: 1, data: new Uint8Array([255, 0, 0, 0, 0, 255]) }))).toEqual([Math.fround(0.2126 * 255), Math.fround(0.0722 * 255)]);
  });

  it('shot statistics keep each caller’s thumbnail size (benchmark 40×60, visual quality 32×48)', async () => {
    const file = path.join(dir, 'shot.png');
    const [w, h] = [20, 30];
    const data = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) data.set([200, 100, 50], i * 3);
    await writeRgbPng({ width: w, height: h, data }, file);
    const bench = await shotStats(file, 'a');
    expect(bench.thumbSize).toEqual([40, 60]);
    expect(bench.thumb).toHaveLength(40 * 60);
    const quality = await shotStats(file, 'a', [32, 48]);
    expect(quality.thumbSize).toEqual([32, 48]);
    expect(quality.thumb).toHaveLength(32 * 48);
    expect(quality.mean).toEqual([0.784, 0.392, 0.196]);
  });
});
