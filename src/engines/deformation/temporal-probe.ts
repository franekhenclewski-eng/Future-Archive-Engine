/**
 * Temporal probes for the deformation engine (Stage III Part V, H1). Pure functions: they deform poses through the
 * engine's public path (`deformPose`, `skinPose`) and measure how the corrective displacement (deformed − skinned)
 * behaves over time. Nothing here keeps state between calls, writes files or changes a corrective.
 *
 * - `deformTrack`        every frame of a sequence of bone-matrix poses: per-step change of the correction against the
 *                        skin's own motion, per-vertex trajectories of watched vertices, per-region maxima, and the
 *                        history of intersecting triangle pairs on the skinned input (count, entered, left, depth of a
 *                        pair when it enters or leaves).
 * - `bisectStep`         halves a time interval, keeping the half where the correction changes most: a continuous
 *                        correction shrinks with the interval, a discontinuity keeps a finite jump.
 * - `subStepPath`        splits an interval into k sub-steps: per sub-step maximum, and per vertex the path length of
 *                        the correction against its net change (an oscillating solver has path ≫ net).
 * - `correctionGain`     finite-difference gain of the correction against the skin's motion at one time.
 *
 * Time is a caller-supplied function `t → bone matrices` so the same probes serve interpolated C10 sequences and
 * motion-engine tracks (the CLI builds the latter; the deformation engine does not import the motion engine).
 */
import { deformPose, skinPose, type PreparedBody } from './deform.js';
import type { DeformationConfig } from './contracts.js';
import type { PoseSpaceModel } from './correctives/pose-space.js';
import { selfIntersectingPairs } from './tri-intersect.js';
import { trianglePenetrationDepth } from './correctives/contact2.js';
import type { BodyPart } from './topology.js';

export const TEMPORAL_PROBE_VERSION = '1.0.0';

/** The correction field of one pose. */
export interface CorrectionSample {
  skinned: Float64Array;
  /** deformed − skinned, per vertex xyz (m) */
  correction: Float64Array;
  /** largest correction length (m) */
  maxCorrection: number;
  /** per-corrective detail of the deformation, as deformPose reports it */
  correctives: Array<{ id: string; version: string; maxDisplacement: number; detail?: unknown }>;
}

export function correctionAt(prepared: PreparedBody, config: DeformationConfig, boneMatrices: ArrayLike<number>, models: Readonly<Record<string, PoseSpaceModel>> = {}): CorrectionSample {
  const d = deformPose(prepared, config, { name: 'probe', boneMatrices }, models);
  const { skinned } = skinPose(prepared, config, boneMatrices);
  const correction = new Float64Array(skinned.length);
  for (let i = 0; i < correction.length; i++) correction[i] = d.positions[i] - skinned[i];
  return {
    skinned,
    correction,
    maxCorrection: d.maxCorrection,
    correctives: d.correctives.map((c) => ({ id: c.id, version: c.version, maxDisplacement: c.maxDisplacement, detail: c.detail })),
  };
}

/** Distance between vertex v of two xyz arrays. */
export function vertexDistance(a: ArrayLike<number>, b: ArrayLike<number>, v: number): number {
  return Math.hypot(a[3 * v] - b[3 * v], a[3 * v + 1] - b[3 * v + 1], a[3 * v + 2] - b[3 * v + 2]);
}

/** Largest per-vertex distance between two xyz arrays (optionally only where mask[v] is set), and where. */
export function maxVertexDelta(a: ArrayLike<number>, b: ArrayLike<number>, mask?: ArrayLike<number>): { max: number; vertex: number } {
  if (a.length !== b.length) throw new Error(`maxVertexDelta: lengths differ (${a.length} vs ${b.length})`);
  let max = 0,
    vertex = -1;
  for (let v = 0; v < a.length / 3; v++) {
    if (mask && !mask[v]) continue;
    const d = vertexDistance(a, b, v);
    if (d > max) {
      max = d;
      vertex = v;
    }
  }
  return { max, vertex };
}

/** Largest correction length where mask[v] is set (the safe-boundary check for regions such as the head). */
export function regionCorrection(correction: ArrayLike<number>, mask: ArrayLike<number>): { max: number; vertex: number } {
  let max = 0,
    vertex = -1;
  for (let v = 0; v < correction.length / 3; v++) {
    if (!mask[v]) continue;
    const d = Math.hypot(correction[3 * v], correction[3 * v + 1], correction[3 * v + 2]);
    if (d > max) {
      max = d;
      vertex = v;
    }
  }
  return { max, vertex };
}

/** Vertex mask of body parts (per-vertex labels from prepareBody). */
export function partMask(prepared: PreparedBody, parts: readonly BodyPart[]): Uint8Array {
  const want = new Set(parts);
  return Uint8Array.from(prepared.parts, (p) => (want.has(p) ? 1 : 0));
}

const mm = (m: number, digits = 4): number => +(m * 1000).toFixed(digits);

export interface ProbeFrame {
  name: string;
  boneMatrices: ArrayLike<number>;
  stage?: string;
}

export interface TrackStep {
  frame: number;
  stage: string;
  /** largest skin motion of any vertex in this step (mm) */
  skinMotionMm: number;
  /** largest change of the correction of any vertex in this step (mm), its vertex, and that vertex's own motion */
  changeMm: number;
  vertex: number;
  vertexMotionMm: number;
  /** largest correction at this frame (mm) */
  correctionMaxMm: number;
}

export interface PairFrame {
  frame: number;
  /** triangle pairs intersecting on the skinned input, bind-pose pairs excluded */
  count: number;
  entered: number;
  left: number;
  /** SAT depth (mm) of the deepest pair that entered this frame (measured now) or left it (measured on the previous frame) */
  maxEnterDepthMm: number;
  maxLeaveDepthMm: number;
}

export interface TrackSummary {
  frames: number;
  steps: number;
  changeMm: { median: number; p90: number; p99: number; max: number };
  stepsAbove: { '1mm': number; '2mm': number; '5mm': number };
  /** largest change / skin motion over steps (both maxima over all vertices) */
  maxRelativeChange: number;
  maxCorrectionMm: number;
}

export interface TrackReport {
  version: string;
  steps: TrackStep[];
  summary: TrackSummary;
  /** per watched vertex and frame: [skinned x, y, z, corrected x, y, z] in m */
  trajectories: Record<string, number[][]>;
  /** per region: largest correction (mm) and largest per-step change (mm) over the whole sequence */
  regions: Record<string, { maxCorrectionMm: number; maxChangeMm: number; vertex: number }>;
  pairs?: PairFrame[];
  /** per frame, from the skin-contact corrective's own report (when it reports them): intersecting pairs it saw and left */
  contact: Array<{ frame: number; before: number; after: number }>;
  /** mean wall time per deformed frame (ms); not part of any hash */
  msPerFrame: number;
}

export interface TrackOptions {
  /** vertices whose skinned and corrected positions are recorded every frame */
  watch?: readonly number[];
  /** named vertex masks for per-region maxima (e.g. head from partMask) */
  regions?: Readonly<Record<string, ArrayLike<number>>>;
  /** record the history of intersecting pairs on the skinned input (one broad phase per frame, ~55 ms) */
  pairs?: boolean;
  models?: Readonly<Record<string, PoseSpaceModel>>;
  onStep?: (step: TrackStep) => void;
}

function quantile(sorted: readonly number[], p: number): number {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;
}

export function summariseSteps(steps: readonly TrackStep[], frames: number): TrackSummary {
  const ch = steps.map((s) => s.changeMm).sort((x, y) => x - y);
  return {
    frames,
    steps: steps.length,
    changeMm: { median: quantile(ch, 0.5), p90: quantile(ch, 0.9), p99: quantile(ch, 0.99), max: ch.length ? ch[ch.length - 1] : 0 },
    stepsAbove: { '1mm': ch.filter((x) => x > 1).length, '2mm': ch.filter((x) => x > 2).length, '5mm': ch.filter((x) => x > 5).length },
    maxRelativeChange: +Math.max(0, ...steps.map((s) => s.changeMm / Math.max(s.skinMotionMm, 1e-6))).toFixed(4),
    maxCorrectionMm: Math.max(0, ...steps.map((s) => s.correctionMaxMm)),
  };
}

const pairKey = (a: number, b: number): string => `${a},${b}`;

/** Deform every frame of a sequence and measure the frame-to-frame behaviour of the correction. */
export function deformTrack(prepared: PreparedBody, config: DeformationConfig, frames: readonly ProbeFrame[], opts: TrackOptions = {}): TrackReport {
  const tris = prepared.topo.tris;
  const watch = opts.watch ?? [];
  const trajectories: Record<string, number[][]> = Object.fromEntries(watch.map((v) => [String(v), [] as number[][]]));
  const regions: TrackReport['regions'] = Object.fromEntries(Object.keys(opts.regions ?? {}).map((k) => [k, { maxCorrectionMm: 0, maxChangeMm: 0, vertex: -1 }]));
  const steps: TrackStep[] = [];
  const pairs: PairFrame[] = [];
  const contact: TrackReport['contact'] = [];
  let prev: CorrectionSample | null = null;
  let prevPairs: Map<string, [number, number]> | null = null;
  let ms = 0;
  // trianglePenetrationDepth takes vertex offsets (vertex index × 3)
  const triOf = (t: number): number[] => [3 * tris[3 * t], 3 * tris[3 * t + 1], 3 * tris[3 * t + 2]];
  frames.forEach((fr, f) => {
    const t0 = performance.now();
    const s = correctionAt(prepared, config, fr.boneMatrices, opts.models);
    ms += performance.now() - t0;
    const sc = s.correctives.find((c) => c.id === 'skin-contact')?.detail as { pairsBefore?: unknown; pairsAfter?: unknown } | undefined;
    if (sc && typeof sc.pairsBefore === 'number' && typeof sc.pairsAfter === 'number') contact.push({ frame: f, before: sc.pairsBefore, after: sc.pairsAfter });
    for (const v of watch) {
      const i = 3 * v;
      trajectories[String(v)].push([s.skinned[i], s.skinned[i + 1], s.skinned[i + 2], s.skinned[i] + s.correction[i], s.skinned[i + 1] + s.correction[i + 1], s.skinned[i + 2] + s.correction[i + 2]]);
    }
    for (const [name, mask] of Object.entries(opts.regions ?? {})) {
      const r = regionCorrection(s.correction, mask);
      const reg = regions[name];
      if (mm(r.max) > reg.maxCorrectionMm) {
        reg.maxCorrectionMm = mm(r.max);
        reg.vertex = r.vertex;
      }
      if (prev) reg.maxChangeMm = Math.max(reg.maxChangeMm, mm(maxVertexDelta(s.correction, prev.correction, mask).max));
    }
    if (opts.pairs) {
      const now = new Map<string, [number, number]>();
      for (const [a, b] of selfIntersectingPairs(s.skinned, tris)) {
        const k = pairKey(a, b);
        if (!prepared.bindPairs.has(k)) now.set(k, [a, b]);
      }
      let entered = 0,
        left = 0,
        enter = 0,
        leave = 0;
      if (prevPairs && prev) {
        for (const [k, [a, b]] of now)
          if (!prevPairs.has(k)) {
            entered++;
            enter = Math.max(enter, trianglePenetrationDepth(s.skinned, triOf(a), triOf(b)));
          }
        for (const [k, [a, b]] of prevPairs)
          if (!now.has(k)) {
            left++;
            leave = Math.max(leave, trianglePenetrationDepth(prev.skinned, triOf(a), triOf(b)));
          }
      }
      pairs.push({ frame: f, count: now.size, entered, left, maxEnterDepthMm: mm(enter), maxLeaveDepthMm: mm(leave) });
      prevPairs = now;
    }
    if (prev) {
      const motion = maxVertexDelta(s.skinned, prev.skinned);
      const change = maxVertexDelta(s.correction, prev.correction);
      const step: TrackStep = {
        frame: f,
        stage: fr.stage ?? '',
        skinMotionMm: mm(motion.max, 3),
        changeMm: mm(change.max, 3),
        vertex: change.vertex,
        vertexMotionMm: change.vertex >= 0 ? mm(vertexDistance(s.skinned, prev.skinned, change.vertex), 3) : 0,
        correctionMaxMm: mm(s.maxCorrection, 2),
      };
      steps.push(step);
      opts.onStep?.(step);
    }
    prev = s;
  });
  return {
    version: TEMPORAL_PROBE_VERSION,
    steps,
    summary: summariseSteps(steps, frames.length),
    trajectories,
    regions,
    ...(opts.pairs ? { pairs } : {}),
    contact,
    msPerFrame: frames.length ? +(ms / frames.length).toFixed(1) : 0,
  };
}

export interface BisectRow {
  width: number;
  /** change of the correction over the whole current interval, and over each half (mm) */
  totalMm: number;
  leftMm: number;
  rightMm: number;
  vertex: number;
  /** skin motion over the current interval (mm, largest vertex) */
  skinMm: number;
}

export interface BisectReport {
  rows: BisectRow[];
  final: { t0: number; t1: number };
  /**
   * continuous: the change kept shrinking with the interval (over the last four halvings by at least 4×, or to below
   * the floor); jump: it did not — a finite step remains at the final width.
   */
  verdict: 'continuous' | 'jump';
}

/** Bisect [t0, t1], keeping the half where the correction changes most. `floorMm` is the numerical noise floor. */
export function bisectStep(evalAt: (t: number) => CorrectionSample, t0: number, t1: number, halvings: number, floorMm = 1e-3, onRow?: (r: BisectRow) => void): BisectReport {
  if (!(t1 > t0)) throw new Error(`bisectStep: empty interval [${t0}, ${t1}]`);
  if (!Number.isInteger(halvings) || halvings < 1) throw new Error(`bisectStep: halvings must be a positive integer, got ${halvings}`);
  let L = evalAt(t0),
    R = evalAt(t1);
  const rows: BisectRow[] = [];
  for (let s = 0; s < halvings; s++) {
    const tm = (t0 + t1) / 2;
    const M = evalAt(tm);
    const left = maxVertexDelta(L.correction, M.correction),
      right = maxVertexDelta(M.correction, R.correction);
    const row: BisectRow = {
      width: t1 - t0,
      totalMm: mm(maxVertexDelta(L.correction, R.correction).max, 6),
      leftMm: mm(left.max, 6),
      rightMm: mm(right.max, 6),
      vertex: left.max >= right.max ? left.vertex : right.vertex,
      skinMm: mm(maxVertexDelta(L.skinned, R.skinned).max, 6),
    };
    rows.push(row);
    onRow?.(row);
    if (left.max >= right.max) {
      t1 = tm;
      R = M;
    } else {
      t0 = tm;
      L = M;
    }
  }
  const last = rows[rows.length - 1];
  const back = rows[Math.max(0, rows.length - 5)];
  const shrinking = rows.length >= 5 ? last.totalMm <= back.totalMm / 4 : last.totalMm <= rows[0].totalMm / 2;
  return { rows, final: { t0, t1 }, verdict: last.totalMm <= floorMm || shrinking ? 'continuous' : 'jump' };
}

export interface SubStepReport {
  k: number;
  /** per sub-step: largest correction change and largest skin motion (mm) */
  perSubStepMm: number[];
  skinPerSubStepMm: number[];
  /** net change over the interval (largest vertex, mm) */
  netMm: number;
  /** vertex with the longest correction path: path length, its own net change, and their ratio */
  pathMm: number;
  pathVertex: number;
  pathVertexNetMm: number;
  /** max path / max net change over all vertices (1 for a monotone correction; ≫ 1 when it oscillates) */
  pathOverNet: number;
}

/** Split [t0, t1] into k sub-steps and measure the correction's path against its net change. */
export function subStepPath(evalAt: (t: number) => CorrectionSample, t0: number, t1: number, k: number): SubStepReport {
  if (!Number.isInteger(k) || k < 1) throw new Error(`subStepPath: k must be a positive integer, got ${k}`);
  const first = evalAt(t0);
  const n = first.correction.length / 3;
  const path = new Float64Array(n);
  const per: number[] = [],
    skin: number[] = [];
  let prev = first,
    last = first;
  for (let j = 1; j <= k; j++) {
    const s = evalAt(t0 + ((t1 - t0) * j) / k);
    per.push(mm(maxVertexDelta(prev.correction, s.correction).max));
    skin.push(mm(maxVertexDelta(prev.skinned, s.skinned).max));
    for (let v = 0; v < n; v++) path[v] += vertexDistance(prev.correction, s.correction, v);
    prev = s;
    last = s;
  }
  let pv = 0;
  for (let v = 1; v < n; v++) if (path[v] > path[pv]) pv = v;
  const net = maxVertexDelta(first.correction, last.correction).max;
  return {
    k,
    perSubStepMm: per,
    skinPerSubStepMm: skin,
    netMm: mm(net),
    pathMm: mm(path[pv]),
    pathVertex: pv,
    pathVertexNetMm: mm(vertexDistance(first.correction, last.correction, pv)),
    pathOverNet: +(path[pv] / Math.max(net, 1e-9)).toFixed(3),
  };
}

export interface GainReport {
  t: number;
  delta: number;
  /** largest correction change (mm) and its vertex */
  maxChangeMm: number;
  vertex: number;
  /** largest skin motion of any vertex (mm) */
  skinMotionMm: number;
  /** maxChange / skin motion (both maxima over all vertices) */
  relativeGain: number;
  /** largest per-vertex change / own motion, over vertices whose correction changed more than 1e-5 m */
  maxLocalGain: number;
  localVertex: number;
}

/** Finite-difference gain of the correction at t. */
export function correctionGain(evalAt: (t: number) => CorrectionSample, t: number, delta: number): GainReport {
  if (!(delta > 0)) throw new Error(`correctionGain: delta must be positive, got ${delta}`);
  const a = evalAt(t),
    b = evalAt(t + delta);
  const change = maxVertexDelta(a.correction, b.correction);
  const skin = maxVertexDelta(a.skinned, b.skinned);
  let g = 0,
    gv = -1;
  for (let v = 0; v < a.skinned.length / 3; v++) {
    const ch = vertexDistance(a.correction, b.correction, v);
    if (ch <= 1e-5) continue;
    const r = ch / Math.max(vertexDistance(a.skinned, b.skinned, v), 1e-9);
    if (r > g) {
      g = r;
      gv = v;
    }
  }
  return {
    t,
    delta,
    maxChangeMm: mm(change.max),
    vertex: change.vertex,
    skinMotionMm: mm(skin.max),
    relativeGain: +(change.max / Math.max(skin.max, 1e-12)).toFixed(4),
    maxLocalGain: +g.toFixed(3),
    localVertex: gv,
  };
}
