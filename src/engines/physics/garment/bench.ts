/**
 * Benchmarks of the garment engine (docs/physics/benchmarks/README.md): the cost and the result of the fit on
 * dressed characters, per case. Every number is measured in the run that reports it; nothing is carried over.
 *
 * Per case: wall time per pose (mean, median, 95th percentile), particles, contacts, relaxation sweeps and
 * correction rounds, peak memory of the process, the cache hit rate of a second identical run, repeatability (every
 * pose solved twice) and the garment QC.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DressedPoses } from './dressed.js';
import type { EquipmentAttachmentInput } from './contracts.js';
import { dressedParts } from './equipment.js';
import { garmentQcSummary } from './qc.js';
import { runDressed, type GarmentRun, type GarmentRunOptions } from './run.js';

export interface BenchInput {
  d: DressedPoses;
  /** attachment overrides per part id */
  parts?: Record<string, Partial<EquipmentAttachmentInput>>;
  poses?: string[];
  options?: Partial<GarmentRunOptions>;
}

export interface BenchCase {
  id: string;
  title: string;
  inputs: BenchInput[];
  /** the poses are the frames of one motion: they are run as such, and the change of the result from frame to frame is measured against that of the input */
  sequence?: boolean;
}

export interface BenchReport {
  id: string;
  title: string;
  characters: string[];
  garments: number;
  layersInOrder: string[][];
  equipmentParts: number;
  poses: number;
  particles: { mean: number; max: number };
  contacts: { mean: number; max: number };
  sweeps: { mean: number; max: number };
  rounds: { mean: number; max: number };
  ms: { mean: number; median: number; p95: number; max: number; total: number };
  memory: { peakRssMB: number; peakHeapMB: number };
  cache: { firstRunHits: number; secondRunHits: number; hitRate: number; meanHitMs: number };
  stability: { converged: number; settled: number; repeatable: number; nonFinite: number; of: number };
  qc: { pass: number; fail: number; experimental: number; notMeasured: number; notApplicable: number; failed: string[] };
  /** largest change of a particle between consecutive frames beyond the change of its input, m (sequences only): lengths alone, so a jump against or across the motion is not all in it */
  popM?: number;
  /** largest step of a particle from its input, in any direction: how much where it is against its input changes between consecutive frames, m (sequences only) */
  stepM?: number;
  /**
   * How often a particle goes there and back: two such steps in a row against each other, both over 2 mm, and the largest
   * shorter one of any two, m (sequences only). A slide over many frames has none.
   */
  back?: { count: number; maxM: number };
}

const stat = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const at = (q: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))] : 0);
  const sum = s.reduce((a, b) => a + b, 0);
  return { mean: s.length ? sum / s.length : 0, median: at(0.5), p95: at(0.95), max: s.length ? s[s.length - 1] : 0, total: sum };
};
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Run one case: every input twice (first to measure, second to measure the cache) in a directory of its own. */
export function runBenchCase(c: BenchCase, root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-garment-bench-'))): { report: BenchReport; runs: GarmentRun[] } {
  const ms: number[] = [];
  const particles: number[] = [];
  const contacts: number[] = [];
  const sweeps: number[] = [];
  const rounds: number[] = [];
  const hitMs: number[] = [];
  const qc = { pass: 0, fail: 0, experimental: 0, notMeasured: 0, notApplicable: 0, failed: [] as string[] };
  const stability = { converged: 0, settled: 0, repeatable: 0, nonFinite: 0, of: 0 };
  let peakRss = 0,
    peakHeap = 0,
    firstHits = 0,
    secondHits = 0,
    poses = 0,
    equipment = 0,
    garments = 0,
    pop = 0,
    step = 0;
  const back = { count: 0, maxM: 0 };
  const runs: GarmentRun[] = [];
  const layers: string[][] = [];
  for (const input of c.inputs) {
    const parts = dressedParts(input.d, input.parts ?? {});
    const o: GarmentRunOptions = {
      mode: { requested: 'validation' },
      root,
      repeat: true,
      parts,
      cache: true,
      ...(c.sequence ? { sequence: true } : {}),
      ...(input.poses ? { poses: input.poses } : {}),
      ...(input.options ?? {}),
    };
    const first = runDressed(input.d, o);
    if (!first) throw new Error(`benchmark ${c.id}: the run was refused`);
    runs.push(first);
    equipment += parts.length;
    garments += Object.keys(input.d.items).length;
    layers.push(first.system.layerOrder);
    let prev: { result: Record<string, number[]>; input: Record<string, number[]>; steps: Record<string, number[]> } | null = null;
    for (const p of first.poses) {
      poses++;
      if (p.reused) firstHits++;
      ms.push(p.ms);
      const s = p.result.stats;
      particles.push(s.particles);
      contacts.push(s.contacts);
      sweeps.push(s.sweeps);
      rounds.push(Math.max(0, ...Object.values(s.garments).map((g) => g.rounds)));
      stability.of++;
      if (Object.values(s.garments).every((g) => g.converged)) stability.converged++;
      if (Object.values(s.garments).every((g) => g.settled)) stability.settled++;
      const byId = new Map(p.result.qc.map((q) => [q.id, q]));
      if (byId.get('G13')?.status === 'pass') stability.repeatable++;
      if (byId.get('G01')?.status !== 'pass') stability.nonFinite++;
      const q = garmentQcSummary(p.result.qc);
      qc.pass += q.pass;
      qc.fail += q.fail;
      qc.experimental += q.experimental;
      qc.notMeasured += q['not-measured'];
      qc.notApplicable += q['not-applicable'];
      for (const id of q.failed) qc.failed.push(`${first.character}/${p.result.pose}/${id}`);
      const m = process.memoryUsage();
      peakRss = Math.max(peakRss, m.rss);
      peakHeap = Math.max(peakHeap, m.heapUsed);
      if (c.sequence) {
        const result = Object.fromEntries(Object.entries(p.result.garments).map(([id, g]) => [id, g.positions]));
        const given = Object.fromEntries(Object.keys(result).map((id) => [id, input.d.items[id].positions[p.result.pose]]));
        const steps: Record<string, number[]> = {};
        if (prev)
          for (const id of Object.keys(result)) {
            const A = prev.result[id],
              B = result[id],
              a = prev.input[id],
              b = given[id];
            const s = (steps[id] = B.map((x, k) => x - A[k] - (b[k] - a[k])));
            const t = prev.steps[id];
            for (let i = 0; i < B.length; i += 3) {
              const moved = Math.hypot(B[i] - A[i], B[i + 1] - A[i + 1], B[i + 2] - A[i + 2]);
              const asked = Math.hypot(b[i] - a[i], b[i + 1] - a[i + 1], b[i + 2] - a[i + 2]);
              if (moved - asked > pop) pop = moved - asked;
              const long = Math.hypot(s[i], s[i + 1], s[i + 2]);
              step = Math.max(step, long);
              if (!t) continue;
              const before = Math.hypot(t[i], t[i + 1], t[i + 2]);
              if (s[i] * t[i] + s[i + 1] * t[i + 1] + s[i + 2] * t[i + 2] >= -0.5 * long * before) continue;
              back.maxM = Math.max(back.maxM, Math.min(long, before));
              if (Math.min(long, before) > 0.002) back.count++;
            }
          }
        prev = { result, input: given, steps };
      }
    }
    const second = runDressed(input.d, { ...o, repeat: false });
    for (const p of second?.poses ?? []) {
      if (p.reused) {
        secondHits++;
        hitMs.push(p.ms);
      }
    }
  }
  const t = stat(ms);
  const report: BenchReport = {
    id: c.id,
    title: c.title,
    characters: runs.map((r) => r.character),
    garments,
    layersInOrder: layers,
    equipmentParts: equipment,
    poses,
    particles: { mean: Math.round(stat(particles).mean), max: stat(particles).max },
    contacts: { mean: Math.round(stat(contacts).mean), max: stat(contacts).max },
    sweeps: { mean: Math.round(stat(sweeps).mean), max: stat(sweeps).max },
    rounds: { mean: r1(stat(rounds).mean), max: stat(rounds).max },
    ms: { mean: Math.round(t.mean), median: Math.round(t.median), p95: Math.round(t.p95), max: Math.round(t.max), total: Math.round(t.total) },
    memory: { peakRssMB: Math.round(peakRss / 1048576), peakHeapMB: Math.round(peakHeap / 1048576) },
    cache: { firstRunHits: firstHits, secondRunHits: secondHits, hitRate: poses ? secondHits / poses : 0, meanHitMs: r1(stat(hitMs).mean) },
    stability,
    qc,
    ...(c.sequence ? { popM: pop, stepM: step, back } : {}),
  };
  return { report, runs };
}
