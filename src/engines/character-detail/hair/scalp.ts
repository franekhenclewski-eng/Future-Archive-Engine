/**
 * Scalp surface of the hair system (Stage III Part V, §8; global stage 4), in the hair head frame.
 *
 * Hair head frame: origin at the head joint, x = the character's left, y = backwards (the character faces −y), z = up.
 * It is the head bone's frame with its axes renamed (the MakeHuman pose-bone axes are x forward, y along the bone,
 * z to the character's right): x_hair = −z_bone, y_hair = −x_bone, z_hair = y_bone (headFrameFromBone). At rest it is
 * the world's axes, tilted with the head; GroomSpec.parting (along x) and container openBelowZ (along z) use it.
 *
 * From a real head export (blender/head_export.py, fae.character-detail.head-export/1) the scalp is the subset of the
 * skin whose dominant bone is `head` above a hairline. The hairline is derived from landmarks measured on the skin:
 *   brows   mean and top height of the exported brow mesh;
 *   chin    lowest non-neck skin vertex on the front midline;
 *   ears    head-weighted skin wider than the cranium above it (|x| > cranium width + 4 mm), below the brow top + 15 mm:
 *           their top, bottom, front and back;
 *   nape    10 mm below the ear lobes (estimate: the nape hairline sits near the lobe level);
 *   front   hairline = brows + (brows − chin) / 2: the facial-thirds rule (trichion–glabella ≈ ½ glabella–menton).
 * The hairline height is interpolated over the azimuth around the cranium centre: front, temple (30 % down towards the
 * ear top), sideburn (to mid-ear in front of the ear), over the ear (8 mm above its top), behind it (down to the lobe)
 * and the nape. These are rules, not measurements of a real hairline: scalpChecks judges the result against
 * anthropometric ranges and the MakeHuman hair cards of the export (cardRootCoverage).
 *
 * The analytic fallback (analyticScalp) is the same hairline on an ellipsoid (the cranium fit, or one given), for a
 * character without an export.
 */
import type { Collider, DetailCheck, RigidFrame, V3 } from '../contracts.js';
import { boneFrame, positions, restMatrix, triangles, TriangleGrid, closestPointOnTriangle, type HeadExport } from '../head-export.js';
import {
  fitEllipsoid,
  frameToLocal,
  helmetContainerFromShell,
  neckCapsule,
  radialSurfaceFromMesh,
  type Ellipsoid,
  type EllipsoidFit,
  type EquipmentContainer,
  type RadialSurface,
} from './collision.js';

const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: ArrayLike<number>): number => Math.hypot(a[0], a[1], a[2]);
const neg = (a: V3): V3 => [-a[0], -a[1], -a[2]];
const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const r1 = (v: number): number => Math.round(v * 10) / 10;
const DEG = 180 / Math.PI;

// ---------------------------------------------------------------------------------------------------------------
// Frames

/** The hair head frame of a head bone frame (pose-bone axes: x forward, y up the bone, z to the character's right). */
export function headFrameFromBone(b: RigidFrame): RigidFrame {
  return { origin: [...b.origin] as V3, x: neg(b.z), y: neg(b.x), z: [...b.y] as V3 };
}

/** Inverse of headFrameFromBone. */
export function boneFrameFromHead(h: RigidFrame): RigidFrame {
  return { origin: [...h.origin] as V3, x: neg(h.y), y: [...h.z] as V3, z: neg(h.x) };
}

/** World points (flat xyz) in a frame's local coordinates. */
export function toFrame(P: ArrayLike<number>, f: RigidFrame): Float64Array {
  const out = new Float64Array(P.length);
  for (let i = 0; i < P.length; i += 3) {
    const l = frameToLocal(f, [P[i], P[i + 1], P[i + 2]]);
    out[i] = l[0];
    out[i + 1] = l[1];
    out[i + 2] = l[2];
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Inputs

/** What the scalp needs from a head: skin (head frame) with dominant-bone labels, and the brows. */
export interface HeadSkin {
  positions: Float64Array;
  triangles: Int32Array;
  labels: readonly string[];
  brows: Float64Array;
  /** neck01's head in the head frame (for the neck collider), when known */
  neckBase?: V3;
}

/** The skin, brows and neck base of a head export in the hair head frame of a state (default neutral). */
export function headSkinFromExport(ex: HeadExport, state = 'neutral'): HeadSkin {
  const f = headFrameFromBone(boneFrame(ex, state, 'head'));
  const m = restMatrix(ex, 'neck01');
  return {
    positions: toFrame(positions(ex, state, 'skin'), f),
    triangles: triangles(ex, 'skin'),
    labels: ex.doc.static.skin.labels,
    brows: toFrame(positions(ex, state, 'brows'), f),
    ...(m ? { neckBase: frameToLocal(f, [m[3], m[7], m[11]]) } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Landmarks and hairline

export interface ScalpLandmarks {
  /** cranium ellipsoid centre (azimuths are measured around its x, y) */
  centre: V3;
  browZ: number;
  browTopZ: number;
  /** front-most brow point (y) */
  browFrontY: number;
  chinZ: number;
  crownZ: number;
  ear: { topZ: number; bottomZ: number; frontAzimuth: number; backAzimuth: number; x: number };
  napeZ: number;
  hairlineFrontZ: number;
}

/** Ratios of the hairline profile (rules; see the module comment). */
export const HAIRLINE_RULES = {
  /** forehead height as a share of the brow–chin height (facial thirds) */
  foreheadOfBrowChin: 0.5,
  /** temple: this share of the way from the front hairline down to the line over the ear */
  templeDrop: 0.3,
  /** the temple point lies this many degrees in front of the ear */
  templeBeforeEar: 20,
  /** the hairline passes this far above the ear (m) */
  overEar: 0.008,
  /** degrees behind the ear where the hairline reaches the lobe level */
  behindEar: 15,
  /** nape hairline below the lobe (m, estimate) */
  napeBelowLobe: 0.01,
  /** ears: head-weighted skin wider than the cranium above them by this much (m) */
  earProtrusion: 0.004,
} as const;

/** Azimuth of a point around the cranium centre, degrees: 0 = front (−y), 90 = either side, 180 = back. */
export function azimuthDeg(l: Pick<ScalpLandmarks, 'centre'>, p: ArrayLike<number>): number {
  return Math.atan2(Math.abs(p[0] - l.centre[0]), -(p[1] - l.centre[1])) * DEG;
}

/** Hairline height (head frame z) at an azimuth (degrees, 0 front … 180 back; symmetric). */
export function hairlineZ(l: ScalpLandmarks, azimuth: number): number {
  const a = Math.min(180, Math.abs(azimuth));
  const R = HAIRLINE_RULES;
  const over = l.ear.topZ + R.overEar;
  const mid = (l.ear.topZ + l.ear.bottomZ) / 2;
  const ef = l.ear.frontAzimuth,
    eb = l.ear.backAzimuth;
  const pts: Array<[number, number]> = [
    [0, l.hairlineFrontZ],
    [Math.max(1, ef - R.templeBeforeEar), l.hairlineFrontZ - R.templeDrop * (l.hairlineFrontZ - over)],
    [ef - 1, mid],
    [ef, over],
    [eb, over],
    [Math.min(179, eb + R.behindEar), l.ear.bottomZ],
    [180, l.napeZ],
  ];
  for (let i = 1; i < pts.length; i++) {
    const [a0, z0] = pts[i - 1],
      [a1, z1] = pts[i];
    if (a <= a1) return a1 > a0 ? z0 + ((a - a0) / (a1 - a0)) * (z1 - z0) : z1;
  }
  return l.napeZ;
}

export interface ScalpLandmarkResult {
  landmarks: ScalpLandmarks;
  /** cranium vertices (the ellipsoid fit's points) and ear vertices, indices into the skin */
  cranium: number[];
  ears: number[];
  fit: EllipsoidFit;
}

/** Landmarks of a head skin (see the module comment for each rule). */
export function scalpLandmarks(skin: HeadSkin): ScalpLandmarkResult {
  const P = skin.positions,
    lab = skin.labels;
  const n = lab.length;
  if (P.length !== 3 * n) throw new Error(`scalp: ${P.length / 3} skin vertices for ${n} labels`);
  if (!skin.brows.length) throw new Error('scalp: the brows are needed for the hairline');
  const head: number[] = [];
  for (let i = 0; i < n; i++) if (lab[i] === 'head') head.push(i);
  if (head.length < 50) throw new Error(`scalp: only ${head.length} skin vertices are dominated by the head bone`);
  let browZ = 0,
    browTopZ = -Infinity,
    browFrontY = Infinity;
  const nb = skin.brows.length / 3;
  for (let i = 0; i < nb; i++) {
    browZ += skin.brows[3 * i + 2] / nb;
    browTopZ = Math.max(browTopZ, skin.brows[3 * i + 2]);
    browFrontY = Math.min(browFrontY, skin.brows[3 * i + 1]);
  }
  let frontY = Infinity,
    crownZ = -Infinity;
  for (let i = 0; i < n; i++) frontY = Math.min(frontY, P[3 * i + 1]);
  for (const i of head) crownZ = Math.max(crownZ, P[3 * i + 2]);
  // chin: lowest non-neck vertex on the front midline (front 60 % of the face depth)
  let chinZ = Infinity;
  for (let i = 0; i < n; i++) if (!lab[i].startsWith('neck') && Math.abs(P[3 * i]) < 0.01 && P[3 * i + 1] < 0.4 * frontY) chinZ = Math.min(chinZ, P[3 * i + 2]);
  if (!Number.isFinite(chinZ)) throw new Error('scalp: no chin found on the front midline');
  // cranium width right above the ears, then the ears: wider than that, below the brow top + 15 mm
  let craniumX = 0;
  for (const i of head) {
    const z = P[3 * i + 2];
    if (z > browTopZ + 0.015 && z < browTopZ + 0.05) craniumX = Math.max(craniumX, Math.abs(P[3 * i]));
  }
  const ears: number[] = [];
  for (const i of head) if (Math.abs(P[3 * i]) > craniumX + HAIRLINE_RULES.earProtrusion && P[3 * i + 2] < browTopZ + 0.015 && P[3 * i + 2] > chinZ) ears.push(i);
  if (ears.length < 10) throw new Error(`scalp: ears not found (${ears.length} vertices wider than the cranium)`);
  const earSet = new Set(ears);
  // cranium: head-weighted, not ears, above the brows, or behind the centre above the lobes
  let earBottom = Infinity;
  for (const i of ears) earBottom = Math.min(earBottom, P[3 * i + 2]);
  let midY = 0;
  for (const i of head) midY += P[3 * i + 1] / head.length;
  const cranium = head.filter((i) => !earSet.has(i) && (P[3 * i + 2] > browTopZ || (P[3 * i + 1] > midY && P[3 * i + 2] > earBottom)));
  const fit = fitEllipsoid(P, cranium);
  const centre = fit.center;
  let topZ = -Infinity,
    bottomZ = Infinity,
    fa = Infinity,
    ba = -Infinity,
    ex = 0;
  for (const i of ears) {
    const p = [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
    topZ = Math.max(topZ, p[2]);
    bottomZ = Math.min(bottomZ, p[2]);
    const a = azimuthDeg({ centre }, p);
    fa = Math.min(fa, a);
    ba = Math.max(ba, a);
    ex += Math.abs(p[0]) / ears.length;
  }
  const R = HAIRLINE_RULES;
  const landmarks: ScalpLandmarks = {
    centre,
    browZ,
    browTopZ,
    browFrontY,
    chinZ,
    crownZ,
    ear: { topZ, bottomZ, frontAzimuth: fa, backAzimuth: ba, x: ex },
    napeZ: bottomZ - R.napeBelowLobe,
    hairlineFrontZ: browZ + R.foreheadOfBrowChin * (browZ - chinZ),
  };
  return { landmarks, cranium, ears, fit };
}

// ---------------------------------------------------------------------------------------------------------------
// Scalp mesh

export interface ScalpMesh {
  source: 'export' | 'analytic' | 'fixture';
  /** head frame, xyz per vertex (m) */
  positions: Float64Array;
  triangles: Int32Array;
  /** outward unit normals per vertex */
  normals: Float64Array;
  /** area per triangle (m²) and in total */
  triangleArea: Float64Array;
  area: number;
  landmarks: ScalpLandmarks;
  /** the cranium ellipsoid (head collider) */
  cranium: Ellipsoid;
}

/** Area of each triangle (m²). */
export function triangleAreas(P: ArrayLike<number>, tris: ArrayLike<number>): Float64Array {
  const out = new Float64Array(tris.length / 3);
  for (let t = 0; t < out.length; t++) {
    const a = tris[3 * t],
      b = tris[3 * t + 1],
      c = tris[3 * t + 2];
    const e1 = [P[3 * b] - P[3 * a], P[3 * b + 1] - P[3 * a + 1], P[3 * b + 2] - P[3 * a + 2]];
    const e2 = [P[3 * c] - P[3 * a], P[3 * c + 1] - P[3 * a + 1], P[3 * c + 2] - P[3 * a + 2]];
    out[t] = len(cross(e1, e2)) / 2;
  }
  return out;
}

/** Area-weighted vertex normals turned to point away from `centre`. */
export function outwardNormals(P: ArrayLike<number>, tris: ArrayLike<number>, centre: V3): Float64Array {
  const nv = P.length / 3;
  const N = new Float64Array(nv * 3);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t],
      b = tris[t + 1],
      c = tris[t + 2];
    const n = cross([P[3 * b] - P[3 * a], P[3 * b + 1] - P[3 * a + 1], P[3 * b + 2] - P[3 * a + 2]], [P[3 * c] - P[3 * a], P[3 * c + 1] - P[3 * a + 1], P[3 * c + 2] - P[3 * a + 2]]);
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) N[3 * v + k] += n[k];
  }
  for (let v = 0; v < nv; v++) {
    const p = [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
    let n: V3 = [N[3 * v], N[3 * v + 1], N[3 * v + 2]];
    const r = sub(p, centre);
    if (len(n) < 1e-15) n = r;
    if (dot(n, r) < 0) n = neg(n);
    const l = len(n) || 1;
    N[3 * v] = n[0] / l;
    N[3 * v + 1] = n[1] / l;
    N[3 * v + 2] = n[2] / l;
  }
  return N;
}

/** A scalp mesh from kept vertices of a mesh: reindexed, triangles with all three vertices kept. */
function submesh(P: ArrayLike<number>, tris: ArrayLike<number>, keep: (i: number) => boolean): { positions: Float64Array; triangles: Int32Array; map: Int32Array } {
  const nv = P.length / 3;
  const map = new Int32Array(nv).fill(-1);
  const t: number[] = [];
  for (let k = 0; k < tris.length; k += 3) if (keep(tris[k]) && keep(tris[k + 1]) && keep(tris[k + 2])) t.push(tris[k], tris[k + 1], tris[k + 2]);
  let m = 0;
  for (const v of t) if (map[v] < 0) map[v] = m++;
  const out = new Float64Array(m * 3);
  for (let v = 0; v < nv; v++) if (map[v] >= 0) out.set([P[3 * v], P[3 * v + 1], P[3 * v + 2]], 3 * map[v]);
  return { positions: out, triangles: Int32Array.from(t, (v) => map[v]), map };
}

function finish(source: ScalpMesh['source'], positionsP: Float64Array, tris: Int32Array, landmarks: ScalpLandmarks, cranium: Ellipsoid): ScalpMesh {
  if (!tris.length) throw new Error('scalp: no scalp triangles above the hairline');
  const triangleArea = triangleAreas(positionsP, tris);
  let area = 0;
  for (const a of triangleArea) area += a;
  return { source, positions: positionsP, triangles: tris, normals: outwardNormals(positionsP, tris, cranium.center), triangleArea, area, landmarks, cranium };
}

/** The scalp of a head skin: head-dominated, not ears, above the hairline. */
export function scalpFromSkin(skin: HeadSkin): ScalpMesh & { skinIndex: Int32Array } {
  const { landmarks, ears, fit } = scalpLandmarks(skin);
  const P = skin.positions;
  const earSet = new Set(ears);
  const keep = (i: number): boolean => skin.labels[i] === 'head' && !earSet.has(i) && P[3 * i + 2] >= hairlineZ(landmarks, azimuthDeg(landmarks, [P[3 * i], P[3 * i + 1]])) - 1e-12;
  const m = submesh(P, skin.triangles, keep);
  const skinIndex = new Int32Array(m.positions.length / 3);
  m.map.forEach((v, i) => {
    if (v >= 0) skinIndex[v] = i;
  });
  return { ...finish('export', m.positions, m.triangles, landmarks, { center: fit.center, radii: fit.radii }), skinIndex };
}

/** The scalp of a head export state (default neutral), in that state's hair head frame. */
export function scalpFromHeadExport(ex: HeadExport, state = 'neutral'): ScalpMesh & { skinIndex: Int32Array } {
  return scalpFromSkin(headSkinFromExport(ex, state));
}

/**
 * Landmarks of e2e-01 relative to its cranium ellipsoid (z offsets over r_z, azimuths in degrees, ear x over r_x),
 * measured with scalpLandmarks on output/_detail/head/e2e-01.json (tests/fixtures/character-detail/scalp-e2e-01.json
 * keeps the measured landmarks; a test checks these ratios reproduce them). The analytic fallback scales them.
 */
export const REFERENCE_LANDMARK_RATIOS = {
  browZ: -0.1527,
  browTopZ: -0.1024,
  browFrontY: -1.0144,
  chinZ: -1.4859,
  crownZ: 0.9539,
  earTopZ: -0.1435,
  earBottomZ: -0.726,
  earFrontAzimuth: 83.7,
  earBackAzimuth: 104.3,
  earX: 1.0049,
} as const;

/** Landmarks scaled from the e2e-01 reference onto an ellipsoid (the analytic fallback). */
export function defaultLandmarks(e: Ellipsoid): ScalpLandmarks {
  const R = REFERENCE_LANDMARK_RATIOS;
  const z = (k: number): number => e.center[2] + k * e.radii[2];
  const browZ = z(R.browZ),
    chinZ = z(R.chinZ),
    bottomZ = z(R.earBottomZ);
  return {
    centre: [...e.center] as V3,
    browZ,
    browTopZ: z(R.browTopZ),
    browFrontY: e.center[1] + R.browFrontY * e.radii[1],
    chinZ,
    crownZ: z(R.crownZ),
    ear: { topZ: z(R.earTopZ), bottomZ, frontAzimuth: R.earFrontAzimuth, backAzimuth: R.earBackAzimuth, x: R.earX * e.radii[0] },
    napeZ: bottomZ - HAIRLINE_RULES.napeBelowLobe,
    hairlineFrontZ: browZ + HAIRLINE_RULES.foreheadOfBrowChin * (browZ - chinZ),
  };
}

/**
 * Analytic fallback: the part of an ellipsoid above the hairline (landmarks default to defaultLandmarks), as a
 * latitude–longitude mesh (`resolution` columns around, resolution / 2 rows from the bottom of the hairline to the top).
 */
export function analyticScalp(e: Ellipsoid, landmarks: ScalpLandmarks = defaultLandmarks(e), resolution = 64): ScalpMesh {
  if (!(resolution >= 8)) throw new Error('scalp: resolution must be at least 8');
  const nu = Math.round(resolution),
    nv = Math.round(resolution / 2);
  const zMin = Math.min(landmarks.napeZ, landmarks.ear.bottomZ, landmarks.hairlineFrontZ) - 0.002;
  const vMin = Math.asin(Math.max(-1, Math.min(1, (zMin - e.center[2]) / e.radii[2])));
  const P: number[] = [];
  const idx = (iu: number, iv: number): number => (iv === nv ? nu * nv : iv * nu + (iu % nu));
  for (let iv = 0; iv < nv; iv++) {
    const v = vMin + (iv / nv) * (Math.PI / 2 - vMin);
    for (let iu = 0; iu < nu; iu++) {
      const u = -Math.PI + (iu / nu) * 2 * Math.PI;
      P.push(e.center[0] + e.radii[0] * Math.sin(u) * Math.cos(v), e.center[1] - e.radii[1] * Math.cos(u) * Math.cos(v), e.center[2] + e.radii[2] * Math.sin(v));
    }
  }
  P.push(e.center[0], e.center[1], e.center[2] + e.radii[2]);
  const T: number[] = [];
  for (let iv = 0; iv < nv; iv++)
    for (let iu = 0; iu < nu; iu++) {
      const a = idx(iu, iv),
        b = idx(iu + 1, iv);
      if (iv === nv - 1) T.push(a, b, idx(0, nv));
      else {
        const c = idx(iu + 1, iv + 1),
          d = idx(iu, iv + 1);
        T.push(a, b, c, a, c, d);
      }
    }
  const all = Float64Array.from(P);
  const keep = (i: number): boolean => all[3 * i + 2] >= hairlineZ(landmarks, azimuthDeg(landmarks, [all[3 * i], all[3 * i + 1]]));
  const m = submesh(all, T, keep);
  return finish('analytic', m.positions, m.triangles, landmarks, e);
}

// ---------------------------------------------------------------------------------------------------------------
// Measurements and checks

export interface ScalpMeasures {
  vertices: number;
  triangles: number;
  areaCm2: number;
  /** front hairline above the mean brow height (mm) */
  hairlineAboveBrowsMm: number;
  /** left (x > centre) and right area, their ratio (smaller / larger) */
  areaLeftCm2: number;
  areaRightCm2: number;
  symmetryRatio: number;
  /** distance of each vertex mirrored about x = centre to the nearest scalp vertex: mean and largest (mm) */
  mirrorMeanMm: number;
  mirrorMaxMm: number;
}

export function measureScalp(s: ScalpMesh): ScalpMeasures {
  const P = s.positions,
    T = s.triangles;
  const cx = s.landmarks.centre[0];
  let left = 0,
    right = 0;
  for (let t = 0; t < T.length / 3; t++) {
    const x = (P[3 * T[3 * t]] + P[3 * T[3 * t + 1]] + P[3 * T[3 * t + 2]]) / 3;
    if (x >= cx) left += s.triangleArea[t];
    else right += s.triangleArea[t];
  }
  // mirrored nearest neighbours on a 5 mm grid
  const nv = P.length / 3;
  const cell = 0.005;
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number): string => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let i = 0; i < nv; i++) {
    const k = key(P[3 * i], P[3 * i + 1], P[3 * i + 2]);
    const l = grid.get(k);
    if (l) l.push(i);
    else grid.set(k, [i]);
  }
  let sum = 0,
    mx = 0;
  for (let i = 0; i < nv; i++) {
    const q = [2 * cx - P[3 * i], P[3 * i + 1], P[3 * i + 2]];
    let best = Infinity;
    for (let r = 1; r <= 8 && best > (r - 1) * cell; r++) {
      const ci = Math.floor(q[0] / cell),
        cj = Math.floor(q[1] / cell),
        ck = Math.floor(q[2] / cell);
      for (let a = ci - r; a <= ci + r; a++)
        for (let b = cj - r; b <= cj + r; b++)
          for (let c = ck - r; c <= ck + r; c++) for (const j of grid.get(`${a},${b},${c}`) ?? []) best = Math.min(best, Math.hypot(P[3 * j] - q[0], P[3 * j + 1] - q[1], P[3 * j + 2] - q[2]));
    }
    if (!Number.isFinite(best)) best = 8 * cell;
    sum += best;
    mx = Math.max(mx, best);
  }
  return {
    vertices: nv,
    triangles: T.length / 3,
    areaCm2: r1(s.area * 1e4),
    hairlineAboveBrowsMm: r1((s.landmarks.hairlineFrontZ - s.landmarks.browZ) * 1000),
    areaLeftCm2: r1(left * 1e4),
    areaRightCm2: r1(right * 1e4),
    symmetryRatio: Math.round((Math.min(left, right) / Math.max(left, right)) * 1e4) / 1e4,
    mirrorMeanMm: Math.round((sum / nv) * 1e5) / 100,
    mirrorMaxMm: Math.round(mx * 1e5) / 100,
  };
}

/**
 * Limits the scalp is judged against. Area: the hair-bearing scalp of an adult is commonly given as 500–700 cm²
 * (≈ 100 000–150 000 hairs at 150–250 per cm²); 450–800 allows for head size. Forehead height (trichion–glabella)
 * in adults is roughly 50–75 mm; 45–80 allows for the brow mesh sitting above the glabella. Symmetry: a mirrored
 * MakeHuman head is symmetric; 0.97 area ratio and 2 mm mean mirror distance leave room for the vertex layout.
 */
export const SCALP_LIMITS = {
  areaCm2: [450, 800] as const,
  hairlineAboveBrowsMm: [45, 80] as const,
  symmetryRatio: 0.97,
  mirrorMeanMm: 2,
} as const;

export function scalpChecks(s: ScalpMesh, m: ScalpMeasures = measureScalp(s), prefix = 'scalp'): DetailCheck[] {
  const L = SCALP_LIMITS;
  const within = (v: number, r: readonly [number, number]): boolean => v >= r[0] && v <= r[1];
  return [
    {
      id: `${prefix}.area`,
      status: within(m.areaCm2, L.areaCm2) ? 'PASS' : 'FAIL',
      value: m.areaCm2,
      limit: L.areaCm2[1],
      unit: 'cm²',
      detail: `${s.source} scalp ${m.areaCm2} cm² (${m.triangles} triangles); plausible ${L.areaCm2[0]}–${L.areaCm2[1]} cm²`,
    },
    {
      id: `${prefix}.hairline`,
      status: within(m.hairlineAboveBrowsMm, L.hairlineAboveBrowsMm) ? 'PASS' : 'FAIL',
      value: m.hairlineAboveBrowsMm,
      limit: L.hairlineAboveBrowsMm[1],
      unit: 'mm',
      detail: `front hairline ${m.hairlineAboveBrowsMm} mm above the brows (rule: half the brow–chin height); plausible ${L.hairlineAboveBrowsMm[0]}–${L.hairlineAboveBrowsMm[1]} mm`,
    },
    {
      id: `${prefix}.symmetry`,
      status: m.symmetryRatio >= L.symmetryRatio && m.mirrorMeanMm <= L.mirrorMeanMm ? 'PASS' : 'FAIL',
      value: m.symmetryRatio,
      limit: L.symmetryRatio,
      unit: 'ratio',
      detail: `left ${m.areaLeftCm2} cm², right ${m.areaRightCm2} cm²; mirrored vertices ${m.mirrorMeanMm} mm (mean), ${m.mirrorMaxMm} mm (max) from the scalp`,
    },
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Comparison with the MakeHuman hair cards

/** A card triangle near the skin: centroid (head frame), area (m²) and distance to the nearest skin (m). */
export interface CardRootSample {
  p: V3;
  area: number;
  dSkin: number;
}

/** Card triangles whose centroid lies within `rootDistance` of the skin: the cards' root layer. */
export function cardRootSamples(skinP: ArrayLike<number>, skinTris: ArrayLike<number>, cardP: ArrayLike<number>, cardTris: ArrayLike<number>, rootDistance = 0.012): CardRootSample[] {
  const grid = new TriangleGrid({ P: skinP, tris: skinTris }, 0.006);
  const areas = triangleAreas(cardP, cardTris);
  const out: CardRootSample[] = [];
  for (let t = 0; t < cardTris.length / 3; t++) {
    const c: V3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) c[a] += cardP[3 * cardTris[3 * t + k] + a] / 3;
    const r = grid.nearest(c, rootDistance);
    if (r.distance <= rootDistance) out.push({ p: c, area: areas[t], dSkin: r.distance });
  }
  return out;
}

export interface CardRootCoverage {
  samples: number;
  /** card root area and the part of it over the scalp (cm²) */
  rootAreaCm2: number;
  overScalpCm2: number;
  /** overScalp / rootArea */
  fraction: number;
}

/**
 * Share of the cards' root area that lies over the scalp: a root triangle is over the scalp when the scalp is as near
 * as the nearest skin (within `tolerance`): its nearest skin point is scalp, not forehead, ear or neck.
 */
export function cardRootCoverage(s: ScalpMesh, samples: readonly CardRootSample[], tolerance = 0.001): CardRootCoverage {
  const grid = new TriangleGrid({ P: s.positions, tris: s.triangles }, 0.006);
  let total = 0,
    over = 0;
  for (const x of samples) {
    total += x.area;
    const r = grid.nearest(x.p, x.dSkin + tolerance + 0.001);
    if (r.distance <= x.dSkin + tolerance) over += x.area;
  }
  return { samples: samples.length, rootAreaCm2: r1(total * 1e4), overScalpCm2: r1(over * 1e4), fraction: total > 0 ? Math.round((over / total) * 1e4) / 1e4 : 0 };
}

/** Distance from a point to the scalp surface (m, up to `radius`; Infinity beyond). */
export function scalpDistance(s: ScalpMesh, p: V3, radius = 0.05): number {
  let best = Infinity;
  const P = s.positions,
    T = s.triangles;
  for (let t = 0; t < T.length / 3; t++) {
    const a: V3 = [P[3 * T[3 * t]], P[3 * T[3 * t] + 1], P[3 * T[3 * t] + 2]];
    if (Math.abs(a[0] - p[0]) > radius + 0.03 || Math.abs(a[1] - p[1]) > radius + 0.03 || Math.abs(a[2] - p[2]) > radius + 0.03) continue;
    const q = closestPointOnTriangle(p, a, [P[3 * T[3 * t + 1]], P[3 * T[3 * t + 1] + 1], P[3 * T[3 * t + 1] + 2]], [P[3 * T[3 * t + 2]], P[3 * T[3 * t + 2] + 1], P[3 * T[3 * t + 2] + 2]]);
    best = Math.min(best, len(sub(p, q)));
  }
  return best <= radius ? best : Infinity;
}

// ---------------------------------------------------------------------------------------------------------------
// Head colliders measured on the skin

export interface HeadColliders {
  /** the skin as a radial surface around the cranium centre (what strands are kept out of) */
  surface: RadialSurface;
  /** least-squares cranium ellipsoid (the contract's ellipsoid collider; its residual says how far it is from the skin) */
  ellipsoid: Extract<Collider, { kind: 'ellipsoid' }> & { fit: EllipsoidFit };
  /** neck01 head → head joint, radius from the neck-weighted skin (null without a neck base) */
  neck: (Extract<Collider, { kind: 'capsule' }> & { radiusSamples: number }) | null;
}

/** Colliders of a head skin (head frame): radial skin surface, cranium ellipsoid, neck capsule. */
export function headCollidersFromSkin(skin: HeadSkin): HeadColliders {
  const lm = scalpLandmarks(skin);
  // the head surface is the skin above the neck: neck-weighted triangles (down to the trapezius, up to 200 mm from the
  // cranium centre) are left to the neck capsule, otherwise the lowest rows of the radial map stand out like a skirt
  const isNeck = skin.labels.map((label) => label.startsWith('neck'));
  const headTris = Array.from(skin.triangles).filter((_, k, T) => {
    const t = k - (k % 3);
    return !isNeck[T[t]] && !isNeck[T[t + 1]] && !isNeck[T[t + 2]];
  });
  const surface = radialSurfaceFromMesh(skin.positions, headTris, lm.fit.center, {
    id: 'head',
    source: 'head skin of the export (neck-weighted triangles left out), ray-cast from the cranium centre',
  });
  const neckIdx = isNeck.flatMap((n, i) => (n ? [i] : []));
  return {
    surface,
    ellipsoid: { kind: 'ellipsoid', id: 'head-ellipsoid', center: lm.fit.center, radii: lm.fit.radii, fit: lm.fit },
    neck: skin.neckBase && neckIdx.length ? neckCapsule(skin.neckBase, [0, 0, 0], skin.positions, neckIdx) : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Fixture (committed, reduced from a real export)

export const SCALP_FIXTURE_SCHEMA = 'fae.character-detail.scalp-fixture/1';

export interface ScalpFixture {
  schema: typeof SCALP_FIXTURE_SCHEMA;
  id: string;
  source: string;
  frame: string;
  landmarks: ScalpLandmarks;
  scalp: { positions: number[]; triangles: number[] };
  /** cranium vertices (≤ 400, every k-th) for the head-collider fit */
  cranium: number[];
  /** neck01 head (head frame) and neck-weighted skin vertices (≤ 200) for the neck collider */
  neck: { base: V3; positions: number[] } | null;
  /** MakeHuman card root triangles: object, then per triangle x, y, z (m), area (mm²), distance to the skin (mm) */
  cards: { object: string; samples: number[] } | null;
  /** inner wall of the helmet shell (≤ 800 vertices) and its lowest point (head frame) */
  helmet: { object: string; inner: number[]; openBelowZ: number } | null;
  /** the skin as a radial surface (headCollidersFromSkin): grid size, first elevation (degrees), radii (m, 0.1 mm) */
  head: { center: V3; azimuths: number; elevations: number; elMinDeg: number; radius: number[] };
  /**
   * the upper body (skin and clothing) as a radial surface around a point inside the upper chest (hair/torso.ts
   * torsoSurfaceFromBody of a body export; the hair's shoulder collider), same layout as `head`; absent in fixtures built
   * without a body export
   */
  torso?: { center: V3; azimuths: number; elevations: number; elMinDeg: number; radius: number[]; source: string };
  /** the numbers measured on the full export when the fixture was built (for reports; tests recompute them) */
  measured: Record<string, number>;
}

function every<T>(a: readonly T[], max: number): T[] {
  if (a.length <= max) return [...a];
  const step = a.length / max;
  return Array.from({ length: max }, (_, k) => a[Math.floor(k * step)]);
}

/**
 * A committed fixture from a head export: scalp mesh, landmarks, cranium and neck samples, card roots, helmet wall, and
 * the torso surface when one is given (head frame, e.g. torsoSurfaceFromBody of the same character's body export).
 */
export function buildScalpFixture(ex: HeadExport, id: string, state = 'neutral', torso?: RadialSurface): ScalpFixture {
  const skin = headSkinFromExport(ex, state);
  const scalp = scalpFromSkin(skin);
  const lm = scalpLandmarks(skin);
  const m = measureScalp(scalp);
  const P = skin.positions;
  const pts = (idx: readonly number[], src: ArrayLike<number> = P): number[] => idx.flatMap((i) => [r4(src[3 * i]), r4(src[3 * i + 1]), r4(src[3 * i + 2])]);
  const neckIdx = skin.labels.flatMap((l, i) => (l.startsWith('neck') ? [i] : []));
  const f = headFrameFromBone(boneFrame(ex, state, 'head'));
  let cards: ScalpFixture['cards'] = null;
  const measured: Record<string, number> = { ...m, craniumRmsMm: Math.round(lm.fit.rms * 1e5) / 100 };
  if (ex.components.includes('hair')) {
    const cardP = toFrame(positions(ex, state, 'hair'), f);
    const samples = cardRootSamples(P, skin.triangles, cardP, triangles(ex, 'hair'));
    const cov = cardRootCoverage(scalp, samples);
    measured.cardRootFraction = cov.fraction;
    measured.cardRootAreaCm2 = cov.rootAreaCm2;
    cards = { object: (ex.doc.static.hair as { object: string }).object, samples: samples.flatMap((x) => [r4(x.p[0]), r4(x.p[1]), r4(x.p[2]), Math.round(x.area * 1e8) / 100, r1(x.dSkin * 1000)]) };
  }
  let helmet: ScalpFixture['helmet'] = null;
  if (ex.components.includes('helmet')) {
    const H = toFrame(positions(ex, state, 'helmet'), f);
    const c = helmetContainerFromShell(H, triangles(ex, 'helmet', state));
    measured.helmetFitRmsMm = Math.round(c.fit.rms * 1e5) / 100;
    helmet = { object: (ex.doc.static.helmet as { object: string }).object, inner: pts(every(c.innerVertices, 800), H), openBelowZ: r4(c.openBelowZ) };
  }
  const cols = headCollidersFromSkin(skin);
  measured.ellipsoidRmsMm = Math.round(cols.ellipsoid.fit.rms * 1e5) / 100;
  if (cols.neck) measured.neckRadiusMm = Math.round(cols.neck.radius * 1e5) / 100;
  const round = (o: ScalpLandmarks): ScalpLandmarks => JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : v)));
  return {
    schema: SCALP_FIXTURE_SCHEMA,
    id,
    source: `output/_detail/head/${id}.json (${ex.doc.schema}, exporter ${ex.doc.exporter}), state ${state}`,
    frame: 'hair head frame: origin at the head joint, x = character left, y = back, z = up (m, 0.1 mm)',
    landmarks: round(lm.landmarks),
    scalp: { positions: Array.from(scalp.positions, r4), triangles: Array.from(scalp.triangles) },
    cranium: pts(every(lm.cranium, 400)),
    neck: skin.neckBase ? { base: skin.neckBase.map(r4) as V3, positions: pts(every(neckIdx, 200)) } : null,
    cards,
    helmet,
    head: {
      center: cols.surface.center.map(r4) as V3,
      azimuths: cols.surface.azimuths,
      elevations: cols.surface.elevations,
      elMinDeg: Math.round(cols.surface.elMin * DEG),
      radius: Array.from(cols.surface.radius, r4),
    },
    ...(torso
      ? {
          torso: {
            center: torso.center.map(r4) as V3,
            azimuths: torso.azimuths,
            elevations: torso.elevations,
            elMinDeg: Math.round(torso.elMin * DEG),
            radius: Array.from(torso.radius, r4),
            source: torso.source,
          },
        }
      : {}),
    measured,
  };
}

/** The scalp mesh of a fixture (cranium refitted from the fixture's cranium samples). */
export function scalpFromFixture(fx: ScalpFixture): ScalpMesh {
  if (fx.schema !== SCALP_FIXTURE_SCHEMA) throw new Error(`scalp: not a scalp fixture (${String(fx.schema)})`);
  const fit = fitEllipsoid(fx.cranium);
  return finish('fixture', Float64Array.from(fx.scalp.positions), Int32Array.from(fx.scalp.triangles), fx.landmarks, { center: fit.center, radii: fit.radii });
}

/** Card root samples stored in a fixture. */
export function fixtureCardSamples(fx: ScalpFixture): CardRootSample[] {
  const s = fx.cards?.samples ?? [];
  const out: CardRootSample[] = [];
  for (let i = 0; i < s.length; i += 5) out.push({ p: [s[i], s[i + 1], s[i + 2]], area: s[i + 3] * 1e-6, dSkin: s[i + 4] / 1000 });
  return out;
}

/** The radial head surface stored in a fixture. */
export function fixtureHeadSurface(fx: ScalpFixture): RadialSurface {
  const h = fx.head;
  return {
    kind: 'radial',
    id: 'head',
    center: [...h.center] as V3,
    azimuths: h.azimuths,
    elevations: h.elevations,
    elMin: h.elMinDeg / DEG,
    elMax: Math.PI / 2,
    radius: Float64Array.from(h.radius),
    source: `${fx.source}: head skin ray-cast from the cranium centre (fixture, 0.1 mm)`,
  };
}

/** The torso surface stored in a fixture (the hair's shoulder collider), null in fixtures built without a body export. */
export function fixtureTorsoSurface(fx: ScalpFixture): RadialSurface | null {
  const t = fx.torso;
  if (!t) return null;
  return {
    kind: 'radial',
    id: 'torso',
    center: [...t.center] as V3,
    azimuths: t.azimuths,
    elevations: t.elevations,
    elMin: t.elMinDeg / DEG,
    elMax: Math.PI / 2,
    radius: Float64Array.from(t.radius),
    source: `${t.source} (fixture, 0.1 mm)`,
  };
}

/** The neck capsule of a fixture (neck01 head → head joint; radius = half the front-to-back extent of the stored neck vertices within ±15 mm of the base height, as neckCapsule). */
export function fixtureNeckCapsule(fx: ScalpFixture): (Extract<Collider, { kind: 'capsule' }> & { radiusSamples: number }) | null {
  if (!fx.neck) return null;
  const P = fx.neck.positions;
  return neckCapsule(
    fx.neck.base,
    [0, 0, 0],
    P,
    Array.from({ length: P.length / 3 }, (_, i) => i),
  );
}

/** The helmet container of a fixture (ellipsoid refitted to the stored inner-wall vertices), null without a helmet. */
export function fixtureHelmetContainer(fx: ScalpFixture): (EquipmentContainer & { fit: EllipsoidFit }) | null {
  if (!fx.helmet) return null;
  const fit = fitEllipsoid(fx.helmet.inner);
  return {
    kind: 'container',
    id: 'helmet',
    item: 'helmet',
    center: fit.center,
    radii: fit.radii,
    openBelowZ: fx.helmet.openBelowZ,
    fit,
    source: `${fx.source}: inner wall of ${fx.helmet.object} (${fx.helmet.inner.length / 3} vertices, ellipsoid fit), open below its lowest point`,
  };
}
