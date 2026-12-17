import { RESUMABLE_STATUSES, writeCancelRequest } from '../../pipeline/lifecycle.js';
import { loadSpec } from '../../pipeline/production.js';
import { attachRun, cancelJob, claimNext, completeJob, deferJob, enqueue, readQueue, recordedRun, type QueueJob } from '../../pipeline/queue.js';
import { ProjectBusyError, runPipeline } from '../../pipeline/runner.js';
import { operator, opt, qualityOpt, type CliCommand } from '../command.js';
import type { ParsedArgs } from '../args.js';

/**
 * Drain the queue: one job at a time, each run in this process under the project's run lock with the role `queue` (so
 * `fae cancel` stops the run through its cancel request and never SIGTERMs this process, which runs other jobs). A job
 * whose project another live run holds is put back without counting an attempt (project busy) and is not taken again
 * in this pass. A job whose previous attempt ended interrupted or failed is resumed (its new run names it in resumeOf).
 * Returns the jobs put back.
 */
export async function drainQueue(args: ParsedArgs): Promise<QueueJob[]> {
  const deferred = new Set<string>();
  const busy: QueueJob[] = [];
  for (let job = await claimNext({ skip: deferred }); job; job = await claimNext({ skip: deferred })) {
    console.log(`\n=== ${job.id}: ${job.project} (${job.quality}) ===`);
    const prev = job.runId ? recordedRun(job.project, job.runId) : undefined;
    const resumeOf = job.runId && prev && RESUMABLE_STATUSES.includes(prev.status) && prev.status !== 'cancelled' ? job.runId : undefined;
    const id = job.id;
    const project = job.project;
    try {
      const res = await runPipeline(project, {
        quality: job.quality,
        workers: opt(args, 'workers') ? Number(opt(args, 'workers')) : undefined,
        ...(resumeOf ? { resumeOf } : {}),
        role: 'queue',
        onStart: async (runId) => {
          const now = await attachRun(id, runId);
          // cancelled before its run started (`queue cancel` of a job just claimed): the run stops at its first check
          if (now?.status === 'cancelled')
            writeCancelRequest(project, runId, { by: now.cancel?.by ?? 'unknown', at: now.cancel?.at ?? new Date().toISOString(), ...(now.cancel?.reason ? { reason: now.cancel.reason } : {}) });
        },
      });
      await completeJob(id, res.status === 'cancelled' ? 'cancelled' : res.status === 'failed' || res.status === 'interrupted' ? 'failed' : 'done', res.status);
    } catch (e) {
      if (e instanceof ProjectBusyError) {
        const back = await deferJob(id, `project busy: pid ${e.holder.pid} on ${e.holder.host} since ${e.holder.since}`);
        deferred.add(id);
        if (back) busy.push(back);
        console.log(`project busy (another run holds ${project}): ${id} put back in the queue, attempt not counted`);
        continue;
      }
      await completeJob(id, 'failed', (e as Error).message);
    }
  }
  return busy;
}

export const command: CliCommand = {
  name: 'queue',
  section: 'Queue',
  usage: `  queue add <id> [--quality q]                          queue a production
  queue list                                            show the queue
  queue run                                             drain the queue (sequential jobs; a busy project is put back)
  queue cancel <jobId> [--reason "..."]                 cancel a job: a queued one at once, a running one through its
                                                        run's cancel request (never queued again)`,
  async run(args) {
    const { positional } = args;
    const sub = positional[0];
    if (sub === 'add') {
      loadSpec(positional[1]);
      const j = await enqueue(positional[1], qualityOpt(args));
      console.log(`queued ${j.id}: ${j.project} (${j.quality})`);
    } else if (sub === 'list') {
      for (const j of readQueue())
        console.log(`${j.id} ${j.project} ${j.quality} ${j.status} attempts=${j.attempts}${j.runId ? ` run=${j.runId}` : ''}${j.cancel ? ` cancelled-by=${j.cancel.by}` : ''} ${j.result ?? ''}`);
    } else if (sub === 'run') {
      const busy = await drainQueue(args);
      console.log(busy.length ? `queue drained; ${busy.length} job(s) put back because their project is busy: ${busy.map((j) => j.id).join(', ')}` : 'queue empty');
    } else if (sub === 'cancel') {
      const jobId = positional[1];
      if (!jobId) throw new Error('usage: queue cancel <jobId> [--reason "..."]');
      const by = operator();
      const reason = opt(args, 'reason');
      const { before, job } = await cancelJob(jobId, by, reason);
      console.log(`queue job ${job.id} cancelled (${job.project}, was ${before.status})`);
      // a running job's run is in a queue runner: asked through its cancel request (polled about every second), never
      // signalled; a job claimed whose run has not started yet gets its request when it starts (drainQueue)
      if (before.status === 'running' && before.runId) {
        const { request } = writeCancelRequest(before.project, before.runId, { by: job.cancel!.by, at: job.cancel!.at, ...(reason ? { reason } : {}) });
        console.log(`  run ${before.runId} asked to stop (${request.by}, ${request.at}); it records itself cancelled at its next check`);
      }
    } else throw new Error('usage: queue add|list|run|cancel');
  },
};
