/**
 * Hair render pipeline of the character detail engine (validation only, Stage III Part V, global stage 4): the pure
 * parts of the `npm run detail -- hair-*` commands (src/cli/detail-hair.ts), so that they are tested and the commands
 * only read and write files.
 *
 * - Coordinates: the hair system works in the hair head frame (hair/scalp.ts); blender/detail_views.py reads strand and
 *   mesh files in the head bone's local frame (it multiplies by the posed head bone matrix). boneLocalTransform composes
 *   the two (hair head frame → world → inverse of the bone's world matrix of the same state).
 * - Files: strand levels as `fae` f32 files (N × P × 3 positions, N root widths, N tints, little-endian float32; the
 *   format detail_views.py documents), mesh levels as JSON (positions, triangles, tint, uvs/opacity for cards, alpha).
 * - Render plans for detail_views.py from compact shot specs (`id:style:level:view[:variant]`), with the colour gains of
 *   HAIR_RENDER_CALIBRATION (hair/render-calibration.ts) written per strand file and mesh.
 * - LOD colour: the mean linear colour of the pixels that are hair in two renders (they differ from the bald reference
 *   render of the same view), CIE76 ΔE between a level and L0 (the measure of VISUAL_VALIDATION.md, Hair, LOD colour;
 *   1.0 of this module ports the scratch lodpair.py to the repository's readRgb images).
 */
import { deltaE, linearToLab, srgbToLinear, type Rgb } from '../../../core/look/color.js';
import type { RigidFrame, V3 } from '../contracts.js';
import { colliderToLocal, colliderToWorld, frameToWorld, type HairCollider, type RadialSurface } from './collision.js';
import type { BodyCollider, Capsule, HairDynamics } from './dynamics.js';
import type { ChildBinding, Groom } from './groom.js';
import { buildStrands, type MeshLevel, type StrandLevel } from './representations.js';
import type { ScalpMesh } from './scalp.js';
import { renderGains, type HairLevelName, type LodColourRow, type RenderCalibration } from './render-calibration.js';

/**
 * 1.3.0: sequenceBody (the shoulders, the torso and the foot of the neck a hair sequence collides with).
 * 1.2.0: sequenceStrands (the L0 strands of a dynamics frame, children against childCollidersAt).
 * 1.1.0 (round F): lodLightness (lightness distribution of the shared hair pixels: percentiles, quantile distance,
 * spread, local contrast) and silhouetteIoU beside lodColour; hair-colour reports them.
 */
export const HAIR_PIPELINE_VERSION = '1.3.0';

// ---------------------------------------------------------------------------------------------------------------
// Coordinates

/** Inverse of an affine 4 × 4 (row-major) whose last row is 0 0 0 1. Throws when the 3 × 3 part is singular. */
export function invertAffine(m: ArrayLike<number>): number[] {
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const A = e * i - f * h,
    B = -(d * i - f * g),
    C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18) throw new Error('pipeline: singular bone matrix');
  const r = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
  const t = [m[3], m[7], m[11]];
  return [
    r[0],
    r[1],
    r[2],
    -(r[0] * t[0] + r[1] * t[1] + r[2] * t[2]),
    r[3],
    r[4],
    r[5],
    -(r[3] * t[0] + r[4] * t[1] + r[5] * t[2]),
    r[6],
    r[7],
    r[8],
    -(r[6] * t[0] + r[7] * t[1] + r[8] * t[2]),
    0,
    0,
    0,
    1,
  ];
}

const apply = (m: ArrayLike<number>, p: ArrayLike<number>): V3 => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
  m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
  m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
];

/** Hair head frame → head bone local (what detail_views.py reads) and back, for a bone world matrix (row-major 4 × 4). */
export interface BoneLocalTransform {
  toBone: (p: ArrayLike<number>) => V3;
  toHair: (p: ArrayLike<number>) => V3;
}

export function boneLocalTransform(hairFrame: RigidFrame, boneMatrix: ArrayLike<number>): BoneLocalTransform {
  const inv = invertAffine(boneMatrix);
  const f = hairFrame;
  // the hair frame as a matrix (axes as columns) and its exact inverse: Blender's bone matrices carry a scale of a few
  // ppm, so the frame axes are not exactly unit and a transpose is not the inverse
  const hair = [f.x[0], f.y[0], f.z[0], f.origin[0], f.x[1], f.y[1], f.z[1], f.origin[1], f.x[2], f.y[2], f.z[2], f.origin[2], 0, 0, 0, 1];
  const hairInv = invertAffine(hair);
  return {
    toBone: (p) => apply(inv, frameToWorld(f, p)),
    toHair: (p) => apply(hairInv, apply(boneMatrix, p)),
  };
}

/** Every point of a flat xyz array through a transform. */
export function mapPoints(P: ArrayLike<number>, fn: (p: ArrayLike<number>) => V3): Float64Array {
  const out = new Float64Array(P.length);
  for (let i = 0; i < P.length; i += 3) out.set(fn([P[i], P[i + 1], P[i + 2]]), i);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Files

/** The JSON half of an f32 strand file (detail_views.py strands file, format f32). */
export interface StrandFileHeader {
  frame: 'head';
  format: 'f32';
  count: number;
  points: number;
  /** the binary file, relative to the JSON file */
  data: string;
}

/** Binary body of a strand file: positions (already in the head bone frame), then root widths, then tints. */
export function strandFileData(s: Pick<StrandLevel, 'count' | 'points' | 'width' | 'tint'>, bonePositions: ArrayLike<number>): Float32Array {
  const n = s.count * s.points * 3;
  if (bonePositions.length !== n) throw new Error(`pipeline: ${bonePositions.length} coordinates for ${s.count} × ${s.points} points`);
  const out = new Float32Array(n + 2 * s.count);
  out.set(bonePositions, 0);
  out.set(s.width, n);
  out.set(s.tint, n + s.count);
  return out;
}

/** A strand file read back: positions in the head bone frame, widths and tints. Throws when the sizes disagree. */
export function readStrandData(h: StrandFileHeader, data: Float32Array): { count: number; points: number; positions: Float32Array; width: Float32Array; tint: Float32Array } {
  const n = h.count * h.points * 3;
  if (data.length !== n + 2 * h.count) throw new Error(`pipeline: strand data has ${data.length} floats, expected ${n + 2 * h.count}`);
  return { count: h.count, points: h.points, positions: data.subarray(0, n), width: data.subarray(n, n + h.count), tint: data.subarray(n + h.count) };
}

const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;
const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;

/** A mesh level as a detail_views.py shells file (positions in the head bone frame). Cards carry uvs and per-triangle opacity. */
export function meshFileJson(m: MeshLevel, bonePositions: ArrayLike<number>, perCardTriangles = 0): Record<string, unknown> {
  const o: Record<string, unknown> = { frame: 'head', positions: Array.from(bonePositions, r6), triangles: Array.from(m.triangles), tint: Array.from(m.tint, r4) };
  if (m.representation === 'cards') {
    if (!m.opacity || perCardTriangles <= 0) throw new Error('pipeline: cards need their opacity and the triangles per card');
    o.uvs = Array.from(m.uvs, r4);
    o.opacity = Array.from({ length: m.triangles.length / 3 }, (_, t) => r4(m.opacity![Math.floor(t / perCardTriangles)]));
  }
  if (m.alpha) o.alpha = Array.from(m.alpha, r4);
  return o;
}

// ---------------------------------------------------------------------------------------------------------------
// Render plans

/** The views of the hair renders (VISUAL_VALIDATION.md, Hair): azimuth and elevation in degrees, distance in m, 85 mm. */
export const HAIR_VIEWS = {
  tq: { azimuth: 35, elevation: 8, distance: 0.9 },
  back: { azimuth: 160, elevation: 8, distance: 0.9 },
  side: { azimuth: 90, elevation: 8, distance: 0.9 },
  far: { azimuth: 35, elevation: 8, distance: 3.2 },
  front: { azimuth: 0, elevation: 5, distance: 0.9 },
} as const;
export type HairView = keyof typeof HAIR_VIEWS;

export const HAIR_SHOT_LEVELS = ['L0', 'L1', 'L2', 'L3', 'hybrid', 'none'] as const;
export type HairShotLevel = (typeof HAIR_SHOT_LEVELS)[number];

/** One shot: `id:style:level:view[:variant][:mesh]` (style none = the bald reference; variant = the export's contain tag). */
export interface HairShotSpec {
  id: string;
  style: string;
  level: HairShotLevel;
  view: HairView;
  /** contain tag of the export (`hood`, `helmet`) */
  variant?: string;
  /** draw the container mesh of the export (hood) */
  containerMesh?: boolean;
}

export function parseShotSpec(s: string): HairShotSpec {
  const parts = s.split(':');
  if (parts.length < 4 || parts.length > 6) throw new Error(`pipeline: shot "${s}" is not id:style:level:view[:variant][:mesh]`);
  const [id, style, level, view, ...rest] = parts;
  if (!(HAIR_SHOT_LEVELS as readonly string[]).includes(level)) throw new Error(`pipeline: shot "${s}": unknown level ${level} (${HAIR_SHOT_LEVELS.join(', ')})`);
  if (!(view in HAIR_VIEWS)) throw new Error(`pipeline: shot "${s}": unknown view ${view} (${Object.keys(HAIR_VIEWS).join(', ')})`);
  if (!/^[\w.-]+$/.test(id)) throw new Error(`pipeline: shot id "${id}" (letters, digits, . _ - only)`);
  const mesh = rest.includes('mesh');
  const variant = rest.find((r) => r !== 'mesh' && r !== '');
  return { id, style, level: level as HairShotLevel, view: view as HairView, ...(variant ? { variant } : {}), ...(mesh ? { containerMesh: true } : {}) };
}

/** Base name of an export's files for a style, contain variant and level. */
export const exportBase = (style: string, level: string, variant?: string): string => `${style}${variant ? `-${variant}` : ''}-${level}`;

export interface HairPlanOptions {
  /** directory of the export (absolute paths go into the plan) */
  dir: string;
  /** colour (linear RGB) of each style, from its stats file */
  colours: Readonly<Record<string, V3>>;
  /** object name prefixes hidden in every shot (the catalogue hair of the dressed character) */
  hide: readonly string[];
  samples?: number;
  width?: number;
  height?: number;
  /** gains table (default HAIR_RENDER_CALIBRATION; a candidate table while calibrating) */
  calibration?: RenderCalibration;
}

/** A detail_views.py plan for the shots (strands, meshes, underlayer and their gains per HAIR_RENDER_CALIBRATION). */
export function hairRenderPlan(shots: readonly HairShotSpec[], o: HairPlanOptions): Record<string, unknown> {
  const join = (f: string): string => `${o.dir.replace(/\/+$/, '')}/${f}`;
  const out = shots.map((s) => {
    const v = HAIR_VIEWS[s.view];
    const shot: Record<string, unknown> = { id: s.id, target: 'head', azimuth: v.azimuth, elevation: v.elevation, distance: v.distance, lens: 85, light: 'key', hide: [...o.hide] };
    if (s.style === 'none' || s.level === 'none') return shot;
    const colour = o.colours[s.style];
    if (!colour) throw new Error(`pipeline: no colour for style ${s.style} (no stats file in the export?)`);
    const g = renderGains(s.style, s.level as HairLevelName, o.calibration);
    const tint = g.meshSpecularTint ? { specularTint: true } : {};
    const base = join(exportBase(s.style, s.level, s.variant));
    const strands: Record<string, unknown>[] = [];
    const shells: Record<string, unknown>[] = [];
    const under = { file: `${base}-underlayer.json`, colour, kind: 'underlayer', gain: g.underlayer };
    if (s.level === 'L0' || s.level === 'L1') {
      strands.push({ file: `${base}-strands.json`, colour, gain: g.strands });
      shells.push(under);
    } else if (s.level === 'L2') {
      shells.push({ file: `${base}-mesh.json`, colour, kind: 'cards', gain: g.mesh, ...tint }, under);
    } else if (s.level === 'L3') {
      shells.push({ file: `${base}-mesh.json`, colour, kind: 'envelope', gain: g.mesh, ...tint });
    } else {
      strands.push({ file: `${base}-strands.json`, colour, gain: g.strands });
      shells.push({ file: `${base}-mesh.json`, colour, kind: 'cards', gain: g.mesh, ...tint }, under);
    }
    if (s.containerMesh) shells.push({ file: join(`${s.style}-${s.variant ?? 'hood'}-container-mesh.json`), colour: [0.5, 0.52, 0.55], kind: 'plain' });
    return { ...shot, strands, shells };
  });
  return { samples: o.samples ?? 24, width: o.width ?? 480, height: o.height ?? 480, shots: out };
}

// ---------------------------------------------------------------------------------------------------------------
// LOD colour

/** 8-bit RGB pixels (readRgb's RgbImage shape). */
export interface Pixels {
  width: number;
  height: number;
  data: ArrayLike<number>;
}

/** Hair pixels: where an image differs from the bald reference by more than `threshold` (sum of |ΔsRGB| / 255). */
export function hairMask(bald: Pixels, img: Pixels, threshold = HAIR_COLOUR_THRESHOLD): Uint8Array {
  if (bald.width !== img.width || bald.height !== img.height) throw new Error(`pipeline: ${img.width}×${img.height} against a ${bald.width}×${bald.height} reference`);
  const n = bald.width * bald.height;
  const m = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const d = Math.abs(img.data[3 * i] - bald.data[3 * i]) + Math.abs(img.data[3 * i + 1] - bald.data[3 * i + 1]) + Math.abs(img.data[3 * i + 2] - bald.data[3 * i + 2]);
    m[i] = d / 255 > threshold ? 1 : 0;
  }
  return m;
}

/** Threshold of hairMask (sum of the absolute sRGB differences / 255), as the scratch lodpair.py of Part V. */
export const HAIR_COLOUR_THRESHOLD = 0.12;

export interface LodColour {
  /** pixels that are hair in both renders */
  pixels: number;
  /** mean linear colour of those pixels at L0 and at the level */
  l0: Rgb;
  level: Rgb;
  /** L0 ÷ level per channel (> 1: the level is lighter) */
  ratio: Rgb;
  /** CIE76 ΔE*ab between the two means */
  deltaE: number;
  /** L* of each */
  lightness: [number, number];
}

/** Mean colour of the shared hair pixels of a level render against the L0 render of the same view (bald reference). */
export function lodColour(bald: Pixels, l0: Pixels, level: Pixels, threshold = HAIR_COLOUR_THRESHOLD): LodColour {
  const a = hairMask(bald, l0, threshold),
    b = hairMask(bald, level, threshold);
  const s0: Rgb = [0, 0, 0],
    s1: Rgb = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    if (!a[i] || !b[i]) continue;
    n++;
    for (let k = 0; k < 3; k++) {
      s0[k] += srgbToLinear(l0.data[3 * i + k] / 255);
      s1[k] += srgbToLinear(level.data[3 * i + k] / 255);
    }
  }
  if (!n) throw new Error('pipeline: no pixel is hair in both renders');
  const m0 = s0.map((v) => v / n) as Rgb,
    m1 = s1.map((v) => v / n) as Rgb;
  return { pixels: n, l0: m0, level: m1, ratio: m0.map((v, k) => v / m1[k]) as Rgb, deltaE: deltaE(m0, m1), lightness: [linearToLab(m0)[0], linearToLab(m1)[0]] };
}

// ---------------------------------------------------------------------------------------------------------------
// LOD lightness distribution and silhouette (1.1.0)

/** L* percentiles reported by lodLightness. */
export const LIGHTNESS_PERCENTILES = [5, 10, 25, 50, 75, 90, 95] as const;
/** Side of the square tiles of the local contrast (px). */
export const LIGHTNESS_TILE = 8;

export interface LodLightness {
  /** pixels that are hair in both renders */
  pixels: number;
  /** L* at LIGHTNESS_PERCENTILES of the shared hair pixels: L0, then the level */
  l0: number[];
  level: number[];
  /**
   * mean |L*(L0) − L*(level)| over the 1st … 99th percentiles of the two L* distributions: their 1-Wasserstein
   * distance (L* units). 0 when the level has L0's distribution of lightness; a level with the same mean but a flatter,
   * more even look (L3 against dark strands with highlights) is far from 0 although its mean colour matches
   */
  quantileDistance: number;
  /** p90 − p10 of L* (the spread of the lightness): L0, level */
  spread: [number, number];
  /**
   * local contrast: the mean over LIGHTNESS_TILE-square tiles at least half shared hair pixels of the L* standard
   * deviation of those pixels (strand texture: grooves and highlights). L0, level
   */
  localContrast: [number, number];
  /** tiles that entered localContrast */
  tiles: number;
}

const lightnessOf = (img: Pixels, i: number): number => linearToLab([srgbToLinear(img.data[3 * i] / 255), srgbToLinear(img.data[3 * i + 1] / 255), srgbToLinear(img.data[3 * i + 2] / 255)])[0];

/** The q-quantile (0..1) of sorted values, linear between ranks. */
export function quantileOf(sorted: ArrayLike<number>, q: number): number {
  if (!sorted.length) return NaN;
  const x = Math.min(1, Math.max(0, q)) * (sorted.length - 1);
  const i = Math.floor(x),
    f = x - i;
  return i + 1 < sorted.length ? sorted[i] * (1 - f) + sorted[i + 1] * f : sorted[i];
}

/**
 * The lightness distribution of the shared hair pixels of a level render against L0 of the same view (bald reference
 * as lodColour): percentiles, quantile distance, spread and local contrast of CIE L*. lodColour compares means only,
 * which a flat envelope can match while it reads flatter and more even than L0 (round C renders).
 */
export function lodLightness(bald: Pixels, l0: Pixels, level: Pixels, threshold = HAIR_COLOUR_THRESHOLD, tile = LIGHTNESS_TILE): LodLightness {
  const a = hairMask(bald, l0, threshold),
    b = hairMask(bald, level, threshold);
  const L0: number[] = [],
    L1: number[] = [];
  for (let i = 0; i < a.length; i++) {
    if (!a[i] || !b[i]) continue;
    L0.push(lightnessOf(l0, i));
    L1.push(lightnessOf(level, i));
  }
  if (!L0.length) throw new Error('pipeline: no pixel is hair in both renders');
  const s0 = Float64Array.from(L0).sort(),
    s1 = Float64Array.from(L1).sort();
  let qd = 0;
  for (let q = 1; q <= 99; q++) qd += Math.abs(quantileOf(s0, q / 100) - quantileOf(s1, q / 100));
  const contrast = (img: Pixels): [number, number] => {
    let sum = 0,
      n = 0;
    for (let ty = 0; ty + tile <= img.height; ty += tile)
      for (let tx = 0; tx + tile <= img.width; tx += tile) {
        const v: number[] = [];
        for (let y = ty; y < ty + tile; y++)
          for (let x = tx; x < tx + tile; x++) {
            const i = y * img.width + x;
            if (a[i] && b[i]) v.push(lightnessOf(img, i));
          }
        if (v.length < (tile * tile) / 2) continue;
        const m = v.reduce((p, c) => p + c, 0) / v.length;
        sum += Math.sqrt(v.reduce((p, c) => p + (c - m) ** 2, 0) / v.length);
        n++;
      }
    return [n ? sum / n : NaN, n];
  };
  const [c0, tiles] = contrast(l0),
    [c1] = contrast(level);
  const pct = (s: Float64Array): number[] => LIGHTNESS_PERCENTILES.map((p) => quantileOf(s, p / 100));
  return {
    pixels: L0.length,
    l0: pct(s0),
    level: pct(s1),
    quantileDistance: qd / 99,
    spread: [quantileOf(s0, 0.9) - quantileOf(s0, 0.1), quantileOf(s1, 0.9) - quantileOf(s1, 0.1)],
    localContrast: [c0, c1],
    tiles,
  };
}

/**
 * Silhouette agreement of a level with L0 in the same view: intersection over union of their hair masks (pixels that
 * differ from the bald reference, hairMask). 1 = the same pixels are hair.
 */
export function silhouetteIoU(bald: Pixels, l0: Pixels, level: Pixels, threshold = HAIR_COLOUR_THRESHOLD): { iou: number; l0: number; level: number } {
  const a = hairMask(bald, l0, threshold),
    b = hairMask(bald, level, threshold);
  let i = 0,
    u = 0,
    na = 0,
    nb = 0;
  for (let k = 0; k < a.length; k++) {
    if (a[k] && b[k]) i++;
    if (a[k] || b[k]) u++;
    na += a[k];
    nb += b[k];
  }
  return { iou: u ? i / u : 1, l0: na, level: nb };
}

/** A row of `hair-colour`: the shot's style (or style-variant), level and view with what lodColour measured. */
export interface LodColourRecord extends LodColourRow {
  pixels: number;
  l0Colour: Rgb;
  levelColour: Rgb;
  lightness: [number, number];
  /** 1.1.0: lodLightness of the same pair */
  distribution?: LodLightness;
  /** 1.1.0: silhouetteIoU of the same pair */
  silhouette?: { iou: number; l0: number; level: number };
}

/**
 * The hair-colour row of a measured level. The level's name stays the name (1.0.0 of the command spread the
 * measurement over it, whose `level` is the level's colour: calibrationStep then filed gains under colours).
 */
export function lodColourRecord(base: string, level: string, view: string, r: LodColour): LodColourRecord {
  return { base, level, view, pixels: r.pixels, l0Colour: r.l0, levelColour: r.level, ratio: r.ratio, deltaE: r.deltaE, lightness: r.lightness };
}

/**
 * The body of a hair sequence in one frame (world): the shoulder capsules (collision.ts shoulderCapsules) and the upper arms
 * (torso.ts armCapsules, carried by their bones) of that frame, `limbs`, and what the chest carries,
 * `onChest` in the frame `chest`: the trunk (torso.ts trunkSurface) and the neck as it stands on the chest. The neck is
 * there twice, for the head carries its own copy with the head's solids: a head pitched back tilts that one off the foot of
 * the neck, and hair that lay through the place it had left never came to rest (e2e-03, hood, 3.5 mm a frame for ever).
 */
export function sequenceBody(limbs: readonly Capsule[], onChest: { trunk: RadialSurface; neck: Capsule | null }, chest: RigidFrame): BodyCollider[] {
  return [...limbs, colliderToWorld(onChest.trunk, chest), ...(onChest.neck ? [colliderToWorld(onChest.neck, chest)] : [])];
}

/**
 * The colliders to grow the groom of a dynamics sequence against: the head-frame solids the sequence gives the dynamics
 * and its frame-0 body (world) in the frame-0 hair head frame. The dynamics settles the groom against these
 * before frame 0 (hair dynamics 1.3.0, settled start); a groom grown without the shoulders settled onto them (long hair,
 * still head: 139 mm before frame 0 and never back after a hood came down), so the groom must already rest on the body.
 */
export function sequenceGroomColliders(headSolids: readonly HairCollider[], body0: readonly BodyCollider[], head0: RigidFrame): HairCollider[] {
  return [...headSolids, ...body0.map((c) => colliderToLocal(c, head0))];
}

/**
 * The L0 strands of frame f of a hair dynamics sequence (head frame): the simulated guides and their children,
 * resolved against childCollidersAt(f), the colliders the children follow their guides with (while a hood goes up the
 * eased, widened container and its open exits). Against collidersAt(f) the children were put into the hood at once in
 * the frame it went up while their guides moved less than 1 mm (dynamics 1.4.0). Clipping is still measured against
 * collidersAt(f).
 */
export function sequenceStrands(d: Pick<HairDynamics, 'frame' | 'childCollidersAt'>, f: number, inp: { groom: Groom; binding: ChildBinding; scalp: ScalpMesh }): StrandLevel {
  return buildStrands({ groom: inp.groom, binding: inp.binding, scalp: inp.scalp, guides: d.frame(f).local, colliders: d.childCollidersAt(f) });
}
