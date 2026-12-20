#!/usr/bin/env node
/**
 * Dependency inventory and licence check, from package.json + package-lock.json (no network).
 *
 *   node scripts/deps-report.mjs               print the report (Markdown)
 *   node scripts/deps-report.mjs --write       rewrite the generated part of docs/DEPENDENCIES.md
 *   node scripts/deps-report.mjs --check       exit 1 if any locked package declares a licence outside ALLOWED, the
 *                                              lock breaks a lock rule (lockfileProblems), package.json or the
 *                                              repository root breaks a project rule (projectProblems), npm's own
 *                                              arborist disagrees with the lock (npmLockProblems), or
 *                                              docs/DEPENDENCIES.md is out of date
 *   node scripts/deps-report.mjs --check-lock  the same without the docs/DEPENDENCIES.md check: only what package.json,
 *                                              the lock and the repository root say. scripts/setup.sh runs it before
 *                                              `npm ci`, where a stale document must not stop a session
 * The allow-lists and the checks are in scripts/lib/deps-checks.mjs. Both checks run before `npm ci`: they import
 * nothing the project installs, and load only the arborist that ships with npm (npm_execpath, else the npm next to
 * node). Run them with plain node, never through `npm run`: npm applies the project .npmrc to `npm run`, whose
 * script-shell or node-options would replace the gate or load code into it, and node reads no .npmrc.
 */
import fs from 'node:fs';
import { INSTALL_SCRIPTS, NPM_REGISTRY, licenceAllowed, lockEntryName, lockfileProblems, npmLockProblems, projectProblems } from './lib/deps-checks.mjs';

/** Why the weaker-than-permissive licences are acceptable here. */
const NOTES = {
  'LGPL-3.0-or-later':
    'libvips binaries of `sharp` (optional, pulled by @huggingface/transformers); dynamically linked, unmodified — LGPL obligations are met by not modifying/statically linking them.',
  'MPL-2.0': '`lightningcss` (dev only, CSS step of Vite); file-level copyleft applies only if its files are modified.',
  'BlueOak-1.0.0': 'permissive (tar/minipass family, used by the model downloader).',
};

/** An input the gate cannot read fails the check with one line, not a stack trace (scripts/setup.sh shows only stderr). */
const unreadable = (file, why) => {
  console.error(`dependency gate: cannot read ${file}: ${why}`);
  if (process.argv[2] === '--check' || process.argv[2] === '--check-lock') console.log('dependency check FAILED');
  process.exit(1);
};
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** A file read as a JSON object, or the gate fails (unreadable). */
const readJson = (file) => {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    unreadable(file, err.message);
  }
  if (!isObject(value)) unreadable(file, 'not a JSON object');
  return value;
};
const pkg = readJson('package.json');
const lock = readJson('package-lock.json');
const pk = lock.packages;
if (!isObject(pk)) unreadable('package-lock.json', 'no "packages" object (lockfileVersion 2 or 3 expected)');

const licenceParts = (l) => (l ?? 'UNKNOWN').replace(/[()]/g, '').split(/\s+(?:AND|OR)\s+/);

const PURPOSE = {
  three: '3D runtime (bundled into dist/runtime)',
  '@dimforge/rapier3d-deterministic-compat': 'physics engine solver (rigid, articulated, cloth, FEM; cross-platform deterministic build) — docs/physics/adr/ADR-002-rigid-technology.md',
  'jolt-physics':
    'optional second rigid-body solver of the physics engine (opt-in, never the default; loaded only when a caller selects it) — docs/physics/JOLT_ADAPTER.md, docs/physics/adr/ADR-034-jolt-adoption.md',
  zod: 'spec and config validation',
  'opentype.js': 'font metrics for caption layout',
  'kokoro-js': 'local neural TTS (Kokoro-82M) via @huggingface/transformers / ONNX Runtime',
  '@types/node': 'types',
  '@types/opentype.js': 'types',
  '@types/three': 'types',
  playwright: 'headless Chromium driver (pinned to the pre-installed browser)',
  prettier: 'formatting',
  tsx: 'run TypeScript',
  typescript: 'typecheck',
  vite: 'runtime bundle',
  vitest: 'tests',
};

const direct = [
  ...Object.entries(pkg.dependencies ?? {}).map(([n, r]) => [n, r, 'runtime']),
  ...Object.entries(pkg.optionalDependencies ?? {}).map(([n, r]) => [n, r, 'optional']),
  ...Object.entries(pkg.devDependencies ?? {}).map(([n, r]) => [n, r, 'dev']),
];
const rows = direct.map(([n, range, kind]) => {
  const e = pk[`node_modules/${n}`] ?? {};
  return `| \`${n}\` | ${range} | ${e.version ?? '?'} | ${kind} | ${e.license ?? 'UNKNOWN'} | ${PURPOSE[n] ?? '—'} |`;
});

const counts = {};
const bad = [];
let total = 0;
for (const [k, v] of Object.entries(pk)) {
  if (!k) continue;
  total++;
  const l = v?.license ?? 'UNKNOWN';
  counts[l] = (counts[l] ?? 0) + 1;
  if (!licenceAllowed(l)) bad.push(`${k.replace(/^.*node_modules\//, '')} (${l})`);
}
const lockProblems = lockfileProblems(lock);
// npm applies the project .npmrc to npm ci and npm run: it may hold only reviewed settings (projectProblems)
let npmrc;
try {
  npmrc = fs.existsSync('.npmrc') ? fs.readFileSync('.npmrc', 'utf8') : undefined;
} catch (err) {
  unreadable('.npmrc', err.message);
}
const projProblems = projectProblems(pkg, fs.readdirSync('.'), npmrc);
// reviewed bundled dependencies (BUNDLES) come inside another package's tarball and carry no source of their own (lockfileProblems)
const bundled = Object.values(pk).filter((v) => v?.inBundle && v.resolved === undefined).length;
const installScripts = Object.entries(pk)
  .filter(([k, v]) => k && v?.hasInstallScript)
  .map(([k, v]) => [lockEntryName(k, v), v.version]);

const generated = [
  '<!-- generated by scripts/deps-report.mjs — do not edit by hand; run: npm run deps:report -- --write -->',
  '',
  '### Direct dependencies',
  '',
  '| Package | Range | Locked | Kind | Licence | Purpose |',
  '|---|---|---|---|---|---|',
  ...rows,
  '',
  `### All installed packages (${total}, from package-lock.json)`,
  '',
  '| Licence | Packages | Note |',
  '|---|---|---|',
  ...Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(
      ([l, c]) =>
        `| ${l} | ${c} | ${
          licenceParts(l)
            .map((p) => NOTES[p])
            .filter(Boolean)
            .join(' ') || ''
        } |`,
    ),
  '',
  `### Packages with an install script (${installScripts.length}, from package-lock.json)`,
  '',
  '| Package | Locked | On the install-script allow-list |',
  '|---|---|---|',
  ...installScripts.map(([n, v]) => `| \`${n}\` | ${v} | ${INSTALL_SCRIPTS.has(n) ? 'yes' : '**no**'} |`),
  '',
  '<!-- end generated -->',
].join('\n');

const DOC = 'docs/DEPENDENCIES.md';
const START = '<!-- generated by scripts/deps-report.mjs';
const END = '<!-- end generated -->';
const doc = fs.existsSync(DOC) ? fs.readFileSync(DOC, 'utf8') : '';
const merged = doc.includes(START) ? doc.slice(0, doc.indexOf(START)) + generated + doc.slice(doc.indexOf(END) + END.length) : `${doc}\n${generated}\n`;

const mode = process.argv[2];
if (mode === '--write') {
  fs.writeFileSync(DOC, merged);
  console.log(`wrote ${DOC}`);
} else if (mode === '--check' || mode === '--check-lock') {
  const lockOnly = mode === '--check-lock';
  let ok = true;
  if (bad.length) {
    console.error(`licences outside the allow-list:\n  ${bad.join('\n  ')}`);
    ok = false;
  }
  if (lockProblems.length) {
    console.error(`package-lock.json breaks the lock rules (docs/DEPENDENCIES.md):\n  ${lockProblems.join('\n  ')}`);
    ok = false;
  }
  if (projProblems.length) {
    console.error(`package.json or the repository root breaks the project rules (docs/DEPENDENCIES.md):\n  ${projProblems.join('\n  ')}`);
    ok = false;
  }
  const npmProblems = await npmLockProblems(process.cwd());
  if (npmProblems.length) {
    console.error(`npm's own view of package-lock.json fails the check (docs/DEPENDENCIES.md):\n  ${npmProblems.join('\n  ')}`);
    ok = false;
  }
  if (!lockOnly && merged !== doc) {
    console.error(`${DOC} is out of date — run: npm run deps:report -- --write`);
    ok = false;
  }
  // the message names what was checked and no more: the check opens no package (docs/DEPENDENCIES.md, "It does not check")
  console.log(
    ok
      ? `dependencies: ${total} lock entries pass: declared licences on the allow-list, each entry the ${NPM_REGISTRY} tarball of its own name and version with sha512 integrity${bundled ? ` (${bundled} bundled inside a reviewed one)` : ''}, registry specs only in the lock and package.json, only reviewed settings in the project .npmrc, hasInstallScript only on allow-listed packages, the lock's flags as npm computes them, no dependency npm would resolve again${lockOnly ? '' : `, ${DOC} up to date`}. What the check does not cover: ${DOC}`
      : 'dependency check FAILED',
  );
  process.exit(ok ? 0 : 1);
} else if (mode !== undefined) {
  // a mistyped mode must not pass for a check that ran
  console.error(`unknown option ${mode}: use --write, --check or --check-lock, or no option to print the report`);
  process.exit(2);
} else console.log(generated);
