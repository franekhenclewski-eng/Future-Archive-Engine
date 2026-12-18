// The file queue (src/pipeline/queue.ts): job ids made in the same millisecond differ, a job is completed by its own
// id, and processes that add or claim jobs at the same time neither lose a job nor claim one twice.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '../src/core/paths.js';
import { claimNext, completeJob, enqueue, readQueue, type QueueJob } from '../src/pipeline/queue.js';

const savedOutput = paths.output;
let out: string;
beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-queue-'));
  paths.output = out;
});
afterEach(() => {
  vi.restoreAllMocks();
  paths.output = savedOutput;
  fs.rmSync(out, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tsx = path.join(import.meta.dirname, '..', 'node_modules', '.bin', 'tsx');
const queueModule = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'pipeline', 'queue.ts')).href;

describe('queue', () => {
  it('gives 20 jobs added in one millisecond 20 distinct ids', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_765_700_000_000);
    const jobs: QueueJob[] = [];
    for (let i = 0; i < 20; i++) jobs.push(await enqueue(`p-${i}`, 'draft'));
    expect(new Set(jobs.map((j) => j.id)).size).toBe(20);
    expect(new Set(readQueue().map((j) => j.id)).size).toBe(20);
  });

  it('completes the job it names, not another job added in the same millisecond', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_765_700_000_000);
    await enqueue('p-a', 'draft');
    const b = await enqueue('p-b', 'draft');
    await claimNext();
    await claimNext();
    await completeJob(b.id, 'done', 'ok');
    expect(Object.fromEntries(readQueue().map((j) => [j.project, j.status]))).toEqual({ 'p-a': 'running', 'p-b': 'done' });
  });

  it('loses no job and claims none twice when processes add and claim at the same time', async () => {
    const scripts = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-queue-scripts-'));
    try {
      // each child waits until every child is ready, then adds (or claims) as fast as it can; a claiming child stays
      // alive until told to end, so no other child re-queues its jobs as orphaned by a dead runner
      const child = path.join(scripts, 'child.mts');
      fs.writeFileSync(
        child,
        [
          `import fs from 'node:fs';`,
          `import path from 'node:path';`,
          `const { enqueue, claimNext } = await import(${JSON.stringify(queueModule)});`,
          `const [mode, name, n, sync] = process.argv.slice(2);`,
          `const wait = async (f) => { while (!fs.existsSync(path.join(sync, f))) await new Promise((r) => setTimeout(r, 5)); };`,
          `fs.writeFileSync(path.join(sync, 'ready-' + mode + '-' + name), '');`,
          `await wait('go-' + mode);`,
          `const claimed = [];`,
          `for (let i = 0; i < Number(n); i++) {`,
          `  if (mode === 'add') await enqueue(name + '-' + i, 'draft');`,
          `  else { const j = await claimNext(); if (j) claimed.push(j.id); }`,
          `}`,
          `fs.writeFileSync(path.join(sync, 'done-' + mode + '-' + name), JSON.stringify(claimed));`,
          `await wait('end-' + mode);`,
          '',
        ].join('\n'),
      );
      const sync = fs.mkdtempSync(path.join(scripts, 'sync-'));
      const names = ['a', 'b', 'c', 'd'];
      const phase = async (mode: 'add' | 'claim', n: number): Promise<string[][]> => {
        const children = names.map((name) => spawn(tsx, [child, mode, name, String(n), sync], { env: { ...process.env, FAE_OUTPUT_DIR: out }, stdio: 'inherit' }));
        const exits = children.map((c) => new Promise<number | null>((resolve) => c.on('exit', resolve)));
        const all = (prefix: string) => names.every((name) => fs.existsSync(path.join(sync, `${prefix}-${mode}-${name}`)));
        try {
          for (let i = 0; i < 600 && !all('ready'); i++) await sleep(50);
          fs.writeFileSync(path.join(sync, `go-${mode}`), '');
          // a child that failed never says it is done
          const failed = Promise.race(exits.map((e) => e.then((code) => (code === 0 ? new Promise<never>(() => {}) : code))));
          const done = (async () => {
            for (let i = 0; i < 1200 && !all('done'); i++) await sleep(50);
          })();
          expect(await Promise.race([done.then(() => 'done'), failed.then((code) => `a child exited with ${code}`)])).toBe('done');
          return names.map((name) => JSON.parse(fs.readFileSync(path.join(sync, `done-${mode}-${name}`), 'utf8')) as string[]);
        } finally {
          fs.writeFileSync(path.join(sync, `end-${mode}`), '');
          const ended = await Promise.race([Promise.all(exits), sleep(10_000).then(() => undefined)]);
          if (!ended) for (const c of children) c.kill('SIGKILL');
          expect(ended).toEqual([0, 0, 0, 0]);
        }
      };

      await phase('add', 15);
      const added = readQueue();
      expect(added).toHaveLength(60);
      expect(new Set(added.map((j) => j.id)).size).toBe(60);
      expect(new Set(added.map((j) => j.project)).size).toBe(60);

      // 80 claims for 60 jobs: every job claimed exactly once, by one of the children
      const claimed = (await phase('claim', 20)).flat();
      expect(claimed).toHaveLength(60);
      expect(new Set(claimed).size).toBe(60);
      const after = readQueue();
      expect(after).toHaveLength(60);
      expect(after.every((j) => j.status === 'running' && j.attempts === 1)).toBe(true);
    } finally {
      fs.rmSync(scripts, { recursive: true, force: true });
    }
  }, 120_000);
});
