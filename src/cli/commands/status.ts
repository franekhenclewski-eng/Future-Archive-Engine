import fs from 'node:fs';
import path from 'node:path';
import { outDir } from '../../core/paths.js';
import { readCatalogue, type CatalogueFile } from '../../pipeline/catalogue.js';
import { dirLockHolder, type DirLockOwner } from '../../pipeline/dir-lock.js';
import { listDrafts } from '../../pipeline/draft-history.js';
import { runDir } from '../../pipeline/journal.js';
import { RESUMABLE_STATUSES, productionPhase, runOfLock, unreadableLockNote, type ProductionPhase } from '../../pipeline/lifecycle.js';
import { loadRecord, loadSpec, markInterruptedRuns, scriptHash, type ProductionRecord } from '../../pipeline/production.js';
import type { CliCommand } from '../command.js';

/** The production's catalogue, or undefined when it has none or it cannot be read (a damaged file is reported, not fatal). */
export function readCatalogueOrNone(id: string): CatalogueFile | undefined {
  try {
    return readCatalogue(id);
  } catch (e) {
    console.warn(`catalogue: ${(e as Error).message}`);
    return undefined;
  }
}

/** What a run in progress reports about itself: output/<id>/runs/<runId>/progress.json (undefined: none yet). */
export function readProgress(id: string, runId: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(runDir(id, runId), 'progress.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

const age = (ms: number) =>
  ms < 0 ? 'in the future (clocks differ)' : ms < 90_000 ? `${Math.round(ms / 1000)} s ago` : ms < 90 * 60_000 ? `${Math.round(ms / 60_000)} min ago` : `${Math.round(ms / 3_600_000)} h ago`;

/**
 * The lines `fae status` prints about the phase and, for a run in progress, its progress: the stage, the heartbeat's
 * age and host (display only: the heartbeat compares clocks of possibly different hosts, so nothing decides by it), and
 * the job and frame counts a scheduler adds. A run lock that is there but cannot be read (`holder` null) is said so: the
 * phase is in-production because a run may be in progress, and which run that is cannot be told.
 */
export function phaseLines(phase: ProductionPhase, record: ProductionRecord, holder: DirLockOwner | null | undefined, progress: Record<string, unknown> | undefined, now = Date.now()): string[] {
  const lines = [`phase:           ${phase}${record.retired ? ` (by ${record.retired.by}, ${record.retired.at}${record.retired.note ? `: ${record.retired.note}` : ''})` : ''}`];
  // only a run that ended unfinished can be resumed: not a latest run still recorded running (phase interrupted, but
  // from before runs kept their process, so whether it ended cannot be checked)
  const latest = record.history.at(-1);
  if (latest && RESUMABLE_STATUSES.includes(latest.status) && (phase === 'interrupted' || phase === 'failed' || phase === 'cancelled'))
    lines.push(`  next:          npm run fae -- resume ${record.project} (a new run with the options of the last one)`);
  if (phase === 'in-production' && holder === null) lines.push(`  run:           (not known) ${unreadableLockNote(record.project)}`);
  if (phase !== 'in-production' || !holder) return lines;
  const run = runOfLock(record, holder);
  lines.push(`  run:           ${run ? run.runId : '(not recorded yet)'} — pid ${holder.pid}${holder.role ? ` (${holder.role})` : ''}, since ${holder.since}`);
  if (!progress) return lines;
  const beat = typeof progress.heartbeatAt === 'string' ? Date.parse(progress.heartbeatAt) : NaN;
  lines.push(`  stage:         ${typeof progress.stage === 'string' ? progress.stage : '-'}`);
  if (Number.isFinite(beat)) lines.push(`  heartbeat:     ${age(now - beat)}${typeof progress.host === 'string' ? ` on host ${progress.host}` : ''}`);
  const jobs = progress.jobs as Record<string, number> | undefined;
  if (jobs && typeof jobs === 'object')
    lines.push(
      `  jobs:          ${Object.entries(jobs)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ')}`,
    );
  const frames = progress.frames as Record<string, number> | undefined;
  if (frames && typeof frames === 'object')
    lines.push(
      `  frames:        ${Object.entries(frames)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ')}`,
    );
  if (typeof progress.etaSec === 'number') lines.push(`  eta:           ${Math.round(progress.etaSec / 60)} min${typeof progress.etaBasis === 'string' ? ` (${progress.etaBasis})` : ''}`);
  return lines;
}

export const command: CliCommand = {
  name: 'status',
  section: 'Production',
  usage: `  status <id>                                           phase, approvals, cached shots, last runs; for a run in
                                                        progress its stage and heartbeat`,
  async run(args) {
    const id = args.positional[0];
    const spec = loadSpec(id);
    const rec = loadRecord(id);
    const h = scriptHash(spec);
    console.log(`${spec.id} — ARCHIVE ${String(spec.archiveNumber).padStart(3, '0')} — ${spec.title}`);
    // a run whose process is gone is reported interrupted (recorded so by the next run); one from before run locks
    // cannot be checked: running?
    const holder = dirLockHolder(outDir(id).base);
    markInterruptedRuns(rec, holder);
    const phase = productionPhase(rec, spec, holder, readCatalogueOrNone(id));
    const running = phase === 'in-production' && holder ? runOfLock(rec, holder) : undefined;
    for (const line of phaseLines(phase, rec, holder, running ? readProgress(id, running.runId) : undefined)) console.log(line);
    console.log(
      `script approval: ${rec.approvals.script ? (rec.approvals.script.hash === h ? `✓ ${rec.approvals.script.by} ${rec.approvals.script.at}` : '✗ stale (spec changed since approval)') : '✗ not approved'}`,
    );
    console.log(`film approval:   ${rec.approvals.film ? `✓ ${rec.approvals.film.by} ${rec.approvals.film.at}` : '✗ not approved'}`);
    const stateFile = outDir(id).state;
    if (fs.existsSync(stateFile)) {
      const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      for (const [q, shots] of Object.entries(st.shots as Record<string, Record<string, { msPerFrame: number; errors: number }>>))
        console.log(`rendered (${q}): ${Object.keys(shots).sort().join(' ')}`);
    }
    const shown = rec.history.slice(-5);
    for (const run of shown)
      console.log(
        `  ${run.runId} ${run.quality.padEnd(7)} ${(run.status === 'running' && !run.runner ? 'running?' : run.status).padEnd(17)} qc=${run.qc ?? '-'} ${run.output?.archived ?? run.output?.file ?? ''} ${run.error ?? ''}${run.resumeOf ? ` (resumes ${run.resumeOf})` : ''}${run.resumedBy ? ` (resumed by ${run.resumedBy})` : ''}`,
      );
    if (shown.some((r) => r.status === 'running' && !r.runner)) console.log('  running? = recorded before runs kept their process: whether that run still runs cannot be checked');
    const drafts = listDrafts(id);
    if (drafts.length) console.log(`draft history (${drafts.length} kept in this container): ${drafts.map((d) => `${d.quality}/${d.runId} ${d.sha256.slice(0, 8)}`).join(', ')}`);
    const last = rec.history.at(-1);
    if (last?.timing) {
      const r = last.timing.render;
      const stages = Object.entries(last.stages)
        .map(([k, v]) => `${k} ${v.seconds !== undefined ? `${Math.round(v.seconds)}s` : v.status}`)
        .join(', ');
      console.log(
        `last run: rendered ${r.rendered.length} shot(s) / reused ${r.cached.length} cached; ${r.framesRendered} frames${r.msPerFrame ? ` at ${r.msPerFrame} ms/frame` : ''}; ${r.workers} worker(s) (limited by ${r.limitedBy})`,
      );
      console.log(`          ${stages}`);
    }
    if (last?.engine)
      console.log(`engine:   v${last.engine.engine} git ${last.engine.git}${last.engine.dirty ? ' (uncommitted changes)' : ''}, runtime ${last.engine.runtime}, node ${last.engine.node}`);
  },
};
