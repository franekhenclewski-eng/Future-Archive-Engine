/**
 * The checks behind `npm run deps:report -- --check` (scripts/deps-report.mjs), as pure functions with no I/O so
 * tests can import them: the licence and install-script allow-lists, an SPDX licence-expression evaluator, and the
 * package-lock.json rules for sources, integrity, install scripts and the other values npm acts on.
 * docs/DEPENDENCIES.md says what they cover.
 */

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

/**
 * The shape npm writes for the dependency maps `maps` of an entry at `at`: objects of strings. npm reads other shapes
 * too: it makes a dependency of each item of an array or a string, named by its index (arborist node.js,
 * `Object.entries(deps || {})`).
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
    for (const [name, spec] of Object.entries(m)) if (typeof spec !== 'string') problems.push(`${at}: ${field}[${JSON.stringify(name)}] is not a string`);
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
 * The entry that bundles a bundled (`inBundle`) entry: the nearest enclosing entry that is not itself bundled, if it
 * declares `bundleDependencies`. Null for an entry bundled by the root project (npm installs those from the
 * registry like any other) and for one whose enclosing entries are missing.
 */
function bundlerOf(key, packages) {
  for (let k = key; ;) {
    const at = k.lastIndexOf('/node_modules/');
    if (at < 0) return null;
    k = k.slice(0, at);
    const p = Object.hasOwn(packages, k) ? packages[k] : undefined;
    if (!p || typeof p !== 'object') return null;
    if (!p.inBundle) return (Array.isArray(p.bundleDependencies) ? p.bundleDependencies.length > 0 : p.bundleDependencies === true) ? k : null;
  }
}

/**
 * Why the bundled entry `key` of the bundler at `bundlerKey` is not a reviewed bundled dependency, or null when it is:
 * the bundler matches its BUNDLES record (version, integrity, and bundleDependencies with the same names) and the
 * record lists the entry's path and version. bundleDependencies must be an array of strings: npm bundles a package
 * only when the array includes its name, so a nested array or any other value bundles nothing, and npm then fetches
 * the recorded entries from the registry with no hash from the lock.
 */
function bundleProblem(key, version, bundlerKey, packages, bundles) {
  const b = packages[bundlerKey];
  const id = `${lockEntryName(bundlerKey, b)}@${b.version}`;
  const rec = bundles.get(id);
  if (!rec) return `no BUNDLES record for ${id}`;
  if (b.integrity !== rec.integrity) return `${id} has another integrity than its BUNDLES record`;
  const declared = Array.isArray(b.bundleDependencies) && b.bundleDependencies.every((n) => typeof n === 'string') ? new Set(b.bundleDependencies) : null;
  const reviewed = new Set(rec.bundleDependencies);
  if (!declared || declared.size !== reviewed.size || ![...declared].every((n) => reviewed.has(n))) return `${id} declares other bundleDependencies than its BUNDLES record`;
  if (!rec.entries.includes(`${key.slice(bundlerKey.length + 1)}@${version}`)) return `not in the BUNDLES record of ${id}`;
  return null;
}

/**
 * Lockfile rules (package-lock.json). The lock has lockfileVersion 2 or 3: for an older or missing version npm
 * ignores the `hasInstallScript` flags and reads every package's scripts. The root entry's dependency maps
 * (devDependencies included), peerDependenciesMeta and bundleDependencies have the shapes npm writes. Every other entry:
 *  - is not a link (a workspace or local folder: npm treats any truthy `link` as one);
 *  - carries only the fields npm 10 and 11 write in a lock entry (LOCK_ENTRY_FIELDS): npm reads the entry as the
 *    package's own manifest, so a `scripts` field there runs;
 *  - has its flags (FLAGS) exactly `true` when present: npm writes no other value, and reads any value by its
 *    truthiness, so `optional: "false"` makes an entry optional;
 *  - has dependency maps, peerDependenciesMeta and bundleDependencies of the shapes npm writes (objects of strings,
 *    an object of objects, true or package names): npm makes a dependency of each item of an array or a string;
 *  - is not marked `optional` (read as npm reads it, by truthiness) when the root needs it through dependencies that
 *    are not optional: npm trusts that flag, and when such an entry fails to install it removes everything up to the
 *    root project;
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
