/**
 * The registry signature gate behind `node scripts/audit-signatures.mjs` (CI `static-and-unit`, `npm run verify` F11;
 * docs/DEPENDENCIES.md): `npm audit signatures` with the project's npm, and a second pass with a pinned npm 11 only
 * when the first pass fails with the symptom of npm/cli#10300.
 *
 * npm/cli#10300: some edges of registry.npmjs.org keep a cached attestation response
 * (`/-/npm/v1/attestations/<name>@<version>`) that holds only the keyless SLSA provenance, without the keyed publish
 * attestation. npm 10 (pacote 19) requires a registry key for every attestation response, so it throws
 * EMISSINGSIGNATUREKEY ("<name>@<version> has attestations but no corresponding public key(s) can be found") and aborts
 * the whole audit: the packages after it are not checked. pacote 21.4.0 (npm/pacote#454, first in npm 11.11.0) throws
 * only when a keyed attestation has no registry key, and verifies a keyless one through Sigstore. Both require the keyed
 * registry signature (`dist.signatures`) of every package: npm counts a package without one as missing and exits 1.
 *
 * The rules, each a pure function here (tests/audit-signatures.test.ts):
 *  - the first pass is `npm audit signatures` exactly as before; its exit 0 is the verdict, and nothing else runs;
 *  - only a first pass whose npm errors are exactly that symptom (one `code EMISSINGSIGNATUREKEY` and the attestation
 *    message naming the package) leads to a second pass (fallbackDecision). An invalid signature or attestation, a
 *    missing signature, a registry key missing for a registry signature, an unreachable registry and any other error
 *    keep the first pass's verdict;
 *  - the second pass runs the pinned npm (PINNED_NPM): its registry tarball, checked against the committed sha512
 *    integrity before anything is extracted, unpacked into a temporary directory and run with the current node and a
 *    fresh cache. Its result is the verdict, and it passes only on exit 0 with every audited package's registry
 *    signature verified (secondPassVerdict). A pin, download, checksum or unpack that fails is a failure (fail closed);
 *  - FAE_AUDIT_SIGNATURES_FORCE_FALLBACK=1 tests the second pass: after a first pass that passed, the first pass's
 *    result is replaced by the EMISSINGSIGNATUREKEY failure captured in CI (simulated), so a forced run passes only when
 *    both passes pass. A first pass that failed keeps its own verdict. It can never skip a pass or turn a failure into a
 *    pass.
 *
 * The script's own lines start with PREFIX; the verdict of a second pass is its `verdict:` line (parseVerdict), which
 * `npm run verify` reads (signatureAuditStatus in scripts/lib/verify-steps.mjs).
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * The npm of the second pass: the newest npm 11 release, not deprecated, whose engines (`^20.17.0 || >=22.9.0`) cover
 * the project's `>=22.12`, and whose bundled pacote (21.5.2) has the fix of npm/pacote#454. `integrity` is the
 * registry's `dist.integrity` for that version, checked against a download of the tarball (docs/TECH_STACK.md).
 */
export const PINNED_NPM = Object.freeze({
  version: '11.21.3',
  tarball: 'https://registry.npmjs.org/npm/-/npm-11.21.3.tgz',
  integrity: 'sha512-5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==',
});

/** The start of every line the script writes itself (npm's own lines never start with "["). */
export const PREFIX = '[audit-signatures]';
/** Set to 1, it forces the second pass after a first pass that passed (a test of the fallback path). */
export const FORCE_ENV = 'FAE_AUDIT_SIGNATURES_FORCE_FALLBACK';
export const UPSTREAM_ISSUE = 'npm/cli#10300';
export const UPSTREAM_FIX = 'npm/pacote#454';

/** The first pass of the CI run that failed on 2026-12-20 (job static-and-unit; the log path line left out): the input of a forced run. */
export const SIMULATED_FIRST_PASS = ['npm error code EMISSINGSIGNATUREKEY', 'npm error tar@8.1.2 has attestations but no corresponding public key(s) can be found'].join('\n');

const ANSI = /\x1b\[[0-9;]*m/g;
const plain = (output) => String(output ?? '').replace(ANSI, '');
/** A package name as the registry allows it, optionally scoped, and an exact version: what npm writes in its message. */
const NAME = '(?:@[A-Za-z0-9~-][A-Za-z0-9._~-]*/)?[A-Za-z0-9~-][A-Za-z0-9._~-]*';
const VERSION = '\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?';
/** pacote's message for an attestation response with no key id that matches a registry key (the npm/cli#10300 symptom). */
const STALE_ATTESTATION = new RegExp(`^(${NAME}@${VERSION}) has attestations but no corresponding public key\\(s\\) can be found$`);
const LOG_LINE = /^A complete log of this run can be found in/;
const SRI_SHA512 = /^sha512-[A-Za-z0-9+/]{86}==$/;
const VERDICT = /^\[audit-signatures\] verdict: (pass|fail): (.*)$/;

/**
 * The text of npm's own error lines (`npm error …`, or `npm ERR! …` before npm 9), in order: lines that start with
 * that prefix at the start of a line, colour codes removed. A bare `npm error` line gives ''.
 * @param {string} output
 * @returns {string[]}
 */
export function npmErrorLines(output) {
  return plain(output)
    .split(/\r?\n/)
    .flatMap((line) => {
      const m = /^npm (?:ERR!|error)(?: (.*))?$/.exec(line.trimEnd());
      return m ? [(m[1] ?? '').trim()] : [];
    });
}

/**
 * Does the first pass's result lead to a second pass? Only a failure whose npm error lines are exactly one
 * `code EMISSINGSIGNATUREKEY` and the attestation message that names the package (STALE_ATTESTATION), with npm's
 * log-path line and blank error lines allowed, and no audit report. Anything else keeps the first pass's verdict:
 * another code (EINTEGRITYSIGNATURE, EATTESTATIONVERIFY, ENOTFOUND, E502, …), a report of missing or invalid
 * signatures (no error code), a registry key missing for a registry signature or for a keyed attestation (other
 * messages under the same code), a second error line.
 * @param {number | null | undefined} exitCode
 * @param {string} output stdout and stderr of `npm audit signatures`
 * @returns {{ retry: true, packages: string[] } | { retry: false, reason: string }}
 */
export function fallbackDecision(exitCode, output) {
  if (exitCode === 0) return { retry: false, reason: 'the first pass passed' };
  if (!Number.isInteger(exitCode)) return { retry: false, reason: 'the first pass gave no exit code' };
  const errors = npmErrorLines(output);
  // npm writes its code as `code <CODE>` alone on a line; a package name that starts with "code" (code-frame) is not one
  const codes = errors.filter((e) => /^code \S+$/.test(e));
  if (codes.length === 0) return { retry: false, reason: 'no npm error code: a report of missing or invalid signatures, or another failure' };
  if (codes.length > 1 || codes[0] !== 'code EMISSINGSIGNATUREKEY') return { retry: false, reason: `npm error ${codes.join(', ')}` };
  if (/^audited \d+ packages? in /m.test(plain(output))) return { retry: false, reason: 'npm printed an audit report as well as the error' };
  const packages = [];
  for (const e of errors) {
    if (e === '' || e === 'code EMISSINGSIGNATUREKEY' || LOG_LINE.test(e)) continue;
    const hit = STALE_ATTESTATION.exec(e);
    if (!hit) return { retry: false, reason: `EMISSINGSIGNATUREKEY with another npm error line: ${e}` };
    packages.push(hit[1]);
  }
  if (!packages.length) return { retry: false, reason: 'EMISSINGSIGNATUREKEY without the attestation message that names the package' };
  return { retry: true, packages: [...new Set(packages)] };
}

/** The sha512 Subresource Integrity value of a buffer, as the registry writes `dist.integrity`. */
export function integrityOf(buffer) {
  return `sha512-${createHash('sha512').update(buffer).digest('base64')}`;
}

/**
 * Does the buffer have the pinned integrity? False for anything that is not one sha512 value, so a malformed pin
 * never matches.
 * @param {Uint8Array} buffer
 * @param {string} integrity
 */
export function integrityMatches(buffer, integrity) {
  return typeof integrity === 'string' && SRI_SHA512.test(integrity) && integrityOf(buffer) === integrity;
}

/**
 * What is wrong with a pin, one line per problem (empty when it is sound): one exact release, its registry tarball on
 * registry.npmjs.org, and one sha512 integrity value.
 * @param {{ version?: unknown, tarball?: unknown, integrity?: unknown } | null | undefined} pin
 */
export function pinProblems(pin) {
  const problems = [];
  const version = typeof pin?.version === 'string' ? pin.version : '';
  if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push(`version ${JSON.stringify(pin?.version)} is not one exact release (x.y.z)`);
  if (pin?.tarball !== `https://registry.npmjs.org/npm/-/npm-${version}.tgz`) problems.push(`tarball ${JSON.stringify(pin?.tarball)} is not the registry tarball of npm@${version}`);
  if (typeof pin?.integrity !== 'string' || !SRI_SHA512.test(pin.integrity)) problems.push('integrity is not one sha512 value (sha512-<88 base64 characters>)');
  return problems;
}

/**
 * The arguments for the current node that run the unpacked npm's `audit signatures` with its own cache.
 * @param {string} packageDir the tarball's `package` directory
 * @param {string} cacheDir a new, empty directory
 */
export function pinnedNpmArgs(packageDir, cacheDir) {
  return [path.join(packageDir, 'bin', 'npm-cli.js'), 'audit', 'signatures', `--cache=${cacheDir}`, '--update-notifier=false'];
}

/**
 * The counts of an `npm audit signatures` report (npm 10 and 11 write them alike): audited packages, verified registry
 * signatures, verified attestations (a count npm leaves out is 0). Null without the "audited N packages" line.
 * @param {string} output
 * @returns {{ audited: number, signatures: number, attestations: number } | null}
 */
export function auditCounts(output) {
  const text = plain(output);
  const audited = /^audited (\d+) packages? in /m.exec(text);
  if (!audited) return null;
  const count = (re) => Number(re.exec(text)?.[1] ?? 0);
  return {
    audited: Number(audited[1]),
    signatures: count(/^(\d+) packages? (?:have|has a) verified registry signatures?[ \t]*$/m),
    attestations: count(/^(\d+) packages? (?:have|has a) verified attestations?[ \t]*$/m),
  };
}

/** npm's error code and first message, or the headline of a report of missing or invalid signatures, or the last line. */
function failureSummary(output) {
  const errors = npmErrorLines(output).filter((e) => e && !LOG_LINE.test(e));
  const code = errors.map((e) => /^code (\S+)$/.exec(e)?.[1]).find(Boolean);
  const message = errors.find((e) => !/^(?:code|errno|syscall) \S+$/.test(e));
  if (code || message) return [code, message].filter(Boolean).join(': ');
  const lines = plain(output)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const headlines = lines.filter((l) => /^\d+ packages? (?:have|has an?) (?:missing|invalid) /.test(l));
  return headlines.length ? headlines.join('; ') : (lines.pop() ?? '');
}

/**
 * The verdict of the second pass: a pass only on exit 0 with an "audited N packages" line (N > 0) and a verified
 * registry signature for each of the N.
 * @param {number | null} exitCode
 * @param {string} output
 * @param {string} version the pinned npm's version, for the reason
 * @returns {{ pass: boolean, reason: string, counts: { audited: number, signatures: number, attestations: number } | null }}
 */
export function secondPassVerdict(exitCode, output, version) {
  const counts = auditCounts(output);
  const npm = `npm ${version}`;
  if (exitCode !== 0) {
    const why = failureSummary(output);
    return { pass: false, counts, reason: `${npm} \`npm audit signatures\` failed (exit ${exitCode ?? 'none'})${why ? `: ${why}` : ''}` };
  }
  if (!counts || counts.audited === 0) return { pass: false, counts, reason: `${npm} exited 0 without an "audited N packages" line: nothing shows that a package was checked` };
  if (counts.signatures !== counts.audited)
    return { pass: false, counts, reason: `${npm} verified ${counts.signatures} registry signatures for ${counts.audited} audited packages: not every package was verified` };
  return {
    pass: true,
    counts,
    reason: `${npm} re-verified every package: audited ${counts.audited} packages, ${counts.signatures} verified registry signatures, ${counts.attestations} verified attestations`,
  };
}

/**
 * Is the second pass forced? Unset, '' or '0': no; '1': yes; any other value is an error (the run fails).
 * @param {Record<string, string | undefined>} env
 */
export function forceFallback(env) {
  const value = env[FORCE_ENV];
  if (value === undefined || value === '' || value === '0') return false;
  if (value === '1') return true;
  throw new Error(`${FORCE_ENV} must be 1 (force the second pass after a first pass that passed), 0 or unset, not ${JSON.stringify(value)}`);
}

/**
 * The verdict line of a run, or null when there is none (no second pass ran). The last one counts.
 * @param {string} output
 * @returns {{ pass: boolean, reason: string } | null}
 */
export function parseVerdict(output) {
  const hits = String(output ?? '')
    .split(/\r?\n/)
    .map((l) => VERDICT.exec(l.trimEnd()))
    .filter(Boolean);
  const last = hits[hits.length - 1];
  return last ? { pass: last[1] === 'pass', reason: last[2] } : null;
}

/** Is this one of the script's own lines (PREFIX and a space at the start)? */
export const isOwnLine = (line) => String(line).startsWith(`${PREFIX} `);

/**
 * Run the gate. Every effect goes through `io`, so the tests run it offline.
 * @param {{
 *   run: (cmd: string, args: string[]) => Promise<{ code: number | null, out: string }>,
 *   npmVersion?: () => Promise<string | null> | string | null,
 *   download: (url: string) => Promise<Uint8Array>,
 *   extract: (tarball: Uint8Array, dir: string) => Promise<string> | string,
 *   readJson: (file: string) => any,
 *   tempDir: () => string,
 *   removeDir: (dir: string) => void,
 *   log: (line: string) => void,
 * }} io `run` echoes the command's output as it comes; `extract` unpacks the tarball under `dir` and returns its `package` directory
 * @param {{ env?: Record<string, string | undefined>, pin?: { version: string, tarball: string, integrity: string }, execPath?: string }} [options]
 * @returns {Promise<number>} the exit code: 0 pass; the first pass's code when its verdict stands; 1 when the second pass fails
 */
export async function auditSignatures(io, { env = process.env, pin = PINNED_NPM, execPath = process.execPath } = {}) {
  const say = (line) => io.log(`${PREFIX} ${line}`);
  const verdict = (pass, reason) => {
    say(`verdict: ${pass ? 'pass' : 'fail'}: ${reason}`);
    return pass ? 0 : 1;
  };
  let force;
  try {
    force = forceFallback(env);
  } catch (e) {
    return verdict(false, e.message);
  }

  const first = await io.run('npm', ['audit', 'signatures']);
  let decision = fallbackDecision(first.code, first.out);
  let simulated = false;
  if (force && first.code === 0) {
    say(
      `${FORCE_ENV}=1: the first pass passed (exit 0). For this test its result is replaced by the EMISSINGSIGNATUREKEY failure captured in CI (simulated, below), so the second pass runs and decides: a forced run passes only when both passes pass`,
    );
    for (const line of SIMULATED_FIRST_PASS.split('\n')) say(`  simulated: ${line}`);
    decision = fallbackDecision(1, SIMULATED_FIRST_PASS);
    simulated = true;
  }
  if (!decision.retry) {
    if (first.code === 0) return 0;
    say(`the first pass failed (exit ${first.code ?? 'none'}) without the ${UPSTREAM_ISSUE} symptom (${decision.reason}): its result is the verdict, there is no second pass`);
    return Number.isInteger(first.code) && first.code !== 0 ? first.code : 1;
  }

  const packages = decision.packages.join(', ');
  const firstNpm = (await io.npmVersion?.()) ?? null;
  const tag = simulated ? ' (simulated)' : '';
  say(
    `first pass: \`npm audit signatures\`${firstNpm ? ` (npm ${firstNpm})` : ''} failed with EMISSINGSIGNATUREKEY for ${packages}${tag}: "has attestations but no corresponding public key(s) can be found"`,
  );
  say(
    `known cause: ${UPSTREAM_ISSUE}: a registry edge served a cached attestation response with only the keyless SLSA provenance, without the keyed publish attestation, and npm 10 requires a registry key for it, so it aborts the whole audit. npm 11.11.0 and later (${UPSTREAM_FIX}) verify a keyless attestation through Sigstore and still require each package's keyed registry signature`,
  );
  const problems = pinProblems(pin);
  if (problems.length) return verdict(false, `the pinned npm is not a sound pin (${problems.join('; ')}): no second pass, fail closed`);
  say(
    `second pass: npm ${pin.version}, downloaded from ${pin.tarball} and checked against the committed integrity ${pin.integrity}, runs \`npm audit signatures\` with a fresh cache; its result is the verdict`,
  );

  const context = `first pass: EMISSINGSIGNATUREKEY for ${packages}${simulated ? ', simulated' : ''}; ${UPSTREAM_ISSUE}`;
  let dir = null;
  try {
    dir = io.tempDir();
    let tarball;
    try {
      tarball = await io.download(pin.tarball);
    } catch (e) {
      return verdict(false, `npm ${pin.version} could not be downloaded from ${pin.tarball} (${e?.message ?? e}): no second pass, fail closed (${context})`);
    }
    if (!integrityMatches(tarball, pin.integrity))
      return verdict(
        false,
        `the download of npm ${pin.version} does not match the committed integrity: expected ${pin.integrity}, got ${integrityOf(tarball)}: not unpacked, not run, fail closed (${context})`,
      );
    const packageDir = await io.extract(tarball, dir);
    const manifest = io.readJson(path.join(packageDir, 'package.json'));
    if (manifest?.name !== 'npm' || manifest?.version !== pin.version)
      return verdict(false, `the unpacked tarball is ${manifest?.name}@${manifest?.version}, not npm@${pin.version}: not run, fail closed (${context})`);
    const second = await io.run(execPath, pinnedNpmArgs(packageDir, path.join(dir, 'cache')));
    const result = secondPassVerdict(second.code, second.out, pin.version);
    return verdict(result.pass, `${result.reason} (${context})`);
  } catch (e) {
    return verdict(false, `the second pass could not run: ${e?.message ?? e}: fail closed (${context})`);
  } finally {
    // the verdict stands either way: a directory left behind is reported, never a reason to pass or fail
    if (dir)
      try {
        io.removeDir(dir);
      } catch (e) {
        say(`the temporary directory of the second pass could not be removed: ${e?.message ?? e}`);
      }
  }
}
