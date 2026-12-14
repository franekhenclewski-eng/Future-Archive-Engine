/** Canonical filesystem layout. Code (git) vs. heavy output (gitignored). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const paths = {
  root: ROOT,
  projects: path.join(ROOT, 'projects'),
  /** Technical test scenes (not films of the series): same spec format, resolved by id after `projects/`. */
  testbeds: path.join(ROOT, 'testbeds'),
  output: process.env.FAE_OUTPUT_DIR ? path.resolve(process.env.FAE_OUTPUT_DIR) : path.join(ROOT, 'output'),
  runtimeDist: path.join(ROOT, 'dist/runtime'),
  runtimeSrc: path.join(ROOT, 'src/engines/render/runtime'),
  fonts: path.join(ROOT, 'assets/fonts'),
};

/** A project's spec directory: `projects/<id>`, or `testbeds/<id>` when only a testbed has that id. */
export function projectDir(id: string) {
  const film = path.join(paths.projects, id);
  if (fs.existsSync(film)) return film;
  const testbed = path.join(paths.testbeds, id);
  return fs.existsSync(testbed) ? testbed : film;
}

/** Per-project output tree. Everything here can be regenerated from the spec. */
export function outDir(id: string) {
  const base = path.join(paths.output, id);
  return {
    base,
    state: path.join(base, 'state.json'),
    logs: path.join(base, 'logs'),
    shots: path.join(base, 'shots'),
    audio: path.join(base, 'audio'),
    narration: path.join(base, 'audio/narration'),
    edit: path.join(base, 'edit'),
    qc: path.join(base, 'qc'),
    final: path.join(base, 'final'),
  };
}

/**
 * The local directories a committed record (projects/<id>/production.json, config/characters/artifacts.json) must not
 * name: the repository is public, and a home directory can name its owner.
 */
export interface LocalPlaces {
  /** the checkout, written `.` */
  root: string;
  /** the output directory, written `$FAE_OUTPUT_DIR` when it is outside the checkout (inside it, it is part of `.`) */
  output?: string;
  /** the home directory, written `~` (never when it is the filesystem root) */
  home?: string;
}

/**
 * This checkout, its output directory and this user's home directory, as they are now. No home directory when the
 * system knows none: os.homedir() throws when HOME is unset and the user has no passwd entry, and a run must still
 * record its result then.
 */
export function localPlaces(): LocalPlaces {
  let home: string | undefined;
  try {
    home = os.homedir();
  } catch {
    home = undefined;
  }
  return { root: paths.root, output: paths.output, home };
}

/** Is `dir` the directory `parent` or inside it? */
const within = (dir: string, parent: string) => {
  const r = path.relative(parent, dir);
  return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
};
/** without trailing separators; '' for nothing, or for a filesystem root ('/', 'C:\\'), which is never replaced */
const trimDir = (dir: string | undefined) => {
  if (!dir) return '';
  const d = dir.replace(/(?<=.)[\\/]+$/, '');
  return /^(?:[\\/]|[A-Za-z]:[\\/]?)$/.test(d) ? '' : d;
};
/** the directory as given and, when it differs and exists, as the system resolves it (a tool may print either) */
const spellings = (dir: string) => {
  try {
    const real = fs.realpathSync.native(dir);
    return real === dir ? [dir] : [dir, real];
  } catch {
    return [dir];
  }
};
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** what may come right before a path in tool output: start of text, a delimiter, or a file:// URL */
const BEFORE = String.raw`(?<=^|[\s'"\x60=:;,()\[\]{}<>|]|file://)`;
/** what may come right after a directory's own name: a separator, a delimiter, a full stop that ends a sentence, or the end */
const AFTER = String.raw`(?=$|[\\/\s'"\x60:;,()\[\]{}<>|]|\.(?:\s|$))`;

/**
 * Text for a committed record, such as a tool's error message: the checkout written `.`, an output directory outside it
 * `$FAE_OUTPUT_DIR` and the home directory `~`, wherever they appear as a whole directory name (`<checkout>-other` or
 * `<checkout>2` are other directories and stay). The longest match wins, so a path in a checkout inside the home
 * directory reads `./…`, never `~/…`. Other paths (system directories, a Windows path on Linux) are left as they are.
 * Local-only files (output/<id>/state.json, logs) keep the full paths: they are not committed, and the paths help
 * debugging.
 */
export function withoutLocalPaths(text: string, places: LocalPlaces = localPlaces()): string {
  const root = trimDir(places.root);
  const output = trimDir(places.output);
  const home = trimDir(places.home);
  const names: Array<[string, string]> = [];
  if (root) names.push(...spellings(root).map((d): [string, string] => [d, '.']));
  if (output && !(root && within(output, root))) names.push(...spellings(output).map((d): [string, string] => [d, '$FAE_OUTPUT_DIR']));
  if (home) names.push(...spellings(home).map((d): [string, string] => [d, '~']));
  if (!text || !names.length) return text;
  names.sort((a, b) => b[0].length - a[0].length); // stable: of one spelling, the checkout comes before the others
  const as = new Map<string, string>();
  for (const [d, a] of names) if (!as.has(d)) as.set(d, a);
  const re = new RegExp(`${BEFORE}(?:${names.map(([d]) => escapeRegExp(d)).join('|')})${AFTER}`, 'g');
  return text.replace(re, (d) => as.get(d) ?? d);
}

/**
 * The end of a tool's output for an error message: at most `max` characters, starting after a separator (a line break,
 * or what the lines were joined with), never inside a line. A path cut in two is not recognised by withoutLocalPaths,
 * and its first part (a home directory's name, for one) would stay in a committed record. One line longer than `max`:
 * from its next word; no word boundary at all: nothing.
 */
export function outputTail(text: string, max: number, sep = '\n'): string {
  if (text.length <= max) return text;
  const from = text.length - max;
  const tail = text.slice(from);
  if (from >= sep.length && text.startsWith(sep, from - sep.length)) return tail;
  const at = tail.indexOf(sep);
  if (at >= 0) return tail.slice(at + sep.length);
  const word = tail.search(/\s/);
  return word >= 0 ? tail.slice(word + 1) : '';
}

/**
 * A file's path for a committed record: repository-relative (`output/<id>/final/<id>.mp4`) inside the checkout, else
 * through `$FAE_OUTPUT_DIR` or `~` (withoutLocalPaths). resolveRecordedPath reads it back.
 */
export function recordedPath(file: string, places: LocalPlaces = localPlaces()): string {
  const abs = path.resolve(file);
  const root = trimDir(places.root);
  if (root && within(abs, root)) return path.relative(root, abs) || '.';
  return withoutLocalPaths(abs, places);
}

/**
 * The file a recorded path names here: `$FAE_OUTPUT_DIR/…` in this output directory, `~/…` in this home directory,
 * anything else relative to the checkout (records written before recordedPath name files relative to it, or absolute).
 */
export function resolveRecordedPath(recorded: string, places: LocalPlaces = localPlaces()): string {
  const m = /^(\$FAE_OUTPUT_DIR|~)(?:[\\/](.*))?$/s.exec(recorded);
  const base = m && (m[1] === '~' ? places.home : places.output);
  if (m && base) return path.join(base, m[2] ?? '');
  return path.resolve(places.root, recorded);
}
