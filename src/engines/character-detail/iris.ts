/**
 * Iris colour of an eye texture (Stage III Part V, §5 and §9; docs/character-detail/VISUAL_VALIDATION.md;
 * global stage 4).
 *
 * Why this exists: the close-up renders of e2e-01 show red irises under a warm key light. The cause is the texture
 * the appearance catalogue maps to the eye colour `brown` (MakeHuman `brown_eye.png`): its iris is a saturated red
 * (hue about 9°, saturation about 0.9), not a brown. Nothing in the pipeline compared a declared eye colour with the
 * pixels that render it. This module measures the iris of an eye texture and checks it against a range for the
 * declared colour.
 *
 * Measuring (pure, on 8-bit sRGB code values as `readRgb` returns them):
 *  - the pupil of each eye is found inside a search window (a fraction of the texture size; the default windows are
 *    the MakeHuman eye texture layout: two eyes on the diagonal), as the centroid of the darkest pixels;
 *  - the iris is sampled on rings between `inner` and `outer` (fractions of the texture width) around the pupil;
 *  - the mean sRGB code value of the samples is converted to HSV (hue in degrees, saturation and value 0–1).
 *
 * The ranges are PROVISIONAL: chosen from common descriptions of iris colours (brown irises are orange-brown, hue
 * about 15–45°, not red), not calibrated against a measured population. A FAIL says the texture does not look like
 * the declared colour by these ranges; it does not say how a real iris of that name measures.
 */
import type { RgbImage } from '../../lib/media/image.js';
import type { CheckStatus } from './contracts.js';

export const IRIS_VERSION = '1.0.0';

/** A search window for one pupil, in fractions of the texture width (cx, r) and height (cy). */
export interface IrisWindow {
  cx: number;
  cy: number;
  r: number;
}

/** The MakeHuman eye textures (`eyes/materials/*_eye.png`): two eyes on the diagonal of a square texture. */
export const MAKEHUMAN_EYE_WINDOWS: readonly IrisWindow[] = [
  { cx: 0.705, cy: 0.29, r: 0.08 },
  { cx: 0.29, cy: 0.705, r: 0.08 },
];

export interface IrisRings {
  /** inner and outer sampling radius, fractions of the texture width */
  inner: number;
  outer: number;
}

/** Between the pupil edge and the limbus of the MakeHuman textures (measured on the four catalogue textures). */
export const MAKEHUMAN_IRIS_RINGS: IrisRings = { inner: 0.045, outer: 0.09 };

export interface Hsv {
  hueDeg: number;
  saturation: number;
  value: number;
}

export interface IrisSample extends Hsv {
  /** pupil centroid in pixels */
  pupil: [number, number];
  /** mean sRGB code value of the iris samples, 0–255 */
  meanSrgb: [number, number, number];
  samples: number;
}

export interface IrisMeasurement {
  version: string;
  width: number;
  height: number;
  eyes: IrisSample[];
  /** mean over the eyes */
  mean: IrisSample;
}

const lum = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export function rgbToHsv(r: number, g: number, b: number): Hsv {
  const R = r / 255;
  const G = g / 255;
  const B = b / 255;
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { hueDeg: h, saturation: max > 0 ? d / max : 0, value: max };
}

function pixel(img: RgbImage, x: number, y: number): [number, number, number] {
  const xi = Math.min(img.width - 1, Math.max(0, Math.round(x)));
  const yi = Math.min(img.height - 1, Math.max(0, Math.round(y)));
  const o = 3 * (yi * img.width + xi);
  return [img.data[o], img.data[o + 1], img.data[o + 2]];
}

/** The pupil inside a window: centroid of the pixels within 10% (of the window's luminance span) of the darkest. */
export function findPupil(img: RgbImage, w: IrisWindow): [number, number] {
  const cx = w.cx * img.width;
  const cy = w.cy * img.height;
  const r = w.r * img.width;
  const pts: Array<[number, number, number]> = [];
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height || (x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      pts.push([x, y, lum(...pixel(img, x, y))]);
    }
  }
  if (!pts.length) throw new Error('iris: the pupil window is outside the image');
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    lo = Math.min(lo, p[2]);
    hi = Math.max(hi, p[2]);
  }
  const cut = lo + 0.1 * (hi - lo);
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const p of pts) {
    if (p[2] > cut) continue;
    sx += p[0];
    sy += p[1];
    n++;
  }
  return [sx / n, sy / n];
}

/** Mean colour on rings around a centre (24 angles, rings every pixel between inner and outer radius). */
export function ringMean(img: RgbImage, centre: readonly [number, number], rings: IrisRings): { mean: [number, number, number]; samples: number } {
  const r0 = rings.inner * img.width;
  const r1 = rings.outer * img.width;
  const sum = [0, 0, 0];
  let n = 0;
  for (let r = r0; r <= r1; r += Math.max(1, (r1 - r0) / 12)) {
    for (let k = 0; k < 24; k++) {
      const a = (2 * Math.PI * k) / 24;
      const c = pixel(img, centre[0] + r * Math.cos(a), centre[1] + r * Math.sin(a));
      sum[0] += c[0];
      sum[1] += c[1];
      sum[2] += c[2];
      n++;
    }
  }
  return { mean: [sum[0] / n, sum[1] / n, sum[2] / n], samples: n };
}

const round = (x: number, d = 3): number => Math.round(x * 10 ** d) / 10 ** d;

function sample(pupil: [number, number], mean: [number, number, number], samples: number): IrisSample {
  const hsv = rgbToHsv(...mean);
  return {
    pupil: [round(pupil[0], 1), round(pupil[1], 1)],
    meanSrgb: [round(mean[0], 1), round(mean[1], 1), round(mean[2], 1)],
    samples,
    hueDeg: round(hsv.hueDeg, 1),
    saturation: round(hsv.saturation),
    value: round(hsv.value),
  };
}

export function measureIris(img: RgbImage, windows: readonly IrisWindow[] = MAKEHUMAN_EYE_WINDOWS, rings: IrisRings = MAKEHUMAN_IRIS_RINGS): IrisMeasurement {
  if (img.data.length !== img.width * img.height * 3) throw new Error('iris: the image is not 8-bit RGB');
  const eyes = windows.map((w) => {
    const p = findPupil(img, w);
    const m = ringMean(img, p, rings);
    return sample(p, m.mean, m.samples);
  });
  const mean: [number, number, number] = [0, 1, 2].map((i) => eyes.reduce((s, e) => s + e.meanSrgb[i], 0) / eyes.length) as [number, number, number];
  const pupil: [number, number] = [eyes.reduce((s, e) => s + e.pupil[0], 0) / eyes.length, eyes.reduce((s, e) => s + e.pupil[1], 0) / eyes.length];
  return {
    version: IRIS_VERSION,
    width: img.width,
    height: img.height,
    eyes,
    mean: sample(
      pupil,
      mean,
      eyes.reduce((s, e) => s + e.samples, 0),
    ),
  };
}

export interface IrisRange {
  /** hue interval in degrees (lo may be greater than hi to wrap through 0) */
  hue: [number, number];
  /** saturation interval 0–1 */
  saturation: [number, number];
}

/**
 * Provisional ranges per catalogue eye colour (keys = character system `appearance.EYES`; the test checks they
 * match). Wide on purpose: they separate a red from a brown, a blue from a green, nothing finer.
 */
export const IRIS_RANGES: Readonly<Record<string, IrisRange>> = {
  brown: { hue: [15, 45], saturation: [0.3, 0.85] },
  brownlight: { hue: [20, 50], saturation: [0.3, 0.8] },
  blue: { hue: [180, 240], saturation: [0.15, 0.8] },
  green: { hue: [70, 160], saturation: [0.15, 0.8] },
};

const inHue = (h: number, [lo, hi]: [number, number]): boolean => (lo <= hi ? h >= lo && h <= hi : h >= lo || h <= hi);

export interface IrisCheck {
  id: string;
  colour: string;
  status: CheckStatus;
  hueDeg: number;
  saturation: number;
  detail: string;
}

/** PASS when the measured mean iris is inside the provisional range of the declared colour, FAIL otherwise. */
export function checkIris(colour: string, m: IrisMeasurement): IrisCheck {
  const range = IRIS_RANGES[colour];
  if (!range) throw new Error(`iris: no range for eye colour '${colour}' (known: ${Object.keys(IRIS_RANGES).join(', ')})`);
  const { hueDeg, saturation } = m.mean;
  const hueOk = inHue(hueDeg, range.hue);
  const satOk = saturation >= range.saturation[0] && saturation <= range.saturation[1];
  const status: CheckStatus = hueOk && satOk ? 'PASS' : 'FAIL';
  const why = [hueOk ? '' : `hue ${hueDeg}° outside ${range.hue[0]}–${range.hue[1]}°`, satOk ? '' : `saturation ${saturation} outside ${range.saturation[0]}–${range.saturation[1]}`].filter(Boolean);
  return {
    id: `iris.colour.${colour}`,
    colour,
    status,
    hueDeg,
    saturation,
    detail: `mean iris sRGB ${m.mean.meanSrgb.map((x) => Math.round(x)).join(', ')} (hue ${hueDeg}°, saturation ${saturation}, value ${m.mean.value})${why.length ? `: ${why.join('; ')}` : ''}; provisional range, not calibrated`,
  };
}
