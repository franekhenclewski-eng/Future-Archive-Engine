import { CommandNotAllowedError, RESUMABLE_STATUSES, runInProgress, unreadableLockNote, writeCancelRequest } from '../../pipeline/lifecycle.js';
import { PermanentError } from '../../pipeline/cache.js';
import { loadSpec } from '../../pipeline/production.js';
import { attachRun, cancelJob, claimNext, completeJob, deferJob, enqueue, jobsOfOtherRunners, readQueue, recordedRun, type QueueJob } from '../../pipeline/queue.js';
import { ProjectBusyError, runPipeline } from '../../pipeline/runner.js';
import { operator, opt, qualityOpt, type CliCommand } from '../command.js';
import type { ParsedArgs } from '../args.js';

/**
 * Drain the queue: one job at a time, each run in this process under the project's run lock with the role `queue` (so
 * `fae cancel` stops the run through its cancel request and never SIGTERMs this process, which runs other jobs). A job
 * whose project another live run holds is put back without counting an attempt (project busy) and is not taken again
 * in this pass. A job whose previous attempt ended interrupted or failed, or whose runner died while it ran, is resumed
 * (its new run names it in resumeOf).
 * Returns the jobs put back.
 */
export async function drainQueue(args: ParsedArgs): Promise<QueueJob[]> {
  const deferred = new Set<string>();
  const busy: QueueJob[] = [];
  for (let job = await claimNext({ skip: deferred }); job; job = await claimNext({ skip: deferred })) {
    console.log(`\n=== ${job.id}: ${job.project} (${job.quality}) ===`);
    // the run of the job's last attempt is resumed when it did not finish: interrupted or failed, or still recorded running
    // by a runner that has died (killed outright: the new run's start records it interrupted, then checks the resume)
    const prev = job.runId ? recordedRun(job.project, job.runId) : undefined;
    const unfinished = prev && ((RESUMABLE_STATUSES.includes(prev.status) && prev.status !== 'cancelled') || (prev.status === 'running' && !!prev.runner));
    const resumeOf = unfinished ? job.runId : undefined;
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
      // a refusal that another attempt cannot change (a retired production, a run that cannot be resumed) is not retried
      const permanent = e instanceof CommandNotAllowedError || e instanceof PermanentError;
      await completeJob(id, 'failed', (e as Error).message, permanent ? 0 : undefined);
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
      const others = jobsOfOtherRunners();
      console.log(
        busy.length ? `queue drained; ${busy.length} job(s) put back because their project is busy: ${busy.map((j) => j.id).join(', ')}` : others.length ? 'no queued job left' : 'queue empty',
      );
      for (const j of others)
        console.log(
          `${j.id} (${j.project}, ${j.quality}): still recorded running by pid ${j.runner?.pid ?? j.pid} on ${j.runner?.host ?? 'an unrecorded host'} since ${j.runner?.since ?? j.startedAt}. ` +
            `If that runner has ended (this process may be unable to tell, for example after a container restart), run "fae queue cancel ${j.id}" and add the production again`,
        );
    } else if (sub === 'cancel') {
      const jobId = positional[1];
      if (!jobId) throw new Error('usage: queue cancel <jobId> [--reason "..."]');
      const by = operator();
      const reason = opt(args, 'reason');
      const { before, job } = await cancelJob(jobId, by, reason);
      console.log(`queue job ${job.id} cancelled (${job.project}, was ${before.status})`);
      // a running job's run is in a queue runner: asked through its cancel request (polled about every second), never
      // signalled. Only the run in progress is asked: a job claimed again keeps the run id of its previous attempt (an
      // ended run) until its new run starts, and that run gets the request as it starts (drainQueue)
      if (before.status === 'running') {
        const run = before.runId ? runInProgress(before.project) : undefined;
        if (run && run.runId === before.runId) {
          const { request } = writeCancelRequest(before.project, run.runId, { by: job.cancel!.by, at: job.cancel!.at, ...(reason ? { reason } : {}) });
          console.log(`  run ${run.runId} asked to stop (${request.by}, ${request.at}); it records itself cancelled at its next check`);
        } else if (run === null)
          // the run lock cannot be read: whether the job's run is in progress cannot be told, and no run is asked to stop
          console.log(`  ${unreadableLockNote(before.project)}. No run was asked to stop: if one goes on, run "fae cancel ${before.project}" once the lock can be read`);
        else console.log('  no run of it is in progress: a run that starts for it is asked to stop as it starts, before its first stage');
      }
    } else throw new Error('usage: queue add|list|run|cancel');
  },
};
