import { describe, expect, it } from 'vitest';
import { analyseShot, areaResize, gradeNoiseFloor, withFloor, type ImageLike } from '../src/engines/qc/index.js';
import { gradeImage, LEGACY_GRADE } from '../src/core/look/grade.js';
import { grade as houseGrade, shotQc } from '../src/core/style.js';

// a render 1.5× the analysis size, like a preview (540 wide) analysed at 360
const RW = 144;
const RH = 240;
const W = 96;
const H = 160;

/** A flat mid-grey frame through the house grade's film grain only, plus optional extra noise, scaled down. */
function grained(frame: number, extra = 0): ImageLike {
  const grey = new Uint8Array(RW * RH * 3);
  for (let i = 0; i < grey.length; i++) grey[i] = 115;
  const neutral = {
    ...LEGACY_GRADE,
    saturation: 1,
    contrast: 1,
    shadowTint: [1, 1, 1] as [number, number, number],
    highlightTint: [1, 1, 1] as [number, number, number],
    vignette: 0,
    chromaticAberration: 0,
    distortion: 0,
  };
  const rgb = gradeImage(grey, RW, RH, frame, { ...neutral, grain: houseGrade.grain });
  let s = (frame + 1) * 7919;
  const L = new Float32Array(RW * RH);
  for (let i = 0; i < L.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    L[i] = rgb[i * 3] + extra * ((s / 2 ** 32) * 2 - 1);
  }
  const small = areaResize(L, RW, RH, W, H);
  const data = new Uint8Array(W * H * 3);
  for (let i = 0; i < small.length; i++) data.fill(Math.max(0, Math.min(255, Math.round(small[i]))), i * 3, i * 3 + 3);
  return { width: W, height: H, data };
}
const checks = (r: ReturnType<typeof analyseShot>) => r.findings.map((f) => `${f.check}:${f.class}`);

describe('shot QC: the grade grain is a noise floor, not a defect', () => {
  it('areaResize averages boxes, including fractional ones', () => {
    const L = Float32Array.from([0, 3, 6, 9, 12, 15]); // 3 × 2
    expect(Array.from(areaResize(L, 3, 2, 1, 1))).toEqual([7.5]);
    const half = areaResize(Float32Array.from([0, 3, 6]), 3, 1, 2, 1); // boxes of 1.5 px
    expect(half[0]).toBeCloseTo(1, 6);
    expect(half[1]).toBeCloseTo(5, 6);
  });

  it('no grain, no floor; the floor grows with the grain and shrinks as the render is scaled down more', () => {
    expect(gradeNoiseFloor(0, { width: RW, height: RH }, { width: W, height: H })).toEqual({ shimmer: 0, grain: 0 });
    const a = gradeNoiseFloor(houseGrade.grain, { width: RW, height: RH }, { width: W, height: H });
    const b = gradeNoiseFloor(houseGrade.grain / 2, { width: RW, height: RH }, { width: W, height: H });
    const c = gradeNoiseFloor(houseGrade.grain, { width: RW * 2, height: RH * 2 }, { width: W, height: H });
    expect(a.shimmer).toBeGreaterThan(b.shimmer);
    expect(a.grain).toBeGreaterThan(b.grain);
    expect(c.grain).toBeLessThan(a.grain);
    expect(withFloor(1.5, 0)).toBe(1.5);
    expect(withFloor(3, 4)).toBe(5);
  });

  it('the house grain alone exceeds the bare limits; with its floor it passes', () => {
    const frames = [0, 1, 2, 3].map((t) => grained(t));
    const floor = gradeNoiseFloor(houseGrade.grain, { width: RW, height: RH }, { width: W, height: H });
    // the premise: without the floor, the intended grain reads as shimmer (this is what ARCHIVE previews showed)
    expect(floor.shimmer).toBeGreaterThan(shotQc.maxShimmer);
    expect(checks(analyseShot(frames))).toContain('shimmer:anomaly');
    const r = analyseShot(frames, { noiseFloor: floor });
    expect(checks(r).filter((c) => c.startsWith('shimmer') || c.startsWith('grain'))).toEqual([]);
  });

  it('noise on top of the grain is still caught', () => {
    const frames = [0, 1, 2, 3].map((t) => grained(t, 12));
    const floor = gradeNoiseFloor(houseGrade.grain, { width: RW, height: RH }, { width: W, height: H });
    const r = analyseShot(frames, { noiseFloor: floor });
    expect(checks(r)).toContain('shimmer:anomaly');
    const f = r.findings.find((x) => x.check === 'shimmer')!;
    expect(f.limit).toBe(withFloor(shotQc.maxShimmer, floor.shimmer));
    expect(f.explanation).toMatch(/film grain/);
  });

  it('isolated bright pixels in a rasterised (Three.js) shot are content to review, not sampling fireflies', () => {
    const stars = (): ImageLike => {
      const data = new Uint8Array(W * H * 3).fill(20);
      for (let y = 5; y < H; y += 12) for (let x = 5; x < W; x += 12) data.fill(255, (y * W + x) * 3, (y * W + x) * 3 + 3);
      return { width: W, height: H, data };
    };
    const frames = [stars(), stars(), stars()];
    expect(checks(analyseShot(frames))).toContain('fireflies:anomaly');
    expect(checks(analyseShot(frames, { renderer: 'cycles' }))).toContain('fireflies:anomaly');
    const r = analyseShot(frames, { renderer: 'threejs' });
    expect(checks(r)).toContain('fireflies:artistic');
    expect(r.findings.find((f) => f.check === 'fireflies')!.humanReview).toBe(true);
  });
});
