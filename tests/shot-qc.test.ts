import { describe, expect, it } from 'vitest';
import { analyseShot, fireflies, sharpestTile, silhouetteContrast, type ImageLike } from '../src/engines/qc/index.js';

const W = 96;
const H = 160;

function img(fn: (x: number, y: number) => [number, number, number]): ImageLike {
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      data.set(
        fn(x, y).map((v) => Math.max(0, Math.min(255, Math.round(v)))),
        (y * W + x) * 3,
      );
  return { width: W, height: H, data };
}

/** deterministic noise in [-1, 1] */
const rnd = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
};

/** A clean, moving scene: a smooth gradient with a sharp-edged box that slides one pixel per frame. */
const scene = (t: number, gain = 1): ImageLike =>
  img((x, y) => {
    const box = x >= 20 + t && x < 50 + t && y >= 60 && y < 110;
    const v = (box ? 190 : 40 + (y / H) * 80) * gain;
    return [v, v * 0.98, v * 1.02];
  });
const seq = (n: number, f: (t: number) => ImageLike = scene) => Array.from({ length: n }, (_v, t) => f(t));
const lumaOf = (i: ImageLike) => Float32Array.from({ length: W * H }, (_v, k) => i.data[k * 3]);
const checks = (r: ReturnType<typeof analyseShot>) => r.findings.map((f) => `${f.check}:${f.class}`);

describe('shot QC detectors', () => {
  it('a clean moving shot has no finding', () => {
    const r = analyseShot(seq(8));
    expect(checks(r)).toEqual([]);
    expect(r.humanReview).toBe(true); // the non-automated checks always need a look
  });

  it('blank frames are hard failures, unless inside an intended flash/fade window', () => {
    const frames = seq(6);
    frames[3] = img(() => [0, 0, 0]);
    expect(checks(analyseShot(frames))).toContain('blank-frame:hard-failure');
    expect(checks(analyseShot(frames, { intentional: [[2, 4]] }))).toContain('blank-frame:intentional');
    expect(checks(analyseShot(frames, { intentional: [[2, 4]] }))).not.toContain('blank-frame:hard-failure');
  });

  it('a single corrupt frame between agreeing neighbours is a hard failure', () => {
    const frames = seq(6, () => scene(0));
    const n = rnd(7);
    frames[2] = img(() => [128 + 120 * n(), 128 + 120 * n(), 128 + 120 * n()]);
    expect(checks(analyseShot(frames))).toContain('corrupt-frame:hard-failure');
  });

  it('a duplicated frame in a moving shot is an anomaly', () => {
    const frames = seq(8, (t) => scene(t * 3));
    frames[4] = frames[3];
    const r = analyseShot(frames);
    expect(r.findings.find((f) => f.check === 'duplicated-frame')).toMatchObject({ class: 'anomaly', frame: 3, lastFrame: 4 });
  });

  it('a brightness jump is an anomaly, and intentional inside a flash window', () => {
    const frames = seq(6, (t) => scene(t, t === 3 ? 1.6 : 1));
    expect(checks(analyseShot(frames))).toContain('exposure-jump:anomaly');
    expect(checks(analyseShot(frames, { intentional: [[3, 3]] }))).not.toContain('exposure-jump:anomaly');
  });

  it('noise that changes every frame in smooth regions is shimmer; the same noise frozen is not', () => {
    const noisy = (seed: number) => {
      const n = rnd(seed);
      return img((_x, y) => {
        const v = 60 + (y / H) * 60 + 2.5 * n();
        return [v, v, v];
      });
    };
    const r = analyseShot(seq(6, (t) => noisy(100 + t)));
    expect(checks(r)).toContain('shimmer:anomaly');
    expect(r.metrics.shimmer.max).toBeGreaterThan(1.5);
    expect(checks(analyseShot(seq(6, () => noisy(5))))).not.toContain('shimmer:anomaly');
  });

  it('isolated fireflies are counted; a wide highlight is not a firefly', () => {
    const dark = (fly: boolean) =>
      img((x, y) => {
        const v = fly && x % 12 === 5 && y % 12 === 5 ? 255 : 30;
        return [v, v, v];
      });
    const f = fireflies(
      Float32Array.from({ length: W * H }, (_v, i) => dark(true).data[i * 3]),
      W,
      H,
    );
    expect(f.count).toBe(Math.ceil((W - 6) / 12) * Math.ceil((H - 6) / 12));
    expect(checks(analyseShot(seq(3, () => dark(true))))).toContain('fireflies:anomaly');
    const glint = img((x, y) => (x >= 40 && x < 44 && y >= 40 && y < 44 ? [255, 255, 255] : [30, 30, 30]));
    expect(
      fireflies(
        Float32Array.from({ length: W * H }, (_v, i) => glint.data[i * 3]),
        W,
        H,
      ).count,
    ).toBe(0);
  });

  it('a frame with nothing sharp is a potential focus issue for a person to review', () => {
    const soft = () =>
      img((x, y) => {
        const v = 60 + 40 * Math.sin(x / 15) + 30 * Math.cos(y / 20);
        return [v, v, v];
      });
    const r = analyseShot(seq(3, soft), { dof: true });
    expect(r.findings.find((f) => f.check === 'focus')).toMatchObject({ class: 'artistic', humanReview: true });
    expect(
      sharpestTile(
        Float32Array.from({ length: W * H }, (_v, i) => scene(0).data[i * 3]),
        W,
        H,
      ).value,
    ).toBeGreaterThan(100);
  });

  it('a dark low-key shot with a highlight is intentional; the same frame without intent is underexposed', () => {
    const low = () => img((x, y) => (x > 30 && x < 60 && y > 40 && y < 70 ? [230, 230, 230] : [2 + (y % 3), 2, 2]));
    expect(checks(analyseShot(seq(3, low), { intent: 'low-key' }))).toContain('exposure-low-key:intentional');
    const plain = () => img((_x, y) => [5 + (y % 4), 5, 5]);
    expect(checks(analyseShot(seq(3, plain)))).toEqual(expect.arrayContaining([expect.stringMatching(/^exposure-(dark|crushed|black):(anomaly|hard-failure)$/)]));
  });

  it('pure magenta (missing texture) is a hard failure', () => {
    const frames = seq(3);
    frames[1] = img((x, y) => (x < 40 && y < 40 ? [255, 0, 255] : [100, 100, 100]));
    expect(checks(analyseShot(frames))).toContain('missing-texture:hard-failure');
  });

  it('a region that flashes for one frame while its surroundings stay still is popping, with the region located', () => {
    const frames = seq(6, () => scene(0));
    const still = scene(0);
    frames[3] = img((x, y) => {
      const base = still.data[(y * W + x) * 3];
      const v = x >= 72 && y >= 120 ? base + 60 : base;
      return [v, v, v];
    });
    const p = analyseShot(frames).findings.find((f) => f.check === 'popping');
    expect(p).toMatchObject({ class: 'anomaly', humanReview: true });
    expect(p!.region!.x).toBeGreaterThanOrEqual(0.7);
    expect(p!.region!.y).toBeGreaterThanOrEqual(0.7);
  });

  it('a small object swinging through a region (entering and leaving its neighbours) is motion, not popping', () => {
    const still = scene(0);
    const at = (t: number) =>
      img((x, y) => {
        const fx = 30 + t * 9; // a bright 8×8 block moving 9 px per frame
        const v = x >= fx && x < fx + 8 && y >= 130 && y < 138 ? 240 : still.data[(y * W + x) * 3];
        return [v, v, v];
      });
    expect(checks(analyseShot(seq(6, at)))).not.toContain('popping:anomaly');
  });

  it('a colour shift between frames is an anomaly', () => {
    const frames = seq(5, (t) => img((_x, y) => (t >= 3 ? [90 + y / 4, 70, 50] : [70, 70 + y / 4, 90])));
    expect(checks(analyseShot(frames))).toContain('colour-shift:anomaly');
  });

  it('silhouette contrast from a matte: a figure that matches its background does not separate', () => {
    const matte = new Uint8Array(W * H);
    for (let y = 40; y < 120; y++) for (let x = 30; x < 66; x++) matte[y * W + x] = 255;
    const flat = img(() => [80, 80, 80]);
    const L = lumaOf;
    expect(silhouetteContrast(L(flat), matte, W, H)).toBe(0);
    const lit = img((x, y) => (matte[y * W + x] ? [200, 200, 200] : [40, 40, 40]));
    expect(silhouetteContrast(L(lit), matte, W, H)).toBeCloseTo(160 / 240, 2);
    const r = analyseShot(
      seq(2, () => img((x, y) => (matte[y * W + x] ? [82, 82, 82] : [78 + (x % 2) * 60, 78, 78]))),
      { matte },
    );
    expect(r.metrics.silhouette).not.toBeUndefined();
  });

  it('a dense atmosphere makes low contrast intentional', () => {
    const haze = () => img((_x, y) => [120 + y / 40, 120 + y / 40, 122]);
    expect(checks(analyseShot(seq(3, haze)))).toContain('exposure-flat:anomaly');
    expect(checks(analyseShot(seq(3, haze), { denseAtmosphere: true }))).toContain('exposure-flat:intentional');
  });
});
