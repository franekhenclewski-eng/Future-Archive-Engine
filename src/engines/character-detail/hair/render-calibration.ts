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
 *
 * 1.1.0 (round G): L0 strands render 0.24 mm thick (groom RENDER_THICKNESS, was 0.08 mm: the skin showed between
 * them) and the cards cover like L0 (representations cardOpacity, detail_views.py 1.6.0 striped alpha), so L0 is darker
 * and every level was recalibrated against it; the underlayer gain is 0.2 (was 0.65: a light parting line between the
 * strands). The L2 / hybrid of bob and braid are now within ΔE 3 (were 3.6–6.9), short 4.2 (was 9.5), buzz 4.4 (5.8).
 * L3 of afro, bob and long and L2 / hybrid of braid take near-black meshes (0.02–0.04): their tinted specular alone is
 * close to L0's dark strands. Not within 3, with the floor measured at gain 0.02: L1 of bob, braid and short (the
 * thicker L1 strands' specular, not their colour), buzz L2 / hybrid / L3 and short L2 / hybrid (`exceptions`). Calibrated
 * at 320 px, 8 samples; the 480 px, 24-sample renders of VISUAL_VALIDATION.md (Hair, round G) differ by at most 0.7
 * at three-quarter, where bob L2 (3.02) and braid L3 (3.56) cross 3.
 *
 * 1.2.0 (round M): the cards are smooth-shaded (detail_views.py 1.7.0) with widths smoothed along them
 * (representations 1.5.0), braid and ponytail strands round the ear (groom 1.4.0), and the afro envelope comes down the
 * sides. The mesh gains of the L2 / hybrid of bob, braid, buzz and short and buzz L3 are one calibrationStep from a
 * render of a candidate table (output/_roundM-look/r1); strands and the other levels keep 1.1.0's gains. Ponytail keeps
 * its per-channel gains without the tint, and so its grey-blue cards: one gain with the hair-hued specular (candidate
 * 0.30, then the step's 0.3737) measured ΔE 6.75 / 6.70 at three-quarter (these gains: 1.55, `measured`; 1.37 in the
 * round G render) and drew warm brown cards where L0 is near-black under a broad white sheen (seen in the renders).
 * `measured` is from one render of exactly this table.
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
  version: '1.2.0',
  renderer: 'Blender 5.0.1 Cycles CPU, blender/detail_views.py 1.7.0, key light, AgX, calibrated at 320 × 320, 8 samples',
  base: { strands: 1, mesh: 0.65, underlayer: 0.2 },
  meshSpecularTint: true,
  styles: {
    afro: { L1: { strands: [1.0111, 1.0133, 1.015] }, L2: { mesh: 0.3425 }, L3: { mesh: 0.0335 }, hybrid: { strands: [0.9828, 0.8032, 0.7565], mesh: 0.3355 } },
    bob: { L1: { strands: [0.9176, 0.8679, 0.8361] }, L2: { mesh: 0.2575 }, L3: { mesh: 0.02 }, hybrid: { strands: [0.7433, 0.7352, 0.7906], mesh: 0.2355 } },
    braid: { L1: { strands: [0.9538, 0.9229, 0.9052] }, L2: { mesh: 0.0445 }, L3: { mesh: 0.1535 }, hybrid: { strands: [0.6998, 0.6744, 0.6929], mesh: 0.035 } },
    buzz: { L1: { strands: [0.9806, 0.968, 0.9566] }, L2: { mesh: 0.2543 }, L3: { mesh: 0.0448 }, hybrid: { strands: [0.7914, 0.741, 0.7172], mesh: 0.2545 } },
    long: { L1: { strands: [0.9341, 0.9002, 0.8893] }, L2: { mesh: 0.258 }, L3: { mesh: 0.02 }, hybrid: { strands: [0.8021, 0.7788, 0.7991], mesh: 0.2525 } },
    ponytail: {
      L2: { mesh: [0.3215, 0.5027, 0.9489], meshSpecularTint: false },
      L3: { mesh: [0.5749, 0.6479, 0.8362], meshSpecularTint: false },
      hybrid: { strands: [0.9373, 0.9766, 1.0442], mesh: [0.3274, 0.4601, 0.9509], meshSpecularTint: false },
    },
    short: { L2: { mesh: 0.081 }, L3: { mesh: 0.279 }, hybrid: { strands: [0.6711, 0.6754, 0.7427], mesh: 0.1007 } },
  },
  measured: {
    afro: { L1: [0.01, 0.79], L2: [1.06, 2.56], L3: [1.76, 1.27], hybrid: [1.04, 2.47] },
    bob: { L1: [2.57, 3.76], L2: [2.87, 2.44], L3: [0.86, 0.73], hybrid: [2.86, 2.26] },
    braid: { L1: [3.33, 5.82], L2: [2.23, 0.7], L3: [2.67, 2.44], hybrid: [2.29, 0.69] },
    buzz: { L1: [1.29, 2.03], L2: [4.71, 3.57], L3: [5.51, 2.91], hybrid: [4.7, 3.58] },
    long: { L1: [1.59, 2.01], L2: [1.77, 0.99], L3: [0.59, 2.91], hybrid: [1.92, 0.92] },
    ponytail: { L1: [0.44, 0.43], L2: [1.55, 1.26], L3: [2.62, 2.48], hybrid: [2.27, 1.92] },
    short: { L1: [3.11, 4.66], L2: [3.61, 3.45], L3: [2.97, 2.82], hybrid: [3.65, 3.49] },
  },

  exceptions: [
    {
      style: 'bob',
      level: 'L1',
      why: 'lighter than L0 at far distance whatever the strand gain: measured ΔE 2.57 / 3.76 (tq / far) at these gains and 3.21 / 3.84 with near-black strands (gain 0.02, the floor render). The strand colour (dark brown, fed to the hair BSDF as (colour × gain)^2.5) is a small part of of L1 rendered colour; the rest is the specular of the thicker clump strands and the skin between clumps, which no colour gain darkens',
    },
    {
      style: 'braid',
      level: 'L1',
      why: 'lighter than L0 at far distance whatever the strand gain: measured ΔE 3.33 / 5.82 (tq / far) at these gains (1.2.0; 3.28 / 5.75 in 1.1.0 before groom 1.4.0 rerouted the strands round the ear) and 3.45 / 6.02 with near-black strands (gain 0.02, the floor render). The strand colour (dark brown, fed to the hair BSDF as (colour × gain)^2.5) is a small part of of L1 rendered colour; the rest is the specular of the thicker clump strands and the skin between clumps, which no colour gain darkens',
    },
    {
      style: 'short',
      level: 'L1',
      why: 'lighter than L0 at far distance whatever the strand gain: measured ΔE 3.11 / 4.66 (tq / far) at these gains and 3.69 / 5.02 with near-black strands (gain 0.02, the floor render). The strand colour (dark brown, fed to the hair BSDF as (colour × gain)^2.5) is a small part of of L1 rendered colour; the rest is the specular of the thicker clump strands and the skin between clumps, which no colour gain darkens',
    },
    {
      style: 'buzz',
      level: 'L2',
      why: 'lighter than L0 in every channel even with a near-black mesh: measured ΔE 4.71 / 3.57 (tq / far) at gain 0.2543 (1.2.0, smooth-shaded cards; 4.40 / 3.58 at 0.3159 in 1.1.0) and 3.59 / 2.94 at gain 0.02 (1.1.0) (the floor render; L0 ÷ L2 0.86 / 0.82 / 0.82 at tq). With the round G cards the skin no longer shows through; what stays lighter is the even sheen of the cards against the dark tufts of L0 with small bright highlights (seen in the renders). The gains stay (a near-black mesh only hides why)',
    },
    {
      style: 'buzz',
      level: 'hybrid',
      why: 'as buzz L2 (the hybrid is the same cards and every 8th guide): measured ΔE 4.70 / 3.58 (tq / far) at these gains (1.2.0) and 3.60 / 2.93 with strands and mesh at 0.02 (1.1.0) (the floor render). The gains stay',
    },
    {
      style: 'buzz',
      level: 'L3',
      why: 'a hue the envelope cannot take: the pixels of L0 are dark tufts with the scalp between them (redder), the envelope a closed cap (L0 ÷ L3 0.98 / 0.83 / 0.73 at tq); measured ΔE 5.51 / 2.91 (tq / far) at gain 0.0448 (1.2.0; 5.51 / 2.90 at 0.051 in 1.1.0) and 5.54 / 3.02 at 0.02 (the floor render). L3 is a far level; at far it is within 3',
    },
    {
      style: 'short',
      level: 'L2',
      why: 'a hue one gain cannot take: the cards are more orange than L0 (L0 ÷ L2 1.03 / 1.11 / 1.27 at tq: L0 is a cooler near-black with white highlights); measured ΔE 3.61 / 3.45 (tq / far) at gain 0.081 (1.2.0, smoothed card widths; 4.18 / 3.91 at 0.076 in 1.1.0) and 4.28 / 3.79 at 0.02 (1.1.0) (the floor render); 4.9–5.0 at 0.26',
    },
    {
      style: 'short',
      level: 'hybrid',
      why: 'as short L2: measured ΔE 3.65 / 3.49 (tq / far) at these gains (1.2.0) and 4.29 / 3.83 with strands and mesh at 0.02 (1.1.0) (the floor render)',
    },
  ],
  source:
    'round G calibration renders of the e2e-01 groom export (groom 1.3.0: render thickness 0.24 mm; representations 1.4.0: ' +
    'card opacity 1 − e^(−strand area ÷ card area); detail_views.py 1.6.0: striped card alpha), 320 × 320, 8 samples: ' +
    'cal1 at gains 1.0.0, then the steps of calibrationStep (strand ratio, mesh affine over two renders) and, for the ' +
    'levels still above ΔE 3, a floor render at gain 0.02 and the affine step between it and the last render; levels ' +
    'within ΔE 3 keep the gains of the render that measured them (ponytail L1, L2 and hybrid the per-channel gains of 1.0.0); ' +
    'round G measured: one render of exactly table 1.1.0 (output/_roundG-hair-visual/cal6). 1.2.0 (round M): groom 1.4.0, ' +
    'representations 1.5.0, detail_views.py 1.7.0 export of e2e-01 (body-v3), one calibrationStep of the L2 / hybrid ' +
    'mesh gains of bob, braid, buzz and short and of buzz L3 from a candidate render (output/_roundM-look/r1); the floors ' +
    "in `exceptions` are round G's (not re-measured); measured: npm run detail -- hair-colour on one render of exactly " +
    'this table (output/_roundM-look/cal2, 320 × 320, 8 samples)',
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
