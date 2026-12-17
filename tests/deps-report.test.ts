// The dependency gate behind `npm run deps:report -- --check` (scripts/lib/deps-checks.mjs): SPDX licence expressions
// against the allow-list, and the package-lock.json rules for sources, integrity and install scripts.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ALLOWED, BUNDLES, INSTALL_SCRIPTS, NPM_REGISTRY, licenceAllowed, lockfileProblems, parseSpdx, registryTarball } from '../scripts/lib/deps-checks.mjs';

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

  it('bundled dependencies that npm writes without resolved or integrity pass when their bundle is reviewed', () => {
    expect(lockfileProblems(bundling(), INSTALL_SCRIPTS, FSEVENTS)).toEqual([]);
  });

  it('an unreviewed bundle fails: the lock bundles nothing today, so BUNDLES is empty', () => {
    expect(BUNDLES.size).toBe(0);
    const keys = ['node_modules/fsevents/node_modules/node-pre-gyp', 'node_modules/fsevents/node_modules/rc', 'node_modules/fsevents/node_modules/rc/node_modules/minimist'];
    expect(lockfileProblems(bundling())).toEqual(keys.flatMap((k) => unrecorded(k, 'no BUNDLES record for fsevents@1.2.4')));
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
    expect(lockfileProblems(withBundler({ bundleDependencies: ['other'] }), INSTALL_SCRIPTS, FSEVENTS)).toEqual(
      keys.flatMap((k) => unrecorded(k, 'fsevents@1.2.4 declares other bundleDependencies than its BUNDLES record')),
    );
    expect(lockfileProblems(withBundler({ bundleDependencies: true }), INSTALL_SCRIPTS, FSEVENTS)).toHaveLength(9);
    // npm bundles a package only when the array includes its name, so a nested array bundles nothing: npm 10.9.9 then
    // fetched all 66 bundled packages of the real fsevents@1.2.4 from the registry and installed those copies
    // (and the bundler's own entry is reported for a shape npm never writes)
    const notNames = 'node_modules/fsevents: bundleDependencies is neither true nor an array of package names';
    expect(lockfileProblems(withBundler({ bundleDependencies: [['node-pre-gyp']] }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      notNames,
      ...keys.flatMap((k) => unrecorded(k, 'fsevents@1.2.4 declares other bundleDependencies than its BUNDLES record')),
    ]);
    expect(lockfileProblems(withBundler({ bundleDependencies: ['node-pre-gyp', 7] }), INSTALL_SCRIPTS, FSEVENTS)).toHaveLength(10);
    // a name listed twice bundles the same
    expect(lockfileProblems(withBundler({ bundleDependencies: ['node-pre-gyp', 'node-pre-gyp'] }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([]);
    // another tarball under the same name and version brings other bundled code
    const other = `sha512-${'B'.repeat(86)}==`;
    expect(lockfileProblems(withBundler({ integrity: other }), INSTALL_SCRIPTS, FSEVENTS)).toEqual(keys.flatMap((k) => unrecorded(k, 'fsevents@1.2.4 has another integrity than its BUNDLES record')));
  });

  it('a bundled entry is still checked: a bundler is needed, and whatever it carries must follow the rules', () => {
    // bundled by the root project: npm installs those from the registry like any other dependency
    expect(lockfileProblems(bundling({ 'node_modules/x': { version: '1.0.0', inBundle: true } }), INSTALL_SCRIPTS, FSEVENTS)).toEqual([
      'node_modules/x: integrity is not sha512 (missing)',
      'node_modules/x: no resolved URL',
    ]);
    // its parent bundles nothing, or is not in the lock
    expect(lockfileProblems(bundling({ 'node_modules/zod': entry('zod', '4.6.7'), 'node_modules/zod/node_modules/x': { version: '1.0.0', inBundle: true } }), INSTALL_SCRIPTS, FSEVENTS)).toHaveLength(
      2,
    );
    expect(lockfileProblems(lock({ 'node_modules/ghost/node_modules/x': { version: '1.0.0', inBundle: true } }))).toHaveLength(2);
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

  it('CI runs the check before npm ci, so a lock that breaks a rule fails before any install script runs', () => {
    // the script needs nothing that npm installs
    const imports = [...fs.readFileSync(path.join(ROOT, 'scripts', 'deps-report.mjs'), 'utf8').matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports.every((m) => m.startsWith('node:') || m.startsWith('./lib/'))).toBe(true);
    const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const job = ci.slice(ci.indexOf('\n  static-and-unit:'), ci.indexOf('\n  integration-render:'));
    expect(job.indexOf('deps:report -- --check')).toBeGreaterThan(0);
    expect(job.indexOf('deps:report -- --check')).toBeLessThan(job.indexOf('run: npm ci'));
  });
});
