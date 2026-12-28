/**
 * Technical quality control of the film: every check (engines/qc), the backend checks, shot QC on every shot's frames
 * and the render logs, summarised into the verdict and the production readiness. The verdict is the run's QC evidence.
 * A film made with `--audio none` is checked as one: no audio stream expected, every check of the sound not applicable
 * (blocking), no waveform preview, and the absence stated in the report's context.
 *
 * The run's downgrades (render-config.ts downgradesOf: what it used that is not what was asked for) are checked too
 * (`downgrades`: pass when the tier is the only one; docs/production/adr/ADR-042-quality-downgrades-metadata.md), and
 * the film's opted-in `fae_*` tags are expected as the compose stage embedded them.
 *
 * `foot-contact` reads what the render measured of every shot with characters (ShotState.footContact): over a limit of
 * docs/FOOT_CONTACT.md, or not measured, is a fail.
 *
 * The run's characters (src/pipeline/character-qc.ts): `character-contract` (the render stage's preparation record),
 * `continuity` (one identity per cast member over the run, with the models the render stage passed to the runtime) and,
 * only with FAE_CHARACTER_DETAIL=validation, `character-detail-plan` (the plan is added to the run's characters.json).
 * Each is `pass` or, on a refused record or a violated invariant, `fail`; never `warn`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { critiqueSpec } from '../../engines/story/index.js';
import { footContactCheck, runChecks, makePreviews, summarize, writeReport, type QcReport } from '../../engines/qc/index.js';
import { backendChecks } from '../backends.js';
import { runShotQc, shotQcCheck } from '../shot-qc.js';
import { needs, type RunContext } from '../run-context.js';
import { noteDowngrades } from '../render-config.js';
import { NO_AUDIO_REASON, silentRun } from './audio.js';
import { characterChecks } from '../character-qc.js';
import { writeRunFile } from '../journal.js';

export async function qcStage(ctx: RunContext): Promise<QcReport> {
  const { spec, timeline, opts, dirs, log, logFile, state, entry } = ctx;
  const finalFile = needs(ctx.finalFile, 'the film');
  const shotFiles = needs(ctx.shotFiles, 'the shot files');
  const subs = needs(ctx.subs, 'the captions');
  const decision = needs(ctx.decision, 'the run decision');
  const qShots = state.shots[opts.quality];
  // the film's soundtrack: the mix (its cue sheet), or none (`--audio none`: no cues, the absence and its reason)
  const audio = silentRun(opts) ? { present: false, reason: entry.audio?.reason ?? NO_AUDIO_REASON } : undefined;
  const cueSheet = audio ? { duration: timeline.duration, lines: [], cues: [] } : JSON.parse(fs.readFileSync(path.join(dirs.audio, 'cues.json'), 'utf8'));
  // the downgrades as the film was made (a run without a resolved configuration, a stage run on its own, has none to check)
  const downgrades = ctx.renderConfig ? noteDowngrades(ctx) : undefined;
  const tags = ctx.composed?.tags;
  const checks = await runChecks({
    spec,
    timeline,
    finalFile,
    shotFiles,
    layout: subs.boxes,
    cueSheet,
    logFiles: [logFile],
    shotStates: qShots,
    critique: critiqueSpec(spec),
    preset: opts.quality === 'final' ? 'delivery-h264@1.0.0' : 'review-h264@1.0.0',
    ...(audio ? { audio } : {}),
    ...(tags ? { tags } : {}),
    ...(downgrades ? { downgrades: { quality: opts.quality, list: downgrades } } : {}),
  });
  const shotErrors = spec.shots.filter((s) => (qShots[s.id]?.errors ?? 0) > 0).map((s) => s.id);
  checks.push(...backendChecks(spec, qShots));
  // the feet of every shot with characters, whichever backend drew it (a reused shot's state keeps its measurement)
  checks.push(footContactCheck(spec, qShots));
  // the run's characters: the render stage's preparation record, continuity across the shots with the models the render
  // stage passed to the runtime (never prepared again here), and in validation mode the character plan
  const characters = needs(ctx.characters, 'the character preparation');
  const chars = await characterChecks({ spec, projectId: ctx.projectId, quality: opts.quality, characters, shots: qShots, qcDir: dirs.qc, base: dirs.base, runtime: ctx.runtimeHash });
  ctx.continuity = chars.continuity;
  checks.push(...chars.checks);
  if (chars.detail && !('error' in chars.detail))
    try {
      writeRunFile(ctx, 'characters.json', { ...characters.record, detail: chars.detail });
    } catch (e) {
      log.warn('could not write the run journal (it is evidence only; QC goes on)', { file: 'characters.json', error: (e as Error).message.slice(0, 300) });
    }
  // shot QC on every shot's frames, judged by the backend that drew each (its shot state): only hard failures block
  // (pipeline/shot-qc.ts)
  checks.push(shotQcCheck(await runShotQc(spec, shotFiles, opts.quality, qShots)));
  if (shotErrors.length) checks.push({ id: 'shot-logs', title: 'No runtime errors while rendering shots', status: 'fail', detail: `errors during: ${shotErrors.join(', ')}` });
  else checks.push({ id: 'shot-logs', title: 'No runtime errors while rendering shots', status: 'pass', detail: `${spec.shots.length} shot render logs clean` });
  const previews = await makePreviews(finalFile, timeline, dirs.qc, { audio: !audio });
  const rep = summarize(spec, finalFile, checks, previews, {
    quality: opts.quality,
    scriptApproved: decision.scriptApproved,
    narrationProvider: audio ? 'none' : decision.provider,
    narrationOverride: decision.override,
    ...(audio ? { audio } : {}),
  });
  writeReport(rep, dirs.qc);
  for (const c of checks) (c.status === 'fail' ? log.error : c.status === 'warn' ? log.warn : log.info).call(log, `QC ${c.status.toUpperCase()} ${c.title}: ${c.detail}`);
  // the QC verdict is evidence the run must have before it may end succeeded or awaiting approval (evidence.ts)
  entry.evidence = { ...entry.evidence, qc: rep.status };
  ctx.report = rep;
  return rep;
}
