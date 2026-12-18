/**
 * Atomic file writes: the new content goes to a temporary file in the same directory, which is then renamed over the
 * target. A reader sees the old file or the new one, never a part of either, and a crash in the middle leaves the old
 * file as it was (and a temporary file beside it).
 *
 * Temporary names are `.<name>.<tag>.fae-tmp` (git-ignored: `**` + `/.*.fae-tmp` in .gitignore), so one left by a
 * crash beside a tracked record is never committed. The tag names the writer (by default its pid and a random part),
 * so a sweep can tell whose it is (see `tempOwner`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const TEMP_SUFFIX = '.fae-tmp';

export interface AtomicWriteOptions {
  /** fsync the file before the rename and its directory after it (for records that must survive a power loss) */
  fsync?: boolean;
  /** the writer, embedded in the temporary name (letters, digits, `-` only); default `<pid>-<random>` */
  tag?: string;
}

const TAG = /^[A-Za-z0-9-]+$/;

/** The temporary name a write of `file` with `tag` uses: `.<name>.<tag>.fae-tmp` in the same directory. */
export function tempPath(file: string, tag = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`): string {
  if (!TAG.test(tag)) throw new Error(`atomic write: tag "${tag}" may hold letters, digits and "-" only`);
  return path.join(path.dirname(file), `.${path.basename(file)}.${tag}${TEMP_SUFFIX}`);
}

/** The tag of a temporary file name made by tempPath for `name` (a basename), or undefined when it is not one. */
export function tempOwner(tempName: string, name: string): string | undefined {
  const prefix = `.${name}.`;
  if (!tempName.startsWith(prefix) || !tempName.endsWith(TEMP_SUFFIX)) return undefined;
  const tag = tempName.slice(prefix.length, -TEMP_SUFFIX.length);
  return TAG.test(tag) ? tag : undefined;
}

function syncDir(dir: string) {
  let fd: number | undefined;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    // a directory that cannot be opened or synced (some file systems, Windows): the rename itself still happened
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Write `data` to `file` atomically (same-directory temporary file + rename). The directory must exist. A failed write
 * removes its own temporary file, never one it did not create (another write's with the same tag).
 */
export function writeFileAtomic(file: string, data: string | Uint8Array, opts: AtomicWriteOptions = {}): void {
  const tmp = tempPath(file, opts.tag ?? `${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  let fd: number | undefined;
  let created = false;
  try {
    fd = fs.openSync(tmp, 'wx');
    created = true;
    fs.writeFileSync(fd, data);
    if (opts.fsync) fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
  } catch (e) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // failing already
      }
    }
    if (created) fs.rmSync(tmp, { force: true });
    throw e;
  }
  if (opts.fsync) syncDir(path.dirname(file));
}

/**
 * Write `value` as JSON atomically, serialised exactly as the committed records always were:
 * `JSON.stringify(value, null, 2)` and a final newline.
 */
export function writeJsonAtomic(file: string, value: unknown, opts: AtomicWriteOptions = {}): void {
  writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n', opts);
}
