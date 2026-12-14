/**
 * Cross-renderer visual parity: compares the same character, pose, camera and light drawn by two renderers
 * (reference = Cycles, candidate = Three.js), and the procedural Cycles material against its shared specification.
 *
 * Every comparison uses images of equal size per renderer: the frame with the character, its "plate" (the same
 * frame with the character invisible to the camera) and, preferably, its matte (object-ID mask: the character flat
 * white, opaque set surfaces flat black, nothing else — render/runtime/matte.ts, cycles/blender/parity.py).
 *
 * The character mask is the matte when both renderers supply one (method 'matte'): it is geometry only, so a dark
 * visor on a dark wall still counts. Without mattes it is where a frame differs from its plate (method 'plate'),
 * which loses dark costume parts in dim light (doc 09 §9.2.4: hybrid S02, 0.812 → see the matte results) — with
 * mattes the plate mask is still computed and reported as a diagnostic (`diagnosis`): how much of each matte it
 * recovers and what IoU it would have given, so a segmentation failure is told apart from a geometric difference.
 * Metrics (all on linear light, sRGB decoded):
 *
 *   silhouetteIoU    shape/pose/proportions: intersection over union of the two masks
 *   luminanceRatio   overall brightness of the character (candidate / reference)
 *   colourDeltaE     CIE76 ΔE between the mean colours (Lab) — hue and saturation, not only brightness
 *   detailRatio      mean |Laplacian| of luminance inside the eroded mask — roughness, texture, folds, normal detail
 *   highlightDelta   difference in the fraction of specular-highlight pixels (> 4× the region's mean luminance)
 *   shadowDelta      difference in how much the character darkens the set around its feet (cast/contact shadow;
 *                    shadow pixels — the plate, darker, same chromaticity — are not part of the character mask)
 *   head.*           the same luminance/colour/detail metrics in the head region (top 14 % of the reference mask):
 *                    a helmet visor that is see-through shows the face (detail), an opaque or black dome does not
 *
 * Thresholds are provisional (PARITY_LIMITS) and recorded with every report, so a change to them is visible.
 */

export interface RgbImage {
  width: number;
  height: number;
  /** 8-bit sRGB, RGB interleaved */
  data: Uint8Array;
}

export const PARITY_LIMITS = {
  silhouetteIoU: { min: 0.85 },
  luminanceRatio: { min: 0.8, max: 1.25 },
  colourDeltaE: { max: 12 },
  detailRatio: { min: 0.5, max: 2.0 },
  highlightDelta: { max: 0.05 },
  shadowDelta: { max: 0.1 },
  headLuminanceRatio: { min: 0.6, max: 1.6 },
  headColourDeltaE: { max: 18 },
  headDetailRatio: { min: 0.4, max: 2.5 },
} as const;
export type ParityMetric = keyof typeof PARITY_LIMITS;

export interface ParityResult {
  metrics: Record<ParityMetric, number>;
  failures: { metric: ParityMetric; value: number; limit: { min?: number; max?: number } }[];
  pixels: { reference: number; candidate: number; intersection: number };
  limits: typeof PARITY_LIMITS;
  /** how the character masks were made */
  method: 'matte' | 'plate';
  diagnosis?: ParityDiagnosis;
}

/** Why a comparison differs: one entry per kind of difference found. */
export type ParityCause = { kind: 'geometry'; detail: string } | { kind: 'segmentation'; detail: string } | { kind: 'shading'; detail: string };

export interface ParityDiagnosis {
  /** the frame-minus-plate masks against the mattes (method 'matte' only) */
  plateMask?: {
    iou: number;
    /** share of each matte the plate mask recovers */
    referenceRecall: number;
    candidateRecall: number;
    /** plate-mask pixels outside the matte, as a share of the matte (shadow, reflections, noise) */
    referenceSpill: number;
    candidateSpill: number;
  };
  causes: ParityCause[];
}

export interface RenderSet {
  frame: RgbImage;
  plate: RgbImage;
  /** object-ID matte (white character on black); used for the masks when both sides have one */
  matte?: RgbImage;
}

/** The character in a matte: any channel above half. */
export function matteMask(m: RgbImage): Uint8Array {
  const n = m.width * m.height;
  const o = new Uint8Array(n);
  for (let i = 0; i < n; i++) o[i] = Math.max(m.data[i * 3], m.data[i * 3 + 1], m.data[i * 3 + 2]) > 127 ? 1 : 0;
  return o;
}

function overlap(a: Uint8Array, b: Uint8Array) {
  let inter = 0;
  let uni = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    inter += a[i] & b[i];
    uni += a[i] | b[i];
    na += a[i];
    nb += b[i];
  }
  return { inter, uni, na, nb, iou: uni ? inter / uni : 1 };
}

const LIN = new Float32Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** Linear RGB planes. */
export function linearise(img: RgbImage): { r: Float32Array; g: Float32Array; b: Float32Array; lum: Float32Array } {
  const n = img.width * img.height;
  const r = new Float32Array(n);
  const g = new Float32Array(n);
  const b = new Float32Array(n);
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    r[i] = LIN[img.data[i * 3]];
    g[i] = LIN[img.data[i * 3 + 1]];
    b[i] = LIN[img.data[i * 3 + 2]];
    lum[i] = 0.2126 * r[i] + 0.7152 * g[i] + 0.0722 * b[i];
  }
  return { r, g, b, lum };
}

/**
 * A pixel that is the plate, only darker with the same chromaticity: a shadow (or occlusion) cast by the character,
 * not the character itself. Dark costume parts on a neutral floor can be taken for shadow; the closing step of
 * characterMask fills such holes inside the figure.
 */
export function shadowLike(f: Uint8Array, p: Uint8Array, i: number): boolean {
  const fs = f[i] + f[i + 1] + f[i + 2];
  const ps = p[i] + p[i + 1] + p[i + 2];
  if (ps < 24 || fs >= ps * 0.97 || fs < ps * 0.03) return false;
  const chroma = Math.abs(f[i] / fs - p[i] / ps) + Math.abs(f[i + 1] / fs - p[i + 1] / ps) + Math.abs(f[i + 2] / fs - p[i + 2] / ps);
  return chroma < 0.03;
}

/**
 * The character: pixels where the frame differs from its plate by more than `threshold` (8-bit, any channel),
 * excluding the shadow it casts. Shadow-like pixels (shadowLike) are excluded only around the feet (the lowest
 * quarter of the figure and below): higher up, a dark achromatic part such as a black visor would look like a
 * shadow on a grey set and must stay in the figure.
 */
export function characterMask(frame: RgbImage, plate: RgbImage, threshold = 10): Uint8Array {
  sameSize(frame, plate);
  const { width: w, height: h } = frame;
  const n = w * h;
  const differs = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const d = Math.max(Math.abs(frame.data[i * 3] - plate.data[i * 3]), Math.abs(frame.data[i * 3 + 1] - plate.data[i * 3 + 1]), Math.abs(frame.data[i * 3 + 2] - plate.data[i * 3 + 2]));
    differs[i] = d > threshold ? 1 : 0;
  }
  // the figure's extent without its shadow: rows whose differing pixels are not all shadow-like
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (differs[i] && !shadowLike(frame.data, plate.data, i * 3)) {
        if (top < 0) top = y;
        bottom = y;
      }
    }
  const feet = top < 0 ? h : bottom - 0.25 * (bottom - top);
  const m = new Uint8Array(n);
  for (let i = 0; i < n; i++) m[i] = differs[i] && !(Math.floor(i / w) >= feet && shadowLike(frame.data, plate.data, i * 3)) ? 1 : 0;
  // close pinholes, drop specks (sample noise, reflections), fill holes where the suit matches the set behind it
  return fillHoles(largeComponents(erode(dilate(m, w, h), w, h), w), w, h);
}

/** Keep the connected regions (4-neighbour) of at least `fraction` of the largest one. */
export function largeComponents(m: Uint8Array, w: number, fraction = 0.05): Uint8Array {
  const label = new Int32Array(m.length);
  const sizes: number[] = [0];
  const stack: number[] = [];
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || label[i]) continue;
    const id = sizes.length;
    let n = 0;
    stack.push(i);
    label[i] = id;
    while (stack.length) {
      const j = stack.pop()!;
      n++;
      const x = j % w;
      for (const k of [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, j - w, j + w])
        if (k >= 0 && k < m.length && m[k] && !label[k]) {
          label[k] = id;
          stack.push(k);
        }
    }
    sizes.push(n);
  }
  const big = Math.max(0, ...sizes);
  const o = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) o[i] = label[i] && sizes[label[i]] >= fraction * big ? 1 : 0;
  return o;
}

/** Fill background regions that do not touch the image border (holes inside a silhouette). */
export function fillHoles(m: Uint8Array, w: number, h: number): Uint8Array {
  const outside = new Uint8Array(m.length);
  const stack: number[] = [];
  const seed = (i: number) => {
    if (!m[i] && !outside[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    seed(x);
    seed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    seed(y * w);
    seed(y * w + w - 1);
  }
  while (stack.length) {
    const j = stack.pop()!;
    const x = j % w;
    if (x > 0) seed(j - 1);
    if (x < w - 1) seed(j + 1);
    if (j >= w) seed(j - w);
    if (j < m.length - w) seed(j + w);
  }
  const o = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) o[i] = outside[i] ? 0 : 1;
  return o;
}

export function erode(m: Uint8Array, w: number, h: number): Uint8Array {
  const o = new Uint8Array(m.length);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      o[i] = m[i] & m[i - 1] & m[i + 1] & m[i - w] & m[i + w];
    }
  return o;
}

export function dilate(m: Uint8Array, w: number, h: number): Uint8Array {
  const o = new Uint8Array(m.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      o[i] = m[i] | (x > 0 ? m[i - 1] : 0) | (x < w - 1 ? m[i + 1] : 0) | (y > 0 ? m[i - w] : 0) | (y < h - 1 ? m[i + w] : 0);
    }
  return o;
}

function sameSize(a: RgbImage, b: RgbImage) {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`image sizes differ: ${a.width}×${a.height} vs ${b.width}×${b.height}`);
}

function lab(r: number, g: number, b: number): [number, number, number] {
  // linear sRGB → XYZ (D65) → Lab
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

interface Region {
  mean: [number, number, number];
  lum: number;
  detail: number;
  highlight: number;
  n: number;
}

function region(px: ReturnType<typeof linearise>, mask: Uint8Array, w: number, h: number): Region {
  let n = 0;
  const s = [0, 0, 0];
  let L = 0;
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      n++;
      s[0] += px.r[i];
      s[1] += px.g[i];
      s[2] += px.b[i];
      L += px.lum[i];
    }
  const lum = n ? L / n : 0;
  // detail and highlights on the eroded mask: the outline itself is silhouette, not surface
  const inner = erode(mask, w, h);
  let d = 0;
  let dn = 0;
  let hi = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!inner[i]) continue;
      const v = px.lum[i];
      // relative Laplacian: texture contrast independent of the overall brightness
      d += Math.abs(4 * v - px.lum[i - 1] - px.lum[i + 1] - px.lum[i - w] - px.lum[i + w]) / (lum + 1e-4);
      dn++;
      if (v > 4 * lum) hi++;
    }
  return { mean: n ? [s[0] / n, s[1] / n, s[2] / n] : [0, 0, 0], lum, detail: dn ? d / dn : 0, highlight: dn ? hi / dn : 0, n };
}

function bbox(mask: Uint8Array, w: number): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      const x = i % w;
      const y = (i / w) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/** Darkening of the set by the character near its feet: 1 − lum(frame)/lum(plate) outside both masks. */
function shadowDarkening(frame: ReturnType<typeof linearise>, plate: ReturnType<typeof linearise>, outside: Uint8Array, box: { x0: number; y0: number; x1: number; y1: number }, w: number, h: number) {
  const bh = box.y1 - box.y0;
  const bw = box.x1 - box.x0;
  const y0 = Math.max(0, Math.round(box.y1 - 0.15 * bh));
  const y1 = Math.min(h - 1, Math.round(box.y1 + 0.1 * bh));
  const x0 = Math.max(0, Math.round(box.x0 - 0.5 * bw));
  const x1 = Math.min(w - 1, Math.round(box.x1 + 0.5 * bw));
  let f = 0;
  let p = 0;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x;
      if (!outside[i]) continue;
      f += frame.lum[i];
      p += plate.lum[i];
    }
  return p > 0 ? 1 - f / p : 0;
}

/**
 * Mean linear luminance of the set (every pixel outside both characters' mattes) in `cand` over `ref`: how a lighting
 * change moves the room, beside how it moves the figure (compareRenders' luminanceRatio). Needs mattes on both sides.
 */
export function setLuminanceRatio(ref: RenderSet, cand: RenderSet): number {
  if (!ref.matte || !cand.matte) throw new Error('setLuminanceRatio needs a matte on both sides');
  const a = matteMask(ref.matte);
  const b = matteMask(cand.matte);
  const A = linearise(ref.frame).lum;
  const B = linearise(cand.frame).lum;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < a.length; i++)
    if (!a[i] && !b[i]) {
      sa += A[i];
      sb += B[i];
    }
  return sa > 1e-9 ? sb / sa : sb > 1e-9 ? Infinity : 1;
}

/**
 * Mean linear luminance of one render's figure (inside its own matte) and set (outside it). A ratio between two
 * renderers cannot say which side moved; these absolute values per renderer and per lighting experiment can.
 */
export function regionLuminance(r: RenderSet): { figure: number; set: number } {
  if (!r.matte) throw new Error('regionLuminance needs a matte');
  sameSize(r.frame, r.matte);
  const m = matteMask(r.matte);
  const L = linearise(r.frame).lum;
  let f = 0;
  let nf = 0;
  let s = 0;
  let ns = 0;
  for (let i = 0; i < m.length; i++)
    if (m[i]) {
      f += L[i];
      nf++;
    } else {
      s += L[i];
      ns++;
    }
  return { figure: nf ? f / nf : 0, set: ns ? s / ns : 0 };
}

export function compareRenders(ref: RenderSet, cand: RenderSet, limits = PARITY_LIMITS): ParityResult {
  sameSize(ref.frame, cand.frame);
  const { width: w, height: h } = ref.frame;
  const method = ref.matte && cand.matte ? 'matte' : 'plate';
  const pA = characterMask(ref.frame, ref.plate);
  const pB = characterMask(cand.frame, cand.plate);
  let mA = pA;
  let mB = pB;
  if (method === 'matte') {
    sameSize(ref.frame, ref.matte!);
    sameSize(cand.frame, cand.matte!);
    mA = matteMask(ref.matte!);
    mB = matteMask(cand.matte!);
  }
  const both = new Uint8Array(mA.length);
  const outside = new Uint8Array(mA.length);
  let inter = 0;
  let uni = 0;
  let nA = 0;
  let nB = 0;
  for (let i = 0; i < mA.length; i++) {
    both[i] = mA[i] & mB[i];
    outside[i] = mA[i] | mB[i] ? 0 : 1;
    inter += both[i];
    uni += mA[i] | mB[i];
    nA += mA[i];
    nB += mB[i];
  }
  const box = bbox(mA, w);
  if (!box || inter === 0) throw new Error(`no character found (reference ${nA} px, candidate ${nB} px, overlap ${inter} px): check the plates`);
  const A = linearise(ref.frame);
  const B = linearise(cand.frame);
  const rA = region(A, both, w, h);
  const rB = region(B, both, w, h);
  // head: the top 14 % of the reference figure's height
  const headMask = new Uint8Array(both.length);
  const yHead = box.y0 + 0.14 * (box.y1 - box.y0);
  for (let i = 0; i < both.length; i++) headMask[i] = both[i] && Math.floor(i / w) <= yHead ? 1 : 0;
  const hA = region(A, headMask, w, h);
  const hB = region(B, headMask, w, h);
  const dE = (p: Region, q: Region) => {
    const a = lab(...p.mean);
    const b = lab(...q.mean);
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  };
  const ratio = (b: number, a: number) => (a > 1e-6 ? b / a : b > 1e-6 ? Infinity : 1);
  const metrics: Record<ParityMetric, number> = {
    silhouetteIoU: inter / uni,
    luminanceRatio: ratio(rB.lum, rA.lum),
    colourDeltaE: dE(rA, rB),
    detailRatio: ratio(rB.detail, rA.detail),
    highlightDelta: Math.abs(rB.highlight - rA.highlight),
    shadowDelta: Math.abs(shadowDarkening(B, linearise(cand.plate), outside, box, w, h) - shadowDarkening(A, linearise(ref.plate), outside, box, w, h)),
    headLuminanceRatio: ratio(hB.lum, hA.lum),
    headColourDeltaE: dE(hA, hB),
    headDetailRatio: ratio(hB.detail, hA.detail),
  };
  const failures: ParityResult['failures'] = [];
  for (const [k, lim] of Object.entries(limits) as [ParityMetric, { min?: number; max?: number }][]) {
    const v = metrics[k];
    if ((lim.min !== undefined && !(v >= lim.min)) || (lim.max !== undefined && !(v <= lim.max))) failures.push({ metric: k, value: v, limit: lim });
  }
  const causes: ParityCause[] = [];
  const limIoU = limits.silhouetteIoU.min;
  let plateMask: ParityDiagnosis['plateMask'];
  if (method === 'matte') {
    const p = overlap(pA, pB);
    const ra = overlap(pA, mA);
    const rb = overlap(pB, mB);
    plateMask = {
      iou: p.iou,
      referenceRecall: ra.inter / Math.max(1, nA),
      candidateRecall: rb.inter / Math.max(1, nB),
      referenceSpill: (ra.na - ra.inter) / Math.max(1, nA),
      candidateSpill: (rb.na - rb.inter) / Math.max(1, nB),
    };
    if (p.iou < limIoU && metrics.silhouetteIoU >= limIoU)
      causes.push({
        kind: 'segmentation',
        detail: `the frame-minus-plate mask gives IoU ${p.iou.toFixed(3)} but the mattes agree (${metrics.silhouetteIoU.toFixed(3)}): it recovers ${(plateMask.referenceRecall * 100).toFixed(0)} % / ${(plateMask.candidateRecall * 100).toFixed(0)} % of the figures`,
      });
  }
  if (metrics.silhouetteIoU < limIoU)
    causes.push({
      kind: method === 'matte' ? 'geometry' : 'segmentation',
      detail:
        method === 'matte'
          ? `the mattes differ (IoU ${metrics.silhouetteIoU.toFixed(3)}): shape, pose or a held object`
          : `silhouette IoU ${metrics.silhouetteIoU.toFixed(3)} from frame-minus-plate masks: geometry or segmentation (no mattes to tell them apart)`,
    });
  const shading = failures.filter((f) => f.metric !== 'silhouetteIoU').map((f) => f.metric);
  if (shading.length) causes.push({ kind: 'shading', detail: `${shading.join(', ')} outside limits on the same pixels (material or lighting)` });
  return { metrics, failures, pixels: { reference: nA, candidate: nB, intersection: inter }, limits, method, diagnosis: { ...(plateMask ? { plateMask } : {}), causes } };
}
