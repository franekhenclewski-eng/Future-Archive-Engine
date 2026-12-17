/**
 * The checks behind `npm run deps:report -- --check` (scripts/deps-report.mjs), as pure functions with no I/O so
 * tests can import them: the licence and install-script allow-lists, an SPDX licence-expression evaluator, and the
 * package-lock.json rules for sources, integrity and install scripts. docs/DEPENDENCIES.md says what they cover.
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
 * ignores the `hasInstallScript` flags and reads every package's scripts. Every entry but the root:
 *  - is not a link (a workspace or local folder: npm treats any truthy `link` as one);
 *  - has a key made of node_modules folders of package names, a valid `name` if it has one (an npm alias), and an
 *    exact semver `version`, so the registry URL built from them has no "." or ".." segment;
 *  - has an `integrity` that is one sha512 hash, and a `resolved` that is the NPM_REGISTRY tarball of the entry's
 *    own package and version, so a lock key cannot stand for another package. A bundled dependency (`inBundle`)
 *    written as npm writes one, with neither field, is exempt only when its bundle is reviewed (BUNDLES): npm then
 *    takes it from the bundler's tarball, which the recorded integrity pins, whenever it installs the bundler. Any
 *    other inBundle entry below a bundling entry is reported, and checked like an ordinary entry, since npm may fetch
 *    it from the registry;
 *  - runs no install script unless its package is on the install-script allow-list (bundled packages included).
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
  for (const [key, entry] of Object.entries(packages)) {
    if (key === '') continue;
    const e = entry && typeof entry === 'object' ? entry : {};
    if (e.link) {
      problems.push(`${key}: a link (workspace or local folder), not a registry package`);
      continue;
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
    const bundler = e.inBundle === true ? bundlerOf(key, packages) : null;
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
