/**
 * A lock on a directory, shared by processes: one run at a time writes there, so files that must come from the same
 * run (an appearance.json and the key kept beside it) never come from two. The lock is a file in the directory created
 * whole with link(2), which fails when the file exists, so its holder (pid, host, token) is always readable. A lock
 * whose process has ended on this host is taken over; a holder on another host is waited for, since its pid cannot be
 * checked here.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DIR_LOCK_FILE = '.run.lock';

export interface DirLockOwner {
  pid: number;
  host: string;
  token: string;
  since: string;
}

/** tokens of the locks this process holds */
const held = new Set<string>();

function readOwner(file: string): DirLockOwner | undefined {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof o?.pid === 'number' && typeof o.host === 'string' && typeof o.token === 'string' ? (o as DirLockOwner) : undefined;
  } catch {
    return undefined;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: the process exists but belongs to another user
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Whether a lock may be taken over: its process has ended on this host, or it names this process with a token no run
 * here holds (left by an earlier process with the same pid). An unreadable lock, or one held on another host, is not.
 */
export function staleDirLock(owner: DirLockOwner | undefined): boolean {
  if (!owner || owner.host !== os.hostname()) return false;
  if (owner.pid === process.pid) return !held.has(owner.token);
  return !alive(owner.pid);
}

/** Move a stale lock away, and put it back if a run took it over and locked the directory again in the meantime. */
function takeOver(file: string, stale: DirLockOwner) {
  const moved = `${file}.stale-${crypto.randomUUID()}`;
  try {
    fs.renameSync(file, moved);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
  if (readOwner(moved)?.token !== stale.token) {
    try {
      fs.linkSync(moved, file);
    } catch {
      // a third run locked the directory in the microseconds between: nothing left to give back to
    }
  }
  fs.rmSync(moved, { force: true });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Run `run` while this process holds the lock on `dir` (which must exist), waiting for another holder to finish: every
 * `pollMs`, for at most `maxWaitMs`, then failing with the lock's holder named. `onWait` hears once that the run waits.
 * The lock is removed afterwards only if it is still this run's.
 */
export async function withDirLock<T>(dir: string, run: () => Promise<T>, opts: { pollMs?: number; maxWaitMs?: number; onWait?: (holder: DirLockOwner | undefined) => void } = {}): Promise<T> {
  const pollMs = opts.pollMs ?? 250;
  const maxWaitMs = opts.maxWaitMs ?? 2 * 60 * 60_000;
  const file = path.join(dir, DIR_LOCK_FILE);
  const me: DirLockOwner = { pid: process.pid, host: os.hostname(), token: crypto.randomUUID(), since: new Date().toISOString() };
  const mine = `${file}.${me.token}`;
  fs.writeFileSync(mine, JSON.stringify(me));
  const t0 = Date.now();
  let told = false;
  try {
    for (;;) {
      try {
        fs.linkSync(mine, file);
        held.add(me.token);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      const holder = readOwner(file);
      if (holder && staleDirLock(holder)) {
        takeOver(file, holder);
        continue;
      }
      if (Date.now() - t0 >= maxWaitMs) {
        const who = holder ? `pid ${holder.pid} on ${holder.host} since ${holder.since}` : 'an unreadable holder';
        throw new Error(`${dir}: locked by ${who} for over ${maxWaitMs} ms; remove ${file} if that run has ended`);
      }
      if (!told) opts.onWait?.(holder);
      told = true;
      await sleep(pollMs);
    }
  } finally {
    fs.rmSync(mine, { force: true });
  }
  try {
    return await run();
  } finally {
    held.delete(me.token);
    if (readOwner(file)?.token === me.token) fs.rmSync(file, { force: true });
  }
}
