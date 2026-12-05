/**
 * Grade profiles and the shared post stage.
 *
 * The colour path of a frame (docs/COLOR_MANAGEMENT.md):
 *   scene-linear radiance ─▶ exposure ─▶ view transform ─▶ display-referred sRGB ─▶ grade (this file) ─▶ encode
 * The view transform is the renderer's: `legacy` = Three.js ACES Filmic / Cycles AgX Medium High Contrast (the
 * production pair, different curves), `agx` = AgX in both (Three.js AgXToneMapping is the Blender AgX base curve),
 * `neutral` = Khronos PBR Neutral in both. Everything after it is display-referred and implemented ONCE as pure
 * math: `gradeImage` below is the GLSL of render/runtime/post.ts (ArchiveGradeShader) transcribed operation by
 * operation, so the Three.js shader and the Cycles frames (cycles/grade-stage.ts) get the same grade. Tests compare
 * the two (tests/look.test.ts, and scratch measurements on real frames in docs/REFERENCE_SCENES.md); film grain is the same distribution, not the same pixels (a float32 hash).
 */
import type { ComponentMeta } from './manifest.js';
import type { Rgb } from './color.js';
import { grade as archiveGrade } from '../style.js';
import type { CameraProfile } from './camera.js';

export type ViewTransform = 'legacy' | 'agx' | 'neutral';

export interface GradeParams {
  saturation: number;
  contrast: number;
  shadowTint: Rgb;
  highlightTint: Rgb;
  vignette: number;
  grain: number;
  chromaticAberration: number;
  /** barrel distortion k1 (camera profile); 0 = none */
  distortion: number;
}

export interface GradeProfile extends ComponentMeta {
  kind: 'grade';
  view: ViewTransform;
  /** exposure offset in stops, applied before the view transform in both renderers */
  exposureBias: number;
  params: Omit<GradeParams, 'distortion'>;
  bloom: BloomSpec;
}

/**
 * Bloom. `model` (since grade 1.1.0) says how Three.js implements it; Cycles always uses the compositor Glare (Bloom),
 * which adds `strength` × the radiance in excess of `threshold`, spread by `radius`.
 *   unreal (default, every 1.0.0 grade and the ARCHIVE grade): three's UnrealBloomPass as is. Its high pass keeps the
 *          whole pixel above the threshold and its composite scales by 3 × strength × Σ mip factors (= 3), i.e. it adds
 *          ~9 × strength × the pixel: several times the Glare energy (docs/REFERENCE_SCENES.md, bloom).
 *   excess: the Glare definition in Three.js: high pass = the luminance above the threshold, strength ÷ 9.
 */
export interface BloomSpec {
  strength: number;
  radius: number;
  threshold: number;
  model?: 'unreal' | 'excess';
}

/** UnrealBloomPass composite gain: 3.0 × Σ lerpBloomFactor(f, radius) over its 5 mips (= 3 for every radius). */
export const UNREAL_BLOOM_GAIN = 9;

const meta = (id: string, description: string, status: 'stable' | 'experimental' = 'experimental', version = '1.0.0') =>
  ({
    id,
    version,
    kind: 'grade',
    description,
    dependencies: [] as string[],
    renderers: { threejs: 'native', cycles: 'native' },
    notes: 'Display-referred grade applied by the same math in both (Three.js shader, Cycles post stage); bloom is UnrealBloom in Three.js and the compositor Glare in Cycles.',
    status,
  }) as const;

const neutralTint: Rgb = [1, 1, 1];

export const GRADE_PROFILES: GradeProfile[] = [
  {
    ...meta('archive-legacy', 'The ARCHIVE grade exactly as src/core/style.ts defines it (ACES in Three.js, AgX MHC in Cycles).', 'stable'),
    view: 'legacy',
    exposureBias: 0,
    params: {
      saturation: archiveGrade.saturation,
      contrast: archiveGrade.contrast,
      shadowTint: [...archiveGrade.shadowTint],
      highlightTint: [...archiveGrade.highlightTint],
      vignette: archiveGrade.vignette,
      grain: archiveGrade.grain,
      chromaticAberration: archiveGrade.chromaticAberration,
    },
    bloom: { ...archiveGrade.bloom },
  },
  {
    ...meta('neutral-reference', 'Measurement grade: Khronos PBR Neutral in both renderers, no grade operations, no bloom.'),
    view: 'neutral',
    exposureBias: 0,
    params: { saturation: 1, contrast: 1, shadowTint: neutralTint, highlightTint: neutralTint, vignette: 0, grain: 0, chromaticAberration: 0 },
    bloom: { strength: 0, radius: 0, threshold: 1 },
  },
  {
    ...meta('cinematic-neutral', 'Cinematic neutral: AgX in both renderers, light vignette and grain, gentle bloom.'),
    view: 'agx',
    exposureBias: 0,
    params: { saturation: 1, contrast: 1.02, shadowTint: neutralTint, highlightTint: neutralTint, vignette: 0.12, grain: 0.02, chromaticAberration: 0 },
    bloom: { strength: 0.2, radius: 0.4, threshold: 1 },
  },
  {
    ...meta('teal-amber', 'Complementary split tone: cool shadows, warm highlights, firmer contrast.'),
    view: 'agx',
    exposureBias: 0,
    params: { saturation: 0.95, contrast: 1.08, shadowTint: [0.9, 1, 1.1], highlightTint: [1.08, 1, 0.9], vignette: 0.25, grain: 0.035, chromaticAberration: 0 },
    bloom: { strength: 0.25, radius: 0.45, threshold: 0.95 },
  },
  {
    ...meta('cold-scifi', 'Cold, desaturated, blue-leaning blacks.'),
    view: 'agx',
    exposureBias: 0,
    params: { saturation: 0.8, contrast: 1.05, shadowTint: [0.9, 1, 1.12], highlightTint: [0.98, 1, 1.04], vignette: 0.22, grain: 0.03, chromaticAberration: 0 },
    bloom: { strength: 0.3, radius: 0.45, threshold: 0.9 },
  },
  {
    ...meta('warm-interior', 'Warm interior: amber highlights, neutral shadows.'),
    view: 'agx',
    exposureBias: 0,
    params: { saturation: 0.95, contrast: 1.03, shadowTint: [1, 0.98, 1], highlightTint: [1.08, 1, 0.88], vignette: 0.22, grain: 0.03, chromaticAberration: 0 },
    bloom: { strength: 0.25, radius: 0.5, threshold: 0.9 },
  },
  {
    ...meta('bleach-bypass', 'Bleach bypass: low saturation, hard contrast (high-contrast and low-key scenes).'),
    view: 'agx',
    exposureBias: 0,
    params: { saturation: 0.55, contrast: 1.22, shadowTint: neutralTint, highlightTint: neutralTint, vignette: 0.3, grain: 0.045, chromaticAberration: 0 },
    bloom: { strength: 0.15, radius: 0.35, threshold: 1 },
  },
];

/**
 * 1.1.0: the same grades with the bloom calibrated to the Cycles Glare (`model: 'excess'`). 1.0.0 stays published
 * and unchanged (specs pin versions); the reference suite measures both.
 */
const CALIBRATED = ['cinematic-neutral', 'teal-amber', 'cold-scifi', 'warm-interior', 'bleach-bypass'];
for (const id of CALIBRATED) {
  const g = GRADE_PROFILES.find((x) => x.id === id)!;
  GRADE_PROFILES.push({
    ...g,
    ...meta(id, `${g.description} 1.1.0: bloom calibrated to the Cycles Glare (threshold excess).`, 'experimental', '1.1.0'),
    bloom: { ...g.bloom, model: 'excess' },
  });
}

/** The archive grade of style.ts as grade parameters. */
export const LEGACY_GRADE: GradeParams = {
  saturation: archiveGrade.saturation,
  contrast: archiveGrade.contrast,
  shadowTint: [...archiveGrade.shadowTint],
  highlightTint: [...archiveGrade.highlightTint],
  vignette: archiveGrade.vignette,
  grain: archiveGrade.grain,
  chromaticAberration: archiveGrade.chromaticAberration,
  distortion: 0,
};

/**
 * The post stage of a look: its grade, with the camera profile's lens character (vignette, CA, distortion) in place
 * of the grade's own. A camera profile alone keeps the archive grade. undefined = no look post (the production one).
 */
export function lookPost(look: { grade?: GradeProfile; camera?: CameraProfile } | undefined): { params: GradeParams; bloom: BloomSpec } | undefined {
  if (!look?.grade && !look?.camera) return undefined;
  const lens = look.camera;
  return {
    params: { ...(look.grade?.params ?? LEGACY_GRADE), ...(lens ? { vignette: lens.vignette, chromaticAberration: lens.chromaticAberration } : {}), distortion: lens?.distortion ?? 0 },
    bloom: { ...(look.grade?.bloom ?? archiveGrade.bloom) },
  };
}

// ---------------------------------------------------------------- the shared post stage (GLSL transcription)

const f = Math.fround;
const fract = (x: number) => f(x - Math.floor(x));

/** GLSL `hash(vec2)` of ArchiveGradeShader in float32 arithmetic. */
export function grainHash(px: number, py: number): number {
  let x = fract(f(px * f(123.34)));
  let y = fract(f(py * f(456.21)));
  const d = f(f(x * f(x + f(45.32))) + f(y * f(y + f(45.32))));
  x = f(x + d);
  y = f(y + d);
  return fract(f(x * y));
}

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Apply the grade to one display-referred RGB frame (rgb24, rows top to bottom) — the CPU twin of the shader.
 * `frame` seeds grain and glitch; flash/glitch/fade are the per-frame post controls (0 = off).
 */
export function gradeImage(src: Uint8Array, w: number, h: number, frame: number, p: GradeParams, c: { flash?: number; glitch?: number; fade?: number } = {}): Uint8Array {
  const out = new Uint8Array(w * h * 3);
  const flash = Math.min(1, Math.max(0, c.flash ?? 0));
  const glitch = c.glitch ?? 0;
  const fade = Math.min(1, Math.max(0, c.fade ?? 0));
  // texture2D with linear filtering and clamp-to-edge, uv origin bottom-left
  const sample = (u: number, v: number, ch: number) => {
    const x = Math.min(w - 1, Math.max(0, u * w - 0.5));
    const y = Math.min(h - 1, Math.max(0, (1 - v) * h - 0.5));
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(w - 1, x0 + 1);
    const y1 = Math.min(h - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    const at = (xx: number, yy: number) => src[(yy * w + xx) * 3 + ch] / 255;
    return (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
  };
  for (let row = 0; row < h; row++) {
    for (let x = 0; x < w; x++) {
      let u = (x + 0.5) / w;
      let v = 1 - (row + 0.5) / h;
      if (glitch > 0.001) {
        const band = Math.floor(v * 48);
        const r = grainHash(band, Math.floor(frame * 0.5));
        const tear = (r >= 1 - glitch * 0.35 ? 1 : 0) * (grainHash(band, frame) - 0.5) * 0.08 * glitch;
        u += tear;
      }
      if (p.distortion !== 0) {
        const dx = u - 0.5;
        const dy = v - 0.5;
        const k = 1 + p.distortion * (dx * dx + dy * dy) * 2;
        u = 0.5 + dx * k;
        v = 0.5 + dy * k;
      }
      const dx = u - 0.5;
      const dy = v - 0.5;
      const ca = p.chromaticAberration + glitch * 0.008;
      let r = sample(u + dx * ca, v + dy * ca, 0);
      let g = sample(u, v, 1);
      let b = sample(u - dx * ca, v - dy * ca, 2);
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const s = smoothstep(0.15, 0.75, luma);
      r *= p.shadowTint[0] + (p.highlightTint[0] - p.shadowTint[0]) * s;
      g *= p.shadowTint[1] + (p.highlightTint[1] - p.shadowTint[1]) * s;
      b *= p.shadowTint[2] + (p.highlightTint[2] - p.shadowTint[2]) * s;
      r = luma + (r - luma) * p.saturation;
      g = luma + (g - luma) * p.saturation;
      b = luma + (b - luma) * p.saturation;
      r = (r - 0.5) * p.contrast + 0.5;
      g = (g - 0.5) * p.contrast + 0.5;
      b = (b - 0.5) * p.contrast + 0.5;
      const len = Math.hypot(dx, dy * 0.82);
      const vig = smoothstep(0.85, 0.25, len * (1 + p.vignette));
      const vm = 1 + (vig - 1) * p.vignette * 1.6;
      r *= vm;
      g *= vm;
      b *= vm;
      r = r + (1 - r) * flash + flash * 0.4;
      g = g + (0.98 - g) * flash + flash * 0.4;
      b = b + (1 - b) * flash + flash * 0.4;
      if (p.grain > 0) {
        const gr = (grainHash(f(f(u * w) + f(frame * 17)), f(f(v * h) + f(frame * 31))) - 0.5) * p.grain * (0.6 + 0.8 * (1 - Math.abs(luma - 0.45) * 2));
        r += gr;
        g += gr;
        b += gr;
      }
      const k = 1 - fade;
      const o = (row * w + x) * 3;
      out[o] = Math.round(Math.min(1, Math.max(0, r * k)) * 255);
      out[o + 1] = Math.round(Math.min(1, Math.max(0, g * k)) * 255);
      out[o + 2] = Math.round(Math.min(1, Math.max(0, b * k)) * 255);
    }
  }
  return out;
}
