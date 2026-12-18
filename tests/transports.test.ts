/**
 * Delivery transports (src/pipeline/transports/, docs/production/adr/ADR-041-delivery-transports.md):
 *
 * - where each may deliver: `local` is refused on a cloud container (CLAUDE_CODE_REMOTE) and on a CI runner; `outbox`
 *   needs a target and an output directory inside the repository working directory (real paths: a symbolic link does
 *   not take it outside); `github-artifact` runs in CI only;
 * - what each stages: sizes and refusals (claude-artifact takes at most 32 MiB a file and never the film; a public
 *   repository's artifact carries only manifest.json and qc-report.json, BLOCKED (public repository));
 * - the states a delivery moves through: staged → receipt → sent → confirm → user-confirmed;
 * - local verify: the package re-hashed against its manifest and its media decoded in full; a changed copy fails;
 *   `fae deliver --verify` records `automated` only for a local delivery of that package, where `local` is available;
 * - the printed line: `staged for <transport>; retrieval not verified`, never "available for download".
 *
 * Synthetic package directories for the unit cases; real films (the two-shot fixture, ffmpeg) for the end-to-end ones.
 * Every production is a scratch copy (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR), never projects/.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../src/cli/args.js';
import { approveFilm } from '../src/cli/commands/approve.js';
import { command as deliverCommand } from '../src/cli/commands/deliver.js';
import { outDir } from '../src/core/paths.js';
import { confirmRetrieval, recordReceipt, resolveStoredPath, type CatalogueEntry } from '../src/pipeline/catalogue.js';
import { cleanProject } from '../src/pipeline/clean.js';
import { deliverVersion, retrievalCheck } from '../src/pipeline/deliver.js';
import { fileSha256 } from '../src/pipeline/production.js';
import { CLAUDE_ARTIFACT_MAX_BYTES, TRANSPORTS, insideDir, isCloudContainer, repositoryIsPrivate, stagedLine, targetOf, transportOf, type TransportContext } from '../src/pipeline/transports/index.js';
import { ID, deliveryFixture, entry, register, rewriteInPackage, scratch, type DeliveryFixture } from './delivery-fixtures.js';

const { local, outbox } = TRANSPORTS;
const github = TRANSPORTS['github-artifact'];

let root: string;
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
const ctxOf = (env: NodeJS.ProcessEnv = {}, o: Partial<TransportContext> = {}): TransportContext => ({ env, outputDir: path.join(root, 'output'), workDir: root, ...o });

/** A synthetic package of version 1 in the scratch output directory: small files, and a preview `previewBytes` long (sparse). */
function syntheticPackage(previewBytes = 4096): { dir: string; version: CatalogueEntry } {
  const dir = path.join(outDir(ID).base, 'delivery', 'v0001-20261218T190405Z-abcdef');
  fs.mkdirSync(dir, { recursive: true });
  const files: Array<{ path: string; sha256: string; bytes: number }> = [];
  const put = (name: string, data: Buffer) => {
    fs.writeFileSync(path.join(dir, name), data);
    files.push({ path: name, sha256: sha(data), bytes: data.length });
  };
  put(`${ID}-v0001-final.mp4`, Buffer.from('the film'));
  put(`${ID}-v0001-poster.png`, Buffer.from('the poster'));
  put('qc-report.json', Buffer.from('{"status":"pass"}'));
  put('README.md', Buffer.from('# package\n'));
  const preview = path.join(dir, `${ID}-v0001-preview.mp4`);
  fs.closeSync(fs.openSync(preview, 'w'));
  fs.truncateSync(preview, previewBytes);
  files.push({ path: path.basename(preview), sha256: sha(fs.readFileSync(preview)), bytes: previewBytes });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ schema: 'fae.delivery/1', project: ID, title: 'A <Title>', version: 1, film: { file: `${ID}-v0001-final.mp4` }, files }, null, 2));
  return { dir, version: { project: ID, version: 1, quality: 'final', title: 'A <Title>' } as CatalogueEntry };
}

describe('transports: where each may deliver', () => {
  it('local is refused on a cloud container and on a CI runner, and takes no target', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-tr-'));
    expect(local.available(ctxOf({}))).toEqual({ ok: true });
    for (const v of ['1', 'true', 'yes']) {
      const a = local.available(ctxOf({ CLAUDE_CODE_REMOTE: v }));
      expect(a.ok, v).toBe(false);
      expect(a.reason).toMatch(/cloud container \(CLAUDE_CODE_REMOTE is set\).*--transport=outbox --target=claude-file/);
    }
    for (const v of ['', '0', 'false', 'no']) expect(isCloudContainer({ CLAUDE_CODE_REMOTE: v }), JSON.stringify(v)).toBe(false);
    expect(local.available(ctxOf({ GITHUB_ACTIONS: 'true' }))).toMatchObject({ ok: false, reason: expect.stringMatching(/CI runner.*github-artifact/) });
    expect(local.available(ctxOf({}), 'claude-file')).toMatchObject({ ok: false, reason: expect.stringMatching(/local takes no target/) });
    expect(local.maxFileBytes()).toBe(Number.POSITIVE_INFINITY);
  });

  it('outbox needs a known target and an output directory inside the working directory (a symbolic link does not count)', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-tr-'));
    fs.mkdirSync(path.join(root, 'output'));
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-tr-elsewhere-'));
    try {
      expect(outbox.available(ctxOf({}), 'claude-file')).toEqual({ ok: true });
      expect(outbox.available(ctxOf({}), 'claude-artifact')).toEqual({ ok: true });
      expect(outbox.available(ctxOf({}))).toMatchObject({ ok: false, reason: expect.stringMatching(/outbox needs a target/) });
      expect(outbox.available(ctxOf({}), 'mail' as never)).toMatchObject({ ok: false, reason: expect.stringMatching(/unknown outbox target "mail"/) });
      expect(outbox.available(ctxOf({}, { outputDir: elsewhere }), 'claude-file')).toMatchObject({ ok: false, reason: expect.stringMatching(/outside the repository working directory/) });
      // a link inside the working directory to a directory outside it is outside
      fs.symlinkSync(elsewhere, path.join(root, 'linked-output'));
      expect(insideDir(path.join(root, 'linked-output'), root)).toBe(false);
      expect(outbox.available(ctxOf({}, { outputDir: path.join(root, 'linked-output') }), 'claude-file').ok).toBe(false);
      // a sibling whose name starts like the working directory is not inside it
      expect(insideDir(`${root}-sibling`, root)).toBe(false);
      expect(insideDir(path.join(root, 'output', 'x', '..'), root)).toBe(true);
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
    expect(outbox.maxFileBytes('claude-artifact')).toBe(32 * 1024 * 1024);
    expect(CLAUDE_ARTIFACT_MAX_BYTES).toBe(33_554_432);
    expect(outbox.maxFileBytes('claude-file')).toBe('unknown');
  });

  it('github-artifact runs in CI only; the repository is private only when the workflow says `true`', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-tr-'));
    expect(github.available(ctxOf({}))).toMatchObject({ ok: false, reason: expect.stringMatching(/CI delivery job only/) });
    expect(github.available(ctxOf({ GITHUB_ACTIONS: 'true' }))).toEqual({ ok: true });
    expect(github.available(ctxOf({ GITHUB_ACTIONS: 'true' }), 'claude-file').ok).toBe(false);
    expect([undefined, '', 'false', 'TRUE ', '1'].map((v) => repositoryIsPrivate({ FAE_REPOSITORY_PRIVATE: v }))).toEqual([false, false, false, false, false]);
    expect(repositoryIsPrivate({ FAE_REPOSITORY_PRIVATE: 'true' })).toBe(true);
  });

  it('transport and target names: unknown ones are refused; the printed line never says "available for download"', () => {
    expect(transportOf('outbox')).toBe(outbox);
    expect(() => transportOf('s3')).toThrow(/unknown transport "s3" \(local, outbox, github-artifact\)/);
    expect(() => transportOf('__proto__')).toThrow(/unknown transport/);
    expect(() => transportOf('toString')).toThrow(/unknown transport/);
    expect(targetOf('claude-file')).toBe('claude-file');
    expect(() => targetOf('email')).toThrow(/unknown target "email"/);
    expect(stagedLine('outbox', 'claude-file')).toBe('staged for outbox/claude-file; retrieval not verified');
    expect(stagedLine('local')).toBe('staged for local; retrieval not verified');
    expect(stagedLine('github-artifact')).not.toMatch(/available|download/i);
  });
});

describe('transports: what each stages', () => {
  it('outbox claude-file: the preview, the poster, the film and the manifest, hard links with the package hashes, in a new directory', async () => {
    root = scratch('fae-tr-');
    const { dir, version } = syntheticPackage();
    const s = await outbox.stage(version, dir, { target: 'claude-file', suffix: '0a1b2c' }, ctxOf());
    expect(s.dir).toBe(path.join(outDir(ID).outbox, 'v0001-claude-file-0a1b2c'));
    expect(s.files.map((x) => x.name)).toEqual([`${ID}-v0001-preview.mp4`, `${ID}-v0001-poster.png`, `${ID}-v0001-final.mp4`, 'manifest.json']);
    expect(s.refused).toEqual([]);
    for (const x of s.files) {
      expect(x.linked, x.name).toBe(true);
      expect(fs.statSync(x.file).ino, x.name).toBe(fs.statSync(path.join(dir, x.name)).ino);
      expect(sha(fs.readFileSync(x.file)), x.name).toBe(x.sha256);
    }
    expect(s.location).toMatchObject({ path: `${ID}/outbox/v0001-claude-file-0a1b2c`, note: expect.stringMatching(/SendUserFile/) });
    expect(s.next.join('\n')).toMatch(/never split/);
    expect(s.next.join('\n')).not.toMatch(/available for download/);
    // an outbox is never rewritten
    await expect(outbox.stage(version, dir, { target: 'claude-file', suffix: '0a1b2c' }, ctxOf())).rejects.toThrow(/exists already: an outbox is never rewritten/);
    expect(fs.readdirSync(outDir(ID).outbox)).toEqual(['v0001-claude-file-0a1b2c']);
  });

  it('outbox claude-artifact: the preview over 32 MiB is refused with its size; never the film; the page says PREVIEW', async () => {
    root = scratch('fae-tr-');
    const { dir, version } = syntheticPackage(CLAUDE_ARTIFACT_MAX_BYTES + 1);
    const s = await outbox.stage(version, dir, { target: 'claude-artifact', suffix: 'aaaaaa' }, ctxOf());
    expect(s.refused).toEqual([
      { name: `${ID}-v0001-preview.mp4`, bytes: CLAUDE_ARTIFACT_MAX_BYTES + 1, reason: expect.stringMatching(/larger than the claude-artifact limit of 33554432 B \(32 MiB\)/) },
    ]);
    expect(s.files.map((x) => x.name)).toEqual([`${ID}-v0001-poster.png`, 'index.html']);
    const page = fs.readFileSync(path.join(s.dir, 'index.html'), 'utf8');
    expect(page).toContain('PREVIEW');
    expect(page).toContain('It is not the delivered film');
    expect(page).toContain('A &lt;Title&gt;'); // the title is escaped
    expect(page).not.toContain(`${ID}-v0001-final.mp4`);
    expect(s.files.find((x) => x.name === 'index.html')!.sha256).toBe(sha(page));
    // a preview at the limit is staged
    root && fs.rmSync(path.join(root, 'output'), { recursive: true, force: true });
    const at = syntheticPackage(CLAUDE_ARTIFACT_MAX_BYTES);
    const t = await outbox.stage(at.version, at.dir, { target: 'claude-artifact', suffix: 'bbbbbb' }, ctxOf());
    expect(t.refused).toEqual([]);
    expect(t.files.map((x) => x.name)).toEqual([`${ID}-v0001-preview.mp4`, `${ID}-v0001-poster.png`, 'index.html']);
    expect(fs.readFileSync(path.join(t.dir, 'index.html'), 'utf8')).toMatch(
      /<video controls[^>]*src="testbed-temporal-reference-v0001-preview\.mp4" poster="testbed-temporal-reference-v0001-poster\.png"/,
    );
  });

  it('outbox with nothing it can stage fails and leaves no directory', async () => {
    root = scratch('fae-tr-');
    const { dir, version } = syntheticPackage(CLAUDE_ARTIFACT_MAX_BYTES + 1);
    fs.rmSync(path.join(dir, `${ID}-v0001-poster.png`)); // the manifest lists it; the file is gone (a broken package)
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    m.files = m.files.filter((x: { path: string }) => !x.path.endsWith('-poster.png'));
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
    await expect(outbox.stage(version, dir, { target: 'claude-artifact', suffix: 'cccccc' }, ctxOf())).rejects.toThrow(/nothing to stage for claude-artifact/);
    expect(fs.existsSync(outDir(ID).outbox) ? fs.readdirSync(outDir(ID).outbox) : []).toEqual([]);
  });

  it('github-artifact: from a public repository only manifest.json and qc-report.json, BLOCKED (public repository); from a private one the whole package', async () => {
    root = scratch('fae-tr-');
    const { dir, version } = syntheticPackage();
    const env = { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '4242', GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'owner/repo' };
    const pub = await github.stage(version, dir, { suffix: 'dddddd' }, ctxOf({ ...env, FAE_REPOSITORY_PRIVATE: 'false' }));
    expect(pub.blocked).toBe('public repository');
    expect(pub.files.map((x) => x.name).sort()).toEqual(['manifest.json', 'qc-report.json']);
    expect(pub.refused.map((x) => x.name)).toEqual(expect.arrayContaining([`${ID}-v0001-final.mp4`, `${ID}-v0001-preview.mp4`, `${ID}-v0001-poster.png`]));
    expect(pub.refused.every((x) => /^BLOCKED \(public repository\)/.test(x.reason))).toBe(true);
    expect(pub.location).toMatchObject({ workflowRunId: 4242, url: 'https://github.com/owner/repo/actions/runs/4242', note: expect.stringMatching(/^BLOCKED \(public repository\)/) });
    const priv = await github.stage(version, dir, { suffix: 'eeeeee' }, ctxOf({ ...env, FAE_REPOSITORY_PRIVATE: 'true' }));
    expect(priv.blocked).toBeUndefined();
    expect(priv.refused).toEqual([]);
    expect(priv.files.map((x) => x.name)).toEqual(expect.arrayContaining([`${ID}-v0001-final.mp4`, 'manifest.json', 'qc-report.json']));
    // a malformed run id or server is not made into a URL
    const odd = await github.stage(version, dir, { suffix: 'ffffff' }, ctxOf({ GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '12; rm', GITHUB_SERVER_URL: 'javascript:x', GITHUB_REPOSITORY: 'o/r' }));
    expect(odd.location).not.toHaveProperty('url');
    expect(odd.location).not.toHaveProperty('workflowRunId');
  });
});

describe('transports end to end on a real version', () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-transports-'));
  let f: DeliveryFixture;
  beforeAll(async () => {
    f = await deliveryFixture(path.join(shared, 'film'));
  }, 60_000);
  afterAll(() => fs.rmSync(shared, { recursive: true, force: true }));

  it('outbox claude-file: staged → receipt → sent → confirm → user-confirmed', async () => {
    root = scratch('fae-tr-');
    await register(f, 'final');
    const r = await deliverVersion(ID, { version: 1, transport: outbox, target: 'claude-file', context: ctxOf() });
    const d = r.delivery!;
    expect(d).toMatchObject({ transport: 'outbox', target: 'claude-file', retrieval: { state: 'staged' }, packageDir: expect.stringMatching(new RegExp(`^${ID}/delivery/v0001-`)) });
    expect(d.files.map((x) => path.basename(x.path))).toEqual([`${ID}-v0001-preview.mp4`, `${ID}-v0001-poster.png`, `${ID}-v0001-final.mp4`, 'manifest.json']);
    for (const x of d.files) {
      expect(x.path).toMatch(new RegExp(`^${ID}/outbox/v0001-claude-file-[0-9a-f]{6}/`));
      expect(sha(fs.readFileSync(resolveStoredPath(x.path)))).toBe(x.sha256);
    }
    expect(entry(1).deliveries).toEqual([d]);
    // the agent sent the film with its file tool: its receipt names the staged file's sha256
    const film = d.files.find((x) => x.path.endsWith('-final.mp4'))!;
    await expect(recordReceipt(ID, 1, d.id, { state: 'sent', sentSha256: 'f'.repeat(64) })).rejects.toThrow(/no file of delivery/);
    const sent = await recordReceipt(ID, 1, d.id, { state: 'sent', sentSha256: film.sha256, evidence: 'file card shown' });
    expect(sent.retrieval).toMatchObject({ state: 'sent', sha256Match: true });
    // `fae clean outbox` (ADR-043) keeps the staging while its send is not confirmed
    const staging = resolveStoredPath(d.location.path!);
    expect(path.dirname(staging)).toBe(outDir(ID).outbox);
    const kept = await cleanProject(ID, { categories: new Set(['outbox']) });
    expect(kept.removed).toEqual([]);
    expect(kept.keep.map((i) => [i.path, i.reason])).toEqual([[staging, expect.stringContaining(`its send ${d.id} of v0001 to claude-file is sent, not confirmed yet`)]]);
    // only the person who played it confirms it
    const confirmed = await confirmRetrieval(ID, 1, d.id, { by: 'the-owner', note: 'played it, 2.0 s, the test pattern', sha256: film.sha256 });
    expect(confirmed.retrieval).toMatchObject({ state: 'user-confirmed', by: 'the-owner', sha256Match: true });
    expect(entry(1).deliveries[0].retrieval.state).toBe('user-confirmed');
    // once confirmed, the staging has done its work: `fae clean outbox` removes it; the package and the version stay
    const cleaned = await cleanProject(ID, { categories: new Set(['outbox']) });
    expect(cleaned.removed.map((i) => i.path)).toEqual([staging]);
    expect(fs.existsSync(staging)).toBe(false);
    expect(fs.existsSync(resolveStoredPath(d.packageDir!))).toBe(true);
    expect(fs.existsSync(resolveStoredPath(film.path))).toBe(false);
    expect(sha(fs.readFileSync(path.join(resolveStoredPath(d.packageDir!), path.basename(film.path))))).toBe(film.sha256);
  }, 60_000);

  it('local verify: the package re-hashed and its media decoded in full; a changed copy fails', async () => {
    root = scratch('fae-tr-');
    await register(f, 'final');
    const r = await deliverVersion(ID, { version: 1, transport: local, context: ctxOf() });
    const check = await local.verify!(r.delivery!, r.package.dir);
    expect(check).toEqual({ ok: true, manifestVerified: true, decodeOk: true, framesDecoded: f.fx.timeline.totalFrames, sha256Match: true, problems: [] });
    // a retrieved copy whose film lost its last bytes: neither the hash nor the decode passes
    const copy = path.join(root, 'retrieved');
    fs.cpSync(r.package.dir, copy, { recursive: true });
    const film = path.join(copy, `${ID}-v0001-final.mp4`);
    fs.chmodSync(film, 0o644);
    fs.truncateSync(film, fs.statSync(film).size - 2048);
    const bad = await local.verify!(r.delivery!, copy);
    expect(bad).toMatchObject({ ok: false, manifestVerified: false, sha256Match: false, decodeOk: false });
    expect(bad.problems.join('\n')).toMatch(new RegExp(`changed ${ID}-v0001-final\\.mp4`));
  }, 60_000);

  it('`fae deliver --verify` records automated for a local delivery of that package only where local is available', async () => {
    root = scratch('fae-tr-');
    await register(f, 'final');
    approveFilm(ID, { by: 'archive-desk' });
    const r = await deliverVersion(ID, { version: 1, transport: local, context: ctxOf() });
    const log: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((s: unknown) => void log.push(String(s)));
    // on a cloud container: checked and printed, not recorded
    vi.stubEnv('CLAUDE_CODE_REMOTE', '1');
    await deliverCommand.run(parseArgs(['deliver', '--verify', r.package.dir]));
    expect(process.exitCode).toBe(0);
    expect(log.join('\n')).toMatch(/every file matches manifest\.json and the media decode in full \(\d+ video frames\)/);
    expect(log.join('\n')).not.toMatch(/recorded:/);
    expect(entry(1).deliveries[0].retrieval.state).toBe('staged');
    // on the person's machine: recorded automated, with what was checked
    vi.stubEnv('CLAUDE_CODE_REMOTE', '');
    vi.stubEnv('GITHUB_ACTIONS', '');
    await deliverCommand.run(parseArgs(['deliver', '--verify', r.package.dir]));
    expect(log.join('\n')).toMatch(/recorded: delivery local:.* is automated/);
    expect(entry(1).deliveries[0].retrieval).toMatchObject({ state: 'automated', manifestVerified: true, decodeOk: true, framesDecoded: f.fx.timeline.totalFrames });
    process.exitCode = 0;
  }, 60_000);

  it('a package whose manifest names a film it does not list fails the check (the preview and the poster are not the film)', async () => {
    root = scratch('fae-tr-');
    await register(f, 'final');
    const r = await deliverVersion(ID, { version: 1 });
    const copy = path.join(root, 'retrieved');
    fs.cpSync(r.package.dir, copy, { recursive: true });
    const film = `${ID}-v0001-final.mp4`;
    fs.chmodSync(path.join(copy, film), 0o644);
    fs.rmSync(path.join(copy, film));
    const mf = path.join(copy, 'manifest.json');
    fs.chmodSync(mf, 0o644);
    const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
    m.files = m.files.filter((x: { path: string }) => x.path !== film);
    fs.writeFileSync(mf, JSON.stringify(m, null, 2));
    expect(m.film.file).toBe(film);
    const check = await retrievalCheck(copy);
    expect(check).toMatchObject({ ok: false, manifestVerified: true, decodeOk: false });
    expect(check.problems.join('\n')).toMatch(new RegExp(`the film ${ID}-v0001-final\\.mp4 that manifest\\.json names is not among its files`));
  }, 60_000);

  it('`fae deliver --verify` of a local package that changed after delivery (its manifest rewritten to match) fails and records nothing', async () => {
    root = scratch('fae-tr-');
    await register(f, 'final');
    const r = await deliverVersion(ID, { version: 1, transport: local, context: ctxOf() });
    const delivered = r.delivery!.manifestSha256;
    const now = rewriteInPackage(r.package.dir, 'README.md');
    expect(now).not.toBe(delivered);
    vi.stubEnv('CLAUDE_CODE_REMOTE', '');
    vi.stubEnv('GITHUB_ACTIONS', '');
    const log: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((s: unknown) => void log.push(String(s)));
    try {
      await deliverCommand.run(parseArgs(['deliver', '--verify', r.package.dir]));
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = 0;
    }
    expect(log.join('\n')).toMatch(/not the .* that delivery local:\S+ recorded: the package changed after it was delivered/);
    expect(log.join('\n')).not.toMatch(/recorded: delivery/);
    expect(entry(1).deliveries[0].retrieval.state).toBe('staged');
    expect(fileSha256(path.join(r.package.dir, 'manifest.json'))).toBe(now);
  }, 60_000);

  it('`fae deliver` prints "staged for …; retrieval not verified", never "available for download"; a value after a space is refused', async () => {
    root = scratch('fae-tr-');
    await register(f, 'final');
    vi.stubEnv('CLAUDE_CODE_REMOTE', '');
    vi.stubEnv('GITHUB_ACTIONS', '');
    const log: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((s: unknown) => void log.push(String(s)));
    await deliverCommand.run(parseArgs(['deliver', ID, '--version=1', '--transport=local']));
    const out = log.join('\n');
    expect(out).toContain('staged for local; retrieval not verified');
    // the person needs the folder and the manifest's SHA-256 (printed only, never recorded)
    expect(out).toMatch(/^manifest\.json sha256 [0-9a-f]{64}$/m);
    expect(out).toMatch(new RegExp(`^folder: ${path.join(root, 'output', ID, 'delivery').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/v0001-`, 'm'));
    expect(out).not.toMatch(/available for download/i);
    expect(out).toMatch(/delivery local:\S+ /);
    expect(out).toMatch(/fae catalogue confirm testbed-temporal-reference v1 --delivery=local:\S+ --note/); // the id is filled in
    await expect(deliverCommand.run(parseArgs(['deliver', ID, '--version', '1']))).rejects.toThrow(/--version takes a value: write --version=<value>/);
    await expect(deliverCommand.run(parseArgs(['deliver', ID, '--transport=ftp']))).rejects.toThrow(/unknown transport "ftp"/);
    // without a transport: a package, and nothing recorded
    log.length = 0;
    await deliverCommand.run(parseArgs(['deliver', ID, '--json']));
    const j = JSON.parse(log.join('\n'));
    expect(j).toMatchObject({ kind: 'version', version: 1, package: { reused: true } });
    expect(j).not.toHaveProperty('delivery');
    expect(JSON.stringify(j)).not.toContain(root);
    expect(entry(1).deliveries).toHaveLength(1);
  }, 60_000);
});
