import fs from 'node:fs';
import { outDir } from '../../core/paths.js';
import { dirLockHolder } from '../../pipeline/dir-lock.js';
import { listDrafts } from '../../pipeline/draft-history.js';
import { loadRecord, loadSpec, markInterruptedRuns, scriptHash } from '../../pipeline/production.js';
import type { CliCommand } from '../command.js';

export const command: CliCommand = {
  name: 'status',
  section: 'Production',
  usage: `  status <id>                                           approvals, cached shots, last runs`,
  async run(args) {
    const id = args.positional[0];
    const spec = loadSpec(id);
    const rec = loadRecord(id);
    const h = scriptHash(spec);
    console.log(`${spec.id} — ARCHIVE ${String(spec.archiveNumber).padStart(3, '0')} — ${spec.title}`);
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
    // a run whose process is gone is reported interrupted (recorded so by the next run); one from before run locks
    // cannot be checked: running?
    markInterruptedRuns(rec, dirLockHolder(outDir(id).base));
    const shown = rec.history.slice(-5);
    for (const run of shown)
      console.log(
        `  ${run.runId} ${run.quality.padEnd(7)} ${(run.status === 'running' && !run.runner ? 'running?' : run.status).padEnd(17)} qc=${run.qc ?? '-'} ${run.output?.archived ?? run.output?.file ?? ''} ${run.error ?? ''}`,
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
