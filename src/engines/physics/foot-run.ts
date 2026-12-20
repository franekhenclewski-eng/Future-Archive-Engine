/**
 * Foot anchoring measured against the unanchored run (Stage III Part II, docs/physics/FOOT_ANCHORING.md;
 * global stage 4): the same world simulated as it is and with ground anchors on its planted feet, with P02 (resting
 * penetration) and P10 (foot sliding) of Part I measured on both — the thresholds are those of qc.ts, unchanged — and
 * the feet's own report. Also two small worlds that isolate the mechanism: a light foot under a heavy load (why it
 * sinks) and a foot that is anchored and then released on a slope it cannot hold by friction (that release works).
 */
import { FootContactSchema, type FootContactInput } from './garment/contracts.js';
import { parseWorld, type PhysicsWorldInput, type SimulationResult } from './contracts.js';
import { linePlot } from './diagnostics.js';
import {
  classifyFeet,
  footReport,
  footTracksFromResult,
  plantedIntervals,
  standingTrack,
  withFootAnchors,
  type FootBodies,
  type FootReport,
  type FootTracks,
  type PlantInterval,
} from './foot-contact.js';
import { physicalQc, QC_THRESHOLDS, type QcCheck } from './qc.js';
import { simulate } from './simulate.js';

export interface FootRunRow {
  label: string;
  p02: QcCheck;
  p10: QcCheck;
  /** every P check that failed in this run */
  failed: string[];
  feet: FootReport[];
  anchors: number;
  fingerprint: string;
  stateHash: string;
  wallMs: number;
  result: SimulationResult;
}

export interface FootComparison {
  id: string;
  /** the anchored world (the given world with its windowed anchor joints) */
  world: PhysicsWorldInput;
  intervals: PlantInterval[];
  original: FootRunRow;
  anchored: FootRunRow;
}

async function row(label: string, world: PhysicsWorldInput, feet: FootBodies, contact: FootContactInput): Promise<FootRunRow> {
  const spec = parseWorld(world);
  const run = await simulate(spec);
  const qc = physicalQc(spec, run, { feet: [feet.L, feet.R] });
  const get = (id: string) => qc.find((c) => c.id === id)!;
  return {
    label,
    p02: get('P02'),
    p10: get('P10'),
    failed: qc.filter((c) => c.status === 'fail').map((c) => c.id),
    feet: footReport(world, run, feet, contact).feet,
    anchors: (world.joints ?? []).filter((j) => j.window).length,
    fingerprint: run.fingerprint,
    stateHash: run.stateHash,
    wallMs: Math.round(run.perf.wallMs),
    result: run,
  };
}

/**
 * Simulate a world as it is and with its planted feet anchored. `tracks` is what the animation says the feet do
 * (default: both stand still for the whole run); the anchors exist only while it says a foot is planted.
 */
export async function footAnchorComparison(world: PhysicsWorldInput, feet: FootBodies, o: { tracks?: FootTracks; contact?: FootContactInput } = {}): Promise<FootComparison> {
  const contact = o.contact ?? {};
  const duration = world.time?.durationS ?? 1;
  const tracks = o.tracks ?? { L: standingTrack(duration), R: standingTrack(duration) };
  const intervals = plantedIntervals(classifyFeet(tracks, contact));
  const anchored = withFootAnchors(world, feet, intervals, contact);
  return { id: world.id ?? 'world', world: anchored, intervals, original: await row('original', world, feet, contact), anchored: await row('anchored', anchored, feet, contact) };
}

export interface FootCheck {
  id: string;
  name: string;
  status: 'pass' | 'fail' | 'not-applicable';
  measured: string;
  threshold: string;
}

/**
 * Checks of the feet against what the animation says they do (F01–F03), beside P02 and P10 and with their
 * thresholds. P10 compares every low, slow sample of a foot with the first one, which is right for a standing pose
 * and reads a whole stride as sliding for a foot that steps; F02 measures the same thing stance by stance.
 */
export function footChecks(world: PhysicsWorldInput, row: FootRunRow, feet: FootBodies, tracks: FootTracks, contact: FootContactInput = {}): FootCheck[] {
  const T = QC_THRESHOLDS;
  const mm = (m: number) => `${(m * 1000).toFixed(2)} mm`;
  const out: FootCheck[] = [];
  const rest = Math.max(...row.feet.map((f) => f.finalPenetrationM));
  const peak = Math.max(...row.feet.map((f) => f.maxPenetrationM));
  out.push({
    id: 'F01',
    name: 'sole under the ground',
    status: rest > T.restingPenetration ? 'fail' : 'pass',
    measured: `at the end ${mm(rest)}, deepest ${mm(peak)}`,
    threshold: `at rest ≤ ${mm(T.restingPenetration)} (P02)`,
  });
  const drift = Math.max(...row.feet.map((f) => f.maxDriftM));
  out.push({ id: 'F02', name: 'drift within a stance', status: drift > T.footSlide ? 'fail' : 'pass', measured: mm(drift), threshold: `≤ ${mm(T.footSlide)} (P10)` });
  // F03: where the animation has the foot off the ground, the simulated foot is with it
  const spec = FootContactSchema.parse(contact);
  const said = classifyFeet(tracks, contact);
  const got = footTracksFromResult(world, row.result, feet, contact);
  let off = 0,
    low = Infinity,
    n = 0;
  for (const f of ['L', 'R'] as const)
    for (let i = 0; i < said[f].length && i < got[f].length; i++) {
      const st = said[f][i].state;
      if (st !== 'lifting' && st !== 'walking' && st !== 'running') continue;
      // a foot that touches down is 'walking' until it has been still long enough: it has not left the ground
      if (tracks[f][i].heightM <= spec.detection.contactHeightM) continue;
      n++;
      off = Math.max(off, Math.hypot(got[f][i].position[0] - tracks[f][i].position[0], got[f][i].position[1] - tracks[f][i].position[1]));
      if (tracks[f][i].heightM > 0.02) low = Math.min(low, got[f][i].heightM);
    }
  if (!n) out.push({ id: 'F03', name: 'released foot follows the animation', status: 'not-applicable', measured: 'no foot leaves the ground', threshold: `≤ ${mm(T.footSlide)} from its track` });
  else
    out.push({
      id: 'F03',
      name: 'released foot follows the animation',
      status: off > T.footSlide || low <= 0 ? 'fail' : 'pass',
      measured: `${mm(off)} from its track; lowest while the animation has it above 2 cm: ${Number.isFinite(low) ? mm(low) : 'n/a'}`,
      threshold: `≤ ${mm(T.footSlide)} from its track and off the ground`,
    });
  return out;
}

/** Sole height and horizontal drift of each foot over time, original against anchored, as SVG plots. */
export function footPlots(world: PhysicsWorldInput, c: FootComparison, feet: FootBodies, limits: { penetrationM: number; slideM: number }): Record<string, string> {
  const out: Record<string, string> = {};
  const series = (r: FootRunRow, kind: 'height' | 'drift') =>
    (['L', 'R'] as const).map((f) => {
      const T = footTracksFromResult(world, r.result, feet)[f];
      const p0 = T[0]?.position ?? [0, 0];
      return { label: `${r.label} ${f}`, t: T.map((s) => s.t), y: T.map((s) => (kind === 'height' ? s.heightM * 1000 : Math.hypot(s.position[0] - p0[0], s.position[1] - p0[1]) * 1000)) };
    });
  out['feet-height.svg'] = linePlot(`${c.id}: lowest point of the sole above the ground`, [...series(c.original, 'height'), ...series(c.anchored, 'height')], {
    unit: 'mm',
    threshold: { value: -limits.penetrationM * 1000, label: `P02 limit ${(limits.penetrationM * 1000).toFixed(0)} mm` },
  });
  out['feet-drift.svg'] = linePlot(`${c.id}: horizontal drift of the sole from its first position`, [...series(c.original, 'drift'), ...series(c.anchored, 'drift')], {
    unit: 'mm',
    threshold: { value: limits.slideM * 1000, label: `P10 limit ${(limits.slideM * 1000).toFixed(0)} mm` },
  });
  return out;
}

const GROUND = {
  id: 'ground',
  motion: 'fixed' as const,
  position: [0, -0.5, 0] as [number, number, number],
  colliders: [{ shape: { type: 'box' as const, halfExtents: [20, 0.5, 20] as [number, number, number] }, material: 'concrete', layer: 'environment' as const }],
};

/**
 * Two light feet, each rigidly under a load of its own: the smallest world that shows why a standing character
 * sinks. The contact of the solver is a spring whose stiffness follows the mass of the body that touches, so a foot of
 * `footMassKg` that carries `loadKg` through a joint sinks by about (load + foot) / foot times what it would alone.
 */
export function loadedFeetWorld(o: { footMassKg?: number; loadKg?: number; durationS?: number; id?: string } = {}): PhysicsWorldInput {
  const foot = o.footMassKg ?? 0.9;
  const load = o.loadKg ?? 32;
  const half: [number, number, number] = [0.05, 0.04, 0.13];
  const x = (s: 'L' | 'R') => (s === 'L' ? 0.12 : -0.12);
  return {
    id: o.id ?? 'loaded-feet',
    time: { durationS: o.durationS ?? 2, sampleHz: 240 },
    bodies: [
      GROUND,
      ...(['L', 'R'] as const).flatMap((s) => [
        {
          id: `foot.${s}`,
          motion: 'dynamic' as const,
          position: [x(s), half[1], 0] as [number, number, number],
          massKg: foot,
          colliders: [{ shape: { type: 'box' as const, halfExtents: half }, material: 'rubber', layer: 'character' as const }],
        },
        {
          id: `load.${s}`,
          motion: 'dynamic' as const,
          position: [x(s), 2 * half[1] + 0.05, 0] as [number, number, number],
          massKg: load,
          colliders: [{ shape: { type: 'box' as const, halfExtents: [0.05, 0.05, 0.1] as [number, number, number] }, material: 'soft-tissue-contact', layer: 'character' as const, collidesWith: [] }],
        },
      ]),
    ],
    joints: (['L', 'R'] as const).map((s) => ({ id: `ankle.${s}`, type: 'fixed' as const, bodyA: `load.${s}`, bodyB: `foot.${s}`, anchor: [x(s), 2 * half[1], 0] as [number, number, number] })),
  };
}

export const LOADED_FEET: FootBodies = { L: 'foot.L', R: 'foot.R', ground: 'ground' };

/**
 * A step: the right foot stands; the left stands until `liftS`, is carried 5 cm up and `strideM` forward by the leg
 * (a body the animation moves) and is set down at `landS`. The anchors must let the left foot go when the animation
 * lifts it and take it again where it lands. `tracks` is what the animation says the feet do; `never` is the same
 * world's track with no release (the foot said to be planted throughout), to show what a missing release costs.
 */
export function footStepCase(o: { liftS?: number; landS?: number; durationS?: number; strideM?: number } = {}): { world: PhysicsWorldInput; tracks: FootTracks; never: FootTracks } {
  const lift = o.liftS ?? 1;
  const land = o.landS ?? 1.6;
  const duration = o.durationS ?? 2.6;
  const stride = o.strideM ?? 0.3;
  const half: [number, number, number] = [0.05, 0.04, 0.13];
  const legY = 2 * half[1] + 0.05;
  // the left leg's path: still, up and forward on a half sine, still
  const at = (t: number): [number, number, number] => {
    const u = Math.min(1, Math.max(0, (t - lift) / (land - lift)));
    return [0.12, legY + 0.05 * Math.sin(Math.PI * u), stride * (0.5 - 0.5 * Math.cos(Math.PI * u))];
  };
  const keys = Array.from({ length: Math.round(duration * 60) + 1 }, (_, i) => i / 60);
  const leg = (s: 'L' | 'R') => ({
    id: `leg.${s}`,
    motion: (s === 'L' ? 'kinematic' : 'fixed') as 'kinematic' | 'fixed',
    position: (s === 'L' ? at(0) : [-0.12, legY, 0]) as [number, number, number],
    ...(s === 'L' ? { path: keys.map((t) => ({ t, position: at(t), rotation: [0, 0, 0, 1] as [number, number, number, number] })) } : {}),
    colliders: [{ shape: { type: 'box' as const, halfExtents: [0.05, 0.05, 0.1] as [number, number, number] }, material: 'soft-tissue-contact', layer: 'character' as const, collidesWith: [] }],
  });
  const foot = (s: 'L' | 'R') => ({
    id: `foot.${s}`,
    motion: 'dynamic' as const,
    position: [s === 'L' ? 0.12 : -0.12, half[1], 0] as [number, number, number],
    massKg: 0.9,
    colliders: [{ shape: { type: 'box' as const, halfExtents: half }, material: 'rubber', layer: 'character' as const }],
  });
  const world: PhysicsWorldInput = {
    id: 'foot-step',
    time: { durationS: duration, sampleHz: 240 },
    bodies: [GROUND, leg('L'), leg('R'), foot('L'), foot('R')],
    joints: (['L', 'R'] as const).map((s) => ({
      id: `ankle.${s}`,
      type: 'fixed' as const,
      bodyA: `leg.${s}`,
      bodyB: `foot.${s}`,
      anchor: [s === 'L' ? 0.12 : -0.12, 2 * half[1], 0] as [number, number, number],
    })),
  };
  const still = standingTrack(duration);
  const left = still.map((s) => {
    const p = at(s.t);
    return { ...s, heightM: p[1] - legY, position: [p[0], p[2]] as [number, number], loadFraction: s.t >= lift && s.t < land ? 0 : 0.5 };
  });
  return {
    world,
    tracks: { L: left, R: still.map((s) => ({ ...s, position: [-0.12, 0] as [number, number] })) },
    never: { L: still.map((s) => ({ ...s, position: [0.12, 0] as [number, number] })), R: still },
  };
}
