/**
 * Oral anatomy over the jaw states of a head export (Stage III Part V, §6; global stage 4).
 *
 * Per jaw state: the teeth split into upper and lower by jaw weight (> 0.5 lower) and into tooth crowns (the small
 * connected components) and gums (the large component that joins both arches); the lower teeth must move rigidly with
 * the jaw (pairwise distances preserved, agreement with the jaw bone transform) and the upper teeth not at all;
 * teeth–skin and teeth–lip contact (cross-object triangle intersections, the same fan triangulation as body_gen, and the
 * minimum distance from the front teeth to the lip surface); occlusion (upper vs lower crown intersections and gap,
 * incisal opening); the tongue (intersections with teeth and skin, vertices in front of the lips); the exporter's
 * ray-cast visibility of teeth and tongue from the front ("no hidden detail when the mouth is closed", and rising as
 * it opens); and the controlled-transition checks: every kinematic metric must change monotonically over the jaw
 * states, without a jump in its per-degree rate.
 *
 * Limits are provisional and stated in ORAL_LIMITS.
 */
import type { CheckStatus, DetailCheck, V3 } from './contracts.js';
import { lipSeam } from './face.js';
import {
  boneFrame,
  centroid,
  connectedComponents,
  crossIntersections,
  dist3,
  dot3,
  getState,
  hasComponent,
  minSurfaceDistance,
  mm,
  norm3,
  polygons,
  positions,
  round,
  triangles,
  vertex,
  type HeadExport,
  type TriMesh,
} from './head-export.js';
import { rigidError } from './rig-contracts.js';

/**
 * Provisional limits. The closed-mouth visibility limit: the exporter samples ~300 teeth vertices per view, so one
 * sample is ~0.3 %; with the lips closed only the lip seam can let a ray through, and e2e-01 shows 0.62 % (2 samples)
 * at jaw 0. PASS ≤ 1 % (at most 3 samples: grazing rays at the seam), PARTIAL ≤ 3 %, FAIL above (a gap a frontal close-up
 * would show). PROVISIONAL.
 */
export const ORAL_LIMITS = {
  provisional: true,
  closedVisiblePass: 0.01,
  closedVisiblePartial: 0.03,
  /** lower teeth rigid to the jaw: pairwise distance change and bone-transform error (mm) */
  rigidPairMm: 0.01,
  rigidBoneMm: 0.05,
  /** teeth–lip triangle pairs: PASS 0, PARTIAL ≤ this (touching), FAIL above */
  lipPairsPartial: 20,
  /** teeth × any exported skin (mouth pocket, cheeks): PASS 0, PARTIAL ≤ this, FAIL above */
  teethSkinPartial: 20,
  /** front teeth to lip surface (mm): PASS ≥ this when no pair intersects */
  lipClearancePass: 0.2,
  /** occlusion at jaw 0: a touching bite (gap ≤ 1 mm, ≤ 50 crown pairs) is expected; open bite > 3 mm or > 200 pairs fails */
  closedGapPass: 1.0,
  closedGapFail: 3.0,
  closedPairsPass: 50,
  closedPairsFail: 200,
  /** tongue intersections: PASS 0, PARTIAL ≤ this, FAIL above */
  tonguePairsPartial: 20,
  /** monotonic tolerance (mm for distances, fraction for visibility) */
  monotonicMm: 0.05,
  monotonicFraction: 0.005,
  /** smoothness: largest / smallest per-degree rate between consecutive states */
  rateRatio: 3,
} as const;

export interface TeethParts {
  upper: number[];
  lower: number[];
  /** tooth crowns (components other than the gums) of each arch, most anterior first */
  upperCrowns: number[][];
  lowerCrowns: number[][];
  /** vertices of the gums component */
  gums: number[];
}

/**
 * Teeth split by jaw weight (> 0.5 lower) and into crowns and gums. The gums are the largest connected component (one
 * mesh joining both arches in the MakeHuman teeth proxy); a reduced export (fixture.ts) names its gum vertices in
 * `reduced.teethGums`, because a cut gum falls apart into pieces the size of a crown.
 */
export function teethParts(ex: HeadExport, state = 'neutral'): TeethParts {
  if (!hasComponent(ex, 'teeth')) throw new Error('oral: the export has no teeth');
  const w = (ex.doc.static.teeth as { jaw?: number[] }).jaw;
  if (!w) throw new Error('oral: the teeth have no jaw weights');
  const P = positions(ex, state, 'teeth');
  const comps = connectedComponents(w.length, polygons(ex, 'teeth')).sort((a, b) => b.length - a.length);
  const named = (ex.doc.reduced as { teethGums?: unknown } | undefined)?.teethGums;
  let gums: number[], crowns: number[][];
  if (Array.isArray(named)) {
    const g = new Set(named as number[]);
    gums = [...g].sort((a, b) => a - b);
    crowns = comps.filter((c) => !c.some((i) => g.has(i)));
  } else {
    gums = comps[0] ?? [];
    crowns = comps.slice(1);
  }
  const ant = (c: number[]) => centroid(P, c)[1];
  const isLower = (c: number[]) => c.filter((i) => w[i] > 0.5).length > c.length / 2;
  return {
    upper: w.flatMap((x, i) => (x <= 0.5 ? [i] : [])),
    lower: w.flatMap((x, i) => (x > 0.5 ? [i] : [])),
    upperCrowns: crowns.filter((c) => !isLower(c)).sort((a, b) => ant(a) - ant(b)),
    lowerCrowns: crowns.filter(isLower).sort((a, b) => ant(a) - ant(b)),
    gums,
  };
}

function subMesh(P: ArrayLike<number>, tris: Int32Array, keep: (t: number) => boolean): TriMesh {
  const out: number[] = [];
  for (let t = 0; t < tris.length / 3; t++) if (keep(t)) out.push(tris[3 * t], tris[3 * t + 1], tris[3 * t + 2]);
  return { P, tris: Int32Array.from(out) };
}

function setOf(idx: number[]): Uint8Array {
  let n = 0;
  for (const i of idx) n = Math.max(n, i + 1);
  const s = new Uint8Array(n);
  for (const i of idx) s[i] = 1;
  return s;
}

export interface OralState {
  state: string;
  jawDeg: number;
  /** jaw rotation measured between the jaw bone's axes in this state and neutral (deg) */
  appliedJawDeg: number;
  /** jaw bone tail displacement against neutral (mm) */
  chinMm: number;
  lowerRigid: { pairChangeMm: number; boneErrorMm: number; samples: number };
  upperStaticMm: number;
  /**
   * All teeth against the exported skin: intersecting triangle pairs (what body_gen `proxy_skin_hits` and the
   * appearance `expressions` count), distinct teeth triangles, and the skin labels of the triangles hit.
   */
  teethSkin: {
    pairs: number;
    teethTriangles: number;
    skinLabels: Record<string, number>;
    /** pairs whose teeth triangle belongs to the gums (the rest: crowns) */
    gumPairs: number;
    /** how far behind the most anterior incisor the hit skin triangles lie (mm, [nearest, farthest]); null without pairs */
    behindIncisorsMm: [number, number] | null;
  };
  /** teeth × lip-region skin pairs, and the distance from the 6 most anterior crowns of each arch to the lip surface */
  teethLips: { pairs: number; clearanceMm: number; upperClearanceMm: number; lowerClearanceMm: number };
  occlusion: { crownPairs: number; gapMm: number };
  /** distance between the upper and lower central incisor edges (mm), and its vertical part */
  incisalOpeningMm: number;
  incisalVerticalMm: number;
  /** mean separation of the lip seam pairs within 5 mm of the midline (mm) */
  lipOpeningMm: number;
  /** tongue × teeth pairs split into crowns and gums, tongue × skin, tongue vertices in front of the lips */
  tongue: { teethPairs: number; crownPairs: number; gumPairs: number; skinPairs: number; beyondLips: number; protrusionMm: number };
  visibility: { teethFront: number; tongueFront: number };
}

/** Oral measurements of one state. */
export function oralState(ex: HeadExport, state: string, neutral = 'neutral', cache: OralCache = oralCache(ex, neutral)): OralState {
  const st = getState(ex, state);
  const T = positions(ex, state, 'teeth');
  const S = positions(ex, state, 'skin');
  const tt = triangles(ex, 'teeth');
  const st3 = triangles(ex, 'skin');
  const { parts, lipsSet, seam } = cache;
  const teeth: TriMesh = { P: T, tris: tt };
  const skin: TriMesh = { P: S, tris: st3 };
  // kinematics
  const J0 = boneFrame(ex, neutral, 'jaw'),
    J1 = boneFrame(ex, state, 'jaw');
  const appliedJawDeg = (Math.acos(Math.min(1, Math.max(-1, dot3(norm3(J0.y), norm3(J1.y))))) * 180) / Math.PI;
  // lower teeth rigid: pairwise distances on a deterministic sample, and the jaw bone transform
  const T0 = positions(ex, neutral, 'teeth');
  const stride = Math.max(1, Math.floor(parts.lower.length / 150));
  const sample = parts.lower.filter((_, k) => k % stride === 0);
  let pairChange = 0;
  for (let a = 0; a < sample.length; a++)
    for (let b = a + 1; b < sample.length; b++) {
      const d0 = dist3(vertex(T0, sample[a]), vertex(T0, sample[b]));
      const d1 = dist3(vertex(T, sample[a]), vertex(T, sample[b]));
      pairChange = Math.max(pairChange, Math.abs(d1 - d0));
    }
  const boneErr = rigidError(ex, 'teeth', 'jaw', neutral, state, parts.lower);
  let upperStatic = 0;
  for (const i of parts.upper) upperStatic = Math.max(upperStatic, dist3(vertex(T0, i), vertex(T, i)));
  // teeth vs skin, teeth vs lips
  const ts = crossIntersections(teeth, skin);
  const lipPairs = ts.filter(([, s]) => lipsSet[st3[3 * s]] || lipsSet[st3[3 * s + 1]] || lipsSet[st3[3 * s + 2]]).length;
  const lipsMesh = subMesh(S, st3, (t) => !!(lipsSet[st3[3 * t]] && lipsSet[st3[3 * t + 1]] && lipsSet[st3[3 * t + 2]]));
  const upperClear = minSurfaceDistance(T, parts.upperCrowns.slice(0, 6).flat(), lipsMesh, 0.02).distance;
  const lowerClear = minSurfaceDistance(T, parts.lowerCrowns.slice(0, 6).flat(), lipsMesh, 0.02).distance;
  const clearance = Math.min(upperClear, lowerClear);
  const skinLabels: Record<string, number> = {};
  let front = Infinity;
  for (const i of [...parts.upperCrowns.slice(0, 2), ...parts.lowerCrowns.slice(0, 2)].flat()) front = Math.min(front, T[3 * i + 1]);
  let near = Infinity,
    far = -Infinity,
    gumHits = 0;
  for (const [t, s] of ts) {
    const l = ex.doc.static.skin.labels[st3[3 * s]];
    skinLabels[l] = (skinLabels[l] ?? 0) + 1;
    const y = (S[3 * st3[3 * s] + 1] + S[3 * st3[3 * s + 1] + 1] + S[3 * st3[3 * s + 2] + 1]) / 3 - front;
    near = Math.min(near, y);
    far = Math.max(far, y);
    if (cache.gumSet[tt[3 * t]]) gumHits++;
  }
  // occlusion between crowns
  const upSet = setOf(parts.upperCrowns.flat()),
    loSet = setOf(parts.lowerCrowns.flat());
  const all = (s: Uint8Array) => (t: number) => !!(s[tt[3 * t]] && s[tt[3 * t + 1]] && s[tt[3 * t + 2]]);
  const upMesh = subMesh(T, tt, all(upSet)),
    loMesh = subMesh(T, tt, all(loSet));
  const crownPairs = crossIntersections(upMesh, loMesh).length;
  const gap = minSurfaceDistance(T, parts.lowerCrowns.flat(), upMesh, 0.04);
  // incisal opening: the lowest 3 vertices of the upper central incisors vs the highest 3 of the lower ones
  const edge = (crowns: number[][], top: boolean): V3 => {
    const v = crowns
      .slice(0, 2)
      .flat()
      .sort((a, b) => (top ? T[3 * b + 2] - T[3 * a + 2] : T[3 * a + 2] - T[3 * b + 2]))
      .slice(0, 3);
    return centroid(T, v);
  };
  const ue = edge(parts.upperCrowns, false),
    le = edge(parts.lowerCrowns, true);
  // lip opening at the midline
  const midPairs = seam.pairs.filter((_, k) => Math.abs(seam.points[k][0]) < 0.005);
  const lipOpening = midPairs.length ? midPairs.reduce((s, [i, j]) => s + dist3(vertex(S, i), vertex(S, j)), 0) / midPairs.length : NaN;
  // tongue
  let tongue = { teethPairs: 0, crownPairs: 0, gumPairs: 0, skinPairs: 0, beyondLips: 0, protrusionMm: 0 };
  if (hasComponent(ex, 'tongue')) {
    const G = positions(ex, state, 'tongue');
    const gm: TriMesh = { P: G, tris: triangles(ex, 'tongue') };
    let lipFront = Infinity;
    for (let i = 0; i < lipsSet.length; i++) if (lipsSet[i]) lipFront = Math.min(lipFront, S[3 * i + 1]);
    let beyond = 0,
      prot = -Infinity;
    for (let i = 0; i < G.length / 3; i++) {
      const d = lipFront - G[3 * i + 1];
      if (d > 0) beyond++;
      prot = Math.max(prot, d);
    }
    const tp = crossIntersections(gm, teeth);
    const gumPairs = tp.filter(([, t]) => cache.gumSet[tt[3 * t]]).length;
    tongue = { teethPairs: tp.length, crownPairs: tp.length - gumPairs, gumPairs, skinPairs: crossIntersections(gm, skin).length, beyondLips: beyond, protrusionMm: mm(prot) };
  }
  const vis = st.visibility.front?.components ?? {};
  const seen = (c: string) => (vis[c] ? round(vis[c].visible + vis[c].throughTransparent, 4) : NaN);
  return {
    state,
    jawDeg: st.jaw,
    appliedJawDeg: round(appliedJawDeg, 2),
    chinMm: mm(dist3(J0.tail, J1.tail)),
    lowerRigid: { pairChangeMm: mm(pairChange), boneErrorMm: mm(boneErr), samples: sample.length },
    upperStaticMm: mm(upperStatic),
    teethSkin: { pairs: ts.length, teethTriangles: new Set(ts.map((p) => p[0])).size, skinLabels, gumPairs: gumHits, behindIncisorsMm: ts.length ? [mm(near), mm(far)] : null },
    teethLips: { pairs: lipPairs, clearanceMm: fin(clearance), upperClearanceMm: fin(upperClear), lowerClearanceMm: fin(lowerClear) },
    occlusion: { crownPairs, gapMm: fin(gap.distance) },
    incisalOpeningMm: mm(dist3(ue, le)),
    incisalVerticalMm: mm(ue[2] - le[2]),
    lipOpeningMm: Number.isFinite(lipOpening) ? mm(lipOpening) : NaN,
    tongue,
    visibility: { teethFront: seen('teeth'), tongueFront: seen('tongue') },
  };
}

const fin = (m: number): number => (Number.isFinite(m) ? mm(m) : NaN);

export interface OralCache {
  parts: TeethParts;
  lipsSet: Uint8Array;
  gumSet: Uint8Array;
  seam: ReturnType<typeof lipSeam>;
}

/** What every state shares: the teeth split, the lips region (skin labels oris*, as face.ts) and the lip seam (from the neutral state). */
export function oralCache(ex: HeadExport, neutral = 'neutral'): OralCache {
  // the lips region of face.ts (FaceRegions 'lips': label oris*), taken from the labels so that no eye is needed
  const labels = ex.doc.static.skin.labels;
  const lipsSet = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) if (/^oris/.test(labels[i])) lipsSet[i] = 1;
  const parts = teethParts(ex, neutral);
  return { parts, lipsSet, gumSet: setOf(parts.gums), seam: lipSeam(ex, neutral) };
}

export interface JawRotation {
  /** pivot (the jaw bone head in the closed state), unit axis (world) and angle (deg) from the closed to the open state */
  origin: V3;
  axis: V3;
  deg: number;
}

/** The jaw's rotation between two states, from the bone frames (R = Σ bᵢ aᵢᵀ over the normalized axes). */
export function jawRotation(ex: HeadExport, from: string, to: string, bone = 'jaw'): JawRotation {
  const A = boneFrame(ex, from, bone),
    B = boneFrame(ex, to, bone);
  const a = [norm3(A.x), norm3(A.y), norm3(A.z)],
    b = [norm3(B.x), norm3(B.y), norm3(B.z)];
  const R = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < 3; k++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) R[3 * r + c] += b[k][r] * a[k][c];
  const v: V3 = [R[7] - R[5], R[2] - R[6], R[3] - R[1]];
  const sin = Math.hypot(...v) / 2,
    cos = (R[0] + R[4] + R[8] - 1) / 2;
  const deg = (Math.atan2(sin, cos) * 180) / Math.PI;
  return { origin: A.origin, axis: sin > 1e-12 ? norm3(v) : [1, 0, 0], deg };
}

/** p rotated by `deg` about the line through `origin` along the unit `axis` (Rodrigues). */
export function rotateAbout(p: V3, origin: V3, axis: V3, deg: number): V3 {
  const t = (deg * Math.PI) / 180,
    c = Math.cos(t),
    s = Math.sin(t);
  const v: V3 = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
  const k = axis,
    kv = dot3(k, v);
  const kxv: V3 = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
  return [0, 1, 2].map((i) => origin[i] + v[i] * c + kxv[i] * s + k[i] * kv * (1 - c)) as V3;
}

export interface BiteClearance {
  /** jaw rotation (deg) at which the upper and lower crowns stop intersecting; 0 when the closed bite is clear; null when they still intersect at the open state */
  clearDeg: number | null;
  step: number;
  openState: string;
  /** crown pairs at 0° */
  closedPairs: number;
  /** model check: lower crowns rotated by the full angle vs the exported open state (mm) */
  modelErrorMm: number;
}

/**
 * Where the closed bite clears: the lower crowns rotated from the closed state about the jaw's own rotation (closed →
 * `openState`) in `step`-degree increments until no crown triangle intersects an upper crown.
 */
export function biteClearance(ex: HeadExport, neutral = 'neutral', openState?: string, step = 0.25): BiteClearance {
  const open = openState ?? ex.doc.states.filter((s) => s.jaw > 0 && s.eyeYaw === 0 && s.eyePitch === 0).sort((a, b) => a.jaw - b.jaw)[0]?.name;
  if (!open) throw new Error('oral: the export has no open jaw state');
  const parts = teethParts(ex, neutral);
  const T0 = positions(ex, neutral, 'teeth'),
    T1 = positions(ex, open, 'teeth');
  const tt = triangles(ex, 'teeth');
  const rot = jawRotation(ex, neutral, open);
  const lower = parts.lowerCrowns.flat();
  const upSet = setOf(parts.upperCrowns.flat()),
    loSet = setOf(lower);
  const all = (set: Uint8Array) => (t: number) => !!(set[tt[3 * t]] && set[tt[3 * t + 1]] && set[tt[3 * t + 2]]);
  let modelError = 0;
  for (const i of lower) modelError = Math.max(modelError, dist3(rotateAbout(vertex(T0, i), rot.origin, rot.axis, rot.deg), vertex(T1, i)));
  const P = Float64Array.from(T0);
  const pairsAt = (deg: number): number => {
    for (const i of lower) {
      const q = rotateAbout(vertex(T0, i), rot.origin, rot.axis, deg);
      P[3 * i] = q[0];
      P[3 * i + 1] = q[1];
      P[3 * i + 2] = q[2];
    }
    return crossIntersections(subMesh(P, tt, all(upSet)), subMesh(P, tt, all(loSet))).length;
  };
  const closedPairs = pairsAt(0);
  let clearDeg: number | null = closedPairs === 0 ? 0 : null;
  for (let d = step; clearDeg === null && d <= rot.deg + 1e-9; d += step) if (pairsAt(d) === 0) clearDeg = round(d, 3);
  return { clearDeg, step, openState: open, closedPairs, modelErrorMm: mm(modelError) };
}

export interface Transition {
  metric: string;
  unit: string;
  jaw: number[];
  values: number[];
  monotonic: boolean;
  /** largest / smallest per-degree rate (NaN when a rate is 0 or undefined) */
  rateRatio: number;
  /** SKIPPED for the contact metrics: they are reported here and judged per state, not over the transition */
  status: CheckStatus;
  /** contact metrics are reported, not required to be monotonic */
  judged: boolean;
}

export interface OralReport {
  states: OralState[];
  bite: BiteClearance | null;
  transitions: Transition[];
  checks: DetailCheck[];
}

const worst = (ss: CheckStatus[]): CheckStatus => (ss.includes('FAIL') ? 'FAIL' : ss.includes('PARTIAL') ? 'PARTIAL' : ss.includes('NOT TESTED') ? 'NOT TESTED' : 'PASS');

/** Oral measurements of every jaw state (eye rotation 0) and their checks. */
export function oralReport(ex: HeadExport, neutral = 'neutral'): OralReport {
  const cache = oralCache(ex, neutral);
  const jawStates = ex.doc.states.filter((s) => s.eyeYaw === 0 && s.eyePitch === 0).sort((a, b) => a.jaw - b.jaw);
  const states = jawStates.map((s) => oralState(ex, s.name, neutral, cache));
  const L = ORAL_LIMITS;
  const checks: DetailCheck[] = [];
  const bite = jawStates.some((s) => s.jaw > 0) ? biteClearance(ex, neutral) : null;
  for (const o of states) {
    const rigid: CheckStatus = o.lowerRigid.pairChangeMm <= L.rigidPairMm && o.lowerRigid.boneErrorMm <= L.rigidBoneMm && o.upperStaticMm <= L.rigidBoneMm ? 'PASS' : 'FAIL';
    checks.push({
      id: `oral.${o.state}.teeth-rigid`,
      status: rigid,
      value: Math.max(o.lowerRigid.pairChangeMm, o.lowerRigid.boneErrorMm, o.upperStaticMm),
      limit: L.rigidBoneMm,
      unit: 'mm',
      detail: `lower teeth: pairwise distance change ≤ ${o.lowerRigid.pairChangeMm} mm over ${o.lowerRigid.samples} sampled vertices (limit ${L.rigidPairMm}), jaw bone transform error ${o.lowerRigid.boneErrorMm} mm (limit ${L.rigidBoneMm}); upper teeth moved ${o.upperStaticMm} mm; jaw applied ${o.appliedJawDeg}° of ${o.jawDeg}°`,
    });
    const lip: CheckStatus = o.teethLips.pairs === 0 ? (o.teethLips.clearanceMm >= L.lipClearancePass ? 'PASS' : 'PARTIAL') : o.teethLips.pairs <= L.lipPairsPartial ? 'PARTIAL' : 'FAIL';
    checks.push({
      id: `oral.${o.state}.teeth-lips`,
      status: lip,
      value: o.teethLips.pairs,
      limit: 0,
      unit: 'triangle pairs',
      detail: `teeth × lip-region skin: ${o.teethLips.pairs} intersecting triangle pairs (PARTIAL ≤ ${L.lipPairsPartial}); 6 most anterior crowns → lip surface: upper ${o.teethLips.upperClearanceMm} mm, lower ${o.teethLips.lowerClearanceMm} mm (PASS ≥ ${L.lipClearancePass} with no pair)`,
    });
    const sk = o.teethSkin;
    checks.push({
      id: `oral.${o.state}.teeth-skin`,
      status: sk.pairs === 0 ? 'PASS' : sk.pairs <= L.teethSkinPartial ? 'PARTIAL' : 'FAIL',
      value: sk.pairs,
      limit: 0,
      unit: 'triangle pairs',
      detail: `teeth × all exported skin: ${sk.pairs} intersecting triangle pairs (PARTIAL ≤ ${L.teethSkinPartial}), ${sk.teethTriangles} teeth triangles (gums ${sk.gumPairs} pairs, crowns ${sk.pairs - sk.gumPairs}); skin labels ${
        Object.entries(sk.skinLabels)
          .map(([k, v]) => `${k} ${v}`)
          .join(', ') || 'none'
      }${sk.behindIncisorsMm ? `; the hit skin lies ${sk.behindIncisorsMm[0]}–${sk.behindIncisorsMm[1]} mm behind the front incisors (inside the oral cavity; whether a camera sees it is not measured here)` : ''}`,
    });
    let occ: CheckStatus;
    if (o.jawDeg === 0)
      occ =
        o.occlusion.gapMm > L.closedGapFail || o.occlusion.crownPairs > L.closedPairsFail
          ? 'FAIL'
          : o.occlusion.gapMm <= L.closedGapPass && o.occlusion.crownPairs <= L.closedPairsPass
            ? 'PASS'
            : 'PARTIAL';
    else occ = o.occlusion.crownPairs === 0 ? 'PASS' : 'FAIL';
    checks.push({
      id: `oral.${o.state}.occlusion`,
      status: occ,
      value: o.occlusion.crownPairs,
      unit: 'crown triangle pairs',
      detail: `upper × lower crowns: ${o.occlusion.crownPairs} intersecting pairs, min gap ${o.occlusion.gapMm} mm; incisal opening ${o.incisalOpeningMm} mm (vertical ${o.incisalVerticalMm} mm)${
        o.jawDeg === 0
          ? ` (closed: a touching bite is expected; PASS gap ≤ ${L.closedGapPass} mm and ≤ ${L.closedPairsPass} pairs, FAIL gap > ${L.closedGapFail} mm or > ${L.closedPairsFail} pairs)${bite ? `; the crowns stop intersecting at ${bite.clearDeg ?? `> ${round(jawRotation(ex, neutral, bite.openState).deg, 2)}`}° of jaw rotation (step ${bite.step}°, rotation model error ${bite.modelErrorMm} mm against ${bite.openState})` : ''}`
          : ' (open: no crown may intersect)'
      }`,
    });
    const tp = Math.max(o.tongue.teethPairs, o.tongue.skinPairs);
    const tongue: CheckStatus = !hasComponent(ex, 'tongue') ? 'NOT TESTED' : o.tongue.beyondLips > 0 ? 'FAIL' : tp === 0 ? 'PASS' : tp <= L.tonguePairsPartial ? 'PARTIAL' : 'FAIL';
    checks.push({
      id: `oral.${o.state}.tongue`,
      status: tongue,
      value: tp,
      unit: 'triangle pairs',
      detail: `tongue × teeth ${o.tongue.teethPairs} (crowns ${o.tongue.crownPairs}, gums ${o.tongue.gumPairs}), tongue × skin ${o.tongue.skinPairs} pairs (PARTIAL ≤ ${L.tonguePairsPartial}); tongue vertices in front of the lips ${o.tongue.beyondLips} (most forward ${o.tongue.protrusionMm} mm ${o.tongue.protrusionMm > 0 ? 'beyond' : 'behind'} the lip front)`,
    });
  }
  const closed = states.find((s) => s.jawDeg === 0);
  // the tongue is optional: without it the visibility checks judge the teeth alone (engine 0.1.0 turned a missing tongue into
  // NOT TESTED here and FAIL below, although the teeth were measured)
  const withTongue = hasComponent(ex, 'tongue');
  if (closed) {
    const v = withTongue ? Math.max(closed.visibility.teethFront, closed.visibility.tongueFront) : closed.visibility.teethFront;
    checks.push({
      id: 'oral.closed-hidden',
      status: !Number.isFinite(v) ? 'NOT TESTED' : v <= L.closedVisiblePass ? 'PASS' : v <= L.closedVisiblePartial ? 'PARTIAL' : 'FAIL',
      value: v,
      limit: L.closedVisiblePass,
      unit: 'fraction',
      detail: `front view, jaw 0: teeth ${closed.visibility.teethFront}, tongue ${withTongue ? closed.visibility.tongueFront : 'none (no tongue)'} of the sampled vertices visible (PASS ≤ ${L.closedVisiblePass}: grazing rays at the lip seam; PARTIAL ≤ ${L.closedVisiblePartial}; provisional)`,
    });
  }
  // transitions over the jaw states
  const transitions: Transition[] = [];
  const jaw = states.map((s) => s.jawDeg);
  const series: Array<[string, string, (s: OralState) => number, boolean, number]> = [
    ['appliedJawDeg', 'deg', (s) => s.appliedJawDeg, true, L.monotonicMm],
    ['chinMm', 'mm', (s) => s.chinMm, true, L.monotonicMm],
    ['incisalOpeningMm', 'mm', (s) => s.incisalOpeningMm, true, L.monotonicMm],
    ['lipOpeningMm', 'mm', (s) => s.lipOpeningMm, true, L.monotonicMm],
    ['occlusionGapMm', 'mm', (s) => s.occlusion.gapMm, true, L.monotonicMm],
    ['teethFront', 'fraction', (s) => s.visibility.teethFront, true, L.monotonicFraction],
    ['tongueFront', 'fraction', (s) => s.visibility.tongueFront, true, L.monotonicFraction],
    ['teethSkinPairs', 'pairs', (s) => s.teethSkin.pairs, false, 0],
    ['teethLipPairs', 'pairs', (s) => s.teethLips.pairs, false, 0],
    ['lipClearanceMm', 'mm', (s) => s.teethLips.clearanceMm, false, 0],
    ['tongueTeethPairs', 'pairs', (s) => s.tongue.teethPairs, false, 0],
    ['tongueSkinPairs', 'pairs', (s) => s.tongue.skinPairs, false, 0],
  ];
  for (const [metric, unit, f, judged, tol] of series) {
    const values = states.map(f);
    let monotonic = values.every((v) => Number.isFinite(v));
    for (let k = 1; k < values.length && monotonic; k++) if (values[k] < values[k - 1] - tol) monotonic = false;
    const rates: number[] = [];
    for (let k = 1; k < values.length; k++) if (jaw[k] > jaw[k - 1]) rates.push((values[k] - values[k - 1]) / (jaw[k] - jaw[k - 1]));
    const pos = rates.filter((r) => r > 0);
    const rateRatio = pos.length === rates.length && pos.length > 1 ? Math.max(...pos) / Math.min(...pos) : NaN;
    const kinematic = judged && unit !== 'fraction';
    let status: CheckStatus;
    if (!judged) status = 'SKIPPED';
    else if (!values.every((v) => Number.isFinite(v))) status = 'NOT TESTED';
    else if (!monotonic) status = 'FAIL';
    else if (kinematic && Number.isFinite(rateRatio) && rateRatio > L.rateRatio) status = 'PARTIAL';
    else status = 'PASS';
    transitions.push({ metric, unit, jaw, values, monotonic, rateRatio: round(rateRatio, 2), status, judged });
  }
  for (const t of transitions.filter((t) => t.judged))
    checks.push({
      id: `oral.transition.${t.metric}`,
      status: t.status,
      value: Number.isFinite(t.rateRatio) ? t.rateRatio : undefined,
      limit: t.unit === 'fraction' ? undefined : L.rateRatio,
      unit: t.unit,
      detail: `over jaw ${t.jaw.join('/')}°: ${t.values.join(' / ')} ${t.unit}; ${t.monotonic ? 'monotonic' : 'NOT monotonic'}${Number.isFinite(t.rateRatio) ? `, per-degree rate ratio ${t.rateRatio}${t.unit === 'fraction' ? ' (reported: visibility depends on what the lips uncover, not on a rate)' : ` (PARTIAL above ${L.rateRatio})`}` : ''}`,
    });
  const contact = transitions.filter((t) => !t.judged);
  checks.push({
    id: 'oral.transition.contacts',
    status: 'SKIPPED',
    detail: `reported only (contacts are judged per state above, not over the transition): ${contact.map((t) => `${t.metric} ${t.values.join('/')}${t.monotonic ? '' : ' (non-monotonic)'}`).join('; ')}`,
  });
  if (closed && states.length > 1) {
    const last = states[states.length - 1];
    const rises = last.visibility.teethFront > closed.visibility.teethFront && (!withTongue || last.visibility.tongueFront > closed.visibility.tongueFront);
    const metrics = withTongue ? ['teethFront', 'tongueFront'] : ['teethFront'];
    checks.push({
      id: 'oral.visibility-rises',
      status: worst([rises ? 'PASS' : 'FAIL', ...transitions.filter((t) => metrics.includes(t.metric)).map((t) => t.status)]),
      detail: `front visible fraction from jaw ${closed.jawDeg}° to ${last.jawDeg}°: teeth ${closed.visibility.teethFront} → ${last.visibility.teethFront}, tongue ${withTongue ? `${closed.visibility.tongueFront} → ${last.visibility.tongueFront}` : 'none (no tongue)'}`,
    });
  }
  return { states, bite, transitions, checks };
}
