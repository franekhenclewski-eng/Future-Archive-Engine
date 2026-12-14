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
import { THUMB as QUALITY_THUMB } from '../src/pipeline/visual-quality.js';

const SRC = path.join(import.meta.dirname, '..', 'src');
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
    // visual quality passes its own size on every call
    expect(QUALITY_THUMB).toEqual([32, 48]);
    const calls = fs.readFileSync(path.join(SRC, 'pipeline', 'visual-quality.ts'), 'utf8').match(/shotStats\([^;]*/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c).toMatch(/, THUMB\)/);
    const quality = await shotStats(file, 'a', QUALITY_THUMB);
    expect(quality.thumbSize).toEqual([32, 48]);
    expect(quality.thumb).toHaveLength(32 * 48);
    expect(quality.mean).toEqual([0.784, 0.392, 0.196]);
  });

  it('no private copy comes back: each merged helper is defined once', () => {
    // under src/ (the stand-alone audit scripts and test fixtures keep their own copies):
    // a definition in any form, a function or a const/let/var holding one
    const DEF = String.raw`(?:function\s+|(?:const|let|var)\s+)`;
    const files = (dir: string, ext: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name), ext) : e.name.endsWith(ext) ? [path.join(dir, e.name)] : []));
    const ts = files(SRC, '.ts').map((f) => [path.relative(SRC, f), fs.readFileSync(f, 'utf8')] as const);
    const py = files(SRC, '.py').map((f) => [path.relative(SRC, f), fs.readFileSync(f, 'utf8')] as const);
    const where = (src: ReadonlyArray<readonly [string, string]>, re: RegExp) => src.filter(([, text]) => re.test(text)).map(([f]) => f.split(path.sep).join('/'));
    expect(where(ts, /0x6d2b_?79f5|\b1831565813\b/i)).toEqual(['core/math.ts']);
    expect(where(ts, new RegExp(`${DEF}(qMul|mulQ)\\b`))).toEqual(['core/math.ts']);
    expect(where(ts, new RegExp(`${DEF}stableJson\\b`))).toEqual(['core/generation/artifact.ts']);
    expect(where(ts, new RegExp(`${DEF}(shotStats|thumbStats)\\b`))).toEqual(['pipeline/visual-benchmark.ts']);
    expect(where(ts, new RegExp(`${DEF}lumaPlane\\b`))).toEqual(['engines/qc/temporal.ts']);
    expect(where(ts, new RegExp(`${DEF}frameToWorld\\b`))).toEqual(['engines/character-detail/hair/collision.ts']);
    expect(where(ts, new RegExp(`${DEF}faceNormals\\s*(?:=\\s*)?\\(X: ArrayLike<number>, tris: Int32Array, unit: boolean\\)`))).toEqual(['engines/deformation/correctives/contact2.ts']);
    // the fold reference and fold cosine of skin-contact 2.x and 4.x: contact 4's cosOf delegates to contact 2's faceCos
    expect(where(ts, new RegExp(`${DEF}expectedFaceNormals\\s*(?:=\\s*)?\\(bindNormals: ArrayLike<number>, tris: Int32Array, rotations: ArrayLike<number>\\)`))).toEqual([
      'engines/deformation/correctives/contact2.ts',
    ]);
    expect(where(ts, new RegExp(`${DEF}faceCos\\s*(?:=\\s*)?\\(P: ArrayLike<number>, tris: Int32Array, expected: ArrayLike<number>, t: number\\)`))).toEqual([
      'engines/deformation/correctives/contact2.ts',
    ]);
    expect(where(ts, /nx \* expected\[t \* 3\] \+ ny \* expected\[t \* 3 \+ 1\] \+ nz \* expected\[t \* 3 \+ 2\]|expected\[t \* 3\] = ex \/ l/)).toEqual([
      'engines/deformation/correctives/contact2.ts',
    ]);
    for (const [f, re] of [
      ['engines/qc/shot-qc.ts', new RegExp(`${DEF}luma\\b`)],
      ['engines/character-detail/secondary.ts', new RegExp(`${DEF}toWorld\\b`)],
      ['engines/deformation/correctives/contact4.ts', new RegExp(`${DEF}(faceNormals|faceCos|expectedFaceNormals)\\b`)],
    ] as const)
      expect(re.test(ts.find(([p]) => p.split(path.sep).join('/') === f)![1]), f).toBe(false);
    // world-space bounds of posed meshes (staging.py), used by the visual benchmark and the storyboard frames
    expect(where(py, /def (bounds|character_bounds)\(meshes\)/)).toEqual(['engines/character/generation/blender/staging.py']);
    // per-vertex skin labels (vertex_labels.py), used by appearance_gen.py (character) and head_export.py (character-detail)
    expect(where(py, /def dominant_labels\(/)).toEqual(['engines/character/generation/blender/vertex_labels.py']);
  });
});
