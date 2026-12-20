// The registry signature gate (scripts/audit-signatures.mjs, scripts/lib/audit-signatures.mjs; docs/DEPENDENCIES.md):
// which first-pass results lead to the pinned npm's second pass, the pin and its integrity check, the second pass's
// verdict, and the whole run with every effect faked, so nothing here needs the network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  FORCE_ENV,
  PINNED_NPM,
  PREFIX,
  SIMULATED_FIRST_PASS,
  auditCounts,
  auditSignatures,
  fallbackDecision,
  forceFallback,
  integrityMatches,
  integrityOf,
  isOwnLine,
  npmErrorLines,
  parseVerdict,
  pinProblems,
  pinnedNpmArgs,
  secondPassVerdict,
  type AuditIo,
  type RunResult,
} from '../scripts/lib/audit-signatures.mjs';
import { signatureAuditStatus } from '../scripts/lib/verify-steps.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const LOG = 'npm error A complete log of this run can be found in: /work/.npm/_logs/2026-12-20T14_30_45_603Z-debug-0.log';
/** npm 10.9.9 `npm audit signatures` in CI job static-and-unit on 2026-12-20 (captured; log path rewritten). */
const CI_FAILURE = ['npm error code EMISSINGSIGNATUREKEY', 'npm error tar@8.1.2 has attestations but no corresponding public key(s) can be found', LOG, ''].join('\n');
/** npm 10.9.9 in the same container, a pass (captured). */
const NPM10_PASS = 'audited 112 packages in 5s\n\n112 packages have verified registry signatures\n\n37 packages have verified attestations\n\n';
/** npm 11.21.3 on the same tree (captured): a warning for the project .npmrc and one more line after the counts. */
const NPM11_PASS = [
  'npm warn Unknown project config "onnxruntime-node-install-cuda". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.',
  'audited 112 packages in 8s',
  '',
  '112 packages have verified registry signatures',
  '',
  '37 packages have verified attestations',
  '(use --json --include-attestations to view attestation details)',
  '',
].join('\n');
/** The report npm writes for a package without a registry signature (npm 10 and 11, verify-signatures.js). */
const MISSING = [
  'audited 112 packages in 5s',
  '',
  '111 packages have verified registry signatures',
  '',
  '1 package has a missing registry signature but the registry is providing signing keys:',
  '',
  'left-pad@1.3.0 (https://registry.npmjs.org/)',
  '',
].join('\n');
/** The report for an invalid registry signature (EINTEGRITYSIGNATURE goes into the report, not into an npm error). */
const INVALID = [
  'audited 112 packages in 5s',
  '',
  '111 packages have verified registry signatures',
  '',
  '1 package has an invalid registry signature:',
  '',
  'left-pad@1.3.0 (https://registry.npmjs.org/)',
  '',
  'Someone might have tampered with this package since it was published on the registry!',
  '',
].join('\n');

describe('which first pass leads to a second pass', () => {
  it('the CI failure of npm/cli#10300: exactly EMISSINGSIGNATUREKEY with the attestation message, naming the package', () => {
    expect(fallbackDecision(1, CI_FAILURE)).toEqual({ retry: true, packages: ['tar@8.1.2'] });
    // npm before 9 wrote `npm ERR!`; colour codes and Windows line ends change nothing; a scoped package is named whole
    expect(fallbackDecision(1, CI_FAILURE.replaceAll('npm error', 'npm ERR!'))).toEqual({ retry: true, packages: ['tar@8.1.2'] });
    expect(fallbackDecision(1, CI_FAILURE.replaceAll('\n', '\r\n'))).toEqual({ retry: true, packages: ['tar@8.1.2'] });
    expect(fallbackDecision(1, CI_FAILURE.replaceAll('npm error', '\x1b[31mnpm\x1b[39m \x1b[31merror\x1b[39m'))).toEqual({ retry: true, packages: ['tar@8.1.2'] });
    const scoped = 'npm error code EMISSINGSIGNATUREKEY\nnpm error @sigstore/core@3.1.0-rc.1 has attestations but no corresponding public key(s) can be found\n';
    expect(fallbackDecision(1, scoped)).toEqual({ retry: true, packages: ['@sigstore/core@3.1.0-rc.1'] });
    // an unscoped package whose name starts with "code" is the package of the message, not a second error code
    for (const name of ['code-frame@1.0.0', 'code.js@2.0.0', 'codegen@0.1.0']) {
      const out = `npm error code EMISSINGSIGNATUREKEY\nnpm error ${name} has attestations but no corresponding public key(s) can be found\n`;
      expect(fallbackDecision(1, out), name).toEqual({ retry: true, packages: [name] });
    }
    // npm's warnings and blank error lines are not errors
    expect(fallbackDecision(1, `npm warn config something\nnpm error\n${CI_FAILURE}`)).toEqual({ retry: true, packages: ['tar@8.1.2'] });
    // the simulated input of a forced run is the same failure
    expect(fallbackDecision(1, SIMULATED_FIRST_PASS)).toEqual({ retry: true, packages: ['tar@8.1.2'] });
  });

  it('a pass, an invalid or missing signature, an invalid attestation and an unreachable registry keep the first verdict', () => {
    const cases: [number | null, string][] = [
      [0, NPM10_PASS],
      [null, CI_FAILURE], // ended before an exit code
      [1, MISSING],
      [1, INVALID],
      [1, INVALID.replace('an invalid registry signature', 'an invalid attestation')], // EATTESTATIONVERIFY
      [1, `npm error code EINTEGRITYSIGNATURE\nnpm error left-pad@1.3.0 has an invalid registry signature\n${LOG}`],
      [1, `npm error code EATTESTATIONVERIFY\nnpm error left-pad@1.3.0 failed to verify attestation\n${LOG}`],
      [1, `npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/-/npm/v1/keys failed\n${LOG}`],
      [1, `npm error code E502\nnpm error 502 Bad Gateway - GET https://registry.npmjs.org/-/npm/v1/keys\n${LOG}`],
      [1, `npm error code EEXPIREDSIGNATUREKEY\nnpm error left-pad@1.3.0 has a registry signature with keyid: SHA256:x but the corresponding public key has expired\n${LOG}`],
      [1, 'npm error found no dependencies to audit that were installed from a supported registry\n'],
      [1, ''],
    ];
    for (const [code, out] of cases) expect(fallbackDecision(code, out).retry, `${code}: ${out.slice(0, 80)}`).toBe(false);
  });

  it('EMISSINGSIGNATUREKEY for anything but the stale attestation response, or with another error, is not retried', () => {
    const cases = [
      // a registry signature whose key the registry does not serve: not the npm/cli#10300 symptom
      'npm error code EMISSINGSIGNATUREKEY\nnpm error left-pad@1.3.0 has a registry signature with keyid: SHA256:x but no corresponding public key can be found',
      // a keyed attestation whose key is missing: npm 11 throws this too
      'npm error code EMISSINGSIGNATUREKEY\nnpm error tar@8.1.2 has attestations with keyid: SHA256:x but no corresponding public key can be found',
      // the code without the message, or the message without the code
      'npm error code EMISSINGSIGNATUREKEY\n',
      'npm error tar@8.1.2 has attestations but no corresponding public key(s) can be found\n',
      // a second code, a second error line, a stack line, a report beside the error
      `npm error code EMISSINGSIGNATUREKEY\nnpm error code EINTEGRITYSIGNATURE\n${CI_FAILURE}`,
      `${CI_FAILURE}npm error left-pad@1.3.0 has an invalid registry signature\n`,
      `${CI_FAILURE}npm error     at RegistryFetcher.manifest (pacote/lib/registry.js:258:17)\n`,
      `${NPM10_PASS}${CI_FAILURE}`,
      `npm error errno 1\n${CI_FAILURE}`,
      // npm's lines start at the beginning of a line: an advisory or report that quotes them is not npm's error
      CI_FAILURE.split('\n')
        .map((l) => `  ${l}`)
        .join('\n'),
      // a name or version that is not a registry package
      'npm error code EMISSINGSIGNATUREKEY\nnpm error ../evil@1.0.0 has attestations but no corresponding public key(s) can be found',
      'npm error code EMISSINGSIGNATUREKEY\nnpm error tar@latest has attestations but no corresponding public key(s) can be found',
    ];
    for (const out of cases) expect(fallbackDecision(1, out), out).toMatchObject({ retry: false });
    expect(npmErrorLines(CI_FAILURE)).toEqual(['code EMISSINGSIGNATUREKEY', 'tar@8.1.2 has attestations but no corresponding public key(s) can be found', LOG.replace('npm error ', '')]);
  });
});

describe('the pinned npm', () => {
  it('is one exact npm 11 release, its registry tarball and one sha512 integrity value', () => {
    expect(pinProblems(PINNED_NPM)).toEqual([]);
    expect(PINNED_NPM.version).toMatch(/^11\.\d+\.\d+$/);
    // npm/pacote#454 shipped in npm 11.11.0: an older npm 11 still fails on a keyless-only response
    const [, minor] = PINNED_NPM.version.split('.').map(Number);
    expect(minor).toBeGreaterThanOrEqual(11);
    expect(Object.isFrozen(PINNED_NPM)).toBe(true);
  });

  it('a pin that is not one release, not the registry tarball or not one sha512 value is refused', () => {
    expect(pinProblems({ ...PINNED_NPM, version: '^11.21.3' })).toHaveLength(2); // and the tarball no longer matches it
    expect(pinProblems({ ...PINNED_NPM, version: 'latest', tarball: 'https://registry.npmjs.org/npm/-/npm-latest.tgz' })).toHaveLength(1);
    expect(pinProblems({ ...PINNED_NPM, tarball: 'https://mirror.example/npm/-/npm-11.21.3.tgz' })).toHaveLength(1);
    expect(pinProblems({ ...PINNED_NPM, tarball: 'http://registry.npmjs.org/npm/-/npm-11.21.3.tgz' })).toHaveLength(1);
    expect(pinProblems({ ...PINNED_NPM, integrity: 'sha1-bw5nv2aD4dxPcwVH8AYIX4F4Z6U=' })).toHaveLength(1);
    expect(pinProblems({ ...PINNED_NPM, integrity: `${PINNED_NPM.integrity} ${PINNED_NPM.integrity}` })).toHaveLength(1);
    expect(pinProblems({ ...PINNED_NPM, integrity: undefined })).toHaveLength(1);
    expect(pinProblems(null)).toHaveLength(3);
  });

  it('the integrity check compares the whole sha512 of the downloaded bytes; a malformed pin never matches', () => {
    const tarball = Buffer.from('not really a tarball');
    const integrity = integrityOf(tarball);
    expect(integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    expect(integrityMatches(tarball, integrity)).toBe(true);
    expect(integrityMatches(Buffer.from('not really a tarbal1'), integrity)).toBe(false);
    expect(integrityMatches(tarball, PINNED_NPM.integrity)).toBe(false);
    for (const bad of ['', integrity.replace('sha512-', 'sha256-'), integrity.slice(0, -4), `${integrity}\n`, undefined, null]) expect(integrityMatches(tarball, bad), String(bad)).toBe(false);
  });

  it('runs as `audit signatures` of the unpacked npm, with its own cache and no update check', () => {
    expect(pinnedNpmArgs('/tmp/x/unpacked/package', '/tmp/x/cache')).toEqual([
      path.join('/tmp/x/unpacked/package', 'bin', 'npm-cli.js'),
      'audit',
      'signatures',
      '--cache=/tmp/x/cache',
      '--update-notifier=false',
    ]);
  });
});

describe('the verdict of the second pass', () => {
  it('reads the counts npm 10 and npm 11 write, singular, plural and bold', () => {
    expect(auditCounts(NPM10_PASS)).toEqual({ audited: 112, signatures: 112, attestations: 37 });
    expect(auditCounts(NPM11_PASS)).toEqual({ audited: 112, signatures: 112, attestations: 37 });
    expect(auditCounts('audited 1 package in 0s\n\n1 package has a \x1b[1mverified\x1b[22m registry signature\n\n1 package has a verified attestation\n')).toEqual({
      audited: 1,
      signatures: 1,
      attestations: 1,
    });
    expect(auditCounts('audited 16 packages in 1s\n\n16 packages have verified registry signatures\n')).toEqual({ audited: 16, signatures: 16, attestations: 0 });
    expect(auditCounts(CI_FAILURE)).toBeNull();
  });

  it('passes only on exit 0 with a verified registry signature for every audited package', () => {
    expect(secondPassVerdict(0, NPM11_PASS, '11.21.3')).toEqual({
      pass: true,
      counts: { audited: 112, signatures: 112, attestations: 37 },
      reason: 'npm 11.21.3 re-verified every package: audited 112 packages, 112 verified registry signatures, 37 verified attestations',
    });
    expect(secondPassVerdict(1, MISSING, '11.21.3')).toMatchObject({
      pass: false,
      reason: 'npm 11.21.3 `npm audit signatures` failed (exit 1): 1 package has a missing registry signature but the registry is providing signing keys:',
    });
    expect(secondPassVerdict(1, INVALID, '11.21.3')).toMatchObject({ pass: false, reason: expect.stringContaining('1 package has an invalid registry signature') });
    expect(secondPassVerdict(1, CI_FAILURE, '11.21.3')).toMatchObject({ pass: false, reason: expect.stringContaining('EMISSINGSIGNATUREKEY: tar@8.1.2 has attestations') });
    expect(secondPassVerdict(1, `npm error code E502\nnpm error 502 Bad Gateway - GET https://registry.npmjs.org/-/npm/v1/keys\n${LOG}`, '11.21.3')).toMatchObject({
      pass: false,
      reason: 'npm 11.21.3 `npm audit signatures` failed (exit 1): E502: 502 Bad Gateway - GET https://registry.npmjs.org/-/npm/v1/keys',
    });
    expect(secondPassVerdict(null, NPM11_PASS, '11.21.3').pass).toBe(false);
    // exit 0 is not enough: the counts must show every package verified
    expect(secondPassVerdict(0, '', '11.21.3')).toMatchObject({ pass: false, reason: expect.stringContaining('without an "audited N packages" line') });
    expect(secondPassVerdict(0, 'audited 0 packages in 0s\n', '11.21.3').pass).toBe(false);
    expect(secondPassVerdict(0, NPM11_PASS.replace('112 packages have verified registry', '111 packages have verified registry'), '11.21.3')).toMatchObject({
      pass: false,
      reason: 'npm 11.21.3 verified 111 registry signatures for 112 audited packages: not every package was verified',
    });
  });
});

describe('the forced second pass', () => {
  it('is on only for 1, off when unset, empty or 0; any other value is an error', () => {
    expect(forceFallback({})).toBe(false);
    expect(forceFallback({ [FORCE_ENV]: '' })).toBe(false);
    expect(forceFallback({ [FORCE_ENV]: '0' })).toBe(false);
    expect(forceFallback({ [FORCE_ENV]: '1' })).toBe(true);
    for (const v of ['true', 'yes', ' 1', 'skip']) expect(() => forceFallback({ [FORCE_ENV]: v }), v).toThrow(FORCE_ENV);
  });
});

/** A fake run of the gate: each `run` call answers from the queue; every effect is recorded. */
function fakeIo({
  runs,
  tarball = Buffer.from('npm tarball'),
  manifest = { name: 'npm', version: PINNED_NPM.version },
  download,
  extract,
  removeDir,
}: Partial<{
  runs: RunResult[];
  tarball: Buffer;
  manifest: unknown;
  download: AuditIo['download'];
  extract: AuditIo['extract'];
  removeDir: AuditIo['removeDir'];
}>) {
  const calls: { run: [string, string[]][]; download: string[]; extract: string[]; removed: string[]; log: string[]; out: string[] } = {
    run: [],
    download: [],
    extract: [],
    removed: [],
    log: [],
    out: [],
  };
  const queue = [...(runs ?? [])];
  const io: AuditIo = {
    run: async (cmd, args) => {
      calls.run.push([cmd, args]);
      const r = queue.shift();
      if (!r) throw new Error(`unexpected run: ${cmd} ${args.join(' ')}`);
      calls.out.push(r.out); // the CLI echoes npm's output as it comes
      return r;
    },
    npmVersion: () => '10.9.9',
    download:
      download ??
      (async (url) => {
        calls.download.push(url);
        return tarball;
      }),
    extract:
      extract ??
      ((_, dir) => {
        calls.extract.push(dir);
        return path.join(dir, 'unpacked', 'package');
      }),
    readJson: () => manifest,
    tempDir: () => '/tmp/fae-audit-signatures-test',
    removeDir:
      removeDir ??
      ((dir) => {
        calls.removed.push(dir);
      }),
    log: (line) => {
      calls.log.push(line);
      // as the CLI writes them: on a line of their own, also after npm output without a final line break
      calls.out.push(`${calls.out.join('').endsWith('\n') || calls.out.length === 0 ? '' : '\n'}${line}\n`);
    },
  };
  return { io, calls };
}

/** A pin whose integrity is that of the fake tarball (the real one would need the download). */
const fakePin = (tarball = Buffer.from('npm tarball')) => ({ ...PINNED_NPM, integrity: integrityOf(tarball) });

describe('the gate, every effect faked', () => {
  it('a first pass that passes is the verdict: nothing else runs and nothing is written', async () => {
    const { io, calls } = fakeIo({ runs: [{ code: 0, out: NPM10_PASS }] });
    expect(await auditSignatures(io, { env: {} })).toBe(0);
    expect(calls.run).toEqual([['npm', ['audit', 'signatures']]]);
    expect([calls.download, calls.extract, calls.log]).toEqual([[], [], []]);
  });

  it('any other first-pass failure keeps its exit code, with a note and no second pass', async () => {
    for (const out of [MISSING, INVALID, `npm error code E502\nnpm error 502 Bad Gateway\n${LOG}`, `npm error code EINTEGRITYSIGNATURE\nnpm error x@1.0.0 bad\n${LOG}`]) {
      const { io, calls } = fakeIo({ runs: [{ code: 1, out }] });
      expect(await auditSignatures(io, { env: {} }), out).toBe(1);
      expect(calls.run, out).toHaveLength(1);
      expect(calls.download, out).toEqual([]);
      expect(calls.log, out).toEqual([expect.stringMatching(/^\[audit-signatures\] the first pass failed \(exit 1\) without the npm\/cli#10300 symptom .*there is no second pass$/)]);
    }
    const { io } = fakeIo({ runs: [{ code: 7, out: MISSING }] });
    expect(await auditSignatures(io, { env: {} })).toBe(7);
    const { io: ended } = fakeIo({ runs: [{ code: null, out: '' }] });
    expect(await auditSignatures(ended, { env: {} })).toBe(1);
  });

  it('EMISSINGSIGNATUREKEY: the pinned npm, checked and unpacked, runs with the current node and a fresh cache, and decides', async () => {
    const pin = fakePin();
    const { io, calls } = fakeIo({
      runs: [
        { code: 1, out: CI_FAILURE },
        { code: 0, out: NPM11_PASS },
      ],
    });
    expect(await auditSignatures(io, { env: {}, pin, execPath: '/node' })).toBe(0);
    expect(calls.download).toEqual([PINNED_NPM.tarball]);
    expect(calls.run[1]).toEqual(['/node', pinnedNpmArgs('/tmp/fae-audit-signatures-test/unpacked/package', '/tmp/fae-audit-signatures-test/cache')]);
    expect(calls.removed).toEqual(['/tmp/fae-audit-signatures-test']);
    const log = calls.log.join('\n');
    // the log says what failed, for which package, why, and what the pinned npm verified
    expect(log).toContain('first pass: `npm audit signatures` (npm 10.9.9) failed with EMISSINGSIGNATUREKEY for tar@8.1.2:');
    expect(log).toContain('known cause: npm/cli#10300');
    expect(log).toContain(`second pass: npm ${PINNED_NPM.version}, downloaded from ${PINNED_NPM.tarball} and checked against the committed integrity`);
    expect(calls.log.at(-1)).toBe(
      `${PREFIX} verdict: pass: npm ${PINNED_NPM.version} re-verified every package: audited 112 packages, 112 verified registry signatures, 37 verified attestations (first pass: EMISSINGSIGNATUREKEY for tar@8.1.2; npm/cli#10300)`,
    );
    expect(calls.log.every((l) => isOwnLine(l))).toBe(true);
  });

  it('the second pass is the verdict: its failure fails, whatever the first pass was', async () => {
    for (const [code, out] of [
      [1, MISSING],
      [1, INVALID],
      [1, CI_FAILURE], // npm 11 too: a keyed attestation without its key
      [0, ''],
      [0, NPM11_PASS.replace('112 packages have verified registry', '100 packages have verified registry')],
      [null, NPM11_PASS],
    ] as [number | null, string][]) {
      const { io, calls } = fakeIo({
        runs: [
          { code: 1, out: CI_FAILURE },
          { code, out },
        ],
      });
      expect(await auditSignatures(io, { env: {}, pin: fakePin() }), out).toBe(1);
      expect(parseVerdict(calls.log.join('\n')), out).toMatchObject({ pass: false });
      expect(calls.removed).toHaveLength(1);
    }
  });

  it('fails closed when the pinned npm cannot be fetched, does not match its integrity, or is not the pinned npm', async () => {
    const cases: [string, Parameters<typeof fakeIo>[0], RegExp][] = [
      ['download', { download: async () => Promise.reject(new Error('fetch failed (ENOTFOUND)')) }, /could not be downloaded from .*fetch failed \(ENOTFOUND\).*fail closed/],
      ['checksum', { tarball: Buffer.from('another tarball') }, /does not match the committed integrity: expected sha512-.*, got sha512-.*not unpacked, not run, fail closed/],
      ['manifest', { manifest: { name: 'npm', version: '10.9.9' } }, /the unpacked tarball is npm@10\.9\.9, not npm@11\.\d+\.\d+: not run, fail closed/],
      ['unpack', { extract: () => Promise.reject(new Error('tar could not unpack it')) }, /the second pass could not run: tar could not unpack it: fail closed/],
    ];
    for (const [name, setup, reason] of cases) {
      const { io, calls } = fakeIo({ runs: [{ code: 1, out: CI_FAILURE }], ...setup });
      expect(await auditSignatures(io, { env: {}, pin: fakePin() }), name).toBe(1);
      expect(calls.run, name).toHaveLength(1); // the pinned npm never ran
      expect(calls.log.at(-1), name).toMatch(reason);
      if (name === 'checksum') expect(calls.extract, name).toEqual([]);
    }
    // the committed pin against a tarball that is not npm 11.21.3: refused before anything is unpacked
    const { io, calls } = fakeIo({ runs: [{ code: 1, out: CI_FAILURE }] });
    expect(await auditSignatures(io, { env: {} })).toBe(1);
    expect([calls.download, calls.extract]).toEqual([[PINNED_NPM.tarball], []]);
  });

  it('a pin that is not sound is a failure before any download', async () => {
    const { io, calls } = fakeIo({ runs: [{ code: 1, out: CI_FAILURE }] });
    expect(await auditSignatures(io, { env: {}, pin: { ...PINNED_NPM, integrity: 'sha512-short' } })).toBe(1);
    expect(calls.download).toEqual([]);
    expect(calls.log.at(-1)).toMatch(/^\[audit-signatures\] verdict: fail: the pinned npm is not a sound pin \(integrity is not one sha512 value/);
  });

  it('a directory that cannot be removed is reported and changes no verdict', async () => {
    const { io, calls } = fakeIo({
      runs: [
        { code: 1, out: CI_FAILURE },
        { code: 0, out: NPM11_PASS },
      ],
      removeDir: () => {
        throw new Error('EBUSY');
      },
    });
    expect(await auditSignatures(io, { env: {}, pin: fakePin() })).toBe(0);
    expect(calls.log.at(-1)).toBe(`${PREFIX} the temporary directory of the second pass could not be removed: EBUSY`);
    expect(parseVerdict(calls.log.join('\n'))).toMatchObject({ pass: true });
  });

  it(`${FORCE_ENV}=1 forces the second pass after a first pass that passed: both must pass, and it never skips a pass`, async () => {
    const env = { [FORCE_ENV]: '1' };
    // first pass passes, second pass passes: a pass, with the simulated failure in the log
    let fake = fakeIo({
      runs: [
        { code: 0, out: NPM10_PASS },
        { code: 0, out: NPM11_PASS },
      ],
    });
    expect(await auditSignatures(fake.io, { env, pin: fakePin() })).toBe(0);
    expect(fake.calls.run).toHaveLength(2);
    expect(fake.calls.log.join('\n')).toContain('failed with EMISSINGSIGNATUREKEY for tar@8.1.2 (simulated)');
    expect(fake.calls.log.at(-1)).toMatch(/verdict: pass: .*\(first pass: EMISSINGSIGNATUREKEY for tar@8\.1\.2, simulated; npm\/cli#10300\)$/);
    // first pass passes, second pass fails: a failure
    fake = fakeIo({
      runs: [
        { code: 0, out: NPM10_PASS },
        { code: 1, out: MISSING },
      ],
    });
    expect(await auditSignatures(fake.io, { env, pin: fakePin() })).toBe(1);
    // first pass passes, the pinned npm cannot be checked: a failure
    fake = fakeIo({ runs: [{ code: 0, out: NPM10_PASS }] });
    expect(await auditSignatures(fake.io, { env })).toBe(1);
    // a first pass that failed for another reason keeps its verdict: forcing cannot replace it with the second pass
    fake = fakeIo({ runs: [{ code: 1, out: INVALID }] });
    expect(await auditSignatures(fake.io, { env, pin: fakePin() })).toBe(1);
    expect(fake.calls.run).toHaveLength(1);
    // a first pass with the real symptom runs the ordinary second pass
    fake = fakeIo({
      runs: [
        { code: 1, out: CI_FAILURE },
        { code: 0, out: NPM11_PASS },
      ],
    });
    expect(await auditSignatures(fake.io, { env, pin: fakePin() })).toBe(0);
    expect(fake.calls.log.join('\n')).not.toContain('simulated');
    // a value other than 1 or 0 fails before anything runs
    fake = fakeIo({ runs: [] });
    expect(await auditSignatures(fake.io, { env: { [FORCE_ENV]: 'pass' } })).toBe(1);
    expect(fake.calls.run).toEqual([]);
    expect(parseVerdict(fake.calls.log.join('\n'))).toMatchObject({ pass: false });
  });
});

describe('what npm run verify (F11) reads from the gate', () => {
  /** The output of a faked run as F11 receives it: npm's output and the script's lines, as the CLI writes them. */
  const runOutput = async (runs: RunResult[], options: Parameters<typeof auditSignatures>[1] = { env: {}, pin: fakePin() }) => {
    const { io, calls } = fakeIo({ runs });
    const code = await auditSignatures(io, options);
    return { code, out: calls.out.join('') };
  };

  it('without a second pass, the status is npmAuditStatus of npm output, the script lines left out', async () => {
    let r = await runOutput([{ code: 0, out: NPM10_PASS }]);
    expect(signatureAuditStatus(r.code, r.out)).toEqual({ status: 'pass', reason: '37 packages have verified attestations' });
    r = await runOutput([{ code: 1, out: `npm error code E502\nnpm error 502 Bad Gateway - GET https://registry.npmjs.org/-/npm/v1/keys\n${LOG}` }]);
    expect(signatureAuditStatus(r.code, r.out)).toEqual({ status: 'skipped', reason: 'registry unreachable: E502: 502 Bad Gateway - GET https://registry.npmjs.org/-/npm/v1/keys' });
    r = await runOutput([{ code: 1, out: INVALID }]);
    expect(signatureAuditStatus(r.code, r.out)).toEqual({ status: 'fail', reason: 'Someone might have tampered with this package since it was published on the registry!' });
    expect(signatureAuditStatus(null, '')).toMatchObject({ status: 'blocked' });
  });

  it('after a second pass, its verdict line decides; a pass needs exit 0 as well', async () => {
    let r = await runOutput([
      { code: 1, out: CI_FAILURE },
      { code: 0, out: NPM11_PASS },
    ]);
    expect(signatureAuditStatus(r.code, r.out)).toEqual({
      status: 'pass',
      reason: `npm ${PINNED_NPM.version} re-verified every package: audited 112 packages, 112 verified registry signatures, 37 verified attestations (first pass: EMISSINGSIGNATUREKEY for tar@8.1.2; npm/cli#10300)`,
    });
    // a second pass that hits an unreachable registry is a failure, never a skip: the first pass reached it
    r = await runOutput([
      { code: 1, out: CI_FAILURE },
      { code: 1, out: `npm error code E502\nnpm error 502 Bad Gateway - GET https://registry.npmjs.org/-/npm/v1/keys\n${LOG}` },
    ]);
    expect(signatureAuditStatus(r.code, r.out)).toMatchObject({ status: 'fail', reason: expect.stringContaining('E502') });
    r = await runOutput([{ code: 1, out: CI_FAILURE }], { env: {} });
    expect(signatureAuditStatus(r.code, r.out)).toMatchObject({ status: 'fail', reason: expect.stringContaining('does not match the committed integrity') });
    // the exit code and the verdict must agree
    const pass = `${PREFIX} verdict: pass: npm 11.21.3 re-verified every package`;
    expect(signatureAuditStatus(1, pass).status).toBe('fail');
    expect(signatureAuditStatus(0, `${PREFIX} verdict: fail: no`).status).toBe('fail');
    expect(signatureAuditStatus(0, `${pass}\n${PREFIX} verdict: fail: the last verdict counts`)).toEqual({ status: 'fail', reason: 'the last verdict counts' });
  });
});

describe('scripts/audit-signatures.mjs with a stand-in npm (no network)', () => {
  /** Run the script in an empty directory with `npm` on PATH replaced by a shell script. */
  const withNpm = (script: string, env: Record<string, string> = {}) => {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-audit-signatures-cli-'));
    try {
      fs.mkdirSync(path.join(top, 'bin'));
      fs.writeFileSync(path.join(top, 'bin', 'npm'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      const base: NodeJS.ProcessEnv = { ...process.env };
      delete base[FORCE_ENV];
      return spawnSync(process.execPath, [path.join(ROOT, 'scripts/audit-signatures.mjs')], {
        cwd: top,
        env: { ...base, ...env, PATH: `${path.join(top, 'bin')}${path.delimiter}${process.env.PATH}` },
        encoding: 'utf8',
        timeout: 30_000,
      });
    } finally {
      fs.rmSync(top, { recursive: true, force: true });
    }
  };

  it('passes the first pass through unchanged: its output, its exit code, nothing else', () => {
    const pass = withNpm(`[ "$1 $2" = "audit signatures" ] || exit 9\nprintf '${NPM10_PASS.replaceAll('\n', '\\n')}'`);
    expect([pass.status, pass.stdout, pass.stderr]).toEqual([0, NPM10_PASS, '']);
    const fail = withNpm(`printf '${INVALID.replaceAll('\n', '\\n')}'\nexit 1`);
    expect(fail.status).toBe(1);
    expect(fail.stdout.startsWith(INVALID)).toBe(true);
    expect(fail.stdout.slice(INVALID.length)).toMatch(/^\[audit-signatures\] the first pass failed \(exit 1\) without the npm\/cli#10300 symptom .*\n$/);
    // npm output without a final line break: the script's line still starts a line of its own
    const unended = withNpm(`printf '1 package has an invalid registry signature:'\nexit 1`);
    expect(unended.stdout).toMatch(/^1 package has an invalid registry signature:\n\[audit-signatures\] the first pass failed /);
    // npm's stdout ends without a line break and a stderr line follows: stdout read on its own still separates them
    const unendedThenStderr = withNpm(`printf '1 package has an invalid registry signature:'\necho 'npm warn a whole line' >&2\nexit 1`);
    expect(unendedThenStderr.stdout).toMatch(/^1 package has an invalid registry signature:\n\[audit-signatures\] the first pass failed /);
    const unreachable = withNpm(`echo 'npm error code E502' >&2\necho 'npm error 502 Bad Gateway - GET https://registry.npmjs.org/-/npm/v1/keys' >&2\nexit 1`);
    expect(signatureAuditStatus(unreachable.status, `${unreachable.stdout}${unreachable.stderr}`)).toMatchObject({ status: 'skipped' });
  });

  it('a script line after npm output on stderr that ends without a line break starts a line of its own (one terminal)', () => {
    // stdout and stderr on one file, as on a terminal or in a CI log that merges the two streams
    const top = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-audit-signatures-tty-'));
    try {
      fs.mkdirSync(path.join(top, 'bin'));
      fs.writeFileSync(path.join(top, 'bin', 'npm'), `#!/bin/sh\nprintf '1 package has an invalid registry signature:\\n'\nprintf 'npm warn a line without its end' >&2\nexit 1\n`, { mode: 0o755 });
      const base: NodeJS.ProcessEnv = { ...process.env };
      delete base[FORCE_ENV];
      const log = path.join(top, 'out.txt');
      const fd = fs.openSync(log, 'w');
      let r: ReturnType<typeof spawnSync>;
      try {
        r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/audit-signatures.mjs')], {
          cwd: top,
          env: { ...base, PATH: `${path.join(top, 'bin')}${path.delimiter}${process.env.PATH}` },
          stdio: ['ignore', fd, fd],
          timeout: 30_000,
        });
      } finally {
        fs.closeSync(fd);
      }
      expect(r.status).toBe(1);
      expect(fs.readFileSync(log, 'utf8')).toMatch(/^1 package has an invalid registry signature:\nnpm warn a line without its end\n\[audit-signatures\] the first pass failed /);
    } finally {
      fs.rmSync(top, { recursive: true, force: true });
    }
  });

  it('an invalid force value fails before npm runs', () => {
    const r = withNpm('echo ran\nexit 0', { [FORCE_ENV]: 'yes' });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^\[audit-signatures\] verdict: fail: FAE_AUDIT_SIGNATURES_FORCE_FALLBACK must be 1/);
    expect(r.stdout).not.toContain('ran');
  });
});
