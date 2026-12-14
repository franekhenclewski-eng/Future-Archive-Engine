/**
 * Shot QC inside production QC (Stage 1 decision D2, docs/SHOT_QC.md "Production QC").
 *
 * Every shot's rendered frames go through the shot QC detectors (src/engines/qc/shot-qc.ts) with the shot's context:
 * lighting intent, flash/fade windows, dense atmosphere, depth of field, the grade's own grain, the renderer, and the
 * effects the spec declares intentional (shot.qc.intentional, decision D6).
 *
 * Only hard failures block: a blank, corrupt or missing-texture frame makes the film not production-ready, and the
 * check says which shot, frame and detector. Anomalies and artistic findings are reported as a WARN that never
 * blocks; intentional findings are listed only. Blocking is switched on because criterion J (the owner's visual
 * review of the Stage 1 evidence) is recorded as accepted (docs/ACCEPTANCE_GATE.md); SHOT_QC_BLOCKING records that.
 */
import fs from 'node:fs';
import type { ProductionSpec } from '../core/schema.js';
import { loadRenderConfig } from '../core/config.js';
import { buildTimeline } from '../core/timeline.js';
import { resolveLook, lookPost } from '../core/look/index.js';
import { grade as houseGrade } from '../core/style.js';
import { QUALITY, isQualityName } from '../engines/render/index.js';
import { readFramesRgb } from '../lib/media/image.js';
import {
  analyseShot,
  gradeNoiseFloor,
  intentionalUniformWindows,
  type CheckResult,
  type DeclaredEffect,
  type Finding,
  type LightingIntent,
  type ShotQcContext,
  type ShotQcResult,
} from '../engines/qc/index.js';

/** Production QC blocks on shot-QC hard failures since criterion J was accepted (docs/ACCEPTANCE_GATE.md). */
export const SHOT_QC_BLOCKING = { enabled: true, since: '2026-12-06', gate: 'criterion J accepted (Stage 1 decision D2)' } as const;

/** Width of the frames shot QC analyses (the same default as the shot-qc CLI). */
export const SHOT_QC_WIDTH = 360;

/** The detectors' context for one shot; `from` = index of the first analysed frame in the shot's render. */
export function shotQcContext(spec: ProductionSpec, id: string, from: number, quality: string, analysis: { width: number; height: number }): ShotQcContext {
  const timeline = buildTimeline(spec);
  const idx = spec.shots.findIndex((s) => s.id === id);
  if (idx < 0) throw new Error(`shot QC: no shot ${id}`);
  const shot = spec.shots[idx];
  const ts = timeline.shots[idx];
  const fps = timeline.fps;
  const windows = intentionalUniformWindows(spec, timeline)
    .filter(([a, b]) => b >= ts.start && a <= ts.start + ts.renderFrames / fps)
    .map(([a, b]) => [Math.floor((a - ts.start) * fps) - from, Math.ceil((b - ts.start) * fps) - from] as [number, number]);
  const look = resolveLook(spec.look, shot.look, shot.environment?.template);
  const dense = ['smoke', 'steam'].includes(look?.atmosphere?.id ?? '');
  const dof = shot.camera.dof === 'on' || (shot.camera.dof === 'auto' && shot.camera.fStop !== undefined && shot.camera.fStop <= 4);
  // the grain the shot's grade adds on purpose (a look's grade, else the house grade) at the tier's render size
  const grainAmount = lookPost(look)?.params.grain ?? houseGrade.grain;
  const render = isQualityName(quality) ? QUALITY[quality] : analysis;
  const noiseFloor = gradeNoiseFloor(grainAmount, render, analysis);
  // the backend the shot asks for: its render.backend, else config/render.json backends.default (as cyclesCandidates
  // decides); a shot that fell back was drawn by Three.js (see the run's render-backends QC)
  const renderer = (shot.render?.backend ?? loadRenderConfig().backends.default) === 'cycles' ? 'cycles' : 'threejs';
  const declared: DeclaredEffect[] = (shot.qc?.intentional ?? []).map((d) => ({
    effect: d.effect,
    reason: d.reason,
    checks: d.checks,
    ...(d.at ? { frames: [Math.floor(d.at[0] * fps) - from, Math.ceil(d.at[1] * fps) - from] as [number, number] } : {}),
    ...(d.region ? { region: d.region } : {}),
  }));
  return {
    intent: shot.lighting?.intent as LightingIntent | undefined,
    intentional: windows,
    denseAtmosphere: dense,
    dof,
    noiseFloor,
    renderer,
    ...(declared.length ? { declared } : {}),
  };
}

const where = (shot: string, f: Finding) => `${shot} f${f.frame}${f.lastFrame !== undefined ? `–${f.lastFrame}` : ''} ${f.check}`;

/**
 * The production QC check from per-shot results. Pure (tests): FAIL never; a hard failure is a WARN that blocks
 * production readiness, naming every shot, frame and detector; anomalies/artistic findings are a WARN that does not
 * block; otherwise PASS.
 */
export function shotQcCheck(results: Record<string, ShotQcResult>, blocking: { enabled: boolean } = SHOT_QC_BLOCKING): CheckResult {
  const all = Object.entries(results).flatMap(([s, r]) => r.findings.map((f) => ({ s, f })));
  const hard = all.filter((x) => x.f.class === 'hard-failure');
  const soft = all.filter((x) => x.f.class === 'anomaly' || x.f.class === 'artistic');
  const declared = all.filter((x) => x.f.declared);
  const data = {
    shots: Object.fromEntries(Object.entries(results).map(([s, r]) => [s, r.counts])),
    hardFailures: hard.map((x) => ({ shot: x.s, frame: x.f.frame, check: x.f.check, explanation: x.f.explanation })),
    declared: declared.map((x) => ({ shot: x.s, frame: x.f.frame, check: x.f.check, effect: x.f.declared!.effect })),
    blocking: blocking.enabled,
  };
  const title = 'Shot QC: no broken frames';
  if (hard.length)
    return {
      id: 'shot-qc',
      title,
      status: 'warn',
      blocksProduction: blocking.enabled,
      detail: `hard failure${hard.length > 1 ? 's' : ''} (${blocking.enabled ? 'blocks production readiness' : 'blocking off'}): ${hard
        .slice(0, 8)
        .map((x) => `${where(x.s, x.f)}: ${x.f.explanation}`)
        .join('; ')}${hard.length > 8 ? `; … ${hard.length - 8} more` : ''}`,
      data,
    };
  if (soft.length)
    return {
      id: 'shot-qc',
      title,
      status: 'warn',
      detail: `no hard failure; ${soft.length} anomal${soft.length > 1 ? 'ies' : 'y'}/artistic finding(s) for review (never blocking): ${soft
        .slice(0, 6)
        .map((x) => `${where(x.s, x.f)} (${x.f.class})`)
        .join(', ')}${soft.length > 6 ? ', …' : ''}`,
      data,
    };
  return {
    id: 'shot-qc',
    title,
    status: 'pass',
    detail: `${Object.keys(results).length} shots: no hard failure, no anomaly${declared.length ? `; ${declared.length} declared intentional finding(s)` : ''}`,
    data,
  };
}

/** Run shot QC on every rendered shot of a production run (frames decoded at SHOT_QC_WIDTH). */
export async function runShotQc(spec: ProductionSpec, shotFiles: string[], quality: string): Promise<Record<string, ShotQcResult>> {
  const width = SHOT_QC_WIDTH;
  const height = Math.round((width * spec.format.height) / spec.format.width / 2) * 2;
  const out: Record<string, ShotQcResult> = {};
  for (const [i, shot] of spec.shots.entries()) {
    const file = shotFiles[i];
    if (!file || !fs.existsSync(file)) continue;
    const frames = await readFramesRgb(file, { width, height });
    out[shot.id] = analyseShot(frames, shotQcContext(spec, shot.id, 0, quality, { width, height }));
  }
  return out;
}
