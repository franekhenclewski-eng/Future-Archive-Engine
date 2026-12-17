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
 * The entry that bundles a bundled (`inBundle`) entry: the nearest enclosing entry that is not itself bundled. npm
 * makes it a bundler even when its own entry declares no bundleDependencies: arborist's loadVirtual adds the name of
 * an inBundle entry to its parent's bundleDependencies (load-virtual.js, #assignBundles), and reify then unpacks the
 * bundle from the parent's tarball. Null for an entry bundled by the root project (npm installs those from the
 * registry like any other) and for one whose enclosing entries are missing.
 */
function bundlerOf(key, packages) {
  for (let k = key; ;) {
    const at = k.lastIndexOf('/node_modules/');
    if (at < 0) return null;
    k = k.slice(0, at);
    const p = Object.hasOwn(packages, k) ? packages[k] : undefined;
    if (!p || typeof p !== 'object') return null;
    if (!p.inBundle) return k;
  }
}

/** Does an entry declare a bundle: `bundleDependencies` true or a non-empty array (reify unpacks one when it has a length). */
const declaresBundle = (e) => e.bundleDependencies === true || (Array.isArray(e.bundleDependencies) && e.bundleDependencies.length > 0);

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
 * ignores the `hasInstallScript` flags and reads every package's scripts. The root entry's dependency maps
 * (devDependencies included), peerDependenciesMeta and bundleDependencies have the shapes npm writes, and its specs
 * are registry specs. Every other entry:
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
 *  - when npm unpacks a bundle from its tarball (it declares bundleDependencies, or has inBundle entries below it),
 *    matches its BUNDLES record, whether or not the lock lists the bundled entries;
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
  const bundlers = new Set();
  for (const [key, entry] of Object.entries(packages)) {
    const bundler = key !== '' && entry && typeof entry === 'object' && entry.inBundle ? bundlerOf(key, packages) : null;
    if (bundler !== null) bundlers.add(bundler);
  }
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
    if (declaresBundle(e) || bundlers.has(key)) {
      const why = bundlerProblem(key, e, bundles);
      if (why) problems.push(`${key}: npm unpacks a bundle from its tarball (bundleDependencies, or inBundle entries below it), but ${why}`);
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
 * Rules for package.json and the repository root, which npm reads next to package-lock.json:
 *  - there is no npm-shrinkwrap.json (by any letter case): npm installs from it in place of package-lock.json, and
 *    the gate reads only package-lock.json;
 *  - dependencies, devDependencies, optionalDependencies and peerDependencies are objects of registry specs: npm
 *    builds the root's dependencies from package.json, not from the lock's root entry, and fetches a URL, git or path
 *    spec from that source;
 *  - every value in `overrides` is a registry spec, or a `$<name>` reference to one of those dependencies (npm reads
 *    any value that starts with "$" as one, edge.js), and every key is a package name with an optional registry spec:
 *    npm replaces the spec of each matching dependency with the value, or with the key's own spec when an object
 *    gives no "." value (arborist override-set.js).
 * @param {any} pkg parsed package.json
 * @param {readonly string[]} files the names in the repository root
 * @returns {string[]} one line per problem, empty when the project passes
 */
export function projectProblems(pkg, files) {
  const problems = [];
  if (files.some((f) => f.toLowerCase() === 'npm-shrinkwrap.json')) problems.push('npm-shrinkwrap.json: npm installs from it in place of package-lock.json, and the gate reads only package-lock.json');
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
