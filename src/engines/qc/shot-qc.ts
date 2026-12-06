/**
 * Shot QC (docs/SHOT_QC.md): detectors that run on one shot's own frames, single-frame and frame-to-frame, and
 * classify every finding:
 *
 *   hard-failure  the frame is broken: blank, corrupt (a glitch frame), a missing texture
 *   anomaly       a measurable defect beyond a limit: clipping, crushed shadows, under/over-exposure, exposure jumps,
 *                 flicker / crawl / shimmer, popping, fireflies, grain, colour shifts, duplicated frames
 *   artistic      a measurement that may be a choice: nothing in focus, a silhouette that does not separate
 *   intentional   a would-be anomaly the spec asks for: a low-key shot's dark frame, a high-key shot's clipped
 *                 white, a flash or fade window, a dense atmosphere's low contrast
 *
 * A finding carries the measured value, the limit (src/core/style.ts shotQc and imageQc), the frame(s), the image
 * region where it applies, an explanation, and whether a person has to look (`humanReview`) because the
 * measurement cannot tell a defect from content (a specular glint looks like a firefly; fast motion looks like
 * popping). What no detector here can see is listed in NOT_AUTOMATED and always goes to human review.
 *
 * Pure: frames in, findings out. The CLI (src/cli/shot-qc.ts) decodes frames and writes the report and the sheet.
 */
import { imageQc, lightingQc, shotQc } from '../../core/style.js';
import { exposureVerdict, lumaStats, type LightingIntent, type LumaStats } from './analysis.js';
import { regionMetrics, type ImageLike } from './color-metrics.js';
import { gradeImage, LEGACY_GRADE } from '../../core/look/grade.js';

export type FindingClass = 'hard-failure' | 'anomaly' | 'artistic' | 'intentional';
export const FINDING_CLASSES: readonly FindingClass[] = ['hard-failure', 'anomaly', 'artistic', 'intentional'];

export interface Region {
  /** normalised to the frame: 0..1 */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Finding {
  check: string;
  class: FindingClass;
  /** first frame (index into the analysed frames) and, for a span, the last */
  frame: number;
  lastFrame?: number;
  region?: Region;
  value: number;
  limit: number;
  unit: string;
  explanation: string;
  humanReview: boolean;
  /** the spec declaration (shot.qc.intentional) that reclassified this finding as intentional, and its class before */
  declared?: { effect: string; reason: string; was: FindingClass };
}

/** A declared intentional effect, in analysed-frame indices (the pipeline converts the spec's seconds). */
export interface DeclaredEffect {
  effect: string;
  reason: string;
  checks: readonly string[];
  /** first and last analysed frame it covers; absent = the whole shot */
  frames?: [number, number];
  /** absent = anywhere in the frame */
  region?: Region;
}

export interface ShotQcContext {
  intent?: LightingIntent;
  /** frame indices that are intentionally uniform or changing (flash, fade, cut to black) */
  intentional?: Array<[number, number]>;
  /** the look's atmosphere is a dense medium (smoke, steam): low contrast is expected */
  denseAtmosphere?: boolean;
  /** depth of field is on for this shot: soft regions are expected, but something must be sharp */
  dof?: boolean;
  /** object-ID matte of the subject (255 = figure), same size as the frames, for the silhouette check */
  matte?: Uint8Array;
  /** frame of the matte (index into the analysed frames) */
  matteFrame?: number;
  /**
   * Noise the grade adds on purpose (film grain), as the shimmer and grain detectors see it after scaling to the
   * analysis size (`gradeNoiseFloor`). Their limits add it in quadrature: grain the look asks for is not a defect,
   * noise on top of it still is.
   */
  noiseFloor?: { shimmer: number; grain: number };
  /** the renderer that made the frames: Three.js rasterises, so isolated bright pixels there are content, not fireflies */
  renderer?: 'threejs' | 'cycles';
  /** effects the spec declares intentional (shot.qc.intentional); see applyDeclarations */
  declared?: DeclaredEffect[];
}

/** What these detectors cannot judge from pixels alone; every report lists these for a person to check. */
export const NOT_AUTOMATED: ReadonlyArray<{ check: string; why: string; where: string }> = [
  { check: 'intersections', why: 'penetration is a 3D property; only the contacts the runtime measures are checked', where: 'foot contact, grip and reach checks (production QC); look at the sheet' },
  { check: 'missing shadows', why: 'needs a shadow plate (frame without the character) to know a shadow should be there', where: 'parity shadow-plate renders; look at the sheet' },
  { check: 'reflections', why: 'whether a reflection is correct depends on the scene, not the image', where: 'renderer comparison (lookref reflective region); look at the sheet' },
  { check: 'materials', why: 'a material looks wrong only against its intended reference', where: 'material parity testbed; look at the sheet' },
  { check: 'texture defects (stretching, seams)', why: 'no reference texture to compare', where: 'look at the sheet' },
  { check: 'silhouette (without a matte)', why: 'needs the subject mask', where: 'pass a matte, else look at the sheet' },
];

const luma = (img: ImageLike): Float32Array => {
  const n = img.width * img.height;
  const out = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 3) out[i] = 0.2126 * img.data[j] + 0.7152 * img.data[j + 1] + 0.0722 * img.data[j + 2];
  return out;
};
const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 10000) / 10000;
const inWindows = (f: number, w: Array<[number, number]> = []) => w.some(([a, b]) => f >= a && f <= b);

function lumaU8(L: Float32Array): Uint8Array {
  const out = new Uint8Array(L.length);
  for (let i = 0; i < L.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(L[i])));
  return out;
}

function meanAbsDiff(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

const mean = (a: Float32Array) => a.reduce((x, y) => x + y, 0) / a.length;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/** 3×3 box blur (edges clamped). */
function blur3(L: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(L.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += L[Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))];
      out[y * w + x] = s / 9;
    }
  return out;
}

/**
 * Structure gradient per pixel: max of |dx|, |dy| of the 3×3-blurred luma, so noise itself does not make a pixel
 * look like an edge (the smooth-region masks of shimmer and grain would otherwise exclude the noisy pixels).
 */
function gradient(L0: Float32Array, w: number, h: number): Float32Array {
  const L = blur3(L0, w, h);
  const g = new Float32Array(L.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const dx = x + 1 < w ? Math.abs(L[i + 1] - L[i]) : 0;
      const dy = y + 1 < h ? Math.abs(L[i + w] - L[i]) : 0;
      g[i] = Math.max(dx, dy);
    }
  return g;
}

/** Per-tile means on a grid×grid layout. */
function tileMeans(L: Float32Array, w: number, h: number, grid: number): Float32Array {
  const out = new Float32Array(grid * grid);
  const cnt = new Uint32Array(grid * grid);
  for (let y = 0; y < h; y++) {
    const ty = Math.min(grid - 1, Math.floor((y * grid) / h));
    for (let x = 0; x < w; x++) {
      const t = ty * grid + Math.min(grid - 1, Math.floor((x * grid) / w));
      out[t] += L[y * w + x];
      cnt[t]++;
    }
  }
  for (let t = 0; t < out.length; t++) out[t] /= Math.max(1, cnt[t]);
  return out;
}

const tileRegion = (t: number, grid: number): Region => ({ x: (t % grid) / grid, y: Math.floor(t / grid) / grid, w: 1 / grid, h: 1 / grid });

/** Sharpness per tile: variance of the 4-neighbour Laplacian. Returns the sharpest tile and its value. */
export function sharpestTile(L: Float32Array, w: number, h: number, grid = 8): { tile: number; value: number; region: Region } {
  const sum = new Float64Array(grid * grid);
  const sq = new Float64Array(grid * grid);
  const cnt = new Uint32Array(grid * grid);
  for (let y = 1; y + 1 < h; y++)
    for (let x = 1; x + 1 < w; x++) {
      const i = y * w + x;
      const lap = L[i - 1] + L[i + 1] + L[i - w] + L[i + w] - 4 * L[i];
      const t = Math.min(grid - 1, Math.floor((y * grid) / h)) * grid + Math.min(grid - 1, Math.floor((x * grid) / w));
      sum[t] += lap;
      sq[t] += lap * lap;
      cnt[t]++;
    }
  let best = 0;
  let value = -1;
  for (let t = 0; t < grid * grid; t++) {
    const n = Math.max(1, cnt[t]);
    const v = sq[t] / n - (sum[t] / n) ** 2;
    if (v > value) [best, value] = [t, v];
  }
  return { tile: best, value: r2(value), region: tileRegion(best, grid) };
}

/** Isolated fireflies: pixels far above their 3×3 neighbourhood median (excluding themselves). */
export function fireflies(L: Float32Array, w: number, h: number): { count: number; perMp: number; region?: Region } {
  let count = 0;
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  const nb = new Float32Array(8);
  for (let y = 1; y + 1 < h; y++)
    for (let x = 1; x + 1 < w; x++) {
      const i = y * w + x;
      const v = L[i];
      if (v < shotQc.fireflyMin) continue;
      let k = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) nb[k++] = L[i + dy * w + dx];
      nb.sort();
      // the 2nd-highest neighbour too must be dark: a highlight two pixels wide is an edge or a glint, not a firefly
      if (v - (nb[3] + nb[4]) / 2 > shotQc.fireflyExcess && v - nb[6] > shotQc.fireflyExcess / 2) {
        count++;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  const perMp = (count / (w * h)) * 1e6;
  return { count, perMp: r2(perMp), ...(count ? { region: { x: minX / w, y: minY / h, w: (maxX - minX + 1) / w, h: (maxY - minY + 1) / h } } : {}) };
}

/** RMS high-pass residual (pixel minus its 3×3 mean) over smooth pixels: visible noise. */
export function grain(L: Float32Array, g: Float32Array, w: number, h: number): number {
  let s = 0;
  let n = 0;
  for (let y = 1; y + 1 < h; y++)
    for (let x = 1; x + 1 < w; x++) {
      const i = y * w + x;
      if (g[i] > shotQc.smoothGradient || g[i - 1] > shotQc.smoothGradient || g[i - w] > shotQc.smoothGradient) continue;
      let m = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m += L[i + dy * w + dx];
      s += (L[i] - m / 9) ** 2;
      n++;
    }
  return n > 100 ? Math.sqrt(s / n) : 0;
}

/** Spatial high-pass: each pixel minus its 3×3 mean. */
export function highPass(L: Float32Array, w: number, h: number): Float32Array {
  const b = blur3(L, w, h);
  const out = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) out[i] = L[i] - b[i];
  return out;
}

/**
 * Shimmer between two frames: RMS of the change of the *spatial high-pass* in pixels that are smooth in both frames.
 * A smooth region that moves (camera or subject motion) has almost no high-pass, so motion does not count; noise
 * whose pattern changes from frame to frame (sampling flicker, denoiser crawl, unstable volumes) does. A noise pattern
 * that stays put (a fixed seed) does not shimmer, even when it is visible as grain.
 */
export function shimmer(ha: Float32Array, hb: Float32Array, ga: Float32Array, gb: Float32Array): number {
  let n = 0;
  let s = 0;
  for (let i = 0; i < ha.length; i++)
    if (ga[i] < shotQc.smoothGradient && gb[i] < shotQc.smoothGradient) {
      s += (hb[i] - ha[i]) ** 2;
      n++;
    }
  return n < 100 ? 0 : Math.sqrt(s / n);
}

function magentaShare(img: ImageLike): number {
  let k = 0;
  const n = img.width * img.height;
  for (let j = 0; j < n * 3; j += 3) if (img.data[j] >= 230 && img.data[j + 2] >= 230 && img.data[j + 1] <= 40) k++;
  return k / n;
}

/** Michelson contrast of mean luma in a band inside vs outside the matte edge. */
export function silhouetteContrast(L: Float32Array, matte: Uint8Array, w: number, h: number, band = 3): number | null {
  let si = 0;
  let ni = 0;
  let so = 0;
  let no = 0;
  for (let y = band; y < h - band; y++)
    for (let x = band; x < w - band; x++) {
      const i = y * w + x;
      const inside = matte[i] > 127;
      let edge = false;
      for (let d = 1; d <= band && !edge; d++) edge = matte[i - d] > 127 !== inside || matte[i + d] > 127 !== inside || matte[i - d * w] > 127 !== inside || matte[i + d * w] > 127 !== inside;
      if (!edge) continue;
      if (inside) {
        si += L[i];
        ni++;
      } else {
        so += L[i];
        no++;
      }
    }
  if (ni < 50 || no < 50) return null;
  const a = si / ni;
  const b = so / no;
  return a + b > 0 ? Math.abs(a - b) / (a + b) : 0;
}

export interface ShotQcMetrics {
  frames: number;
  width: number;
  height: number;
  meanLuma: number[];
  maxJumpEv: number;
  shimmer: { mean: number; max: number };
  grain: { mean: number; max: number };
  fireflies: { meanPerMp: number; maxPerMp: number };
  sharpness: { min: number; mean: number };
  chromaShift: number;
  popping: number;
  silhouette?: number | null;
  exposure: ReturnType<typeof exposureVerdict>;
}

export interface ShotQcResult {
  findings: Finding[];
  metrics: ShotQcMetrics;
  counts: Record<FindingClass, number>;
  humanReview: boolean;
}

/** Run every detector on a shot's frames (all the same size, in order, evenly spaced in time). */
/** Box-filter (area) resize of a luma plane, the same filter the CLI asks ffmpeg for (`flags=area`). */
export function areaResize(L: Float32Array, w: number, h: number, W: number, H: number): Float32Array {
  const out = new Float32Array(W * H);
  const sx = w / W;
  const sy = h / H;
  for (let Y = 0; Y < H; Y++) {
    const y0 = Y * sy;
    const y1 = y0 + sy;
    for (let X = 0; X < W; X++) {
      const x0 = X * sx;
      const x1 = x0 + sx;
      let s = 0;
      for (let y = Math.floor(y0); y < Math.min(h, Math.ceil(y1)); y++) {
        const wy = Math.min(y + 1, y1) - Math.max(y, y0);
        for (let x = Math.floor(x0); x < Math.min(w, Math.ceil(x1)); x++) s += L[y * w + x] * wy * (Math.min(x + 1, x1) - Math.max(x, x0));
      }
      out[Y * W + X] = s / (sx * sy);
    }
  }
  return out;
}

/**
 * The shimmer and grain the grade's film grain alone produces, measured by the detectors themselves: two consecutive
 * frames of a flat mid-grey (luma 0.45, where the grain weight peaks: a worst case) graded with only the grain on, at
 * the render size, quantised to 8 bits, area-scaled to the analysis size. The grain is the CPU twin of the shader
 * (core/look/grade.ts). It does not model the video encode, which can only remove some of it.
 */
export function gradeNoiseFloor(grainAmount: number, render: { width: number; height: number }, analysis: { width: number; height: number }): { shimmer: number; grain: number } {
  if (!(grainAmount > 0)) return { shimmer: 0, grain: 0 };
  const { width: rw, height: rh } = render;
  const grey = new Uint8Array(rw * rh * 3).fill(Math.round(0.45 * 255));
  const params = {
    ...LEGACY_GRADE,
    saturation: 1,
    contrast: 1,
    shadowTint: [1, 1, 1] as [number, number, number],
    highlightTint: [1, 1, 1] as [number, number, number],
    vignette: 0,
    chromaticAberration: 0,
    distortion: 0,
    grain: grainAmount,
  };
  const planes = [0, 1].map((frame) => {
    const rgb = gradeImage(grey, rw, rh, frame, params);
    const l = new Float32Array(rw * rh);
    for (let i = 0; i < l.length; i++) l[i] = 0.2126 * rgb[i * 3] + 0.7152 * rgb[i * 3 + 1] + 0.0722 * rgb[i * 3 + 2];
    return areaResize(l, rw, rh, analysis.width, analysis.height);
  });
  const { width: w, height: h } = analysis;
  const G = planes.map((l) => gradient(l, w, h));
  const H = planes.map((l) => highPass(l, w, h));
  return { shimmer: r2(shimmer(H[0], H[1], G[0], G[1])), grain: r2(Math.max(grain(planes[0], G[0], w, h), grain(planes[1], G[1], w, h))) };
}

/** A limit with an expected noise floor added in quadrature. */
export const withFloor = (limit: number, floor = 0) => r2(Math.hypot(limit, floor));

export function analyseShot(frames: ImageLike[], ctx: ShotQcContext = {}): ShotQcResult {
  if (!frames.length) throw new Error('shot QC: no frames');
  const { width: w, height: h } = frames[0];
  for (const f of frames) if (f.width !== w || f.height !== h) throw new Error('shot QC: frames differ in size');
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const L = frames.map(luma);
  const G = L.map((l) => gradient(l, w, h));
  const intentional = ctx.intentional ?? [];
  const intent = ctx.intent ?? 'normal';
  const stats: LumaStats[] = L.map((l) => lumaStats(lumaU8(l)));
  const means = L.map(mean);

  // ---- hard failures: blank, corrupt, missing texture
  frames.forEach((img, t) => {
    const m = means[t];
    let v = 0;
    for (const x of L[t]) v += (x - m) ** 2;
    const std = Math.sqrt(v / L[t].length);
    if (std < shotQc.blankStd)
      add({
        check: 'blank-frame',
        class: inWindows(t, intentional) ? 'intentional' : 'hard-failure',
        frame: t,
        value: r2(std),
        limit: shotQc.blankStd,
        unit: 'luma std',
        explanation: inWindows(t, intentional) ? 'uniform frame inside an intended flash or fade window' : 'the frame is a single flat value: nothing rendered',
        humanReview: false,
      });
    const mg = magentaShare(img);
    if (mg > shotQc.magentaShare)
      add({
        check: 'missing-texture',
        class: 'hard-failure',
        frame: t,
        value: r4(mg),
        limit: shotQc.magentaShare,
        unit: 'share of pixels',
        explanation: 'near-pure magenta: the colour renderers use for a missing texture or shader',
        humanReview: true,
      });
  });
  const mads = L.slice(1).map((l, t) => meanAbsDiff(L[t], l));
  for (let t = 1; t + 1 < L.length; t++) {
    const prev = mads[t - 1];
    const next = mads[t];
    const across = meanAbsDiff(L[t - 1], L[t + 1]);
    if (prev > shotQc.glitchMad && next > shotQc.glitchMad && across < shotQc.glitchMad / 3 && !inWindows(t, intentional))
      add({
        check: 'corrupt-frame',
        class: 'hard-failure',
        frame: t,
        value: r2(Math.min(prev, next)),
        limit: shotQc.glitchMad,
        unit: 'mean |Δ| to both neighbours',
        explanation: 'one frame differs from both neighbours, which agree with each other: a glitch or corrupt frame',
        humanReview: false,
      });
  }
  const moving = median(mads) > shotQc.frozenMoving;
  mads.forEach((d, t) => {
    if (moving && d < shotQc.frozenMad && !inWindows(t, intentional))
      add({
        check: 'duplicated-frame',
        class: 'anomaly',
        frame: t,
        lastFrame: t + 1,
        value: r4(d),
        limit: shotQc.frozenMad,
        unit: 'mean |Δ|',
        explanation: 'two consecutive frames are identical while the shot moves: a dropped or duplicated frame (stutter)',
        humanReview: false,
      });
  });

  // ---- exposure, clipping, crushed shadows (frame level, the limits production QC uses)
  const usable = stats.filter((_s, t) => !inWindows(t, intentional));
  const exposure = exposureVerdict('shot', usable.length ? usable : stats, { intent });
  const exposureClass = (v: typeof exposure.verdict): FindingClass | null =>
    v === 'ok' ? null : v === 'low-key' ? 'intentional' : v === 'black' ? 'hard-failure' : v === 'flat' && ctx.denseAtmosphere ? 'intentional' : 'anomaly';
  const ec = exposureClass(exposure.verdict);
  if (ec) {
    const what: Record<string, [number, number, string, string]> = {
      'low-key': [exposure.mean, imageQc.minMeanLuma, 'mean luma', 'dark by intent (lighting.intent low-key) and the frame still has highlights or contrast'],
      black: [exposure.mean, imageQc.failMeanLuma, 'mean luma', 'the shot shows nothing'],
      dark: [exposure.mean, imageQc.minMeanLuma, 'mean luma', 'underexposed: dark with no highlight'],
      unreadable: [exposure.contrast, imageQc.minContrast, 'p95 − p5', 'low-key, but nothing reads'],
      crushed: [exposure.crushed, imageQc.maxCrushed, 'share crushed', 'shadows crushed to black over most of the frame'],
      blown: [exposure.blown, intent === 'high-key' ? lightingQc.highKeyMaxBlown : imageQc.maxBlown, 'share clipped', 'highlights clipped over a large area'],
      clipped: [exposure.centreClipped ?? 0, lightingQc.insertMaxClipped, 'share clipped', 'document or screen detail lost'],
      flat: [exposure.contrast, imageQc.minContrast, 'p95 − p5', ctx.denseAtmosphere ? 'low contrast inside a dense medium (smoke, steam) the look asks for' : 'flat, muddy image'],
    };
    const [value, limit, unit, explanation] = what[exposure.verdict];
    add({ check: `exposure-${exposure.verdict}`, class: ec, frame: 0, lastFrame: frames.length - 1, value: r4(value), limit, unit, explanation, humanReview: ec === 'intentional' });
  }
  // clipped white tolerated by a high-key shot is reported as intentional, so the reader sees it was measured
  const maxBlown = Math.max(...stats.map((s) => s.blown));
  if (intent === 'high-key' && maxBlown > imageQc.maxBlown && exposure.verdict !== 'blown')
    add({
      check: 'clipping',
      class: 'intentional',
      frame: stats.findIndex((s) => s.blown === maxBlown),
      value: r4(maxBlown),
      limit: imageQc.maxBlown,
      unit: 'share clipped',
      explanation: 'clipped white within the high-key tolerance',
      humanReview: false,
    });

  // ---- brightness jumps
  let maxJump = 0;
  for (let t = 1; t < means.length; t++) {
    const ev = Math.abs(Math.log2((means[t] + 1) / (means[t - 1] + 1)));
    maxJump = Math.max(maxJump, ev);
    if (ev > shotQc.maxJumpEv) {
      const intended = inWindows(t, intentional) || inWindows(t - 1, intentional);
      add({
        check: 'exposure-jump',
        class: intended ? 'intentional' : 'anomaly',
        frame: t - 1,
        lastFrame: t,
        value: r2(ev),
        limit: shotQc.maxJumpEv,
        unit: 'stops between frames',
        explanation: intended ? 'inside an intended flash or fade window' : 'the mean brightness jumps between consecutive frames (a light popping on/off, exposure pumping)',
        humanReview: !intended,
      });
    }
  }

  // ---- shimmer (flicker, crawl, denoiser), popping
  const HP = L.map((l) => highPass(l, w, h));
  const sh: number[] = [];
  for (let t = 1; t < L.length; t++) if (!inWindows(t, intentional) && !inWindows(t - 1, intentional)) sh.push(shimmer(HP[t - 1], HP[t], G[t - 1], G[t]));
  const shMax = sh.length ? Math.max(...sh) : 0;
  const shLimit = withFloor(shotQc.maxShimmer, ctx.noiseFloor?.shimmer);
  if (shMax > shLimit) {
    const at = sh.indexOf(shMax);
    add({
      check: 'shimmer',
      class: 'anomaly',
      frame: at,
      lastFrame: at + 1,
      value: r2(shMax),
      limit: shLimit,
      unit: 'RMS code values',
      explanation: `the fine noise in smooth regions changes from frame to frame: sampling flicker, denoiser crawl or an unstable volume${ctx.noiseFloor?.shimmer ? ` (beyond the grade's own film grain, ${ctx.noiseFloor.shimmer})` : ''}`,
      humanReview: true,
    });
  }
  const grid = 16;
  const T = L.map((l) => tileMeans(l, w, h, grid));
  let pop = 0;
  for (let t = 1; t + 1 < T.length; t++) {
    if (inWindows(t, intentional)) continue;
    // an impulse: the tile goes one way into frame t and back out of it (both steps large, opposite signs). Steady
    // motion of an edge through a tile is a ramp (one step, then none) and does not count; a lasting step in one
    // region cannot be told from motion and is left to the whole-frame jump check and human review.
    // and the neighbouring tiles do not step: something moving through a tile (a swinging foot) enters or leaves a
    // neighbour and steps it; a shadow or light that pops in place leaves its neighbours still or impulses them too
    const step = (k: number) => Math.max(Math.abs(T[t][k] - T[t - 1][k]), Math.abs(T[t + 1][k] - T[t][k]));
    const d2 = Array.from(T[t], (v, k) => {
      const a = v - T[t - 1][k];
      const b = T[t + 1][k] - v;
      if (Math.sign(a) === Math.sign(b)) return 0;
      const imp = Math.min(Math.abs(a), Math.abs(b));
      const x = k % grid;
      const y = Math.floor(k / grid);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (!(dx || dy) || nx < 0 || ny < 0 || nx >= grid || ny >= grid) continue;
          const n = ny * grid + nx;
          const na = T[t][n] - T[t - 1][n];
          const nb = T[t + 1][n] - T[t][n];
          // a neighbour that impulses too is part of the same pop; one that steps (enters or leaves) is motion
          const neighbourImpulse = Math.sign(na) !== Math.sign(nb) && Math.min(Math.abs(na), Math.abs(nb)) >= Math.max(Math.abs(na), Math.abs(nb)) / 2;
          if (step(n) > imp / 2 && !neighbourImpulse) return 0;
        }
      return imp;
    });
    const med = median(d2);
    let k = 0;
    for (let i = 1; i < d2.length; i++) if (d2[i] > d2[k]) k = i;
    pop = Math.max(pop, d2[k]);
    if (d2[k] > shotQc.popLuma && d2[k] > shotQc.popRatio * Math.max(med, 0.5))
      add({
        check: 'popping',
        class: 'anomaly',
        frame: t - 1,
        lastFrame: t + 1,
        region: tileRegion(k, grid),
        value: r2(d2[k]),
        limit: shotQc.popLuma,
        unit: 'tile luma impulse',
        explanation: 'one region flashes in or out for a single frame while its neighbours stay still: a shadow, light or object popping',
        humanReview: true,
      });
  }

  // ---- per-frame noise: fireflies, grain
  const ff = L.map((l) => fireflies(l, w, h));
  const ffMax = Math.max(...ff.map((f) => f.perMp));
  if (ffMax > shotQc.maxFirefliesPerMp) {
    const at = ff.findIndex((f) => f.perMp === ffMax);
    const raster = ctx.renderer === 'threejs';
    add({
      check: 'fireflies',
      class: raster ? 'artistic' : 'anomaly',
      frame: at,
      region: ff[at].region,
      value: ffMax,
      limit: shotQc.maxFirefliesPerMp,
      unit: 'per megapixel',
      explanation: raster
        ? 'isolated bright pixels; a rasteriser makes no sampling fireflies, so these are content (stars, particles, sparks, glints): check they are meant'
        : 'isolated bright pixels (path-tracing fireflies); small specular glints on metal also count',
      humanReview: true,
    });
  }
  const gr = L.map((l, t) => grain(l, G[t], w, h));
  const grMax = Math.max(...gr);
  const grLimit = withFloor(shotQc.maxGrain, ctx.noiseFloor?.grain);
  if (grMax > grLimit) {
    const at = gr.indexOf(grMax);
    add({
      check: 'grain',
      class: 'anomaly',
      frame: at,
      value: r2(grMax),
      limit: grLimit,
      unit: 'RMS code values',
      explanation: `visible noise in smooth regions (undersampling, volume or in-scattering jitter)${ctx.noiseFloor?.grain ? ` beyond the grade's own film grain (${ctx.noiseFloor.grain})` : ''}`,
      humanReview: true,
    });
  }

  // ---- focus: something must be sharp
  const sharp = L.map((l) => sharpestTile(l, w, h));
  const sharpMin = Math.min(...sharp.map((s) => s.value));
  if (sharpMin < shotQc.minSharpness) {
    const at = sharp.findIndex((s) => s.value === sharpMin);
    add({
      check: 'focus',
      class: 'artistic',
      frame: at,
      region: sharp[at].region,
      value: sharpMin,
      limit: shotQc.minSharpness,
      unit: 'Laplacian variance (sharpest tile)',
      explanation: ctx.dof ? 'with depth of field on, not even the sharpest region is crisp: focus may have missed the subject' : 'nothing in the frame is crisp: soft or out of focus',
      humanReview: true,
    });
  }

  // ---- colour shift
  const lab = frames.map((img) => regionMetrics(img)?.lab ?? [0, 0, 0]);
  let chroma = 0;
  let chromaAt = 0;
  for (let t = 1; t < lab.length; t++) {
    const d = Math.hypot(lab[t][1] - lab[t - 1][1], lab[t][2] - lab[t - 1][2]);
    if (d > chroma && !inWindows(t, intentional)) [chroma, chromaAt] = [d, t - 1];
  }
  if (chroma > shotQc.maxChromaShift)
    add({
      check: 'colour-shift',
      class: 'anomaly',
      frame: chromaAt,
      lastFrame: chromaAt + 1,
      value: r2(chroma),
      limit: shotQc.maxChromaShift,
      unit: 'Δ mean a*b*',
      explanation: 'the mean colour of the frame shifts between consecutive frames (white balance, grade or light colour jump)',
      humanReview: true,
    });

  // ---- silhouette (needs a matte)
  let silhouette: number | null | undefined;
  if (ctx.matte) {
    const t = Math.min(frames.length - 1, ctx.matteFrame ?? 0);
    silhouette = silhouetteContrast(L[t], ctx.matte, w, h);
    if (silhouette !== null && silhouette < shotQc.minSilhouette)
      add({
        check: 'silhouette',
        class: 'artistic',
        frame: t,
        value: r4(silhouette),
        limit: shotQc.minSilhouette,
        unit: 'Michelson contrast at the matte edge',
        explanation: 'the figure barely separates from what is behind it',
        humanReview: true,
      });
  }

  applyDeclarations(findings, ctx.declared);
  const counts = Object.fromEntries(FINDING_CLASSES.map((c) => [c, findings.filter((f) => f.class === c).length])) as Record<FindingClass, number>;
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  return {
    findings,
    counts,
    humanReview: true, // NOT_AUTOMATED always needs a look at the sheet
    metrics: {
      frames: frames.length,
      width: w,
      height: h,
      meanLuma: means.map(r2),
      maxJumpEv: r2(maxJump),
      shimmer: { mean: r2(avg(sh)), max: r2(shMax) },
      grain: { mean: r2(avg(gr)), max: r2(grMax) },
      fireflies: { meanPerMp: r2(avg(ff.map((f) => f.perMp))), maxPerMp: ffMax },
      sharpness: { min: sharpMin, mean: r2(avg(sharp.map((s) => s.value))) },
      chromaShift: r2(chroma),
      popping: r2(pop),
      ...(ctx.matte ? { silhouette: silhouette === null || silhouette === undefined ? null : r4(silhouette) } : {}),
      exposure,
    },
  };
}

const overlaps = (a: Region, b: Region) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Reclassify the findings a declaration covers (Stage 1 decision D6). A finding matches when the declaration names
 * its check, its frames overlap the declaration's frames (or the declaration has none), and — when the declaration
 * has a region — the finding has a region that overlaps it: a whole-frame finding cannot be attributed to a local
 * effect, so it stays as it is. Hard failures are never reclassified. A matched finding keeps its measurement, is
 * marked `intentional` with the declaration named, and still asks for human review: declared effects are shown, not
 * hidden.
 */
export function applyDeclarations(findings: Finding[], declared: DeclaredEffect[] = []): void {
  if (!declared.length) return;
  for (const f of findings) {
    if (f.class === 'hard-failure' || f.class === 'intentional') continue;
    const last = f.lastFrame ?? f.frame;
    const d = declared.find(
      (x) => x.checks.includes(f.check) && (!x.frames || (f.frame <= x.frames[1] && last >= x.frames[0])) && (!x.region || (f.region !== undefined && overlaps(f.region, x.region))),
    );
    if (!d) continue;
    f.declared = { effect: d.effect, reason: d.reason, was: f.class };
    f.class = 'intentional';
    f.humanReview = true;
    f.explanation = `declared intentional (${d.effect}): ${f.explanation}`;
  }
}
