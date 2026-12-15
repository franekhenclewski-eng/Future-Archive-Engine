import { loadSpec } from '../../pipeline/production.js';
import { claimNext, completeJob, enqueue, readQueue } from '../../pipeline/queue.js';
import { runPipeline } from '../../pipeline/runner.js';
import { opt, qualityOpt, type CliCommand } from '../command.js';

export const command: CliCommand = {
  name: 'queue',
  section: 'Queue',
  usage: `  queue add <id> [--quality q]                          queue a production
  queue list                                            show the queue
  queue run                                             drain the queue (sequential jobs)`,
  async run(args) {
    const { positional } = args;
    const sub = positional[0];
    if (sub === 'add') {
      loadSpec(positional[1]);
      const j = await enqueue(positional[1], qualityOpt(args));
      console.log(`queued ${j.id}: ${j.project} (${j.quality})`);
    } else if (sub === 'list') {
      for (const j of readQueue()) console.log(`${j.id} ${j.project} ${j.quality} ${j.status} attempts=${j.attempts} ${j.result ?? ''}`);
    } else if (sub === 'run') {
      for (let job = await claimNext(); job; job = await claimNext()) {
        console.log(`\n=== ${job.id}: ${job.project} (${job.quality}) ===`);
        try {
          const res = await runPipeline(job.project, { quality: job.quality, workers: opt(args, 'workers') ? Number(opt(args, 'workers')) : undefined });
          await completeJob(job.id, res.status === 'failed' ? 'failed' : 'done', res.status);
        } catch (e) {
          await completeJob(job.id, 'failed', (e as Error).message);
        }
      }
      console.log('queue empty');
    } else throw new Error('usage: queue add|list|run');
  },
};
