/**
 * Visual benchmark: regression rules (internal Stage 2 Part III, global stage 3;
 * docs/character-system/VISUAL_QUALITY_BENCHMARK.md).
 *
 * The benchmark renders fixed views of a character (visual_benchmark.py). This module compares a run with an earlier
 * one, shot by shot, from small image statistics. It answers "did the picture change, and where", never "is it good":
 * visual quality (C11, C15) is judged by a person. A changed shot is a review item, not a failure. Pure.
 */

export interface ShotStats {
  name: string;
  /** mean colour 0..1 */
  mean: [number, number, number];
  /** a downscaled luminance thumbnail (row-major), 0..1 */
  thumb: number[];
  thumbSize: [number, number];
}

/** New tolerances (estimates). Cycles with a fixed seed and denoising repeats to well inside them on one machine. */
export const REGRESSION_TOLERANCE = {
  /** mean absolute luminance difference of the thumbnails */
  meanAbs: 0.01,
  /** fraction of thumbnail pixels that changed by more than `pixel` */
  changedFraction: 0.01,
  pixel: 0.1,
} as const;

export type ShotVerdict = 'unchanged' | 'changed' | 'new' | 'missing';

export interface ShotComparison {
  name: string;
  verdict: ShotVerdict;
  meanAbs?: number;
  changedFraction?: number;
  /** where the change is: bounding box of changed pixels as fractions of the frame [x0, y0, x1, y1] */
  region?: [number, number, number, number];
}

export function compareShot(cur: ShotStats, ref: ShotStats): ShotComparison {
  if (cur.thumbSize[0] !== ref.thumbSize[0] || cur.thumbSize[1] !== ref.thumbSize[1]) return { name: cur.name, verdict: 'changed', meanAbs: 1, changedFraction: 1 };
  const [w, h] = cur.thumbSize;
  let sum = 0;
  let changed = 0;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < cur.thumb.length; i++) {
    const d = Math.abs(cur.thumb[i]! - ref.thumb[i]!);
    sum += d;
    if (d > REGRESSION_TOLERANCE.pixel) {
      changed++;
      const x = i % w;
      const y = Math.floor(i / w);
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  const meanAbs = Math.round((sum / cur.thumb.length) * 1e4) / 1e4;
  const changedFraction = Math.round((changed / cur.thumb.length) * 1e4) / 1e4;
  const same = meanAbs <= REGRESSION_TOLERANCE.meanAbs && changedFraction <= REGRESSION_TOLERANCE.changedFraction;
  return {
    name: cur.name,
    verdict: same ? 'unchanged' : 'changed',
    meanAbs,
    changedFraction,
    ...(changed ? { region: [x0 / w, y0 / h, (x1 + 1) / w, (y1 + 1) / h].map((v) => Math.round(v * 100) / 100) as [number, number, number, number] } : {}),
  };
}

/** Compare a run with a reference run. Shots only in one of them are reported, never dropped. */
export function compareRuns(cur: ShotStats[], ref: ShotStats[]): ShotComparison[] {
  const byName = new Map(ref.map((s) => [s.name, s]));
  const out = cur.map((s) => (byName.has(s.name) ? compareShot(s, byName.get(s.name)!) : { name: s.name, verdict: 'new' as const }));
  for (const r of ref) if (!cur.some((s) => s.name === r.name)) out.push({ name: r.name, verdict: 'missing' });
  return out;
}

/** The benchmark's coverage of the brief's scene list (§13.1): what each scene is, or why it is not rendered. */
export const BENCHMARK_SCENES: Array<{ scene: string; shots: string; status: 'rendered' | 'elsewhere' | 'not rendered'; note: string }> = [
  { scene: 'full-body view', shots: 'studio-full-front, studio-full-34, studio-full-back; side/top/back-full-34', status: 'rendered', note: '' },
  { scene: 'facial portrait', shots: 'studio/side/top/back-portrait, -portrait-34', status: 'rendered', note: '' },
  { scene: 'close-up of hands', shots: '*-hand-left', status: 'rendered', note: 'left hand only' },
  { scene: 'feet', shots: 'studio-feet', status: 'rendered', note: '' },
  { scene: 'clothing material close-up', shots: 'studio-torso', status: 'rendered', note: '' },
  { scene: 'multi-layer clothing', shots: 'all views of a layered character', status: 'rendered', note: 'depends on the character' },
  {
    scene: 'character with equipment',
    shots: 'all views of a character with equipment',
    status: 'not rendered',
    note: 'no equipment mesh is integrated: sockets are measured, not dressed (EQUIPMENT in CLOTHING_FIT_SYSTEM.md)',
  },
  { scene: 'hands holding objects', shots: '-', status: 'not rendered', note: 'solved grasps are not drawn by either renderer yet (GRASP_ADAPTATION_ENGINE.md)' },
  { scene: 'character variants', shots: 'the same benchmark on each variant', status: 'rendered', note: 'one run per variant' },
  { scene: 'Cycles versus Three.js', shots: '-', status: 'elsewhere', note: 'generated-in-production.jpg (Part II) and the exchange Three.js probe; not part of this tool' },
  { scene: 'geometry and topology inspection', shots: 'wire-full-34, wire-portrait-34', status: 'rendered', note: 'wireframe over the model' },
  { scene: 'UV inspection', shots: 'uv-full-34, uv-portrait-34', status: 'rendered', note: 'checker in UV space' },
  { scene: 'deformation-readiness inspection', shots: 'posture-*', status: 'rendered', note: 'C10 poses; the numbers are C10 and the appearance per-pose checks' },
  { scene: 'static posture comparison', shots: 'posture-stand, posture-sit, posture-overhead', status: 'rendered', note: 'no seat or prop is drawn' },
  { scene: 'age-related geometry comparison', shots: 'the same benchmark on bodies of different ages', status: 'rendered', note: 'one run per age' },
];
