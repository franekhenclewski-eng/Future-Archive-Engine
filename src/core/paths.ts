/** Canonical filesystem layout. Code (git) vs. heavy output (gitignored). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** an environment variable's value without surrounding whitespace, or undefined when it is unset or blank */
const envValue = (name: string, env: NodeJS.ProcessEnv = process.env) => env[name]?.trim() || undefined;

/** The output directory as the environment sets it now: FAE_OUTPUT_DIR, else `output/` in the checkout. */
export function outputRoot(env: NodeJS.ProcessEnv = process.env): string {
  const dir = envValue('FAE_OUTPUT_DIR', env);
  return dir ? path.resolve(dir) : path.join(ROOT, 'output');
}

/**
 * The scratch projects tree FAE_PROJECTS_DIR names, or undefined when it is unset. A scratch tree needs its own
 * output directory (FAE_OUTPUT_DIR): sharing `output/<id>/` with the tracked project of the same id would mix their
 * state, run lock and versions, so FAE_PROJECTS_DIR without FAE_OUTPUT_DIR is refused.
 */
export function scratchProjectsDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dir = envValue('FAE_PROJECTS_DIR', env);
  if (!dir) return undefined;
  if (!envValue('FAE_OUTPUT_DIR', env)) throw new Error(`FAE_PROJECTS_DIR (${dir}) is set without FAE_OUTPUT_DIR: a scratch projects tree needs its own output directory (set FAE_OUTPUT_DIR too)`);
  return path.resolve(dir);
}

let outputOverride: string | undefined;

export const paths = {
  root: ROOT,
  projects: path.join(ROOT, 'projects'),
  /** Technical test scenes (not films of the series): same spec format, resolved by id after `projects/`. */
  testbeds: path.join(ROOT, 'testbeds'),
  /**
   * Where productions write (FAE_OUTPUT_DIR, else ./output), read each time it is used, so a change of the variable
   * applies at once. Assigning it pins a directory for this process (tests).
   */
  get output(): string {
    return outputOverride ?? outputRoot();
  },
  set output(dir: string) {
    outputOverride = dir;
  },
  runtimeDist: path.join(ROOT, 'dist/runtime'),
  runtimeSrc: path.join(ROOT, 'src/engines/render/runtime'),
  fonts: path.join(ROOT, 'assets/fonts'),
};

/**
 * A project's spec directory: `projects/<id>`, or `testbeds/<id>` when only a testbed has that id. With
 * FAE_PROJECTS_DIR set (read on every call), always `$FAE_PROJECTS_DIR/<id>`: a scratch copy never falls back to the
 * repository's trees, so a run meant for the copy cannot write a tracked record.
 */
export function projectDir(id: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) throw new Error(`Invalid project id "${id}"`);
  const scratch = scratchProjectsDir();
  if (scratch) return path.join(scratch, id);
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
    /** run journals: runs/<runId>/ (progress, events, interrupted.json, …); evidence, never authority */
    runs: path.join(base, 'runs'),
    /** Three.js frame sequences when frames are kept: frames/<quality>/<shot>/ */
    frames: path.join(base, 'frames'),
    /** immutable registered versions: outputs/v<NNNN>-<quality>/ */
    outputs: path.join(base, 'outputs'),
    /** staging for agent-mediated delivery transports */
    outbox: path.join(base, 'outbox'),
  };
}

/** The file in an output directory that names the projects tree it belongs to (bindOutputOrigin). */
export const ORIGIN_FILE = '.origin';

const realDir = (dir: string) => {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return path.resolve(dir);
  }
};

/**
 * Bind a project's output directory `outBase` to the projects tree its spec lives in (`projectsTree`, e.g. the
 * directory holding projects/<id>): the first run records the tree's real path in `<outBase>/.origin`; a run of the same
 * id from another tree is refused, naming both. A scratch copy of a testbed and the tracked testbed can then never share
 * `output/<id>/` (its state, run lock and versions). Returns the bound tree.
 */
export function bindOutputOrigin(outBase: string, projectsTree: string): string {
  const tree = realDir(projectsTree);
  const file = path.join(outBase, ORIGIN_FILE);
  let bound: string | undefined;
  try {
    bound = fs.readFileSync(file, 'utf8').trim() || undefined;
  } catch {
    bound = undefined;
  }
  if (bound === undefined) {
    fs.mkdirSync(outBase, { recursive: true });
    fs.writeFileSync(file, tree + '\n');
    return tree;
  }
  if (bound !== tree)
    throw new Error(
      `${outBase} belongs to the projects tree ${bound}, but this run's spec is in ${tree}: set FAE_OUTPUT_DIR to another output directory for this tree (remove ${file} only if ${bound} was moved to ${tree})`,
    );
  return bound;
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
  /** the home directory, written `~` (never when it is the filesystem root); `~/…` in a record is read back from it */
  home?: string;
  /** the user database's home directory when HOME names another one: also written `~`, never read back */
  userHome?: string;
}

/** the home directory `read` gives when it is an absolute path other than the filesystem root, else undefined */
const homeFrom = (read: () => string) => {
  try {
    const dir = read();
    return path.isAbsolute(dir) && trimDir(dir) ? dir : undefined;
  } catch {
    return undefined;
  }
};

/**
 * This checkout, its output directory and this user's home directory, as they are now: as HOME gives it
 * (os.homedir()), else as the user database does (os.userInfo().homedir), which is also `userHome` when HOME names
 * another one. HOME can be empty, `/` or another directory while tools still print the user's own home
 * directory, which names them. No home directory when the system knows none: both throw when HOME is unset and the
 * user has no passwd entry, and a run must still record its result then.
 */
export function localPlaces(): LocalPlaces {
  const home = homeFrom(() => os.homedir());
  const user = homeFrom(() => os.userInfo().homedir);
  return { root: paths.root, output: paths.output, home: home ?? user, userHome: home && user !== home ? user : undefined };
}

/** Is `dir` the directory `parent` or inside it? */
const within = (dir: string, parent: string) => {
  const r = path.relative(parent, dir);
  return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
};
/** a filesystem root: '/', 'C:\\' */
const isFsRoot = (dir: string) => /^(?:[\\/]|[A-Za-z]:[\\/]?)$/.test(dir);
/**
 * without trailing separators; '' for nothing, or for a filesystem root, however it is written ('/', '//', '/.',
 * '/tmp/..', 'C:\\'), which is never replaced
 */
const trimDir = (dir: string | undefined) => {
  if (!dir) return '';
  const d = dir.replace(/(?<=.)[\\/]+$/, '');
  return isFsRoot(d) || isFsRoot(path.resolve(d)) ? '' : d;
};
/**
 * the directory as given and, when it differs and exists, as the system resolves it (a tool may print either); never
 * the filesystem root that a link to it resolves to
 */
const spellings = (dir: string) => {
  try {
    const real = fs.realpathSync.native(dir);
    return real === dir || isFsRoot(real) ? [dir] : [dir, real];
  } catch {
    return [dir];
  }
};
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * what may come right before a path in tool output: start of text, a delimiter, a file:// URL or a colour code, also
 * one with colon sub-parameters (ESC[38:5:196m, ESC[38:2::255:0:0m)
 */
const BEFORE = String.raw`(?<=^|[\s'"\x60=:;,()\[\]{}<>|]|file://|\x1b\[[\d;:?]*[A-Za-z])`;
/**
 * what may come right after a directory's own name: a separator, a delimiter, a colour code (ESC) or the end, or the
 * punctuation that ends a sentence (a full stop, `!`, `?`, an ellipsis) when whitespace, a closing bracket, a quote,
 * `,`, `;`, `:`, `|`, a colour code or the end follows it (messages joined with `; ` or `, `; `/srv/fae.bak` and
 * `/srv/fae!x` are other names). Colour codes as in `redact` (scripts/lib/verify-steps.mjs): Playwright wraps each
 * line of an error's call log in them when colours are on: TERM names a colour terminal (also with the output piped)
 * or FORCE_COLOR is set; not on CI.
 */
const AFTER = String.raw`(?=$|[\\/\s'"\x60:;,()\[\]{}<>|\x1b]|[.!?]+(?:$|[\s'"\x60)\]}>,;:|\x1b]))`;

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
  const homes = [trimDir(places.home), trimDir(places.userHome)];
  const names: Array<[string, string]> = [];
  if (root) names.push(...spellings(root).map((d): [string, string] => [d, '.']));
  if (output && !(root && within(output, root))) names.push(...spellings(output).map((d): [string, string] => [d, '$FAE_OUTPUT_DIR']));
  for (const home of homes) if (home) names.push(...spellings(home).map((d): [string, string] => [d, '~']));
  if (!text || !names.length) return text;
  names.sort((a, b) => b[0].length - a[0].length); // stable: of one spelling, the checkout comes before the others
  const as = new Map<string, string>();
  for (const [d, a] of names) if (!as.has(d)) as.set(d, a);
  const re = new RegExp(`${BEFORE}(?:${names.map(([d]) => escapeRegExp(d)).join('|')})${AFTER}`, 'g');
  return text.replace(re, (d) => as.get(d) ?? d);
}

/**
 * `text` with each whole occurrence of the path `file` written `as`: where withoutLocalPaths would find a directory
 * (BEFORE and AFTER it), so another file whose name starts with it (`<file>.partial`, `<file>2`) stays as it is.
 */
export function replacePath(text: string, file: string, as: string): string {
  if (!file) return text;
  return text.replace(new RegExp(`${BEFORE}${escapeRegExp(file)}${AFTER}`, 'g'), () => as);
}

/**
 * A JSON value with every text in it relocated (`relocate`; by default withoutLocalPaths), an object's keys too, as they
 * can name files. For a record of plain values, before it is serialised: in JSON text a line break is written `\n`, and
 * a path right after it is not found.
 */
export function withoutLocalPathsIn<T>(value: T, relocate?: (text: string) => string): T {
  const places = localPlaces();
  const text = relocate ?? ((t: string) => withoutLocalPaths(t, places));
  const walk = (v: unknown): unknown =>
    typeof v === 'string'
      ? text(v)
      : Array.isArray(v)
        ? v.map(walk)
        : v && Object.getPrototypeOf(v) === Object.prototype
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x)]))
          : v;
  return walk(value) as T;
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

/** What headAndTail puts where it left text out. */
export const ELISION = ' … ';

/**
 * What ends a word for headAndTail: whitespace, else also a delimiter around a path in tool output (a quote, `,`, `;`,
 * a bracket, `|`, `=`; not `:`, which `file:` and `C:` put before one). withoutLocalPaths recognises a whole path that
 * a part starts or ends with at either.
 */
const WORD_ENDS = [/\s/, /[\s'"\x60=;,()[\]{}<>|]/] as const;

/**
 * Where withoutLocalPaths could find a path: a separator, also after a drive letter, where a path may start (BEFORE);
 * not the `//` after a URL's scheme, any scheme (a letter, then letters, digits, `+`, `.` or `-`: `https://`, `s3://`,
 * `svn+ssh://`), as no local directory starts with `//`. A `/` inside a word (base64, a URL's path) starts none.
 */
const PATH_START = new RegExp(String.raw`${BEFORE}(?:[A-Za-z]:)?(?!(?<=[A-Za-z][A-Za-z\d+.-]*:)[\\/]{2})[\\/]`, 'g');

/** Does the word [start, end) of `text` hold a place withoutLocalPaths could find a path at (PATH_START)? */
function holdsPath(text: string, [start, end]: [number, number]): boolean {
  PATH_START.lastIndex = start;
  const m = PATH_START.exec(text);
  return m !== null && m.index < end;
}

/** `at`, or the index next to it (forward, or `back`) where `at` falls between the two halves of a surrogate pair */
function wholeCharacter(text: string, at: number, back: boolean): number {
  const split = /[\uD800-\uDBFF]/.test(text[at - 1] ?? '') && /[\uDC00-\uDFFF]/.test(text[at] ?? '');
  return split ? at + (back ? -1 : 1) : at;
}

/** The word of `text` that index `at` falls in, [start, end) between two word ends; [at, at] when `at` is between words. */
function wordAround(text: string, at: number, end: RegExp): [number, number] {
  const edge = (i: number) => i <= 0 || i >= text.length || end.test(text[i - 1]!) || end.test(text[i]!);
  let s = at;
  let e = at;
  while (!edge(s)) s--;
  while (!edge(e)) e++;
  return [s, e];
}

/**
 * Where headAndTail cuts near `at` for a part of `room` characters: at the edge of the word `at` falls in, the next (a
 * tail's start, forward) or the previous (a head's end, `back`), when that edge is within half the room: of the word
 * between whitespace, else of the word between delimiters (JSON). Further away, at that edge only when the word holds a
 * place withoutLocalPaths could find a path at (holdsPath: a path cut in two is not recognised); else, in a long word
 * with no path in it (an encoded blob such as base64, a URL, a long name), at `at` itself, as a plain slice cuts, moved
 * by one where it would split a surrogate pair: an edge further away would lose most of the part, or all of it.
 */
function cutNear(text: string, at: number, room: number, back = false): number {
  let word: [number, number] = [at, at];
  for (const end of WORD_ENDS) {
    word = wordAround(text, at, end);
    const to = back ? word[0] : word[1];
    if (Math.abs(to - at) <= room / 2) return to;
  }
  return holdsPath(text, word) ? word[back ? 0 : 1] : wholeCharacter(text, at, back);
}

/**
 * A long message for a bounded record: at most `max` characters, its start (up to a third) and its end with ELISION
 * between them. A tool's error usually comes last (a Python exception after its traceback, which a Blender failure
 * message ends with) and what failed comes first (shot, exit code): keeping only the start loses the error. Each part
 * is cut between words (whitespace or a delimiter, cutNear), so a path is not cut in two (withoutLocalPaths would not
 * recognise the part left, and a home directory's name could stay in a record); the room a cut frees at the end goes to
 * the start. Only a long word with no path in it is cut inside (never inside a character), where its edge is more than
 * half a part's room away: a message with no whitespace (a long token such as base64, a URL, JSON) keeps its start and
 * its end. A path whose own name holds whitespace or a delimiter (`/srv/it's here/…`) can be cut there: text for a
 * committed record is relocated (withoutLocalPaths) before it is cut, as the runner does.
 */
export function headAndTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = max - ELISION.length;
  if (room <= 0) return outputTail(text, max, ' ');
  const tailRoom = room - Math.floor(room / 3);
  const tail = text.slice(cutNear(text, text.length - tailRoom, tailRoom)).trimStart();
  const headRoom = room - tail.length;
  const head = text.slice(0, cutNear(text, headRoom, headRoom, true)).trimEnd();
  return `${head}${ELISION}${tail}`;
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
