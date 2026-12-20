/**
 * Facial regions and landmarks on the exported head skin (Stage III Part V, §4; global stage 4).
 *
 * Regions are vertex sets of the skin subset of a head export, from the dominant bone label of each vertex (the
 * MakeHuman face bones: orbicularis = eyelids, oris = lips, oculi = brows, levator06 = nose wings, levator05 and
 * risorius = cheeks, jaw, neck*) and, for the vertices the generic `head` bone dominates, from geometry relative to
 * the eyes, the nose and the eyebrow proxy (rules in `faceRegions`). They are approximate by construction: a
 * dominant-bone label is a skinning fact, not an anatomical boundary.
 *
 * Landmarks are computed geometrically on a state's posed skin (default neutral): eye centres (sphere fit of the eye
 * proxies, eyes.ts), inner/outer eye corners (the lateral extremes of the palpebral aperture seen from the front),
 * nose tip and bridge (the most forward and the deepest points of the midline profile between the eyes and the
 * mouth), mouth corners and stomion (the lip seam: neighbouring vertices that separate when the jaw opens), upper/lower
 * lip midpoints (most forward midline points above/below the seam), chin (pogonion) and gnathion, jaw angles (the
 * posterior-inferior extreme of the jaw-labelled skin), ear tops, brow peaks (eyebrow proxy) and, when hair is
 * present, the hair edge on the forehead (where the hair meets the forehead midline: a fringe or the hairline; cards
 * are not rooted in the scalp, so a true hairline is NOT derivable).
 *
 * Checks: anatomical ordering, left/right mirror symmetry per landmark pair, and plausible distances with provisional
 * ranges (generic adult anthropometry as orders of magnitude, mean ± ~3 SD; see FACE_LIMITS).
 */
import type { CheckStatus, DetailCheck, DetailRegion, V3 } from './contracts.js';
import { EYE_LIMITS, eyeAnatomy, eyeShells, lidAperture, SIDES, type EyeAnatomy, type LidAperture, type Side } from './eyes.js';
import { ancestors, dist3, getState, hasComponent, mm, positions, round, stateNames, TriangleGrid, triangles, vertex, vertexNormals, type HeadExport } from './head-export.js';

/** The facial regions this module assigns (a subset of the engine's canonical regions). */
export const FACE_REGIONS = ['scalp', 'forehead', 'brows', 'eyelids.L', 'eyelids.R', 'nose', 'cheeks', 'ears', 'lips', 'jaw', 'neck'] as const satisfies readonly DetailRegion[];
export type FaceRegion = (typeof FACE_REGIONS)[number];

export const LANDMARKS = [
  'eyeCentre.L',
  'eyeCentre.R',
  'eyeInner.L',
  'eyeInner.R',
  'eyeOuter.L',
  'eyeOuter.R',
  'noseTip',
  'noseBridge',
  'mouthCorner.L',
  'mouthCorner.R',
  'stomion',
  'upperLipMid',
  'lowerLipMid',
  'chin',
  'gnathion',
  'jawAngle.L',
  'jawAngle.R',
  'earTop.L',
  'earTop.R',
  'browPeak.L',
  'browPeak.R',
  'hairEdgeFront',
] as const;
export type Landmark = (typeof LANDMARKS)[number];
export type Landmarks = Record<Landmark, V3 | null>;

/** Landmark pairs that mirror each other across x = 0. */
export const LANDMARK_PAIRS: ReadonlyArray<[Landmark, Landmark]> = [
  ['eyeCentre.L', 'eyeCentre.R'],
  ['eyeInner.L', 'eyeInner.R'],
  ['eyeOuter.L', 'eyeOuter.R'],
  ['mouthCorner.L', 'mouthCorner.R'],
  ['jawAngle.L', 'jawAngle.R'],
  ['earTop.L', 'earTop.R'],
  ['browPeak.L', 'browPeak.R'],
];
/** Landmarks that lie on the midline. */
export const MIDLINE_LANDMARKS: readonly Landmark[] = ['noseTip', 'noseBridge', 'stomion', 'upperLipMid', 'lowerLipMid', 'chin', 'gnathion'];

/**
 * Provisional limits (mm). Distances: generic adult facial anthropometry (orders of magnitude, mean ± ~3 SD of
 * commonly cited adult norms); not a population study, PROVISIONAL. The eye-corner distances are measured on the
 * visible eyeball in a frontal view, which excludes the caruncle: the visible width is ~2–4 mm shorter than the
 * anthropometric en–ex length and the inner-corner distance ~2–4 mm longer than en–en; the ranges are widened by
 * that amount and say so.
 */
export const FACE_LIMITS = {
  provisional: true,
  /**
   * brows against the skin under them, any state vs neutral (mm): the slide of each eyebrow vertex along the skin and
   * the change of its height above it. PASS ≤ pass (about the brow hair's own thickness), PARTIAL ≤ partial. Estimates.
   */
  browFollow: { pass: 0.5, partial: 1.5 },
  /** mirror error of a landmark pair: PASS ≤ pass, PARTIAL ≤ partial */
  symmetryPass: 1,
  symmetryPartial: 3,
  /** |x| of a midline landmark */
  midline: 1,
  distances: {
    interpupillary: { range: [52, 74], what: 'eye centre to eye centre (≈ interpupillary distance, adult ~63 mm)' },
    intercanthal: { range: [23, 45], what: 'inner corner to inner corner of the visible eye (en–en ~32 mm; + caruncle)' },
    eyeWidth: { range: [EYE_LIMITS.apertureWidth[0], EYE_LIMITS.apertureWidth[1]], what: 'visible eye width, inner to outer corner (en–ex ~29 mm; − caruncle; the eyes.aperture limit)' },
    mouthWidth: { range: [38, 62], what: 'mouth corner to mouth corner (ch–ch ~50 mm)' },
    noseLength: { range: [30, 60], what: 'nose bridge (sellion) to nose tip (n–prn ~45 mm)' },
    lowerFace: { range: [50, 95], what: 'nose tip to gnathion, vertical' },
    browAboveEye: { range: [10, 40], what: 'brow peak above the eye centre, vertical' },
    lipToChin: { range: [20, 55], what: 'lower lip midpoint to gnathion, vertical' },
    earTopVsEye: { range: [-15, 30], what: 'ear top above the eye centre, vertical' },
  } as Record<string, { range: [number, number]; what: string }>,
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Context shared by regions and landmarks

interface FaceContext {
  ex: HeadExport;
  state: string;
  P: Float64Array;
  labels: string[];
  jaw: number[];
  eyes: Record<Side, EyeAnatomy>;
  aperture: Record<Side, LidAperture>;
  eyeMid: V3;
  ipd: number;
}

function context(ex: HeadExport, state: string): FaceContext {
  const shells = eyeShells(ex, state);
  const eyes = { L: eyeAnatomy(ex, 'L', state, shells), R: eyeAnatomy(ex, 'R', state, shells) };
  const aperture = { L: lidAperture(ex, 'L', state, eyes.L), R: lidAperture(ex, 'R', state, eyes.R) };
  const eyeMid: V3 = [(eyes.L.centre[0] + eyes.R.centre[0]) / 2, (eyes.L.centre[1] + eyes.R.centre[1]) / 2, (eyes.L.centre[2] + eyes.R.centre[2]) / 2];
  return {
    ex,
    state,
    P: positions(ex, state, 'skin'),
    labels: ex.doc.static.skin.labels,
    jaw: ex.doc.static.skin.jaw,
    eyes,
    aperture,
    eyeMid,
    ipd: dist3(eyes.L.centre, eyes.R.centre),
  };
}

const x = (c: FaceContext, i: number) => c.P[3 * i];
const y = (c: FaceContext, i: number) => c.P[3 * i + 1];
const z = (c: FaceContext, i: number) => c.P[3 * i + 2];

/** Midline vertices (|x| ≤ tol): MakeHuman's midline vertices sit on x = 0. */
function midline(c: FaceContext, tol = 0.0005): number[] {
  const out: number[] = [];
  for (let i = 0; i < c.labels.length; i++) if (Math.abs(x(c, i)) <= tol) out.push(i);
  return out;
}

function argBest(idx: number[], score: (i: number) => number): number | null {
  let best = -Infinity,
    bi: number | null = null;
  for (const i of idx) {
    const s = score(i);
    if (s > best) {
      best = s;
      bi = i;
    }
  }
  return bi;
}

// ---------------------------------------------------------------------------------------------------------------
// Lip seam

export interface LipSeam {
  /** pairs of skin vertices closer than 1.5 mm in the closed state that separate by > 1 mm in the open state */
  pairs: Array<[number, number]>;
  /** state used for the opening */
  openState: string | null;
  /** midpoints of the pairs in the closed state */
  points: V3[];
}

/**
 * The lip seam: neighbouring skin vertices of the mouth area (lips, cheeks-at-the-mouth and jaw labels in front of the
 * eyes) that touch in the closed state and separate when the jaw opens (the most open state of the export). Null
 * openState when the export has no jaw state; then the seam is empty and the mouth landmarks fall back to labels.
 */
export function lipSeam(ex: HeadExport, state = 'neutral'): LipSeam {
  const open = ex.doc.states.filter((s) => s.jaw > 0 && s.eyeYaw === 0 && s.eyePitch === 0).sort((a, b) => b.jaw - a.jaw)[0];
  if (!open) return { pairs: [], openState: null, points: [] };
  const P0 = positions(ex, state, 'skin'),
    P1 = positions(ex, open.name, 'skin');
  const L = ex.doc.static.skin.labels;
  const eyeY = boneY(ex, state);
  const cand: number[] = [];
  for (let i = 0; i < L.length; i++) if (/^(oris|risorius|levator05|jaw|head)/.test(L[i]) && P0[3 * i + 1] < eyeY - 0.005 && Math.abs(P0[3 * i]) < 0.045) cand.push(i);
  // a coarse grid keeps the neighbour search linear
  const cell = 0.0015;
  const grid = new Map<string, number[]>();
  const key = (i: number) => `${Math.floor(P0[3 * i] / cell)},${Math.floor(P0[3 * i + 1] / cell)},${Math.floor(P0[3 * i + 2] / cell)}`;
  for (const i of cand) {
    const k = key(i);
    const l = grid.get(k);
    if (l) l.push(i);
    else grid.set(k, [i]);
  }
  const pairs: Array<[number, number]> = [];
  for (const i of cand) {
    const ci = Math.floor(P0[3 * i] / cell),
      cj = Math.floor(P0[3 * i + 1] / cell),
      ck = Math.floor(P0[3 * i + 2] / cell);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let d = -1; d <= 1; d++) {
          const l = grid.get(`${ci + a},${cj + b},${ck + d}`);
          if (!l) continue;
          for (const j of l) {
            if (j <= i) continue;
            const d0 = dist3(vertex(P0, i), vertex(P0, j));
            if (d0 > 0.0015) continue;
            if (dist3(vertex(P1, i), vertex(P1, j)) - d0 > 0.001) pairs.push([i, j]);
          }
        }
  }
  pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return { pairs, openState: open.name, points: pairs.map(([i, j]) => [(P0[3 * i] + P0[3 * j]) / 2, (P0[3 * i + 1] + P0[3 * j + 1]) / 2, (P0[3 * i + 2] + P0[3 * j + 2]) / 2]) };
}

function boneY(ex: HeadExport, state: string): number {
  const b = getState(ex, state).bones['eye.L'];
  return b ? b.head[1] : 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Landmarks

export interface LandmarkResult {
  state: string;
  landmarks: Landmarks;
  /** how each landmark was found, or why it is null */
  notes: Partial<Record<Landmark, string>>;
}

/** Facial landmarks of a state (world, m). */
export function faceLandmarks(ex: HeadExport, state = 'neutral', ctx = context(ex, state)): LandmarkResult {
  const c = ctx;
  const lm = Object.fromEntries(LANDMARKS.map((k) => [k, null])) as Landmarks;
  const notes: Partial<Record<Landmark, string>> = {};
  const v = (i: number | null): V3 | null => (i === null ? null : vertex(c.P, i));
  for (const s of SIDES) {
    lm[`eyeCentre.${s}`] = c.eyes[s].centre;
    lm[`eyeInner.${s}`] = c.aperture[s].inner;
    lm[`eyeOuter.${s}`] = c.aperture[s].outer;
  }
  notes['eyeInner.L'] = notes['eyeOuter.L'] = 'lateral extremes of the visible eye in the front raster (eyes.ts lidAperture)';
  const mid = midline(c);
  const eyeZ = c.eyeMid[2],
    eyeY = c.eyeMid[1];
  const front = mid.filter((i) => y(c, i) < eyeY);
  // lip seam → stomion and mouth corners
  const seam = lipSeam(ex, state);
  if (seam.points.length) {
    const byX = [...seam.points].sort((a, b) => a[0] - b[0]);
    lm['mouthCorner.R'] = byX[0];
    lm['mouthCorner.L'] = byX[byX.length - 1];
    const centre = seam.points.reduce((b, p) => (Math.abs(p[0]) < Math.abs(b[0]) ? p : b));
    lm.stomion = [0, centre[1], centre[2]];
    notes['mouthCorner.L'] = `lateral ends of the lip seam (${seam.pairs.length} vertex pairs that separate in ${seam.openState})`;
    notes.stomion = 'lip seam point nearest the midline (x set to 0)';
  } else {
    const lips = c.labels.flatMap((l, i) => (/^oris/.test(l) ? [i] : []));
    lm['mouthCorner.L'] = v(argBest(lips, (i) => x(c, i)));
    lm['mouthCorner.R'] = v(argBest(lips, (i) => -x(c, i)));
    notes['mouthCorner.L'] = 'no jaw state: lateral extremes of the oris* labels (approximate)';
  }
  const stZ = lm.stomion ? lm.stomion[2] : eyeZ - 0.07;
  // nose tip: most forward midline point between mouth and eyes
  const noseTip = argBest(
    front.filter((i) => z(c, i) > stZ + 0.005 && z(c, i) < eyeZ),
    (i) => -y(c, i),
  );
  lm.noseTip = v(noseTip);
  // nose bridge (sellion): deepest midline point between the nose tip and just above the eyes
  if (noseTip !== null)
    lm.noseBridge = v(
      argBest(
        front.filter((i) => z(c, i) > z(c, noseTip) + 0.01 && z(c, i) < eyeZ + 0.015),
        (i) => y(c, i),
      ),
    );
  // lips: most forward midline points above and below the seam
  const lipZone = front.filter((i) => /^oris/.test(c.labels[i]));
  lm.upperLipMid = v(
    argBest(
      lipZone.filter((i) => z(c, i) > stZ),
      (i) => -y(c, i),
    ),
  );
  lm.lowerLipMid = v(
    argBest(
      lipZone.filter((i) => z(c, i) < stZ),
      (i) => -y(c, i),
    ),
  );
  // chin (pogonion): most forward midline point 8–50 mm below the lower lip; gnathion: forward-down extreme below it
  if (lm.lowerLipMid) {
    const ll = lm.lowerLipMid;
    const chin = argBest(
      front.filter((i) => z(c, i) < ll[2] - 0.008 && z(c, i) > ll[2] - 0.05),
      (i) => -y(c, i),
    );
    lm.chin = v(chin);
    if (chin !== null)
      lm.gnathion = v(
        argBest(
          mid.filter((i) => z(c, i) <= z(c, chin) && y(c, i) < y(c, chin) + 0.03),
          (i) => -y(c, i) - z(c, i),
        ),
      );
  }
  // jaw angles: posterior-inferior extreme of the jaw-labelled skin, per side
  for (const s of SIDES) {
    const sg = s === 'L' ? 1 : -1;
    lm[`jawAngle.${s}`] = v(
      argBest(
        c.labels.flatMap((l, i) => (l === 'jaw' && sg * x(c, i) > 0.02 ? [i] : [])),
        (i) => y(c, i) - z(c, i),
      ),
    );
  }
  notes['jawAngle.L'] = 'posterior-inferior extreme of the jaw-labelled skin (approximate gonion: the label ends before the mandible angle on some heads)';
  // ears
  const regions = faceRegions(ex, state, c);
  for (const s of SIDES) {
    const sg = s === 'L' ? 1 : -1;
    lm[`earTop.${s}`] = v(
      argBest(
        Array.from(regions.region.ears).filter((i) => sg * x(c, i) > 0),
        (i) => z(c, i),
      ),
    );
  }
  // brow peaks from the eyebrow proxy
  if (hasComponent(ex, 'brows')) {
    const B = positions(ex, state, 'brows');
    for (const s of SIDES) {
      const sg = s === 'L' ? 1 : -1;
      let best = -Infinity,
        bi = -1;
      for (let i = 0; i < B.length / 3; i++)
        if (sg * B[3 * i] > 0 && B[3 * i + 2] > best) {
          best = B[3 * i + 2];
          bi = i;
        }
      if (bi >= 0) lm[`browPeak.${s}`] = vertex(B, bi);
    }
    notes['browPeak.L'] = 'highest vertex of the eyebrow proxy on that side';
  } else notes['browPeak.L'] = 'no eyebrow proxy in the export';
  // hair edge on the forehead midline
  if (hasComponent(ex, 'hair')) {
    const H = positions(ex, state, 'hair');
    const nearHair = (i: number) => {
      let d = Infinity;
      for (let h = 0; h < H.length / 3; h++) {
        const dd = Math.hypot(H[3 * h] - x(c, i), H[3 * h + 1] - y(c, i), H[3 * h + 2] - z(c, i));
        if (dd < d) d = dd;
      }
      return d;
    };
    const fh = front.filter((i) => z(c, i) > eyeZ + 0.02).sort((a, b) => z(c, a) - z(c, b));
    const hit = fh.find((i) => nearHair(i) < 0.003);
    lm.hairEdgeFront = v(hit ?? null);
    notes.hairEdgeFront =
      hit !== undefined
        ? 'lowest forehead midline vertex within 3 mm of the hair: the hair edge (fringe or hairline); a true hairline is NOT derivable from card hair'
        : 'no hair within 3 mm of the forehead midline';
  } else notes.hairEdgeFront = 'no hair in the export: NOT derivable';
  return { state, landmarks: lm, notes };
}

// ---------------------------------------------------------------------------------------------------------------
// Regions

export interface FaceRegions {
  state: string;
  region: Record<FaceRegion, Int32Array>;
  /** skin vertices no rule assigned (temples beside the eyes, under the chin, …) */
  unassigned: Int32Array;
  rules: Record<FaceRegion, string>;
}

const REGION_RULES: Record<FaceRegion, string> = {
  neck: 'label neck*',
  'eyelids.L': 'label orbicularis*.L',
  'eyelids.R': 'label orbicularis*.R',
  lips: 'label oris*',
  jaw: "label jaw; 'head' vertices with jaw weight ≥ 0.3",
  cheeks: "labels levator05*, risorius*; 'head' vertices between the gnathion and the eyes, in front of the ears",
  nose: "label levator06*; 'head' vertices within a widening box around the midline from 12 mm below the nose tip to the bridge, ≥ 16 mm in front of the eye centres",
  brows: "label oculi*; 'head' vertices within 4 mm of the eyebrow proxy",
  ears: "'head' vertices more than 2 mm outside the skull's half-width above the ears, behind the eyes, from 70 mm below to 15 mm above the eye centres",
  forehead: "'head' vertices facing forward (normal y < −0.5) above the brows (eye centre + 10 mm) up to eye centre + 75 mm (skin anatomy: hair is not used)",
  scalp: "remaining 'head' vertices above the eye centres + 10 mm, or behind the ears above the gnathion",
};

/** Facial regions of the skin subset (vertex indices into the skin of the export). */
export function faceRegions(ex: HeadExport, state = 'neutral', ctx = context(ex, state)): FaceRegions {
  const c = ctx;
  const n = c.labels.length;
  const assign = new Array<FaceRegion | null>(n).fill(null);
  const lower = (l: string) => /^oris/.test(l);
  for (let i = 0; i < n; i++) {
    const l = c.labels[i];
    if (/^neck/.test(l)) assign[i] = 'neck';
    else if (/^orbicularis\d*\.L$/.test(l)) assign[i] = 'eyelids.L';
    else if (/^orbicularis\d*\.R$/.test(l)) assign[i] = 'eyelids.R';
    else if (lower(l)) assign[i] = 'lips';
    else if (l === 'jaw') assign[i] = 'jaw';
    else if (/^(levator05|risorius)/.test(l)) assign[i] = 'cheeks';
    else if (/^levator06/.test(l)) assign[i] = 'nose';
    else if (/^oculi/.test(l)) assign[i] = 'brows';
  }
  const eyeZ = c.eyeMid[2],
    eyeY = c.eyeMid[1];
  const head: number[] = [];
  for (let i = 0; i < n; i++) if (c.labels[i] === 'head') head.push(i);
  // skull half-width above the ears
  let ws = 0;
  for (const i of head) if (z(c, i) > eyeZ + 0.025 && z(c, i) < eyeZ + 0.06) ws = Math.max(ws, Math.abs(x(c, i)));
  for (const i of head) if (Math.abs(x(c, i)) > ws + 0.002 && y(c, i) > eyeY + 0.04 && z(c, i) < eyeZ + 0.015 && z(c, i) > eyeZ - 0.07) assign[i] = 'ears';
  // brows: near the eyebrow proxy
  if (hasComponent(ex, 'brows')) {
    const B = positions(ex, c.state, 'brows');
    for (const i of head) {
      if (assign[i]) continue;
      for (let b = 0; b < B.length / 3; b++)
        if (Math.hypot(B[3 * b] - x(c, i), B[3 * b + 1] - y(c, i), B[3 * b + 2] - z(c, i)) < 0.004) {
          assign[i] = 'brows';
          break;
        }
    }
  }
  // nose: a widening box around the midline, in front of the eye centres
  const mid = midline(c).filter((i) => y(c, i) < eyeY);
  const tip = argBest(
    mid.filter((i) => z(c, i) < eyeZ && z(c, i) > eyeZ - 0.07),
    (i) => -y(c, i),
  );
  const tipZ = tip === null ? eyeZ - 0.04 : z(c, tip);
  const bridgeZ = eyeZ + 0.003;
  for (const i of head) {
    if (assign[i]) continue;
    const zz = z(c, i);
    if (zz < tipZ - 0.012 || zz > bridgeZ) continue;
    const half = 0.005 + 0.3 * (bridgeZ - zz);
    if (Math.abs(x(c, i)) < half && y(c, i) < eyeY - 0.016) assign[i] = 'nose';
  }
  for (const i of head) if (!assign[i] && c.jaw[i] >= 0.3) assign[i] = 'jaw';
  // forehead and scalp
  const N = vertexNormals(c.P, triangles(ex, 'skin'), n);
  const foreheadTop = eyeZ + 0.075;
  const earFrontY = (() => {
    let m = Infinity;
    for (let i = 0; i < n; i++) if (assign[i] === 'ears') m = Math.min(m, y(c, i));
    return Number.isFinite(m) ? m : eyeY + 0.07;
  })();
  for (const i of head) {
    if (assign[i]) continue;
    const zz = z(c, i);
    if (zz > eyeZ + 0.01 && zz <= foreheadTop && N[3 * i + 1] < -0.5) assign[i] = 'forehead';
    else if (zz > eyeZ + 0.01 || (y(c, i) > earFrontY && zz > eyeZ - 0.09)) assign[i] = 'scalp';
    else if (zz < eyeZ && y(c, i) < earFrontY - 0.005) assign[i] = 'cheeks';
  }
  const lists = Object.fromEntries(FACE_REGIONS.map((r) => [r, [] as number[]])) as Record<FaceRegion, number[]>;
  const un: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = assign[i];
    if (a) lists[a].push(i);
    else un.push(i);
  }
  return {
    state: c.state,
    region: Object.fromEntries(FACE_REGIONS.map((r) => [r, Int32Array.from(lists[r])])) as Record<FaceRegion, Int32Array>,
    unassigned: Int32Array.from(un),
    rules: REGION_RULES,
  };
}

/** Whether a skin label belongs to the jaw's chain (lower lip, chin) in the export's bone hierarchy. */
export function followsJaw(ex: HeadExport, label: string): boolean {
  return label === 'jaw' || ancestors(ex, label).includes('jaw');
}

// ---------------------------------------------------------------------------------------------------------------
// Checks

export interface BrowFollowState {
  state: string;
  /** largest move of an eyebrow vertex relative to the skin point it is bound to (mm) */
  slideMm: number;
  /** largest change of an eyebrow vertex's height above that skin point, along the skin normal (mm; + = farther out) */
  gapChangeMm: { min: number; max: number };
}

export interface BrowFollow {
  /** eyebrow vertices bound to a skin triangle within 10 mm in neutral */
  bound: number;
  states: BrowFollowState[];
  maxSlideMm: number;
}

/**
 * Do the brows move with the skin under them? Each eyebrow vertex is bound, in neutral, to the nearest point of the
 * skin (barycentric in its triangle) with its offset; in every other state the bound point is rebuilt from the same
 * triangle and the offset compared: `slide` is the length of the offset's change, `gapChange` its change along the
 * triangle's normal. Without a lid follow nothing in a look or jaw state moves the brows or the skin under them (0);
 * with one, skin weighted to the lid bones slides under brows kept on the head unless the skin there is kept too.
 */
export function browFollow(ex: HeadExport): BrowFollow | null {
  if (!hasComponent(ex, 'brows')) return null;
  const B0 = positions(ex, 'neutral', 'brows');
  const S0 = positions(ex, 'neutral', 'skin');
  const T = triangles(ex, 'skin');
  const grid = new TriangleGrid({ P: S0, tris: T }, 0.004);
  const binds: Array<{ i: number; t: number; w: [number, number, number]; off: V3 }> = [];
  for (let i = 0; i < B0.length / 3; i++) {
    const v = vertex(B0, i);
    const n = grid.nearest(v, 0.01);
    if (!n.point) continue;
    const [a, b, c] = [T[3 * n.triangle], T[3 * n.triangle + 1], T[3 * n.triangle + 2]].map((k) => vertex(S0, k));
    binds.push({ i, t: n.triangle, w: barycentric(n.point, a, b, c), off: sub(v, n.point) });
  }
  const states: BrowFollowState[] = [];
  for (const st of stateNames(ex)) {
    if (st === 'neutral') continue;
    const B = positions(ex, st, 'brows');
    const S = positions(ex, st, 'skin');
    let slide = 0,
      lo = 0,
      hi = 0;
    for (const { i, t, w, off } of binds) {
      const [a, b, c] = [T[3 * t], T[3 * t + 1], T[3 * t + 2]].map((k) => vertex(S, k));
      const p: V3 = [0, 1, 2].map((k) => w[0] * a[k] + w[1] * b[k] + w[2] * c[k]) as V3;
      const d = sub(sub(vertex(B, i), p), off);
      slide = Math.max(slide, Math.hypot(d[0], d[1], d[2]));
      const nrm = unit(cross(sub(b, a), sub(c, a)));
      const [a0, b0, c0] = [T[3 * t], T[3 * t + 1], T[3 * t + 2]].map((k) => vertex(S0, k));
      const n0 = unit(cross(sub(b0, a0), sub(c0, a0)));
      const g = dot(sub(vertex(B, i), p), nrm) - dot(off, n0);
      lo = Math.min(lo, g);
      hi = Math.max(hi, g);
    }
    states.push({ state: st, slideMm: mm(slide), gapChangeMm: { min: mm(lo), max: mm(hi) } });
  }
  return { bound: binds.length, states, maxSlideMm: Math.max(0, ...states.map((s) => s.slideMm)) };
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Barycentric coordinates of p (on the triangle's plane) in triangle (a, b, c). */
function barycentric(p: V3, a: V3, b: V3, c: V3): [number, number, number] {
  const v0 = sub(b, a),
    v1 = sub(c, a),
    v2 = sub(p, a);
  const d00 = dot(v0, v0),
    d01 = dot(v0, v1),
    d11 = dot(v1, v1),
    d20 = dot(v2, v0),
    d21 = dot(v2, v1);
  const den = d00 * d11 - d01 * d01 || 1;
  const v = (d11 * d20 - d01 * d21) / den,
    w = (d00 * d21 - d01 * d20) / den;
  return [1 - v - w, v, w];
}

export interface FaceReport {
  state: string;
  landmarks: Landmarks;
  notes: Partial<Record<Landmark, string>>;
  regionCounts: Record<FaceRegion | 'unassigned', number>;
  /** mirror error per pair (mm) and |x| per midline landmark (mm) */
  symmetry: Record<string, number | null>;
  midline: Record<string, number | null>;
  distances: Record<string, number | null>;
  /** brows against the skin under them across the export's states (null: no eyebrow proxy) */
  browFollow: BrowFollow | null;
  checks: DetailCheck[];
}

const zOf = (p: V3 | null) => (p ? p[2] : NaN);
const meanZ = (a: V3 | null, b: V3 | null) => (a && b ? (a[2] + b[2]) / 2 : ((a ?? b)?.[2] ?? NaN));

/** Regions, landmarks and their checks for one state. */
export function faceReport(ex: HeadExport, state = 'neutral'): FaceReport {
  const ctx = context(ex, state);
  const { landmarks: lm, notes } = faceLandmarks(ex, state, ctx);
  const regions = faceRegions(ex, state, ctx);
  const regionCounts = Object.fromEntries([...FACE_REGIONS.map((r) => [r, regions.region[r].length]), ['unassigned', regions.unassigned.length]]) as FaceReport['regionCounts'];
  const checks: DetailCheck[] = [];

  // ordering (z): brows > eyes > nose tip > upper lip > stomion > lower lip > chin > gnathion
  const chain: Array<[string, number]> = [
    ['brow peaks', meanZ(lm['browPeak.L'], lm['browPeak.R'])],
    ['eye centres', meanZ(lm['eyeCentre.L'], lm['eyeCentre.R'])],
    ['nose tip', zOf(lm.noseTip)],
    ['upper lip', zOf(lm.upperLipMid)],
    ['stomion', zOf(lm.stomion)],
    ['lower lip', zOf(lm.lowerLipMid)],
    ['chin', zOf(lm.chin)],
    ['gnathion', zOf(lm.gnathion)],
  ];
  const known = chain.filter(([, v]) => Number.isFinite(v));
  const bad: string[] = [];
  for (let k = 0; k + 1 < known.length; k++) if (!(known[k][1] > known[k + 1][1])) bad.push(`${known[k][0]} (${mm(known[k][1])}) not above ${known[k + 1][0]} (${mm(known[k + 1][1])})`);
  const corners = meanZ(lm['mouthCorner.L'], lm['mouthCorner.R']);
  if (Number.isFinite(corners) && lm.noseTip && lm.chin && !(corners < lm.noseTip[2] && corners > lm.chin[2])) bad.push('mouth corners not between the nose tip and the chin');
  const missing = chain.filter(([, v]) => !Number.isFinite(v)).map(([k]) => k);
  checks.push({
    id: 'face.ordering',
    status: bad.length ? 'FAIL' : missing.length ? 'PARTIAL' : 'PASS',
    value: bad.length,
    limit: 0,
    unit: 'violations',
    detail: bad.length
      ? bad.join('; ')
      : `brows > eyes > nose tip > upper lip > stomion > lower lip > chin > gnathion (z, mm: ${known.map(([k, v]) => `${k} ${mm(v)}`).join(', ')})${missing.length ? `; missing: ${missing.join(', ')}` : ''}`,
  });

  // symmetry
  const symmetry: Record<string, number | null> = {};
  for (const [a, b] of LANDMARK_PAIRS) {
    const pa = lm[a],
      pb = lm[b];
    symmetry[`${a.split('.')[0]}`] = pa && pb ? mm(dist3(pa, [-pb[0], pb[1], pb[2]])) : null;
  }
  const midlineErr: Record<string, number | null> = {};
  for (const k of MIDLINE_LANDMARKS) midlineErr[k] = lm[k] ? mm(Math.abs(lm[k][0])) : null;
  const symVals = Object.values(symmetry).filter((v): v is number => v !== null);
  const symMax = symVals.length ? Math.max(...symVals) : NaN;
  const midMax = Math.max(0, ...Object.values(midlineErr).filter((v): v is number => v !== null));
  const L = FACE_LIMITS;
  checks.push({
    id: 'face.symmetry',
    status: !Number.isFinite(symMax) ? 'NOT TESTED' : symMax <= L.symmetryPass && midMax <= L.midline ? 'PASS' : symMax <= L.symmetryPartial ? 'PARTIAL' : 'FAIL',
    value: symMax,
    limit: L.symmetryPass,
    unit: 'mm',
    detail: `mirror error per pair (mm): ${Object.entries(symmetry)
      .map(([k, v]) => `${k} ${v ?? 'n/a'}`)
      .join(', ')}; midline |x| max ${midMax} mm (PASS ≤ ${L.symmetryPass}, PARTIAL ≤ ${L.symmetryPartial}; provisional)`,
  });

  // distances
  const d = (a: V3 | null, b: V3 | null) => (a && b ? mm(dist3(a, b)) : null);
  const dz = (a: V3 | null, b: V3 | null) => (a && b ? mm(a[2] - b[2]) : null);
  const browZ = meanZ(lm['browPeak.L'], lm['browPeak.R']);
  const earZ = meanZ(lm['earTop.L'], lm['earTop.R']);
  const eyeZ = meanZ(lm['eyeCentre.L'], lm['eyeCentre.R']);
  const distances: Record<string, number | null> = {
    interpupillary: d(lm['eyeCentre.L'], lm['eyeCentre.R']),
    intercanthal: d(lm['eyeInner.L'], lm['eyeInner.R']),
    eyeWidth:
      lm['eyeInner.L'] && lm['eyeOuter.L'] && lm['eyeInner.R'] && lm['eyeOuter.R'] ? round((dist3(lm['eyeInner.L'], lm['eyeOuter.L']) + dist3(lm['eyeInner.R'], lm['eyeOuter.R'])) * 500, 2) : null,
    mouthWidth: d(lm['mouthCorner.L'], lm['mouthCorner.R']),
    noseLength: d(lm.noseBridge, lm.noseTip),
    lowerFace: dz(lm.noseTip, lm.gnathion),
    browAboveEye: Number.isFinite(browZ) && Number.isFinite(eyeZ) ? mm(browZ - eyeZ) : null,
    lipToChin: dz(lm.lowerLipMid, lm.gnathion),
    earTopVsEye: Number.isFinite(earZ) && Number.isFinite(eyeZ) ? mm(earZ - eyeZ) : null,
  };
  for (const [k, lim] of Object.entries(L.distances)) {
    const v = distances[k];
    const status: CheckStatus = v === null ? 'NOT TESTED' : v >= lim.range[0] && v <= lim.range[1] ? 'PASS' : 'FAIL';
    checks.push({
      id: `face.distance.${k}`,
      status,
      value: v ?? undefined,
      limit: v !== null && v < lim.range[0] ? lim.range[0] : lim.range[1],
      unit: 'mm',
      detail: `${lim.what}: ${v ?? 'n/a'} mm (provisional ${lim.range.join('–')} mm)`,
    });
  }
  const bf = browFollow(ex);
  const worstGap = bf ? Math.max(0, ...bf.states.map((x) => Math.max(-x.gapChangeMm.min, x.gapChangeMm.max))) : 0;
  const bfv = bf ? Math.max(bf.maxSlideMm, worstGap) : NaN;
  checks.push({
    id: 'face.brow-follow',
    status: !bf || !bf.states.length ? 'NOT TESTED' : bfv <= L.browFollow.pass ? 'PASS' : bfv <= L.browFollow.partial ? 'PARTIAL' : 'FAIL',
    value: Number.isFinite(bfv) ? round(bfv, 2) : undefined,
    limit: L.browFollow.pass,
    unit: 'mm',
    detail: !bf
      ? 'no eyebrow proxy in the export'
      : !bf.states.length
        ? 'no state other than neutral in the export'
        : `eyebrow vertices against the skin they lie on (${bf.bound} bound in neutral), per state: slide max mm, gap change min/max mm: ${bf.states
            .map((x) => `${x.state} ${x.slideMm} (${x.gapChangeMm.min}/${x.gapChangeMm.max})`)
            .join(', ')} (PASS ≤ ${L.browFollow.pass}, PARTIAL ≤ ${L.browFollow.partial}; estimates)`,
  });
  const tooFew = FACE_REGIONS.filter((r) => regionCounts[r] === 0);
  checks.push({
    id: 'face.regions',
    status: tooFew.length ? 'PARTIAL' : 'PASS',
    value: regions.unassigned.length,
    unit: 'unassigned vertices',
    detail: `vertices per region: ${FACE_REGIONS.map((r) => `${r} ${regionCounts[r]}`).join(', ')}, unassigned ${regions.unassigned.length}${tooFew.length ? `; empty: ${tooFew.join(', ')}` : ''} (approximate: labels and geometric rules)`,
  });
  return { state, landmarks: lm, notes, regionCounts, symmetry, midline: midlineErr, distances, browFollow: bf, checks };
}
