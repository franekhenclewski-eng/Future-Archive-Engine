/**
 * The dependency checks before rendering (src/pipeline/preflight.ts; docs/production/adr/ADR-038-preflight.md):
 * spec, policy, tools, renderers, characters, audio, output, disk, memory and protection, scoped to the stages the run
 * reaches. The full report goes to output/<id>/runs/<runId>/preflight.json and its summary (with the SHA-256 of the
 * file's bytes) into the run's history entry; any error stops the run here, before the first frame, with every error
 * and its remedy in one message.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { PreflightOutcome, RunContext } from '../run-context.js';
import { writeRunFile } from '../journal.js';
import { PermanentError } from '../cache.js';
import { blockingMessage, defaultProbes, preflight, type PreflightProbes, type PreflightReport } from '../preflight.js';

export async function preflightStage(ctx: RunContext, probes: PreflightProbes = defaultProbes, env: NodeJS.ProcessEnv = process.env): Promise<PreflightReport> {
  const { opts } = ctx;
  const report = await preflight(
    ctx.spec,
    {
      quality: opts.quality,
      projectId: ctx.projectId,
      stopAfter: opts.stopAfter,
      only: opts.only,
      workers: opts.workers,
      narration: opts.narration,
      frames: opts.frames,
      frameRange: opts.frameRange,
      audio: opts.audio,
      ...(ctx.decision ? { scriptApproved: ctx.decision.scriptApproved } : {}),
    },
    env,
    probes,
  );
  const file = writeRunFile(ctx, 'preflight.json', report);
  // the hash of the bytes on disk, so the history entry names exactly the file that was written
  const reportSha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  ctx.entry.preflight = { ok: !report.blocking, errors: report.counts.error, warnings: report.counts.warn, reportSha256 };
  ctx.preflight = report;
  for (const c of report.checks.filter((x) => x.severity === 'warn')) ctx.log.warn(`preflight ${c.id}${c.subject ? ` ${c.subject}` : ''}: ${c.detail}`, c.remedy ? { remedy: c.remedy } : undefined);
  if (report.blocking) {
    ctx.log.error('preflight: the run cannot start', { report: file, errors: report.counts.error });
    throw new PermanentError(blockingMessage(report));
  }
  return report;
}

/** The detail the stage records: what it found ("no checks yet" for an empty outcome, as before the checks existed). */
export function preflightDetail(outcome: PreflightOutcome): string | undefined {
  if (!outcome.checks.length) return 'no checks yet';
  const n = (s: 'error' | 'warn' | 'info') => outcome.checks.filter((c) => c.severity === s).length;
  return `${outcome.checks.length} checks: ${n('error')} error(s), ${n('warn')} warning(s)`;
}
