/**
 * The C10 deformation measures, computed in TypeScript (Stage III Part III, global stage 4).
 *
 * This mirrors `deformation()` in src/engines/character/generation/blender/body_gen.py so that deformation work can be
 * iterated on without a Blender round trip: per pose, folded faces (a face normal more than 90° from its bone's
 * rotation of the bind normal), new self-intersections (triangle pairs sharing no vertex that intersect in the pose and
 * did not in bind) and the polygon edge-length ratio range, overall and per region. It is a mirror, not the
 * authority: the C10 gate keeps being measured in Blender, and tests/deformation-c10.test.ts plus the rig-export
 * comparison in docs/deformation/C10_DIAGNOSIS.md record how far the two agree.
 */
import { invert4, mul4, rotation3Normalized } from './math.js';
import { selfIntersectingPairs } from './tri-intersect.js';

export const C10_REGIONS = ['shoulders', 'hips', 'hands', 'other'] as const;
export type C10Region = (typeof C10_REGIONS)[number];

/** body_gen.region_of */
export function regionOf(bone: string): C10Region {
  const b = bone.split('.')[0];
  if (b.startsWith('finger') || b.startsWith('metacarpal') || b.startsWith('wrist')) return 'hands';
  if (b === 'clavicle' || b === 'shoulder01' || b === 'upperarm01' || b === 'upperarm02') return 'shoulders';
  if (b === 'upperleg01' || b === 'upperleg02' || b === 'pelvis' || b === 'spine05' || b === 'root') return 'hips';
  return 'other';
}

const REGION_PRIORITY: Record<C10Region, number> = { hands: 0, shoulders: 1, hips: 2, other: 3 };

/** Topology and bind data shared by every pose of one body. */
export interface C10Topology {
  faces: readonly (readonly number[])[];
  /** fan triangles, 3 indices each */
  tris: Int32Array;
  /** face of each triangle */
  triFace: Int32Array;
  /** unique polygon edges, 2 indices each, sorted */
  edges: Int32Array;
  /** dominant bone of each face (most common vertex label; ties to the alphabetically first) */
  faceBone: string[];
  edgeRegion: C10Region[];
  bindLength: Float64Array;
  bindNormals: Float64Array;
  bindPairs: Set<string>;
}

function faceNormals(X: ArrayLike<number>, faces: readonly (readonly number[])[]): Float64Array {
  const out = new Float64Array(faces.length * 3);
  faces.forEach((f, k) => {
    const a = f[0] * 3;
    for (let i = 1; i < f.length - 1; i++) {
      const b = f[i] * 3,
        c = f[i + 1] * 3;
      const ux = X[b] - X[a],
        uy = X[b + 1] - X[a + 1],
        uz = X[b + 2] - X[a + 2];
      const vx = X[c] - X[a],
        vy = X[c + 1] - X[a + 1],
        vz = X[c + 2] - X[a + 2];
      out[k * 3] += uy * vz - uz * vy;
      out[k * 3 + 1] += uz * vx - ux * vz;
      out[k * 3 + 2] += ux * vy - uy * vx;
    }
  });
  return out;
}

function pairSet(X: ArrayLike<number>, tris: Int32Array): Set<string> {
  return new Set(selfIntersectingPairs(X, tris).map(([a, b]) => `${a},${b}`));
}

/** Build the per-body data: faces, vertex labels (dominant bone per vertex) and bind positions. */
export function c10Topology(faces: readonly (readonly number[])[], labels: readonly string[], bind: ArrayLike<number>): C10Topology {
  const tris: number[] = [];
  const triFace: number[] = [];
  faces.forEach((f, k) => {
    for (let i = 1; i < f.length - 1; i++) {
      tris.push(f[0], f[i], f[i + 1]);
      triFace.push(k);
    }
  });
  const edgeKeys = new Set<number>();
  const nv = bind.length / 3;
  for (const f of faces)
    for (let i = 0; i < f.length; i++) {
      const a = f[i],
        b = f[(i + 1) % f.length];
      edgeKeys.add(Math.min(a, b) * nv + Math.max(a, b));
    }
  const sorted = [...edgeKeys].sort((x, y) => x - y);
  const edges = new Int32Array(sorted.length * 2);
  sorted.forEach((key, i) => {
    edges[i * 2] = Math.floor(key / nv);
    edges[i * 2 + 1] = key % nv;
  });
  const bindLength = new Float64Array(sorted.length);
  for (let e = 0; e < sorted.length; e++) {
    const a = edges[e * 2] * 3,
      b = edges[e * 2 + 1] * 3;
    bindLength[e] = Math.hypot(bind[a] - bind[b], bind[a + 1] - bind[b + 1], bind[a + 2] - bind[b + 2]);
  }
  const faceBone = faces.map((f) => {
    const count = new Map<string, number>();
    for (const v of f) count.set(labels[v], (count.get(labels[v]) ?? 0) + 1);
    const names = [...count.keys()].sort();
    let best = names[0];
    for (const n of names) if ((count.get(n) ?? 0) > (count.get(best) ?? 0)) best = n;
    return best;
  });
  const edgeRegion: C10Region[] = [];
  for (let e = 0; e < sorted.length; e++) {
    const ra = regionOf(labels[edges[e * 2]]),
      rb = regionOf(labels[edges[e * 2 + 1]]);
    edgeRegion.push(REGION_PRIORITY[ra] <= REGION_PRIORITY[rb] ? ra : rb);
  }
  const trisArr = Int32Array.from(tris);
  return {
    faces,
    tris: trisArr,
    triFace: Int32Array.from(triFace),
    edges,
    faceBone,
    edgeRegion,
    bindLength,
    bindNormals: faceNormals(bind, faces),
    bindPairs: pairSet(bind, trisArr),
  };
}

export interface C10RegionMeasure {
  edgeMin: number;
  edgeMax: number;
  folded: number;
  newIntersections: number;
}

export interface C10PoseMeasure {
  regions: Record<C10Region, C10RegionMeasure>;
  edgeStretch: { min: number; max: number };
  foldedFaces: number;
  maxNormalDeviationDeg: number;
  newIntersections: number;
  /** unrounded edge ratio extremes, for diagnostics */
  edgeMinRaw: number;
  edgeMaxRaw: number;
  /** indices of folded faces and the new intersecting triangle pairs, for diagnostics */
  folded: number[];
  newPairs: Array<[number, number]>;
  ratio: Float64Array;
}

const round = (x: number, d: number): number => Math.round(x * 10 ** d) / 10 ** d;

/**
 * Measure one pose. `posed` are the deformed positions; `boneIndex` maps a bone name to its index in `rest`/`pose`
 * (armature-space matrices, 16 per bone) so each face's expected normal is its bone's rotation of the bind normal.
 */
export function measureC10Pose(topo: C10Topology, posed: ArrayLike<number>, rest: ArrayLike<number>, pose: ArrayLike<number>, boneIndex: ReadonlyMap<string, number>): C10PoseMeasure {
  const rot = new Map<string, Float64Array>();
  for (const bn of new Set(topo.faceBone)) {
    const b = boneIndex.get(bn);
    if (b === undefined) continue;
    const D = mul4(Array.prototype.slice.call(pose, b * 16, b * 16 + 16), invert4(Array.prototype.slice.call(rest, b * 16, b * 16 + 16)));
    rot.set(bn, rotation3Normalized(D));
  }
  const N1 = faceNormals(posed, topo.faces);
  const N0 = topo.bindNormals;
  const nf = topo.faces.length;
  const dev = new Float64Array(nf);
  const folded: number[] = [];
  let maxDev = 0;
  for (let k = 0; k < nf; k++) {
    const r = rot.get(topo.faceBone[k]);
    const n0x = N0[k * 3],
      n0y = N0[k * 3 + 1],
      n0z = N0[k * 3 + 2];
    const ex = r ? r[0] * n0x + r[1] * n0y + r[2] * n0z : n0x;
    const ey = r ? r[3] * n0x + r[4] * n0y + r[5] * n0z : n0y;
    const ez = r ? r[6] * n0x + r[7] * n0y + r[8] * n0z : n0z;
    const n1x = N1[k * 3],
      n1y = N1[k * 3 + 1],
      n1z = N1[k * 3 + 2];
    const cos = (ex * n1x + ey * n1y + ez * n1z) / Math.max(Math.hypot(ex, ey, ez) * Math.hypot(n1x, n1y, n1z), 1e-18);
    dev[k] = (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
    if (dev[k] > maxDev) maxDev = dev[k];
    if (dev[k] > 90) folded.push(k);
  }
  const ne = topo.bindLength.length;
  const ratio = new Float64Array(ne);
  let rmin = Infinity,
    rmax = -Infinity;
  for (let e = 0; e < ne; e++) {
    const a = topo.edges[e * 2] * 3,
      b = topo.edges[e * 2 + 1] * 3;
    ratio[e] = Math.hypot(posed[a] - posed[b], posed[a + 1] - posed[b + 1], posed[a + 2] - posed[b + 2]) / Math.max(topo.bindLength[e], 1e-12);
    if (ratio[e] < rmin) rmin = ratio[e];
    if (ratio[e] > rmax) rmax = ratio[e];
  }
  const newPairs = selfIntersectingPairs(posed, topo.tris).filter(([a, b]) => !topo.bindPairs.has(`${a},${b}`));
  const regions = {} as Record<C10Region, C10RegionMeasure>;
  for (const rg of C10_REGIONS) {
    let mn = Infinity,
      mx = -Infinity;
    for (let e = 0; e < ne; e++)
      if (topo.edgeRegion[e] === rg) {
        if (ratio[e] < mn) mn = ratio[e];
        if (ratio[e] > mx) mx = ratio[e];
      }
    let f = 0;
    for (const k of folded) if (regionOf(topo.faceBone[k]) === rg) f++;
    let ni = 0;
    for (const [a, b] of newPairs) if (regionOf(topo.faceBone[topo.triFace[a]]) === rg || regionOf(topo.faceBone[topo.triFace[b]]) === rg) ni++;
    regions[rg] = { edgeMin: round(mn, 4), edgeMax: round(mx, 4), folded: f, newIntersections: ni };
  }
  return {
    regions,
    edgeStretch: { min: round(rmin, 4), max: round(rmax, 4) },
    foldedFaces: folded.length,
    maxNormalDeviationDeg: round(maxDev, 1),
    newIntersections: newPairs.length,
    edgeMinRaw: rmin,
    edgeMaxRaw: rmax,
    folded,
    newPairs,
    ratio,
  };
}

/** Kinds of skin contact a new intersecting pair can join, for diagnosis (docs/deformation/C10_DIAGNOSIS.md). */
export const CONTACT_KINDS = ['hand/hand', 'arm/torso', 'hand/leg', 'leg/pelvis/torso', 'other'] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

const isHand = (b: string): boolean => /^(finger|metacarpal|wrist)/.test(b);
const isArm = (b: string): boolean => /^(clavicle|shoulder|upperarm|lowerarm)/.test(b);
const isLeg = (b: string): boolean => /^(upperleg|lowerleg|foot|toe)/.test(b);
const isTorso = (b: string): boolean => /^(spine|pelvis|root|breast|neck)/.test(b);

/** The kind of contact between two faces with these dominant bones (finger on finger, upper arm on ribcage, ...). */
export function contactKind(boneA: string, boneB: string): ContactKind {
  const a = boneA.split('.')[0],
    b = boneB.split('.')[0];
  if (isHand(a) && isHand(b)) return 'hand/hand';
  if ((isArm(a) && isTorso(b)) || (isArm(b) && isTorso(a))) return 'arm/torso';
  if ((isHand(a) && isLeg(b)) || (isHand(b) && isLeg(a))) return 'hand/leg';
  if ((isLeg(a) || isTorso(a)) && (isLeg(b) || isTorso(b))) return 'leg/pelvis/torso';
  return 'other';
}

export interface C10ExtremeEdge {
  edge: number;
  vertices: [number, number];
  bones: [string, string];
  ratio: number;
  bindLength: number;
}

export interface C10PoseDiagnosis {
  /** new intersecting pairs per pair of face bones ("a / b", names sorted) */
  pairsByBone: Record<string, number>;
  pairsByKind: Record<ContactKind, number>;
  foldedByBone: Record<string, number>;
  /** the `edges` smallest and largest edge ratios, extreme first */
  minEdges: C10ExtremeEdge[];
  maxEdges: C10ExtremeEdge[];
}

/** Where a pose's C10 measures come from: contacts by bone pair and kind, folded faces by bone, the extreme edges. */
export function diagnoseC10Pose(topo: C10Topology, measure: C10PoseMeasure, labels: readonly string[], edges = 3): C10PoseDiagnosis {
  const pairsByBone: Record<string, number> = {};
  const pairsByKind = Object.fromEntries(CONTACT_KINDS.map((k) => [k, 0])) as Record<ContactKind, number>;
  for (const [a, b] of measure.newPairs) {
    const ba = topo.faceBone[topo.triFace[a]],
      bb = topo.faceBone[topo.triFace[b]];
    const key = [ba, bb].sort().join(' / ');
    pairsByBone[key] = (pairsByBone[key] ?? 0) + 1;
    pairsByKind[contactKind(ba, bb)]++;
  }
  const foldedByBone: Record<string, number> = {};
  for (const k of measure.folded) foldedByBone[topo.faceBone[k]] = (foldedByBone[topo.faceBone[k]] ?? 0) + 1;
  const order = [...measure.ratio.keys()].sort((x, y) => measure.ratio[x] - measure.ratio[y] || x - y);
  const edge = (e: number): C10ExtremeEdge => {
    const a = topo.edges[e * 2],
      b = topo.edges[e * 2 + 1];
    return { edge: e, vertices: [a, b], bones: [labels[a], labels[b]], ratio: measure.ratio[e], bindLength: topo.bindLength[e] };
  };
  return {
    pairsByBone,
    pairsByKind,
    foldedByBone,
    minEdges: order.slice(0, edges).map(edge),
    maxEdges: order.slice(-edges).reverse().map(edge),
  };
}
