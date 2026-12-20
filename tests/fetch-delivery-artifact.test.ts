/**
 * scripts/fetch-delivery-artifact.sh (docs/production/SCENARIO_H.md, T-github-artifact steps 2-4;
 * docs/production/adr/ADR-041-delivery-transports.md), without the network:
 *
 * - its refusals before any download: a run id that is not a number, a prefix that is not a plain name, an out dir that
 *   is not empty, and one whose parent is missing (nothing is made for it); `gh` is a stand-in that records being called,
 *   and it never is;
 * - step 4 on an unzipped artifact (`--check-dir`): the manifest and the QC report alone (a public repository's
 *   artifact) are BLOCKED, never VERIFIED; a QC report that differs from the manifest, a film package that lost its film,
 *   and a directory without a manifest are FAILED; a real film package (the two-shot fixture film delivered by version)
 *   is VERIFIED, with `fae deliver --verify`, `fae catalogue verify-file` and the frame at 50 % (ffmpeg-gated).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deliverVersion } from '../src/pipeline/deliver.js';
import { ID, deliveryFixture, register, scratch, type DeliveryFixture } from './delivery-fixtures.js';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'fetch-delivery-artifact.sh');
const HAS_FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-fetch-artifact-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** a `gh` first on PATH that records each call and fails: the refusals must come before any download */
const bin = path.join(tmp, 'bin');
const ghCalls = path.join(tmp, 'gh-calls');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> '${ghCalls}'\nexit 99\n`, { mode: 0o755 });

const run = (args: string[]) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

/** an unzipped artifact directory: `files` written, and a manifest.json listing `listed` (name → content) */
function artifact(name: string, files: Record<string, string>, listed: Record<string, string> = files, film = `${ID}-v0001-final.mp4`): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  for (const [n, c] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), c);
  const manifest = {
    schema: 'fae.delivery/1',
    project: ID,
    version: 1,
    quality: 'draft',
    film: { file: film },
    files: Object.entries(listed).map(([n, c]) => ({ path: n, sha256: sha(c), bytes: Buffer.byteLength(c) })),
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

const QC = '{"status":"pass"}';
const PACKAGE = { 'qc-report.json': QC, [`${ID}-v0001-final.mp4`]: 'the film', 'README.md': '# package\n' };

describe('fetch-delivery-artifact.sh: refusals before any download', () => {
  it('a bad run id, a bad prefix, an out dir that is not empty, or one whose parent is missing: exit 2, gh never called', () => {
    const full = path.join(tmp, 'full');
    fs.mkdirSync(full);
    fs.writeFileSync(path.join(full, 'old.txt'), 'older files');
    const cases: Array<[string[], RegExp]> = [
      [[], /usage:/],
      [['12x', path.join(tmp, 'new-a')], /usage:/],
      [['123'], /usage:/],
      [['--prefix=../x', '123', path.join(tmp, 'new-b')], /invalid --prefix/],
      [['123', full], /is not empty: give a new directory/],
      [['123', path.join(tmp, 'missing-parent', 'out')], /missing-parent does not exist/],
      [['--check-dir=' + path.join(tmp, 'no-such-dir')], /usage:/],
    ];
    for (const [args, message] of cases) {
      const r = run(args);
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr, args.join(' ')).toMatch(message);
    }
    expect(fs.existsSync(path.join(tmp, 'missing-parent'))).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'new-a'))).toBe(false);
    expect(fs.readdirSync(full)).toEqual(['old.txt']);
    expect(fs.existsSync(ghCalls)).toBe(false);
  });
});

describe('fetch-delivery-artifact.sh --check-dir: what an unzipped artifact proves', () => {
  it('the manifest and the QC report alone (a public repository) are BLOCKED, with the QC report checked against the manifest', () => {
    const dir = artifact('public', { 'qc-report.json': QC }, PACKAGE);
    const r = run([`--check-dir=${dir}`]);
    expect(r.stdout).toMatch(/qc-report\.json matches manifest\.json/);
    expect(r.stdout).toMatch(/BLOCKED \(public repository\): public holds manifest\.json and the QC report only/);
    expect(r.stdout.trim().split('\n').at(-1)).toBe('result=BLOCKED');
    expect(r.status).toBe(0);
  });

  it('a QC report that is not the one the manifest lists is FAILED', () => {
    const dir = artifact('qc-differs', { 'qc-report.json': '{"status":"fail"}' }, PACKAGE);
    const r = run([`--check-dir=${dir}`]);
    expect(r.stderr).toMatch(/qc-report\.json has sha256 \w+, not the one manifest\.json lists/);
    expect(r.stdout.trim().split('\n').at(-1)).toBe('result=FAILED');
    expect(r.status).toBe(1);
  });

  it('a film package that lost its film is FAILED, never BLOCKED (public repository)', () => {
    const { [`${ID}-v0001-final.mp4`]: _film, ...rest } = PACKAGE;
    const dir = artifact('no-film', rest, PACKAGE);
    const r = run([`--check-dir=${dir}`]);
    expect(r.stderr).toMatch(new RegExp(`the film ${ID}-v0001-final\\.mp4 is not in the package, which holds other files \\(README\\.md`));
    expect(r.stdout).not.toMatch(/BLOCKED/);
    expect(r.stdout.trim().split('\n').at(-1)).toBe('result=FAILED');
    expect(r.status).toBe(1);
  });

  it('a directory without manifest.json verifies nothing: FAILED', () => {
    const dir = path.join(tmp, 'no-manifest');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'film.mp4'), 'x');
    const r = run([`--check-dir=${dir}`]);
    expect(r.stderr).toMatch(/nothing is verified/);
    expect(r.stdout.trim().split('\n').at(-1)).toBe('result=FAILED');
    expect(r.status).toBe(1);
  });
});

describe.skipIf(!HAS_FFMPEG)('fetch-delivery-artifact.sh --check-dir on a real film package (ffmpeg)', () => {
  let f: DeliveryFixture;
  let root: string | undefined;
  beforeAll(async () => {
    f = await deliveryFixture(path.join(tmp, 'film'));
  }, 60_000);
  afterEach(() => {
    vi.unstubAllEnvs();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it('VERIFIED: re-hashed and decoded (fae deliver --verify), the film against its manifest (verify-file), the frame at 50 % extracted', async () => {
    root = scratch('fae-fetch-');
    await register(f, 'final');
    const r = await deliverVersion(ID, { version: 1 });
    // the unzipped copy: elsewhere, files writable as an unzip leaves them
    const copy = path.join(root, 'delivery-package-1');
    fs.cpSync(r.package.dir, copy, { recursive: true });
    for (const n of fs.readdirSync(copy)) fs.chmodSync(path.join(copy, n), 0o644);
    const out = run([`--check-dir=${copy}`]);
    expect(out.stdout, out.stderr).toMatch(/every file matches manifest\.json and the media decode in full/);
    expect(out.stdout).toMatch(new RegExp(`delivery-package-1: the frame at [\\d.]+ s of [\\d.]+ s is .*delivery-package-1-frame-50\\.png`));
    expect(out.stdout.trim().split('\n').at(-1)).toBe('result=VERIFIED');
    expect(out.status).toBe(0);
    const frame = /is (\S+-frame-50\.png)/.exec(out.stdout)![1];
    expect(fs.statSync(frame).size).toBeGreaterThan(0);
    fs.rmSync(path.dirname(frame), { recursive: true, force: true });
  }, 120_000);
});
