// The file queue (src/pipeline/queue.ts): job ids made in the same millisecond differ, a job is completed by its own
// id, and processes that add or claim jobs at the same time neither lose a job nor claim one twice. A job's status
// changes only as the queue transitions allow (lifecycle.ts, ADR-035): a cancelled job is never queued again, a job left
// running by a dead runner whose run was cancelled is cancelled, and a job whose project is busy is put back without
// counting the attempt.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outDir, paths, projectDir } from '../src/core/paths.js';
import { DIR_LOCK_FILE, bootId, processStart, type DirLockOwner } from '../src/pipeline/dir-lock.js';
import { IllegalTransitionError } from '../src/pipeline/lifecycle.js';
import { attachRun, cancelJob, cancelJobByRun, claimNext, completeJob, deferJob, enqueue, readQueue, type QueueJob } from '../src/pipeline/queue.js';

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

/** the pid of a process that has ended */
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid!;
const writeJobs = (jobs: QueueJob[]) => fs.writeFileSync(path.join(out, 'queue.json'), JSON.stringify(jobs, null, 2));
const job = (id: string, o: Partial<QueueJob> = {}): QueueJob => ({ id, project: `p-${id}`, quality: 'draft', status: 'queued', attempts: 0, addedAt: 't', ...o });

describe('queue lifecycle', () => {
  it('never queues a cancelled job again: cancelled while queued, or while its run ran (whatever the run did)', async () => {
    const a = await enqueue('p-a', 'draft');
    const b = await enqueue('p-b', 'draft');
    expect((await cancelJob(a.id, 'tester', 'not needed')).job).toMatchObject({ status: 'cancelled', cancel: { by: 'tester', reason: 'not needed' } });
    const claimed = await claimNext();
    expect(claimed?.id).toBe(b.id); // the cancelled job is not taken
    expect((await cancelJob(b.id, 'tester')).before.status).toBe('running');
    await completeJob(b.id, 'failed', 'interrupted'); // a failed attempt with attempts left would be queued again
    expect(await claimNext()).toBeUndefined();
    expect(readQueue().map((j) => [j.status, j.attempts])).toEqual([
      ['cancelled', 0],
      ['cancelled', 1],
    ]);
    expect(readQueue()[1].result).toBe('interrupted (the job was cancelled)');
    // done and cancelled are terminal
    await expect(cancelJob(a.id, 'tester')).rejects.toThrow(IllegalTransitionError);
  });

  it('ends a job cancelled when its run was cancelled, and queues a failed job again while attempts remain', async () => {
    const a = await enqueue('p-a', 'draft');
    await claimNext();
    await completeJob(a.id, 'cancelled', 'cancelled');
    expect(readQueue()[0]).toMatchObject({ status: 'cancelled', attempts: 1 });
    const b = await enqueue('p-b', 'draft');
    await claimNext();
    await completeJob(b.id, 'failed', 'failed');
    expect(readQueue()[1]).toMatchObject({ status: 'queued', attempts: 1 });
    await claimNext();
    await completeJob(b.id, 'failed', 'failed');
    expect(readQueue()[1]).toMatchObject({ status: 'failed', attempts: 2 });
    await completeJob(b.id, 'done', 'late'); // not running: left as it is
    expect(readQueue()[1].status).toBe('failed');
  });

  it('links a job to its run, and cancels the running job of a run', async () => {
    const a = await enqueue('p-a', 'draft');
    await claimNext();
    expect(await attachRun(a.id, 'run-1')).toMatchObject({ id: a.id, runId: 'run-1', status: 'running' });
    expect(await cancelJobByRun('run-2', 'tester')).toBeUndefined();
    expect(await cancelJobByRun('run-1', 'tester', 'wrong take')).toMatchObject({ id: a.id, status: 'cancelled', cancel: { by: 'tester', reason: 'wrong take' } });
    expect(await cancelJobByRun('run-1', 'tester')).toBeUndefined(); // only a running job
  });

  it('recovers the jobs of a dead runner: cancelled when their run was cancelled, queued again otherwise', async () => {
    const pid = deadPid();
    writeJobs([
      // a second attempt: it still carries the end of its first attempt
      job('a', { status: 'running', pid, attempts: 2, runId: 'run-a', finishedAt: '2026-12-15T09:00:00.000Z' }),
      job('b', { status: 'running', pid, attempts: 1, runId: 'run-b' }),
      job('c', { status: 'running', pid, attempts: 1 }),
    ]);
    const runs: Record<string, Pick<import('../src/pipeline/production.js').HistoryEntry, 'status' | 'cancel' | 'finishedAt'>> = {
      'run-a': { status: 'cancelled', cancel: { by: 'tester', at: '2026-12-15T10:00:00.000Z', reason: 'stop' }, finishedAt: '2026-12-15T10:00:01.000Z' },
      'run-b': { status: 'interrupted' },
    };
    const claimed = await claimNext({ runOf: (_, runId) => runs[runId] });
    expect(claimed).toMatchObject({ id: 'b', status: 'running', attempts: 2, pid: process.pid });
    expect(readQueue().map((j) => [j.id, j.status])).toEqual([
      ['a', 'cancelled'],
      ['b', 'running'],
      ['c', 'queued'],
    ]);
    expect(readQueue()[0]).toMatchObject({ cancel: { by: 'tester', reason: 'stop' }, result: 'run run-a was cancelled' });
    // when its run ended, not when its first attempt did
    expect(readQueue()[0].finishedAt).toBe('2026-12-15T10:00:01.000Z');
  });

  it.runIf(fs.existsSync('/proc/self/ns/pid'))('recovers the job of a dead runner whose pid another process has taken since (a reboot, a wrap-around)', async () => {
    // the process that has the dead runner's pid now: alive, but started at another time than the runner did
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    try {
      for (let i = 0; i < 200 && !processStart(other.pid!); i++) await sleep(10);
      const pidNs = fs.readlinkSync('/proc/self/ns/pid');
      const runner = (o: Partial<DirLockOwner>): DirLockOwner => ({ pid: other.pid!, host: os.hostname(), token: crypto.randomUUID(), since: 't', pidNs, bootId: bootId(), role: 'queue', ...o });
      const live = runner({ pid: process.ppid, started: processStart(process.ppid) }); // another runner, still running
      writeJobs([
        job('a', { status: 'running', pid: other.pid, attempts: 1, runner: runner({ started: String(Number(processStart(other.pid!)) - 1000) }) }),
        job('b', { status: 'running', pid: other.pid, attempts: 1, runner: runner({ started: processStart(other.pid!), bootId: bootId()[0] === 'b' ? 'b0123456789abcdef' : bootId() }) }),
        job('c', { status: 'running', pid: process.ppid, attempts: 1, runner: live }),
      ]);
      const claimed = await claimNext();
      expect(claimed).toMatchObject({ id: 'a', status: 'running', attempts: 2, pid: process.pid, runner: { pid: process.pid, host: os.hostname(), role: 'queue' } });
      // b: its runner's machine has booted since (a kernel boot id), whatever has its pid now; c: its runner runs
      expect(readQueue().map((j) => [j.id, j.status])).toEqual([
        ['a', 'running'],
        ['b', bootId()[0] === 'b' ? 'queued' : 'running'],
        ['c', 'running'],
      ]);
      // the next claim of this runner leaves its own running job alone
      const next = await claimNext();
      expect(readQueue().find((j) => j.id === 'a')).toMatchObject({ status: 'running', attempts: 2 });
      expect(next?.id).toBe(bootId()[0] === 'b' ? 'b' : undefined);
    } finally {
      other.kill();
    }
  });

  // Review fix: a runner that died after its run had finished (recorded succeeded, awaiting approval or stopped) but
  // before it completed the job left the job running; the next `queue run` queued it again and ran the whole production
  // a second time (at final quality: a second film awaiting approval).
  it('completes the job of a dead runner whose run had finished, instead of running it again', async () => {
    const pid = deadPid();
    writeJobs([
      // a second attempt: it still carries the end of its first attempt
      job('a', { status: 'running', pid, attempts: 2, runId: 'run-a', finishedAt: '2026-12-15T09:00:00.000Z' }),
      job('b', { status: 'running', pid, attempts: 1, runId: 'run-b' }),
      job('c', { status: 'running', pid, attempts: 1, runId: 'run-c' }),
      job('d', { status: 'running', pid, attempts: 1, runId: 'run-d' }),
    ]);
    const runs: Record<string, Pick<import('../src/pipeline/production.js').HistoryEntry, 'status' | 'cancel' | 'finishedAt'>> = {
      'run-a': { status: 'awaiting-approval', finishedAt: '2026-12-15T10:00:01.000Z' },
      'run-b': { status: 'succeeded' },
      'run-c': { status: 'stopped' },
      'run-d': { status: 'failed' },
    };
    const claimed = await claimNext({ runOf: (_, runId) => runs[runId], cancelOf: () => undefined });
    expect(claimed).toMatchObject({ id: 'd', status: 'running', attempts: 2 }); // a failed run is tried again
    expect(readQueue().map((j) => [j.id, j.status, j.attempts])).toEqual([
      ['a', 'done', 2],
      ['b', 'done', 1],
      ['c', 'done', 1],
      ['d', 'running', 2],
    ]);
    expect(readQueue()[0]).toMatchObject({ result: 'run run-a ended awaiting-approval (its queue runner ended before it recorded the job)' });
    expect(readQueue()[0].finishedAt).toBe('2026-12-15T10:00:01.000Z'); // when its run ended
    expect(readQueue()[1].finishedAt).toBeDefined();
  });

  it('reads the run of a dead runner’s job from production.json (scratch projects tree)', async () => {
    vi.stubEnv('FAE_PROJECTS_DIR', path.join(out, 'projects'));
    vi.stubEnv('FAE_OUTPUT_DIR', out);
    try {
      fs.mkdirSync(projectDir('p-a'), { recursive: true });
      const history = [{ runId: 'run-a', startedAt: 't', status: 'cancelled', quality: 'draft', stages: {}, cancel: { by: 'tester', at: 't' } }];
      fs.writeFileSync(path.join(projectDir('p-a'), 'production.json'), JSON.stringify({ project: 'p-a', approvals: {}, history }));
      writeJobs([job('a', { project: 'p-a', status: 'running', pid: deadPid(), attempts: 1, runId: 'run-a' })]);
      expect(await claimNext()).toBeUndefined();
      expect(readQueue()[0]).toMatchObject({ status: 'cancelled', cancel: { by: 'tester' } });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Review fix: a dead runner's job whose run had a cancel request was queued again while production.json still said
  // running (the signal handler could write the run's end only to its journal, or the runner was killed outright), so
  // the next `queue run` started the cancelled run again.
  it('cancels a dead runner’s job whose run has a cancel request, even while production.json still says running', async () => {
    vi.stubEnv('FAE_PROJECTS_DIR', path.join(out, 'projects'));
    vi.stubEnv('FAE_OUTPUT_DIR', out);
    try {
      fs.mkdirSync(projectDir('p-a'), { recursive: true });
      const history = [{ runId: 'run-a', startedAt: 't', status: 'running', quality: 'draft', stages: {} }];
      fs.writeFileSync(path.join(projectDir('p-a'), 'production.json'), JSON.stringify({ project: 'p-a', approvals: {}, history }));
      fs.mkdirSync(path.join(outDir('p-a').runs, 'run-a'), { recursive: true });
      fs.writeFileSync(path.join(outDir('p-a').runs, 'run-a', 'cancel.request'), JSON.stringify({ by: 'tester', at: '2026-12-15T10:00:00.000Z', reason: 'stop' }));
      writeJobs([
        job('a', { project: 'p-a', status: 'running', pid: deadPid(), attempts: 1, runId: 'run-a' }),
        job('b', { project: 'p-b', status: 'running', pid: deadPid(), attempts: 1, runId: 'run-b' }),
      ]);
      expect(await claimNext()).toMatchObject({ id: 'b', attempts: 2 }); // no request for run-b: queued again, then claimed
      expect(readQueue()[0]).toMatchObject({ status: 'cancelled', cancel: { by: 'tester', at: '2026-12-15T10:00:00.000Z', reason: 'stop' }, result: 'run run-a was cancelled' });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Review fix: a job of a retired production was failed and queued again, so `queue run` tried it a second time in the
  // same pass: a refusal by the production's phase does not change with another attempt.
  it('queue run fails a job whose production is retired, without another attempt', async () => {
    vi.stubEnv('FAE_PROJECTS_DIR', path.join(out, 'projects'));
    vi.stubEnv('FAE_OUTPUT_DIR', out);
    try {
      const id = 'testbed-temporal-reference';
      fs.mkdirSync(projectDir(id), { recursive: true });
      fs.copyFileSync(path.join(import.meta.dirname, '..', 'testbeds', id, 'project.json'), path.join(projectDir(id), 'project.json'));
      fs.writeFileSync(path.join(projectDir(id), 'production.json'), JSON.stringify({ project: id, approvals: {}, history: [], retired: { at: 't', by: 'tester' } }));
      const j = await enqueue(id, 'draft');
      const { command } = await import('../src/cli/commands/queue.js');
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      await command.run({ cmd: 'queue', positional: ['run'], flags: new Set(), options: new Map() });
      expect(readQueue()).toMatchObject([{ id: j.id, status: 'failed', attempts: 1 }]);
      expect(readQueue()[0].result).toContain(`${id} is retired`);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('puts a job back without counting the attempt, and skips it in the same pass', async () => {
    const a = await enqueue('p-a', 'draft');
    await claimNext();
    expect(await deferJob(a.id, 'project busy')).toMatchObject({ status: 'queued', attempts: 0, result: 'project busy' });
    expect(await claimNext({ skip: new Set([a.id]) })).toBeUndefined();
    expect(await claimNext()).toMatchObject({ id: a.id, attempts: 1 });
  });

  it('queue run puts back a job whose project another live run holds: queued, attempt not counted (not failed)', async () => {
    vi.stubEnv('FAE_PROJECTS_DIR', path.join(out, 'projects'));
    vi.stubEnv('FAE_OUTPUT_DIR', out);
    try {
      const id = 'testbed-temporal-reference';
      fs.mkdirSync(projectDir(id), { recursive: true });
      fs.copyFileSync(path.join(import.meta.dirname, '..', 'testbeds', id, 'project.json'), path.join(projectDir(id), 'project.json'));
      // a live run of the project (the parent process, running) holds its run lock
      const started = processStart(process.ppid);
      const pidNs = fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : undefined;
      const holder: DirLockOwner = { pid: process.ppid, host: os.hostname(), token: crypto.randomUUID(), since: 'test', ...(pidNs ? { pidNs } : {}), ...(started ? { started } : {}) };
      fs.mkdirSync(outDir(id).base, { recursive: true });
      fs.writeFileSync(path.join(outDir(id).base, DIR_LOCK_FILE), JSON.stringify(holder));
      const j = await enqueue(id, 'draft');
      const { command } = await import('../src/cli/commands/queue.js');
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      await command.run({ cmd: 'queue', positional: ['run'], flags: new Set(), options: new Map() });
      expect(readQueue()).toMatchObject([{ id: j.id, status: 'queued', attempts: 0 }]);
      expect(readQueue()[0].result).toMatch(/^project busy: pid \d+/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Regression (LC-10 of the deep review of pull request 7, checked again at 3027035): a runner of this host in another
  // PID namespace (a container restarted with its output/) cannot be checked, so its job stays recorded running, and
  // `queue run` said "queue empty": nothing told that the job was stuck, or how to settle it.
  it('queue run names the jobs still recorded running by another runner, and how to settle them, instead of "queue empty"', async () => {
    const stuck = await enqueue('p-a', 'draft');
    await claimNext();
    const jobs = readQueue();
    const boot = bootId();
    jobs[0].pid = 999_999;
    jobs[0].runner = { pid: 999_999, host: os.hostname(), token: crypto.randomUUID(), since: '2026-12-01T00:00:00.000Z', pidNs: 'pid:[1]', ...(boot ? { boot } : {}) };
    fs.writeFileSync(path.join(out, 'queue.json'), JSON.stringify(jobs));
    const { command } = await import('../src/cli/commands/queue.js');
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    const run = () => command.run({ cmd: 'queue', positional: ['run'], flags: new Set(), options: new Map() });
    await run();
    expect(readQueue()).toMatchObject([{ id: stuck.id, status: 'running', attempts: 1 }]); // never taken from a runner that may be live
    const said = lines.join('\n');
    expect(said).not.toContain('queue empty');
    expect(said).toContain(`${stuck.id} (p-a, draft): still recorded running by pid 999999 on ${os.hostname()} since 2026-12-01T00:00:00.000Z`);
    expect(said).toContain(`fae queue cancel ${stuck.id}`);
    // once it is cancelled, the queue is empty
    await cancelJob(stuck.id, 'tester');
    lines.length = 0;
    await run();
    expect(lines).toEqual(['queue empty']);
  });
});
