// The dependency gate behind `npm run deps:report -- --check` (scripts/lib/deps-checks.mjs): SPDX licence expressions
// against the allow-list, and the package-lock.json rules for sources, integrity and install scripts.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ALLOWED, INSTALL_SCRIPTS, NPM_REGISTRY, licenceAllowed, lockfileProblems, parseSpdx, registryTarball } from '../scripts/lib/deps-checks.mjs';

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

  it('local packages fail: the link points outside the registry and its target has no integrity or resolved', () => {
    const p = lockfileProblems(lock({ 'node_modules/local': { resolved: 'packages/local', link: true }, 'packages/local': { version: '1.0.0', license: 'MIT' } }));
    expect(p).toEqual([`node_modules/local: resolved outside ${NPM_REGISTRY} (packages/local)`, 'packages/local: integrity is not sha512 (missing)', 'packages/local: no resolved URL']);
  });

  it('an install script needs its package on the allow-list, by the real package name', () => {
    expect([...INSTALL_SCRIPTS].sort()).toEqual(['esbuild', 'fsevents', 'onnxruntime-node', 'protobufjs']);
    expect(lockfileProblems(lock({ 'node_modules/left-pad': entry('left-pad', '1.3.0', { hasInstallScript: true }) }))).toEqual([
      'node_modules/left-pad: left-pad has an install script and is not on the install-script allow-list',
    ]);
    expect(lockfileProblems(lock({ 'node_modules/left-pad': entry('left-pad', '1.3.0', { hasInstallScript: false }) }))).toEqual([]);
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
