/**
 * Colour gains of the hair levels in the validation renders (blender/detail_views.py), one versioned table.
 *
 * detail_views.py draws strands (L0, L1, the hybrid's guides) with the Principled Hair BSDF and the meshes (L2 cards,
 * L3 envelope, the underlayer) with the Principled BSDF. The same spec colour does not give the same rendered colour
 * on the two, nor on every style (density, curl and the light between strands differ), so each level of each style has
 * its gain: the spec colour × gain is what the renderer gets (for strands before HAIR_COLOUR_EXPONENT). The gains
 * are calibrated from renders so that the mean colour of the shared hair pixels of every level matches L0 of the same
 * style (CIE76 ΔE, pipeline.ts lodColour) at three-quarter and far distance; `measured` keeps what the last calibration
 * render gave. A renderer other than detail_views.py needs its own table.
 *
 * Before this table (detail_views.py 1.4.0) every mesh used one MESH_HAIR_GAIN 0.65 and strands 1: long hair at L2, L3
 * and hybrid rendered 16–35 % lighter than L0 (VISUAL_VALIDATION.md, Hair, LOD colour; ΔE 5.9–6.0, bob and braid 7–8.6).
 *
 * 1.0.0 (round C): meshes take one gain for the three channels and a specular of the hair's hue (meshSpecularTint): with
 * the white sheen, per-channel gains that matched the mean colour gave the envelope a saturated red-brown base (seen in
 * the renders). Ponytail keeps per-channel gains without the tint (`exceptions` and `source` say why). Every L1 and L3
 * and the L2 / hybrid of afro, long and ponytail are within ΔE 3 of L0 at both views; the L2 / hybrid of bob, braid,
 * buzz and short are not (listed: the skin seen through the cards makes them lighter than L0 even with a black mesh).
 * The metric is the mean linear colour of the shared hair pixels: it weights highlights, so an envelope can match it
 * and still read as a flatter, more even brown than L0's dark strands with bright highlights (seen in the renders).
 */
import { deltaE, type Rgb } from '../../../core/look/color.js';
import type { HairStyle } from '../contracts.js';

export type HairLevelName = 'L0' | 'L1' | 'L2' | 'L3' | 'hybrid';
export type Gain = number | readonly [number, number, number];

export interface LevelGains {
  /** strand colour factor (Principled Hair BSDF input before the exponent) */
  strands: Gain;
  /** mesh colour factor (cards, envelope) */
  mesh: Gain;
  /** underlayer colour factor (the same at every level of a style: it is part of the L0 reference) */
  underlayer: Gain;
  /** cards and envelope with the hair-hued specular (RenderCalibration.meshSpecularTint) for this style and level */
  meshSpecularTint?: boolean;
}

export interface RenderCalibration {
  version: string;
  renderer: string;
  /** gains used where the table has no entry: the constants of detail_views.py 1.4.0 */
  base: LevelGains;
  /** per style and level: the gains that differ from base */
  styles: Partial<Record<HairStyle, Partial<Record<HairLevelName, Partial<LevelGains>>>>>;
  /** ΔE (CIE76) of each level against L0 in the calibration renders: [three-quarter, far] */
  measured: Partial<Record<HairStyle, Partial<Record<Exclude<HairLevelName, 'L0'>, [number, number]>>>>;
  /**
   * cards and envelope with a specular of the hair's hue (detail_views.py 1.5.0 shells[].specularTint). Without it the
   * meshes' white sheen made most of their rendered colour (gain 0 still gave 60–120 % of L0 per channel), so a gain
   * that matched the mean colour pushed the base colour to a saturated red-brown (seen in the renders)
   */
  meshSpecularTint?: boolean;
  /** levels the calibration could not bring within ΔE 3 of L0, and why */
  exceptions?: ReadonlyArray<{ style: HairStyle; level: Exclude<HairLevelName, 'L0'>; why: string }>;
  source: string;
}

export const HAIR_RENDER_CALIBRATION: RenderCalibration = {
  version: '1.0.0',
  renderer: 'Blender 5.0.1 Cycles CPU, blender/detail_views.py 1.5.0, key light, AgX, 480 × 480, 24 samples',
  base: { strands: 1, mesh: 0.65, underlayer: 0.65 },
  meshSpecularTint: true,
  styles: {
    afro: { L2: { mesh: 0.1895 }, L3: { mesh: 0.3165 }, hybrid: { strands: [0.92, 0.7644, 0.7104], mesh: 0.2055 } },
    bob: { L1: { strands: [0.9554, 0.9261, 0.9101] }, L2: { mesh: 0.14 }, L3: { mesh: 0.2335 }, hybrid: { strands: [0.7155, 0.7, 0.7324], mesh: 0.142 } },
    braid: { L1: { strands: [0.9538, 0.9229, 0.9052] }, L2: { mesh: 0.3008 }, L3: { mesh: 0.1765 }, hybrid: { strands: [0.7604, 0.7258, 0.724], mesh: 0.3027 } },
    buzz: { L2: { mesh: 0.3892 }, L3: { mesh: 0.558 }, hybrid: { strands: [0.8545, 0.8095, 0.7813], mesh: 0.3896 } },
    long: { L1: { strands: [0.9537, 0.9324, 0.926] }, L2: { mesh: 0.0735 }, L3: { mesh: 0.25 }, hybrid: { strands: [0.751, 0.7323, 0.7564], mesh: 0.0595 } },
    ponytail: {
      L2: { mesh: [0.3215, 0.5027, 0.9489], meshSpecularTint: false },
      L3: { mesh: [0.6176, 0.6336, 0.7643], meshSpecularTint: false },
      hybrid: { strands: [0.9373, 0.9766, 1.0442], mesh: [0.3274, 0.4601, 0.9509], meshSpecularTint: false },
    },
    short: { L2: { mesh: 0.2645 }, L3: { mesh: 0.657 }, hybrid: { strands: [0.7045, 0.6813, 0.7052], mesh: 0.2636 } },
  },
  measured: {
    afro: { L1: [0.28, 0.3], L2: [2.87, 1.56], L3: [1.5, 2.88], hybrid: [2.86, 1.5] },
    bob: { L1: [1.41, 2.08], L2: [3.7, 3.6], L3: [1.76, 1.34], hybrid: [3.72, 3.62] },
    braid: { L1: [2.02, 2.09], L2: [6.85, 6.74], L3: [2.87, 1.81], hybrid: [6.72, 6.67] },
    buzz: { L1: [0.32, 0.64], L2: [5.84, 5.34], L3: [2.4, 1.61], hybrid: [5.83, 5.33] },
    long: { L1: [1.42, 1.91], L2: [2.92, 2.81], L3: [0.81, 0.87], hybrid: [2.86, 2.72] },
    ponytail: { L1: [0.44, 1.29], L2: [0.51, 0.47], L3: [0.63, 0.86], hybrid: [0.85, 0.37] },
    short: { L1: [1.15, 1.24], L2: [9.53, 9.38], L3: [1.95, 2.09], hybrid: [9.51, 9.41] },
  },
  exceptions: [
    {
      style: 'bob',
      level: 'L2',
      why: 'lighter than L0 even with a black mesh (1.13 / 1.15 / 1.12 × L0, R / G / B, at mesh gain 0 on the colour line of two renders): the skin shows through the cards (card opacity × the procedural strand mask), which no colour gain darkens; measured ΔE 3.70 / 3.60 at gain 0.14 (tq / far). Needs card coverage matched to L0, not a gain',
    },
    {
      style: 'bob',
      level: 'hybrid',
      why: 'lighter than L0 even with a black mesh (1.13 / 1.15 / 1.12 × L0, R / G / B, at mesh gain 0 on the colour line of two renders): the skin shows through the cards (card opacity × the procedural strand mask), which no colour gain darkens; measured ΔE 3.72 / 3.62 at gain 0.142 (tq / far). Needs card coverage matched to L0, not a gain',
    },
    {
      style: 'braid',
      level: 'L2',
      why: 'lighter than L0 even with a black mesh (1.26 / 1.23 / 1.12 × L0, R / G / B, at mesh gain 0 on the colour line of two renders): the skin shows through the cards (card opacity × the procedural strand mask), which no colour gain darkens; measured ΔE 6.85 / 6.74 (tq / far). Needs card coverage matched to L0, not a gain',
    },
    {
      style: 'braid',
      level: 'hybrid',
      why: 'lighter than L0 even with a black mesh (1.25 / 1.22 / 1.10 × L0, R / G / B, at mesh gain 0 on the colour line of two renders): the skin shows through the cards (card opacity × the procedural strand mask), which no colour gain darkens; measured ΔE 6.72 / 6.67 (tq / far). Needs card coverage matched to L0, not a gain',
    },
    {
      style: 'buzz',
      level: 'L2',
      why: 'lighter than L0 even with a black mesh (1.20 / 1.27 / 1.31 × L0, R / G / B, at mesh gain 0 on the colour line of two renders): the skin shows through the cards (card opacity × the procedural strand mask), which no colour gain darkens; measured ΔE 5.84 / 5.34 (tq / far). Needs card coverage matched to L0, not a gain',
    },
    {
      style: 'buzz',
      level: 'hybrid',
      why: 'lighter than L0 even with a black mesh (1.20 / 1.27 / 1.31 × L0, R / G / B, at mesh gain 0 on the colour line of two renders): the skin shows through the cards (card opacity × the procedural strand mask), which no colour gain darkens; measured ΔE 5.83 / 5.33 (tq / far). Needs card coverage matched to L0, not a gain',
    },
    {
      style: 'short',
      level: 'L2',
      why: 'lighter than L0 even with a black mesh (1.44 / 1.43 / 1.28 × L0, R / G / B, at mesh gain 0 on the colour line of two renders): the skin shows through the cards (card opacity × the procedural strand mask), which no colour gain darkens; measured ΔE 9.53 / 9.38 (tq / far). Needs card coverage matched to L0, not a gain',
    },
    {
      style: 'short',
      level: 'hybrid',
      why: 'lighter than L0 even with a black mesh (1.44 / 1.42 / 1.27 × L0, R / G / B, at mesh gain 0 on the colour line of two renders): the skin shows through the cards (card opacity × the procedural strand mask), which no colour gain darkens; measured ΔE 9.51 / 9.41 (tq / far). Needs card coverage matched to L0, not a gain',
    },
  ],
  source:
    'round C calibration renders of the e2e-01 groom export (groom 1.2.0, representations 1.3.0): ' +
    'L1 from gains 0.2.0 (untinted, round B2); L2, L3 and hybrid by affine steps over tinted renders (A 0.25 / 0.45, B, C); ' +
    'ponytail L2, L3 and hybrid untinted with the per-channel gains of 0.2.0 (with the tinted specular its slicked-back L0, ' +
    'whose white strand highlights make much of its mean colour, stayed ΔE 4.0–4.2 away: one gain does not change a hue); ' +
    'measured: npm run detail -- hair-colour on the renders of exactly these gains',
};

/** The gains of a style and level (base where the table has none). */
export function renderGains(style: string, level: HairLevelName, table: RenderCalibration = HAIR_RENDER_CALIBRATION): LevelGains {
  const s = table.styles[style as HairStyle]?.[level] ?? {};
  return {
    strands: s.strands ?? table.base.strands,
    mesh: s.mesh ?? table.base.mesh,
    underlayer: s.underlayer ?? table.base.underlayer,
    meshSpecularTint: s.meshSpecularTint ?? table.meshSpecularTint ?? false,
  };
}

/** detail_views.py HAIR_COLOUR_EXPONENT: strands get (colour × tint × gain) ^ this, so their rendered colour goes as gain ^ this. */
export const STRAND_COLOUR_EXPONENT = 2.5;

/** One measured level against L0 (a row of `npm run detail -- hair-colour`). */
export interface LodColourRow {
  base: string;
  level: string;
  view: string;
  /** L0 ÷ level per channel of the mean linear hair colour */
  ratio: readonly [number, number, number];
  deltaE: number;
  /** the mean linear colours themselves (an affine step needs them) */
  l0Colour?: readonly [number, number, number];
  levelColour?: readonly [number, number, number];
}

/** No mesh gain goes below this (a black mesh is no hair colour). */
export const MIN_MESH_GAIN = 0.02;

const asTriple = (g: Gain): [number, number, number] => (typeof g === 'number' ? [g, g, g] : [g[0], g[1], g[2]]);
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

/**
 * One calibration step: for every style and level measured in `rows` (the base name is the style; variants are
 * skipped) that is not already within `toleranceDeltaE` at every view, the gains move towards L0 of the same style:
 * strands (L1, the hybrid's guides) by the geometric mean over the views of the L0 ÷ level ratio per channel, to the
 * 1 / STRAND_COLOUR_EXPONENT power; meshes (L2 cards, L3 envelope, the hybrid's cards) by one number for the three
 * channels (round B2: per-channel mesh gains matched the mean colour by pushing the base colour to a saturated
 * red-brown, seen in the renders), the geometric mean of the ratios over channels and views. Returns the next table
 * (version and source as given) with `measured` = the ΔE of `rows` ([three-quarter, far]).
 *
 * With `previous` (the table and rows of a render with other mesh gains and the same materials), a mesh gain takes the
 * affine step instead (affineMeshGain): measured, a mesh's rendered colour moved by only 5–17 % of its gain's change
 * (specular light and, for cards, the skin seen through them do not scale with the base colour), which the ratio step
 * does not follow. Levels that no mesh gain brings within ΔE 3 are listed in `exceptions` with why; where even a black
 * mesh is lighter than L0 in every channel, the gains stay (a near-black mesh only hides why).
 */
export function calibrationStep(
  table: RenderCalibration,
  rows: readonly LodColourRow[],
  next: {
    version: string;
    source: string;
    toleranceDeltaE?: number;
    views?: readonly [string, string];
    previous?: { table: RenderCalibration; rows: readonly LodColourRow[] };
  },
): RenderCalibration {
  const tol = next.toleranceDeltaE ?? 1.5;
  const [tq, far] = next.views ?? ['tq', 'far'];
  const out: RenderCalibration = {
    ...table,
    version: next.version,
    source: next.source,
    styles: structuredClone(table.styles) as RenderCalibration['styles'],
    measured: {},
    exceptions: [],
  };
  const exceptions: Array<{ style: HairStyle; level: Exclude<HairLevelName, 'L0'>; why: string }> = [];
  const groups = new Map<string, LodColourRow[]>();
  for (const r of rows) {
    if (!(r.view === tq || r.view === far) || r.base.includes('-')) continue;
    const k = `${r.base}:${r.level}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const [k, rs] of groups) {
    const [style, level] = k.split(':') as [HairStyle, Exclude<HairLevelName, 'L0'>];
    const at = (v: string): number => rs.find((r) => r.view === v)?.deltaE ?? NaN;
    ((out.measured[style] ??= {}) as Record<string, [number, number]>)[level] = [r4(at(tq)), r4(at(far))];
    if (rs.every((r) => r.deltaE <= tol)) continue;
    const ratio = [0, 1, 2].map((c) => Math.exp(rs.reduce((a, r) => a + Math.log(r.ratio[c]), 0) / rs.length)) as [number, number, number];
    const cur = renderGains(style, level, table);
    const entry: Partial<LevelGains> = { ...(table.styles[style]?.[level] ?? {}) };
    const scaled = (g: Gain, p: number): [number, number, number] => asTriple(g).map((x, c) => r4(x * ratio[c] ** p)) as [number, number, number];
    let kept = false;
    const meshStep = (): Gain => {
      const affine = next.previous && affineMeshGain(style, level, rs, cur.mesh, next.previous);
      if (!affine) {
        const m = Math.cbrt(ratio[0] * ratio[1] * ratio[2]);
        return r4(Math.max(MIN_MESH_GAIN, Math.min(MAX_MESH_GAIN, (asTriple(cur.mesh).reduce((a, b) => a + b, 0) / 3) * m)));
      }
      const why = `colour at mesh gain 0 is ${affine.floor.map((f) => f.toFixed(2)).join(' / ')} × L0 (R / G / B)`;
      if (affine.floor.every((f) => f > 1)) {
        exceptions.push({ style, level, why: `${why}: no gain reaches L0, the gains stay` });
        kept = true;
        return typeof cur.mesh === 'number' ? cur.mesh : (asTriple(cur.mesh).map(r4) as [number, number, number]);
      }
      if (affine.deltaE > 3) exceptions.push({ style, level, why: `${why}: the closest a mesh gain comes is ΔE ${affine.deltaE.toFixed(2)} (gain ${affine.gain})` });
      return affine.gain;
    };
    if (level === 'L1') entry.strands = scaled(cur.strands, 1 / STRAND_COLOUR_EXPONENT);
    else if (level === 'L2' || level === 'L3') entry.mesh = meshStep();
    else {
      entry.mesh = meshStep();
      if (!kept) entry.strands = scaled(cur.strands, 1 / STRAND_COLOUR_EXPONENT);
    }
    (out.styles[style] ??= {})[level] = entry;
  }
  out.exceptions = exceptions;
  return out;
}

/** No mesh gain goes above this. */
export const MAX_MESH_GAIN = 2;

/**
 * The affine mesh step of calibrationStep for one style and level: per channel and view the colour line through the
 * previous and the current render (colour = a + b × gain), over the views that both renders have; the gain is the one
 * number for the three channels in [MIN_MESH_GAIN, MAX_MESH_GAIN] whose predicted colours are closest to L0 at the
 * worse view (the largest CIE76 ΔE over the views, ties to the smaller mean; 0.0005 steps: the criterion is ΔE ≤ 3 at
 * every view, and the mean let one view stay above it, afro L2 3.17 / 1.92), `deltaE` that predicted largest ΔE and
 * `floor` the line's colour at gain 0 ÷ the L0 colour (the largest over the views). Null when no view of the previous render has the level's colours, or a channel
 * has the same gain in both renders or a colour that did not rise with the gain.
 */
export function affineMeshGain(
  style: string,
  level: HairLevelName,
  rows: readonly LodColourRow[],
  mesh: Gain,
  previous: { table: RenderCalibration; rows: readonly LodColourRow[] },
): { gain: number; floor: [number, number, number]; deltaE: number } | null {
  const g1 = asTriple(mesh),
    g0 = asTriple(renderGains(style, level, previous.table).mesh);
  const lines: Array<{ a: Rgb; b: Rgb; l0: Rgb }> = [];
  const floor: [number, number, number] = [0, 0, 0];
  for (const r of rows) {
    const p = previous.rows.find((q) => q.base === r.base && q.level === r.level && q.view === r.view);
    if (!p?.levelColour || !r.levelColour || !r.l0Colour) continue;
    const a: Rgb = [0, 0, 0],
      b: Rgb = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      if (Math.abs(g1[c] - g0[c]) < 1e-6) return null;
      b[c] = (r.levelColour[c] - p.levelColour[c]) / (g1[c] - g0[c]);
      if (!(b[c] > 1e-6)) return null;
      a[c] = r.levelColour[c] - b[c] * g1[c];
      floor[c] = Math.max(floor[c], a[c] / r.l0Colour[c]);
    }
    lines.push({ a, b, l0: [r.l0Colour[0], r.l0Colour[1], r.l0Colour[2]] });
  }
  if (!lines.length) return null;
  const err = (g: number): [number, number] => {
    const es = lines.map(({ a, b, l0 }) => deltaE(l0, [a[0] + b[0] * g, a[1] + b[1] * g, a[2] + b[2] * g]));
    return [Math.max(...es), es.reduce((x, y) => x + y, 0) / es.length];
  };
  let best = MIN_MESH_GAIN,
    bestErr: [number, number] = [Infinity, Infinity];
  for (let g = MIN_MESH_GAIN; g <= MAX_MESH_GAIN + 1e-9; g += 0.0005) {
    const e = err(g);
    if (e[0] < bestErr[0] - 1e-9 || (Math.abs(e[0] - bestErr[0]) <= 1e-9 && e[1] < bestErr[1])) {
      bestErr = e;
      best = g;
    }
  }
  return { gain: r4(best), floor: floor.map(r4) as [number, number, number], deltaE: r4(bestErr[0]) };
}
