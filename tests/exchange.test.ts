import { describe, expect, it } from 'vitest';
import { crossVerdicts, exchangeVerdicts, formatVerdicts, threeVerdicts, type FormatResult } from '../src/engines/character/system/exchange.js';
import { nearestMap } from '../src/pipeline/exchange.js';

const SRC = { vertices: 13380, bones: 163, shapeKeys: 1, verticesOver4Influences: 1859, maxInfluences: 9 };
const zero = { p99: 0, max: 0 };
const status = (v: ReturnType<typeof formatVerdicts>, aspect: string) => v.find((x) => x.aspect === aspect)?.status;

// measured on bench-03 with Blender 5.0.1 (docs/character-system/COMPATIBILITY_MATRIX.md)
const fbx: FormatResult = {
  format: 'fbx',
  ok: true,
  vertices: 13380,
  bones: 163,
  shapeKeys: 1,
  actions: 2,
  materials: 1,
  textureLoaded: true,
  restErrorMm: { p99: 0.001, max: 0.001 },
  posedErrorMm: { p99: 4.961, max: 11.673 },
  posedErrorMmMatchedSettings: { p99: 0.003, max: 0.003 },
  importedPreserveVolume: false,
  shapeKeyValueAtPose: 1,
  weightDiff: zero,
  uvError: zero,
};

describe('exchange verdicts', () => {
  it('FBX: everything carried; dual-quaternion skinning must be restored on import', () => {
    const v = formatVerdicts('fbx', fbx, SRC);
    expect(status(v, 'geometry')).toBe('VERIFIED');
    expect(status(v, 'rig')).toBe('VERIFIED');
    expect(status(v, 'skinning')).toBe('VERIFIED WITH LIMITATIONS');
    expect(v.find((x) => x.aspect === 'skinning')!.evidence).toMatch(/preserve volume/);
    expect(status(v, 'shape-keys')).toBe('VERIFIED');
    expect(status(v, 'material')).toBe('VERIFIED');
  });

  it('GLB: weights limited to four influences, the shape-key animation not bound in Blender', () => {
    const glb = { ...fbx, format: 'glb', vertices: 14517, weightDiff: { p99: 0.083, max: 0.146 }, posedErrorMmMatchedSettings: { p99: 1.086, max: 12.737 }, shapeKeyValueAtPose: 0 };
    const v = formatVerdicts('glb', glb, SRC);
    expect(v.find((x) => x.aspect === 'geometry')!.evidence).toMatch(/split at UV seams/);
    expect(status(v, 'rig')).toBe('VERIFIED WITH LIMITATIONS');
    expect(v.find((x) => x.aspect === 'rig')!.evidence).toMatch(/more than 4 influences/);
    expect(status(v, 'skinning')).toBe('VERIFIED WITH LIMITATIONS');
    expect(status(v, 'shape-keys')).toBe('VERIFIED WITH LIMITATIONS');
  });

  it('OBJ is a static mesh; Alembic is an exact baked cache without rig or materials', () => {
    const obj = formatVerdicts(
      'obj',
      { format: 'obj', ok: true, vertices: 13380, bones: 0, shapeKeys: 0, actions: 0, materials: 1, textureLoaded: true, restErrorMm: zero, static: true, uvError: zero },
      SRC,
    );
    expect(['rig', 'skinning', 'shape-keys', 'animation'].map((a) => status(obj, a))).toEqual(['INCOMPATIBLE', 'INCOMPATIBLE', 'INCOMPATIBLE', 'INCOMPATIBLE']);
    expect(status(obj, 'material')).toBe('VERIFIED');
    const abc = formatVerdicts(
      'abc',
      { format: 'abc', ok: true, vertices: 13380, bones: 0, shapeKeys: 0, actions: 0, materials: 0, textureLoaded: false, restErrorMm: zero, posedErrorMm: zero, uvError: zero },
      SRC,
    );
    expect(status(abc, 'skinning')).toBe('VERIFIED WITH LIMITATIONS');
    expect(status(abc, 'animation')).toBe('VERIFIED WITH LIMITATIONS');
    expect(status(abc, 'material')).toBe('ADAPTER REQUIRED');
  });

  it('a failed round trip is not verified, never silently passed', () => {
    expect(formatVerdicts('usd', { format: 'usd', ok: false, error: 'RuntimeError: x' }, SRC)).toEqual([
      { subject: 'usd', aspect: 'import', status: 'NOT VERIFIED', evidence: 'round trip failed: RuntimeError: x' },
    ]);
  });

  it('cross-version: a format’s own loss is not a version problem; a newer .blend in an older Blender is a limitation', () => {
    const same = { glb: { ...fbx, posedErrorMmMatchedSettings: { p99: 1.086, max: 12.737 } } };
    const v = crossVerdicts(
      {
        exportedBy: '5.0.1',
        importedBy: '4.5.17',
        results: {
          glb: { ...fbx, exportedBy: '5.0.1', restErrorMm: { p99: 0.008, max: 0.009 }, posedErrorMmMatchedSettings: { p99: 1.084, max: 12.737 } },
          blend: { ...fbx, format: 'blend', exportedBy: '5.0.1', restErrorMm: { p99: 0.008, max: 0.008 }, posedErrorMmMatchedSettings: { p99: 0.008, max: 0.008 } },
          usd: { ...fbx, format: 'usd', exportedBy: '5.0.1', restErrorMm: { p99: 1, max: 3 } },
        },
      },
      same,
    );
    expect(v.map((x) => x.status)).toEqual(['VERIFIED', 'VERIFIED WITH LIMITATIONS', 'VERIFIED WITH LIMITATIONS']);
  });

  it('Three.js: linear skinning with four influences is reported against both Blender poses', () => {
    const v = threeVerdicts(
      {
        glbFrom: '5.0.1',
        three: '0.187.0',
        skinned: true,
        bones: 163,
        morphTargets: 1,
        clips: 2,
        texture: true,
        maxInfluences: 4,
        restErrorMm: { p99: 0.008, max: 0.009 },
        posedErrorMm: { p99: 4.96, max: 12.736 },
        posedErrorMmLinear: { p99: 1.081, max: 12.554 },
      },
      SRC,
    );
    expect(v.find((x) => x.aspect === 'skinning')).toMatchObject({ status: 'VERIFIED WITH LIMITATIONS' });
    expect(v.find((x) => x.aspect === 'skinning')!.evidence).toMatch(/dual-quaternion pose p99 4.96/);
    expect(exchangeVerdicts({ '5.0.1': { blender: '5.0.1', source: SRC, results: { fbx } } }, {}).length).toBe(7);
  });

  it('nearest-vertex map finds duplicates made by seam splits', () => {
    const src = [
      [0, 0, 0],
      [0.5, 0, 0],
      [0, 1.2, 0.3],
    ];
    const { map, dist } = nearestMap(src, [0.5, 0, 0, 0, 0, 0, 0.5, 0, 0.000004, 0, 1.2, 0.3]);
    expect(map).toEqual([1, 0, 1, 2]);
    expect(Math.max(...dist)).toBeLessThan(1e-5);
  });

  it('finds the nearest source when a farther one lies in the first ring (review of PR #1)', () => {
    // probe at x = 0.0099 (cell 0): a source at −0.0099 (cell −1, 19.8 mm) is in the first ring, a nearer one at
    // 0.0200 (cell 2, 10.1 mm) only in the second
    const { map, dist } = nearestMap(
      [
        [-0.0099, 0, 0],
        [0.02, 0, 0],
      ],
      [0.0099, 0, 0],
    );
    expect(map).toEqual([1]);
    expect(dist[0]).toBeCloseTo(0.0101, 12);
  });

  it('finds the nearest source beyond the widest grid cube, or with nothing inside it (fifth automated review)', () => {
    // the widest cube reaches 32 cells (0.32 m) round the probe's cell: a source in its corner (0.55 m) is a candidate,
    // a nearer one at 0.40 m along x lies outside it
    const corner = nearestMap(
      [
        [0.325, 0.325, 0.325],
        [0.4, 0, 0],
      ],
      [0.005, 0, 0],
    );
    expect(corner.map).toEqual([1]);
    expect(corner.dist[0]).toBeCloseTo(0.395, 12);
    // nothing within the cube: the nearest source is still found, not −1
    const far = nearestMap([[2, 0, 0]], [0, 0, 0]);
    expect(far.map).toEqual([0]);
    expect(far.dist[0]).toBe(2);
  });
});

describe('render verdicts', () => {
  it('same silhouette and colour is verified; a lost material is caught by colour; a static mesh renders its rest pose', () => {
    const render = (iou: number, col: number) => ({ CYCLES: { silhouetteIoU: iou, coverage: 0.23, meanColourDiff: col, seconds: 0.3 }, BLENDER_EEVEE: { error: 'EGL missing' } });
    const ok = formatVerdicts('fbx', { ...fbx, render: render(0.993, 0.0004) }, SRC);
    expect(status(ok, 'render-cycles')).toBe('VERIFIED');
    expect(status(ok, 'render-eevee')).toBe('NOT VERIFIED');
    const grey = formatVerdicts('abc', { ...fbx, render: render(0.993, 0.21) }, SRC);
    expect(status(grey, 'render-cycles')).toBe('ADAPTER REQUIRED');
    const still = formatVerdicts('obj', { ...fbx, static: true, render: render(0.51, 0.01) }, SRC);
    expect(status(still, 'render-cycles')).toBe('VERIFIED WITH LIMITATIONS');
  });
});
