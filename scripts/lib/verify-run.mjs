/**
 * How `npm run verify` (scripts/verify.mjs) runs its commands. This module does the I/O that the pure rules of
 * verify-steps.mjs leave out, and tests/verify.test.ts runs it on real processes.
 *
 * `run` gives every command its own process group and ends the whole group when the command runs past its time limit.
 * A limit that signals only the command itself (as child_process.spawnSync does) leaves whatever the command started
 * running: a test stuck on ffmpeg, Chromium or Blender kept its process after verify had reported "timed out".
 *
 * What it cannot end: a process that left the group (it called setsid or was started detached), and anything at all
 * when verify itself is ended with SIGKILL. `run` does not wait for a process that left the group either, although
 * such a process can hold the command's output open: a second after the group is gone (the SIGKILL of a command past
 * its limit, or, within a further GROUP_POLL_MS, the command's own exit with no process of its group left) it stops
 * reading and returns.
 *
 * It also holds the file work of two steps: the scratch copy of the tree that F12 scans (`scratchDir`,
 * `copyListedFiles`, `missingFiles`), removed however verify ends short of SIGKILL (`cleanUpOnExit`), and the content
 * fingerprints of the end guard (`fingerprints`).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** The process groups of the commands running now, by the pid of their leader. */
const running = new Set();

/**
 * How long `run` still reads a command's output once its group is gone: after the SIGKILL of a timed-out command's
 * group, or after the command exited by itself and a look (every GROUP_POLL_MS) found no process of its group left.
 */
const OUTPUT_GRACE_MS = 1000;

/** How often `run` looks whether a process of an exited command's group is left (the grace starts when none is). */
const GROUP_POLL_MS = 100;

/** Signal a whole process group; false when no process of the group is left. */
function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * Run a command to its end; never rejects. stdin is empty. When the command runs longer than `timeoutMs`, its process
 * group gets SIGTERM, then SIGKILL `graceMs` later, and once more when its output has closed, so nothing of the group
 * outlives the call; the result then has `timedOut` (a command may still exit with a code of its own on SIGTERM).
 * A process that left the group can keep the command's output open after the group is gone: OUTPUT_GRACE_MS after
 * the SIGKILL the call stops reading the output and returns, so the limit holds whatever that process does. After a
 * command that exited by itself, the call returns once its output has closed; while the output is open, it waits for a
 * process of its own group that is left (it may hold the output): with no `timeoutMs` for as long as that process runs
 * (as Node's 'close' event does), with one until the limit ends it. It looks every GROUP_POLL_MS whether one is left;
 * OUTPUT_GRACE_MS after it finds none (so at most GROUP_POLL_MS + OUTPUT_GRACE_MS after the last one is gone), with or
 * without `timeoutMs`, it stops reading and returns the command's own exit code.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string, env?: Record<string, string | undefined>, timeoutMs?: number, graceMs?: number }} [options]
 * @returns {Promise<{ code: number | null, signal: string | null, missing: boolean, timedOut: boolean, stdout: string, out: string, ms: number }>}
 *   `code` is null when a signal ended the command or it never started; `missing`: the binary was not found;
 *   `out` is stdout followed by stderr
 */
export function run(cmd, args, { cwd, env, timeoutMs, graceMs = 5000 } = {}) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer;
    let killTimer;
    let outputTimer;
    let exitTimer;
    /** @type {import('node:child_process').ChildProcess | undefined} */
    let child;
    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      clearTimeout(outputTimer);
      clearTimeout(exitTimer);
      if (child?.pid) {
        if (timedOut) signalGroup(child.pid, 'SIGKILL');
        running.delete(child.pid);
      }
      resolve({ code: code ?? null, signal: signal ?? null, missing: error?.code === 'ENOENT', timedOut, stdout, out: `${stdout}${stderr}`, ms: Date.now() - t0 });
    };
    try {
      child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      finish(null, null, e);
      return;
    }
    const pid = child.pid;
    if (pid) running.add(pid);
    child.stdout?.setEncoding('utf8').on('data', (d) => (stdout += d));
    child.stderr?.setEncoding('utf8').on('data', (d) => (stderr += d));
    child.on('error', (e) => finish(null, null, e));
    child.on('close', (code, signal) => finish(code, signal, null));
    const stopReading = () => {
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      finish(child?.exitCode, child?.signalCode, null);
    };
    // is a process of the group left? (one that this process may not signal is there all the same)
    const groupLeft = () => {
      try {
        process.kill(-pid, 0);
        return true;
      } catch (e) {
        return e?.code === 'EPERM';
      }
    };
    // the command has exited, and its output is still open: a process of its group may hold it, so wait while one is
    // left (with no limit for as long as it runs, with one until the limit ends it); once none is, the output is held
    // by a process that left the group, which may never exit, and OUTPUT_GRACE_MS later the call stops reading, with
    // or without a limit
    // (the group is looked at every GROUP_POLL_MS, so the grace starts at most that long after the last one is gone)
    const afterExit = () => {
      if (!settled) exitTimer = groupLeft() ? setTimeout(afterExit, GROUP_POLL_MS) : setTimeout(stopReading, OUTPUT_GRACE_MS);
    };
    if (pid) child.on('exit', afterExit);
    if (timeoutMs && pid)
      timer = setTimeout(() => {
        timedOut = true;
        signalGroup(pid, 'SIGTERM');
        killTimer = setTimeout(() => {
          signalGroup(pid, 'SIGKILL');
          // the group is gone; output that is still open is held by a process that left it, which may never exit
          outputTimer = setTimeout(stopReading, OUTPUT_GRACE_MS);
        }, graceMs);
      }, timeoutMs);
  });
}

/** End the process group of every command that is still running (when verify itself ends before they do). */
export function endRunning(signal = 'SIGTERM') {
  for (const pid of running) signalGroup(pid, signal);
  running.clear();
}

/** The scratch directories of this process that are still there. */
const scratch = new Set();

/**
 * A new private directory `<parent>/<prefix><pid>-<start>-<space>-XXXXXX` for content that must not outlive the run:
 * F12's copy of the working tree, untracked files included. `<start>` is when this process started and `<space>` where
 * its pid names it, this boot of the kernel and this PID namespace (Linux, `processStart` and `pidSpace`; each left out,
 * with its `-`, where it cannot be read, and `<space>` also where `<start>` is). Remove it with `removeScratch` at the
 * end of the step; `cleanUpOnExit` removes it when the process ends early. A run ended with SIGKILL removes nothing, so
 * directories of the same prefix that such a run left in `parent` are removed here first: those whose process is gone,
 * or older than `staleMs` (the pid may have been taken by another process since). One whose pid is a process with the
 * start time in its name is that run's own, still going, and is kept however old it looks: its time stamp, compared
 * with a wall clock that may have stepped forward since (an NTP correction, a resumed machine), proves nothing. One of
 * another `<space>` (another container or machine that shares `parent`, or an earlier boot) has a pid that names no
 * process here, so only its age counts: it is removed once it is older than `staleMs`. A name without `<space>` (an
 * older verify, or a system without /proc) is judged by its pid as above.
 * @param {string} parent an existing directory
 * @param {string} prefix
 * @param {number} [staleMs]
 * @returns {string} the new directory
 */
export function scratchDir(parent, prefix, staleMs = 60 * 60 * 1000) {
  const here = pidSpace();
  for (const name of fs.readdirSync(parent)) {
    const m = name.startsWith(prefix) ? /^(\d+)-(?:(\d+)-(?:([0-9a-f]{12})-)?)?/.exec(name.slice(prefix.length)) : null;
    const pid = Number(m?.[1]);
    if (!Number.isInteger(pid)) continue;
    const dir = path.join(parent, name);
    try {
      const fresh = () => Date.now() - fs.statSync(dir).mtimeMs < staleMs;
      if (m?.[3] !== undefined && m[3] !== here ? fresh() : isRunning(pid) && ((m?.[2] !== undefined && processStart(pid) === m[2]) || fresh())) continue;
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // not ours to remove, or gone meanwhile
    }
  }
  const start = processStart(process.pid);
  const space = start === undefined ? undefined : here;
  const dir = fs.mkdtempSync(path.join(parent, `${prefix}${process.pid}-${start === undefined ? '' : `${start}-`}${space === undefined ? '' : `${space}-`}`));
  scratch.add(dir);
  return dir;
}

/**
 * Linux: where a pid names a process, as 12 hex digits of the SHA-256 of the kernel's boot id and this process's PID
 * namespace (/proc/sys/kernel/random/boot_id, readlink /proc/self/ns/pid): two processes have the same one only where a
 * pid names the same process for both, never across containers with their own PID namespace, machines or boots;
 * undefined elsewhere.
 */
function pidSpace() {
  try {
    const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const ns = fs.readlinkSync('/proc/self/ns/pid');
    return boot && ns ? createHash('sha256').update(`${boot}\n${ns}`).digest('hex').slice(0, 12) : undefined;
  } catch {
    return undefined;
  }
}

/** Linux: when process `pid` started (/proc/<pid>/stat field 22, clock ticks after boot); undefined elsewhere. */
function processStart(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // the command name (field 2) may hold spaces and parentheses: count from after its closing one (field 3 on)
    const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    return /^\d+$/.test(start ?? '') ? start : undefined;
  } catch {
    return undefined;
  }
}

/** Is there a process with this id? (One of another user counts: the signal is refused, not unknown.) */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

/**
 * Remove one scratch directory of this process, or all that are left. One that will not go does not stop the others:
 * it stays listed, so a later call (the one `cleanUpOnExit` makes at exit) tries it again, and the first error is
 * thrown once every directory was tried.
 */
export function removeScratch(dir) {
  const errors = [];
  for (const d of dir ? [dir] : [...scratch]) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
      scratch.delete(d);
    } catch (e) {
      errors.push(e);
    }
  }
  if (errors.length) throw errors[0];
}

/**
 * Make this process clean up however it ends, short of SIGKILL: on exit, the process group of every command still
 * running gets SIGTERM (an exiting process cannot wait to follow it with SIGKILL, so a command that ignores SIGTERM
 * runs on) and every scratch directory is removed; SIGHUP, SIGINT and SIGTERM end the process with exit code
 * 128 + the signal's number (a `finally` block does not run then, and with a handler installed the signal no longer
 * ends the process by itself).
 */
export function cleanUpOnExit() {
  process.on('exit', () => {
    endRunning();
    try {
      removeScratch();
    } catch {
      // the process is ending: nothing more can be done about a directory that will not go
    }
  });
  for (const [signal, number] of /** @type {[NodeJS.Signals, number][]} */ ([
    ['SIGHUP', 1],
    ['SIGINT', 2],
    ['SIGTERM', 15],
  ]))
    process.on(signal, () => process.exit(128 + number));
}

/**
 * Copy the files git lists in `root` into `dest` under the same relative paths: what F12 gives gitleaks to scan.
 * Left out, having no content of their own: a symbolic link, a directory (a nested repository) and a tracked file that
 * is deleted in the working tree (`deleted`). Every other listed path that cannot be copied is returned as
 * `unreadable`, so that a scan which did not see it is never reported as clean.
 * @param {string} root
 * @param {string} dest
 * @param {string[]} files repository-relative paths as they are on disk: nulFields of `git ls-files -z -co --exclude-standard`
 * @param {string[]} [deleted] nulFields of `git ls-files -z -d`
 * @returns {{ copied: string[], unreadable: string[] }}
 */
export function copyListedFiles(root, dest, files, deleted = []) {
  const gone = new Set(deleted);
  const copied = [];
  const unreadable = [];
  for (const f of new Set(files)) {
    try {
      const src = path.join(root, f);
      const st = fs.lstatSync(src, { throwIfNoEntry: false });
      if (!st) {
        if (!gone.has(f)) unreadable.push(f);
        continue;
      }
      if (st.isSymbolicLink() || st.isDirectory()) continue;
      if (!st.isFile()) throw new Error('not a regular file');
      fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true });
      fs.copyFileSync(src, path.join(dest, f));
      copied.push(f);
    } catch {
      unreadable.push(f);
    }
  }
  return { copied, unreadable };
}

/**
 * The paths of `files` that are not a regular file in `dir` (now): the files of F12's copy that are gone after its
 * scan, so the scan may not have seen them (another run removed the copy meanwhile).
 * @param {string} dir
 * @param {string[]} files relative to `dir`: what copyListedFiles copied there
 * @returns {string[]}
 */
export function missingFiles(dir, files) {
  return files.filter((f) => {
    try {
      return !fs.lstatSync(path.join(dir, f)).isFile();
    } catch {
      return true;
    }
  });
}

/**
 * A fingerprint of each path, for the end guard (endGuard in verify-steps.mjs): the SHA-256 of a file's content, the
 * target of a symbolic link, "directory", or "absent". A file over `maxBytes` is not read: its size and modification
 * time stand in for its content, so a rewrite that keeps both is not seen.
 * @param {string} root
 * @param {string[]} paths repository-relative
 * @param {number} [maxBytes]
 * @returns {Record<string, string>}
 */
export function fingerprints(root, paths, maxBytes = 16 * 1024 * 1024) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const p of new Set(paths)) {
    try {
      const file = path.join(root, p);
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!st) out[p] = 'absent';
      else if (st.isSymbolicLink()) out[p] = `link to ${fs.readlinkSync(file)}`;
      else if (st.isDirectory()) out[p] = 'directory';
      else if (!st.isFile()) out[p] = 'not a regular file';
      else if (st.size > maxBytes) out[p] = `${st.size} bytes, modified ${st.mtimeMs}`;
      else out[p] = `sha256 ${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;
    } catch (e) {
      out[p] = `unreadable (${e?.code ?? 'error'})`;
    }
  }
  return out;
}
