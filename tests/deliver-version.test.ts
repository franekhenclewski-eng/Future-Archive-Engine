/**
 * Delivery by catalogue version (src/pipeline/deliver.ts deliverVersion, docs/production/adr/ADR-041-delivery-transports.md):
 * a package is built from a version directory into a new delivery/v<NNNN>-<time>-<6 hex>/, of the version asked for
 * while a newer one exists; its version files are hard links, every file is read-only and verifyDelivery is clean. A
 * delivered package never changes: the same inputs reuse it unchanged (inode, mtime, manifest.json SHA-256), other
 * inputs or a changed package get a new one beside it. Nothing is written while a run holds the run lock, for a
 * superseded or missing version, for a version directory that is not what was registered, or for a transport that
 * cannot deliver here. batch 1's `deliver` of the last film now takes the run lock too.
 *
 * Real films (the two-shot fixture, ffmpeg), no renderer. Every production is a scratch copy (FAE_PROJECTS_DIR +
 * FAE_OUTPUT_DIR), never projects/.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { outDir, paths, projectDir } from '../src/core/paths.js';
import { summarize, writeReport } from '../src/engines/qc/report.js';
import { approveFilm } from '../src/cli/commands/approve.js';
import { catalogueFile, filmOf, resolveStoredPath, storedPath, versionDirOf } from '../src/pipeline/catalogue.js';
import { DELIVERY_PACKAGE_SCHEMA, TransportUnavailableError, deliver, deliverVersion, packageVersion, verifyDelivery, versionPackageName } from '../src/pipeline/deliver.js';
import { CommandNotAllowedError } from '../src/pipeline/lifecycle.js';
import { fileSha256, updateRecord } from '../src/pipeline/production.js';
import { TRANSPORTS } from '../src/pipeline/transports/index.js';
import type { TransportContext } from '../src/pipeline/transports/types.js';
import { parseArgs } from '../src/cli/args.js';
import { command as deliverCommand } from '../src/cli/commands/deliver.js';
import { ID, cat, deliveryFixture, entry, holdRunLock, register, rewriteInPackage, scratch, snapshot, type DeliveryFixture } from './delivery-fixtures.js';

const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-deliver-version-'));
let f: DeliveryFixture;
beforeAll(async () => {
  f = await deliveryFixture(path.join(shared, 'film'));
}, 60_000);
afterAll(() => fs.rmSync(shared, { recursive: true, force: true }));

let root: string;
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

const by = { by: 'archive-desk' };
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
/** `local` as on the person's machine (no cloud container, no CI), whatever this process runs in */
const onTheMac = (): TransportContext => ({ env: {}, outputDir: path.join(root, 'output'), workDir: root });

describe('deliver by version: the package', () => {
  it('builds a package of v1 while v2 exists: the version files linked, every file read-only, verifyDelivery clean; nothing recorded without a transport', async () => {
    root = scratch('fae-dv-');
    await register(f, 'final'); // v1
    approveFilm(ID, by); // v1 approved
    await register(f, 'final'); // v2 in review; v1 stays approved
    expect(cat().entries.map((e) => [e.version, e.status])).toEqual([
      [1, 'approved'],
      [2, 'review'],
    ]);
    const r = await deliverVersion(ID, { version: 1 });
    expect(r).toMatchObject({ project: ID, version: 1, quality: 'final', status: 'approved', package: { reused: false } });
    const dir = r.package.dir;
    expect(r.package.name).toMatch(/^v0001-\d{8}T\d{6}Z-[0-9a-f]{6}$/);
    expect(packageVersion(r.package.name)).toBe(1);
    expect(path.dirname(dir)).toBe(path.join(outDir(ID).base, 'delivery'));
    expect(verifyDelivery(dir).problems).toEqual([]);

    // what it is: version 1's film, not version 2's
    const v1 = entry(1);
    const m = readJson(path.join(dir, 'manifest.json'));
    expect(m).toMatchObject({ schema: DELIVERY_PACKAGE_SCHEMA, project: ID, version: 1, versionManifestSha256: v1.manifestSha256, quality: 'final', status: 'approved', runId: v1.runId });
    expect(m.film).toMatchObject({ file: `${ID}-v0001-final.mp4`, sha256: filmOf(v1)!.sha256 });
    expect(filmOf(v1)!.sha256).not.toBe(filmOf(entry(2))!.sha256);
    expect(m.package).toMatchObject({ name: r.package.name, key: expect.stringMatching(/\S/) });
    expect(m.states).toMatchObject({ approval: { state: 'approved', by: 'archive-desk' }, technical: 'pass' });

    // the version directory's files are hard links in the package; its manifest is there as version-manifest.json
    const vdir = resolveStoredPath(versionDirOf(v1)!);
    const versionFiles = fs.readdirSync(vdir).filter((n) => n !== 'manifest.json');
    expect(versionFiles).toEqual(expect.arrayContaining([`${ID}-v0001-final.mp4`, `${ID}-v0001-preview.mp4`, `${ID}-v0001-poster.png`, 'qc-report.json']));
    for (const n of versionFiles) expect(fs.statSync(path.join(dir, n)).ino, n).toBe(fs.statSync(path.join(vdir, n)).ino);
    expect(fileSha256(path.join(dir, 'version-manifest.json'))).toBe(v1.manifestSha256);
    expect(fs.readdirSync(dir)).toEqual(expect.arrayContaining(['project.json', 'script.md', 'README.md', 'states.json', 'audio-report.md', 'version-manifest.json', 'manifest.json']));
    for (const n of fs.readdirSync(dir)) expect(fs.statSync(path.join(dir, n)).mode & 0o222, n).toBe(0);
    // no absolute path of this machine in what the package says
    for (const n of ['manifest.json', 'README.md', 'states.json']) expect(fs.readFileSync(path.join(dir, n), 'utf8'), n).not.toContain(root);

    // without a transport nothing is recorded as a delivery
    expect(entry(1).deliveries).toEqual([]);
    // the default is the approved version (not the newer one in review), and the same inputs give the same package
    const again = await deliverVersion(ID);
    expect(again).toMatchObject({ version: 1, package: { reused: true, dir } });
  }, 60_000);

  // Regression (Graphify review of 3c4d82f, pull request 19): delivery looked for the version in this run's output
  // directory alone, so a version `fae catalogue verify` finds where it was registered was refused as not present.
  // Output directories inside the checkout are recorded relative to it; this checkout is the scratch root here.
  it('delivers a version registered in another output directory of the checkout: its files from there, the package in this one', async () => {
    root = scratch('fae-dv-');
    const checkout = paths.root;
    paths.root = root;
    try {
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out-repeat'));
      await register(f, 'final');
      const vdir = resolveStoredPath(versionDirOf(entry(1))!);
      const timing = JSON.stringify({ runId: entry(1).runId, lines: [] });
      fs.writeFileSync(path.join(outDir(ID).base, 'timing.json'), timing);
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out'));
      const r = await deliverVersion(ID, { version: 1, transport: TRANSPORTS.local, context: { ...onTheMac(), outputDir: paths.output } });
      expect(r).toMatchObject({ version: 1, package: { reused: false }, staged: { transport: 'local' } });
      expect(path.dirname(r.package.dir)).toBe(path.join(root, 'out', ID, 'delivery'));
      expect(verifyDelivery(r.package.dir).problems).toEqual([]);
      const film = `${ID}-v0001-final.mp4`;
      expect(fs.statSync(path.join(r.package.dir, film)).ino).toBe(fs.statSync(path.join(vdir, film)).ino);
      expect(fs.readFileSync(path.join(r.package.dir, 'timing.json'), 'utf8'), 'the timing of the run that made it').toBe(timing);
      // what the catalogue records of the package is found from this run's output directory
      const d = entry(1).deliveries[0];
      expect(resolveStoredPath(d.packageDir!)).toBe(r.package.dir);
      expect((await deliverVersion(ID, { version: 1 })).package).toMatchObject({ reused: true, dir: r.package.dir });
    } finally {
      paths.root = checkout;
    }
  }, 60_000);

  it('a second delivery of v1 leaves the first package as it was (inode, mtime, manifest.json sha256); other inputs get a new package beside it', async () => {
    root = scratch('fae-dv-');
    await register(f, 'final');
    approveFilm(ID, by);
    const first = await deliverVersion(ID, { version: 1, transport: TRANSPORTS.local, context: onTheMac() });
    const before = snapshot(first.package.dir);
    const dirStat = fs.statSync(first.package.dir);
    await new Promise((r) => setTimeout(r, 30)); // a rewrite now would show in the mtimes

    // the same inputs, another transport's delivery: the package is reused, untouched
    const second = await deliverVersion(ID, { version: 1, transport: TRANSPORTS.local, context: onTheMac() });
    expect(second.package).toMatchObject({ reused: true, dir: first.package.dir, manifestSha256: first.package.manifestSha256 });
    expect(snapshot(first.package.dir)).toEqual(before);

    // other inputs (the spec as it is now changed): a new package; the first stays exactly as it was
    fs.appendFileSync(path.join(projectDir(ID), 'project.json'), '\n');
    const third = await deliverVersion(ID, { version: 1 });
    expect(third.package.reused).toBe(false);
    expect(third.package.dir).not.toBe(first.package.dir);
    expect(snapshot(first.package.dir)).toEqual(before);
    expect(fs.statSync(first.package.dir).ino).toBe(dirStat.ino);
    expect(fileSha256(path.join(first.package.dir, 'manifest.json'))).toBe(first.package.manifestSha256);
    expect(verifyDelivery(first.package.dir).problems).toEqual([]);
    expect(verifyDelivery(third.package.dir).problems).toEqual([]);
    // the version's film is the same inode in both packages
    const film = `${ID}-v0001-final.mp4`;
    expect(fs.statSync(path.join(third.package.dir, film)).ino).toBe(fs.statSync(path.join(first.package.dir, film)).ino);

    // the two deliveries are recorded staged, each naming the package and its manifest's sha256, with relative paths
    const ds = entry(1).deliveries;
    expect(ds.map((d) => [d.transport, d.retrieval.state, d.packageDir, d.manifestSha256])).toEqual([
      ['local', 'staged', storedPath(first.package.dir), first.package.manifestSha256],
      ['local', 'staged', storedPath(first.package.dir), first.package.manifestSha256],
    ]);
    expect(ds[0].id).not.toBe(ds[1].id);
    expect(ds[0].id).toMatch(/^local:\d{4}-\d\d-\d\dT[\d:.]+Z:[0-9a-f]{6}$/);
    expect(JSON.stringify(cat())).not.toContain(root);
  }, 60_000);

  it('a package whose files changed is neither reused nor repaired: a new one is built beside it', async () => {
    root = scratch('fae-dv-');
    await register(f, 'final');
    const first = await deliverVersion(ID, { version: 1 });
    const readme = path.join(first.package.dir, 'README.md');
    fs.chmodSync(readme, 0o644);
    fs.appendFileSync(readme, 'changed after delivery\n');
    const second = await deliverVersion(ID, { version: 1 });
    expect(second.package.reused).toBe(false);
    expect(second.package.dir).not.toBe(first.package.dir);
    expect(fs.readFileSync(readme, 'utf8')).toContain('changed after delivery'); // left as it was found
    expect(verifyDelivery(first.package.dir).problems.map((p) => [p.issue, p.path])).toEqual([['changed', 'README.md']]);
    expect(verifyDelivery(second.package.dir).problems).toEqual([]);
  }, 60_000);

  it('a package whose files and manifest.json were both rewritten is not reused (its files are not what the inputs make)', async () => {
    root = scratch('fae-dv-');
    await register(f, 'final');
    const first = await deliverVersion(ID, { version: 1 });
    const key = readJson(path.join(first.package.dir, 'manifest.json')).package.key;
    const sha = rewriteInPackage(first.package.dir, 'README.md');
    // consistent: the re-hash finds nothing wrong, and the key the package carries is unchanged
    expect(verifyDelivery(first.package.dir).problems).toEqual([]);
    expect(readJson(path.join(first.package.dir, 'manifest.json')).package.key).toBe(key);
    const second = await deliverVersion(ID, { version: 1 });
    expect(second.package.reused).toBe(false);
    expect(second.package.dir).not.toBe(first.package.dir);
    expect(fileSha256(path.join(first.package.dir, 'manifest.json'))).toBe(sha); // left as it was found
    expect(fs.readFileSync(path.join(second.package.dir, 'README.md'), 'utf8')).not.toContain('changed after delivery');
    // the new package is what the inputs make: the next delivery reuses it
    expect((await deliverVersion(ID, { version: 1 })).package).toMatchObject({ reused: true, dir: second.package.dir });
  }, 60_000);

  // Regression (X19 O4, scenario evidence): the version directory and its delivery package held qc/report.json and
  // report.md as QC wrote them, with the film's and the previews' absolute local paths (3 in the JSON, 1 in the Markdown);
  // the GitHub artifact transport uploads qc-report.json, also from a public repository.
  it("holds a QC report that names the film as the package does and no local directory (the version's and the package's)", async () => {
    root = scratch('fae-dv-');
    // the report as the QC stage writes it in qc/ (summarize + writeReport), from absolute paths
    const qcDir = path.join(outDir(ID).base, 'qc-of-the-run');
    fs.mkdirSync(qcDir, { recursive: true });
    const film = path.join(outDir(ID).final, `${ID}.high.mp4`);
    const previews = { contactSheet: path.join(qcDir, 'contact-sheet.jpg'), thumbnail: path.join(qcDir, 'thumbnail.jpg'), waveform: path.join(qcDir, 'waveform.png') };
    for (const p of Object.values(previews)) fs.writeFileSync(p, 'a preview');
    // the continuity check's data names the resolution file it merged by its absolute path (character-qc.ts
    // runContinuity: resolution.file is <qc>/continuity.json)
    const resolution = { merged: true, file: path.join(qcDir, 'continuity.json'), shots: 2 };
    const checks = [
      { id: 'captions', title: 'Captions', status: 'pass' as const, detail: `read ${film.replace(/\.mp4$/, '.srt')}` },
      { id: 'continuity', title: 'Continuity', status: 'pass' as const, detail: 'resolution: 2 shot(s) of continuity.json merged', data: { resolution, films: [film] } },
    ];
    writeReport(summarize(f.fx.spec, film, checks, previews), qcDir);
    expect(readJson(path.join(qcDir, 'report.json')).checks[1].data.resolution.file).toBe(`$FAE_OUTPUT_DIR/${ID}/qc-of-the-run/continuity.json`);
    expect(readJson(path.join(qcDir, 'report.json')).file).toBe(`$FAE_OUTPUT_DIR/${ID}/final/${ID}.high.mp4`);
    await register(f, 'high', { qcDir });
    const r = await deliverVersion(ID, { version: 1 });
    const name = `${ID}-v0001-high.mp4`;
    for (const dir of [resolveStoredPath(versionDirOf(entry(1))!), r.package.dir]) {
      const json = fs.readFileSync(path.join(dir, 'qc-report.json'), 'utf8');
      const md = fs.readFileSync(path.join(dir, 'qc-report.md'), 'utf8');
      for (const text of [json, md]) expect(text, dir).not.toContain(root);
      const rep = JSON.parse(json);
      expect(rep.file).toBe(name);
      expect(fs.existsSync(path.join(dir, name))).toBe(true);
      expect(rep.previews).toEqual({ contactSheet: 'contact-sheet.jpg', thumbnail: 'thumbnail.jpg', waveform: 'waveform.png' });
      expect(rep.checks[0].detail).toBe(`read $FAE_OUTPUT_DIR/${ID}/final/${ID}.high.srt`);
      // Regression (review of X19 O4): a check's data kept its local paths (the continuity resolution file)
      expect(rep.checks[1].data).toEqual({ resolution: { ...resolution, file: `$FAE_OUTPUT_DIR/${ID}/qc-of-the-run/continuity.json` }, films: [name] });
      expect(md).toContain(`- File: \`${name}\``);
    }
    // the version records the report it holds; the package verifies
    expect(entry(1).qc.reportSha256).toBe(fileSha256(path.join(r.package.dir, 'qc-report.json')));
    expect(verifyDelivery(r.package.dir).problems).toEqual([]);
  });

  it('names every package anew: the version, the time and a random suffix', () => {
    const at = new Date('2026-12-18T19:04:05.678Z');
    expect(versionPackageName(7, at, 'a1b2c3')).toBe('v0007-20261218T190405Z-a1b2c3');
    expect(() => versionPackageName(7, at, '../x')).toThrow(/invalid package suffix/);
    expect(packageVersion('v0007-20261218T190405Z-a1b2c3')).toBe(7);
    expect(packageVersion('final-2026-12-15T19-54-40-347Z')).toBeUndefined(); // batch 1's package of a run
    expect(packageVersion('.v0007-20261218T190405Z-a1b2c3.tmp-12')).toBeUndefined();
  });
});

describe('deliver by version: refusals write nothing', () => {
  it('an id that is not a plain name is refused before any directory is made for it', async () => {
    root = scratch('fae-dv-');
    for (const bad of ['../escaped', 'x/../../escaped-too']) {
      expect(() => deliver(bad)).toThrow(/Invalid project id/);
      await expect(deliverVersion(bad)).rejects.toThrow(/Invalid project id/);
    }
    // nothing beside the scratch output directory (output/../escaped would be root/escaped)
    expect(fs.readdirSync(root).sort()).toEqual(['projects']);
  });

  it("`fae deliver <id>` of a production whose versions are all QC-failed is refused, not given batch 1's package of that film", async () => {
    root = scratch('fae-dv-');
    await register(f, 'final', { qc: { status: 'fail', production: { state: 'blocked', blockers: ['QC FAIL'] }, qcEngine: 'qc@1.0.0' } });
    expect(entry(1).status).toBe('qc-failed');
    // a last film batch 1's deliver could package: the history run names the working film, the QC report is for it
    const o = outDir(ID);
    const film = path.join(o.final, `${ID}.mp4`);
    fs.writeFileSync(path.join(o.qc, 'report.json'), JSON.stringify({ ...readJson(path.join(o.qc, 'report.json')), file: film }));
    await updateRecord(
      ID,
      (r) =>
        void r.history.push({
          runId: 'run-last',
          startedAt: '2026-12-18T19:00:00.000Z',
          finishedAt: '2026-12-18T19:01:00.000Z',
          status: 'succeeded',
          quality: 'final',
          stages: {},
          qc: 'fail',
          output: { file: film, sha256: fileSha256(film), bytes: fs.statSync(film).size, duration: 2 },
        }),
    );
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const e = await deliverCommand.run(parseArgs(['deliver', ID])).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CommandNotAllowedError);
    expect((e as Error).message).toMatch(/no version in review or approved to deliver \(versions: v0001 final qc-failed\)/);
    expect(fs.existsSync(path.join(o.base, 'delivery'))).toBe(false);
  }, 60_000);

  /** what a refused delivery must leave as it was */
  const state = () => [
    fs.existsSync(path.join(outDir(ID).base, 'delivery'))
      ? fs
          .readdirSync(path.join(outDir(ID).base, 'delivery'))
          .sort()
          .join(',')
      : '-',
    fs.readFileSync(catalogueFile(ID), 'utf8'),
  ];

  it('a run in progress (the run lock held): refused, naming the holder', async () => {
    root = scratch('fae-dv-');
    await register(f, 'final');
    const before = state();
    const release = holdRunLock();
    try {
      const e = await deliverVersion(ID, { version: 1 }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(CommandNotAllowedError);
      expect((e as Error).message).toMatch(/a run is in progress \(pid \d+ on .+, since the test\)/);
    } finally {
      release();
    }
    expect(state()).toEqual(before);
  }, 60_000);

  it("batch 1's deliver of the last film takes the run lock too", async () => {
    root = scratch('fae-dv-');
    await register(f, 'final');
    // a last film batch 1's deliver can package: the history run names the working film and the QC report is for it
    // (without the lock check, deliver builds a package here while the run holds the lock)
    const o = outDir(ID);
    const film = path.join(o.final, `${ID}.mp4`);
    fs.writeFileSync(path.join(o.qc, 'report.json'), JSON.stringify({ ...readJson(path.join(o.qc, 'report.json')), file: film }));
    await updateRecord(
      ID,
      (r) =>
        void r.history.push({
          runId: 'run-last',
          startedAt: '2026-12-18T19:00:00.000Z',
          finishedAt: '2026-12-18T19:01:00.000Z',
          status: 'succeeded',
          quality: 'final',
          stages: {},
          qc: 'pass',
          output: { file: film, sha256: fileSha256(film), bytes: fs.statSync(film).size, duration: 2 },
        }),
    );
    const release = holdRunLock();
    try {
      expect(() => deliver(ID)).toThrow(CommandNotAllowedError);
      expect(() => deliver(ID)).toThrow(/a run is in progress/);
    } finally {
      release();
    }
    expect(fs.existsSync(path.join(outDir(ID).base, 'delivery'))).toBe(false);
  }, 60_000);

  it('a superseded or missing version, a version directory that changed, and a target without a transport are refused', async () => {
    root = scratch('fae-dv-');
    await register(f, 'final'); // v1
    await register(f, 'final'); // v2 supersedes v1 (neither approved)
    expect(cat().entries.map((e) => e.status)).toEqual(['superseded', 'review']);
    const before = state();
    await expect(deliverVersion(ID, { version: 1 })).rejects.toThrow(/superseded/);
    await expect(deliverVersion(ID, { version: 9 })).rejects.toThrow(/has no version 9/);
    await expect(deliverVersion(ID, { target: 'claude-file' })).rejects.toThrow(/give the transport too/);
    expect(state()).toEqual(before);
    // a file added to the version directory: it is not what was registered
    const vdir = resolveStoredPath(versionDirOf(entry(2))!);
    fs.writeFileSync(path.join(vdir, 'extra.txt'), 'not registered');
    await expect(deliverVersion(ID, { version: 2 })).rejects.toThrow(/is not what was registered \(extra extra\.txt\)/);
    expect(state()).toEqual(before);
  }, 60_000);

  it('a transport that cannot deliver here is refused before anything is built', async () => {
    root = scratch('fae-dv-');
    await register(f, 'final');
    const before = state();
    const cloud: TransportContext = { env: { CLAUDE_CODE_REMOTE: 'true' }, outputDir: path.join(root, 'output'), workDir: root };
    const e = await deliverVersion(ID, { version: 1, transport: TRANSPORTS.local, context: cloud }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TransportUnavailableError);
    expect((e as Error).message).toMatch(/transport local is not available here: this is a cloud container/);
    const outside: TransportContext = { env: {}, outputDir: path.join(root, 'output'), workDir: path.join(root, 'elsewhere') };
    fs.mkdirSync(outside.workDir);
    await expect(deliverVersion(ID, { version: 1, transport: TRANSPORTS.outbox, target: 'claude-file', context: outside })).rejects.toThrow(/outside the repository working directory/);
    await expect(deliverVersion(ID, { version: 1, transport: TRANSPORTS['github-artifact'], context: onTheMac() })).rejects.toThrow(/CI delivery job only/);
    expect(state()).toEqual(before);
  }, 60_000);
});
