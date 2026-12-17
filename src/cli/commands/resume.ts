import path from 'node:path';
import { outDir } from '../../core/paths.js';
import { isQualityName } from '../../engines/render/index.js';
import { dirLockHolder } from '../../pipeline/dir-lock.js';
import { assertCommandAllowed, productionPhase, resumePlan, type ResumePlan } from '../../pipeline/lifecycle.js';
import { loadRecord, loadSpec, markInterruptedRuns } from '../../pipeline/production.js';
import { runPipeline, type RunResult } from '../../pipeline/runner.js';
import { readCatalogueOrNone } from './status.js';
import type { CliCommand } from '../command.js';

/** The plan `fae resume <id>` runs: the latest run, if the production's phase allows resuming it. */
export function planResume(id: string): ResumePlan {
  const spec = loadSpec(id);
  const holder = dirLockHolder(outDir(id).base);
  const record = loadRecord(id);
  markInterruptedRuns(record, holder);
  assertCommandAllowed(productionPhase(record, spec, holder, readCatalogueOrNone(id)), 'resume', id);
  const plan = resumePlan(record);
  if (!isQualityName(plan.options.quality)) throw new Error(`${id}: run ${plan.runId} recorded the quality "${plan.options.quality}", which this engine does not know`);
  return plan;
}

/** Resume the latest run of `id` with the options it recorded (never --force): a new run that names it in resumeOf. */
export async function resume(id: string): Promise<RunResult> {
  const plan = planResume(id);
  console.log(`resuming run ${plan.runId} (${plan.status}) with its options: ${JSON.stringify(plan.options)}`);
  if (!plan.recorded) console.log('  (that run predates recorded options: only its quality is replayed)');
  return runPipeline(id, { ...plan.options, resumeOf: plan.runId });
}

export const command: CliCommand = {
  name: 'resume',
  section: 'Production',
  usage: `  resume <id>                                           resume the latest run (interrupted, failed or cancelled) with the
                                                        options it was started with (never --force): a new run that
                                                        reuses every shot still valid`,
  async run(args) {
    const id = args.positional[0];
    if (!id) throw new Error('usage: resume <id>');
    const res = await resume(id);
    console.log(`\nresult: ${res.status}`);
    if (res.finalFile) console.log(`film:   ${path.relative(process.cwd(), res.finalFile)}`);
    if (res.report) console.log(`QC:     ${res.report.status.toUpperCase()}`);
    console.log(`log:    ${path.relative(process.cwd(), res.logFile)}`);
    process.exitCode = res.status === 'failed' || res.status === 'interrupted' || res.status === 'cancelled' ? 1 : 0;
  },
};
