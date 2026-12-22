/**
 * A lock on a directory, shared by processes: one run at a time writes there, so files that must come from the same
 * run (an appearance.json and the key kept beside it) never come from two.
 *
 * The lock is the file `.run.lock` in the directory, created whole (written aside, then hard-linked into place, which
 * fails when the file exists; where the file system has no hard links, created exclusively), so its holder is always
 * readable: pid, host, token, the boot of the machine and, on Linux, the PID namespace and the process start time. A
 * lock is taken over only when its holder has certainly ended: same host and a kernel boot id other than this one (the
 * machine restarted since; every cloud container has the host name `vm`; where there is no kernel boot id, boots are
 * not told apart), or same host and PID namespace, and its pid is gone, is a process that has ended but that no parent
 * has reaped (a zombie; told on Linux, from /proc), or now belongs to a process started at another time. Any other
 * holder (another host or namespace, another thread of this process, a lock that cannot be read or is JSON of another
 * format) is waited for, as is a lock not written yet (but see below). Hosts are told apart by host name, so machines
 * that share a directory must have different ones.
 *
 * Taking a lock over is serialised: the breaker first creates `.run.lock.break-<token>` the same way, then reads the
 * lock again and removes it only if it still carries that token. Nothing else removes a lock while that marker exists,
 * and nobody creates one while the file is there, so a waiter whose view is out of date never removes a live run's lock
 * and no lock is ever put back. A breaker that ended inside those few lines is itself taken over the same way. Where a
 * lock or marker is created exclusively (no hard links) its creator writes it straight after creating it, and removes it
 * again if that write or syncing it fails (while its descriptor still pins the file: the same inode) or, where the file
 * cannot be synced, if closing it fails (if the file there still holds its token). One that can be read but is still
 * not JSON HALF_WRITTEN_MS after it last changed counts as left by a creator that ended in between, and is taken over
 * the same way, by its inode. That assumes no creator stops for so long between the two steps and the
 * clocks of hosts sharing the directory agree within that time; a lock that cannot be read (a read error) or that is
 * JSON of another format is always waited for, however old. A run that holds the lock removes the files of ended
 * processes it finds beside it. A worker thread terminated while it holds the lock keeps it until its process ends.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { threadId } from 'node:worker_threads';

export const DIR_LOCK_FILE = '.run.lock';

export interface DirLockOwner {
  pid: number;
  host: string;
  token: string;
  since: string;
  /** Linux: the PID namespace the pid belongs to (readlink /proc/self/ns/pid) */
  pidNs?: string;
  /** Linux: when the process started (/proc/<pid>/stat field 22, clock ticks after boot), to tell a reused pid */
  started?: string;
  /** the process's worker thread that holds it (0: the main thread) */
  thread?: number;
  /** the boot of the machine the process runs on (bootId); absent on locks taken before it was recorded */
  bootId?: string;
  /** who runs under a project's run lock: a `fae produce`/`render` command, or the queue runner (`fae queue run`) */
  role?: 'cli' | 'queue';
}

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** link(2) errors of a file system without hard links */
const NO_HARD_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);
/** fsync(2) errors for a file that cannot be synced (EROFS, EINVAL: one that does not support synchronization; POSIX codes) */
const NO_SYNC = new Set(['EINVAL', 'EROFS', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

/** how long a lock or marker may stay unwritten after its exclusive creation before its creator counts as ended */
const HALF_WRITTEN_MS = 30_000;

/** tokens of the locks and break markers this thread holds, shared by every copy of this module in the thread's realm */
const OURS = Symbol.for('future-archive-engine/dir-lock/ours');
const ours: Set<string> = ((globalThis as unknown as Record<symbol, Set<string> | undefined>)[OURS] ??= new Set<string>());

/** Linux: the fields of /proc/<pid>/stat from field 3 (the state) on; undefined without /proc or such a process. */
function procStat(pid: number): string[] | undefined {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // the command name (field 2) may hold spaces and parentheses: count from after its closing one (field 3 on)
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  } catch {
    return undefined;
  }
}

/** Linux: when process `pid` started (clock ticks after boot); undefined without /proc or such a process. */
export function processStart(pid: number): string | undefined {
  return procStat(pid)?.[19];
}

let ns: { value: string | undefined } | undefined;
function pidNamespace(): string | undefined {
  if (!ns) {
    try {
      ns = { value: fs.readlinkSync('/proc/self/ns/pid') };
    } catch {
      ns = { value: undefined };
    }
  }
  return ns.value;
}

let boot: string | undefined;
/**
 * This machine's boot: on Linux the first 16 hex digits of the SHA-256 of /proc/sys/kernel/random/boot_id (a random id
 * the kernel makes at every boot; hashed, because a committed run record carries it); elsewhere `t` and the boot time
 * in seconds since the epoch (now minus the uptime), which never proves another boot (see bootsDiffer, fromAnotherBoot).
 */
export function bootId(): string {
  if (boot === undefined) {
    try {
      const id = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      if (!id) throw new Error('empty boot_id');
      boot = `b${crypto.createHash('sha256').update(id).digest('hex').slice(0, 16)}`;
    } catch {
      boot = `t${Math.round(Date.now() / 1000 - os.uptime())}`;
    }
  }
  return boot;
}

/**
 * Whether two boot ids certainly name different boots (false when either is unknown or they are of different kinds).
 * Two `t` ids never do: a boot time is read off the wall clock, so a step of the clock (NTP, a manual change, a resumed
 * virtual machine) moves it as a reboot would, and a live holder would be taken for one that has ended.
 */
export function bootsDiffer(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b || a[0] !== b[0] || a[0] === 't') return false;
  return a !== b;
}

/**
 * An owner of this host whose machine has booted since it took its lock (so its process has certainly ended), told by
 * the kernel boot id alone. A boot time (`t`, where there is no boot id) is the wall clock minus the uptime, and the
 * uptime does not follow the wall clock: after a clock step (NTP, a manual change, a resumed virtual machine) a live
 * holder's boot time reads as another boot. So it never decides (bootsDiffer never calls two boot times different):
 * such an owner is checked by its pid and start time like any other (a reboot that gave its pid to another process is
 * then told only where the start time can be read; elsewhere that lock is waited for, or removed by hand, as its
 * message says).
 */
const fromAnotherBoot = (owner: DirLockOwner) => owner.host === os.hostname() && owner.bootId?.[0] === 'b' && bootsDiffer(owner.bootId, bootId());

/** A new owner for this process's thread (a fresh token): as a lock records it, and as the queue records a job's runner. */
export function newOwner(role?: DirLockOwner['role']): DirLockOwner {
  const pidNs = pidNamespace();
  const started = processStart(process.pid);
  return {
    pid: process.pid,
    host: os.hostname(),
    token: crypto.randomUUID(),
    since: new Date().toISOString(),
    ...(pidNs ? { pidNs } : {}),
    ...(started ? { started } : {}),
    thread: threadId,
    bootId: bootId(),
    ...(role ? { role } : {}),
  };
}

function readOwner(file: string): DirLockOwner | undefined {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof o?.pid === 'number' && typeof o.host === 'string' && typeof o.token === 'string' && TOKEN.test(o.token) ? (o as DirLockOwner) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A key for `file` if its creator ended before writing it: it can be read, and is still not JSON (empty or cut short)
 * more than HALF_WRITTEN_MS after it last changed. Only a file created exclusively, where there are no hard links, is
 * ever seen that way. A file that cannot be read (another user's, no file descriptors left) gets none.
 */
function halfWritten(file: string): string | undefined {
  let st: fs.Stats;
  let text: string;
  try {
    st = fs.statSync(file);
    if (Date.now() - st.mtimeMs <= HALF_WRITTEN_MS) return undefined;
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  try {
    JSON.parse(text);
    return undefined;
  } catch {
    return `half-${st.dev}-${st.ino}`;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (e) {
    // EPERM: the process exists but belongs to another user
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  // Linux: a process that has ended but that no parent has reaped (state Z, or X as it goes) still takes signal 0. The
  // state is that of its main thread, which also reads Z when it has ended while other threads run: count the threads
  const state = procStat(pid)?.[0];
  if (state !== 'Z' && state !== 'X') return true;
  try {
    return fs.readdirSync(`/proc/${pid}/task`).length > 1;
  } catch (e) {
    // gone meanwhile; any other failure (no file descriptors left) leaves the holder alive
    return !['ENOENT', 'ESRCH'].includes((e as NodeJS.ErrnoException).code ?? '');
  }
}

/**
 * Whether the holder of a lock (or of a break marker) has certainly ended: on this host, its machine has booted since
 * (by the kernel boot id); or on this host and in this PID namespace, its pid is gone, or has ended and is not yet
 * reaped, or belongs to a process started at another time, or is this thread's but no run here holds the token.
 */
export function staleDirLock(owner: DirLockOwner | undefined): boolean {
  if (!owner || owner.host !== os.hostname()) return false;
  if (fromAnotherBoot(owner)) return true;
  if (owner.pidNs !== pidNamespace()) return false;
  if (owner.pid !== process.pid && !alive(owner.pid)) return true;
  const started = processStart(owner.pid);
  if (owner.started !== undefined && started !== undefined && started !== owner.started) return true;
  return owner.pid === process.pid && (owner.thread ?? 0) === threadId && !ours.has(owner.token);
}

/** Create `target` whole with `owner` in it; false if it exists. */
function createWhole(lockFile: string, target: string, owner: DirLockOwner): boolean {
  const aside = `${lockFile}.${owner.token}`;
  const text = JSON.stringify(owner);
  try {
    fs.writeFileSync(aside, text);
    fs.linkSync(aside, target);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    if (code === 'EEXIST') return false;
    if (!NO_HARD_LINKS.has(code)) throw e;
    // no hard links here: create it exclusively, then write it (one whose creator ended in between is taken over, see
    // halfWritten; one this run fails to write it removes again, while it is still the file it created)
    let fd: number;
    try {
      fd = fs.openSync(target, 'wx');
    } catch (e2) {
      if ((e2 as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e2;
    }
    let synced = true;
    try {
      // synced too, so a write the file system only reports later fails here, while the open file still pins its inode
      fs.writeFileSync(fd, text);
      try {
        fs.fsyncSync(fd);
      } catch (e4) {
        // a file system (or file) that cannot sync: the lock is created as it was before it was synced here, and its
        // close is where a write reported late shows
        if (!NO_SYNC.has((e4 as NodeJS.ErrnoException).code ?? '')) throw e4;
        synced = false;
      }
    } catch (e3) {
      // (where fstat fails too, the part written is left, and taken over as half-written once it has stayed so)
      try {
        const [mine, now] = [fs.fstatSync(fd), fs.lstatSync(target)];
        if (mine.dev === now.dev && mine.ino === now.ino) fs.unlinkSync(target);
      } catch {
        // gone already
      }
      try {
        fs.closeSync(fd);
      } catch {
        // failing already, with the write's error
      }
      throw e3;
    }
    try {
      fs.closeSync(fd);
    } catch (e5) {
      // written and synced, so the lock stands (and the descriptor is released whatever close reports); unsynced, the
      // close may be reporting the write, which fails like one. The closed descriptor no longer pins the inode, whose
      // number may then be given to another file, so the file there is removed only if it holds this run's token (which
      // only this run writes, so a copy cut short is still this run's). One that cannot be read is left: it is waited
      // for like any unreadable lock, until it can be read again
      if (synced) return true;
      try {
        if (fs.readFileSync(target, 'utf8').includes(owner.token)) fs.unlinkSync(target);
      } catch {
        // gone already, or unreadable
      }
      throw e5;
    }
    return true;
  } finally {
    // a copy this cannot remove is swept once this process has ended; a lock created here is still reported created
    try {
      fs.rmSync(aside, { force: true });
    } catch {
      // swept later
    }
  }
}

/**
 * Remove `target` (the lock of `dir`, or a break marker beside it) if it still carries `key`: the token of a holder that
 * has ended, or the halfWritten key of a file its creator never wrote. One breaker per key at a time: the others, and
 * any whose view is out of date, leave it alone. Returns whether it removed `target`.
 */
function breakStale(lockFile: string, target: string, key: string): boolean {
  const marker = `${lockFile}.break-${key}`;
  const me = newOwner();
  ours.add(me.token);
  try {
    if (!createWhole(lockFile, marker, me)) {
      // another breaker is at it; if it ended in the middle, take its marker away the same way, for the next try
      const breaker = readOwner(marker);
      const left = breaker ? (staleDirLock(breaker) ? breaker.token : undefined) : halfWritten(marker);
      if (left) breakStale(lockFile, marker, left);
      return false;
    }
    try {
      // while the marker exists nobody else removes `target`, and nobody creates it again while it is there
      if ((key.startsWith('half-') ? halfWritten(target) : readOwner(target)?.token) !== key) return false;
      fs.rmSync(target, { force: true });
      return true;
    } finally {
      fs.rmSync(marker, { force: true });
    }
  } finally {
    ours.delete(me.token);
  }
}

/**
 * The holder of the lock on `dir` as it reads now. undefined: no live holder, as the next run finds it: there is no
 * lock, or one its creator never wrote (empty or cut short, unchanged for HALF_WRITTEN_MS), which the next run takes
 * over (halfWritten). null: a lock that cannot be read and that the next run waits for: a read error (another user's,
 * no file descriptors left), JSON of another format, or one not written yet that may still be written.
 */
export function dirLockHolder(dir: string): DirLockOwner | null | undefined {
  const file = path.join(dir, DIR_LOCK_FILE);
  const holder = readOwner(file);
  if (holder) return holder;
  if (halfWritten(file)) return undefined;
  try {
    fs.lstatSync(file);
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined;
  }
  return null;
}

/**
 * Whether the run of `owner` (the owner of a lock that run took, as recorded elsewhere) has certainly ended: on this
 * host, when its machine has booted since (another kernel boot id); on this host and in this PID namespace, as
 * staleDirLock tells; elsewhere, where its pid cannot be checked, when it no longer holds the lock it took (`holder`: the
 * lock of that directory as it reads now, as dirLockHolder gives it; a lock the next run waits for but cannot read,
 * null, may still be the one it took, so that run has not certainly ended).
 */
export function dirLockOwnerEnded(owner: DirLockOwner, holder: DirLockOwner | null | undefined): boolean {
  if (fromAnotherBoot(owner)) return true;
  if (owner.host === os.hostname() && owner.pidNs === pidNamespace()) return staleDirLock(owner);
  return holder !== null && holder?.token !== owner.token;
}

/**
 * Whether `owner` took its lock on this machine since it booted, in this PID namespace, whatever host its record names:
 * its bootId is this kernel's boot id (never a boot time, which two machines can share) and its PID namespace is this
 * one, so its pid can be checked here. False wherever there is no kernel boot id or no PID namespace to compare.
 */
export function ownerOfThisBoot(owner: DirLockOwner): boolean {
  const here = bootId();
  return here[0] === 'b' && owner.bootId === here && owner.pidNs !== undefined && owner.pidNs === pidNamespace();
}

/** Remove the lock of `dir` if it still carries `token` (a holder that has ended); see breakStale. */
export function breakStaleDirLock(dir: string, token: string): boolean {
  if (!TOKEN.test(token)) throw new Error(`not a lock token: ${token}`);
  const file = path.join(dir, DIR_LOCK_FILE);
  return breakStale(file, file, token);
}

/** Files beside the lock (written aside, break markers) left by processes that have ended, also unwritten ones. */
function sweep(dir: string) {
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith(`${DIR_LOCK_FILE}.`)) continue;
    const p = path.join(dir, f);
    if (staleDirLock(readOwner(p)) || halfWritten(p)) fs.rmSync(p, { force: true });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The milliseconds passed since this call, as a function: a monotonic clock, so a wait is bounded by the time that has
 * passed whatever the wall clock does (stepped back by NTP or a resumed VM, a wait on Date.now lasted that much longer:
 * in a signal handler, a thread blocked past a container's grace period; stepped forward, it ended early).
 */
const elapsedSince = () => {
  const start = performance.now();
  return () => performance.now() - start;
};

export interface DirLockOptions {
  /** how often a waiter tries again (ms) */
  pollMs?: number;
  /** how long it waits at most before failing with the holder named (ms) */
  maxWaitMs?: number;
  /** ends the wait (withDirLock): the abort reason is thrown and the lock is not taken; `run` hears of it by itself */
  signal?: AbortSignal;
  /**
   * hears that the run waits, for a holder that has not ended: once for the first such holder it reads, and once before
   * that for a lock it cannot read (undefined)
   */
  onWait?: (holder: DirLockOwner | undefined) => void;
  /** recorded in the lock: who runs under it (a project's run lock) */
  role?: DirLockOwner['role'];
}

/**
 * Run `run` while this process holds the lock on `dir` (which must exist), waiting for another holder to finish: every
 * `pollMs`, for at most `maxWaitMs`, then failing with the lock's holder named. `onWait` hears that the run waits for a
 * holder that has not ended: once for the first such holder it reads, and once before that if the lock could not be
 * read at first (undefined: being written, or just released and taken again), so a caller that will not wait for a live
 * run still hears of the one it meets next; an error it throws ends the wait, and withDirLock, with that error. `run` gets the lock's owner, as written in the lock. The lock is removed afterwards only if it is
 * still this run's.
 */
export async function withDirLock<T>(dir: string, run: (owner: DirLockOwner) => Promise<T>, opts: DirLockOptions = {}): Promise<T> {
  const pollMs = opts.pollMs ?? 250;
  const maxWaitMs = opts.maxWaitMs ?? 2 * 60 * 60_000;
  const file = path.join(dir, DIR_LOCK_FILE);
  const me = newOwner(opts.role);
  const elapsed = elapsedSince();
  /** what onWait has heard: nothing yet, a lock it could not read, or a holder */
  let told: 'nothing' | 'unreadable' | 'holder' = 'nothing';
  for (;;) {
    opts.signal?.throwIfAborted();
    if (createWhole(file, file, me)) {
      ours.add(me.token);
      break;
    }
    const holder = readOwner(file);
    const ended = holder ? (staleDirLock(holder) ? holder.token : undefined) : halfWritten(file);
    if (ended && breakStale(file, file, ended)) continue;
    if (elapsed() >= maxWaitMs) {
      throw new Error(`${dir}: locked by ${holderText(holder)} for over ${maxWaitMs} ms; remove ${file} (and ${file}.break-*) if that run has ended`);
    }
    // a holder that has ended is not waited for, even when this try could not take its lock over (another breaker is
    // at it, or one that ended left its marker, just taken away): the next try takes the lock or meets the run that did
    if (!ended && (holder ? told !== 'holder' : told === 'nothing')) {
      told = holder ? 'holder' : 'unreadable';
      opts.onWait?.(holder);
    }
    await sleep(pollMs);
  }
  try {
    sweep(dir);
    return await run({ ...me });
  } finally {
    ours.delete(me.token);
    if (readOwner(file)?.token === me.token) fs.rmSync(file, { force: true });
  }
}

/** One try of tryDirLockSync: the lock was taken and `run` ran (`value`), or another live holder has it. */
export type DirLockTry<T> = { taken: true; value: T } | { taken: false; holder: DirLockOwner | undefined };

/**
 * Take the lock on `dir` now if no live holder has it (a holder that has ended is taken over), run `run` and release the
 * lock, all within this call: the lock is never held across a turn of the event loop, so a signal handler of this
 * process never finds it held by this process. Returns `{ taken: false, holder }` at once when another live holder has
 * it, or a lock it cannot read (one its creator never wrote, unchanged for HALF_WRITTEN_MS, is taken over instead).
 */
export function tryDirLockSync<T>(dir: string, run: (owner: DirLockOwner) => T, opts: Pick<DirLockOptions, 'role'> = {}): DirLockTry<T> {
  const file = path.join(dir, DIR_LOCK_FILE);
  const me = newOwner(opts.role);
  for (;;) {
    if (createWhole(file, file, me)) break;
    const holder = readOwner(file);
    const ended = holder ? (staleDirLock(holder) ? holder.token : undefined) : halfWritten(file);
    if (ended && breakStale(file, file, ended)) continue;
    return { taken: false, holder };
  }
  ours.add(me.token);
  try {
    sweep(dir);
    return { taken: true, value: run({ ...me }) };
  } finally {
    ours.delete(me.token);
    if (readOwner(file)?.token === me.token) fs.rmSync(file, { force: true });
  }
}

/**
 * withDirLock for synchronous work that cannot wait on the event loop (a signal handler, an exit handler): the wait
 * blocks the thread with Atomics.wait, every `pollMs` (default 20 ms), for at most `maxWaitMs` (default 2 s), then
 * fails with a DirLockTimeoutError naming the holder. A lock this thread already holds is never taken here (it waits,
 * then fails): the holder cannot release it while this thread blocks.
 */
export function withDirLockSync<T>(dir: string, run: (owner: DirLockOwner) => T, opts: Omit<DirLockOptions, 'onWait' | 'signal'> = {}): T {
  const pollMs = opts.pollMs ?? 20;
  const maxWaitMs = opts.maxWaitMs ?? 2_000;
  const elapsed = elapsedSince();
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const r = tryDirLockSync(dir, run, opts);
    if (r.taken) return r.value;
    if (elapsed() >= maxWaitMs) throw new DirLockTimeoutError(`${dir}: locked by ${holderText(r.holder)} for over ${maxWaitMs} ms`, r.holder);
    Atomics.wait(nap, 0, 0, pollMs);
  }
}

/**
 * tryDirLockSync, retried every `pollMs` (default 20 ms) without blocking the event loop, for at most `maxWaitMs`
 * (default 30 s), then failing with a DirLockTimeoutError naming the holder. For short synchronous work under a lock
 * (a record update): the lock is held only within one synchronous call.
 */
export async function withDirLockShort<T>(dir: string, run: (owner: DirLockOwner) => T, opts: Omit<DirLockOptions, 'onWait' | 'signal'> = {}): Promise<T> {
  const pollMs = opts.pollMs ?? 20;
  const maxWaitMs = opts.maxWaitMs ?? 30_000;
  const elapsed = elapsedSince();
  for (;;) {
    const r = tryDirLockSync(dir, run, opts);
    if (r.taken) return r.value;
    if (elapsed() >= maxWaitMs) throw new DirLockTimeoutError(`${dir}: locked by ${holderText(r.holder)} for over ${maxWaitMs} ms`, r.holder);
    await sleep(pollMs);
  }
}

const holderText = (holder: DirLockOwner | undefined) => (holder ? `pid ${holder.pid} on ${holder.host} since ${holder.since}` : 'an unreadable holder');

/** withDirLockSync gave up waiting: `holder` (undefined: unreadable) still holds the lock. */
export class DirLockTimeoutError extends Error {
  constructor(
    message: string,
    readonly holder: DirLockOwner | undefined,
  ) {
    super(message);
    this.name = 'DirLockTimeoutError';
  }
}
