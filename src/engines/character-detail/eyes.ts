/**
 * Eye anatomy and placement from the head export (Stage III Part V, §5; global stage 4).
 *
 * The exported eye (Gen_eyes, the MakeHuman eye proxy) is two open spherical caps per side: an inner shell (the
 * eyeball: sclera with a recessed iris disc in front) and an outer shell (a transparent cover whose front bulges into
 * the cornea). Per eye and state this module measures:
 *
 *  - the shells (connected components of the side's vertices), the eyeball centre and radius (least-squares sphere,
 *    trimmed of the iris recess), the outer sphere, and their RMS residuals;
 *  - the gaze (eyeball centre → cornea), the cornea apex and its bulge above the outer sphere, the limbus radius (the
 *    edge of the bulge around the gaze axis) and the geometric iris radius (edge of the recess in the inner shell).
 *    The iris is the limbus circle geometrically; the pupil is a texture and is NOT MEASURED;
 *  - sclera = the outer shell outside the cornea region (area fraction);
 *  - placement against the lids: the palpebral aperture seen from the front (an orthographic raster of skin and eye
 *    near the eye: pixels whose front-most surface is the eye), its corners, width and height, the eye centre's offset
 *    from the aperture centroid, and how much of the iris disc the aperture shows;
 *  - lid clearance (signed distance from the eyelid skin vertices, labels orbicularis*, to the outer eye surface; < 0
 *    is inside the eye) and eye–skin triangle intersections (cross-object pairs);
 *  - L/R symmetry, the gaze pivot (eye bone head vs fitted centre) and, in the look states, the socket check (the
 *    centre must not move) and the rotation actually applied against the one the state asks for.
 *
 * Limits are provisional (generic adult anthropometry, orders of magnitude; see EYE_LIMITS) and every check says
 * which limit it used.
 */
import type { CheckStatus, DetailCheck, V3 } from './contracts.js';
import {
  boneFrame,
  centroid,
  connectedComponents,
  crossIntersections,
  dist3,
  dot3,
  frontRaster,
  getState,
  hasComponent,
  len3,
  mm,
  norm3,
  polygons,
  positions,
  rasterPoint,
  round,
  sub3,
  TriangleGrid,
  triangles,
  trianglesWithin,
  vertex,
  type HeadExport,
} from './head-export.js';

export type Side = 'L' | 'R';
export const SIDES: readonly Side[] = ['L', 'R'];

/**
 * Provisional limits (mm unless stated). Sources: generic adult ocular anthropometry as orders of magnitude (axial
 * length ≈ 23–25 mm, corneal diameter ≈ 11–12.5 mm, corneal apex ≈ 2–3 mm in front of the limbus plane, palpebral
 * fissure ≈ 27–32 mm wide and 8–12 mm high); not a measured population study. PROVISIONAL.
 */
export const EYE_LIMITS = {
  provisional: true,
  eyeballRadius: [10.5, 13.5] as const,
  sphereRms: 0.25,
  corneaBulge: [0.3, 3.0] as const,
  limbusRadius: [4.5, 7.0] as const,
  irisRadius: [4.5, 6.8] as const,
  apertureWidth: [22, 38] as const,
  apertureHeight: [6, 14] as const,
  /** eye centre vs aperture centroid, horizontal and vertical */
  centreOffset: 4,
  /** lid skin seen through the transparent outer shell: its depth behind the shell */
  throughCorneaDepthPass: 0.5,
  throughCorneaDepthFail: 1.5,
  /** lid skin inside the eye surface */
  lidPenetrationPass: 0.1,
  lidPenetrationFail: 0.5,
  /** L/R mirror error */
  symmetry: 0.5,
  /** eye bone head vs fitted centre */
  pivot: 1.0,
  /** centre displacement in a look state (the eye must stay in its socket) */
  socketShift: 0.5,
  /** applied rotation vs requested, degrees */
  rotationError: 2,
  /** new eye–skin triangle pairs in a look state vs neutral (contact pairs exist by design in neutral) */
  newSkinPairsPass: 0,
  newSkinPairsPartial: 200,
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Sphere fit

export interface SphereFit {
  center: V3;
  radius: number;
  /** RMS and maximum absolute residual of the vertices used (m) */
  rms: number;
  maxResidual: number;
  /** vertices used after trimming, and total */
  used: number;
  total: number;
}

/** Algebraic least-squares sphere through the listed vertices (Kåsa fit). */
export function fitSphere(P: ArrayLike<number>, idx: ArrayLike<number>): SphereFit {
  const A = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const b = [0, 0, 0, 0];
  // centre the data for conditioning
  const c0 = centroid(P, idx);
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    const x = P[3 * i] - c0[0],
      y = P[3 * i + 1] - c0[1],
      z = P[3 * i + 2] - c0[2];
    const r = [x, y, z, 1];
    const t = -(x * x + y * y + z * z);
    for (let a = 0; a < 4; a++) {
      b[a] += r[a] * t;
      for (let c = 0; c < 4; c++) A[a][c] += r[a] * r[c];
    }
  }
  const s = solve4(A, b);
  const center: V3 = [c0[0] - s[0] / 2, c0[1] - s[1] / 2, c0[2] - s[2] / 2];
  const radius = Math.sqrt(Math.max(0, (s[0] * s[0] + s[1] * s[1] + s[2] * s[2]) / 4 - s[3]));
  let ss = 0,
    mx = 0;
  for (let k = 0; k < idx.length; k++) {
    const d = dist3(vertex(P, idx[k]), center) - radius;
    ss += d * d;
    mx = Math.max(mx, Math.abs(d));
  }
  return { center, radius, rms: Math.sqrt(ss / Math.max(idx.length, 1)), maxResidual: mx, used: idx.length, total: idx.length };
}

function solve4(A: number[][], b: number[]): number[] {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-30) throw new Error('sphere fit: degenerate points');
    for (let r = 0; r < 4; r++)
      if (r !== c) {
        const f = M[r][c] / M[c][c];
        for (let k = c; k < 5; k++) M[r][k] -= f * M[c][k];
      }
  }
  return M.map((r, i) => r[4] / r[i]);
}

/**
 * Sphere fit trimmed of outliers: refit on the vertices whose residual is within 3 robust sigmas (1.4826 × median
 * absolute residual, at least `floor`), up to `iterations` times. Used to fit the eyeball without its iris recess
 * and the outer shell without its cornea bulge.
 */
export function robustSphere(P: ArrayLike<number>, idx: ArrayLike<number>, floor = 0.00005, iterations = 5): SphereFit {
  let used = Array.from(idx);
  let fit = fitSphere(P, used);
  for (let it = 0; it < iterations; it++) {
    const res = Array.from(idx, (i) => Math.abs(dist3(vertex(P, i), fit.center) - fit.radius));
    const sorted = [...res].sort((a, b) => a - b);
    const sigma = Math.max(1.4826 * sorted[sorted.length >> 1], floor);
    const next = Array.from(idx).filter((_, k) => res[k] <= 3 * sigma);
    if (next.length < 12 || next.length === used.length) break;
    used = next;
    fit = fitSphere(P, used);
  }
  return { ...fit, total: idx.length };
}

// ---------------------------------------------------------------------------------------------------------------
// Shells

export interface EyeShells {
  side: Side;
  /** eye vertex indices of the inner shell (eyeball: sclera + iris) and the outer shell (cornea cover) */
  inner: number[];
  outer: number[];
  /** every component of this side (2 expected) */
  components: number[][];
}

/**
 * Split Gen_eyes into the shells of each side: connected components, ranked by their median distance from the eye
 * bone head (from the centroid of the side when the state has no eye bone frame) — the outer shell (cornea cover) lies
 * outside the eyeball everywhere. A sphere fit per shell ranked them the same on the full exports but swapped them on a
 * front cap (a cut fixture), where the radius of a cap is poorly determined.
 */
export function eyeShells(ex: HeadExport, state = 'neutral'): Record<Side, EyeShells> {
  if (!hasComponent(ex, 'eyes')) throw new Error('eyes: the export has no eyes');
  const side = (ex.doc.static.eyes as { side?: Side[] }).side;
  if (!side) throw new Error('eyes: the export has no eye side labels');
  const P = positions(ex, state, 'eyes');
  const comps = connectedComponents(side.length, polygons(ex, 'eyes'));
  const out = {} as Record<Side, EyeShells>;
  for (const s of SIDES) {
    const mine = comps.filter((c) => side[c[0]] === s);
    for (const c of mine) if (c.some((i) => side[i] !== s)) throw new Error(`eyes: a shell of side ${s} has vertices of both sides`);
    if (mine.length < 2) throw new Error(`eyes: side ${s} has ${mine.length} shell(s), expected 2 (eyeball and cornea)`);
    const bone = getState(ex, state).bones[`eye.${s}`];
    const o: V3 = bone ? (bone.head as V3) : centroid(P, mine.flat());
    const median = (c: number[]) => {
      const d = c.map((i) => Math.hypot(P[3 * i] - o[0], P[3 * i + 1] - o[1], P[3 * i + 2] - o[2])).sort((a, b) => a - b);
      return d[d.length >> 1];
    };
    const ranked = mine.map((c) => ({ c, r: median(c) })).sort((a, b) => a.r - b.r);
    out[s] = { side: s, inner: ranked[0].c, outer: ranked[ranked.length - 1].c, components: mine };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Anatomy per eye

export interface EyeAnatomy {
  side: Side;
  state: string;
  eyeball: SphereFit;
  outerSphere: SphereFit;
  /** eyeball centre (m) */
  centre: V3;
  /** unit gaze direction, centre → cornea */
  gaze: V3;
  corneaApex: V3;
  /** apex height above the outer sphere (mm) */
  corneaBulgeMm: number;
  /** radius of the cornea's edge ring around the gaze axis (mm): the limbus, to the mesh's resolution */
  limbusRadiusMm: number;
  /** radial gap between the cornea's edge ring and the next ring of the outer shell (mm): the limbus lies in it */
  limbusGapMm: number;
  /** radius of the inner shell's front cap edge ring (the recessed iris disc, mm); the geometric iris is the limbus circle */
  irisRadiusMm: number;
  /** depth of the iris disc below the eyeball sphere at its centre (mm) */
  irisRecessMm: number;
  pupil: 'NOT MEASURED (texture)';
  /** fraction of the outer shell's area outside the cornea region (sclera cover) */
  scleraAreaFraction: number;
  /** eye bone head vs fitted centre (mm) */
  pivotOffsetMm: number;
  /** vertices of the outer shell in the cornea region */
  cornea: number[];
}

/**
 * Sphere of a shell fitted on its sclera band: the vertices more than `bandDeg` off the gaze axis (the front cap holds
 * the iris recess or the cornea bulge, about half the vertices of the MakeHuman eye). Two passes: the axis through the
 * eye bone, then through the first fit's centre.
 */
export function scleraSphere(P: ArrayLike<number>, idx: readonly number[], axisFrom: V3, axisDir: V3, bandDeg = 40): SphereFit {
  const cosBand = Math.cos((bandDeg * Math.PI) / 180);
  const band = (c: V3) => idx.filter((i) => dot3(norm3(sub3(vertex(P, i), c)), axisDir) < cosBand);
  let used = band(axisFrom);
  if (used.length < 12) throw new Error(`eyes: only ${used.length} sclera vertices outside ${bandDeg}° of the gaze axis`);
  let fit = fitSphere(P, used);
  used = band(fit.center);
  fit = fitSphere(P, used);
  return { ...fit, total: idx.length };
}

/**
 * Edge of a front cap: the largest gap between consecutive radial distances (from the gaze axis) of a shell's front
 * vertices within [lo, hi] m. The cap is everything at or inside `edge`; the next mesh ring starts at `next`.
 */
export function capEdge(radii: number[], lo = 0.002, hi = 0.012): { edge: number; next: number } {
  const r = [...radii].sort((a, b) => a - b);
  let out = { edge: 0, next: 0, gap: -1 };
  for (let k = 0; k + 1 < r.length; k++) {
    if (r[k] < lo || r[k + 1] > hi) continue;
    const gap = r[k + 1] - r[k];
    if (gap > out.gap) out = { edge: r[k], next: r[k + 1], gap };
  }
  return { edge: out.edge, next: out.next };
}

/** Anatomy of one eye in one state. */
export function eyeAnatomy(ex: HeadExport, side: Side, state = 'neutral', shells = eyeShells(ex, state)): EyeAnatomy {
  const P = positions(ex, state, 'eyes');
  const sh = shells[side];
  const bone = boneFrame(ex, state, `eye.${side}`);
  // prior gaze: the eye bone (head → tail); refined from the cornea region
  let gaze = norm3(sub3(bone.tail, bone.head));
  const eyeball = scleraSphere(P, sh.inner, bone.head, gaze);
  const outerSphere = scleraSphere(P, sh.outer, bone.head, gaze);
  const front = (i: number, c: V3) => dot3(sub3(vertex(P, i), c), gaze) > 0;
  const radial = (i: number, c: V3) => {
    const d = sub3(vertex(P, i), c);
    const a = dot3(d, gaze);
    return Math.sqrt(Math.max(0, dot3(d, d) - a * a));
  };
  // cornea: the front cap of the outer shell inside its edge ring (largest radial gap of the mesh rings)
  let edge = capEdge(sh.outer.filter((i) => front(i, outerSphere.center)).map((i) => radial(i, outerSphere.center)));
  let cornea = sh.outer.filter((i) => front(i, outerSphere.center) && radial(i, outerSphere.center) <= edge.edge + 1e-9);
  if (cornea.length >= 3) {
    gaze = norm3(sub3(centroid(P, cornea), eyeball.center));
    edge = capEdge(sh.outer.filter((i) => front(i, outerSphere.center)).map((i) => radial(i, outerSphere.center)));
    cornea = sh.outer.filter((i) => front(i, outerSphere.center) && radial(i, outerSphere.center) <= edge.edge + 1e-9);
  }
  let apex = sh.outer[0];
  let best = -Infinity;
  for (const i of sh.outer) {
    const d = dot3(sub3(vertex(P, i), eyeball.center), gaze);
    if (d > best) {
      best = d;
      apex = i;
    }
  }
  const corneaApex = vertex(P, apex);
  const inC = new Set(cornea);
  // iris: the front cap of the inner shell inside its edge ring; its recess below the eyeball sphere
  const irisEdge = capEdge(sh.inner.filter((i) => front(i, eyeball.center)).map((i) => radial(i, eyeball.center)));
  const iris = sh.inner.filter((i) => front(i, eyeball.center) && radial(i, eyeball.center) <= irisEdge.edge + 1e-9);
  const irisRecess = iris.length ? Math.max(...iris.map((i) => eyeball.radius - dist3(vertex(P, i), eyeball.center))) : 0;
  // sclera area fraction of the outer shell
  const tris = triangles(ex, 'eyes');
  const outerSet = new Set(sh.outer);
  let aAll = 0,
    aC = 0;
  for (let t = 0; t < tris.length; t += 3) {
    if (!outerSet.has(tris[t])) continue;
    const a = vertex(P, tris[t]),
      b = vertex(P, tris[t + 1]),
      c = vertex(P, tris[t + 2]);
    const ab = sub3(b, a),
      ac = sub3(c, a);
    const area = 0.5 * len3([ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]]);
    aAll += area;
    if (inC.has(tris[t]) && inC.has(tris[t + 1]) && inC.has(tris[t + 2])) aC += area;
  }
  return {
    side,
    state,
    eyeball,
    outerSphere,
    centre: eyeball.center,
    gaze,
    corneaApex,
    corneaBulgeMm: mm(dist3(corneaApex, outerSphere.center) - outerSphere.radius),
    limbusRadiusMm: mm(edge.edge),
    limbusGapMm: mm(edge.next - edge.edge),
    irisRadiusMm: mm(irisEdge.edge),
    irisRecessMm: mm(irisRecess),
    pupil: 'NOT MEASURED (texture)',
    scleraAreaFraction: round(aAll ? 1 - aC / aAll : 0, 4),
    pivotOffsetMm: mm(dist3(bone.head, eyeball.center)),
    cornea,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Placement against the lids

/** Eyelid skin vertices of a side (dominant label orbicularis*.<side>). */
export function eyelidVertices(ex: HeadExport, side: Side): number[] {
  const re = new RegExp(`^orbicularis\\d+\\.${side}$`);
  return ex.doc.static.skin.labels.flatMap((l, i) => (re.test(l) ? [i] : []));
}

export interface LidAperture {
  side: Side;
  /** aperture area seen from the front (mm²) and its pixel count at `resMm` */
  areaMm2: number;
  pixels: number;
  resMm: number;
  /** connected blobs of aperture pixels (1 expected) */
  blobs: number;
  inner: V3 | null;
  outer: V3 | null;
  /** inner → outer corner distance (mm) and vertical extent through the eye centre's column (mm) */
  widthMm: number;
  heightMm: number;
  centroid: V3 | null;
  /** eye centre minus aperture centroid: horizontal (towards the side's outer corner +) and vertical (mm) */
  centreOffsetMm: { horizontal: number; vertical: number };
  /** fraction of the iris disc (limbus circle, front view) inside the aperture */
  irisVisibleFraction: number;
  /** aperture pixels where the transparent outer shell is front-most and skin (lid lining) is the next surface */
  skinThroughCorneaPixels: number;
  /** largest depth of that skin behind the transparent shell (mm): ≈ 0 where the lid margin rests on the eye */
  skinThroughCorneaDepthMm: number;
}

/** The palpebral aperture of one eye seen from the front (orthographic raster at `res` m). */
export function lidAperture(ex: HeadExport, side: Side, state = 'neutral', anatomy = eyeAnatomy(ex, side, state), res = 0.00025): LidAperture {
  const sh = eyeShells(ex, state)[side];
  const PE = positions(ex, state, 'eyes');
  const PS = positions(ex, state, 'skin');
  const c = anatomy.centre;
  const win = { x0: c[0] - 0.026, x1: c[0] + 0.026, z0: c[2] - 0.02, z1: c[2] + 0.02 };
  const keepS = new Uint8Array(PS.length / 3);
  for (let i = 0; i < keepS.length; i++) if (Math.abs(PS[3 * i] - c[0]) < 0.035 && Math.abs(PS[3 * i + 2] - c[2]) < 0.03) keepS[i] = 1;
  const keepI = new Uint8Array(PE.length / 3);
  for (const i of sh.inner) keepI[i] = 1;
  const keepO = new Uint8Array(PE.length / 3);
  for (const i of sh.outer) keepO[i] = 1;
  const skinT = { P: PS, tris: trianglesWithin(triangles(ex, 'skin'), keepS) };
  const innerT = { P: PE, tris: trianglesWithin(triangles(ex, 'eyes'), keepI) };
  // layers: 0 skin, 1 eyeball (inner shell), 2 outer shell (cornea cover)
  const r = frontRaster([skinT, innerT, { P: PE, tris: trianglesWithin(triangles(ex, 'eyes'), keepO) }], win, res);
  // the outer shell is transparent: what is seen through it
  const behind = frontRaster([skinT, innerT], win, res);
  const ap: number[] = [];
  let throughCornea = 0,
    throughDepth = 0;
  for (let k = 0; k < r.layer.length; k++)
    if (r.layer[k] >= 1) {
      ap.push(k);
      if (r.layer[k] === 2 && behind.layer[k] === 0) {
        throughCornea++;
        throughDepth = Math.max(throughDepth, behind.depth[k] - r.depth[k]);
      }
    }
  const outward = side === 'L' ? 1 : -1;
  if (!ap.length)
    return {
      side,
      areaMm2: 0,
      pixels: 0,
      resMm: res * 1000,
      blobs: 0,
      inner: null,
      outer: null,
      widthMm: 0,
      heightMm: 0,
      centroid: null,
      centreOffsetMm: { horizontal: NaN, vertical: NaN },
      irisVisibleFraction: 0,
      skinThroughCorneaPixels: 0,
      skinThroughCorneaDepthMm: 0,
    };
  // blobs (4-connected)
  const lab = new Int32Array(r.layer.length).fill(-1);
  let blobs = 0;
  for (const s of ap) {
    if (lab[s] >= 0) continue;
    const stack = [s];
    lab[s] = blobs;
    while (stack.length) {
      const k = stack.pop() as number;
      const i = k % r.w,
        j = Math.floor(k / r.w);
      for (const [di, dj] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const ii = i + di,
          jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= r.w || jj >= r.h) continue;
        const kk = jj * r.w + ii;
        if (r.layer[kk] >= 1 && lab[kk] < 0) {
          lab[kk] = blobs;
          stack.push(kk);
        }
      }
    }
    blobs++;
  }
  // corners: extreme pixels along x (towards the midline = inner)
  const pts = ap.map((k) => rasterPoint(r, k));
  const xs = pts.map((p) => p[0] * outward);
  const xin = Math.min(...xs),
    xout = Math.max(...xs);
  const at = (x: number) => {
    const sel = pts.filter((_, q) => Math.abs(xs[q] - x) < res * 0.5);
    return centroidOf(sel);
  };
  const inner = at(xin),
    outer = at(xout);
  const col = pts.filter((p) => Math.abs(p[0] - c[0]) < res * 0.75);
  const height = col.length ? Math.max(...col.map((p) => p[2])) - Math.min(...col.map((p) => p[2])) + res : 0;
  const cen = centroidOf(pts);
  // iris disc in the front view: a disc of the limbus radius around the cornea apex projection
  const lr = anatomy.limbusRadiusMm / 1000;
  let inDisc = 0,
    visible = 0;
  for (let k = 0; k < r.layer.length; k++) {
    const p = rasterPoint(r, k);
    if (Math.hypot(p[0] - anatomy.corneaApex[0], p[2] - anatomy.corneaApex[2]) > lr) continue;
    inDisc++;
    if (r.layer[k] >= 1) visible++;
  }
  return {
    side,
    areaMm2: round(ap.length * res * res * 1e6, 2),
    pixels: ap.length,
    resMm: res * 1000,
    blobs,
    inner,
    outer,
    widthMm: mm(dist3(inner, outer)),
    heightMm: mm(height),
    centroid: cen,
    centreOffsetMm: { horizontal: mm((c[0] - cen[0]) * outward), vertical: mm(c[2] - cen[2]) },
    irisVisibleFraction: round(inDisc ? visible / inDisc : 0, 4),
    skinThroughCorneaPixels: throughCornea,
    skinThroughCorneaDepthMm: mm(throughDepth),
  };
}

function centroidOf(pts: V3[]): V3 {
  const c: V3 = [0, 0, 0];
  for (const p of pts) for (let k = 0; k < 3; k++) c[k] += p[k] / pts.length;
  return c;
}

export interface LidContact {
  side: Side;
  /** signed distance of eyelid skin vertices to the outer eye surface: min (mm; < 0 = inside the eye) */
  minClearanceMm: number;
  /** eyelid vertices inside the eye by more than 0.1 mm */
  penetrating: number;
  lidVertices: number;
  /** eye–skin triangle pairs (cross-object), and distinct eye / skin triangles involved */
  skinPairs: number;
  eyeTriangles: number;
  skinTriangles: number;
}

/** Lid clearance and eye–skin intersections of one eye in one state. */
export function lidContact(ex: HeadExport, side: Side, state = 'neutral', anatomy = eyeAnatomy(ex, side, state)): LidContact {
  const sh = eyeShells(ex, state)[side];
  const PE = positions(ex, state, 'eyes');
  const PS = positions(ex, state, 'skin');
  const keepOuter = new Uint8Array(PE.length / 3);
  for (const i of sh.outer) keepOuter[i] = 1;
  const outerTris = trianglesWithin(triangles(ex, 'eyes'), keepOuter);
  const grid = new TriangleGrid({ P: PE, tris: outerTris }, 0.002);
  const lids = eyelidVertices(ex, side);
  let minC = Infinity,
    pen = 0;
  const o = anatomy.outerSphere.center;
  for (const i of lids) {
    const v = vertex(PS, i);
    const near = grid.nearest(v, 0.01);
    if (!near.point) continue;
    // inside when the vertex is closer to the eye's centre than the surface point it projects to
    const inside = dist3(v, o) < dist3(near.point, o);
    const s = inside ? -near.distance : near.distance;
    if (s < minC) minC = s;
    if (s < -0.0001) pen++;
  }
  // eye–skin intersections: this side's eye against the skin near it
  const keepE = new Uint8Array(PE.length / 3);
  for (const i of [...sh.inner, ...sh.outer]) keepE[i] = 1;
  const c = anatomy.centre;
  const keepS = new Uint8Array(PS.length / 3);
  for (let i = 0; i < keepS.length; i++) if (dist3(vertex(PS, i), c) < 0.03) keepS[i] = 1;
  const eT = trianglesWithin(triangles(ex, 'eyes'), keepE);
  const sT = trianglesWithin(triangles(ex, 'skin'), keepS);
  const pairs = crossIntersections({ P: PE, tris: eT }, { P: PS, tris: sT });
  return {
    side,
    minClearanceMm: Number.isFinite(minC) ? mm(minC) : NaN,
    penetrating: pen,
    lidVertices: lids.length,
    skinPairs: pairs.length,
    eyeTriangles: new Set(pairs.map((p) => p[0])).size,
    skinTriangles: new Set(pairs.map((p) => p[1])).size,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Gaze

/** Yaw (+ = towards the character's left, +X) and pitch (+ = up) of a direction, degrees. */
export function gazeAngles(g: V3): { yaw: number; pitch: number } {
  return { yaw: (Math.atan2(g[0], -g[1]) * 180) / Math.PI, pitch: (Math.atan2(g[2], Math.hypot(g[0], g[1])) * 180) / Math.PI };
}

export interface EyeStateReport {
  state: string;
  requested: { yaw: number; pitch: number };
  /** rotation applied, measured from the gaze change against neutral (degrees) */
  applied: Record<Side, { yaw: number; pitch: number }>;
  /** fitted centre displacement against neutral (mm) */
  centreShiftMm: Record<Side, number>;
  contact: Record<Side, LidContact>;
  aperture: Record<Side, LidAperture>;
}

export interface EyeReport {
  anatomy: Record<Side, EyeAnatomy>;
  aperture: Record<Side, LidAperture>;
  contact: Record<Side, LidContact>;
  symmetry: { centreMm: number; radiusMm: number; apertureWidthMm: number };
  states: EyeStateReport[];
  checks: DetailCheck[];
}

const statusIn = (v: number, lo: number, hi: number): CheckStatus => (v >= lo && v <= hi ? 'PASS' : 'FAIL');
const throughStatus = (d: number): CheckStatus => (d <= EYE_LIMITS.throughCorneaDepthPass ? 'PASS' : d <= EYE_LIMITS.throughCorneaDepthFail ? 'PARTIAL' : 'FAIL');

/** The four diagonal gaze directions and the signs of their yaw (+ = the character's left) and pitch (+ = up). */
const DIAGONAL_GAZE: readonly (readonly [string, 1 | -1, 1 | -1])[] = [
  ['up left', 1, 1],
  ['up right', -1, 1],
  ['down left', 1, -1],
  ['down right', -1, -1],
];

/**
 * How much deeper a look state puts the eye into the lid lining than neutral (mm, < 0 = deeper): the change of the
 * penetration, min(0, clearance). A lid that stays outside the eye in both poses (clearance ≥ 0) is not in the lining,
 * however much the clearance shrinks: before, the plain change of the clearance read a lining that kept 0.17 mm off the
 * turned eye, after 0.47 mm at rest, as 0.3 mm deeper (PARTIAL). Where both clearances are negative (every head without
 * the correction profile) the value is the plain change, as before.
 */
export function liningDeeperMm(neutralMm: number, stateMm: number): number {
  return Math.min(0, stateMm) - Math.min(0, neutralMm);
}

/** Every eye measurement and check of an export: neutral anatomy and placement, then each look state. */
export function eyeReport(ex: HeadExport, opts: { states?: string[]; neutral?: string } = {}): EyeReport {
  const neutral = opts.neutral ?? 'neutral';
  const shells = eyeShells(ex, neutral);
  const anatomy = { L: eyeAnatomy(ex, 'L', neutral, shells), R: eyeAnatomy(ex, 'R', neutral, shells) };
  const aperture = { L: lidAperture(ex, 'L', neutral, anatomy.L), R: lidAperture(ex, 'R', neutral, anatomy.R) };
  const contact = { L: lidContact(ex, 'L', neutral, anatomy.L), R: lidContact(ex, 'R', neutral, anatomy.R) };
  const mirror = (v: V3): V3 => [-v[0], v[1], v[2]];
  const symmetry = {
    centreMm: mm(dist3(anatomy.L.centre, mirror(anatomy.R.centre))),
    radiusMm: mm(Math.abs(anatomy.L.eyeball.radius - anatomy.R.eyeball.radius)),
    apertureWidthMm: round(Math.abs(aperture.L.widthMm - aperture.R.widthMm), 2),
  };
  const lookStates = (opts.states ?? ex.doc.states.filter((s) => s.name !== neutral && (s.eyeYaw !== 0 || s.eyePitch !== 0)).map((s) => s.name)).filter((s) => s !== neutral);
  const states: EyeStateReport[] = [];
  for (const name of lookStates) {
    const st = getState(ex, name);
    const sh = eyeShells(ex, name);
    const a = { L: eyeAnatomy(ex, 'L', name, sh), R: eyeAnatomy(ex, 'R', name, sh) };
    const applied = {} as Record<Side, { yaw: number; pitch: number }>;
    const shift = {} as Record<Side, number>;
    for (const s of SIDES) {
      const g0 = gazeAngles(anatomy[s].gaze),
        g1 = gazeAngles(a[s].gaze);
      applied[s] = { yaw: round(g1.yaw - g0.yaw, 2), pitch: round(g1.pitch - g0.pitch, 2) };
      shift[s] = mm(dist3(a[s].centre, anatomy[s].centre));
    }
    states.push({
      state: name,
      requested: { yaw: st.eyeYaw, pitch: st.eyePitch },
      applied,
      centreShiftMm: shift,
      contact: { L: lidContact(ex, 'L', name, a.L), R: lidContact(ex, 'R', name, a.R) },
      aperture: { L: lidAperture(ex, 'L', name, a.L), R: lidAperture(ex, 'R', name, a.R) },
    });
  }
  return { anatomy, aperture, contact, symmetry, states, checks: eyeChecks(anatomy, aperture, contact, symmetry, states) };
}

function eyeChecks(
  anatomy: Record<Side, EyeAnatomy>,
  aperture: Record<Side, LidAperture>,
  contact: Record<Side, LidContact>,
  symmetry: EyeReport['symmetry'],
  states: EyeStateReport[],
): DetailCheck[] {
  const L = EYE_LIMITS;
  const out: DetailCheck[] = [];
  const both = <T>(f: (s: Side) => T) => SIDES.map(f);
  const worst = (ss: CheckStatus[]): CheckStatus => (ss.includes('FAIL') ? 'FAIL' : ss.includes('PARTIAL') ? 'PARTIAL' : 'PASS');
  const rad = both((s) => mm(anatomy[s].eyeball.radius));
  out.push({
    id: 'eyes.eyeball-radius',
    status: worst(rad.map((r) => statusIn(r, L.eyeballRadius[0], L.eyeballRadius[1]))),
    value: Math.max(...rad),
    limit: L.eyeballRadius[1],
    unit: 'mm',
    detail: `eyeball sphere radius L ${rad[0]} / R ${rad[1]} mm (provisional adult range ${L.eyeballRadius.join('–')} mm)`,
  });
  const rms = both((s) => mm(Math.max(anatomy[s].eyeball.rms, anatomy[s].outerSphere.rms)));
  out.push({
    id: 'eyes.sphere-fit',
    status: Math.max(...rms) <= L.sphereRms ? 'PASS' : 'PARTIAL',
    value: Math.max(...rms),
    limit: L.sphereRms,
    unit: 'mm',
    detail: `trimmed sphere RMS residual L ${rms[0]} / R ${rms[1]} mm`,
  });
  const bulge = both((s) => anatomy[s].corneaBulgeMm);
  out.push({
    id: 'eyes.cornea-bulge',
    status: worst(bulge.map((b) => statusIn(b, L.corneaBulge[0], L.corneaBulge[1]))),
    value: Math.min(...bulge),
    limit: L.corneaBulge[0],
    unit: 'mm',
    detail: `cornea apex above the outer sphere L ${bulge[0]} / R ${bulge[1]} mm (provisional ${L.corneaBulge.join('–')})`,
  });
  const limbus = both((s) => anatomy[s].limbusRadiusMm);
  out.push({
    id: 'eyes.limbus-radius',
    status: worst(limbus.map((b) => statusIn(b, L.limbusRadius[0], L.limbusRadius[1]))),
    value: Math.max(...limbus),
    limit: L.limbusRadius[1],
    unit: 'mm',
    detail: `limbus (cornea edge) radius L ${limbus[0]} / R ${limbus[1]} mm (provisional ${L.limbusRadius.join('–')}); geometric iris = limbus circle`,
  });
  const iris = both((s) => anatomy[s].irisRadiusMm);
  out.push({
    id: 'eyes.iris-radius',
    status: worst(iris.map((b) => statusIn(b, L.irisRadius[0], L.irisRadius[1]))),
    value: Math.max(...iris),
    limit: L.irisRadius[1],
    unit: 'mm',
    detail: `recessed iris disc radius L ${iris[0]} / R ${iris[1]} mm (provisional ${L.irisRadius.join('–')}); pupil NOT MEASURED (texture)`,
  });
  const aw = both((s) => aperture[s].widthMm),
    ah = both((s) => aperture[s].heightMm);
  out.push({
    id: 'eyes.aperture',
    status: worst([
      ...aw.map((w) => statusIn(w, L.apertureWidth[0], L.apertureWidth[1])),
      ...ah.map((h) => statusIn(h, L.apertureHeight[0], L.apertureHeight[1])),
      ...both((s) => (aperture[s].blobs === 1 ? 'PASS' : 'FAIL') as CheckStatus),
    ]),
    value: Math.max(...aw),
    limit: L.apertureWidth[1],
    unit: 'mm',
    detail: `palpebral aperture (front) width L ${aw[0]} / R ${aw[1]} mm, height L ${ah[0]} / R ${ah[1]} mm, blobs L ${aperture.L.blobs} / R ${aperture.R.blobs} (provisional width ${L.apertureWidth.join('–')}, height ${L.apertureHeight.join('–')})`,
  });
  const off = both((s) => Math.max(Math.abs(aperture[s].centreOffsetMm.horizontal), Math.abs(aperture[s].centreOffsetMm.vertical)));
  out.push({
    id: 'eyes.centre-in-aperture',
    status: Math.max(...off) <= L.centreOffset ? 'PASS' : 'FAIL',
    value: round(Math.max(...off), 2),
    limit: L.centreOffset,
    unit: 'mm',
    detail: `eye centre − aperture centroid: L h ${aperture.L.centreOffsetMm.horizontal} v ${aperture.L.centreOffsetMm.vertical}, R h ${aperture.R.centreOffsetMm.horizontal} v ${aperture.R.centreOffsetMm.vertical} mm; iris visible L ${aperture.L.irisVisibleFraction} / R ${aperture.R.irisVisibleFraction}`,
  });
  const clr = both((s) => contact[s].minClearanceMm);
  const lidStatus = (c: number): CheckStatus => (c >= -L.lidPenetrationPass ? 'PASS' : c >= -L.lidPenetrationFail ? 'PARTIAL' : 'FAIL');
  out.push({
    id: 'eyes.lid-clearance',
    status: worst(clr.map(lidStatus)),
    value: Math.min(...clr),
    limit: -L.lidPenetrationPass,
    unit: 'mm',
    detail: `min signed distance eyelid skin (all orbicularis* vertices, the hidden lid lining included) → outer eye surface L ${clr[0]} / R ${clr[1]} mm (< 0 inside; PASS ≥ −${L.lidPenetrationPass}, PARTIAL ≥ −${L.lidPenetrationFail}); lid vertices inside > 0.1 mm: L ${contact.L.penetrating} / R ${contact.R.penetrating} of ${contact.L.lidVertices}; eye–skin triangle pairs L ${contact.L.skinPairs} / R ${contact.R.skinPairs} (the MakeHuman eye is seated into the lid lining: contact pairs exist by design)`,
  });
  const blobs = both((s) => aperture[s].blobs);
  const through = both((s) => aperture[s].skinThroughCorneaPixels);
  const depth = both((s) => aperture[s].skinThroughCorneaDepthMm);
  out.push({
    id: 'eyes.lid-visible',
    status: worst([blobs.every((b) => b === 1) ? 'PASS' : 'FAIL', throughStatus(Math.max(...depth))]),
    value: Math.max(...depth),
    limit: L.throughCorneaDepthPass,
    unit: 'mm',
    detail: `front view: aperture blobs L ${blobs[0]} / R ${blobs[1]} (1 = no eye poking through the lids elsewhere); lid skin seen through the transparent outer shell L ${through[0]} / R ${through[1]} pixels at ${aperture.L.resMm} mm, at most ${Math.max(...depth)} mm behind it (PASS ≤ ${L.throughCorneaDepthPass}: the lid margin rests on the eye; PARTIAL ≤ ${L.throughCorneaDepthFail})`,
  });
  out.push({
    id: 'eyes.symmetry',
    status: symmetry.centreMm <= L.symmetry && symmetry.radiusMm <= L.symmetry ? 'PASS' : 'FAIL',
    value: Math.max(symmetry.centreMm, symmetry.radiusMm),
    limit: L.symmetry,
    unit: 'mm',
    detail: `mirror error of the centres ${symmetry.centreMm} mm, radius difference ${symmetry.radiusMm} mm, aperture width difference ${symmetry.apertureWidthMm} mm`,
  });
  const piv = both((s) => anatomy[s].pivotOffsetMm);
  out.push({
    id: 'eyes.gaze-pivot',
    status: Math.max(...piv) <= L.pivot ? 'PASS' : Math.max(...piv) <= 2 * L.pivot ? 'PARTIAL' : 'FAIL',
    value: Math.max(...piv),
    limit: L.pivot,
    unit: 'mm',
    detail: `eye bone head vs fitted eyeball centre L ${piv[0]} / R ${piv[1]} mm`,
  });
  for (const st of states) {
    const shift = Math.max(st.centreShiftMm.L, st.centreShiftMm.R);
    const rotErr = Math.max(...both((s) => Math.hypot(st.applied[s].yaw - st.requested.yaw, st.applied[s].pitch - st.requested.pitch)));
    const newPairs = Math.max(...both((s) => st.contact[s].skinPairs - contact[s].skinPairs));
    const minClr = Math.min(...both((s) => st.contact[s].minClearanceMm));
    const socket: CheckStatus = shift <= L.socketShift ? 'PASS' : 'FAIL';
    const rot: CheckStatus = rotErr <= L.rotationError ? 'PASS' : 'FAIL';
    const pairs: CheckStatus = newPairs <= L.newSkinPairsPass ? 'PASS' : newPairs <= L.newSkinPairsPartial ? 'PARTIAL' : 'FAIL';
    const visible = worst([both((s) => st.aperture[s].blobs === 1).every(Boolean) ? 'PASS' : 'FAIL', throughStatus(Math.max(...both((s) => st.aperture[s].skinThroughCorneaDepthMm)))]);
    // the rotation must not push the eye deeper into the (hidden) lid lining than neutral by more than the PARTIAL limit
    const deeper = Math.min(...both((s) => liningDeeperMm(contact[s].minClearanceMm, st.contact[s].minClearanceMm)));
    const lining: CheckStatus = deeper >= -L.lidPenetrationPass ? 'PASS' : deeper >= -L.lidPenetrationFail ? 'PARTIAL' : 'FAIL';
    out.push({
      id: `eyes.${st.state}`,
      status: worst([socket, rot, pairs, visible, lining]),
      value: round(rotErr, 2),
      limit: L.rotationError,
      unit: 'deg',
      detail: `requested yaw ${st.requested.yaw} pitch ${st.requested.pitch}; applied L yaw ${st.applied.L.yaw} pitch ${st.applied.L.pitch}, R yaw ${st.applied.R.yaw} pitch ${st.applied.R.pitch} (${rot}); centre shift L ${st.centreShiftMm.L} / R ${st.centreShiftMm.R} mm (${socket}, limit ${L.socketShift}); eye–skin pairs L ${st.contact.L.skinPairs} / R ${st.contact.R.skinPairs}, new vs neutral max ${newPairs} (${pairs}); lid clearance min ${minClr} mm, change vs neutral ${round(deeper, 2)} mm (${lining}); visible lids (${visible}): aperture blobs L ${st.aperture.L.blobs} / R ${st.aperture.R.blobs}, skin through cornea L ${st.aperture.L.skinThroughCorneaPixels} / R ${st.aperture.R.skinThroughCorneaPixels} px, ≤ ${Math.max(st.aperture.L.skinThroughCorneaDepthMm, st.aperture.R.skinThroughCorneaDepthMm)} mm deep, iris visible L ${st.aperture.L.irisVisibleFraction} / R ${st.aperture.R.irisVisibleFraction}`,
    });
  }
  // the lids are driven by yaw and pitch together: a diagonal gaze is not covered by the two alone
  const missing = DIAGONAL_GAZE.filter(([, yaw, pitch]) => !states.some((st) => Math.sign(st.requested.yaw) === yaw && Math.sign(st.requested.pitch) === pitch)).map(([name]) => name);
  if (missing.length)
    out.push({
      id: 'eyes.diagonal-gaze',
      status: 'NOT TESTED',
      detail: `the export has no combined yaw and pitch state ${missing.join(', ')} (head_export 1.4.0 writes lookUpLeft, lookUpRight, lookDownLeft and lookDownRight)`,
    });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Visor

export interface VisorSeenThrough {
  /** whether the export has a visor */
  visor: boolean;
  /** per view: components seen through the visor (throughTransparent fraction > 0) and their fractions */
  views: Record<string, Record<string, { visible: number; throughTransparent: number }>>;
  note: string;
}

/**
 * Which face components the exporter's ray cast saw through the transparent visor, per view (one state). The
 * combined optical transmission (visor × cornea) is a renderer matter and is not computed here.
 */
export function visorSeenThrough(ex: HeadExport, state = 'neutral'): VisorSeenThrough {
  const st = getState(ex, state);
  const views: VisorSeenThrough['views'] = {};
  for (const [v, vis] of Object.entries(st.visibility)) {
    views[v] = {};
    for (const [c, m] of Object.entries(vis.components)) if (m.throughTransparent > 0) views[v][c] = { visible: m.visible, throughTransparent: m.throughTransparent };
  }
  return {
    visor: hasComponent(ex, 'visor'),
    views,
    note: 'ray-cast fractions of sampled vertices (exporter); the combined transmission of visor and cornea is a renderer matter and is not computed here',
  };
}
