/**
 * A garment run on a dressed character (Stage III Part II, global stage 4): per pose, the fit with the worn parts as
 * colliders, the parts seated on the result, the internal Stage 2 (global stage 3) measurements before and after, the
 * garment QC, and a result a renderer can take through the conversion layer (convert.ts). Results are stored under
 * output/_physics/garment/<character>/ by fingerprint and reused only when the fingerprint, the schema and the versions
 * match.
 *
 * Nothing here runs unless a mode is asked for (modes.ts); nothing here writes into a character's or a project's
 * directories.
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { keySupport } from '../../../core/key-blend.js';
import { paths } from '../../../core/paths.js';
import { GARMENT_RESULT_SCHEMA, type ContactDiagnostic, type GarmentMode } from './contracts.js';
import { toMesh, type DressedPoses } from './dressed.js';
import { buildDressedSystem, solveDressedPose, type DressedSolveOptions, type DressedSystem, type PoseSolve } from './dressed-solve.js';
import { dressedParts, EQUIPMENT_VERSION, fitCollider, seatPart, type EquipmentPart, type SeatResult } from './equipment.js';
import { canonicalJson, sha256 } from '../fingerprint.js';
import { garmentFingerprint, hashNumbers } from './fingerprint.js';
import { GARMENT_FIT_VERSION, type FitCollider, type FitPose, type FitResult, type FitStats } from './fit.js';
import type { C5Check, PoseContact } from './measure.js';
import { resolveGarmentMode, type ModeRequest } from './modes.js';
import { garmentQc, garmentQcSummary, type GarmentQcCheck } from './qc.js';

export const GARMENT_RUN_VERSION = '1.1.0';

export interface GarmentResult {
  schema: typeof GARMENT_RESULT_SCHEMA;
  versions: { run: string; fit: string; equipment: string };
  fingerprint: string;
  /** hash of every output position: two results with the same input fingerprint must have the same */
  stateHash: string;
  character: string;
  pose: string;
  /** a frame of a motion: the frames whose fits were blended into where its cloth goes, and their weights (it starts from the frame before) */
  blend?: Array<{ pose: string; weight: number }>;
  mode: GarmentMode;
  /** the rig's space: metres, right-handed, +Z up, the character faces −Y */
  space: { units: 'm'; up: '+Z'; forward: '-Y' };
  garments: Record<string, { vertices: number; solved: boolean; positions: number[] }>;
  equipment: Record<string, { liftM: number; positions: number[] }>;
  stats: FitStats;
  contact: { before: PoseContact; after: PoseContact };
  c5: { before: C5Check[]; after: C5Check[] };
  seats: Array<Omit<SeatResult, 'positions'>>;
  qc: GarmentQcCheck[];
  diagnostics: ContactDiagnostic[];
}

export interface GarmentRunOptions extends DressedSolveOptions {
  mode: ModeRequest;
  poses?: string[];
  /**
   * The poses of the export are the consecutive film frames of one motion, in that order: each frame is then placed from
   * the one before it, so that the clothes pop less (GarmentFit.motion). `poses` still says which of them to run.
   */
  sequence?: boolean;
  /** worn parts: those of the export (default), none, or a given list */
  parts?: EquipmentPart[] | 'export' | 'none';
  /** store and reuse results (default: on, off with FAE_PHYSICS_CACHE=off) */
  cache?: boolean;
  /** solve every pose twice and compare (G13) */
  repeat?: boolean;
  /** output root (default: the repository's output directory) */
  root?: string;
}

export interface PoseRun {
  result: GarmentResult;
  /** the stored result was reused */
  reused: boolean;
  file?: string;
  ms: number;
}

export interface GarmentRun {
  character: string;
  mode: GarmentMode;
  system: { fingerprint: string; layerOrder: string[]; layerIssues: DressedSystem['layerIssues']; materials: Record<string, string> };
  poses: PoseRun[];
}

export const garmentDir = (character: string, root = paths.output): string => path.join(root, '_physics', 'garment', character);

const stateOf = (positions: Record<string, ArrayLike<number>>): string =>
  hashNumbers(
    Object.keys(positions)
      .sort()
      .flatMap((k) => Array.from(positions[k])),
  );

/** positions of the worn parts in a pose, as the export gives them */
export function posedParts(d: DressedPoses, parts: EquipmentPart[], pose: string): Record<string, Float64Array> {
  const out: Record<string, Float64Array> = {};
  for (const p of parts) {
    const e = d.equipment[p.attachment.equipmentId];
    if (!e?.positions[pose]) throw new Error(`garment run: part ${p.attachment.equipmentId} has no positions for pose ${pose}`);
    out[p.attachment.equipmentId] = Float64Array.from(e.positions[pose]);
  }
  return out;
}

/** What the fit is given for a pose of the export. */
function fitPose(d: DressedPoses, pose: string, parts: EquipmentPart[], posed: Record<string, Float64Array>): FitPose & { colliders: FitCollider[] } {
  const ids = Object.keys(d.items);
  return {
    body: d.body.positions[pose],
    targets: Object.fromEntries(ids.map((id) => [id, d.items[id].positions[pose]])),
    colliders: parts.map((p) => fitCollider(p, posed[p.attachment.equipmentId], ids)).filter((c): c is FitCollider => c !== null),
  };
}

/** The solver of the export's poses as the frames of one motion, by pose (GarmentFit.motion). */
export function dressedMotion(d: DressedPoses, sys: DressedSystem, parts: EquipmentPart[]): (pose: string) => FitResult {
  const solve = sys.fit.motion({ first: 0, last: d.poses.length - 1, at: (i) => fitPose(d, d.poses[i], parts, posedParts(d, parts, d.poses[i])) });
  return (pose) => solve(d.poses.indexOf(pose));
}

/** Solve, seat and measure one pose (no cache, no mode: the caller has decided); `motion`: as a frame of that motion. */
export function solvePoseWithParts(
  d: DressedPoses,
  sys: DressedSystem,
  pose: string,
  parts: EquipmentPart[],
  posed: Record<string, Float64Array>,
  motion?: (pose: string) => FitResult,
): { solve: PoseSolve; seats: SeatResult[]; colliders: FitCollider[] } {
  const ids = Object.keys(d.items);
  const { body, targets, colliders } = fitPose(d, pose, parts, posed);
  const fit = motion ? motion(pose) : sys.fit.solve(body, targets, colliders);
  const layers = [
    { id: 'body', mesh: toMesh(d.body.tris, d.body.positions[pose]) },
    ...ids.map((id) => ({ id, mesh: { positions: fit.positions[id], tris: Uint32Array.from(d.items[id].tris.flat()) } })),
  ];
  const seats = parts.map((p) => seatPart(p, posed[p.attachment.equipmentId], layers, { lateralM: d.coverLateral, clothLiftM: fit.stats.equipmentLiftM[p.attachment.equipmentId] ?? 0 }));
  // measured on the same solve: the parts where they were seated
  const solve = solveDressedPose(
    d,
    sys,
    pose,
    colliders,
    Object.fromEntries(seats.map((s) => [s.equipmentId, s.positions])),
    fit,
    Object.fromEntries(parts.filter((p) => p.attachment.coveredBy.length).map((p) => [p.attachment.equipmentId, p.attachment.coveredBy])),
  );
  return { solve, seats, colliders };
}

function readStored(file: string, fingerprint: string): GarmentResult | null {
  if (!fs.existsSync(file)) return null;
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8')) as GarmentResult;
    // a stored result is reused only when everything that names it matches; otherwise it is ignored, never trusted
    if (r.schema !== GARMENT_RESULT_SCHEMA || r.fingerprint !== fingerprint) return null;
    if (r.versions?.run !== GARMENT_RUN_VERSION || r.versions?.fit !== GARMENT_FIT_VERSION || r.versions?.equipment !== EQUIPMENT_VERSION) return null;
    return r;
  } catch {
    return null;
  }
}

/**
 * Run the garment engine on a dressed character. Returns null when the mode is `disabled` (the default): then nothing
 * was read, solved or written.
 */
export function runDressed(d: DressedPoses, o: GarmentRunOptions): GarmentRun | null {
  const mode = resolveGarmentMode(o.mode);
  if (!mode.solves) return null;
  const sys = buildDressedSystem(d, o);
  const parts = o.parts === 'none' ? [] : Array.isArray(o.parts) ? o.parts : dressedParts(d);
  const useCache = o.cache ?? (process.env.FAE_PHYSICS_CACHE ?? '').toLowerCase() !== 'off';
  const dir = garmentDir(d.appearance, o.root);
  // the attachment contract of every part decides the result too
  const system = hashNumbers(Array.from(new TextEncoder().encode(sys.fingerprint + JSON.stringify(parts.map((p) => [p.attachment, p.seatNormal])))));
  const keyFingerprint = (pose: string): string => {
    const posed = posedParts(d, parts, pose);
    const { body, targets, colliders } = fitPose(d, pose, parts, posed);
    // the parts that do not press on cloth still decide the seating: all of them are part of the input
    const others = parts
      .filter((p) => !colliders.some((c) => c.id === p.attachment.equipmentId))
      .map((p) => ({ id: p.attachment.equipmentId, tris: p.tris, positions: posed[p.attachment.equipmentId], under: [], clearanceM: p.attachment.minClearanceM }));
    return garmentFingerprint({ ...sys.input, pose: { body, targets }, colliders: [...colliders, ...others] }, system);
  };
  const support = (i: number) => keySupport({ first: 0, last: d.poses.length - 1 }, i, sys.fit.options.motionSpacing).map((k) => ({ pose: d.poses[k.frame], weight: k.weight }));
  // a frame of a motion follows from the frames of its blend and, through the frame before it, from every earlier one
  const keys = new Map<string, string>(),
    chain: string[] = [];
  const frameFingerprint = (i: number): string => {
    while (chain.length <= i) {
      const blend = support(chain.length).map((k) => {
        if (!keys.has(k.pose)) keys.set(k.pose, keyFingerprint(k.pose));
        return { weight: k.weight, key: keys.get(k.pose)! };
      });
      chain.push(sha256(canonicalJson({ blend, before: chain[chain.length - 1] ?? null })).slice(0, 24));
    }
    return chain[i];
  };
  // the second solve of a repeated run has a solver of its own: its frames are solved again, not taken from the first
  const [motion, motionAgain] = o.sequence ? [dressedMotion(d, sys, parts), dressedMotion(d, sys, parts)] : [];
  const poses: PoseRun[] = [];
  for (const pose of o.poses ?? d.poses) {
    if (!d.body.positions[pose]) throw new Error(`garment run: ${d.appearance} has no pose ${pose}`);
    const t0 = performance.now();
    const posed = posedParts(d, parts, pose);
    const ids = Object.keys(d.items);
    const fingerprint = o.sequence ? frameFingerprint(d.poses.indexOf(pose)) : keyFingerprint(pose);
    const file = path.join(dir, `${pose}.${fingerprint}.json`);
    if (useCache && mode.writes) {
      const stored = readStored(file, fingerprint);
      if (stored) {
        poses.push({ result: { ...stored, mode: mode.mode }, reused: true, file, ms: performance.now() - t0 });
        continue;
      }
    }
    const { solve, seats } = solvePoseWithParts(d, sys, pose, parts, posed, motion);
    const state = stateOf({ ...solve.positions, ...Object.fromEntries(seats.map((s) => [`equipment:${s.equipmentId}`, s.positions])) });
    let repeat: { first: string; second: string } | undefined;
    if (o.repeat) {
      const again = solvePoseWithParts(d, sys, pose, parts, posed, motionAgain);
      repeat = { first: state, second: stateOf({ ...again.solve.positions, ...Object.fromEntries(again.seats.map((s) => [`equipment:${s.equipmentId}`, s.positions])) }) };
    }
    const result: GarmentResult = {
      schema: GARMENT_RESULT_SCHEMA,
      versions: { run: GARMENT_RUN_VERSION, fit: GARMENT_FIT_VERSION, equipment: EQUIPMENT_VERSION },
      fingerprint,
      stateHash: state,
      character: d.appearance,
      pose,
      ...(o.sequence ? { blend: support(d.poses.indexOf(pose)) } : {}),
      mode: mode.mode,
      space: { units: 'm', up: '+Z', forward: '-Y' },
      garments: Object.fromEntries(
        ids.map((id) => [id, { vertices: solve.positions[id].length / 3, solved: (solve.stats.garments[id]?.sweeps ?? 0) > 0, positions: Array.from(solve.positions[id]) }]),
      ),
      equipment: Object.fromEntries(seats.map((s) => [s.equipmentId, { liftM: s.liftM, positions: Array.from(s.positions) }])),
      stats: solve.stats,
      contact: { before: solve.before, after: solve.after },
      c5: { before: solve.c5Before, after: solve.c5After },
      seats: seats.map(({ positions: _p, ...rest }) => rest),
      qc: garmentQc(solve, { seats, repeat }),
      diagnostics: solve.diagnostics,
    };
    if (mode.writes) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(result) + '\n');
    }
    poses.push({ result, reused: false, ...(mode.writes ? { file } : {}), ms: performance.now() - t0 });
  }
  return { character: d.appearance, mode: mode.mode, system: { fingerprint: sys.fingerprint, layerOrder: sys.layerOrder, layerIssues: sys.layerIssues, materials: sys.materials }, poses };
}

/** One row per pose for a report: the gates, the QC summary and the cost. */
export function runSummary(run: GarmentRun) {
  return run.poses.map((p) => {
    const r = p.result;
    const q = garmentQcSummary(r.qc);
    return {
      pose: r.pose,
      fingerprint: r.fingerprint,
      stateHash: r.stateHash,
      reused: p.reused,
      ms: Math.round(p.ms),
      solveMs: Math.round(r.stats.ms),
      particles: r.stats.particles,
      contacts: r.stats.contacts,
      sweeps: r.stats.sweeps,
      converged: r.stats.converged,
      c5FailedBefore: r.c5.before.filter((c) => !c.pass).map((c) => `${c.id}=${c.measured}`),
      c5FailedAfter: r.c5.after.filter((c) => !c.pass).map((c) => `${c.id}=${c.measured}`),
      qc: { pass: q.pass, fail: q.fail, experimental: q.experimental, notMeasured: q['not-measured'], notApplicable: q['not-applicable'], failed: q.failed },
    };
  });
}
