/**
 * Character vertical slice: a generated body (character engine output: body.glb + report.json) becomes physical
 * proxies, a static balance check and two simulated ragdolls (passive collapse, pose holding), each checked by the
 * physical QC. Read-only on the character output; nothing here changes a character or a production.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseWorld, type SimulationResult } from './contracts.js';
import { buildProxies, ragdollWorld, sampleCom, type BodyMeasurements, type CharacterProxies } from './character.js';
import { physicalQc, qcSummary, type QcCheck } from './qc.js';
import { readBodySkeleton } from './skeleton.js';
import { simulate } from './simulate.js';
import type { Vec3 } from './units.js';

export interface RagdollReport {
  worldId: string;
  fingerprint: string;
  stateHash: string;
  qc: QcCheck[];
  summary: ReturnType<typeof qcSummary>;
  /** whole-body COM height at the start and the end, m */
  comHeight: { start: number; end: number };
  /** horizontal COM travel, m */
  comTravel: number;
  wallMs: number;
  msPerStep: number;
  warnings: string[];
}

export interface CharacterPhysicsReport {
  schema: 'fae.physics.character-run/1';
  id: string;
  bodyDir: string;
  massKg: number;
  meshVolumeM3: number;
  gender: number;
  segments: Array<{ id: string; massKg: number; proxy: string }>;
  com: Vec3;
  balanceMargin: number;
  footClearance: { L: number; R: number };
  supportAreaM2: number;
  staticQc: QcCheck[];
  passive: RagdollReport;
  hold: RagdollReport;
}

const polygonArea = (p: Array<[number, number]>) => Math.abs(p.reduce((s, a, i) => s + a[0] * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * a[1], 0)) / 2;

/** body.glb + report.json of one generated character */
export function loadCharacter(bodyDir: string): { proxies: CharacterProxies; skeleton: ReturnType<typeof readBodySkeleton>; gender: number } {
  const report = JSON.parse(fs.readFileSync(path.join(bodyDir, 'report.json'), 'utf8'));
  const m = report.result?.measurements as BodyMeasurements | undefined;
  if (!m?.girths) throw new Error(`${bodyDir}/report.json has no result.measurements.girths (character engine body report expected)`);
  const gender = Number(report.request?.macro?.gender ?? 0.5);
  const skeleton = readBodySkeleton('body.glb', new Uint8Array(fs.readFileSync(path.join(bodyDir, 'body.glb'))));
  const proxies = buildProxies({ id: String(report.id ?? path.basename(bodyDir)), skeleton, measurements: m, gender });
  return { proxies, skeleton, gender };
}

async function runRagdoll(p: CharacterProxies, s: ReturnType<typeof readBodySkeleton>, hold: boolean): Promise<{ report: RagdollReport; result: SimulationResult }> {
  const spec = parseWorld(ragdollWorld(p, s, { holdPose: hold, durationS: hold ? 4 : 5 }));
  const result = await simulate(spec);
  const origin = Object.fromEntries(spec.bodies.map((b) => [b.id, b.position as Vec3]));
  const com0 = sampleCom(p, result.samples[0].bodies, origin);
  const com1 = sampleCom(p, result.samples.at(-1)!.bodies, origin);
  const qc = physicalQc(spec, result, {
    feet: hold ? ['foot.L', 'foot.R'] : undefined,
    expectRest: hold ? undefined : p.segments.map((x) => x.id),
  });
  return {
    result,
    report: {
      worldId: spec.id,
      fingerprint: result.fingerprint,
      stateHash: result.stateHash,
      qc,
      summary: qcSummary(qc),
      comHeight: { start: com0[1], end: com1[1] },
      comTravel: Math.hypot(com1[0] - com0[0], com1[2] - com0[2]),
      wallMs: result.perf.wallMs,
      msPerStep: result.perf.msPerStep,
      warnings: result.warnings,
    },
  };
}

export async function characterPhysicsRun(bodyDir: string): Promise<{ report: CharacterPhysicsReport; passive: SimulationResult; hold: SimulationResult }> {
  const { proxies: p, skeleton, gender } = loadCharacter(bodyDir);
  // static checks on the neutral pose: P09 balance (the support polygon and the COM projection)
  const spec = parseWorld(ragdollWorld(p, skeleton, { durationS: 0.1 }));
  const staticQc = physicalQc(spec, await simulate(spec), { balanceMargin: p.balanceMargin }).filter((c) => c.id === 'P09' || c.id === 'P14');
  const passive = await runRagdoll(p, skeleton, false);
  const hold = await runRagdoll(p, skeleton, true);
  return {
    passive: passive.result,
    hold: hold.result,
    report: {
      schema: 'fae.physics.character-run/1',
      id: p.id,
      bodyDir,
      massKg: p.totalMassKg,
      meshVolumeM3: skeleton.meshVolume ?? NaN,
      gender,
      segments: p.segments.map((x) => ({ id: x.id, massKg: Number(x.massKg.toFixed(3)), proxy: x.proxy.type })),
      com: p.com,
      balanceMargin: p.balanceMargin,
      footClearance: p.footClearance,
      supportAreaM2: polygonArea(p.support),
      staticQc,
      passive: passive.report,
      hold: hold.report,
    },
  };
}
