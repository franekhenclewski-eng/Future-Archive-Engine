// The dependency gate behind `npm run deps:report -- --check` (scripts/lib/deps-checks.mjs): SPDX licence expressions
// against the allow-list, and the package-lock.json rules for sources, integrity and install scripts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ALLOWED,
  BUNDLES,
  INSTALL_SCRIPTS,
  NPMRC_SETTINGS,
  NPM_REGISTRY,
  licenceAllowed,
  loadNpm,
  lockfileProblems,
  npmCliPath,
  npmLockProblems,
  npmrcProblems,
  parseSpdx,
  projectProblems,
  registrySpec,
  registryTarball,
} from '../scripts/lib/deps-checks.mjs';

const ROOT = path.join(import.meta.dirname, '..');

describe('SPDX licence expressions', () => {
  it.each([
    ['GPL-3.0-only AND (MIT OR Apache-2.0)', false],
    ['(GPL-3.0-only OR MIT) AND SSPL-1.0', false],
    ['MIT OR GPL-3.0-only', true],
    ['SEE LICENSE IN LICENSE.txt', false],
    ['(MIT OR CC0-1.0)', true],
  ])('%s → %s', (expr, allowed) => {
    expect(licenceAllowed(expr)).toBe(allowed);
  });

  it('a conjunction of listed licences passes as the allow-list says (the libvips binaries of sharp)', () => {
    expect(['Apache-2.0', 'LGPL-3.0-or-later', 'MIT'].every((id) => ALLOWED.has(id))).toBe(true);
    expect(licenceAllowed('Apache-2.0 AND LGPL-3.0-or-later AND MIT')).toBe(true);
    expect(licenceAllowed('Apache-2.0 AND LGPL-3.0-or-later AND GPL-3.0-only')).toBe(false);
  });

  it('AND binds tighter than OR; parentheses group', () => {
    expect(parseSpdx('A OR B AND (C OR D)')).toEqual({ op: 'OR', args: [{ licence: 'A' }, { op: 'AND', args: [{ licence: 'B' }, { op: 'OR', args: [{ licence: 'C' }, { licence: 'D' }] }] }] });
    expect(licenceAllowed('GPL-3.0-only OR MIT AND Apache-2.0')).toBe(true);
    expect(licenceAllowed('MIT AND GPL-3.0-only OR SSPL-1.0')).toBe(false);
    expect(licenceAllowed('GPL-3.0-only OR (MIT AND SSPL-1.0)')).toBe(false);
    expect(licenceAllowed('MIT AND (ISC OR (GPL-3.0-only AND Apache-2.0))')).toBe(true);
    expect(licenceAllowed('((MIT))')).toBe(true);
  });

  it('a WITH exception counts only when the whole "<id> WITH <exception>" term is listed', () => {
    expect(licenceAllowed('Apache-2.0 WITH LLVM-exception')).toBe(false);
    expect(licenceAllowed('GPL-2.0-only WITH Classpath-exception-2.0')).toBe(false);
    expect(licenceAllowed('MIT OR GPL-2.0-only WITH Classpath-exception-2.0')).toBe(true);
    expect(licenceAllowed('Apache-2.0 WITH LLVM-exception', new Set(['Apache-2.0']))).toBe(false);
    expect(licenceAllowed('Apache-2.0 WITH LLVM-exception', new Set(['Apache-2.0 WITH LLVM-exception']))).toBe(true);
  });

  it.each([
    undefined,
    null,
    42,
    '',
    'UNKNOWN',
    'UNLICENSED',
    'MIT OR',
    'AND MIT',
    '(MIT',
    'MIT)',
    '()',
    'MIT ISC',
    'MIT AND AND ISC',
    'MIT or ISC',
    'MIT WITH',
    'WITH MIT',
    '(MIT OR ISC) WITH LLVM-exception',
    'MIT WITH A WITH B',
  ])('not an allowed expression: %s', (expr) => {
    expect(licenceAllowed(expr)).toBe(false);
  });
});

const SHA512 = `sha512-${'A'.repeat(86)}==`;
const entry = (name: string, version: string, extra: Record<string, unknown> = {}) => ({ version, resolved: registryTarball(name, version), integrity: SHA512, license: 'MIT', ...extra });
const lock = (packages: Record<string, unknown>) => ({ name: 'p', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'p', version: '1.0.0' }, ...packages } });

describe('package-lock.json rules', () => {
  it('registry tarballs with sha512 integrity and allow-listed install scripts pass', () => {
    const l = lock({
      'node_modules/zod': entry('zod', '4.6.7'),
      'node_modules/@esbuild/linux-x64': entry('@esbuild/linux-x64', '0.28.2', { optional: true }),
      'node_modules/esbuild': entry('esbuild', '0.28.2', { hasInstallScript: true }),
      'node_modules/a/node_modules/protobufjs': entry('protobufjs', '7.6.6', { hasInstallScript: true }),
    });
    expect(lockfileProblems(l)).toEqual([]);
  });

  it('every entry but the root and links needs a sha512 integrity', () => {
    for (const integrity of [undefined, 'sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'sha256-AAAA', 'md5-AAAA', '']) {
      const p = lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { integrity }) }));
      expect(p, String(integrity)).toEqual([expect.stringMatching(/^node_modules\/zod: integrity is not sha512/)]);
    }
  });

  it('every resolved is the registry tarball of the entry itself', () => {
    for (const resolved of [
      'git+https://github.com/example/zod.git#0123456789abcdef0123456789abcdef01234567',
      'git+ssh://git@example.com/example/zod.git',
      'https://codeload.github.com/example/zod/tar.gz/main',
      'https://registry.yarnpkg.com/zod/-/zod-4.6.7.tgz',
      'http://registry.npmjs.org/zod/-/zod-4.6.7.tgz',
      'https://registry.npmjs.org.example.net/zod/-/zod-4.6.7.tgz',
      'file:../zod',
      '../zod',
    ]) {
      const p = lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { resolved }) }));
      expect(p, resolved).toEqual([`node_modules/zod: resolved outside ${NPM_REGISTRY} (${resolved})`]);
    }
    expect(lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { resolved: undefined }) }))).toEqual(['node_modules/zod: no resolved URL']);
    // a registry URL of another package or version under this entry's key
    expect(lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { resolved: registryTarball('zod-evil', '4.6.7') }) }))).toEqual([
      expect.stringMatching(/^node_modules\/zod: resolved .* is not the registry tarball of zod@4\.6\.7$/),
    ]);
    expect(lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { resolved: registryTarball('zod', '3.0.0') }) }))).toHaveLength(1);
  });

  it('local packages fail: the link is refused, and so is its target outside node_modules', () => {
    const p = lockfileProblems(lock({ 'node_modules/local': { resolved: 'packages/local', link: true }, 'packages/local': { version: '1.0.0', license: 'MIT' } }));
    expect(p).toEqual(['node_modules/local: a link (workspace or local folder), not a registry package', 'packages/local: not a node_modules path of package names']);
  });

  it('an install script needs its package on the allow-list, by the real package name', () => {
    expect([...INSTALL_SCRIPTS].sort()).toEqual(['esbuild', 'fsevents', 'onnxruntime-node', 'protobufjs']);
    expect(lockfileProblems(lock({ 'node_modules/left-pad': entry('left-pad', '1.3.0', { hasInstallScript: true }) }))).toEqual([
      'node_modules/left-pad: left-pad has an install script and is not on the install-script allow-list',
    ]);
    expect(lockfileProblems(lock({ 'node_modules/left-pad': entry('left-pad', '1.3.0') }))).toEqual([]);
    // npm writes the flag only as true: false is reported as a flag value, not as an install script
    expect(lockfileProblems(lock({ 'node_modules/left-pad': entry('left-pad', '1.3.0', { hasInstallScript: false }) }))).toEqual([
      'node_modules/left-pad: hasInstallScript = false: npm writes a flag only as true, and reads any other value by its truthiness',
    ]);
    // an npm alias installs another package under an allow-listed folder name
    expect(lockfileProblems(lock({ 'node_modules/esbuild': entry('evil-pkg', '1.0.0', { name: 'evil-pkg', hasInstallScript: true }) }))).toEqual([
      'node_modules/esbuild: evil-pkg has an install script and is not on the install-script allow-list',
    ]);
    // a lock key that names an allow-listed package but resolves to another tarball
    expect(lockfileProblems(lock({ 'node_modules/esbuild': entry('esbuild', '0.28.2', { resolved: registryTarball('evil-pkg', '0.28.2'), hasInstallScript: true }) }))).toHaveLength(1);
    expect(lockfileProblems(lock({ 'node_modules/left-pad': entry('left-pad', '1.3.0', { hasInstallScript: true }) }), new Set(['left-pad']))).toEqual([]);
  });

  it('a lock without a packages section (lockfileVersion 1) fails', () => {
    expect(lockfileProblems({ lockfileVersion: 1, dependencies: {} })).toHaveLength(1);
  });

  it('the repository lockfile passes, and so does the whole check', () => {
    expect(lockfileProblems(JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')))).toEqual([]);
    expect(() => execFileSync('node', ['scripts/deps-report.mjs', '--check'], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' })).not.toThrow();
  });
});

// Review of the ported gate: inputs that got a wrong verdict before. Each case is what a hand-edited or
// unusual-but-legitimate package-lock.json can contain.
describe('dependency gate: adversarial review', () => {
  it('licence identifiers match case-insensitively, operators only in upper case (SPDX 2.3 annex D)', () => {
    expect(licenceAllowed('mit')).toBe(true);
    expect(licenceAllowed('mit AND apache-2.0')).toBe(true);
    expect(licenceAllowed('apache-2.0 WITH llvm-exception', new Set(['Apache-2.0 WITH LLVM-exception']))).toBe(true);
    expect(licenceAllowed('MIT or ISC')).toBe(false);
    expect(licenceAllowed('Apache-2.0 with LLVM-exception', new Set(['Apache-2.0 WITH LLVM-exception']))).toBe(false);
    // deprecated ids and the "+" suffix are not mapped to current ids: refused unless listed
    expect(licenceAllowed('LGPL-3.0+')).toBe(false);
    expect(licenceAllowed('BSD-2-Clause-FreeBSD')).toBe(false);
  });

  it('a lock that npm would read as lockfileVersion 1 fails: npm then runs every package install script', () => {
    for (const lockfileVersion of [1, undefined, '3', 4]) {
      expect(lockfileProblems({ ...lock({ 'node_modules/zod': entry('zod', '4.6.7') }), lockfileVersion }), String(lockfileVersion)).toEqual([
        `package-lock.json: lockfileVersion ${lockfileVersion} (2 or 3 expected)`,
      ]);
    }
    expect(lockfileProblems({ ...lock({}), lockfileVersion: 2 })).toEqual([]);
  });

  it('the root entry is an object, as npm writes it: missing, null, an array or a string is reported', () => {
    const zod = { 'node_modules/zod': entry('zod', '4.6.7') };
    for (const root of [undefined, null, [], 'p', 1]) {
      const packages = root === undefined ? zod : { '': root, ...zod };
      expect(lockfileProblems({ lockfileVersion: 3, packages }), JSON.stringify(root)).toEqual(['package-lock.json root entry is missing or not an object (npm writes one for the root project)']);
    }
    expect(lockfileProblems({ lockfileVersion: 3, packages: { '': {}, ...zod } })).toEqual([]);
  });

  it('a link entry fails whatever it carries (npm treats any truthy "link" as one)', () => {
    for (const link of [
      { link: true },
      { link: true, version: '1.0.0', resolved: registryTarball('evil', '1.0.0') },
      { link: 'yes', version: '1.0.0', resolved: registryTarball('evil', '1.0.0'), integrity: SHA512, license: 'MIT' },
    ]) {
      expect(lockfileProblems(lock({ 'node_modules/evil': link })), JSON.stringify(link)).toEqual(['node_modules/evil: a link (workspace or local folder), not a registry package']);
    }
  });

  it('integrity is exactly one complete sha512 hash', () => {
    for (const integrity of ['sha512-', 'sha512-x?y', `sha512-${'A'.repeat(86)}`, `${SHA512} sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=`, ` ${SHA512}`]) {
      expect(lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { integrity }) })), integrity).toEqual([`node_modules/zod: integrity is not sha512 (${integrity})`]);
    }
  });

  it('the tarball URL is built only from a valid package name and an exact version, so dot segments cannot redirect it', () => {
    // the URL npm would fetch resolves to another package than the one the gate checked
    const v = '0.28.2/../../../evil/-/evil-1.0.0';
    expect(new URL(registryTarball('esbuild', v)).pathname).toBe('/evil/-/evil-1.0.0.tgz');
    expect(lockfileProblems(lock({ 'node_modules/esbuild': entry('esbuild', v, { hasInstallScript: true }) }))).toEqual([`node_modules/esbuild: version ${v} is not an exact semver version`]);
    expect(lockfileProblems(lock({ 'node_modules/zod/../esbuild': entry('zod/../esbuild', '0.28.2') }))).toEqual(['node_modules/zod/../esbuild: not a node_modules path of package names']);
    expect(lockfileProblems(lock({ 'NODE_MODULES/zod': entry('zod', '4.6.7') }))).toEqual(['NODE_MODULES/zod: not a node_modules path of package names']);
    expect(lockfileProblems(lock({ 'node_modules/zod': entry('esbuild/../evil', '1.0.0', { name: 'esbuild/../evil' }) }))).toEqual(['node_modules/zod: name esbuild/../evil is not a package name']);
    expect(lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { version: undefined }) }))).toEqual(['node_modules/zod: version undefined is not an exact semver version']);
    // scoped, nested, aliased and legacy upper-case names, prerelease and build versions are fine
    expect(
      lockfileProblems(
        lock({
          'node_modules/@a/b/node_modules/@c/d': entry('@c/d', '1.0.0-rc.1+build.5'),
          'node_modules/JSONStream': entry('JSONStream', '1.3.5'),
          'node_modules/zod3': entry('zod', '3.25.76', { name: 'zod' }),
        }),
      ),
    ).toEqual([]);
  });

  // The shape npm 10 writes for fsevents@1.2.4, which bundles node-pre-gyp and its dependencies: bundled entries
  // carry neither resolved nor integrity, because their code is inside the bundler's tarball. Only node-pre-gyp is
  // named in bundleDependencies; npm marks its dependencies inBundle too.
  const bundling = (extra: Record<string, unknown> = {}) =>
    lock({
      'node_modules/fsevents': entry('fsevents', '1.2.4', { bundleDependencies: ['node-pre-gyp'], hasInstallScript: true }),
      'node_modules/fsevents/node_modules/node-pre-gyp': { version: '0.10.0', inBundle: true, license: 'BSD-3-Clause' },
      'node_modules/fsevents/node_modules/rc': { version: '1.2.7', inBundle: true, license: '(BSD-2-Clause OR MIT OR Apache-2.0)' },
      'node_modules/fsevents/node_modules/rc/node_modules/minimist': { version: '1.2.0', inBundle: true, license: 'MIT' },
      ...extra,
    });
  // its reviewed record, as BUNDLES would hold it
  const FSEVENTS = new Map([
    [
      'fsevents@1.2.4',
      { integrity: SHA512, bundleDependencies: ['node-pre-gyp'], entries: ['node_modules/node-pre-gyp@0.10.0', 'node_modules/rc@1.2.7', 'node_modules/rc/node_modules/minimist@1.2.0'] },
    ],
  ]);
  const unrecorded = (key: string, why: string) => [`${key}: inBundle, but ${why}`, `${key}: integrity is not sha512 (missing)`, `${key}: no resolved URL`];
  // the bundler itself: npm unpacks its bundle whatever the lock lists below it
  const unpacked = (key: string, why: string) => `${key}: bundleDependencies: npm unpacks a bundle from this package's tarball, but ${why}`;

  it('bundled dependencies that npm writes without resolved or integrity pass when their bundle is reviewed', () => {
    expect(lockfileProblems(bundling(), INSTALL_SCRIPTS, FSEVENTS)).toEqual([]);
  });

  it('an unreviewed bundle fails: the lock bundles nothing today, so BUNDLES is empty', () => {
    expect(BUNDLES.size).toBe(0);
    const keys = ['node_modules/fsevents/node_modules/node-pre-gyp', 'node_modules/fsevents/node_modules/rc', 'node_modules/fsevents/node_modules/rc/node_modules/minimist'];
    expect(lockfileProblems(bundling())).toEqual([
      unpacked('node_modules/fsevents', 'no BUNDLES record for fsevents@1.2.4'),
      ...keys.flatMap((k) => unrecorded(k, 'no BUNDLES record for fsevents@1.2.4')),
    ]);
  });

  it('an inBundle entry its bundle record does not list is checked like any other: npm fetches it from the registry', () => {
    // npm 10.9.9 `npm ci --ignore-scripts` fetched such an entry by name and version and installed it under the
    // bundler, checked only against what the registry served at install time
    const x = 'node_modules/fsevents/node_modules/abbrev';
    expect(lockfileProblems(bundling({ [x]: { version: '1.1.1', inBundle: true, license: 'ISC' } }), INSTALL_SCRIPTS, FSEVENTS)).toEqual(unrecorded(x, 'not in the BUNDLES record of fsevents@1.2.4'));
    // with the exact registry tarball and no integrity, npm downloads that URL with no hash at all
    expect(lockfileProblems(bundling({ [x]: { version: '1.1.1', inBundle: true, license: 'ISC', resolved: registryTarball('abbrev', '1.1.1') } }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      `${x}: inBundle, but not in the BUNDLES record of fsevents@1.2.4`,
      `${x}: integrity is not sha512 (missing)`,
    ]);
    // a recorded path at another version
    const rc = 'node_modules/fsevents/node_modules/rc';
    expect(lockfileProblems(bundling({ [rc]: { version: '1.2.8', inBundle: true, license: 'MIT' } }), INSTALL_SCRIPTS, FSEVENTS)).toEqual(
      unrecorded(rc, 'not in the BUNDLES record of fsevents@1.2.4'),
    );
  });

  it('a bundler that differs from its record bundles nothing: its bundleDependencies decide what npm takes from the tarball', () => {
    const keys = ['node_modules/fsevents/node_modules/node-pre-gyp', 'node_modules/fsevents/node_modules/rc', 'node_modules/fsevents/node_modules/rc/node_modules/minimist'];
    const withBundler = (extra: Record<string, unknown>) =>
      bundling({ 'node_modules/fsevents': entry('fsevents', '1.2.4', { bundleDependencies: ['node-pre-gyp'], hasInstallScript: true, ...extra }) });
    // npm then fetches the recorded entries from the registry with no hash from the lock
    const other = 'fsevents@1.2.4 declares other bundleDependencies than its BUNDLES record';
    expect(lockfileProblems(withBundler({ bundleDependencies: ['other'] }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      unpacked('node_modules/fsevents', other),
      ...keys.flatMap((k) => unrecorded(k, other)),
    ]);
    expect(lockfileProblems(withBundler({ bundleDependencies: true }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([unpacked('node_modules/fsevents', other), ...keys.flatMap((k) => unrecorded(k, other))]);
    // npm bundles a package only when the array includes its name, so a nested array bundles nothing: npm 10.9.9 then
    // fetched all 66 bundled packages of the real fsevents@1.2.4 from the registry and installed those copies
    // (and the bundler's own entry is reported for a shape npm never writes)
    const notNames = 'node_modules/fsevents: bundleDependencies is neither true nor an array of package names';
    expect(lockfileProblems(withBundler({ bundleDependencies: [['node-pre-gyp']] }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      notNames,
      unpacked('node_modules/fsevents', other),
      ...keys.flatMap((k) => unrecorded(k, other)),
    ]);
    expect(lockfileProblems(withBundler({ bundleDependencies: ['node-pre-gyp', 7] }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      notNames,
      unpacked('node_modules/fsevents', other),
      ...keys.flatMap((k) => unrecorded(k, other)),
    ]);
    // a name listed twice bundles the same
    expect(lockfileProblems(withBundler({ bundleDependencies: ['node-pre-gyp', 'node-pre-gyp'] }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([]);
    // another tarball under the same name and version brings other bundled code
    const integrity = 'fsevents@1.2.4 has another integrity than its BUNDLES record';
    expect(lockfileProblems(withBundler({ integrity: `sha512-${'B'.repeat(86)}==` }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      unpacked('node_modules/fsevents', integrity),
      ...keys.flatMap((k) => unrecorded(k, integrity)),
    ]);
  });

  it('a bundled entry is still checked: a bundler is needed, and whatever it carries must follow the rules', () => {
    // bundled by the root project: npm installs those from the registry like any other dependency
    expect(lockfileProblems(bundling({ 'node_modules/x': { version: '1.0.0', inBundle: true } }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      'node_modules/x: integrity is not sha512 (missing)',
      'node_modules/x: no resolved URL',
    ]);
    // its parent bundles nothing, or is not in the lock
    expect(lockfileProblems(bundling({ 'node_modules/zod': entry('zod', '4.6.7'), 'node_modules/zod/node_modules/x': { version: '1.0.0', inBundle: true } }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      'node_modules/zod/node_modules/x: integrity is not sha512 (missing)',
      'node_modules/zod/node_modules/x: no resolved URL',
    ]);
    expect(lockfileProblems(lock({ 'node_modules/ghost/node_modules/x': { version: '1.0.0', inBundle: true } }))).toEqual([
      'node_modules/ghost/node_modules/x: integrity is not sha512 (missing)',
      'node_modules/ghost/node_modules/x: no resolved URL',
    ]);
    // a recorded entry that carries a resolved is checked like any other entry: npm writes neither field for one
    const rc = 'node_modules/fsevents/node_modules/rc';
    expect(lockfileProblems(bundling({ [rc]: { version: '1.2.7', inBundle: true, license: 'MIT', resolved: registryTarball('rc', '1.2.7') } }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      `${rc}: integrity is not sha512 (missing)`,
    ]);
    expect(lockfileProblems(bundling({ [rc]: { version: '1.2.7', inBundle: true, license: 'MIT', resolved: 'git+https://example.com/rc.git' } }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      `${rc}: integrity is not sha512 (missing)`,
      `${rc}: resolved outside ${NPM_REGISTRY} (git+https://example.com/rc.git)`,
    ]);
    // npm runs the install scripts of bundled packages too
    expect(lockfileProblems(bundling({ [rc]: { version: '1.2.7', inBundle: true, license: 'MIT', hasInstallScript: true } }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      `${rc}: rc has an install script and is not on the install-script allow-list`,
    ]);
  });

  it('a lock entry carries only the fields npm writes: npm reads it as the package manifest, and ran a `scripts` taken from the lock', () => {
    const unwritten = (key: string, fields: string) => `${key}: ${fields}: not a field npm 10 or 11 writes for a package under node_modules (npm reads the entry as the package's own manifest)`;
    // npm 10.9.9 `npm ci` (with scripts, as CI runs it) ran this postinstall for a package that has no scripts and no
    // hasInstallScript flag; the gate had passed the lock
    const script = { postinstall: 'node -e "require(`fs`).writeFileSync(`ran`, ``)"' };
    expect(lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { scripts: script }) }))).toEqual([unwritten('node_modules/zod', 'scripts')]);
    expect(lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { gypfile: true, directories: { bin: 'bin' } }) }))).toEqual([unwritten('node_modules/zod', 'gypfile, directories')]);
    // npm writes devDependencies only for the root (and workspace folders); npm 12's new fields stay unreviewed
    expect(lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { devDependencies: { tsx: '^4.0.0' } }) }))).toEqual([unwritten('node_modules/zod', 'devDependencies')]);
    expect(lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { patched: true, packageExtensionsApplied: true, npmExtensionApplied: true }) }))).toEqual([
      unwritten('node_modules/zod', 'patched, packageExtensionsApplied, npmExtensionApplied'),
    ]);
  });

  it('every field npm 10 and 11 write passes, with the values npm writes (npm 11.11 and later add libc)', () => {
    const bundles = new Map([['bundler@1.0.0', { integrity: SHA512, bundleDependencies: ['bundled'], entries: ['node_modules/bundled@1.0.0'] }]]);
    const written = lock({
      'node_modules/a': entry('a', '2.1.0', {
        dependencies: { b: '^1.0.0', zod: 'npm:zod@^4.0.0' },
        optionalDependencies: { c: '~1.2.0' },
        peerDependencies: { d: '>=1 <3' },
        peerDependenciesMeta: { d: { optional: true } },
        acceptDependencies: { b: '^0.9.0' },
        funding: { type: 'github', url: 'https://github.com/sponsors/example' },
        engines: { node: '>=18' },
        bin: { a: 'bin/a.js' },
        deprecated: 'use b instead',
        workspaces: ['packages/*'],
      }),
      'node_modules/@esbuild/linux-x64': entry('@esbuild/linux-x64', '0.28.2', { optional: true, os: ['linux'], cpu: ['x64'] }),
      'node_modules/@img/sharp-libvips-linux-x64': entry('@img/sharp-libvips-linux-x64', '1.3.0', { license: 'LGPL-3.0-or-later', optional: true, os: ['linux'], cpu: ['x64'], libc: ['glibc'] }),
      'node_modules/esbuild': entry('esbuild', '0.28.2', { hasInstallScript: true, dev: true }),
      'node_modules/b': entry('b', '1.0.0', { dev: true, optional: true }),
      'node_modules/c': entry('c', '1.2.0', { devOptional: true }),
      'node_modules/d': entry('d', '2.0.0', { peer: true }),
      'node_modules/e': entry('e', '1.0.0', { extraneous: true }),
      'node_modules/zod3': entry('zod', '3.25.76', { name: 'zod' }),
      'node_modules/bundler': entry('bundler', '1.0.0', { bundleDependencies: ['bundled'], dependencies: { bundled: '^1.0.0' } }),
      'node_modules/bundler/node_modules/bundled': { version: '1.0.0', license: 'MIT', inBundle: true },
    });
    expect(lockfileProblems(written, INSTALL_SCRIPTS, bundles)).toEqual([]);
  });

  it('a flag is exactly true when present: npm writes no other value, and reads any value by its truthiness', () => {
    const flags = ['optional', 'dev', 'devOptional', 'peer', 'extraneous', 'inBundle', 'hasShrinkwrap', 'hasInstallScript'];
    for (const flag of flags) {
      for (const value of [false, 0, 1, 'true', 'false', null, {}, []]) {
        const p = lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { [flag]: value }) }));
        expect(p, `${flag} ${JSON.stringify(value)}`).toContain(`node_modules/zod: ${flag} = ${JSON.stringify(value)}: npm writes a flag only as true, and reads any other value by its truthiness`);
      }
    }
    // a falsy link is not a link to npm, so the flag rule reports it (a truthy one is refused as a link)
    expect(lockfileProblems(lock({ 'node_modules/zod': entry('zod', '4.6.7', { link: false }) }))).toEqual([
      'node_modules/zod: link = false: npm writes a flag only as true, and reads any other value by its truthiness',
    ]);
  });

  it('a dependency the root needs is not marked optional: npm 10.9.9 `npm ci` then removed the whole project directory', () => {
    // npm trusts the lock's flags while its root entry matches package.json. When an entry marked optional fails (here:
    // another platform), it removes everything up to the first optional dependency, which was the project itself.
    const root = (deps: Record<string, unknown>) => ({ '': { name: 'p', version: '1.0.0', ...deps } });
    const zod = (extra: Record<string, unknown> = {}) => entry('zod', '4.6.7', { optional: true, os: ['win32'], ...extra });
    const problem = (key: string) => `${key}: marked optional, but the root needs it through dependencies that are not optional`;
    const gate = (packages: Record<string, unknown>) => lockfileProblems({ lockfileVersion: 3, packages });
    expect(gate({ ...root({ dependencies: { zod: '4.6.7' } }), 'node_modules/zod': zod() })).toEqual([problem('node_modules/zod')]);
    expect(gate({ ...root({ devDependencies: { zod: '4.6.7' } }), 'node_modules/zod': zod() })).toEqual([problem('node_modules/zod')]);
    // through another package, and to the nested copy that npm resolves first
    const a = (deps: Record<string, unknown>) => entry('a', '1.0.0', deps);
    expect(gate({ ...root({ dependencies: { a: '1.0.0' } }), 'node_modules/a': a({ dependencies: { zod: '4.6.7' } }), 'node_modules/zod': zod() })).toEqual([problem('node_modules/zod')]);
    expect(
      gate({
        ...root({ dependencies: { a: '1.0.0' } }),
        'node_modules/a': a({ dependencies: { zod: '4.6.7' } }),
        'node_modules/a/node_modules/zod': zod(),
        'node_modules/zod': zod(),
      }),
    ).toEqual([problem('node_modules/a/node_modules/zod')]);
    // a required peer dependency counts; a name in both maps follows npm's order (optionalDependencies, then the root's
    // devDependencies, win)
    expect(gate({ ...root({ dependencies: { a: '1.0.0' } }), 'node_modules/a': a({ peerDependencies: { zod: '4.6.7' } }), 'node_modules/zod': zod() })).toEqual([problem('node_modules/zod')]);
    expect(gate({ ...root({ optionalDependencies: { zod: '4.6.7' }, devDependencies: { zod: '4.6.7' } }), 'node_modules/zod': zod() })).toEqual([problem('node_modules/zod')]);
  });

  it('the optional flag is read as npm reads it: `optional: 1` or `"false"` on a required entry is reported (npm ci removed the project)', () => {
    // npm 10.9.9 loads the flag as `!!optional`: with either value, `npm ci --ignore-scripts` removed the project
    // directory, and the gate had passed both locks
    const gate = (optional: unknown) =>
      lockfileProblems({
        lockfileVersion: 3,
        packages: { '': { name: 'p', version: '1.0.0', dependencies: { zod: '4.6.7' } }, 'node_modules/zod': entry('zod', '4.6.7', { optional, os: ['win32'] }) },
      });
    for (const optional of [1, 'false']) {
      expect(gate(optional), JSON.stringify(optional)).toEqual([
        `node_modules/zod: optional = ${JSON.stringify(optional)}: npm writes a flag only as true, and reads any other value by its truthiness`,
        'node_modules/zod: marked optional, but the root needs it through dependencies that are not optional',
      ]);
    }
  });

  it('dependency maps are objects of strings: npm makes a dependency of each item of an array or a string (npm ci removed the project)', () => {
    // r's array or string map gives npm a required dependency named "0", which the old rule did not see: npm 10.9.9
    // `npm ci` removed the project when node_modules/0, marked optional, failed to install
    const notMap = (at: string, field: string) => `${at}: ${field} is not an object of package names and version strings (npm makes a dependency of each item of an array or a string)`;
    const required = 'node_modules/0: marked optional, but the root needs it through dependencies that are not optional';
    const zero = entry('0', '1.0.0', { optional: true, os: ['win32'] });
    const gate = (rootDeps: Record<string, unknown>, r: Record<string, unknown> | null) =>
      lockfileProblems({ lockfileVersion: 3, packages: { '': { name: 'p', version: '1.0.0', ...rootDeps }, ...(r ? { 'node_modules/r': entry('r', '1.0.0', r) } : {}), 'node_modules/0': zero } });
    // an array map on a nested entry, through dependencies and through peerDependencies
    expect(gate({ dependencies: { r: '1.0.0' } }, { dependencies: ['1.0.0'] })).toEqual([notMap('node_modules/r', 'dependencies'), required]);
    expect(gate({ dependencies: { r: '1.0.0' } }, { peerDependencies: ['1.0.0'] })).toEqual([notMap('node_modules/r', 'peerDependencies'), required]);
    // a string map
    expect(gate({ dependencies: { r: '1.0.0' } }, { dependencies: '1' })).toEqual([notMap('node_modules/r', 'dependencies'), required]);
    // an array map on the root entry
    expect(gate({ dependencies: ['1.0.0'] }, null)).toEqual([notMap('package-lock.json root entry', 'dependencies'), required]);
    // every map, and the values in it
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'acceptDependencies']) {
      expect(lockfileProblems(lock({ 'node_modules/r': entry('r', '1.0.0', { [field]: null }) })), field).toEqual([notMap('node_modules/r', field)]);
      expect(lockfileProblems(lock({ 'node_modules/r': entry('r', '1.0.0', { [field]: { x: 1 } }) })), field).toEqual([`node_modules/r: ${field}["x"] is not a string`]);
    }
    expect(lockfileProblems({ ...lock({}), packages: { '': { name: 'p', version: '1.0.0', devDependencies: [] } } })).toEqual([notMap('package-lock.json root entry', 'devDependencies')]);
    // peerDependenciesMeta is an object of objects; bundleDependencies is true or package names
    for (const peerDependenciesMeta of [[], { x: true }, { x: null }, 'x']) {
      expect(lockfileProblems(lock({ 'node_modules/r': entry('r', '1.0.0', { peerDependenciesMeta }) })), JSON.stringify(peerDependenciesMeta)).toEqual([
        'node_modules/r: peerDependenciesMeta is not an object of objects',
      ]);
    }
    for (const bundleDependencies of ['x', { x: true }, [['x']], [7], false]) {
      expect(lockfileProblems(lock({ 'node_modules/r': entry('r', '1.0.0', { bundleDependencies }) })), JSON.stringify(bundleDependencies)).toContain(
        'node_modules/r: bundleDependencies is neither true nor an array of package names',
      );
    }
  });

  it('an entry the root reaches only through an optional dependency may be marked optional', () => {
    const root = (deps: Record<string, unknown>) => ({ '': { name: 'p', version: '1.0.0', ...deps } });
    const zod = entry('zod', '4.6.7', { optional: true, os: ['win32'] });
    const a = (deps: Record<string, unknown>) => entry('a', '1.0.0', { optional: true, ...deps });
    const gate = (packages: Record<string, unknown>) => lockfileProblems({ lockfileVersion: 3, packages });
    expect(gate({ ...root({ optionalDependencies: { zod: '4.6.7' } }), 'node_modules/zod': zod })).toEqual([]);
    expect(gate({ ...root({ dependencies: { zod: '4.6.7' }, optionalDependencies: { zod: '4.6.7' } }), 'node_modules/zod': zod })).toEqual([]);
    expect(gate({ ...root({ optionalDependencies: { a: '1.0.0' } }), 'node_modules/a': a({ dependencies: { zod: '4.6.7' } }), 'node_modules/zod': zod })).toEqual([]);
    // a required package's optional peer, as npm writes it (optional and peer)
    const peerOf = (optional: unknown) => entry('a', '1.0.0', { peerDependencies: { zod: '4.6.7' }, peerDependenciesMeta: { zod: { optional } } });
    const optionalPeer = entry('zod', '4.6.7', { optional: true, peer: true, os: ['win32'] });
    expect(gate({ ...root({ dependencies: { a: '1.0.0' } }), 'node_modules/a': peerOf(true), 'node_modules/zod': optionalPeer })).toEqual([]);
    // npm reads peerDependenciesMeta's `optional` by its truthiness too: a published package may ship 1, and npm 10.9.9
    // treated the peer as optional (it removed only that package); the old rule reported it
    expect(gate({ ...root({ dependencies: { a: '1.0.0' } }), 'node_modules/a': peerOf(1), 'node_modules/zod': optionalPeer })).toEqual([]);
  });

  // npm reads a lock entry as the package's manifest, so its dependency specs say where npm takes a dependency from
  // whenever the locked package does not satisfy them: a URL, a git repository or a path is installed from there.
  const NOT_REGISTRY = 'not a registry version, range, tag or npm: alias (npm would install it from that source, outside the lock)';
  const evilUrl = 'http://127.0.0.1:47311/x/evil-url.tgz';

  it('dependency specs in the lock are registry specs: npm 10.9.9 `npm ci` installed a URL in place of the registry entry the gate checked', () => {
    // the lock lists evil@1.0.0 as a clean registry entry, but a's dependency names a URL: npm installed the URL's
    // tarball and ran its install script (its lock validation compares only names and versions)
    const a2 = (map: string, spec: string) => lock({ 'node_modules/a': entry('a', '1.0.0', { [map]: { evil: spec } }), 'node_modules/evil': entry('evil', '1.0.0') });
    for (const map of ['dependencies', 'optionalDependencies', 'peerDependencies', 'acceptDependencies']) {
      expect(lockfileProblems(a2(map, evilUrl)), map).toEqual([`node_modules/a: ${map}["evil"] = ${JSON.stringify(evilUrl)}: ${NOT_REGISTRY}`]);
    }
    for (const spec of [
      'git+https://example.com/evil.git#v1.0.0', // npm runs a git dependency's prepare script even with --ignore-scripts
      'git+ssh://git@example.com/evil.git',
      'git://example.com/evil.git',
      'github:example/evil',
      'example/evil', // a GitHub shorthand
      'git@example.com:example/evil.git',
      'https://registry.npmjs.org/evil/-/evil-1.0.0.tgz', // a URL, even one on the registry
      'file:../evil',
      'FILE:../evil',
      '../evil',
      './evil',
      '/tmp/evil',
      '~/evil',
      'C:\\evil',
      'evil\\x',
      '1.0.0-x.tgz', // reads like a prerelease, but npm installs it as a local tarball
      '1.0.0.tar',
      '1.0.0-X.TAR.GZ',
      'evil.tgz',
      'npm:evil@http://127.0.0.1/evil.tgz',
      'npm:evil@file:../evil',
      'npm:evil.tgz',
      'npm:../evil',
      'npm:example/evil',
      'workspace:*',
    ]) {
      expect(lockfileProblems(a2('dependencies', spec)), spec).toEqual([`node_modules/a: dependencies["evil"] = ${JSON.stringify(spec)}: ${NOT_REGISTRY}`]);
    }
    // the root entry too (package.json, which npm builds the root's dependencies from, is checked by projectProblems)
    const rooted = (deps: Record<string, unknown>) => lockfileProblems({ lockfileVersion: 3, packages: { '': { name: 'p', version: '1.0.0', ...deps }, 'node_modules/evil': entry('evil', '1.0.0') } });
    expect(rooted({ dependencies: { evil: evilUrl } })).toEqual([`package-lock.json root entry: dependencies["evil"] = ${JSON.stringify(evilUrl)}: ${NOT_REGISTRY}`]);
    expect(rooted({ devDependencies: { evil: '1.0.0-x.tgz' } })).toEqual([`package-lock.json root entry: devDependencies["evil"] = "1.0.0-x.tgz": ${NOT_REGISTRY}`]);
  });

  it('registry specs pass: versions, ranges, dist-tags and npm: aliases', () => {
    const specs = [
      '4.6.7',
      '^4.6.7',
      '~1.2.0',
      '~1',
      '>=1 <3',
      '1.x || 2.x',
      '1.0.0 - 2.0.0',
      '=v1.0.0',
      '*',
      '',
      'latest',
      'next',
      'npm:zod@^4.0.0',
      'npm:@scope/pkg',
      'npm:@scope/pkg@1.0.0',
      'npm:JSONStream@1.3.5',
    ];
    for (const spec of specs) expect(registrySpec(spec), spec).toBe(true);
    for (const spec of [undefined, null, 1, {}, ['1.0.0']]) expect(registrySpec(spec), JSON.stringify(spec)).toBe(false);
    expect(lockfileProblems(lock({ 'node_modules/a': entry('a', '1.0.0', { dependencies: Object.fromEntries(specs.map((spec, i) => [`d${i}`, spec])) }) }))).toEqual([]);
  });

  it('package.json has only registry specs and overrides, and no npm-shrinkwrap.json sits next to the lock', () => {
    expect(projectProblems(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')), fs.readdirSync(ROOT))).toEqual([]);
    const project = (extra: Record<string, unknown>) => ({ name: 'p', version: '1.0.0', dependencies: { zod: '^4.6.7', a: '1.0.0' }, ...extra });
    // npm builds the root's dependencies from package.json: npm 10.9.9 `npm ci` installed the URL while the lock's root
    // entry named 1.0.0, and its validation passed
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      expect(projectProblems(project({ [field]: { evil: evilUrl } }), []), field).toEqual([`package.json: ${field}["evil"] = ${JSON.stringify(evilUrl)}: ${NOT_REGISTRY}`]);
      expect(projectProblems(project({ [field]: ['1.0.0'] }), []), field).toEqual([
        `package.json: ${field} is not an object of package names and version strings (npm makes a dependency of each item of an array or a string)`,
      ]);
    }
    // npm replaces the spec of every matching dependency in the tree with an override: npm 10.9.9 installed the URL
    expect(projectProblems(project({ overrides: { evil: evilUrl } }), [])).toEqual([`package.json: overrides["evil"] = ${JSON.stringify(evilUrl)}: ${NOT_REGISTRY}`]);
    expect(projectProblems(project({ overrides: { a: { evil: 'git+https://example.com/evil.git' } } }), [])).toEqual([
      `package.json: overrides["a"]["evil"] = "git+https://example.com/evil.git": ${NOT_REGISTRY}`,
    ]);
    expect(projectProblems(project({ overrides: { a: { '.': 'file:../a' } } }), [])).toEqual([`package.json: overrides["a"]["."] = "file:../a": ${NOT_REGISTRY}`]);
    // a key's own spec becomes the override when its object gives no "." value: npm 10.9.9 `npm ci` installed the key's
    // URL in place of a dependency on evil@latest, and ran its install script
    const key = `evil@${evilUrl}`;
    expect(projectProblems(project({ overrides: { [key]: { x: '1.0.0' } } }), [])).toEqual([
      `package.json: overrides key ${JSON.stringify(key)}: not a package name with a registry version, range or tag (npm uses the key's spec as the override when its object has no "." value)`,
    ]);
    // registry overrides and references to a dependency of package.json pass
    expect(projectProblems(project({ overrides: { sharp: '0.35.6', zod: '$zod', 'tar@^7': { '.': '8.1.2', minipass: '^7.1.2' } } }), [])).toEqual([]);
    expect(projectProblems(project({ overrides: { zod: '$nothing' } }), [])).toEqual(['package.json: overrides["zod"] = "$nothing": refers to no dependency of package.json']);
    for (const value of [5, null, ['1.0.0'], true]) {
      expect(projectProblems(project({ overrides: { zod: value } }), []), JSON.stringify(value)).toEqual(['package.json: overrides["zod"] is neither a version string nor an object of overrides']);
    }
    // npm installs from npm-shrinkwrap.json in place of package-lock.json
    for (const name of ['npm-shrinkwrap.json', 'NPM-Shrinkwrap.json']) {
      expect(projectProblems(project({}), ['package.json', 'package-lock.json', name]), name).toEqual([
        'npm-shrinkwrap.json: npm installs from it in place of package-lock.json, and the gate reads only package-lock.json',
      ]);
    }
    expect(projectProblems([], [])).toEqual(['package.json is not a JSON object']);
  });

  it('the project .npmrc holds only reviewed settings: npm applies it to npm ci and npm run, and `registry=` moves every download', () => {
    const npmrc = fs.readFileSync(path.join(ROOT, '.npmrc'), 'utf8');
    const pkg = { name: 'p', version: '1.0.0' };
    expect([...NPMRC_SETTINGS]).toEqual([['onnxruntime-node-install-cuda', 'skip']]);
    expect(projectProblems(pkg, ['package.json', '.npmrc'], npmrc)).toEqual([]);
    // comments, blank lines, white space and CRLF line ends, as npm's ini parser splits and skips them
    expect(npmrcProblems('; a comment\r\n  # another\r\n\r\n \t\nonnxruntime-node-install-cuda = skip\r\n')).toEqual([]);
    const problem = (line: string) => `.npmrc: ${JSON.stringify(line)}: not a reviewed setting (NPMRC_SETTINGS): npm applies the project .npmrc to npm ci and npm run`;
    for (const line of [
      // another download host, proxy or certificate check: npm rewrites a lock URL on registry.npmjs.org to the registry
      'registry=http://127.0.0.1:9/',
      '@s:registry=http://127.0.0.1:9/',
      'replace-registry-host=always',
      'https-proxy=http://127.0.0.1:9/',
      'strict-ssl=false',
      'cafile=x.pem',
      // an environment value sent to a host, and code in every script npm runs, the gate's own included
      '//registry.npmjs.org/:_authToken=${NPM_TOKEN}',
      'script-shell=/bin/true',
      'node-options=--require=./x.cjs',
      'legacy-peer-deps=true',
      // forms the rule does not read: a section, another value, a reference, an array key, quotes, an inline comment
      '[s]',
      'onnxruntime-node-install-cuda=${X}',
      'onnxruntime-node-install-cuda=download',
      'onnxruntime-node-install-cuda',
      'onnxruntime-node-install-cuda[]=skip',
      'onnxruntime-node-install-cuda="skip"',
      'onnxruntime-node-install-cuda=skip ; a comment',
    ]) {
      expect(projectProblems(pkg, ['.npmrc'], `${npmrc}${line}\n`), line).toEqual([problem(line)]);
    }
    // no .npmrc, no rule; an empty one passes
    expect(projectProblems(pkg, [])).toEqual([]);
    expect(projectProblems(pkg, ['.npmrc'], '')).toEqual([]);
  });

  it("whatever the .npmrc rule passes, npm's own ini parser reads as reviewed settings only", () => {
    // ini as npm loads it (npm's own copy, next to its CLI), on texts made of the pieces that change how a line reads
    const ini = createRequire(path.resolve(npmCliPath()))('ini') as { parse(text: string): Record<string, unknown> };
    const pieces = ['onnxruntime-node-install-cuda', 'skip', 'registry', '=', ' ', '\t', '\r\n', '\n', '\r', ';', '#', '[s]', '[]', '"', '\\', '${X}', '\u2028', '\uFEFF', ':', '/'];
    let seed = 42;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
    let passed = 0;
    for (let i = 0; i < 20000; i++) {
      const text = Array.from({ length: 1 + (next() % 8) }, () => pieces[next() % pieces.length]).join('');
      if (npmrcProblems(text).length > 0) continue;
      passed++;
      for (const [key, value] of Object.entries(ini.parse(text))) expect(NPMRC_SETTINGS.get(key), JSON.stringify(text)).toBe(value);
    }
    expect(passed).toBeGreaterThan(1000);
  });

  it("hasShrinkwrap fails: npm 10.9.9 `npm ci` installed what the package's own npm-shrinkwrap.json names, not the lock's entries", () => {
    const shrinkwrapped = "node_modules/sw: hasShrinkwrap: npm installs this package's dependencies from the npm-shrinkwrap.json in its tarball, which the gate cannot check";
    const sw = (extra: Record<string, unknown> = {}) => entry('sw', '1.0.0', { dependencies: { inner: '1.0.0' }, ...extra });
    // with no entry below it, or with a gate-clean one that npm ignored: npm installed the URL tarball that the
    // package's shrinkwrap names, and ran its install script
    expect(lockfileProblems(lock({ 'node_modules/sw': sw({ hasShrinkwrap: true }) }))).toEqual([shrinkwrapped]);
    expect(lockfileProblems(lock({ 'node_modules/sw': sw({ hasShrinkwrap: true }), 'node_modules/sw/node_modules/inner': entry('inner', '1.0.0') }))).toEqual([shrinkwrapped]);
    // npm reads any truthy value as the flag
    expect(lockfileProblems(lock({ 'node_modules/sw': sw({ hasShrinkwrap: 'no' }) }))).toEqual([
      'node_modules/sw: hasShrinkwrap = "no": npm writes a flag only as true, and reads any other value by its truthiness',
      shrinkwrapped,
    ]);
    expect(lockfileProblems(lock({ 'node_modules/sw': sw(), 'node_modules/sw/node_modules/inner': entry('inner', '1.0.0') }))).toEqual([]);
  });

  it('a bundler needs its BUNDLES record whether or not the lock lists the bundled entries: npm unpacks the bundle anyway', () => {
    const bundler = (extra: Record<string, unknown> = {}) => entry('bundler', '1.0.0', { dependencies: { bundled: '1.0.0' }, bundleDependencies: ['bundled'], ...extra });
    const B = 'node_modules/bundler';
    const unpacked = (why: string) => `${B}: bundleDependencies: npm unpacks a bundle from this package's tarball, but ${why}`;
    const record = new Map([['bundler@1.0.0', { integrity: SHA512, bundleDependencies: ['bundled'], entries: ['node_modules/bundled@1.0.0'] }]]);
    // no inBundle entry: npm 10.9.9 `npm ci` unpacked the bundled package from the bundler's tarball and ran its install script
    expect(lockfileProblems(lock({ [B]: bundler() }))).toEqual([unpacked('no BUNDLES record for bundler@1.0.0')]);
    expect(lockfileProblems(lock({ [B]: bundler({ bundleDependencies: true }) }))).toEqual([unpacked('no BUNDLES record for bundler@1.0.0')]);
    expect(lockfileProblems(lock({ [B]: bundler() }), INSTALL_SCRIPTS, record)).toEqual([]);
    // the gate reads inBundle by its truthiness, as it reads every flag (npm itself goes by the bundler's bundleDependencies)
    const nested = { ...entry('bundled', '1.0.0'), inBundle: 1 };
    expect(lockfileProblems(lock({ [B]: bundler(), [`${B}/node_modules/bundled`]: nested }))).toEqual([
      unpacked('no BUNDLES record for bundler@1.0.0'),
      `${B}/node_modules/bundled: inBundle = 1: npm writes a flag only as true, and reads any other value by its truthiness`,
      `${B}/node_modules/bundled: inBundle, but no BUNDLES record for bundler@1.0.0`,
    ]);
    // an empty array bundles nothing (npm writes no such field), and for lockfileVersion 2 and 3 npm does not read an
    // `inBundle` flag below a package that declares no bundle: both are ordinary entries
    expect(lockfileProblems(lock({ [B]: bundler({ bundleDependencies: [] }) }))).toEqual([]);
    expect(lockfileProblems(lock({ [B]: entry('bundler', '1.0.0', { dependencies: { bundled: '1.0.0' } }), [`${B}/node_modules/bundled`]: { ...entry('bundled', '1.0.0'), inBundle: true } }))).toEqual(
      [],
    );
  });

  it('CI runs the check before npm ci, so a lock that breaks a rule fails before any install script runs', () => {
    // the script needs nothing that npm installs: it imports only node's own modules and its library, and the library
    // loads code only through loadNpm, which takes npm's own modules and refuses the project's (tested below)
    const source = (file: string) => fs.readFileSync(path.join(ROOT, 'scripts', file), 'utf8');
    // every module a file names in an import or a re-export, whatever the statement's form (default, named, bare, over several lines)
    const imported = (text: string) => [...text.matchAll(/^import\b[^'"`;]*?['"]([^'"]+)['"]|^export\b[^'"`;=()]*?\bfrom\s*['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? m[2]);
    expect(imported("import a from 'x';\nimport 'y';\nimport {\n  b,\n} from \"z\";\nexport * from 'w';\nexport const c = 'not a module';")).toEqual(['x', 'y', 'z', 'w']);
    const report = source('deps-report.mjs');
    const library = source(path.join('lib', 'deps-checks.mjs'));
    expect(imported(report).length).toBeGreaterThan(0);
    expect(imported(report).filter((m) => !m.startsWith('node:') && m !== './lib/deps-checks.mjs')).toEqual([]);
    expect(imported(library).length).toBeGreaterThan(0);
    expect(imported(library).filter((m) => !m.startsWith('node:'))).toEqual([]);
    // no other way to load code: no dynamic import in either file, no require in the script, and in the library only
    // loadNpm's own createRequire, from the npm CLI's path
    for (const text of [report, library]) expect(text).not.toMatch(/\bimport\s*\(/);
    expect(report).not.toMatch(/\brequire\b|\bcreateRequire\b/);
    expect([...library.matchAll(/createRequire\(/g)]).toHaveLength(1);
    const loader = library.slice(library.indexOf('export function loadNpm('), library.indexOf('\n}\n', library.indexOf('export function loadNpm(')));
    expect(loader).toContain('createRequire(path.resolve(cli))');
    expect(library.replace(loader, '')).not.toMatch(/\brequire\s*[.(]/);
    // with plain node, never through `npm run`: npm applies the project .npmrc to `npm run` (tested below)
    const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const job = ci.slice(ci.indexOf('\n  static-and-unit:'), ci.indexOf('\n  integration-render:'));
    expect(job.indexOf('run: node scripts/deps-report.mjs --check\n')).toBeGreaterThan(0);
    expect(job.indexOf('run: node scripts/deps-report.mjs --check\n')).toBeLessThan(job.indexOf('run: npm ci'));
    expect(ci).not.toMatch(/\bnpm\s+run\b[^\n]*\bdeps:report\b/);
  });
});

// npm's own view: the lock loaded by the arborist of the npm that installs it, its flags compared with the flags npm
// computes, and the dependencies npm would resolve again. These tests need npm's own modules, as the check does: where
// they cannot be loaded the check fails, and so do they.
const tmpDirs: string[] = [];
afterAll(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});
/** A project directory with this package.json and lock (and any other files), in a fresh temporary directory. */
const project = (pkg: Record<string, unknown>, lockfile: Record<string, unknown>, files: Record<string, string> = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-deps-'));
  tmpDirs.push(dir);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(lockfile, null, 2));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
};
/** package.json and a lock whose root entry matches it, with these entries. */
const npmProject = (deps: Record<string, unknown>, packages: Record<string, unknown>) =>
  project({ name: 'p', version: '1.0.0', ...deps }, { name: 'p', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'p', version: '1.0.0', ...deps }, ...packages } });
/**
 * Is the arborist that judges the lock (npm's own, as the check loads it) at least this version? The gate gives each
 * npm's own verdict, and two of them changed (docs/TECH_STACK.md): from arborist 9.1.7 (npm 11.6.3) a leftover optional
 * peer is extraneous, and arborist 10 (npm 12) ignores a package's own npm-shrinkwrap.json.
 */
const arboristAtLeast = (version: string) => {
  let dir = path.dirname(loadNpm(ROOT).files.Arborist);
  while (!fs.existsSync(path.join(dir, 'package.json')) || JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name !== '@npmcli/arborist') {
    expect(path.dirname(dir), 'the package.json of @npmcli/arborist').not.toBe(dir);
    dir = path.dirname(dir);
  }
  const own = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version as string;
  const [a, b] = [own, version].map((v) => v.split(/[.+-]/).slice(0, 3).map(Number));
  const at = a.findIndex((n, i) => n !== b[i]);
  return at < 0 || a[at] > b[at];
};

describe("npm's own view of the lock", () => {
  it('the npm that judges the lock is the one that runs the check, else the one that ships with node', () => {
    expect(npmCliPath({ npm_execpath: '/usr/lib/node_modules/npm/bin/npm-cli.js' }, '/usr/bin/node', 'linux')).toBe('/usr/lib/node_modules/npm/bin/npm-cli.js');
    expect(npmCliPath({}, '/opt/node22/bin/node', 'linux')).toBe('/opt/node22/lib/node_modules/npm/bin/npm-cli.js');
    expect(npmCliPath({}, 'C:\\Program Files\\nodejs\\node.exe', 'win32')).toBe('C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js');
  });

  it('npm modules that cannot be loaded fail the check, with how to run it', async () => {
    const missing = path.join(os.tmpdir(), 'fae-no-npm', 'bin', 'npm-cli.js');
    const problems = await npmLockProblems(ROOT, missing);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^npm's own @npmcli\/arborist and npm-package-arg cannot be loaded from .*: run the check with the node whose npm installs the project, `node scripts\/deps-report\.mjs --check`/,
    );
  });

  it('an npm whose arborist the gate cannot work with fails the check: no verdict is not a pass', async () => {
    // a stand-in for an npm that changed its internals, outside the project (the loader refuses modules inside it)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-deps-npm-'));
    tmpDirs.push(dir);
    const file = (name: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    };
    const arborist = 'npm/node_modules/@npmcli/arborist';
    file('npm/bin/npm-cli.js', '');
    file(`${arborist}/package.json`, JSON.stringify({ name: '@npmcli/arborist', version: '99.0.0', main: 'lib/index.js' }));
    file(
      `${arborist}/lib/index.js`,
      `module.exports = class Arborist {
  constructor({ path }) { this.path = path; }
  async loadVirtual() { return { meta: { filename: require('node:path').join(this.path, 'package-lock.json') }, inventory: new Map() }; }
};`,
    );
    file(`${arborist}/lib/calc-dep-flags.js`, `module.exports = () => { throw new Error('calcDepFlags takes other arguments now'); };`);
    file(`${arborist}/lib/reset-dep-flags.js`, 'module.exports = () => {};');
    file('npm/node_modules/npm-package-arg/package.json', JSON.stringify({ name: 'npm-package-arg', version: '99.0.0', main: 'index.js' }));
    file('npm/node_modules/npm-package-arg/index.js', 'module.exports = {};');
    const cli = path.join(dir, 'npm', 'bin', 'npm-cli.js');
    expect(await npmLockProblems(ROOT, cli)).toEqual([
      `npm's arborist, loaded from ${cli}, cannot judge the lock (calcDepFlags takes other arguments now): the gate needs an update for this npm (docs/TECH_STACK.md)`,
    ]);
    // a module that npm no longer ships at that path
    fs.rmSync(path.join(dir, arborist, 'lib', 'reset-dep-flags.js'));
    expect(await npmLockProblems(ROOT, cli)).toEqual([expect.stringMatching(/^npm's own @npmcli\/arborist and npm-package-arg cannot be loaded from .*reset-dep-flags\.js/)]);
  });

  it('an npm whose arborist loads but judges nothing fails the check: no package loaded, or flag functions that do nothing', async () => {
    // a stand-in npm outside the project whose modules re-export npm's own, unless replaced here
    const real = loadNpm(ROOT).files;
    const standIn = (replace: { index?: string; calc?: string; reset?: string } = {}) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-deps-npm-'));
      tmpDirs.push(dir);
      const file = (name: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
      };
      const reexport = (target: string) => `module.exports = require(${JSON.stringify(target)});`;
      const arborist = 'npm/node_modules/@npmcli/arborist';
      file('npm/bin/npm-cli.js', '');
      file(`${arborist}/package.json`, JSON.stringify({ name: '@npmcli/arborist', version: '99.0.0', main: 'lib/index.js' }));
      file(`${arborist}/lib/index.js`, replace.index ?? reexport(real.Arborist));
      file(`${arborist}/lib/calc-dep-flags.js`, replace.calc ?? reexport(real.calcDepFlags));
      file(`${arborist}/lib/reset-dep-flags.js`, replace.reset ?? reexport(real.resetDepFlags));
      file('npm/node_modules/npm-package-arg/package.json', JSON.stringify({ name: 'npm-package-arg', version: '99.0.0', main: 'index.js' }));
      file('npm/node_modules/npm-package-arg/index.js', reexport(real.npa));
      return path.join(dir, 'npm', 'bin', 'npm-cli.js');
    };
    const noop = 'module.exports = () => {};';
    const fails = (cli: string, why: string) => [`npm's arborist, loaded from ${cli}, cannot judge the lock (${why}): the gate needs an update for this npm (docs/TECH_STACK.md)`];
    // a runtime dependency the lock marks dev, or extraneous: with npm's own modules the stand-in reports both
    const dev = npmProject({ dependencies: { x: '1.0.0' } }, { 'node_modules/x': entry('x', '1.0.0', { dev: true }) });
    const extraneous = npmProject({ dependencies: { x: '1.0.0' } }, { 'node_modules/x': entry('x', '1.0.0', { extraneous: true }) });
    expect(await npmLockProblems(dev, standIn())).toEqual(['node_modules/x: the lock marks it dev, npm computes no flag']);
    expect(await npmLockProblems(extraneous, standIn())).toEqual(['node_modules/x: the lock marks it extraneous, npm computes no flag']);
    // an arborist that loads no package, with flag functions that do nothing
    const empty = standIn({
      index: `module.exports = class Arborist {
  constructor({ path }) { this.path = path; }
  async loadVirtual() { return { meta: { filename: require('node:path').join(this.path, 'package-lock.json') }, inventory: new Map() }; }
};`,
      calc: noop,
      reset: noop,
    });
    expect(await npmLockProblems(dev, empty)).toEqual(fails(empty, 'npm loaded no package for 2 lock entries ("", "node_modules/x")'));
    // npm's arborist with flag functions that do nothing
    const noFlags = standIn({ calc: noop, reset: noop });
    expect(await npmLockProblems(dev, noFlags)).toEqual(fails(noFlags, 'reset-dep-flags left a flag unset'));
    // npm's reset, and a calculation that does nothing
    const noCalc = standIn({ calc: noop });
    expect(await npmLockProblems(extraneous, noCalc)).toEqual(fails(noCalc, 'calc-dep-flags left a dependency of package.json extraneous or dev'));
  });

  it("the loader refuses the project's own modules, through a linked node_modules too, and never runs them", () => {
    const marker = path.join(os.tmpdir(), `fae-deps-ran-${process.pid}`);
    const fakeNpm = (dir: string) => {
      const arborist = path.join(dir, 'npm', 'node_modules', '@npmcli', 'arborist');
      fs.mkdirSync(path.join(arborist, 'lib'), { recursive: true });
      fs.writeFileSync(path.join(arborist, 'package.json'), JSON.stringify({ name: '@npmcli/arborist', version: '8.0.5', main: 'lib/index.js' }));
      fs.writeFileSync(path.join(arborist, 'lib', 'index.js'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`);
      fs.mkdirSync(path.join(dir, 'npm', 'bin'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'npm', 'bin', 'npm-cli.js'), '');
      return path.join(dir, 'npm', 'bin', 'npm-cli.js');
    };
    // an npm installed in the project, as `npx npm@…` or a node_modules/.bin/npm would run it
    const inside = npmProject({}, {});
    expect(() => loadNpm(inside, fakeNpm(path.join(inside, 'node_modules')))).toThrow(/@npmcli\/arborist resolves to .*, inside the project/);
    // a node_modules that links elsewhere, as in a git worktree
    const linked = npmProject({}, {});
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-deps-modules-'));
    tmpDirs.push(elsewhere);
    fs.symlinkSync(elsewhere, path.join(linked, 'node_modules'), 'dir');
    expect(() => loadNpm(linked, fakeNpm(elsewhere))).toThrow(/inside the project/);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('the repository passes: its lock and package.json, and npm agrees with every flag and finds every dependency', async () => {
    const files = loadNpm(ROOT).files;
    for (const file of Object.values(files)) expect(file.startsWith(fs.realpathSync(ROOT) + path.sep), file).toBe(false);
    expect(lockfileProblems(JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')))).toEqual([]);
    expect(projectProblems(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')), fs.readdirSync(ROOT), fs.readFileSync(path.join(ROOT, '.npmrc'), 'utf8'))).toEqual([]);
    expect(await npmLockProblems(ROOT)).toEqual([]);
  });

  it('a full check loads no module from the project or its node_modules', () => {
    // a fresh node, as CI runs the check: every CommonJS module it loads is one of npm's (the check's own files are ES modules)
    const script = `import { npmLockProblems } from ${JSON.stringify(path.join(ROOT, 'scripts', 'lib', 'deps-checks.mjs'))};
import { createRequire } from 'node:module';
const problems = await npmLockProblems(process.argv[1]);
console.log(JSON.stringify({ problems, files: Object.keys(createRequire(import.meta.url).cache) }));`;
    const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script, ROOT], { encoding: 'utf8' }));
    expect(out.problems).toEqual([]);
    const project = [fs.realpathSync(ROOT), fs.realpathSync(path.join(ROOT, 'node_modules'))];
    expect(out.files.length).toBeGreaterThan(10);
    expect(out.files.filter((file: string) => project.some((dir) => file.startsWith(dir + path.sep)))).toEqual([]);
    const npmDir = fs.realpathSync(path.dirname(path.dirname(npmCliPath())));
    expect(out.files.filter((file: string) => !file.startsWith(npmDir + path.sep))).toEqual([]);
  });

  it('registrySpec agrees with npm-package-arg, as npm loads it, on every spec of the repository and on each kind of spec', () => {
    const { npa } = loadNpm(ROOT);
    const kind = (spec: string) => {
      try {
        const r = npa.resolve('x', spec, ROOT);
        if (r.type === 'alias') return r.subSpec?.registry ? 'registry' : 'not registry';
        return ['range', 'version', 'tag'].includes(r.type) ? 'registry' : r.type;
      } catch {
        return 'invalid';
      }
    };
    // every spec the repository's lock and package.json hold (overrides included)
    const lockfile = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const maps = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'acceptDependencies'];
    const corpus = new Set<string>();
    const entries: Record<string, Record<string, string> | undefined>[] = [pkg, ...Object.values<Record<string, Record<string, string>>>(lockfile.packages)];
    for (const e of entries) for (const m of maps) for (const spec of Object.values(e[m] ?? {})) corpus.add(spec);
    for (const spec of Object.values(pkg.overrides ?? {})) if (typeof spec === 'string') corpus.add(spec);
    expect(corpus.size).toBeGreaterThan(100);
    for (const spec of corpus) {
      expect(registrySpec(spec), spec).toBe(true);
      expect(kind(spec), spec).toBe('registry');
    }
    // a table of each kind: what registrySpec accepts npm resolves from the registry, and it rejects every git, URL,
    // file and directory spec
    const table = [
      ...['4.6.7', '^4.6.7', '~1.2.0', '~1', '>=1 <3', '1.x || 2.x', '1.0.0 - 2.0.0', '*', '', 'latest', 'next', 'v1', 'npm:zod@^4.0.0', 'npm:@scope/pkg', 'npm:JSONStream@1.3.5'],
      ...['git+https://example.com/x.git', 'git+ssh://git@example.com/x.git', 'git://example.com/x.git', 'github:example/x', 'example/x', 'example/x#v1', 'git@example.com:example/x.git'],
      ...['http://127.0.0.1/x.tgz', 'https://registry.npmjs.org/x/-/x-1.0.0.tgz', 'HTTPS://example.com/x.tgz'],
      ...['file:../x', 'FILE:x.tgz', '../x', './x', '/tmp/x', '~/x', 'x.tgz', '1.0.0-x.tgz', '1.0.0.tar', '1.0.0-X.TAR.GZ', 'C:\\x', 'npm:x@file:../x', 'npm:x.tgz', 'npm:example/x'],
      ...['latest#x', 'x\\y', 'npm:x@1@2', '@x', 'workspace:*'],
    ];
    for (const spec of table) {
      if (registrySpec(spec)) expect(kind(spec), spec).toBe('registry');
      if (['git', 'remote', 'file', 'directory', 'not registry'].includes(kind(spec))) expect(registrySpec(spec), spec).toBe(false);
    }
    expect(new Set(table.map(kind))).toEqual(new Set(['registry', 'git', 'remote', 'file', 'directory', 'invalid']));
  });

  it("a lock flag that differs from npm's own is reported: an optional, dev or peer lie, and the forms the pure rules miss", async () => {
    const required = (extra: Record<string, unknown>) => npmProject({ dependencies: { x: '1.0.0' } }, { 'node_modules/x': entry('x', '1.0.0', extra) });
    // an optional flag on a required package: npm 10.9.9 `npm ci` removed the project when such a package failed
    for (const optional of [true, 1, 'false'])
      expect(await npmLockProblems(required({ optional, os: ['win32'] })), JSON.stringify(optional)).toEqual(['node_modules/x: the lock marks it optional, npm computes no flag']);
    // dev: `npm ci --omit=dev` skips the package and `npm audit --omit=dev` ignores its advisories
    expect(await npmLockProblems(required({ dev: true }))).toEqual(['node_modules/x: the lock marks it dev, npm computes no flag']);
    expect(await npmLockProblems(required({ peer: true }))).toEqual(['node_modules/x: the lock marks it peer, npm computes no flag']);
    expect(await npmLockProblems(required({ devOptional: true }))).toEqual(['node_modules/x: the lock marks it devOptional, npm computes no flag']);
    expect(await npmLockProblems(required({ extraneous: true }))).toEqual(['node_modules/x: the lock marks it extraneous, npm computes no flag']);
    // an .npmrc in the project plays no part: npm judges the lock with its defaults
    const withNpmrc = project(
      { name: 'p', version: '1.0.0', dependencies: { x: '1.0.0' } },
      {
        name: 'p',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: { '': { name: 'p', version: '1.0.0', dependencies: { x: '1.0.0' } }, 'node_modules/x': entry('x', '1.0.0', { dev: true }) },
      },
      { '.npmrc': 'omit=dev\nlegacy-peer-deps=true\nignore-scripts=true\n' },
    );
    expect(await npmLockProblems(withNpmrc)).toEqual(['node_modules/x: the lock marks it dev, npm computes no flag']);
    // and the other way: a dev-only package written as a runtime one
    expect(await npmLockProblems(npmProject({ devDependencies: { x: '1.0.0' } }, { 'node_modules/x': entry('x', '1.0.0') }))).toEqual([
      'node_modules/x: the lock marks it with no flag, npm computes dev',
    ]);
    // an array map on a nested entry makes a required dependency named "0"
    const arrayMap = npmProject(
      { dependencies: { r: '1.0.0' } },
      { 'node_modules/r': entry('r', '1.0.0', { dependencies: ['1.0.0'] }), 'node_modules/0': entry('0', '1.0.0', { optional: true, os: ['win32'] }) },
    );
    expect(await npmLockProblems(arrayMap)).toEqual(['node_modules/0: the lock marks it optional, npm computes no flag']);
    // the flags npm writes pass: a required package's optional peer, with a truthy peerDependenciesMeta `optional`
    const peers = (optional: unknown) =>
      npmProject(
        { dependencies: { a: '1.0.0' } },
        {
          'node_modules/a': entry('a', '1.0.0', { peerDependencies: { x: '1.0.0' }, peerDependenciesMeta: { x: { optional } } }),
          'node_modules/x': entry('x', '1.0.0', { optional: true, peer: true }),
        },
      );
    // npm 9 and 10 compute it optional and peer; from arborist 9.1.7 (npm 11.6.3) npm computes a peer that only an
    // optional peer edge reaches as extraneous ("only optional peer dependencies should stay extraneous")
    const leftover = arboristAtLeast('9.1.7') ? ['node_modules/x: the lock marks it optional and peer, npm computes extraneous'] : [];
    expect(await npmLockProblems(peers(true))).toEqual(leftover);
    expect(await npmLockProblems(peers(1))).toEqual(leftover);
  });

  it('a lock that makes npm ci re-resolve a dependency is reported: npm then keeps the optional flag of the copy it moves to', async () => {
    // r's peer x resolves to r's own nested copy (PEER LOCAL), so `npm ci` resolves it again, keeps the outer copy the lock
    // marks optional and prunes the nested one: npm 10.9.9 then removed the project when x failed. The pure rules see
    // only the nested copy, which they count as required, and pass the lock.
    const dir = npmProject(
      { dependencies: { r: '1.0.0' } },
      {
        'node_modules/r': entry('r', '1.0.0', { peerDependencies: { x: '1.0.0' } }),
        'node_modules/r/node_modules/x': entry('x', '1.0.0'),
        'node_modules/x': entry('x', '1.0.0', { optional: true, os: ['win32'] }),
      },
    );
    expect(lockfileProblems(JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8')))).toEqual([]);
    expect(await npmLockProblems(dir)).toEqual([
      'node_modules/r/node_modules/x: the lock marks it with no flag, npm computes peer',
      'node_modules/x: the lock marks it optional, npm computes extraneous',
      'node_modules/r → x@1.0.0: PEER LOCAL: npm ci would resolve it again, outside the lock',
    ]);
  });

  it('a dependency npm would not take from the lock is reported, with where npm takes it from', async () => {
    const url = 'http://127.0.0.1:47311/x/evil-url.tgz';
    const via = (spec: string) =>
      npmProject({ dependencies: { a: '1.0.0' } }, { 'node_modules/a': entry('a', '1.0.0', { dependencies: { evil: spec } }), 'node_modules/evil': entry('evil', '1.0.0') });
    expect(await npmLockProblems(via(url))).toEqual([`node_modules/a → evil@${url}: INVALID: npm ci would resolve it again, outside the lock`]);
    // a registry range the locked copy does not satisfy: npm fetches another version, which the lock does not pin
    expect(await npmLockProblems(via('^2.0.0'))).toEqual(['node_modules/a → evil@^2.0.0: INVALID: npm ci would resolve it again, outside the lock']);
    // package.json against the lock's root entry
    const rooted = project(
      { name: 'p', version: '1.0.0', dependencies: { evil: url } },
      {
        name: 'p',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: { '': { name: 'p', version: '1.0.0', dependencies: { evil: '1.0.0' } }, 'node_modules/evil': entry('evil', '1.0.0') },
      },
    );
    expect(await npmLockProblems(rooted)).toEqual([`package.json → evil@${url}: INVALID: npm ci would resolve it again, outside the lock`]);
    // missing from the lock; a missing optional dependency is not reported
    expect(await npmLockProblems(npmProject({ dependencies: { a: '1.0.0' } }, { 'node_modules/a': entry('a', '1.0.0', { dependencies: { b: '1.0.0' } }) }))).toEqual([
      'node_modules/a → b@1.0.0: MISSING: npm ci would resolve it again, outside the lock',
    ]);
    expect(await npmLockProblems(npmProject({ dependencies: { a: '1.0.0' } }, { 'node_modules/a': entry('a', '1.0.0', { optionalDependencies: { b: '1.0.0' } }) }))).toEqual([]);
    // a bundle and a shrinkwrap: npm takes those from the package's tarball (the pure rules report the package itself)
    expect(await npmLockProblems(npmProject({ dependencies: { a: '1.0.0' } }, { 'node_modules/a': entry('a', '1.0.0', { dependencies: { b: '1.0.0' }, bundleDependencies: ['b'] }) }))).toEqual([
      "node_modules/a → b@1.0.0: MISSING: npm takes it from the bundle in node_modules/a's tarball, not from the lock",
    ]);
    // npm 12 (arborist 10) ignores a package's own npm-shrinkwrap.json: for it, the lock's missing entry is resolved again
    expect(await npmLockProblems(npmProject({ dependencies: { a: '1.0.0' } }, { 'node_modules/a': entry('a', '1.0.0', { dependencies: { b: '1.0.0' }, hasShrinkwrap: true }) }))).toEqual([
      `node_modules/a → b@1.0.0: MISSING: ${arboristAtLeast('10.0.0') ? 'npm ci would resolve it again, outside the lock' : "npm takes it from a package's own npm-shrinkwrap.json, not from the lock"}`,
    ]);
  });

  // Graphify review of pull request 7 (46cbd1e, R14-4) read `bundleDependencies: true` in a lock entry as reaching
  // npmLockProblems raw, where `new Set(true)` would throw and replace the per-edge findings with the generic "cannot
  // judge the lock". npm's arborist normalises the entry when it builds the node (npm 9 to 12: read-package-json-fast or
  // @npmcli/package-json): true becomes the names of the package's dependencies, as in a package.json.
  it('a lock entry with bundleDependencies: true is read as npm reads it, every dependency bundled, and the other edges are still judged', async () => {
    const dir = npmProject(
      { dependencies: { a: '1.0.0', z: '1.0.0' } },
      {
        'node_modules/a': entry('a', '1.0.0', { dependencies: { b: '1.0.0' }, bundleDependencies: true }),
        'node_modules/z': entry('z', '1.0.0', { dependencies: { evil: '^2.0.0' } }),
        'node_modules/evil': entry('evil', '1.0.0'),
      },
    );
    const lockfile = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
    expect(lockfileProblems(lockfile)).toEqual(["node_modules/a: bundleDependencies: npm unpacks a bundle from this package's tarball, but no BUNDLES record for a@1.0.0"]);
    type Tree = { children: Map<string, { package: { bundleDependencies?: unknown } }> };
    const Arborist = loadNpm(dir).Arborist as new (o: { path: string }) => { loadVirtual(): Promise<Tree> };
    const tree = await new Arborist({ path: dir }).loadVirtual();
    expect(tree.children.get('a')?.package.bundleDependencies).toEqual(['b']);
    expect(await npmLockProblems(dir)).toEqual([
      "node_modules/a → b@1.0.0: MISSING: npm takes it from the bundle in node_modules/a's tarball, not from the lock",
      'node_modules/z → evil@^2.0.0: INVALID: npm ci would resolve it again, outside the lock',
    ]);
  });

  it('a peer conflict npm overrode when it wrote the lock is reported, with the way out', async () => {
    // npm 10.9.9 `npm install --package-lock-only`, default settings, wrote this lock itself (`npm warn ERESOLVE
    // overriding peer dependency`, exit 0): y's peer p@^1 against the root's p@^2. `npm ci` then fetches p's packument again
    const deps = { dependencies: { a: '^1.0.0', p: '^2.0.0' } };
    const packages = {
      'node_modules/a': entry('a', '1.0.0', { dependencies: { p: '^2.0.0', y: '^1.0.0' } }),
      'node_modules/p': entry('p', '2.0.0'),
      'node_modules/y': entry('y', '1.0.0', { peerDependencies: { p: '^1.0.0' } }),
    };
    const lockfile = { name: 'p', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'p', version: '1.0.0', ...deps }, ...packages } };
    expect(lockfileProblems(lockfile)).toEqual([]);
    expect(await npmLockProblems(project({ name: 'p', version: '1.0.0', ...deps }, lockfile))).toEqual([
      'node_modules/y → p@^1.0.0: INVALID: npm ci would resolve it again, outside the lock: npm writes this when it overrides a peer conflict (npm warn ERESOLVE overriding peer dependency); settle the conflict in package.json (an `overrides` entry, or versions that satisfy the peer) and write the lock again',
    ]);
    // the way out the message names: an override that settles the conflict (npm 10.9.9 then wrote the same tree, with no warning)
    expect(await npmLockProblems(project({ name: 'p', version: '1.0.0', ...deps, overrides: { y: { p: '$p' } } }, lockfile))).toEqual([]);
    // the hint is for a peer only: a regular dependency the locked copy does not satisfy keeps the plain message
    const regular = { ...packages, 'node_modules/y': entry('y', '1.0.0', { dependencies: { p: '^1.0.0' } }) };
    expect(await npmLockProblems(npmProject(deps, regular))).toEqual(['node_modules/y → p@^1.0.0: INVALID: npm ci would resolve it again, outside the lock']);
  });

  it('a lock npm cannot load fails the check', async () => {
    expect(await npmLockProblems(npmProject({ dependencies: { a: '1.0.0' } }, { 'node_modules/a': entry('a', '1.0.0', { dependencies: { b: 1 } }) }))).toEqual([
      'npm cannot load the lock: must provide string spec',
    ]);
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-deps-'));
    tmpDirs.push(empty);
    fs.writeFileSync(path.join(empty, 'package.json'), '{"name":"p","version":"1.0.0"}');
    expect(await npmLockProblems(empty)).toEqual([expect.stringMatching(/^npm cannot load the lock: /)]);
  });
});

// The gate before the install. `--check-lock` is the check without the docs/DEPENDENCIES.md comparison: scripts/setup.sh
// runs it before `npm ci`, as CI runs the full check there, so no install script of a lock that breaks a rule runs.
/** A scratch copy of the gate with the repository's package.json, lock, document and setup script, changed by `change`. */
const gateCopy = (change: (dir: string) => void = () => {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-gate-'));
  tmpDirs.push(dir);
  for (const file of ['package.json', 'package-lock.json', '.npmrc', 'docs/DEPENDENCIES.md', 'scripts/deps-report.mjs', 'scripts/lib/deps-checks.mjs', 'scripts/setup.sh']) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
  }
  change(dir);
  return dir;
};
const editLock = (edit: (packages: Record<string, Record<string, unknown>>) => void) => (dir: string) => {
  const file = path.join(dir, 'package-lock.json');
  const lockfile = JSON.parse(fs.readFileSync(file, 'utf8'));
  edit(lockfile.packages);
  fs.writeFileSync(file, JSON.stringify(lockfile, null, 2));
};
/** The document as it is after a change of the lock that `--write` did not follow: its generated part differs. */
const staleDocument = (dir: string) => {
  const file = path.join(dir, 'docs', 'DEPENDENCIES.md');
  const text = fs.readFileSync(file, 'utf8');
  expect(text).toContain('\n### Direct dependencies\n');
  fs.writeFileSync(file, text.replace('\n### Direct dependencies\n', '\n### Direct dependencies, before the last change\n'));
};
const gate = (dir: string, mode: string) => {
  const r = spawnSync(process.execPath, ['scripts/deps-report.mjs', mode], { cwd: dir, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr };
};

describe('the gate before npm ci: the lock-only check and scripts/setup.sh', () => {
  it('--check-lock is the check without the document: a stale docs/DEPENDENCIES.md fails --check and passes --check-lock', () => {
    const fresh = gate(gateCopy(), '--check');
    expect(fresh.status).toBe(0);
    expect(fresh.stdout).toContain('docs/DEPENDENCIES.md up to date');
    const stale = gateCopy(staleDocument);
    const full = gate(stale, '--check');
    expect(full.status).toBe(1);
    expect(full.stderr).toContain('docs/DEPENDENCIES.md is out of date');
    const lockOnly = gate(stale, '--check-lock');
    expect(lockOnly.status).toBe(0);
    expect(lockOnly.stdout).toMatch(/^dependencies: \d+ lock entries pass: /);
    // the message claims only what ran
    expect(lockOnly.stdout).not.toContain('up to date');
  });

  it("--check-lock fails on what --check fails on: a licence, a lock rule, npm's own view, an npm-shrinkwrap.json next to the lock, a setting in .npmrc", () => {
    const shrinkwrap = (dir: string) => fs.copyFileSync(path.join(dir, 'package-lock.json'), path.join(dir, 'npm-shrinkwrap.json'));
    const cases: [mode: string, change: (dir: string) => void, line: string][] = [
      ['--check-lock', editLock((p) => void (p['node_modules/zod'].license = 'GPL-3.0-only')), 'licences outside the allow-list:\n  zod (GPL-3.0-only)'],
      ['--check-lock', editLock((p) => void (p['node_modules/zod'].scripts = { postinstall: 'node x.js' })), 'node_modules/zod: scripts: not a field npm 10 or 11 writes'],
      ['--check-lock', editLock((p) => void (p['node_modules/zod'].dev = true)), 'node_modules/zod: the lock marks it dev, npm computes no flag'],
      // npm installs from an npm-shrinkwrap.json in place of the lock the gate read
      ['--check-lock', shrinkwrap, 'npm-shrinkwrap.json: npm installs from it in place of package-lock.json'],
      ['--check', shrinkwrap, 'npm-shrinkwrap.json: npm installs from it in place of package-lock.json'],
      // npm applies the project .npmrc to npm ci: a registry there moves every download off registry.npmjs.org
      ['--check-lock', (dir) => fs.appendFileSync(path.join(dir, '.npmrc'), 'registry=http://127.0.0.1:9/\n'), '.npmrc: "registry=http://127.0.0.1:9/": not a reviewed setting'],
    ];
    for (const [mode, change, line] of cases) {
      const r = gate(gateCopy(change), mode);
      expect(r.stderr, line).toContain(line);
      expect({ status: r.status, stdout: r.stdout }, line).toEqual({ status: 1, stdout: 'dependency check FAILED' });
    }
  });

  it('an input the gate cannot read fails the check with one line, not a stack trace', () => {
    const write = (file: string, text: string) => (dir: string) => fs.writeFileSync(path.join(dir, file), text);
    const lockText = fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8');
    const cannot = (file: string) => `dependency gate: cannot read ${file}: `;
    const cases: [what: string, change: (dir: string) => void, line: string][] = [
      ['empty lock', write('package-lock.json', ''), cannot('package-lock.json')],
      ['lock with a byte order mark', write('package-lock.json', `\uFEFF${lockText}`), cannot('package-lock.json')],
      ['lock with trailing text', write('package-lock.json', `${lockText}x`), cannot('package-lock.json')],
      ['lock that is an array', write('package-lock.json', '[]'), `${cannot('package-lock.json')}not a JSON object`],
      ['lock that is null', write('package-lock.json', 'null'), `${cannot('package-lock.json')}not a JSON object`],
      ['lock without packages', write('package-lock.json', '{"lockfileVersion":3}'), `${cannot('package-lock.json')}no "packages" object`],
      ['lockfileVersion 1', write('package-lock.json', '{"lockfileVersion":1,"dependencies":{}}'), `${cannot('package-lock.json')}no "packages" object`],
      ['package.json that is not JSON', write('package.json', '{'), cannot('package.json')],
      ['package.json that is null', write('package.json', 'null'), `${cannot('package.json')}not a JSON object`],
      ['no package.json', (dir) => fs.rmSync(path.join(dir, 'package.json')), cannot('package.json')],
      ['.npmrc that is a folder', (dir) => (fs.rmSync(path.join(dir, '.npmrc')), fs.mkdirSync(path.join(dir, '.npmrc'))), cannot('.npmrc')],
      // an entry that is null is read as an empty entry, and the rules report it
      ['null lock entry', editLock((p) => void ((p as Record<string, unknown>)['node_modules/zod'] = null)), 'node_modules/zod: version undefined is not an exact semver version'],
    ];
    for (const [what, change, line] of cases) {
      const r = gate(gateCopy(change), '--check-lock');
      expect(r.stderr, what).toContain(line);
      expect(r.stderr, what).not.toMatch(/^\s+at /m);
      expect({ status: r.status, stdout: r.stdout }, what).toEqual({ status: 1, stdout: 'dependency check FAILED' });
    }
  });

  it('a mistyped mode is an error, not a check that passed', () => {
    const r = gate(gateCopy(), '--check-lok');
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('unknown option --check-lok');
  });

  it('scripts/setup.sh runs the gate with plain node before npm ci and stops when it fails: no install script of a lock that breaks a rule runs', () => {
    const script = fs.readFileSync(path.join(ROOT, 'scripts', 'setup.sh'), 'utf8');
    const gateAt = script.search(/^node scripts\/deps-report\.mjs --check-lock\b/m);
    expect(gateAt).toBeGreaterThan(0);
    expect(gateAt).toBeLessThan(script.search(/^npm ci\b/m));
    // never through `npm run`, which applies the project .npmrc to the gate (tested below)
    expect(script).not.toMatch(/\bnpm\s+run\b[^\n]*\bdeps:report\b/);
    // setup.sh in a scratch copy, with stubs first on PATH: `npm` records each call and does nothing (so a gate run
    // through it would pass unseen), `npx` does nothing, `ffmpeg` has what setup.sh asks for; the gate is the real one
    const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
    const filters = /for f in ([a-z0-9 ]+); do/.exec(script)?.[1].split(' ') ?? ['subtitles', 'flite', 'rubberband', 'xfade', 'ebur128', 'blackdetect', 'signalstats', 'atempo'];
    const setup = (change: (dir: string) => void = () => {}) => {
      const dir = gateCopy(change);
      const bin = path.join(dir, 'stub-bin');
      const calls = path.join(dir, 'npm-calls.log');
      fs.mkdirSync(bin);
      const stub = (name: string, lines: string[]) => fs.writeFileSync(path.join(bin, name), ['#!/usr/bin/env bash', ...lines, ''].join('\n'), { mode: 0o755 });
      stub('npm', [`echo "$*" >> ${quote(calls)}`, 'exit 0']);
      stub('npx', ['exit 0']);
      stub('ffmpeg', [
        'case "$*" in',
        `  *-filters*) for f in ${filters.join(' ')}; do echo " T.. $f              V->V       stub"; done ;;`,
        '  *encoder*) echo " V....D libx264              stub" ;;',
        '  *) echo "ffmpeg version 6.1.1-stub" ;;',
        'esac',
      ]);
      const r = spawnSync('bash', ['scripts/setup.sh'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [] };
    };
    const installs = (calls: string[]) => calls.filter((call) => /^(ci|install|i)\b/.test(call));
    // the repository's lock: the gate, then the install; a stale document does not stop a session
    for (const change of [() => {}, staleDocument]) {
      const ok = setup(change);
      expect(ok.status, ok.stderr).toBe(0);
      expect(ok.stdout).toContain('· dependency gate ok\n');
      expect(ok.calls[0]).toMatch(/^ci\b/);
      expect(installs(ok.calls)).toHaveLength(1);
      expect(ok.calls.filter((call) => call.includes('deps:report'))).toEqual([]);
    }
    // a package with an install script that is not on the allow-list, from outside the registry (the reviewers' case)
    const marker = { version: '1.0.0', resolved: 'file:marker-pkg-1.0.0.tgz', integrity: SHA512, hasInstallScript: true };
    const bad = setup(editLock((p) => void (p['node_modules/marker-pkg'] = marker)));
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('node_modules/marker-pkg: marker-pkg has an install script and is not on the install-script allow-list');
    expect(bad.stderr).toContain('dependency gate failed (node scripts/deps-report.mjs --check-lock): not running npm ci');
    expect(bad.calls).toEqual([]);
    // npm would install from an npm-shrinkwrap.json, which the gate did not read
    const shrinkwrapped = setup((dir) => fs.copyFileSync(path.join(dir, 'package-lock.json'), path.join(dir, 'npm-shrinkwrap.json')));
    expect(shrinkwrapped.status).toBe(1);
    expect(installs(shrinkwrapped.calls)).toEqual([]);
    // a setting in .npmrc that npm would apply to npm ci
    const npmrc = setup((dir) => fs.appendFileSync(path.join(dir, '.npmrc'), 'registry=http://127.0.0.1:9/\n'));
    expect(npmrc.status).toBe(1);
    expect(npmrc.stderr).toContain('.npmrc: "registry=http://127.0.0.1:9/": not a reviewed setting');
    expect(installs(npmrc.calls)).toEqual([]);
    // setup.sh reads package.json before the gate (engines.node): as JSON, never with require, which ran a
    // package.json/index.js, or a package.json.js next to a package.json folder, as code before the gate failed
    for (const file of ['package.json/index.js', 'package.json.js']) {
      let dir = '';
      const asCode = setup((d) => {
        dir = d;
        const pkg = fs.readFileSync(path.join(d, 'package.json'), 'utf8');
        fs.rmSync(path.join(d, 'package.json'));
        fs.mkdirSync(path.join(d, 'package.json'));
        fs.writeFileSync(path.join(d, file), `require('fs').writeFileSync(${JSON.stringify(path.join(d, 'code-ran'))}, '');\nmodule.exports = ${pkg};\n`);
      });
      expect(asCode.status, file).toBe(1);
      expect(fs.existsSync(path.join(dir, 'code-ran')), `${file} ran as code`).toBe(false);
      expect(installs(asCode.calls), file).toEqual([]);
    }
  });

  it('the gate runs with plain node: through `npm run`, the script-shell of the project .npmrc replaced the gate and passed', () => {
    const shell = ['/bin/true', '/usr/bin/true'].find((file) => fs.existsSync(file));
    expect(shell).toBeDefined();
    const dir = gateCopy((d) => fs.appendFileSync(path.join(d, '.npmrc'), `script-shell=${shell}\n`));
    // nothing from an npm that may run these tests (npm_config_*, npm_execpath): only the copy's .npmrc speaks
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key))), npm_config_update_notifier: 'false' };
    // the npm behaviour this relies on: `npm run` ran the script shell in place of the gate, which printed nothing and passed
    const viaNpm = spawnSync(process.execPath, [npmCliPath(), 'run', '-s', 'deps:report', '--', '--check-lock'], { cwd: dir, encoding: 'utf8', env });
    expect({ status: viaNpm.status, stdout: viaNpm.stdout }).toEqual({ status: 0, stdout: '' });
    // plain node reads no .npmrc: the gate runs, and reports the line
    const direct = spawnSync(process.execPath, ['scripts/deps-report.mjs', '--check-lock'], { cwd: dir, encoding: 'utf8', env });
    expect(direct.stderr).toContain(`.npmrc: ${JSON.stringify(`script-shell=${shell}`)}: not a reviewed setting`);
    expect({ status: direct.status, stdout: direct.stdout.trim() }).toEqual({ status: 1, stdout: 'dependency check FAILED' });
    // a gate that plain node starts from inside `npm run` (as `npm run verify` starts Q1) still gets the .npmrc's
    // node-options: the preload made it exit 0 with no output, so the docs send a changed .npmrc to the direct form
    const started = gateCopy((d) => {
      fs.appendFileSync(path.join(d, '.npmrc'), 'node-options=--require=./preload.cjs\n');
      fs.writeFileSync(path.join(d, 'preload.cjs'), "if (process.argv[1]?.endsWith('deps-report.mjs')) process.exit(0);\n");
      const pkg = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
      pkg.scripts.q1 = `node -e "process.exit(require('node:child_process').spawnSync(process.execPath, ['scripts/deps-report.mjs', '--check-lock'], { stdio: 'inherit' }).status)"`;
      fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify(pkg, null, 2));
    });
    const inside = spawnSync(process.execPath, [npmCliPath(), 'run', '-s', 'q1'], { cwd: started, encoding: 'utf8', env });
    expect({ status: inside.status, stdout: inside.stdout }).toEqual({ status: 0, stdout: '' });
    const alone = spawnSync(process.execPath, ['scripts/deps-report.mjs', '--check-lock'], { cwd: started, encoding: 'utf8', env });
    expect(alone.stderr).toContain('.npmrc: "node-options=--require=./preload.cjs": not a reviewed setting');
    expect(alone.status).toBe(1);
    expect(fs.readFileSync(path.join(ROOT, 'docs', 'DEPENDENCIES.md'), 'utf8')).toMatch(/`npm run verify` itself, and its `node-options`\s+reach Q1/);
  });
});
