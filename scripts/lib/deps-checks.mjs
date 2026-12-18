/**
 * The checks behind `node scripts/deps-report.mjs --check`: the licence and install-script
 * allow-lists, an SPDX licence-expression evaluator, the package-lock.json and package.json rules for sources,
 * integrity, install scripts and the other values npm acts on, as pure functions with no I/O so tests can import them,
 * and npm's own view of the lock (npmLockProblems), which loads the lock with the arborist of the npm that installs
 * it. docs/DEPENDENCIES.md says what they cover.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/** Licences a locked package may declare: SPDX ids, or a whole "<id> WITH <exception>" term. */
export const ALLOWED = new Set(['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'MPL-2.0', 'LGPL-3.0-or-later', 'Python-2.0', 'Unlicense']);

/** Packages allowed to run an install script (a lock entry with `hasInstallScript`), by package name. */
export const INSTALL_SCRIPTS = new Set(['esbuild', 'fsevents', 'onnxruntime-node', 'protobufjs']);

/**
 * Reviewed bundles: the only bundled (`inBundle`) lock entries that may have neither `integrity` nor `resolved`. Keyed
 * by the bundling package's "<name>@<version>": its sha512 `integrity`, its `bundleDependencies` (package names), and
 * the "<path below it>@<version>" of each inBundle entry `npm install --package-lock-only <name>@<version>` writes for
 * it. Those entries must be exactly the packages in the tarball's node_modules: npm fetches from the registry, with no
 * hash from the lock, any package there that it does not count as bundled (it writes one as `extraneous`), even when
 * the lock leaves it out, so a bundle with such a package cannot be recorded. npm decides by itself what is bundled,
 * and it reads a bundled package's install scripts from the tarball, not from `hasInstallScript`. So a record is added
 * only after reviewing the bundled packages, install scripts included. Empty: the lock bundles nothing.
 * @type {ReadonlyMap<string, { integrity: string, bundleDependencies: readonly string[], entries: readonly string[] }>}
 */
export const BUNDLES = new Map();

/** The only source a locked package may come from. */
export const NPM_REGISTRY = 'https://registry.npmjs.org/';

const OPERATORS = new Set(['AND', 'OR', 'WITH']);

/**
 * Parse an SPDX licence expression: parentheses, AND binding tighter than OR, `<id> WITH <exception>` kept as one
 * term. Operators must be upper case. Returns null for anything that is not such an expression (a missing
 * licence, "SEE LICENSE IN …", unbalanced parentheses, a dangling operator).
 * @param {unknown} expr
 * @returns {{ licence: string } | { op: 'AND' | 'OR', args: object[] } | null}
 */
export function parseSpdx(expr) {
  if (typeof expr !== 'string') return null;
  const tokens = expr.match(/[()]|[^\s()]+/g) ?? [];
  let i = 0;
  const fail = () => {
    throw new SyntaxError(`not an SPDX expression: ${expr}`);
  };
  const id = () => {
    const t = tokens[i++];
    if (t === undefined || t === '(' || t === ')' || OPERATORS.has(t)) fail();
    return t;
  };
  const primary = () => {
    if (tokens[i] === '(') {
      i++;
      const node = expression();
      if (tokens[i++] !== ')') fail();
      return node;
    }
    const licence = id();
    if (tokens[i] !== 'WITH') return { licence };
    i++;
    return { licence: `${licence} WITH ${id()}` };
  };
  const chain = (op, operand) => () => {
    const args = [operand()];
    while (tokens[i] === op) {
      i++;
      args.push(operand());
    }
    return args.length === 1 ? args[0] : { op, args };
  };
  const conjunction = chain('AND', primary);
  const expression = chain('OR', conjunction);
  try {
    const tree = expression();
    return i === tokens.length ? tree : null;
  } catch {
    return null;
  }
}

/**
 * Does an SPDX licence expression let us use the package under the allow-list? An OR needs one allowed branch, an
 * AND needs every part; a WITH term counts only if the whole "<id> WITH <exception>" is listed; anything that does
 * not parse is not allowed. Identifiers are compared case-insensitively, as SPDX 2.3 (annex D) says; operators must
 * be upper case (parseSpdx). Deprecated identifiers and the "+" suffix are not mapped to current identifiers: they
 * pass only if listed as written.
 * @param {unknown} expr
 * @param {ReadonlySet<string>} [allowed]
 */
export function licenceAllowed(expr, allowed = ALLOWED) {
  const listed = new Set([...allowed].map((l) => l.toLowerCase()));
  const ok = (n) => (n.op === 'OR' ? n.args.some(ok) : n.op === 'AND' ? n.args.every(ok) : listed.has(n.licence.toLowerCase()));
  const tree = parseSpdx(expr);
  return tree !== null && ok(tree);
}

/** The package a `packages` entry of package-lock.json installs: its `name` (an npm alias), else its folder name. */
export function lockEntryName(key, entry) {
  if (typeof entry?.name === 'string') return entry.name;
  const at = key.lastIndexOf('node_modules/');
  return at < 0 ? key : key.slice(at + 'node_modules/'.length);
}

/** The registry tarball URL of a package version. */
export const registryTarball = (name, version) => `${NPM_REGISTRY}${name}/-/${name.split('/').pop()}-${version}.tgz`;

/**
 * An npm package name, optionally scoped: URL-safe characters, not starting with "." or "_" (so no "." or ".."
 * path segment). Upper case is allowed for legacy packages such as JSONStream.
 */
const NAME = '(?:@[A-Za-z0-9~-][A-Za-z0-9._~-]*/)?[A-Za-z0-9~-][A-Za-z0-9._~-]*';
const PACKAGE_NAME = new RegExp(`^${NAME}$`);
/** A `packages` key: node_modules folders of package names, nested for dependencies that could not be hoisted. */
const LOCK_KEY = new RegExp(`^node_modules/${NAME}(?:/node_modules/${NAME})*$`);
/** An exact semver version (no range, no path characters). */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
/** One complete sha512 Subresource Integrity hash (64 bytes, base64). */
const SHA512 = /^sha512-[A-Za-z0-9+/]{86}==$/;
/** A spec npm reads as a local tarball (npm-package-arg's isFileType, its unescaped "." included). */
const TARBALL = /[.](?:tgz|tar.gz|tar)$/i;
/** An npm alias: `npm:<name>`, optionally `@<spec>`. */
const ALIAS = new RegExp(`^npm:(${NAME})(?:@([\\s\\S]*))?$`);
/** A registry version, range or dist-tag: no URL scheme, path, git committish or user@host, and no tarball file name. */
const registryRange = (spec) => !/[:/\\#@]/.test(spec) && !spec.startsWith('.') && !TARBALL.test(spec);

/**
 * Is `spec` a dependency spec that npm resolves from the registry: a semver version, range or dist-tag with no ":",
 * "/", "\", "#" or "@" that does not start with "." and does not end in a tarball suffix (a leading "~" is a tilde
 * range; "~/" is a path and has a "/"), or `npm:<package name>`, optionally `@<such a spec>`? Anything else is a URL,
 * a git repository or a local path (npm-package-arg: isURL, isGit, hosted git shorthands, isFileSpec, isFileType), and
 * npm installs it from that source, outside the lock.
 * @param {unknown} spec
 */
export function registrySpec(spec) {
  if (typeof spec !== 'string') return false;
  const alias = ALIAS.exec(spec);
  if (alias) return !TARBALL.test(alias[1]) && (alias[2] === undefined || registryRange(alias[2]));
  return registryRange(spec);
}
/**
 * The fields npm 10 and 11 write in the lock entry of a package under node_modules (arborist 8 and 9, shrinkwrap.js
 * metaFromNode; `libc` since npm 11.11, arborist 9.4). npm reads the entry as the package's own manifest, so it acts on
 * any other field: a `scripts` written into the lock runs as an install script. npm 10 reads `libc` only in its
 * platform check, as it reads `os` and `cpu`. npm writes `devDependencies` only for the root and for workspace
 * folders, never for a package under node_modules. npm 12 (arborist 10) adds `patched`, `packageExtensionsApplied` and
 * `npmExtensionApplied`: they stay rejected (fail closed) until they are reviewed.
 */
const LOCK_ENTRY_FIELDS = new Set([
  'name',
  'version',
  'resolved',
  'integrity',
  'license',
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'bundleDependencies',
  'acceptDependencies',
  'funding',
  'engines',
  'os',
  'cpu',
  'libc',
  'hasShrinkwrap',
  'hasInstallScript',
  'bin',
  'deprecated',
  'workspaces',
  'inBundle',
  'extraneous',
  'peer',
  'dev',
  'optional',
  'devOptional',
  'link',
]);

/** The flags of a lock entry. npm writes each only as `true` (metaFromNode), and reads any value by its truthiness. */
const FLAGS = ['optional', 'dev', 'devOptional', 'peer', 'extraneous', 'inBundle', 'hasShrinkwrap', 'hasInstallScript', 'link'];

/** The dependency maps of a lock entry: npm builds a dependency from each of their entries (`devDependencies` too, on the root). */
const DEPENDENCY_MAPS = ['dependencies', 'optionalDependencies', 'peerDependencies', 'acceptDependencies'];

/** A plain JSON object: not null, not an array. */
const isMap = (m) => m !== null && typeof m === 'object' && !Array.isArray(m);

/** The location of a `packages` entry in a message: its key, or the root entry. */
const where = (key) => (key === '' ? 'package-lock.json root entry' : key);

/** Why a spec that is not a registry spec fails. */
const NOT_REGISTRY = 'not a registry version, range, tag or npm: alias (npm would install it from that source, outside the lock)';

/**
 * The dependency maps `maps` of an entry (or package.json) at `at`: objects of registry specs. npm reads other shapes
 * too: it makes a dependency of each item of an array or a string, named by its index (arborist node.js,
 * `Object.entries(deps || {})`). A spec that is not a registry spec (registrySpec) is a URL, a git repository or a
 * path: npm installs it from there whenever the locked package does not satisfy it, and checks it against nothing
 * in the lock.
 */
function mapProblems(at, e, maps) {
  const problems = [];
  for (const field of maps) {
    if (!Object.hasOwn(e, field)) continue;
    const m = e[field];
    if (!isMap(m)) {
      problems.push(`${at}: ${field} is not an object of package names and version strings (npm makes a dependency of each item of an array or a string)`);
      continue;
    }
    for (const [name, spec] of Object.entries(m)) {
      if (typeof spec !== 'string') problems.push(`${at}: ${field}[${JSON.stringify(name)}] is not a string`);
      else if (!registrySpec(spec)) problems.push(`${at}: ${field}[${JSON.stringify(name)}] = ${JSON.stringify(spec)}: ${NOT_REGISTRY}`);
    }
  }
  return problems;
}

/** The shapes npm writes for `peerDependenciesMeta` (an object of objects) and `bundleDependencies` (true, or package names). */
function metaProblems(at, e) {
  const problems = [];
  if (Object.hasOwn(e, 'peerDependenciesMeta') && !(isMap(e.peerDependenciesMeta) && Object.values(e.peerDependenciesMeta).every(isMap))) {
    problems.push(`${at}: peerDependenciesMeta is not an object of objects`);
  }
  const bd = e.bundleDependencies;
  if (Object.hasOwn(e, 'bundleDependencies') && !(bd === true || (Array.isArray(bd) && bd.every((n) => typeof n === 'string')))) {
    problems.push(`${at}: bundleDependencies is neither true nor an array of package names`);
  }
  return problems;
}

/**
 * The lock keys the root reaches through dependencies npm never treats as optional, as npm computes its flags
 * (arborist calc-dep-flags.js): an edge is optional when the name is in `optionalDependencies` or is a peer dependency
 * marked optional in `peerDependenciesMeta`; for a name in several maps, optional, then the root's devDependencies,
 * win, in npm's order. The maps are read as npm reads them (arborist node.js, _loadDeps): the keys of any value, so an
 * array's or a string's indexes are names; peer dependencies only from an object; a peer optional when its
 * peerDependenciesMeta `optional` is truthy. A name resolves to the nearest node_modules folder that holds it, from the
 * entry outwards.
 */
function requiredKeys(packages) {
  const resolve = (from, name) => {
    for (let base = from; ;) {
      const key = `${base ? `${base}/` : ''}node_modules/${name}`;
      if (Object.hasOwn(packages, key)) return key;
      if (!base) return null;
      const at = base.lastIndexOf('/node_modules/');
      base = at < 0 ? '' : base.slice(0, at);
    }
  };
  const names = (m) => Object.keys(m || {});
  const required = new Set();
  const queue = [''];
  while (queue.length > 0) {
    const key = queue.pop();
    const e = Object.hasOwn(packages, key) ? packages[key] : undefined;
    if (!e || typeof e !== 'object') continue;
    const optional = new Map();
    const peers = e.peerDependencies;
    if (peers && typeof peers === 'object') {
      const meta = e.peerDependenciesMeta || {};
      for (const n of names(peers)) optional.set(n, Boolean(meta[n]?.optional));
    }
    for (const n of names(e.dependencies)) optional.set(n, false);
    for (const n of names(e.optionalDependencies)) optional.set(n, true);
    if (key === '') for (const n of names(e.devDependencies)) optional.set(n, false);
    for (const [n, opt] of optional) {
      const to = opt ? null : resolve(key, n);
      if (to !== null && !required.has(to)) {
        required.add(to);
        queue.push(to);
      }
    }
  }
  return required;
}

/**
 * Does an entry declare a bundle: `bundleDependencies` true, or an array that is not empty (arborist reify.js unpacks
 * the bundle of a package whose `bundleDependencies` has a length; `true` is rejected with it, since it names nothing
 * a BUNDLES record could match).
 */
const declaresBundle = (e) => e.bundleDependencies === true || (Array.isArray(e.bundleDependencies) && e.bundleDependencies.length > 0);

/**
 * The entry that bundles a bundled (`inBundle`) entry: the nearest enclosing entry that is not itself bundled, if it
 * declares `bundleDependencies`. Null for an entry bundled by the root project (npm installs those from the
 * registry like any other), for one whose enclosing entries are missing, and for one below an entry that declares no
 * bundle: for lockfileVersion 2 and 3 npm does not read the `inBundle` flag, it goes by the enclosing entries'
 * `bundleDependencies` (arborist node.js, getBundler), so such an entry is an ordinary one.
 */
function bundlerOf(key, packages) {
  for (let k = key; ;) {
    const at = k.lastIndexOf('/node_modules/');
    if (at < 0) return null;
    k = k.slice(0, at);
    const p = Object.hasOwn(packages, k) ? packages[k] : undefined;
    if (!p || typeof p !== 'object') return null;
    if (!p.inBundle) return declaresBundle(p) ? k : null;
  }
}

/**
 * Why the bundler `b` at `key` is not a reviewed bundle, or null when it is: it matches its BUNDLES record (version,
 * integrity, and bundleDependencies with the same names). bundleDependencies must be an array of strings: npm bundles
 * a package only when the array includes its name, so a nested array or any other value bundles nothing, and npm then
 * fetches the recorded entries from the registry with no hash from the lock.
 */
function bundlerProblem(key, b, bundles) {
  const id = `${lockEntryName(key, b)}@${b.version}`;
  const rec = bundles.get(id);
  if (!rec) return `no BUNDLES record for ${id}`;
  if (b.integrity !== rec.integrity) return `${id} has another integrity than its BUNDLES record`;
  const declared = Array.isArray(b.bundleDependencies) && b.bundleDependencies.every((n) => typeof n === 'string') ? new Set(b.bundleDependencies) : null;
  const reviewed = new Set(rec.bundleDependencies);
  if (!declared || declared.size !== reviewed.size || ![...declared].every((n) => reviewed.has(n))) return `${id} declares other bundleDependencies than its BUNDLES record`;
  return null;
}

/**
 * Why the bundled entry `key` of the bundler at `bundlerKey` is not a reviewed bundled dependency, or null when it is:
 * the bundler is reviewed (bundlerProblem) and its record lists the entry's path and version.
 */
function bundleProblem(key, version, bundlerKey, packages, bundles) {
  const b = packages[bundlerKey];
  const why = bundlerProblem(bundlerKey, b, bundles);
  if (why) return why;
  const id = `${lockEntryName(bundlerKey, b)}@${b.version}`;
  return bundles.get(id).entries.includes(`${key.slice(bundlerKey.length + 1)}@${version}`) ? null : `not in the BUNDLES record of ${id}`;
}

/**
 * Lockfile rules (package-lock.json). The lock has lockfileVersion 2 or 3: for an older or missing version npm
 * ignores the `hasInstallScript` flags and reads every package's scripts. The root entry is an object, as npm writes
 * it; its dependency maps (devDependencies included), peerDependenciesMeta and bundleDependencies have the shapes npm
 * writes, and its specs are registry specs. Every other entry:
 *  - is not a link (a workspace or local folder: npm treats any truthy `link` as one);
 *  - carries only the fields npm 10 and 11 write in a lock entry (LOCK_ENTRY_FIELDS): npm reads the entry as the
 *    package's own manifest, so a `scripts` field there runs;
 *  - has its flags (FLAGS) exactly `true` when present: npm writes no other value, and reads any value by its
 *    truthiness, so `optional: "false"` makes an entry optional;
 *  - has dependency maps, peerDependenciesMeta and bundleDependencies of the shapes npm writes (objects of strings,
 *    an object of objects, true or package names): npm makes a dependency of each item of an array or a string;
 *  - has only registry specs in its dependency maps (registrySpec): npm installs a URL, git or path spec that the
 *    locked package does not satisfy from that source, outside the lock;
 *  - is not marked `optional` (read as npm reads it, by truthiness) when the root needs it through dependencies that
 *    are not optional: npm trusts that flag, and when such an entry fails to install it removes everything up to the
 *    root project;
 *  - has no `hasShrinkwrap`: npm installs the dependencies of such a package from the npm-shrinkwrap.json in its
 *    tarball and ignores the lock's entries below it;
 *  - when it declares a bundle (`bundleDependencies` true or a non-empty array), matches its BUNDLES record, whether
 *    or not the lock lists the bundled entries: npm unpacks the bundle from the package's tarball either way;
 *  - runs no install script unless its package is on the install-script allow-list (bundled packages included);
 *  - has a key made of node_modules folders of package names, a valid `name` if it has one (an npm alias), and an
 *    exact semver `version`, so the registry URL built from them has no "." or ".." segment;
 *  - has an `integrity` that is one sha512 hash, and a `resolved` that is the NPM_REGISTRY tarball of the entry's
 *    own package and version, so a lock key cannot stand for another package. A bundled dependency (`inBundle`)
 *    written as npm writes one, with neither field, is exempt only when its bundle is reviewed (BUNDLES): npm then
 *    takes it from the bundler's tarball, which the recorded integrity pins, whenever it installs the bundler. Any
 *    other inBundle entry below a bundling entry is reported, and checked like an ordinary entry, since npm may fetch
 *    it from the registry.
 * @param {any} lock parsed package-lock.json
 * @param {ReadonlySet<string>} [installScripts]
 * @param {ReadonlyMap<string, { integrity: string, bundleDependencies: readonly string[], entries: readonly string[] }>} [bundles]
 * @returns {string[]} one line per problem, empty when the lock passes
 */
export function lockfileProblems(lock, installScripts = INSTALL_SCRIPTS, bundles = BUNDLES) {
  const packages = lock?.packages;
  if (!packages || typeof packages !== 'object') return ['package-lock.json has no "packages" section (lockfileVersion 2 or 3 expected)'];
  const problems = [];
  if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) problems.push(`package-lock.json: lockfileVersion ${lock.lockfileVersion} (2 or 3 expected)`);
  const root = packages[''];
  if (isMap(root)) problems.push(...mapProblems(where(''), root, [...DEPENDENCY_MAPS, 'devDependencies']), ...metaProblems(where(''), root));
  else problems.push(`${where('')} is missing or not an object (npm writes one for the root project)`);
  const required = requiredKeys(packages);
  for (const [key, entry] of Object.entries(packages)) {
    if (key === '') continue;
    const e = entry && typeof entry === 'object' ? entry : {};
    if (e.link) {
      problems.push(`${key}: a link (workspace or local folder), not a registry package`);
      continue;
    }
    const unknown = Object.keys(e).filter((f) => !LOCK_ENTRY_FIELDS.has(f));
    if (unknown.length > 0) problems.push(`${key}: ${unknown.join(', ')}: not a field npm 10 or 11 writes for a package under node_modules (npm reads the entry as the package's own manifest)`);
    const odd = FLAGS.filter((f) => Object.hasOwn(e, f) && e[f] !== true);
    if (odd.length > 0) problems.push(`${key}: ${odd.map((f) => `${f} = ${JSON.stringify(e[f])}`).join(', ')}: npm writes a flag only as true, and reads any other value by its truthiness`);
    problems.push(...mapProblems(key, e, DEPENDENCY_MAPS), ...metaProblems(key, e));
    if (e.optional && required.has(key)) problems.push(`${key}: marked optional, but the root needs it through dependencies that are not optional`);
    if (e.hasShrinkwrap) problems.push(`${key}: hasShrinkwrap: npm installs this package's dependencies from the npm-shrinkwrap.json in its tarball, which the gate cannot check`);
    if (declaresBundle(e)) {
      const why = bundlerProblem(key, e, bundles);
      if (why) problems.push(`${key}: bundleDependencies: npm unpacks a bundle from this package's tarball, but ${why}`);
    }
    const name = lockEntryName(key, e);
    if (e.hasInstallScript && !installScripts.has(name)) problems.push(`${key}: ${name} has an install script and is not on the install-script allow-list`);
    if (!LOCK_KEY.test(key)) {
      problems.push(`${key}: not a node_modules path of package names`);
      continue;
    }
    if (e.name !== undefined && !(typeof e.name === 'string' && PACKAGE_NAME.test(e.name))) {
      problems.push(`${key}: name ${e.name} is not a package name`);
      continue;
    }
    if (!(typeof e.version === 'string' && SEMVER.test(e.version))) {
      problems.push(`${key}: version ${e.version} is not an exact semver version`);
      continue;
    }
    const bundler = e.inBundle ? bundlerOf(key, packages) : null;
    const unreviewed = bundler === null ? null : bundleProblem(key, e.version, bundler, packages, bundles);
    if (unreviewed) problems.push(`${key}: inBundle, but ${unreviewed}`);
    const bundled = bundler !== null && unreviewed === null && e.integrity === undefined && e.resolved === undefined;
    if (bundled) continue;
    if (!(typeof e.integrity === 'string' && SHA512.test(e.integrity))) problems.push(`${key}: integrity is not sha512 (${e.integrity ?? 'missing'})`);
    if (e.resolved === undefined) problems.push(`${key}: no resolved URL`);
    else if (typeof e.resolved !== 'string' || !e.resolved.startsWith(NPM_REGISTRY)) problems.push(`${key}: resolved outside ${NPM_REGISTRY} (${e.resolved})`);
    else if (e.resolved !== registryTarball(name, e.version)) problems.push(`${key}: resolved ${e.resolved} is not the registry tarball of ${name}@${e.version}`);
  }
  return problems;
}

/**
 * The settings the project .npmrc may hold, each with its one reviewed value. npm applies that file to `npm ci` and
 * `npm run` (@npmcli/config, project config), and many settings change what the gate vouches for: `registry` moves
 * every download to another host (npm's default `replace-registry-host=npmjs` rewrites a lock URL on registry.npmjs.org
 * to the configured registry: pacote remote.js, arborist reify.js), `https-proxy`, `strict-ssl` and `cafile` hand the
 * downloads to another server, `${VAR}` sends an environment variable wherever the setting goes, and `script-shell`
 * and `node-options` replace or load code into every script npm runs. So the file is held to a list of reviewed
 * settings, not to a list of dangerous ones.
 * @type {ReadonlyMap<string, string>}
 */
export const NPMRC_SETTINGS = new Map([['onnxruntime-node-install-cuda', 'skip']]);

/**
 * The lines of a project .npmrc that are not a reviewed setting (`settings`) written plainly as `key=value`, one
 * problem per line. Lines are split and comments recognised as npm's ini parser does (ini decode: a line break is any
 * run of "\r" and "\n"; a line that is empty, white space, or starts with ";" or "#" after white space is skipped).
 * Any other line fails, whether or not npm would act on it: a section, an array key, a quoted or escaped value, an
 * inline comment, a `${VAR}` reference.
 * @param {string} text the content of the project .npmrc
 * @param {ReadonlyMap<string, string>} [settings]
 * @returns {string[]}
 */
export function npmrcProblems(text, settings = NPMRC_SETTINGS) {
  const problems = [];
  for (const line of text.split(/[\r\n]+/)) {
    if (/^\s*(?:[;#]|$)/.test(line)) continue;
    const m = /^\s*([\w.-]+)\s*=\s*([\w.-]+)\s*$/.exec(line);
    if (!m || settings.get(m[1]) !== m[2]) {
      problems.push(`.npmrc: ${JSON.stringify(line.trim())}: not a reviewed setting (NPMRC_SETTINGS): npm applies the project .npmrc to npm ci and npm run`);
    }
  }
  return problems;
}

/**
 * Rules for package.json and the repository root, which npm reads next to package-lock.json:
 *  - there is no npm-shrinkwrap.json (by any letter case): npm installs from it in place of package-lock.json, and
 *    the gate reads only package-lock.json;
 *  - the project .npmrc, when there is one (`npmrc`, its text), holds only comments and reviewed settings
 *    (npmrcProblems);
 *  - dependencies, devDependencies, optionalDependencies and peerDependencies are objects of registry specs: npm
 *    builds the root's dependencies from package.json, not from the lock's root entry, and fetches a URL, git or path
 *    spec from that source;
 *  - every value in `overrides` is a registry spec, or a `$<name>` reference to one of those dependencies (npm reads
 *    any value that starts with "$" as one, edge.js), and every key is a package name with an optional registry spec:
 *    npm replaces the spec of each matching dependency with the value, or with the key's own spec when an object
 *    gives no "." value (arborist override-set.js).
 * @param {any} pkg parsed package.json
 * @param {readonly string[]} files the names in the repository root
 * @param {string} [npmrc] the text of the project .npmrc, when there is one
 * @returns {string[]} one line per problem, empty when the project passes
 */
export function projectProblems(pkg, files, npmrc) {
  const problems = [];
  if (files.some((f) => f.toLowerCase() === 'npm-shrinkwrap.json')) problems.push('npm-shrinkwrap.json: npm installs from it in place of package-lock.json, and the gate reads only package-lock.json');
  if (typeof npmrc === 'string') problems.push(...npmrcProblems(npmrc));
  if (!isMap(pkg)) return [...problems, 'package.json is not a JSON object'];
  problems.push(...mapProblems('package.json', pkg, ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']));
  if (Object.hasOwn(pkg, 'overrides')) {
    const dependency = (name) => ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some((f) => isMap(pkg[f]) && Object.hasOwn(pkg[f], name));
    const walk = (value, at) => {
      if (typeof value === 'string') {
        if (value.startsWith('$')) {
          if (!dependency(value.slice(1))) problems.push(`package.json: ${at} = ${JSON.stringify(value)}: refers to no dependency of package.json`);
        } else if (!registrySpec(value)) problems.push(`package.json: ${at} = ${JSON.stringify(value)}: ${NOT_REGISTRY}`);
        return;
      }
      if (!isMap(value)) {
        problems.push(`package.json: ${at} is neither a version string nor an object of overrides`);
        return;
      }
      for (const [key, v] of Object.entries(value)) {
        if (key !== '.') {
          const sep = key.indexOf('@', 1);
          const [name, spec] = sep > 0 ? [key.slice(0, sep), key.slice(sep + 1)] : [key, ''];
          if (!PACKAGE_NAME.test(name) || !registrySpec(spec)) {
            problems.push(
              `package.json: ${at} key ${JSON.stringify(key)}: not a package name with a registry version, range or tag (npm uses the key's spec as the override when its object has no "." value)`,
            );
          }
        }
        walk(v, `${at}[${JSON.stringify(key)}]`);
      }
    };
    walk(pkg.overrides, 'overrides');
  }
  return problems;
}

/**
 * The npm CLI whose own modules judge the lock: the npm that runs the script (`npm_execpath`, which `npm run` sets),
 * else the npm that ships with this node: <prefix>/lib/node_modules/npm on Unix, node_modules/npm next to node.exe on
 * Windows.
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [execPath] the node binary
 * @param {string} [platform]
 */
export function npmCliPath(env = process.env, execPath = process.execPath, platform = process.platform) {
  if (env.npm_execpath) return env.npm_execpath;
  if (platform === 'win32') return path.win32.join(path.win32.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return path.posix.join(path.posix.dirname(path.posix.dirname(execPath)), 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
}

/** The modules of npm's own installation that npmLockProblems uses, as npm 10 lays them out (arborist 8, npm-package-arg 12). */
const NPM_MODULES = {
  Arborist: '@npmcli/arborist',
  calcDepFlags: '@npmcli/arborist/lib/calc-dep-flags.js',
  resetDepFlags: '@npmcli/arborist/lib/reset-dep-flags.js',
  npa: 'npm-package-arg',
};

/**
 * Load npm's own arborist and npm-package-arg, resolved from the npm CLI at `cli`: they ship with npm, so they exist
 * before `npm ci`, and they are the code that reads the lock when npm installs it. A module that resolves inside the
 * project at `root` or its node_modules (links followed) is refused: the gate never runs code the project installs.
 * Throws when they cannot be loaded (another npm layout, or no npm).
 * @param {string} root
 * @param {string} [cli]
 */
export function loadNpm(root, cli = npmCliPath()) {
  const require = createRequire(path.resolve(cli));
  const project = [root, path.join(root, 'node_modules')].flatMap((dir) => {
    try {
      return [fs.realpathSync(dir)];
    } catch {
      return [];
    }
  });
  const loaded = { files: {} };
  for (const [key, id] of Object.entries(NPM_MODULES)) {
    const file = fs.realpathSync(require.resolve(id));
    if (project.some((dir) => file === dir || file.startsWith(dir + path.sep))) throw new Error(`${id} resolves to ${file}, inside the project`);
    loaded.files[key] = file;
    loaded[key] = require(file);
  }
  return loaded;
}

/** Why an edge with an error fails when npm would take its dependency from neither a bundle nor a shrinkwrap. */
const RESOLVE_AGAIN = 'npm ci would resolve it again, outside the lock';

/** What to do about a peer dependency that the locked copy does not satisfy (npmLockProblems). */
const PEER_CONFLICT =
  'npm writes this when it overrides a peer conflict (npm warn ERESOLVE overriding peer dependency); settle the conflict in package.json (an `overrides` entry, or versions that satisfy the peer) and write the lock again';

/** The dependency flags npm reads from a lock entry, in the order messages name them. */
const DEP_FLAGS = ['extraneous', 'dev', 'optional', 'devOptional', 'peer'];

/**
 * npm's own view of the lock: the lock is loaded with the arborist of the npm that installs it (`loadVirtual`, offline,
 * no network and no config: the repository's .npmrc plays no part), and
 *  - each package's dependency flags (dev, optional, devOptional, peer, extraneous) as the lock writes them, read as
 *    npm reads them, must equal the flags npm computes for the same tree (calc-dep-flags.js) in the form npm writes
 *    them: npm trusts the lock's flags, so a wrong one makes `npm ci` remove the project when an "optional" package
 *    fails, `npm ci --omit=dev` skip a runtime package, or `npm audit --omit=dev` ignore its advisories;
 *  - no dependency edge may have an error (MISSING, PEER LOCAL, INVALID, DETACHED), except a missing optional one:
 *    `npm ci` resolves such an edge again, from outside the lock, and may move or remove the packages the lock lists.
 *    npm writes an INVALID peer edge itself when it overrides a peer conflict: that message says how to settle it.
 * A lock npm cannot load is reported, and so are npm modules that cannot be loaded (the check then fails closed).
 * @param {string} root the project directory (package.json and its lock)
 * @param {string} [cli] the npm CLI whose modules judge the lock (npmCliPath)
 * @returns {Promise<string[]>} one line per problem, empty when npm agrees with the lock
 */
export async function npmLockProblems(root, cli = npmCliPath()) {
  let npm;
  try {
    npm = loadNpm(root, cli);
  } catch (err) {
    return [
      `npm's own @npmcli/arborist and npm-package-arg cannot be loaded from ${cli} (${err.message.split('\n')[0]}): run the check with the node whose npm installs the project, \`node scripts/deps-report.mjs --check\`, or set npm_execpath to that npm's bin/npm-cli.js`,
    ];
  }
  let tree;
  try {
    tree = await new npm.Arborist({ path: root }).loadVirtual();
  } catch (err) {
    return [`npm cannot load the lock: ${err.message}`];
  }
  const problems = [];
  try {
    const entries = JSON.parse(fs.readFileSync(tree.meta.filename, 'utf8')).packages ?? {};
    const cast = (f) => ({ extraneous: !!f.extraneous, dev: !!f.dev, optional: !!f.optional, devOptional: !!(f.devOptional || f.dev || f.optional), peer: !!f.peer });
    const written = (node) => (node.extraneous ? { extraneous: true } : { dev: node.dev, optional: node.optional, devOptional: node.devOptional && !node.dev && !node.optional, peer: node.peer });
    const label = (f) => DEP_FLAGS.filter((k) => f[k] && !(k === 'devOptional' && (f.dev || f.optional))).join(' and ');
    const nodes = [...tree.inventory.values()].filter((node) => !node.isRoot && !node.isLink);
    const fromLock = new Map(nodes.map((node) => [node, cast(Object.hasOwn(entries, node.location) && isMap(entries[node.location]) ? entries[node.location] : {})]));
    // no verdict is not a pass: npm must load every lock entry, and its flag functions must do their work
    npm.resetDepFlags(tree);
    if (nodes.some((node) => DEP_FLAGS.some((k) => node[k] !== true))) throw new Error('reset-dep-flags left a flag unset');
    npm.calcDepFlags(tree);
    const locations = new Set([...tree.inventory.values()].map((node) => node.location));
    const unloaded = Object.keys(entries).filter((key) => !locations.has(key));
    const named = unloaded.slice(0, 3).map((key) => JSON.stringify(key));
    if (unloaded.length > 0) throw new Error(`npm loaded no package for ${unloaded.length} lock entries (${named.join(', ')})`);
    if ([...tree.edgesOut.values()].some((edge) => edge.type === 'prod' && edge.to && !edge.to.isLink && (edge.to.extraneous || edge.to.dev))) {
      throw new Error('calc-dep-flags left a dependency of package.json extraneous or dev');
    }
    for (const [node, lock] of fromLock) {
      const computed = cast(written(node));
      if (DEP_FLAGS.some((k) => lock[k] !== computed[k])) problems.push(`${node.location}: the lock marks it ${label(lock) || 'with no flag'}, npm computes ${label(computed) || 'no flag'}`);
    }
    for (const node of tree.inventory.values()) {
      const from = node.isRoot ? 'package.json' : node.location;
      const bundled = new Set(node.isProjectRoot || node.isWorkspace ? [] : (node.package.bundleDependencies ?? []));
      for (const edge of node.edgesOut.values()) {
        try {
          const error = edge.error;
          if (!error || (error === 'MISSING' && edge.optional)) continue;
          // where npm takes such a dependency from (build-ideal-tree.js, #buildDepStep and #problemEdges)
          const source =
            node.hasShrinkwrap || edge.to?.inShrinkwrap
              ? "npm takes it from a package's own npm-shrinkwrap.json, not from the lock"
              : bundled.has(edge.name)
                ? `npm takes it from the bundle in ${from}'s tarball, not from the lock`
                : RESOLVE_AGAIN;
          // npm writes such a peer edge itself, with its default settings, when it overrides a peer conflict
          // (`npm warn ERESOLVE overriding peer dependency`): the message names the way out
          const remedy = edge.peer && error === 'INVALID' && source === RESOLVE_AGAIN ? `: ${PEER_CONFLICT}` : '';
          problems.push(`${from} → ${edge.name}@${edge.spec}: ${error}: ${source}${remedy}`);
        } catch (err) {
          problems.push(`${from} → ${edge.name}: npm cannot evaluate this dependency (${err.message})`);
        }
      }
    }
  } catch (err) {
    // an npm whose arborist differs from the one this was written for (NPM_MODULES): no verdict is a failed check
    problems.push(`npm's arborist, loaded from ${cli}, cannot judge the lock (${err?.message ?? err}): the gate needs an update for this npm (docs/TECH_STACK.md)`);
  }
  return problems;
}
