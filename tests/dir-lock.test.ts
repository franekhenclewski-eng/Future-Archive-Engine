// The directory lock shared by processes (src/pipeline/dir-lock.ts): one run at a time in a directory, a lock whose
// process has certainly ended is taken over by one waiter only, a live or unknown holder is waited for, and a run removes
// only its own lock.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { breakStaleDirLock, DIR_LOCK_FILE, processStart, staleDirLock, withDirLock, type DirLockOwner } from '../src/pipeline/dir-lock.js';

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-dir-lock-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const LINUX = fs.existsSync('/proc/self/ns/pid');
const PID_NS = LINUX ? fs.readlinkSync('/proc/self/ns/pid') : undefined;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** a holder on this host and in this PID namespace: by default the parent process, which is running */
const owner = (o: Partial<DirLockOwner> = {}): DirLockOwner => {
  const pid = o.pid ?? process.ppid;
  const started = processStart(pid);
  return { pid, host: os.hostname(), token: crypto.randomUUID(), since: 'test', ...(PID_NS ? { pidNs: PID_NS } : {}), ...(started ? { started } : {}), ...o };
};
const lockFile = (dir: string) => path.join(dir, DIR_LOCK_FILE);
const lockWith = (dir: string, o: DirLockOwner, name = DIR_LOCK_FILE) => fs.writeFileSync(path.join(dir, name), JSON.stringify(o));
const tokenIn = (file: string) => (JSON.parse(fs.readFileSync(file, 'utf8')) as DirLockOwner).token;
/** a pid whose process has ended */
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid!;
const tsx = path.join(import.meta.dirname, '..', 'node_modules', '.bin', 'tsx');
const lockModule = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'pipeline', 'dir-lock.ts')).href;
const exited = (p: ReturnType<typeof spawn>) => new Promise<number | null>((resolve) => p.on('exit', resolve));

describe('directory lock', () => {
  it('holds the lock while the run runs and removes it afterwards, also when the run fails', async () => {
    const dir = tmp();
    expect(
      await withDirLock(dir, async () => {
        const o = JSON.parse(fs.readFileSync(lockFile(dir), 'utf8')) as DirLockOwner;
        expect([o.pid, o.host, o.pidNs, o.started]).toEqual([process.pid, os.hostname(), PID_NS, processStart(process.pid)]);
        expect(staleDirLock(o)).toBe(false);
        expect(fs.readdirSync(dir)).toEqual([DIR_LOCK_FILE]);
        return 'done';
      }),
    ).toBe('done');
    expect(fs.existsSync(lockFile(dir))).toBe(false);
    await expect(withDirLock(dir, async () => Promise.reject(new Error('blender failed')))).rejects.toThrow('blender failed');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('waits for a live process on this host, then runs', async () => {
    const dir = tmp();
    const holder = owner();
    lockWith(dir, holder);
    let ran = false;
    const waits: Array<DirLockOwner | undefined> = [];
    const run = withDirLock(dir, async () => (ran = true), { pollMs: 10, onWait: (h) => waits.push(h) });
    await sleep(100);
    expect(ran).toBe(false);
    expect(waits.map((h) => h?.token)).toEqual([holder.token]);
    fs.rmSync(lockFile(dir));
    await run;
    expect(ran).toBe(true);
  });

  it('takes over a lock whose process has ended, or one naming this process that no run here holds', async () => {
    for (const stale of [owner({ pid: deadPid() }), owner({ pid: process.pid })]) {
      const dir = tmp();
      lockWith(dir, stale);
      expect(staleDirLock(stale)).toBe(true);
      expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 1000 })).toBe('ran');
      expect(fs.readdirSync(dir)).toEqual([]);
    }
  });

  it.runIf(LINUX)('tells a reused pid by its start time, and does not judge a pid of another PID namespace', () => {
    // the parent process runs: with its own start time it holds the lock, with another one its pid was reused
    expect(staleDirLock(owner())).toBe(false);
    expect(staleDirLock(owner({ started: '1' }))).toBe(true);
    // a pid of another namespace means nothing here, even one that is not running in this one
    expect(staleDirLock(owner({ pid: deadPid(), pidNs: 'pid:[1]' }))).toBe(false);
    expect(staleDirLock(owner({ pid: deadPid() }))).toBe(true);
  });

  it('does not take over a holder on another host or an unreadable lock: it fails after the longest wait, naming the lock', async () => {
    for (const content of [JSON.stringify(owner({ pid: deadPid(), host: 'another-host' })), '{"pid":', JSON.stringify(owner({ pid: deadPid(), token: 'not-a-uuid' }))]) {
      const dir = tmp();
      fs.writeFileSync(lockFile(dir), content);
      let ran = false;
      await expect(withDirLock(dir, async () => (ran = true), { pollMs: 10, maxWaitMs: 60 })).rejects.toThrow(`remove ${lockFile(dir)}`);
      expect(ran).toBe(false);
      expect(fs.readFileSync(lockFile(dir), 'utf8')).toBe(content);
    }
  });

  it("removes only its own lock: a lock that is no longer the run's is left in place", async () => {
    const dir = tmp();
    const other = owner();
    await withDirLock(dir, async () => lockWith(dir, other));
    expect(tokenIn(lockFile(dir))).toBe(other.token);
  });

  it('breaks a stale lock only while it still carries the stale token, and only one breaker at a time', () => {
    const dir = tmp();
    // a waiter whose view is out of date: the stale lock it saw is gone and a live run holds the directory now
    const live = owner();
    lockWith(dir, live);
    expect(breakStaleDirLock(dir, crypto.randomUUID())).toBe(false);
    expect(tokenIn(lockFile(dir))).toBe(live.token);
    // the stale lock is still there: it is removed
    const stale = owner({ pid: deadPid() });
    lockWith(dir, stale);
    expect(breakStaleDirLock(dir, stale.token)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual([]);
    // another breaker, still running, is at it: left alone
    lockWith(dir, stale);
    lockWith(dir, owner(), `${DIR_LOCK_FILE}.break-${stale.token}`);
    expect(breakStaleDirLock(dir, stale.token)).toBe(false);
    expect(tokenIn(lockFile(dir))).toBe(stale.token);
    // that breaker ended in the middle: its marker is taken away first, then the lock
    lockWith(dir, owner({ pid: deadPid() }), `${DIR_LOCK_FILE}.break-${stale.token}`);
    expect(breakStaleDirLock(dir, stale.token)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([DIR_LOCK_FILE]);
    expect(breakStaleDirLock(dir, stale.token)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('takes over through a breaker that ended, and removes the files ended processes left beside the lock', async () => {
    const dir = tmp();
    const stale = owner({ pid: deadPid() });
    lockWith(dir, stale);
    lockWith(dir, owner({ pid: deadPid() }), `${DIR_LOCK_FILE}.break-${stale.token}`);
    const leftOver = owner({ pid: deadPid() });
    lockWith(dir, leftOver, `${DIR_LOCK_FILE}.${leftOver.token}`);
    const writing = owner();
    lockWith(dir, writing, `${DIR_LOCK_FILE}.${writing.token}`);
    fs.writeFileSync(path.join(dir, 'appearance.json'), '{}');
    expect(await withDirLock(dir, async () => fs.readdirSync(dir).sort(), { pollMs: 10, maxWaitMs: 1000 })).toEqual([DIR_LOCK_FILE, `${DIR_LOCK_FILE}.${writing.token}`, 'appearance.json'].sort());
    expect(fs.readdirSync(dir).sort()).toEqual([`${DIR_LOCK_FILE}.${writing.token}`, 'appearance.json'].sort());
  });

  it('works on a file system without hard links: the lock is created exclusively', async () => {
    vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    });
    const dir = tmp();
    await withDirLock(dir, async () => {
      expect(tokenIn(lockFile(dir))).toMatch(/^[0-9a-f-]{36}$/);
      expect(fs.readdirSync(dir)).toEqual([DIR_LOCK_FILE]);
      await expect(withDirLock(dir, async () => 'second', { pollMs: 5, maxWaitMs: 30 })).rejects.toThrow('locked by pid');
    });
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(fs.linkSync).toHaveBeenCalled();
  });

  it('keeps runs in separate processes apart', async () => {
    const dir = tmp();
    const log = path.join(dir, 'log');
    // a run in a child process: tells when it starts waiting, then logs its start and end while it holds the lock
    const child = path.join(tmp(), 'child.mts');
    fs.writeFileSync(
      child,
      [
        `import fs from 'node:fs';`,
        `import { withDirLock } from ${JSON.stringify(lockModule)};`,
        `const [dir, log, name] = process.argv.slice(2);`,
        `await withDirLock(dir, async () => {`,
        `  fs.appendFileSync(log, 'start ' + name + '\\n');`,
        `  await new Promise((r) => setTimeout(r, 300));`,
        `  fs.appendFileSync(log, 'end ' + name + '\\n');`,
        `}, { pollMs: 20, onWait: () => fs.appendFileSync(log, 'wait ' + name + '\\n') });`,
        '',
      ].join('\n'),
    );
    const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
    // this process holds the directory until both children wait for it, so the two then race for it
    const children = await withDirLock(dir, async () => {
      const exits = ['a', 'b'].map((name) => exited(spawn(tsx, [child, dir, log, name], { stdio: 'inherit' })));
      for (let i = 0; i < 300 && lines().length < 2; i++) await sleep(50);
      expect(lines().sort()).toEqual(['wait a', 'wait b']);
      return exits;
    });
    expect(await Promise.all(children)).toEqual([0, 0]);
    const runs = lines().slice(2);
    expect(runs).toHaveLength(4);
    // one child's start and end, then the other's: never two starts in a row
    expect([runs[0]!.split(' ')[0], runs[1], runs[2]!.split(' ')[0], runs[3]]).toEqual(['start', runs[0]!.replace('start', 'end'), 'start', runs[2]!.replace('start', 'end')]);
    expect(fs.existsSync(lockFile(dir))).toBe(false);
  }, 30_000);

  it('lets one run in when several processes find the same stale lock at the same moment', async () => {
    // each of 4 processes, for each trial directory (all holding a lock left by an ended process), waits for the
    // trial's moment on the clock, then runs in the directory; a run makes a file exclusively, so two at once show
    const root = tmp();
    const [contenders, trials, gapMs] = [4, 30, 120];
    for (let k = 0; k < trials; k++) {
      fs.mkdirSync(path.join(root, `t${k}`));
      lockWith(path.join(root, `t${k}`), owner({ pid: deadPid() }));
    }
    const child = path.join(tmp(), 'contender.mts');
    fs.writeFileSync(
      child,
      [
        `import fs from 'node:fs';`,
        `import path from 'node:path';`,
        `import { withDirLock } from ${JSON.stringify(lockModule)};`,
        `const [root, base, gap, trials, name] = process.argv.slice(2);`,
        `const tick = new Int32Array(new SharedArrayBuffer(4));`,
        `for (let k = 0; k < Number(trials); k++) {`,
        `  const dir = path.join(root, 't' + k);`,
        `  const at = Number(base) + k * Number(gap);`,
        `  if (at - Date.now() > 3) Atomics.wait(tick, 0, 0, at - Date.now() - 3);`,
        `  while (Date.now() < at) {}`,
        `  await withDirLock(dir, async () => {`,
        `    try { fs.writeFileSync(path.join(dir, 'in-use'), name, { flag: 'wx' }); }`,
        `    catch { fs.appendFileSync(path.join(root, 'overlaps'), 't' + k + ' ' + name + '\\n'); return; }`,
        `    fs.appendFileSync(path.join(dir, 'runs'), name + '\\n');`,
        `    await new Promise((r) => setTimeout(r, 10));`,
        `    fs.rmSync(path.join(dir, 'in-use'));`,
        `  }, { pollMs: 5, maxWaitMs: 10_000 });`,
        `}`,
        '',
      ].join('\n'),
    );
    const base = Date.now() + 4000;
    const exits = Array.from({ length: contenders }, (_, i) => exited(spawn(tsx, [child, root, String(base), String(gapMs), String(trials), `p${i}`], { stdio: 'inherit' })));
    expect(await Promise.all(exits)).toEqual(Array(contenders).fill(0));
    expect(fs.existsSync(path.join(root, 'overlaps')) ? fs.readFileSync(path.join(root, 'overlaps'), 'utf8') : '').toBe('');
    for (let k = 0; k < trials; k++) {
      const d = path.join(root, `t${k}`);
      expect(fs.readFileSync(path.join(d, 'runs'), 'utf8').trim().split('\n').sort()).toEqual(['p0', 'p1', 'p2', 'p3']);
      expect(fs.readdirSync(d)).toEqual(['runs']);
    }
  }, 60_000);
});
