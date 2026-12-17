import { outDir } from '../../core/paths.js';
import { dirLockHolder } from '../../pipeline/dir-lock.js';
import { assertCommandAllowed, productionPhase, requestCancel } from '../../pipeline/lifecycle.js';
import { loadRecord, loadSpec, markInterruptedRuns } from '../../pipeline/production.js';
import { cancelJobByRun } from '../../pipeline/queue.js';
import { readCatalogueOrNone } from './status.js';
import { flag, operator, opt, type CliCommand } from '../command.js';

export const command: CliCommand = {
  name: 'cancel',
  section: 'Production',
  usage: `  cancel <id> [--reason "..."] [--force]                stop the run in progress: it ends cancelled (never resumed on its
                                                        own; fae resume may resume it). A produce/render on this host is
                                                        sent SIGTERM; a queue runner stops the run at its next check
                                                        (--force: SIGTERM it too, once the request is 30 s old)`,
  async run(args) {
    const id = args.positional[0];
    if (!id) throw new Error('usage: cancel <id> [--reason "..."] [--force]');
    const spec = loadSpec(id);
    const holder = dirLockHolder(outDir(id).base);
    const record = loadRecord(id);
    markInterruptedRuns(record, holder);
    assertCommandAllowed(productionPhase(record, spec, holder, readCatalogueOrNone(id)), 'cancel', id);
    const by = operator();
    const reason = opt(args, 'reason');
    const out = requestCancel(id, { by, reason, force: flag(args, 'force') }, { holder, record });
    console.log(`cancel requested for run ${out.runId} (${out.request.by}, ${out.request.at}${out.request.reason ? `: ${out.request.reason}` : ''})`);
    console.log(`  ${out.why}`);
    const job = await cancelJobByRun(out.runId, by, reason);
    if (job) console.log(`  queue job ${job.id} cancelled (it is never queued again)`);
    console.log(`  the run records itself cancelled when it stops (a run whose last stage has finished keeps its result): npm run fae -- status ${id}`);
  },
};
