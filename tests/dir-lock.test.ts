// The directory lock shared by processes (src/pipeline/dir-lock.ts): one run at a time in a directory, a lock whose
// process has certainly ended is taken over by one waiter only, a live or unknown holder is waited for, and a run removes
// only its own lock.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { threadId } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  breakStaleDirLock,
  DIR_LOCK_FILE,
  dirLockHolder,
  dirLockOwnerEnded,
  processStart,
  staleDirLock,
  withDirLock,
  withDirLockShort,
  withDirLockSync,
  type DirLockOwner,
} from '../src/pipeline/dir-lock.js';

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
/** a process that has ended: its pid and, on Linux, when it started, so a pid reused meanwhile reads as another process */
const deadHolder = (): Pick<DirLockOwner, 'pid' | 'started'> => {
  const stat = `let s = ''; try { s = require('fs').readFileSync('/proc/self/stat', 'utf8'); } catch {} process.stdout.write(s && s.slice(s.lastIndexOf(')') + 2).split(' ')[19]);`;
  const child = spawnSync(process.execPath, ['-e', stat], { encoding: 'utf8' });
  return { pid: child.pid!, ...(child.stdout ? { started: child.stdout } : {}) };
};
/** a file last changed a minute ago */
const aged = (file: string) => fs.utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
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

  it('an aborted signal ends the wait with its reason: the holder keeps its lock, and the run never starts', async () => {
    const dir = tmp();
    const holder = owner();
    lockWith(dir, holder);
    let ran = false;
    const stop = new AbortController();
    const reason = new Error('cancelled by the test');
    const waiting = withDirLock(dir, async () => (ran = true), { pollMs: 10, maxWaitMs: 10_000, signal: stop.signal, onWait: () => stop.abort(reason) });
    await expect(waiting).rejects.toBe(reason);
    expect(tokenIn(lockFile(dir))).toBe(holder.token);
    // aborted before it is asked for: a free lock is not taken either
    fs.rmSync(lockFile(dir));
    await expect(withDirLock(dir, async () => (ran = true), { signal: stop.signal })).rejects.toBe(reason);
    expect([ran, fs.readdirSync(dir)]).toEqual([false, []]);
  });

  it('tells onWait of the first live holder it reads after a lock it could not read, so a caller can still refuse to wait', async () => {
    // a lock being written (not JSON yet, just changed): unreadable, then the live run that wrote it
    const dir = tmp();
    fs.writeFileSync(lockFile(dir), '{"pid": 1');
    const waits: Array<string | undefined> = [];
    let ran = false;
    const run = withDirLock(dir, async () => (ran = true), { pollMs: 10, onWait: (h) => waits.push(h?.token) });
    for (let i = 0; i < 300 && !waits.length; i++) await sleep(10);
    expect(waits).toEqual([undefined]);
    const holder = owner();
    lockWith(dir, holder);
    for (let i = 0; i < 300 && waits.length < 2; i++) await sleep(10);
    expect(waits).toEqual([undefined, holder.token]);
    // told once of a readable holder: the next one it meets is not told again
    lockWith(dir, owner());
    await sleep(60);
    expect(waits).toEqual([undefined, holder.token]);
    expect(ran).toBe(false);
    fs.rmSync(lockFile(dir));
    await run;
    expect(ran).toBe(true);
    // a caller that refuses to wait for a live run (runPipeline) fails as soon as it reads one, not at the bound
    const busy = tmp();
    fs.writeFileSync(lockFile(busy), '{"pid": 1');
    const t0 = Date.now();
    const refused = withDirLock(busy, async () => 'ran', {
      pollMs: 10,
      maxWaitMs: 10_000,
      onWait: (h) => {
        if (h) throw new Error(`busy: pid ${h.pid}`);
      },
    });
    await sleep(50);
    lockWith(busy, holder);
    await expect(refused).rejects.toThrow(`busy: pid ${holder.pid}`);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('bounds its waits by the time that has passed, not by the wall clock (a clock step during the wait)', async () => {
    const dir = tmp();
    const holder = owner();
    lockWith(dir, holder);
    const now = Date.now.bind(Date);
    /** the wall clock: stepped by `step` ms after the first time it is read */
    const stepClock = (step: number) => {
      let read = false;
      vi.spyOn(Date, 'now').mockImplementation(() => {
        const t = now() + (read ? step : 0);
        read = true;
        return t;
      });
    };
    const timed = async (wait: () => unknown) => {
      const t0 = performance.now();
      let error: unknown;
      try {
        await wait();
      } catch (e) {
        error = e;
      }
      return { error: (error as Error | undefined)?.message ?? '', ms: performance.now() - t0 };
    };
    // stepped back: each wait still ends after about its bound (the signal handler's synchronous wait blocks the thread)
    for (const wait of [
      () => withDirLockSync(dir, () => 'ran', { maxWaitMs: 200, pollMs: 20 }),
      () => withDirLockShort(dir, () => 'ran', { maxWaitMs: 200, pollMs: 20 }),
      () => withDirLock(dir, async () => 'ran', { maxWaitMs: 200, pollMs: 20 }),
    ]) {
      stepClock(-5_000);
      const r = await timed(wait);
      vi.restoreAllMocks();
      expect(r.error).toContain(`locked by pid ${holder.pid}`);
      expect(r.ms).toBeGreaterThanOrEqual(150);
      expect(r.ms).toBeLessThan(3_000);
    }
    // stepped forward: no wait ends early
    stepClock(60_000);
    const r = await timed(() => withDirLockShort(dir, () => 'ran', { maxWaitMs: 300, pollMs: 20 }));
    expect(r.error).toContain(`locked by pid ${holder.pid}`);
    expect(r.ms).toBeGreaterThanOrEqual(250);
  });

  it('takes over a lock whose process has ended, or one naming this process that no run here holds', async () => {
    for (const stale of [owner(deadHolder()), owner({ pid: process.pid, thread: threadId })]) {
      const dir = tmp();
      lockWith(dir, stale);
      expect(staleDirLock(stale)).toBe(true);
      expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 1000 })).toBe('ran');
      expect(fs.readdirSync(dir)).toEqual([]);
    }
  });

  it('tells onWait only of a holder that has not ended: a lock being taken over is retried, its new holder is told', async () => {
    // a stale lock, and beside it the marker of a breaker that ended in the middle: the first try only takes the marker
    // away, the next one takes the lock over; nothing is waited for
    const dir = tmp();
    const stale = owner(deadHolder());
    lockWith(dir, stale);
    lockWith(dir, owner(deadHolder()), `${DIR_LOCK_FILE}.break-${stale.token}`);
    const waits: Array<string | undefined> = [];
    expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 1000, onWait: (h) => waits.push(h?.token) })).toBe('ran');
    expect(waits).toEqual([]);
    // another breaker, still running, is taking the stale lock over: the run told is the one that then holds the lock
    lockWith(dir, stale);
    const marker = path.join(dir, `${DIR_LOCK_FILE}.break-${stale.token}`);
    lockWith(dir, owner(), path.basename(marker));
    let ran = false;
    const run = withDirLock(dir, async () => (ran = true), { pollMs: 10, onWait: (h) => waits.push(h?.token) });
    await sleep(60);
    expect(waits).toEqual([]);
    const taker = owner();
    lockWith(dir, taker);
    fs.rmSync(marker);
    for (let i = 0; i < 300 && !waits.length; i++) await sleep(10);
    expect(waits).toEqual([taker.token]);
    expect(ran).toBe(false);
    fs.rmSync(lockFile(dir));
    await run;
    expect(ran).toBe(true);
  });

  it.runIf(LINUX)('tells a reused pid by its start time, and does not judge a pid of another PID namespace', () => {
    // the parent process runs: with its own start time it holds the lock, with another one its pid was reused
    expect(staleDirLock(owner())).toBe(false);
    expect(staleDirLock(owner({ started: '1' }))).toBe(true);
    // a pid of another namespace means nothing here, even one that is not running in this one
    expect(staleDirLock(owner({ ...deadHolder(), pidNs: 'pid:[1]' }))).toBe(false);
    expect(staleDirLock(owner(deadHolder()))).toBe(true);
  });

  it.runIf(LINUX)('takes over a lock whose process has ended but was never reaped (a zombie), not one with a thread left', async () => {
    // a Node parent starts a child, then blocks reading its stdin: its event loop does not run, so it does not reap the
    // child, which ends and stays a zombie until the parent's stdin is closed
    const make = "const c = require('child_process').spawn(process.execPath, ['-e', '']); process.stdout.write(c.pid + '\\n'); require('fs').readSync(0, Buffer.alloc(1));";
    const parent = spawn(process.execPath, ['-e', make], { stdio: ['pipe', 'pipe', 'inherit'] });
    const parentExited = exited(parent);
    try {
      const pid = Number(await new Promise<string>((resolve) => parent.stdout!.once('data', (d) => resolve(String(d).trim()))));
      const state = () => {
        try {
          const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
          return s.slice(s.lastIndexOf(')') + 2).split(' ')[0];
        } catch {
          return 'gone (reaped)';
        }
      };
      // its main thread reads Z while its other threads still end: wait until none is left
      const threads = () => (fs.existsSync(`/proc/${pid}/task`) ? fs.readdirSync(`/proc/${pid}/task`).length : 0);
      for (let i = 0; i < 500 && (state() !== 'Z' || threads() !== 1); i++) await sleep(20);
      expect([state(), threads()]).toEqual(['Z', 1]);
      expect(() => process.kill(pid, 0)).not.toThrow(); // it still takes signal 0, with its own start time
      const zombie = owner({ pid });
      expect(zombie.started).toBeDefined();
      expect(staleDirLock(zombie)).toBe(true);
      const dir = tmp();
      lockWith(dir, zombie);
      expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 1000 })).toBe('ran');
      expect(fs.readdirSync(dir)).toEqual([]);
      // a process whose main thread has ended while another thread runs reads Z as well: it has not ended
      const readdirSync = fs.readdirSync;
      vi.spyOn(fs, 'readdirSync').mockImplementation(((file: fs.PathLike, opts?: unknown) =>
        file === `/proc/${pid}/task` ? [String(pid), String(pid + 1)] : readdirSync(file, opts as BufferEncoding)) as typeof fs.readdirSync);
      expect(staleDirLock(zombie)).toBe(false);
      // and one whose threads cannot be listed (no file descriptors left) is not judged ended either
      vi.mocked(fs.readdirSync).mockImplementation(((file: fs.PathLike, opts?: unknown) => {
        if (file === `/proc/${pid}/task`) throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
        return readdirSync(file, opts as BufferEncoding);
      }) as typeof fs.readdirSync);
      expect(staleDirLock(zombie)).toBe(false);
    } finally {
      vi.restoreAllMocks();
      parent.stdin!.end();
      await parentExited;
    }
  });

  it("waits for a lock held by another thread of this process; judges only this thread's own", () => {
    expect(staleDirLock(owner({ pid: process.pid, thread: threadId + 1 }))).toBe(false);
    expect(staleDirLock(owner({ pid: process.pid, thread: threadId }))).toBe(true);
    // an earlier process that had this pid (another start time) has ended, whatever thread held its lock
    if (LINUX) expect(staleDirLock(owner({ pid: process.pid, thread: threadId + 1, started: '1' }))).toBe(true);
  });

  it('does not take over a holder on another host or a fresh unreadable lock: it fails after the longest wait, naming the lock', async () => {
    for (const content of [JSON.stringify(owner({ ...deadHolder(), host: 'another-host' })), '{"pid":', JSON.stringify(owner({ ...deadHolder(), token: 'not-a-uuid' }))]) {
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

  it('gives the run its lock owner, so a record can name the run, and tells when the run of a recorded owner has ended', async () => {
    const dir = tmp();
    expect(dirLockHolder(dir)).toBeUndefined();
    const mine = await withDirLock(dir, async (o) => {
      expect(dirLockHolder(dir)).toEqual(o);
      // this process's run, while it runs, and another live process on this host: not ended, whatever the lock says
      expect(dirLockOwnerEnded(o, undefined)).toBe(false);
      expect(dirLockOwnerEnded(owner(), o)).toBe(false);
      return o;
    });
    expect([mine.pid, mine.host]).toEqual([process.pid, os.hostname()]);
    // ended: a run of this process that no longer holds its lock, and a process on this host that has ended
    expect(dirLockOwnerEnded(mine, undefined)).toBe(true);
    expect(dirLockOwnerEnded(owner(deadHolder()), undefined)).toBe(true);
    // another host: its pid cannot be checked here, so it runs only while it holds the lock
    const elsewhere = owner({ ...deadHolder(), host: 'another-host' });
    expect(dirLockOwnerEnded(elsewhere, { ...elsewhere })).toBe(false);
    expect(dirLockOwnerEnded(elsewhere, owner())).toBe(true);
    expect(dirLockOwnerEnded(elsewhere, undefined)).toBe(true);
  });

  // Regression (Graphify review of pull request 7): a lock that is there but cannot be read read as no lock, so the run
  // of an owner whose pid cannot be checked from here counted as ended while its lock might still be the one it took.
  it('tells a lock that cannot be read from no lock: a run it cannot check has not ended while one is there', () => {
    const dir = tmp();
    const elsewhere = owner({ ...deadHolder(), host: 'another-host' });
    const otherNamespace = owner({ ...deadHolder(), pidNs: 'pid:[1]' });
    const readFileSync = fs.readFileSync;
    const unreadable = (code: string) =>
      vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, opts?: unknown) => {
        if (file === lockFile(dir)) throw Object.assign(new Error(code), { code });
        return readFileSync(file, opts as BufferEncoding);
      }) as typeof fs.readFileSync);
    const written = (content: string) => () => fs.writeFileSync(lockFile(dir), content);
    const failing = (code: string) => () => {
      lockWith(dir, elsewhere);
      unreadable(code);
    };
    // first the run's own lock, which it may still hold: in a format this version does not read, another user's, one
    // whose read fails; then locks the next run waits for as well: empty or cut short a moment ago (being written, or
    // damaged just now), of another format with another token
    const cases: Array<[string, () => void]> = [
      ['its own lock, of another format', written(JSON.stringify({ ...elsewhere, pid: String(elsewhere.pid) }))],
      ["its own lock, another user's (EACCES)", failing('EACCES')],
      ['its own lock, a read that fails (EIO)', failing('EIO')],
      ['empty a moment ago', written('')],
      ['cut short a moment ago', written('{"pid":')],
      ['of another format, with another token', written(JSON.stringify({ ...elsewhere, token: 'not-a-uuid' }))],
    ];
    for (const [name, make] of cases) {
      make();
      const holder = dirLockHolder(dir);
      expect(dirLockOwnerEnded(elsewhere, holder), `another host, ${name}`).toBe(false);
      expect(dirLockOwnerEnded(otherNamespace, holder), `another PID namespace, ${name}`).toBe(false);
      expect(holder, name).toBeNull();
      vi.restoreAllMocks();
    }
    // no lock: ended; on this host and in this PID namespace its pid decides, whatever the lock reads
    fs.rmSync(lockFile(dir));
    expect(dirLockHolder(dir)).toBeUndefined();
    expect(dirLockOwnerEnded(elsewhere, dirLockHolder(dir))).toBe(true);
    expect(dirLockOwnerEnded(otherNamespace, dirLockHolder(dir))).toBe(true);
    expect(dirLockHolder(path.join(dir, 'missing'))).toBeUndefined();
    expect(dirLockOwnerEnded(owner(deadHolder()), null)).toBe(true);
    expect(dirLockOwnerEnded(owner(), null)).toBe(false);
  });

  it('breaks a stale lock only while it still carries the stale token, and only one breaker at a time', () => {
    const dir = tmp();
    // a waiter whose view is out of date: the stale lock it saw is gone and a live run holds the directory now
    const live = owner();
    lockWith(dir, live);
    expect(breakStaleDirLock(dir, crypto.randomUUID())).toBe(false);
    expect(tokenIn(lockFile(dir))).toBe(live.token);
    // the stale lock is still there: it is removed
    const stale = owner(deadHolder());
    lockWith(dir, stale);
    expect(breakStaleDirLock(dir, stale.token)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual([]);
    // another breaker, still running, is at it: left alone
    lockWith(dir, stale);
    lockWith(dir, owner(), `${DIR_LOCK_FILE}.break-${stale.token}`);
    expect(breakStaleDirLock(dir, stale.token)).toBe(false);
    expect(tokenIn(lockFile(dir))).toBe(stale.token);
    // that breaker ended in the middle: its marker is taken away first, then the lock
    lockWith(dir, owner(deadHolder()), `${DIR_LOCK_FILE}.break-${stale.token}`);
    expect(breakStaleDirLock(dir, stale.token)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([DIR_LOCK_FILE]);
    expect(breakStaleDirLock(dir, stale.token)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('takes over through a breaker that ended, and removes the files ended processes left beside the lock', async () => {
    const dir = tmp();
    const stale = owner(deadHolder());
    lockWith(dir, stale);
    lockWith(dir, owner(deadHolder()), `${DIR_LOCK_FILE}.break-${stale.token}`);
    const leftOver = owner(deadHolder());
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

  it('takes over a lock or break marker its creator never wrote (no hard links), once it has stayed unwritten for a while', async () => {
    for (const content of ['', '{"pid":']) {
      // created a moment ago: it may still be written, so it is waited for
      const dir = tmp();
      fs.writeFileSync(lockFile(dir), content);
      await expect(withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 60 })).rejects.toThrow('an unreadable holder');
      // still unwritten long after any creation: its creator ended in between
      aged(lockFile(dir));
      expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 1000 })).toBe('ran');
      expect(fs.readdirSync(dir)).toEqual([]);
    }
    // an unwritten break marker beside a stale lock: waited for while it may still be written, then taken away
    const dir = tmp();
    const stale = owner(deadHolder());
    lockWith(dir, stale);
    const marker = path.join(dir, `${DIR_LOCK_FILE}.break-${stale.token}`);
    fs.writeFileSync(marker, '');
    await expect(withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 60 })).rejects.toThrow(`locked by pid ${stale.pid}`);
    aged(marker);
    // an unwritten aside file is removed by the next run once it is old, not while it may still be written
    const [old, recent] = [crypto.randomUUID(), crypto.randomUUID()].map((t) => path.join(dir, `${DIR_LOCK_FILE}.${t}`));
    fs.writeFileSync(old!, '');
    aged(old!);
    fs.writeFileSync(recent!, '');
    expect(await withDirLock(dir, async () => fs.readdirSync(dir).sort(), { pollMs: 10, maxWaitMs: 1000 })).toEqual([DIR_LOCK_FILE, path.basename(recent!)].sort());
    expect(fs.readdirSync(dir)).toEqual([path.basename(recent!)]);
  });

  it("waits for a lock it cannot read, however old (another user's, no file descriptors left)", async () => {
    const dir = tmp();
    lockWith(dir, owner());
    aged(lockFile(dir));
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, opts?: unknown) => {
      if (file === lockFile(dir)) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return readFileSync(file, opts as BufferEncoding);
    }) as typeof fs.readFileSync);
    await expect(withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 60 })).rejects.toThrow('an unreadable holder');
    vi.restoreAllMocks();
    expect(fs.readdirSync(dir)).toEqual([DIR_LOCK_FILE]);
  });

  it('leaves an unwritten lock alone if it is written while being taken over', async () => {
    const dir = tmp();
    fs.writeFileSync(lockFile(dir), '');
    aged(lockFile(dir));
    // its creator writes it just as a waiter has made the marker to take it over: the waiter reads it again and waits
    const live = owner();
    const linkSync = fs.linkSync;
    vi.spyOn(fs, 'linkSync').mockImplementation((from: fs.PathLike, to: fs.PathLike) => {
      if (path.basename(String(to)).startsWith(`${DIR_LOCK_FILE}.break-half-`) && !fs.readFileSync(lockFile(dir), 'utf8')) lockWith(dir, live);
      return linkSync(from, to);
    });
    await expect(withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 60 })).rejects.toThrow(`locked by pid ${live.pid}`);
    expect(tokenIn(lockFile(dir))).toBe(live.token);
  });

  it('takes over a chain of unwritten break markers, each named by the inode of the file it breaks', async () => {
    const dir = tmp();
    fs.writeFileSync(lockFile(dir), '');
    aged(lockFile(dir));
    let target = lockFile(dir);
    for (let i = 0; i < 3; i++) {
      const st = fs.statSync(target);
      const marker = path.join(dir, `${DIR_LOCK_FILE}.break-half-${st.dev}-${st.ino}`);
      fs.writeFileSync(marker, '');
      aged(marker);
      target = marker;
    }
    expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 1000 })).toBe('ran');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('takes over through a breaker that ended between creating its marker and writing it (no hard links)', async () => {
    const dir = tmp();
    fs.writeFileSync(lockFile(dir), '');
    aged(lockFile(dir));
    // a waiter on a file system without hard links ends right after it created its break marker exclusively
    vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    });
    // (it ends inside the exclusive creation, before it can write or remove the file)
    const openSync = fs.openSync;
    vi.spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
      const fd = openSync(file, flags, mode);
      if (path.basename(String(file)).startsWith(`${DIR_LOCK_FILE}.break-`) && flags === 'wx') {
        fs.closeSync(fd);
        throw new Error('ended');
      }
      return fd;
    }) as typeof fs.openSync);
    await expect(withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 1000 })).rejects.toThrow('ended');
    vi.restoreAllMocks();
    const markers = fs.readdirSync(dir).filter((f) => f.startsWith(`${DIR_LOCK_FILE}.break-`));
    expect(markers).toHaveLength(1);
    aged(path.join(dir, markers[0]!));
    // the next waiter takes its unwritten marker away, then the unwritten lock
    expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 1000 })).toBe('ran');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('removes the file it writes aside when writing it fails', async () => {
    const dir = tmp();
    const writeFileSync = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, data: string, opts?: fs.WriteFileOptions) => {
      if (/\.run\.lock\.[0-9a-f-]{36}$/.test(String(file))) {
        writeFileSync(file, data.slice(0, 5));
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      }
      return writeFileSync(file, data, opts);
    }) as typeof fs.writeFileSync);
    await expect(withDirLock(dir, async () => 'ran')).rejects.toThrow('no space left on device');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('removes the lock it created exclusively when writing it fails (no hard links), but not a file put in its place', async () => {
    // no hard links: the lock is created exclusively, then written through its file descriptor, which runs out of space
    // part-way (after `meanwhile`, if given)
    const failingWrite = (meanwhile?: () => void) => {
      vi.spyOn(fs, 'linkSync').mockImplementation(() => {
        throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
      });
      const writeFileSync = fs.writeFileSync;
      vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, data: string, opts?: fs.WriteFileOptions) => {
        if (typeof file !== 'number') return writeFileSync(file, data, opts);
        writeFileSync(file, data.slice(0, 5));
        meanwhile?.();
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      }) as typeof fs.writeFileSync);
    };
    const dir = tmp();
    failingWrite();
    await expect(withDirLock(dir, async () => 'ran')).rejects.toThrow('no space left on device');
    // nothing left behind: the next run starts at once rather than waiting for the unwritten file to age
    expect(fs.readdirSync(dir)).toEqual([]);
    vi.restoreAllMocks();
    expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 100 })).toBe('ran');
    // the file at the lock's path is no longer the one this run created (another run has put its own lock there): left
    const live = owner();
    failingWrite(() => {
      fs.unlinkSync(lockFile(dir));
      lockWith(dir, live);
    });
    await expect(withDirLock(dir, async () => 'ran')).rejects.toThrow('no space left on device');
    vi.restoreAllMocks();
    expect(tokenIn(lockFile(dir))).toBe(live.token);
  });

  it('keeps a synced lock whose close fails, and fails leaving no lock of its own when the write fails at sync or at an unsynced close (no hard links)', async () => {
    // no hard links: the lock is created exclusively and written through its file descriptor; `syncError` makes syncing it
    // fail with that code, and closing it fails (unless `closeFails` is false), after really closing it and running
    // `afterClose`; `fstatFails` makes fstat of it fail; `sameInode` makes lstat of the lock path report the inode it
    // was created with (as a file system that gives a freed inode number straight to the next file does); `closes.twice`
    // counts closes of a lock descriptor already closed (its number not reused meanwhile)
    const failingFinish = (dir: string, opts: { syncError?: string; closeFails?: boolean; afterClose?: () => void; fstatFails?: boolean; sameInode?: boolean } = {}) => {
      const { syncError, closeFails = true, afterClose, fstatFails = false, sameInode = false } = opts;
      vi.spyOn(fs, 'linkSync').mockImplementation(() => {
        throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
      });
      const [openSync, fsyncSync, closeSync, fstatSync, lstatSync] = [fs.openSync, fs.fsyncSync, fs.closeSync, fs.fstatSync, fs.lstatSync];
      const [lockFds, closedLockFds] = [new Set<number>(), new Set<number>()];
      let created: fs.Stats | undefined;
      vi.spyOn(fs, 'openSync').mockImplementation((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode | null) => {
        const fd = openSync(file, flags, mode);
        closedLockFds.delete(fd);
        // the lock's own exclusive creation, not a file another run writes in its place
        if (file === lockFile(dir) && flags === 'wx') {
          lockFds.add(fd);
          created = fstatSync(fd);
        }
        return fd;
      });
      if (sameInode)
        vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike, o?: fs.StatSyncOptions) => (file === lockFile(dir) && created ? created : lstatSync(file, o))) as typeof fs.lstatSync);
      vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, o?: fs.StatSyncOptions) => {
        if (fstatFails && lockFds.has(fd)) throw Object.assign(new Error('input/output error'), { code: 'EIO' });
        return fstatSync(fd, o);
      }) as typeof fs.fstatSync);
      vi.spyOn(fs, 'fsyncSync').mockImplementation((fd: number) => {
        fsyncSync(fd);
        if (syncError && lockFds.has(fd)) throw Object.assign(new Error(`fsync failed: ${syncError}`), { code: syncError });
      });
      const closes = { n: 0, twice: 0 };
      vi.spyOn(fs, 'closeSync').mockImplementation((fd: number) => {
        if (closedLockFds.has(fd)) closes.twice++;
        closeSync(fd);
        // a closed descriptor's number may be reused for another file
        if (!lockFds.delete(fd)) return;
        closedLockFds.add(fd);
        closes.n++;
        afterClose?.();
        if (!closeFails) return;
        throw Object.assign(new Error('input/output error'), { code: 'EIO' });
      });
      return closes;
    };
    // written and synced, then closing it fails: the lock stands, the run runs, and the lock is released after it
    let dir = tmp();
    let closes = failingFinish(dir);
    expect(await withDirLock(dir, async () => (fs.existsSync(lockFile(dir)) ? 'ran holding it' : 'ran unheld'))).toBe('ran holding it');
    vi.restoreAllMocks();
    expect([closes.n, closes.twice]).toEqual([1, 0]);
    expect(fs.readdirSync(dir)).toEqual([]);
    // syncing it fails (a write the file system reports late): it fails like the write, with that error rather than the
    // close's, closed once (a second close could close another file given the same number), and nothing is left held by
    // this live process
    dir = tmp();
    closes = failingFinish(dir, { syncError: 'ENOSPC' });
    await expect(withDirLock(dir, async () => 'ran')).rejects.toThrow('fsync failed: ENOSPC');
    vi.restoreAllMocks();
    expect([closes.n, closes.twice]).toEqual([1, 0]);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 100 })).toBe('ran');
    // a file system that cannot sync (fsync(2) reports EINVAL or EROFS for a file that does not support it): the lock is
    // created, held while the run runs and released after it, as it was before the lock was synced
    for (const code of ['EINVAL', 'EROFS']) {
      dir = tmp();
      closes = failingFinish(dir, { syncError: code, closeFails: false });
      expect(await withDirLock(dir, async () => (fs.existsSync(lockFile(dir)) ? 'ran holding it' : 'ran unheld'))).toBe('ran holding it');
      vi.restoreAllMocks();
      expect([closes.n, closes.twice]).toEqual([1, 0]);
      expect(fs.readdirSync(dir)).toEqual([]);
    }
    // ... where closing it is then the only report of a write that failed: it fails like the write, and nothing is left
    // held by this live process
    dir = tmp();
    closes = failingFinish(dir, { syncError: 'EINVAL' });
    await expect(withDirLock(dir, async () => 'ran')).rejects.toThrow('input/output error');
    vi.restoreAllMocks();
    expect([closes.n, closes.twice]).toEqual([1, 0]);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 100 })).toBe('ran');
    // ... but a lock another run has put in its place by then (its inode number may be the one just freed) is left
    const live = owner();
    dir = tmp();
    closes = failingFinish(dir, {
      syncError: 'EINVAL',
      sameInode: true,
      afterClose: () => {
        fs.unlinkSync(lockFile(dir));
        lockWith(dir, live);
      },
    });
    await expect(withDirLock(dir, async () => 'ran')).rejects.toThrow('input/output error');
    vi.restoreAllMocks();
    expect([closes.n, closes.twice]).toEqual([1, 0]);
    expect(tokenIn(lockFile(dir))).toBe(live.token);
    // ... and so is one another run has created but not yet written (it cannot be told from this run's by its inode)
    dir = tmp();
    closes = failingFinish(dir, {
      syncError: 'EINVAL',
      sameInode: true,
      afterClose: () => {
        fs.unlinkSync(lockFile(dir));
        fs.writeFileSync(lockFile(dir), '');
      },
    });
    await expect(withDirLock(dir, async () => 'ran')).rejects.toThrow('input/output error');
    vi.restoreAllMocks();
    expect([closes.n, closes.twice]).toEqual([1, 0]);
    expect(fs.readFileSync(lockFile(dir), 'utf8')).toBe('');
    // this run's own lock cut short (the write the close reports) still holds its token, so it is removed
    dir = tmp();
    closes = failingFinish(dir, {
      syncError: 'EINVAL',
      afterClose: () => {
        const text = fs.readFileSync(lockFile(dir), 'utf8');
        fs.writeFileSync(lockFile(dir), text.slice(0, -1));
      },
    });
    await expect(withDirLock(dir, async () => 'ran')).rejects.toThrow('input/output error');
    vi.restoreAllMocks();
    expect([closes.n, closes.twice]).toEqual([1, 0]);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 100 })).toBe('ran');
    // the lock is told by its token, not by an fstat of its descriptor: one that fails changes nothing
    dir = tmp();
    closes = failingFinish(dir, { syncError: 'EINVAL', fstatFails: true });
    await expect(withDirLock(dir, async () => 'ran')).rejects.toThrow('input/output error');
    vi.restoreAllMocks();
    expect([closes.n, closes.twice]).toEqual([1, 0]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  // Regression (Graphify review of pull request 23): withDirLock took `movedTo` and ignored it, so the lock of a renamed
  // directory stayed there, held by a live process, until that process ended
  it('releases the lock where the run moved the directory, whichever variant takes it', async () => {
    const base = tmp();
    const move = (name: string) => {
      const [from, to] = [path.join(base, name), path.join(base, `${name}-moved`)];
      fs.mkdirSync(from);
      return { from, to, run: () => fs.renameSync(from, to) };
    };
    const a = move('async');
    await withDirLock(a.from, async () => a.run(), { movedTo: a.to });
    const b = move('sync');
    withDirLockSync(b.from, () => b.run(), { movedTo: b.to });
    for (const { from, to } of [a, b]) {
      expect(fs.existsSync(from)).toBe(false);
      expect(fs.readdirSync(to)).toEqual([]);
    }
    // a lock another run holds where the directory went is not this run's to remove
    const c = move('other');
    const theirs = JSON.stringify(owner());
    await withDirLock(
      c.from,
      async () => {
        c.run();
        fs.writeFileSync(path.join(c.to, DIR_LOCK_FILE), theirs);
      },
      { movedTo: c.to },
    );
    expect(fs.readFileSync(path.join(c.to, DIR_LOCK_FILE), 'utf8')).toBe(theirs);
  });

  it('still runs, and releases, a lock it created when removing the copy it linked from fails', async () => {
    const dir = tmp();
    const rmSync = fs.rmSync;
    let failed = '';
    vi.spyOn(fs, 'rmSync').mockImplementation((file: fs.PathLike, opts?: fs.RmOptions) => {
      const name = path.basename(String(file));
      if (!failed && name.startsWith(`${DIR_LOCK_FILE}.`) && !name.includes('.break-')) {
        failed = String(file);
        throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });
      }
      return rmSync(file, opts);
    });
    expect(await withDirLock(dir, async () => (fs.existsSync(lockFile(dir)) ? 'ran holding it' : 'ran unheld'))).toBe('ran holding it');
    vi.restoreAllMocks();
    expect(failed).not.toBe('');
    // the lock is released; the copy left behind belongs to this live process until it has ended
    expect(fs.existsSync(lockFile(dir))).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([path.basename(failed)]);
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

  it('keeps runs in separate worker threads of one process apart', async () => {
    const dir = tmp();
    const log = path.join(dir, 'log');
    const scripts = tmp();
    // worker a takes the lock and holds it until worker b, started only then, says it waits (or ends); b then runs
    fs.writeFileSync(
      path.join(scripts, 'worker.mts'),
      [
        `import fs from 'node:fs';`,
        `import { parentPort, workerData } from 'node:worker_threads';`,
        `import { withDirLock } from ${JSON.stringify(lockModule)};`,
        `const { dir, log, name } = workerData;`,
        `await withDirLock(dir, async () => {`,
        `  fs.appendFileSync(log, 'start ' + name + '\\n');`,
        `  if (name === 'a') {`,
        `    parentPort!.postMessage('holding');`,
        `    await new Promise((r) => parentPort!.once('message', r));`,
        `  }`,
        `  fs.appendFileSync(log, 'end ' + name + '\\n');`,
        `}, { pollMs: 10, onWait: () => { fs.appendFileSync(log, 'wait ' + name + '\\n'); parentPort!.postMessage('waiting'); } });`,
        '',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(scripts, 'main.mts'),
      [
        `import { Worker } from 'node:worker_threads';`,
        `const [dir, log] = process.argv.slice(2);`,
        `const start = (name: string) => new Worker(new URL('./worker.mts', import.meta.url), { workerData: { dir, log, name } });`,
        `const done = (w: Worker) => new Promise((resolve, reject) => {`,
        `  w.on('error', reject);`,
        `  w.on('exit', (code) => (code === 0 ? resolve(code) : reject(new Error('worker exit ' + code))));`,
        `});`,
        `const a = start('a');`,
        `const b = new Promise((resolve, reject) => a.once('message', () => {`,
        `  const w = start('b');`,
        `  w.on('message', () => a.postMessage('release'));`,
        `  w.once('exit', () => a.postMessage('release'));`,
        `  done(w).then(resolve, reject);`,
        `}));`,
        `await Promise.all([done(a), b]);`,
        '',
      ].join('\n'),
    );
    // a run that hangs is stopped, so the test fails instead of keeping the test run open
    expect(await exited(spawn(tsx, [path.join(scripts, 'main.mts'), dir, log], { stdio: 'inherit', timeout: 20_000 }))).toBe(0);
    expect(fs.readFileSync(log, 'utf8').trim().split('\n')).toEqual(['start a', 'wait b', 'end a', 'start b', 'end b']);
    expect(fs.readdirSync(dir)).toEqual(['log']);
  }, 30_000);

  it('lets one run in when several processes find the same stale lock at the same moment', async () => {
    // each of 4 processes, for each trial directory (all holding a lock left by an ended process), waits for the
    // trial's moment on the clock, then runs in the directory; a run makes a file exclusively, so two at once show
    const root = tmp();
    const [contenders, trials, gapMs] = [4, 30, 120];
    for (let k = 0; k < trials; k++) {
      fs.mkdirSync(path.join(root, `t${k}`));
      lockWith(path.join(root, `t${k}`), owner(deadHolder()));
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
