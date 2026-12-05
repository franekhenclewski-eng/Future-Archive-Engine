/** Cross-renderer parity metrics (src/engines/qc/parity.ts) on synthetic images with known answers. */
import { describe, expect, it } from 'vitest';
import { characterMask, compareRenders, fillHoles, largeComponents, regionLuminance, setLuminanceRatio, type RgbImage } from '../src/engines/qc/parity.js';

const W = 60;
const H = 100;

type Px = (x: number, y: number) => [number, number, number] | null;

/** Grey set with a floor; `fig` paints the character (null = set), `shadow` darkens the floor near the feet. */
function scene(fig?: Px, shadow = 0): RgbImage {
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let c: [number, number, number] = y > 80 ? [110, 110, 110] : [60, 60, 70];
      if (shadow && y > 84 && y < 92 && x > 12 && x < 48) c = c.map((v) => Math.round(v * (1 - shadow))) as typeof c;
      const f = fig?.(x, y);
      if (f) c = f;
      const i = (y * W + x) * 3;
      data.set(c, i);
    }
  return { width: W, height: H, data };
}

/** A figure 20 px wide from y0 to 88 with a head (top 10 px) of its own colour; stripes add surface detail. */
const figure =
  (body: [number, number, number], head: [number, number, number], opts: { x0?: number; y0?: number; stripes?: boolean; headDetail?: boolean } = {}): Px =>
  (x, y) => {
    const x0 = opts.x0 ?? 20;
    const y0 = opts.y0 ?? 10;
    if (x < x0 || x >= x0 + 20 || y < y0 || y > 88) return null;
    if (y < y0 + 10) return opts.headDetail && (x + y) % 2 ? [head[0] * 0.5, head[1] * 0.5, head[2] * 0.5] : head;
    if (opts.stripes && x % 3 === 0) return [body[0] * 0.6, body[1] * 0.6, body[2] * 0.6];
    return body;
  };

const plate = scene();
const ref = { frame: scene(figure([200, 200, 205], [180, 170, 160], { stripes: true, headDetail: true }), 0.4), plate };

describe('parity: masks', () => {
  it('finds the character as the difference to its plate', () => {
    const m = characterMask(ref.frame, plate);
    const n = m.reduce((a, b) => a + b, 0);
    expect(n).toBeGreaterThan(20 * 79 * 0.9);
    expect(n).toBeLessThan(20 * 79 * 1.1); // the shadow it casts is not part of the character
  });
});

describe('parity: mask clean-up', () => {
  const grid = (rows: string[]) => ({
    m: Uint8Array.from(
      rows
        .join('')
        .split('')
        .map((c) => (c === '#' ? 1 : 0)),
    ),
    w: rows[0].length,
    h: rows.length,
  });
  const show = (m: Uint8Array, w: number) =>
    [...m]
      .map((v) => (v ? '#' : '.'))
      .join('')
      .match(new RegExp(`.{${w}}`, 'g'));

  it('fills holes inside a silhouette but not open bays', () => {
    const g = grid(['......', '.####.', '.#..#.', '.####.', '.#..#.', '......']);
    expect(show(fillHoles(g.m, g.w, g.h), g.w)).toEqual(['......', '.####.', '.####.', '.####.', '.#..#.', '......']);
  });

  it('drops specks far smaller than the figure', () => {
    const rows = Array.from({ length: 30 }, (_, y) => Array.from({ length: 30 }, (_, x) => (x >= 5 && x < 20 && y >= 2 && y < 28 ? '#' : x === 27 && y === 5 ? '#' : '.')).join(''));
    const g = grid(rows);
    const kept = largeComponents(g.m, g.w);
    expect(kept.reduce((a, b) => a + b, 0)).toBe(15 * 26);
  });
});

describe('parity: compareRenders', () => {
  it('identical renders pass with ideal values', () => {
    const r = compareRenders(ref, ref);
    expect(r.failures).toEqual([]);
    expect(r.metrics.silhouetteIoU).toBe(1);
    expect(r.metrics.luminanceRatio).toBeCloseTo(1, 6);
    expect(r.metrics.colourDeltaE).toBeCloseTo(0, 6);
    expect(r.metrics.detailRatio).toBeCloseTo(1, 6);
    expect(r.metrics.shadowDelta).toBeCloseTo(0, 6);
  });

  it('a black helmet dome fails on the head, not on the body', () => {
    // achromatic black on a grey set: must stay part of the figure, not be taken for a shadow
    const cand = { frame: scene(figure([200, 200, 205], [12, 12, 14], { stripes: true }), 0.4), plate };
    const r = compareRenders(ref, cand);
    const failed = r.failures.map((f) => f.metric);
    expect(failed).toContain('headLuminanceRatio');
    expect(failed).not.toContain('silhouetteIoU');
    expect(r.metrics.silhouetteIoU).toBeGreaterThan(0.95);
    expect(r.metrics.headLuminanceRatio).toBeLessThan(0.3);
  });

  it('an opaque visor of the right brightness fails on head detail (the face behind it is not visible)', () => {
    const flat = { frame: scene(figure([200, 200, 205], [150, 142, 134], { stripes: true }), 0.4), plate };
    const r = compareRenders(ref, flat);
    expect(r.metrics.headLuminanceRatio).toBeGreaterThan(0.6);
    expect(r.failures.map((f) => f.metric)).toContain('headDetailRatio');
  });

  it('a hue shift at equal brightness fails on colour, not on luminance', () => {
    // a warm orange vs a cool blue-grey of similar luminance
    const warm = { frame: scene(figure([230, 160, 90], [180, 170, 160], { stripes: true, headDetail: true }), 0.4), plate };
    const cool = { frame: scene(figure([150, 175, 225], [180, 170, 160], { stripes: true, headDetail: true }), 0.4), plate };
    const r = compareRenders(warm, cool);
    expect(r.metrics.luminanceRatio).toBeGreaterThan(0.8);
    expect(r.metrics.luminanceRatio).toBeLessThan(1.25);
    expect(r.failures.map((f) => f.metric)).toContain('colourDeltaE');
  });

  it('a shifted pose fails on silhouette; a smooth surface fails on detail; a missing shadow fails on shadow', () => {
    const moved = compareRenders(ref, { frame: scene(figure([200, 200, 205], [180, 170, 160], { x0: 27, stripes: true, headDetail: true }), 0.4), plate });
    expect(moved.metrics.silhouetteIoU).toBeLessThan(0.85);
    const smooth = compareRenders(ref, { frame: scene(figure([200, 200, 205], [180, 170, 160], { headDetail: true }), 0.4), plate });
    expect(smooth.failures.map((f) => f.metric)).toContain('detailRatio');
    const noShadow = compareRenders(ref, { frame: scene(figure([200, 200, 205], [180, 170, 160], { stripes: true, headDetail: true }), 0), plate });
    expect(noShadow.failures.map((f) => f.metric)).toContain('shadowDelta');
  });

  it('refuses images without a character or of different sizes', () => {
    expect(() => compareRenders({ frame: plate, plate }, ref)).toThrow(/no character/);
    expect(() => compareRenders(ref, { frame: { width: 2, height: 2, data: new Uint8Array(12) }, plate })).toThrow(/sizes differ/);
  });
});

/** Matte of a figure: white where `fig` paints, black elsewhere. */
function matte(fig: Px): RgbImage {
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (fig(x, y)) data.fill(255, (y * W + x) * 3, (y * W + x) * 3 + 3);
  return { width: W, height: H, data };
}

describe('parity: matte silhouettes (object-ID masks)', () => {
  // a figure whose lower half is the colour of the wall behind it (a dark suit part in a dim set)
  const darkLegs =
    (x0 = 20): Px =>
    (x, y) => {
      const f = figure([200, 200, 205], [180, 170, 160], { x0 })(x, y);
      return f && y > 50 && y <= 80 ? [60, 60, 70] : f;
    };
  const full = (x0 = 20): Px => figure([200, 200, 205], [180, 170, 160], { x0 });
  const lit = { frame: scene(full()), plate, matte: matte(full()) };
  const dim = { frame: scene(darkLegs()), plate, matte: matte(full()) };

  it('measures the geometry where the plate difference loses dark parts, and says so', () => {
    const plateOnly = compareRenders({ frame: lit.frame, plate }, { frame: dim.frame, plate });
    expect(plateOnly.method).toBe('plate');
    expect(plateOnly.metrics.silhouetteIoU).toBeLessThan(0.85); // the false geometric failure
    const r = compareRenders(lit, dim);
    expect(r.method).toBe('matte');
    expect(r.metrics.silhouetteIoU).toBe(1);
    expect(r.diagnosis!.plateMask!.iou).toBeCloseTo(plateOnly.metrics.silhouetteIoU, 6);
    expect(r.diagnosis!.plateMask!.candidateRecall).toBeLessThan(0.7);
    expect(r.diagnosis!.plateMask!.referenceRecall).toBeGreaterThan(0.99);
    expect(r.diagnosis!.causes.map((c) => c.kind)).toContain('segmentation');
    expect(r.diagnosis!.causes.map((c) => c.kind)).not.toContain('geometry');
  });

  it('still fails a real shape difference, as geometry', () => {
    const moved = { frame: scene(full(27)), plate, matte: matte(full(27)) };
    const r = compareRenders(lit, moved);
    expect(r.metrics.silhouetteIoU).toBeLessThan(0.85);
    expect(r.failures.map((f) => f.metric)).toContain('silhouetteIoU');
    expect(r.diagnosis!.causes.map((c) => c.kind)).toContain('geometry');
  });

  it('uses the plate masks unless both sides have a matte', () => {
    expect(compareRenders(lit, { frame: dim.frame, plate }).method).toBe('plate');
    expect(() => compareRenders(lit, { ...dim, matte: { width: 2, height: 2, data: new Uint8Array(12) } })).toThrow(/sizes differ/);
  });
});

describe('parity: set luminance (lighting experiments)', () => {
  const fig = figure([200, 200, 205], [180, 170, 160]);
  /** the same scene with the set (not the figure) scaled by k in linear light */
  const relit = (k: number): RgbImage => {
    const img = scene(fig);
    const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    const enc = (l: number) => Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055));
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (fig(x, y)) continue;
        const i = (y * W + x) * 3;
        for (let c = 0; c < 3; c++) img.data[i + c] = enc(Math.min(1, lin(img.data[i + c]) * k));
      }
    return img;
  };

  it('measures how the room changes outside both figures, independent of the figure', () => {
    const m = matte(fig);
    const ref = { frame: scene(fig), plate, matte: m };
    expect(setLuminanceRatio(ref, { frame: relit(0.5), plate, matte: m })).toBeCloseTo(0.5, 1);
    expect(setLuminanceRatio(ref, { frame: relit(1), plate, matte: m })).toBeCloseTo(1, 6);
    expect(() => setLuminanceRatio({ frame: ref.frame, plate }, ref)).toThrow(/matte/);
  });

  it('gives each render its own figure and set luminance, so a ratio can be traced to the side that moved', () => {
    const m = matte(fig);
    const a = regionLuminance({ frame: scene(fig), plate, matte: m });
    const b = regionLuminance({ frame: relit(0.5), plate, matte: m });
    expect(a.figure).toBeGreaterThan(0);
    expect(b.figure).toBeCloseTo(a.figure, 9); // the figure's pixels are untouched
    expect(b.set / a.set).toBeCloseTo(0.5, 1);
    expect(() => regionLuminance({ frame: scene(fig), plate })).toThrow(/matte/);
  });
});
