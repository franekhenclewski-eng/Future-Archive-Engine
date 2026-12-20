#!/usr/bin/env node
/**
 * The registry signature gate (docs/DEPENDENCIES.md): `npm audit signatures` with the project's npm, and, only when it
 * fails with the stale attestation response of npm/cli#10300 (EMISSINGSIGNATUREKEY), a second pass with the pinned
 * npm 11 whose result is the verdict. CI (`static-and-unit`) and `npm run verify` (F11) both run this file:
 *
 *   node scripts/audit-signatures.mjs
 *
 * Run it from the repository root with node_modules installed; it needs the npm registry (and, for a second pass, its
 * tarball of the pinned npm). Exit 0: every package passed; otherwise the first pass's exit code when its verdict
 * stands, or 1. The rules and the pin are in scripts/lib/audit-signatures.mjs. Plain node, no dependency: npm's output
 * is passed through as it comes, the script's own lines start with "[audit-signatures]".
 *
 * Behind a proxy that node's fetch must be told about, set NODE_USE_ENV_PROXY=1 (CI sets it): the second pass
 * downloads the pinned npm with fetch.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditSignatures, PREFIX } from './lib/audit-signatures.mjs';

/**
 * The last character written to stdout, and the last one written to either stream. The script's own lines go to stdout
 * and must start a line of their own both in stdout read alone and where the two streams share one terminal or log.
 */
let lastOut = '\n';
let lastAny = '\n';
/** A line break before a script line, when the line it would follow is not ended. */
const lineStart = () => (lastOut === '\n' && lastAny === '\n' ? '' : '\n');

/** Run a command, echo its output as it comes, and keep it for the decision. Never throws. */
function run(cmd, args) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: null, out: `${e?.message ?? e}\n` });
      return;
    }
    child.stdout.setEncoding('utf8').on('data', (d) => {
      out += d;
      if (d) lastOut = lastAny = d.at(-1);
      process.stdout.write(d);
    });
    child.stderr.setEncoding('utf8').on('data', (d) => {
      out += d;
      if (d) lastAny = d.at(-1);
      process.stderr.write(d);
    });
    child.on('error', (e) => resolve({ code: null, out: `${out}${e.message}\n` }));
    child.on('close', (code) => resolve({ code, out }));
  });
}

/** The project's npm version, for the log only. */
function npmVersion() {
  const r = spawnSync('npm', ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

async function download(url) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  } catch (e) {
    const cause = e?.cause?.code ?? e?.cause?.message;
    const proxy =
      (process.env.HTTPS_PROXY || process.env.https_proxy) && process.env.NODE_USE_ENV_PROXY !== '1' ? '; HTTPS_PROXY is set and NODE_USE_ENV_PROXY is not, so fetch did not use the proxy' : '';
    throw new Error(`${e?.message ?? e}${cause ? ` (${cause})` : ''}${proxy}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Unpack the checked tarball under `dir` with the system tar, without the archive's owners. */
function extract(tarball, dir) {
  const file = path.join(dir, 'npm.tgz');
  const to = path.join(dir, 'unpacked');
  fs.writeFileSync(file, tarball);
  fs.mkdirSync(to);
  const r = spawnSync('tar', ['-xzf', file, '-C', to, '--no-same-owner'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`tar could not unpack it: ${r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`)}`);
  return path.join(to, 'package');
}

let code;
try {
  code = await auditSignatures({
    run,
    npmVersion,
    download,
    extract,
    readJson: (file) => JSON.parse(fs.readFileSync(file, 'utf8')),
    tempDir: () => fs.mkdtempSync(path.join(os.tmpdir(), 'fae-audit-signatures-')),
    removeDir: (dir) => fs.rmSync(dir, { recursive: true, force: true }),
    log: (line) => {
      process.stdout.write(`${lineStart()}${line}\n`);
      lastOut = lastAny = '\n';
    },
  });
} catch (e) {
  process.stdout.write(`${lineStart()}${PREFIX} verdict: fail: the signature audit stopped with an error: ${e?.stack ?? e}\n`);
  code = 1;
}
process.exitCode = code;
