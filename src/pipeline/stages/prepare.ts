/**
 * The stages before rendering: validate the spec, the script-approval gate, the render runtime, the framing preflight.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from '../../core/logger.js';
import { projectDir } from '../../core/paths.js';
import type { ProductionSpec } from '../../core/schema.js';
import { loadSeriesConfig } from '../../core/config.js';
import { hasFfmpeg } from '../../lib/media/ffmpeg.js';
import { renderScript } from '../../engines/story/index.js';
import { ensureRuntimeBuilt } from '../../engines/render/host/index.js';
import { assertEnginesCompatible } from '../engines.js';
import { decideRun } from '../policy.js';
import { framingPreflight } from '../framing.js';
import { PermanentError } from '../cache.js';
import { canStopAfter } from '../lifecycle.js';
import { specIssues } from '../spec-issues.js';
import { approve, loadRecord, scriptHash } from '../production.js';
import { assertFrameOptionsAvailable } from '../shot-render.js';
import { assertAudioOptionsAvailable } from './audio.js';
import type { RunContext, RunDecision, RunOptions } from '../run-context.js';

/**
 * Refuse a shot selection (`only`: --shot) on a run that goes on past the render stage: the shots it does not render
 * are left as they are, so no film can be made from it.
 */
export function assertShotSelectionStops(opts: Pick<RunOptions, 'only' | 'stopAfter'>): void {
  if (opts.only && !(opts.stopAfter && canStopAfter(opts.stopAfter))) throw new PermanentError('--shot renders only some shots; it must stop after the render stage');
}

/** Log everything `fae validate` says about the spec (spec-issues.ts); an error stops the run. */
export function checkSpec(spec: ProductionSpec, log: Logger): void {
  const issues = specIssues(spec);
  for (const i of issues) (i.severity === 'error' ? log.error : log.warn).call(log, `story: ${i.message}`, { shot: i.shot });
  const errors = issues.filter((i) => i.severity === 'error').length;
  if (errors) throw new Error(`${errors} story validation error(s)`);
}

/**
 * Run options this pipeline can honour, ffmpeg present, engines compatible, the spec valid; writes
 * projects/<id>/script.md.
 */
export async function validateStage(ctx: RunContext): Promise<void> {
  const { spec, log } = ctx;
  // an option the pipeline cannot honour yet is refused before any work, not after the render: the guards live in the
  // stages that will honour them (shot-render.ts, stages/audio.ts), which relax them there
  assertFrameOptionsAvailable(ctx.opts);
  assertAudioOptionsAvailable(ctx.opts);
  // so is a shot selection that does not stop by the render stage (the runner refuses it again after that stage)
  assertShotSelectionStops(ctx.opts);
  if (!(await hasFfmpeg())) throw new Error('ffmpeg/ffprobe not found on PATH (see docs/TECH_STACK.md)');
  assertEnginesCompatible();
  checkSpec(spec, log);
  fs.writeFileSync(path.join(projectDir(ctx.projectId), 'script.md'), renderScript(spec));
}

/**
 * The script-approval gate: records an approval given with --yes, then lets the narration policy decide whether this
 * run may go on (final quality needs an approved script and a production voice). Sets the decision and the spec the
 * soundtrack is built from.
 */
export async function scriptApprovalStage(ctx: RunContext): Promise<RunDecision> {
  const { spec, opts, log, projectId, entry } = ctx;
  const h = scriptHash(spec);
  if (opts.approveScript) await approve(projectId, 'script', h, opts.approveScript.by, 'approved via CLI --yes');
  const approved = loadRecord(projectId).approvals.script?.hash === h;
  const d = decideRun({ quality: opts.quality, scriptApproved: approved, specProvider: spec.voice.provider, override: opts.narration, narration: loadSeriesConfig().narration });
  if (!d.allowed) throw new PermanentError(`${d.reason} — spec hash ${h}, script: projects/${projectId}/script.md`);
  for (const w of d.warnings) log.warn(w);
  entry.scriptApproved = approved;
  entry.specHash = h;
  const decision = { ...d, scriptApproved: approved };
  ctx.decision = decision;
  ctx.audioSpec = d.override ? { ...spec, voice: { ...spec.voice, provider: d.provider } } : spec;
  return decision;
}

/** The render runtime bundle, built when its sources changed. Returns its hash (part of every shot key). */
export async function runtimeStage(ctx: RunContext): Promise<string> {
  const hash = await ensureRuntimeBuilt(ctx.log);
  ctx.runtimeHash = hash;
  return hash;
}

/** Where each character lands in each shot, without rendering. Blocking issues stop a final run only. */
export async function framingStage(ctx: RunContext): Promise<void> {
  const { spec, opts, log, projectId } = ctx;
  const fr = await framingPreflight(spec, { log: log.child('framing') });
  const blocking = fr.issues.filter((i) => i.blocking);
  if (blocking.length && opts.quality === 'final')
    throw new PermanentError(`framing preflight: ${blocking.map((i) => `${i.shot} ${i.kind}: ${i.detail}`).join('; ')} — fix the spec before a final render (npm run fae -- framing ${projectId})`);
  if (blocking.length) log.warn(`framing preflight found ${blocking.length} blocking issue(s) — continuing because this is a ${opts.quality} run; QC will block readiness`);
}
