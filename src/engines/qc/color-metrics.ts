/**
 * Colour and brightness metrics of rendered frames, by region (docs/COLOR_MANAGEMENT.md, the cinematic reference
 * suite src/cli/lookref.ts). Frames are display-referred sRGB (rgb24); a region is a 0/1 mask of the same size
 * (characters from the object-ID matte, the set = its complement, reflective objects from the reflective matte,
 * directly lit / shadowed set from the key light rendered alone).
 *
 *   luminance    mean relative luminance of the linearised pixels (0..1)
 *   ev           exposure in stops relative to 18 % grey: log2(luminance / 0.18)
 *   p05, p99     5th / 99th percentile of display luma (shadows / highlights, 0..255)
 *   clipped      fraction of pixels with a channel at 255
 *   saturation   mean HSV saturation of the display values
 *   lab          CIELAB of the mean linear colour (for ΔE between renders)
 *   neutralCast  chroma (a*, b*) of the mean colour of near-neutral pixels: the grey balance
 */
import { linearToLab, srgbToLinear, deltaE, type Rgb } from '../../core/look/color.js';

export interface ImageLike {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface RegionMetrics {
  pixels: number;
  luminance: number;
  ev: number;
  p05: number;
  p99: number;
  clipped: number;
  saturation: number;
  mean: Rgb;
  lab: Rgb;
  neutralCast: [number, number] | null;
}

const LIN = Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255));

export function regionMetrics(img: ImageLike, mask?: Uint8Array): RegionMetrics | null {
  const n = img.width * img.height;
  const hist = new Uint32Array(256);
  let count = 0;
  let clipped = 0;
  let sat = 0;
  const sum: Rgb = [0, 0, 0];
  const neutral: Rgb = [0, 0, 0];
  let neutralN = 0;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    const r = img.data[i * 3];
    const g = img.data[i * 3 + 1];
    const b = img.data[i * 3 + 2];
    count++;
    const lr = LIN[r];
    const lg = LIN[g];
    const lb = LIN[b];
    sum[0] += lr;
    sum[1] += lg;
    sum[2] += lb;
    hist[Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)]++;
    if (r === 255 || g === 255 || b === 255) clipped++;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    sat += mx > 0 ? (mx - mn) / mx : 0;
    // near-neutral: low display chroma, away from black and clipping
    if (mx - mn < 18 && mx > 40 && mx < 240) {
      neutral[0] += lr;
      neutral[1] += lg;
      neutral[2] += lb;
      neutralN++;
    }
  }
  if (!count) return null;
  const pct = (q: number) => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= q * count) return v;
    }
    return 255;
  };
  const mean = sum.map((s) => s / count) as Rgb;
  const luminance = 0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2];
  const nl = neutralN > count * 0.01 ? linearToLab(neutral.map((s) => s / neutralN) as Rgb) : null;
  const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
  return {
    pixels: count,
    luminance: r4(luminance),
    ev: r4(Math.log2(Math.max(1e-6, luminance) / 0.18)),
    p05: pct(0.05),
    p99: pct(0.99),
    clipped: r4(clipped / count),
    saturation: r4(sat / count),
    mean: mean.map(r4) as Rgb,
    lab: linearToLab(mean).map((x) => Math.round(x * 100) / 100) as Rgb,
    neutralCast: nl ? [Math.round(nl[1] * 100) / 100, Math.round(nl[2] * 100) / 100] : null,
  };
}

/** Difference of a candidate against a reference region: luminance ratio, Δev, ΔE of the mean colours, Δsaturation. */
export function compareRegions(ref: RegionMetrics | null, cand: RegionMetrics | null) {
  if (!ref || !cand) return null;
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return {
    luminanceRatio: r2(cand.luminance / Math.max(1e-6, ref.luminance)),
    dEv: r2(cand.ev - ref.ev),
    deltaE: r2(deltaE(ref.mean, cand.mean)),
    dSaturation: r2(cand.saturation - ref.saturation),
    dP99: cand.p99 - ref.p99,
    dP05: cand.p05 - ref.p05,
  };
}

/** Masks of the directly lit and the shadowed part of a region from a frame lit by the key light alone. */
export function litShadowMasks(keyOnly: ImageLike, region?: Uint8Array): { lit: Uint8Array; shadow: Uint8Array } {
  const n = keyOnly.width * keyOnly.height;
  const lum = new Float32Array(n);
  const vals: number[] = [];
  for (let i = 0; i < n; i++) {
    lum[i] = 0.2126 * LIN[keyOnly.data[i * 3]] + 0.7152 * LIN[keyOnly.data[i * 3 + 1]] + 0.0722 * LIN[keyOnly.data[i * 3 + 2]];
    if (!region || region[i]) vals.push(lum[i]);
  }
  vals.sort((a, b) => a - b);
  const p95 = vals[Math.floor(vals.length * 0.95)] ?? 0;
  const lit = new Uint8Array(n);
  const shadow = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (region && !region[i]) continue;
    if (lum[i] >= 0.35 * p95 && p95 > 0) lit[i] = 1;
    else if (lum[i] <= 0.03 * p95) shadow[i] = 1;
  }
  return { lit, shadow };
}
