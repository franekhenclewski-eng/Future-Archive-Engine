/**
 * Screen-space level of detail (Stage III Part V, §3; global stage 4): per-component thresholds in projected pixels and
 * a per-shot LOD schedule with hysteresis, a minimum hold, prewarm and single-step crossfades.
 *
 * The schedule is a pure function of the whole shot (every frame's screen size, visibility state and relevance): the
 * level of frame f may depend on later frames (the hold and prewarm look ahead), so it is computed for the shot and
 * read by frame (lodAt). Reading frames in any order gives the same levels as reading them in sequence; nothing is
 * remembered between calls.
 */
import { DETAIL_COMPONENTS, LOD_LEVELS, type DetailComponent, type LodLevel, type Relevance, type VisibilityState } from './contracts.js';

// ---------------------------------------------------------------------------------------------------------------
// Thresholds

/**
 * A level is used when the finest feature it adds spans at least PX_PER_FEATURE pixels (two pixels: the sampling
 * limit below which a feature cannot be resolved and only aliases). With D the diameter of the component's largest
 * proxy sphere (visibility.ts, e2e-01 scale) and f_k the feature size level k adds, the threshold of level k is
 * px_k = PX_PER_FEATURE · D / f_k (projected diameter of the sphere). Feature sizes are anatomical/material
 * estimates, listed per component; the thresholds follow from them.
 */
export const PX_PER_FEATURE = 2;

export interface LodBasis {
  /** diameter of the component's largest proxy sphere (m) */
  diameter: number;
  /** feature size added by L0, L1, L2 (m) */
  features: [number, number, number];
  /** what each level adds */
  basis: string;
}

export const LOD_BASIS: Readonly<Record<DetailComponent, LodBasis>> = {
  'face-skin': { diameter: 0.228, features: [0.0005, 0.002, 0.008], basis: 'L0 pores and fine wrinkles ~0.5 mm; L1 lip, eyelid and crease edges ~2 mm; L2 nose, brow and cheek forms ~8 mm' },
  eyes: { diameter: 0.038, features: [0.0005, 0.003, 0.0115], basis: 'per eye. L0 iris fibres and limbal ring ~0.5 mm; L1 pupil and catchlight ~3 mm; L2 the iris disc ~11.5 mm' },
  eyelashes: { diameter: 0.032, features: [0.0004, 0.0015, 0.003], basis: 'per side. L0 single lashes ~0.4 mm apart; L1 lash clumps ~1.5 mm; L2 the lash line as a band ~3 mm' },
  eyebrows: { diameter: 0.06, features: [0.0005, 0.002, 0.006], basis: 'per side. L0 single hairs ~0.5 mm apart; L1 hair groups ~2 mm; L2 the brow shape ~6 mm' },
  teeth: { diameter: 0.118, features: [0.001, 0.004, 0.015], basis: 'L0 tooth edges and gaps ~1 mm; L1 single teeth ~4 mm; L2 the dental arch ~15 mm' },
  tongue: { diameter: 0.098, features: [0.001, 0.005, 0.015], basis: 'L0 papillae and surface ~1 mm; L1 tongue shape ~5 mm; L2 a mass ~15 mm' },
  'oral-cavity': { diameter: 0.118, features: [0.002, 0.006, 0.02], basis: 'L0 gum line and palate ridges ~2 mm; L1 cavity shape ~6 mm; L2 a dark volume ~20 mm' },
  scalp: { diameter: 0.226, features: [0.001, 0.004, 0.015], basis: 'L0 follicles and stubble ~1 mm; L1 hairline shape ~4 mm; L2 skull form ~15 mm' },
  hair: { diameter: 0.262, features: [0.001, 0.004, 0.012], basis: 'short02 sphere. L0 strand groups ~1 mm (strands); L1 clumps ~4 mm (cards); L2 clump masses ~12 mm (shell)' },
  ears: { diameter: 0.102, features: [0.001, 0.004, 0.01], basis: 'per ear. L0 helix and antihelix folds ~1 mm; L1 ear folds ~4 mm; L2 ear outline ~10 mm' },
  'body-skin': { diameter: 1.034, features: [0.002, 0.01, 0.04], basis: 'leg sphere. L0 skin relief ~2 mm; L1 muscle and joint forms ~10 mm; L2 limb silhouettes ~40 mm' },
  hands: { diameter: 0.22, features: [0.001, 0.008, 0.03], basis: 'per hand. L0 knuckle creases and nails ~1 mm; L1 separate fingers ~8 mm; L2 a mitten ~30 mm' },
  feet: { diameter: 0.28, features: [0.002, 0.01, 0.04], basis: 'per foot. L0 toes and nails ~2 mm; L1 foot shape ~10 mm; L2 a block ~40 mm' },
  clothing: { diameter: 1.034, features: [0.002, 0.01, 0.04], basis: 'leg sphere. L0 weave and stitching ~2 mm; L1 folds ~10 mm; L2 silhouette ~40 mm' },
  equipment: { diameter: 0.338, features: [0.001, 0.005, 0.02], basis: 'helmet sphere. L0 panel lines and fasteners ~1 mm; L1 visor frame and parts ~5 mm; L2 the shell form ~20 mm' },
  accessories: { diameter: 0.16, features: [0.0005, 0.002, 0.008], basis: 'glasses sphere. L0 hinges and frame edges ~0.5 mm; L1 the frame ~2 mm; L2 the lenses ~8 mm' },
};

/** Pixel thresholds [L0, L1, L2] of each component (projected diameter of its largest proxy sphere, rounded). */
export const LOD_THRESHOLDS: Readonly<Record<DetailComponent, [number, number, number]>> = Object.fromEntries(
  DETAIL_COMPONENTS.map((c) => {
    const b = LOD_BASIS[c];
    return [c, b.features.map((f) => Math.round((PX_PER_FEATURE * b.diameter) / f)) as [number, number, number]];
  }),
) as Record<DetailComponent, [number, number, number]>;

const LEVELS: readonly LodLevel[] = ['L0', 'L1', 'L2', 'L3'];
/** 0 = finest (L0) … 3 = L3, 4 = off */
export const levelRank = (l: LodLevel): number => LOD_LEVELS.indexOf(l);
export const isFiner = (a: LodLevel, b: LodLevel): boolean => levelRank(a) < levelRank(b);

/** Level for a screen size without hysteresis. */
export function levelForPx(component: DetailComponent, px: number, thresholds = LOD_THRESHOLDS[component]): LodLevel {
  for (let k = 0; k < 3; k++) if (px >= thresholds[k]) return LEVELS[k];
  return 'L3';
}

// ---------------------------------------------------------------------------------------------------------------
// Schedule

export interface LodFrameInput {
  screenPx: number;
  state: VisibilityState;
  relevance: Relevance;
  /** draw a low-detail proxy although hidden (shadow, reflection, occlusion); default relevance.shadow || reflection */
  proxy?: boolean;
  /** the component does not exist at this frame (an item taken off): nothing can be drawn, the hold does not apply */
  absent?: boolean;
  /**
   * the component is sealed at this frame (inside an opaque worn item or behind closed lips: ComponentVisibility
   * `enclosed`). That is a discrete, certain state, not a noisy visibility estimate: nothing is drawn and the hold does
   * not apply
   */
  sealed?: boolean;
}

export interface LodOptions {
  /** relative band around each threshold: enter a finer level above t·(1+h), leave it below t·(1−h) */
  hysteresis: number;
  /**
   * a run of frames wanting a coarser level (or off) than the frames around it that is shorter than this keeps the
   * finer level (also at the start and end of the shot); a longer run takes its level from its first frame
   */
  holdFrames: number;
  /** a finer level needed within this many frames is prewarmed (prepared, not drawn) */
  prewarmFrames: number;
  /** a transition between two adjacent levels crossfades over this many frames */
  crossfadeFrames: number;
  /** thresholds override [L0, L1, L2] px */
  thresholds?: [number, number, number];
}

/**
 * Defaults at 24–30 fps: ±15 % hysteresis (a slow dolly through a threshold does not toggle on sub-pixel noise),
 * 8 frames hold (~0.3 s: a visibility flip of up to 7 frames never changes the level, wherever it falls in the shot),
 * 12 frames prewarm (~0.5 s to load or build a level), 6 frames crossfade (~0.2 s, below the time a level change
 * reads as a pop).
 */
export const LOD_DEFAULTS: LodOptions = Object.freeze({ hysteresis: 0.15, holdFrames: 8, prewarmFrames: 12, crossfadeFrames: 6 });

const isInt = (x: unknown, min: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= min;

/**
 * Defaults merged with `options` and validated. An option given as undefined is the same as an option left out (it
 * does not override the default). Invalid values throw; nothing is clamped.
 */
export function resolveLodOptions(options: Partial<LodOptions> = {}): LodOptions {
  const given = Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) as Partial<LodOptions>;
  const o: LodOptions = { ...LOD_DEFAULTS, ...given };
  const bad: string[] = [];
  if (typeof o.hysteresis !== 'number' || !(o.hysteresis >= 0 && o.hysteresis < 1)) bad.push(`hysteresis ${o.hysteresis} (0 ≤ h < 1)`);
  if (!isInt(o.holdFrames, 1)) bad.push(`holdFrames ${o.holdFrames} (integer ≥ 1)`);
  if (!isInt(o.crossfadeFrames, 1)) bad.push(`crossfadeFrames ${o.crossfadeFrames} (integer ≥ 1)`);
  if (!isInt(o.prewarmFrames, 0)) bad.push(`prewarmFrames ${o.prewarmFrames} (integer ≥ 0)`);
  if (o.thresholds !== undefined) {
    const t = o.thresholds;
    if (!Array.isArray(t) || t.length !== 3 || !t.every((x) => Number.isFinite(x) && x > 0) || !(t[0] > t[1] && t[1] > t[2]))
      bad.push(`thresholds ${JSON.stringify(t)} (three finite px values, L0 > L1 > L2 > 0)`);
  }
  for (const k of Object.keys(given)) if (!['hysteresis', 'holdFrames', 'prewarmFrames', 'crossfadeFrames', 'thresholds'].includes(k)) bad.push(`unknown option ${k}`);
  if (bad.length) throw new Error(`lod: invalid options: ${bad.join('; ')}`);
  return o;
}

/**
 * Whole-shot debounce (pure). `rank` orders values from finest (low) to coarsest (high). A maximal run of frames whose
 * value is coarser than the value on each side of it (a dip), shorter than `minRun`, takes the coarser of its two
 * neighbours; a dip at the start or end of the shot, or next to a hard frame, takes its one neighbour. Hard frames
 * keep their value and end runs (nothing is carried across them). Repeated until nothing changes; values only become
 * finer, so it terminates. The result does not depend on the order frames are read in, and a dip of a given length is
 * treated the same wherever it falls in the shot.
 */
export function fillShortRuns<T>(seq: readonly T[], hard: readonly boolean[], minRun: number, rank: (x: T) => number): T[] {
  const n = seq.length;
  if (hard.length !== n) throw new Error(`lod: ${hard.length} hard flags for ${n} frames`);
  const out = [...seq];
  for (;;) {
    const fills: Array<[number, number, T]> = [];
    let f = 0;
    while (f < n) {
      if (hard[f]) {
        f++;
        continue;
      }
      const k = rank(out[f]);
      let e = f + 1;
      while (e < n && !hard[e] && rank(out[e]) === k) e++;
      const hasL = f > 0 && !hard[f - 1];
      const hasR = e < n && !hard[e];
      if (e - f < minRun && (hasL || hasR) && (!hasL || rank(out[f - 1]) < k) && (!hasR || rank(out[e]) < k)) {
        const fill = !hasR ? out[f - 1] : !hasL ? out[e] : rank(out[f - 1]) >= rank(out[e]) ? out[f - 1] : out[e];
        fills.push([f, e, fill]);
      }
      f = e;
    }
    if (!fills.length) return out;
    for (const [s, e, v] of fills) for (let g = s; g < e; g++) out[g] = v;
  }
}

export interface LodFrame {
  /** level drawn (the crossfade target while blend < 1) */
  level: LodLevel;
  /** crossfade weight towards `level` from the previous level (1 = settled) */
  blend: number;
  /** a finer level is being prepared for a frame within the prewarm window */
  prewarm: boolean;
  /** level the frame wants (screen size with hysteresis, before hold and crossfade) */
  target: LodLevel;
}

const DRAWN: readonly VisibilityState[] = ['visible', 'partial', 'through-transparent'];

/** Per-frame LOD of one component over a whole shot (pure). */
export function lodSchedule(component: DetailComponent, perFrame: readonly LodFrameInput[], options: Partial<LodOptions> = {}): LodFrame[] {
  const o = resolveLodOptions(options);
  const T = o.thresholds ?? LOD_THRESHOLDS[component];
  const n = perFrame.length;
  for (let f = 0; f < n; f++) {
    const px = perFrame[f].screenPx;
    if (!Number.isFinite(px) || px < 0) throw new Error(`lod: ${component} frame ${f}: screen size ${px} (finite, ≥ 0)`);
  }
  // 1. wanted level with hysteresis (sequential state: the band index; it restarts after frames where the component
  //    does not exist, whose screen size of 0 is not a measurement)
  const target: LodLevel[] = new Array(n);
  const hard: boolean[] = new Array(n);
  let band: number | null = null;
  for (let f = 0; f < n; f++) {
    const x = perFrame[f];
    hard[f] = !!(x.absent || x.sealed);
    if (x.absent) {
      band = null;
      target[f] = 'off';
      continue;
    }
    const px = x.screenPx;
    const drawn = DRAWN.includes(x.state);
    const proxy = !drawn && (x.proxy ?? (x.relevance.shadow || x.relevance.reflection));
    if (band === null) band = levelRank(levelForPx(component, px, T));
    else {
      while (band > 0 && px > T[band - 1] * (1 + o.hysteresis)) band--;
      while (band < 3 && px < T[band] * (1 - o.hysteresis)) band++;
    }
    target[f] = x.sealed ? 'off' : drawn ? LEVELS[band] : proxy ? 'L3' : 'off';
  }
  // 2. hold: a coarser dip shorter than holdFrames keeps the finer level around it (fillShortRuns); absent and sealed
  //    frames are certain, so they are never held and end runs
  const held = fillShortRuns(target, hard, o.holdFrames, levelRank);
  // 3. crossfade: one level step per transition, each over crossfadeFrames; appearing and disappearing are immediate
  const level: LodLevel[] = new Array(n);
  const blend: number[] = new Array(n);
  let start = -Infinity;
  for (let f = 0; f < n; f++) {
    const goal = held[f];
    const prev = f > 0 ? level[f - 1] : goal;
    if (f === 0 || goal === 'off' || prev === 'off') {
      level[f] = goal;
      blend[f] = 1;
      start = -Infinity;
      continue;
    }
    if (f - start < o.crossfadeFrames) {
      level[f] = prev;
      blend[f] = (f - start + 1) / o.crossfadeFrames;
      continue;
    }
    if (goal !== prev) {
      const step = isFiner(goal, prev) ? -1 : 1;
      level[f] = LEVELS[levelRank(prev) + step];
      start = f;
      blend[f] = 1 / o.crossfadeFrames;
    } else {
      level[f] = prev;
      blend[f] = 1;
    }
  }
  // 4. prewarm: a finer level drawn within the window
  const out: LodFrame[] = new Array(n);
  for (let f = 0; f < n; f++) {
    let pre = false;
    for (let g = f + 1; g <= Math.min(n - 1, f + o.prewarmFrames) && !pre; g++) pre = isFiner(level[g], level[f]);
    out[f] = { level: level[f], blend: blend[f], prewarm: pre, target: target[f] };
  }
  return out;
}

/**
 * The LOD of one frame: the shot's schedule read at `frame` (a fresh copy). Nothing is memoised: the schedule is
 * recomputed from the input on every call (linear in the shot length), so a changed input is always seen and a caller
 * cannot alter what later calls return. To read many frames, call lodSchedule once.
 */
export function lodAt(component: DetailComponent, perFrame: readonly LodFrameInput[], frame: number, options: Partial<LodOptions> = {}): LodFrame {
  if (!Number.isInteger(frame) || frame < 0 || frame >= perFrame.length) throw new Error(`lod: frame ${frame} outside the shot (0..${perFrame.length - 1})`);
  return { ...lodSchedule(component, perFrame, options)[frame] };
}

/** Transitions and the largest level step between adjacent frames of a schedule (for reports and tests). */
export function lodTransitions(s: readonly LodFrame[]): { changes: number; maxStep: number; prewarmFrames: number } {
  let changes = 0;
  let maxStep = 0;
  for (let f = 1; f < s.length; f++) {
    if (s[f].level !== s[f - 1].level) changes++;
    if (s[f].level !== 'off' && s[f - 1].level !== 'off') maxStep = Math.max(maxStep, Math.abs(levelRank(s[f].level) - levelRank(s[f - 1].level)));
  }
  return { changes, maxStep, prewarmFrames: s.filter((x) => x.prewarm).length };
}
