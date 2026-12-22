/**
 * The output catalogue (src/pipeline/catalogue.ts, ADR-040) on a tiny real film in a scratch projects tree
 * (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR, never projects/): version numbers are monotonic and never reused, across
 * concurrent registrations and processes; a version directory is published once, read-only, and never overwritten; the
 * film is a hard link (a verified copy where there are none) and everything else a copy; immutable fields are refused
 * with the field named; pinned versions and finals are never pruned; verify reports what changed and never rewrites a
 * hash; orphan directories are reported, never adopted; a protected production keeps its catalogue out of git.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { outDir, paths, projectDir } from '../src/core/paths.js';
import { parseArgs } from '../src/cli/args.js';
import { checkCatalogues, command as catalogueCommand, underRunLock, valueOpt, verificationLines, versionDetail } from '../src/cli/commands/catalogue.js';
import {
  CATALOGUE_SCHEMA,
  CATALOGUE_STATUSES,
  CatalogueImmutableFieldError,
  CatalogueInvariantError,
  IllegalVersionTransitionError,
  OUTPUT_MANIFEST_SCHEMA,
  VERSION_TRANSITIONS,
  VersionExistsError,
  approvedFinals,
  approveVersion,
  assertCatalogueChange,
  backfill,
  catalogueFile,
  checkCatalogue,
  confirmRetrieval,
  emptyCatalogue,
  filmOf,
  findOrphans,
  listCatalogues,
  localCatalogue,
  outputRootOf,
  parseCatalogue,
  parseVersion,
  pinned,
  pruneVersionBytes,
  readCatalogue,
  recordDelivery,
  recordReceipt,
  registerVersion,
  resolveStoredPath,
  storedPath,
  transitionVersion,
  updateCatalogue,
  verifyFile,
  verifyVersion,
  versionDirName,
  versionDirOf,
  versionFileNames,
  versionOf,
  type CatalogueEntry,
  type CatalogueFile,
  type CatalogueStatus,
  type RegisterDeps,
  type RegisterInput,
} from '../src/pipeline/catalogue.js';
import { DIR_LOCK_FILE, processStart } from '../src/pipeline/dir-lock.js';
import { planClean } from '../src/pipeline/clean.js';
import { DRAFT_HISTORY_KEEP } from '../src/pipeline/draft-history.js';
import type { FilmFacts } from '../src/pipeline/derive.js';
import { verifyDelivery } from '../src/pipeline/deliver.js';
import { fileSha256, RECORD_LOCK_PREFIX, recordFile, updateRecord, type HistoryEntry } from '../src/pipeline/production.js';
import type { QualityName } from '../src/engines/render/index.js';
import { composeFixture, FIXTURE_PROJECT, type ComposedFixture } from './film-fixtures.js';

const REPO = path.join(import.meta.dirname, '..');
const ID = FIXTURE_PROJECT;
const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-catalogue-film-'));
afterAll(() => fs.rmSync(shared, { recursive: true, force: true }));

let fx: ComposedFixture;
let facts: FilmFacts;
/** the same film with another comment tag: other bytes, the same picture */
let otherFilm: string;
beforeAll(async () => {
  fx = await composeFixture(path.join(shared, 'film'), { encode: 'review' });
  facts = { width: fx.spec.format.width, height: fx.spec.format.height, fps: fx.timeline.fps, duration: fx.timeline.duration, frames: fx.timeline.totalFrames, audio: 'mix' };
  otherFilm = path.join(shared, 'other.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', fx.film, '-c', 'copy', '-movflags', '+faststart', '-metadata', 'comment=a second film', otherFilm]);
}, 60_000);

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-catalogue-'));
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
  fs.mkdirSync(path.join(root, 'projects', ID), { recursive: true });
  fs.writeFileSync(path.join(root, 'projects', ID, 'project.json'), JSON.stringify(fx.spec, null, 2));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = undefined;
  fs.rmSync(root, { recursive: true, force: true });
});

/** the working copy of a quality's film, as the compose stage names it */
const workingCopy = (quality: QualityName, id = ID) => path.join(outDir(id).final, quality === 'final' ? `${id}.mp4` : `${id}.${quality}.mp4`);

/** Put `source` in final/ as compose does: a new file renamed over the working copy (a new inode every time). */
function compose(quality: QualityName, source = fx.film, id = ID): string {
  const file = workingCopy(quality, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${Math.random().toString(16).slice(2)}`;
  fs.copyFileSync(source, tmp);
  fs.renameSync(tmp, file);
  return file;
}

/** the QC directory of a run: its report and contact sheet (the files a version copies) */
function writeQc(id = ID): string {
  const dir = outDir(id).qc;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ status: 'pass', checks: [] }));
  fs.writeFileSync(path.join(dir, 'report.md'), '# QC\n');
  fs.writeFileSync(path.join(dir, 'contact-sheet.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  return dir;
}

const AT = '2026-01-02T03:04:05.000Z';
const notDerived = (preset: 'preview-h264@1.0.0' | 'poster@1.0.0') => async (_film: string, out: string) => ({ preset, file: out, ok: false, reason: 'not derived in this test' });
/** registrations that skip the preview and the poster (their own tests derive them): the version records them missing */
const FAST: RegisterDeps = { derivePreview: notDerived('preview-h264@1.0.0'), derivePoster: notDerived('poster@1.0.0') };

let runs = 0;
function input(o: Partial<RegisterInput> & { quality?: QualityName; source?: string } = {}): RegisterInput {
  const { source, ...rest } = o;
  const quality = o.quality ?? 'draft';
  const project = o.project ?? ID;
  const file = o.film?.file ?? compose(quality, source, project);
  return {
    project,
    title: 'The Catalogue Test',
    archiveNumber: 900,
    runId: `run-${String(++runs).padStart(3, '0')}`,
    createdAt: AT,
    completedAt: AT,
    quality,
    profile: { version: '1.0.0', hash: 'profilehash' },
    shots: [{ id: 'S01', environment: 'lab', backend: 'threejs', frames: 30, key: 'key-s01', intermediateSha256: 'a'.repeat(64) }],
    specHash: 'spec-hash-1',
    scriptApproved: false,
    narration: null,
    audio: { present: true, integratedLufs: -14.2 },
    engine: { engine: '0.16.0', git: 'abc1234', dirty: false, runtime: 'runtimehash', node: 'v22', engines: { qc: '1.0.0' } },
    encoder: {
      ffmpeg: 'ffmpeg test',
      buildconfHash: '0123456789abcdef',
      license: 'GPL-2.0-or-later',
      path: 'ffmpeg',
      video: 'review-h264@1.0.0',
      args: [],
      audio: 'audio-aac@1.0.0',
      color: 'legacy',
      metadataTags: false,
    },
    qc: { status: 'pass', production: { state: 'ready-for-review', blockers: [] }, qcEngine: 'qc@1.0.0' },
    film: { file, sha256: fileSha256(file), validation: { ok: true, at: AT, version: 'video-validation@1.0.0', failed: [] }, facts },
    ...rest,
  };
}
const register = (o: Parameters<typeof input>[0] = {}, deps: RegisterDeps = FAST) => registerVersion(input(o), deps);
const cat = (id = ID): CatalogueFile => readCatalogue(id)!;
const versionDir = (version: number, quality: QualityName, id = ID) => path.join(outDir(id).outputs, versionDirName(version, quality));
const modeOf = (file: string) => fs.statSync(file).mode & 0o777;
const statuses = () => Object.fromEntries(cat().entries.map((e) => [e.version, e.status]));

/** a history entry of the run that made a version, as the register stage records it */
const historyOf = (e: CatalogueEntry): HistoryEntry => ({
  runId: e.runId,
  startedAt: e.createdAt,
  status: 'succeeded',
  quality: e.quality,
  stages: {},
  qc: e.qc.status,
  output: { file: 'film.mp4', sha256: filmOf(e)!.sha256, bytes: filmOf(e)!.bytes, duration: 2, version: e.version },
});

describe('version transitions', () => {
  it('allows exactly the transitions of VERSION_TRANSITIONS, and records each in the status history', () => {
    expect(CATALOGUE_STATUSES).toEqual(['review', 'qc-failed', 'approved', 'superseded']);
    expect(VERSION_TRANSITIONS).toEqual({ new: ['review', 'qc-failed'], review: ['approved', 'superseded'], approved: ['superseded'], 'qc-failed': ['superseded'], superseded: [] });
    const fresh = () => ({ version: 3, status: 'review' as CatalogueStatus, statusHistory: [] as CatalogueEntry['statusHistory'] });
    for (const from of [null, ...CATALOGUE_STATUSES])
      for (const to of CATALOGUE_STATUSES) {
        const e = fresh();
        if (from) {
          // reach `from` along the table
          const steps: CatalogueStatus[] = from === 'review' || from === 'qc-failed' ? [from] : from === 'approved' ? ['review', 'approved'] : ['review', 'superseded'];
          for (const s of steps) transitionVersion(e, s, 'setup', { at: AT });
        }
        const allowed = VERSION_TRANSITIONS[from ?? 'new'].includes(to);
        const before = structuredClone(e);
        if (allowed) {
          transitionVersion(e, to, 'because', { at: AT, by: 'tester' });
          expect(e.status).toBe(to);
          expect(e.statusHistory.at(-1)).toEqual({ from, to, at: AT, by: 'tester', reason: 'because' });
        } else {
          expect(() => transitionVersion(e, to, 'because'), `${from} → ${to}`).toThrow(IllegalVersionTransitionError);
          expect(e).toEqual(before);
        }
      }
  });

  it('approveVersion approves a version in review, supersedes the one approved before, and keeps an approval already given', () => {
    const c = emptyCatalogue(ID);
    for (const version of [1, 2, 3]) {
      const e = { version, status: 'review', statusHistory: [], deliveries: [], outputs: [] } as unknown as CatalogueEntry;
      transitionVersion(e, 'review', 'registered', { at: AT });
      c.entries.push(e);
    }
    const first = approveVersion(c, 1, { by: 'desk', at: AT, hash: 'h1', note: 'looks right' });
    expect(first).toMatchObject({ superseded: [], already: false });
    expect(c.entries[0]).toMatchObject({ status: 'approved', approval: { by: 'desk', at: AT, hash: 'h1', note: 'looks right' } });
    expect(c.entries[0].statusHistory.at(-1)).toMatchObject({ from: 'review', to: 'approved', by: 'desk', reason: 'approved: looks right' });
    // approved again: nothing changes
    const again = approveVersion(c, 1, { by: 'someone-else', at: '2027-01-01T00:00:00.000Z', hash: 'h1' });
    expect(again).toMatchObject({ already: true, superseded: [] });
    expect(c.entries[0].approval).toEqual({ by: 'desk', at: AT, hash: 'h1', note: 'looks right' });
    expect(c.entries[0].statusHistory).toHaveLength(2);
    // another version approved: the first is superseded, never two approved
    expect(approveVersion(c, 3, { by: 'desk', at: AT, hash: 'h3' })).toMatchObject({ superseded: [1], already: false });
    expect(c.entries.map((e) => e.status)).toEqual(['superseded', 'review', 'approved']);
    expect(c.entries[2].approval).toEqual({ by: 'desk', at: AT, hash: 'h3' });
    expect(checkCatalogue({ ...c, nextVersion: 4, entries: c.entries.map((e) => ({ ...e, id: `${ID}@v${e.version}`, project: ID, runId: `r${e.version}` })) })).toEqual([]);
    // a superseded version is never approved; an unknown one is refused
    expect(() => approveVersion(c, 1, { by: 'desk', at: AT, hash: 'h1' })).toThrow(/v1 is superseded: only a version in review can be approved/);
    expect(() => approveVersion(c, 9, { by: 'desk', at: AT, hash: 'h9' })).toThrow(/has no version 9/);
  });
});

describe('names and paths', () => {
  it('names the version directory and its media; a preview-quality film never takes the derived preview’s name', () => {
    expect(versionDirName(7, 'final')).toBe('v0007-final');
    expect(versionDirName(12345, 'draft')).toBe('v12345-draft');
    expect(versionFileNames('film-x', 7, 'final')).toEqual({
      film: 'film-x-v0007-final.mp4',
      captions: 'film-x-v0007-final.srt',
      preview: 'film-x-v0007-preview.mp4',
      poster: 'film-x-v0007-poster.png',
      master: 'film-x-v0007-master.mov',
    });
    const p = versionFileNames('film-x', 3, 'preview');
    expect(p.film).toBe('film-x-v0003-preview-film.mp4');
    expect(p.film).not.toBe(p.preview);
  });

  it('stores paths relative to the output directory with / separators, and refuses a stored path that leaves it', () => {
    const file = path.join(outDir(ID).outputs, 'v0001-draft', 'x.mp4');
    expect(storedPath(file)).toBe(`${ID}/outputs/v0001-draft/x.mp4`);
    expect(resolveStoredPath(`${ID}/outputs/v0001-draft/x.mp4`)).toBe(file);
    expect(() => storedPath(path.join(root, 'elsewhere.mp4'))).toThrow(/not inside the output directory/);
    for (const bad of ['/etc/passwd', '../x', 'a/../../x', 'a\\b', 'C:/x', 'a//b', './a', '']) expect(() => resolveStoredPath(bad), bad).toThrow(/not a relative path inside the output directory/);
  });

  it('reads a version as 7, v7 or v0007, and nothing else', () => {
    expect([parseVersion('7'), parseVersion('v7'), parseVersion('V0007')]).toEqual([7, 7, 7]);
    for (const bad of ['0', 'v0', '-1', '1.5', 'seven', '', undefined, 'v1x']) expect(() => parseVersion(bad), String(bad)).toThrow(/not a version/);
  });

  it('refuses a catalogue file of another schema or production', () => {
    const good = JSON.stringify(emptyCatalogue(ID));
    expect(parseCatalogue(good, ID)).toEqual({ schema: CATALOGUE_SCHEMA, project: ID, nextVersion: 1, entries: [] });
    expect(() => parseCatalogue(good, 'another')).toThrow(/the catalogue of .* not of another/);
    expect(() => parseCatalogue(JSON.stringify({ ...emptyCatalogue(ID), schema: 'fae.catalogue/2' }), ID)).toThrow(/not a catalogue of schema/);
    expect(() => parseCatalogue(JSON.stringify({ schema: CATALOGUE_SCHEMA, project: ID }), ID)).toThrow(/entries or nextVersion missing/);
  });
});

describe('registerVersion', () => {
  it('registers a version: read-only files, the film a hard link, QC files copied, a manifest verifyDelivery accepts', async () => {
    const qcDir = writeQc();
    const captions = workingCopy('draft').replace(/\.mp4$/, '.srt');
    compose('draft');
    fs.writeFileSync(captions, '1\n00:00:00,000 --> 00:00:01,000\nLine 1.\n');
    const film = workingCopy('draft');
    const v = await registerVersion(
      input({ film: { file: film, sha256: fileSha256(film), validation: { ok: true, at: AT, version: 'video-validation@1.0.0', failed: [] }, facts }, qcDir, captions, by: 'tester' }),
    );
    expect(v.entry).toMatchObject({ id: `${ID}@v1`, version: 1, project: ID, quality: 'draft', status: 'review', deliveries: [], retention: { frames: 'deleted' } });
    expect(v.entry.statusHistory).toEqual([{ from: null, to: 'review', at: expect.any(String), by: 'tester', reason: 'registered (QC pass)' }]);
    expect(v).toMatchObject({ dir: versionDir(1, 'draft'), linked: true, superseded: [], pruned: [], problems: [] });
    expect(v.entry.missing).toBeUndefined();

    const names = fs.readdirSync(v.dir).sort();
    expect(names).toEqual(
      [
        'contact-sheet.jpg',
        'manifest.json',
        'qc-report.json',
        'qc-report.md',
        `${ID}-v0001-draft.mp4`,
        `${ID}-v0001-draft.srt`,
        `${ID}-v0001-poster.png`,
        `${ID}-v0001-preview.mp4`,
        'validation.json',
      ].sort(),
    );
    // every file is read-only, also the working copy the film is a link of (the mode is the inode's)
    for (const n of names) expect(modeOf(path.join(v.dir, n)) & 0o222, n).toBe(0);
    expect(modeOf(film) & 0o222).toBe(0);
    // the film: one inode in final/ and in the version; everything else is a copy of its own
    const linked = fs.statSync(path.join(v.dir, `${ID}-v0001-draft.mp4`));
    expect(linked.ino).toBe(fs.statSync(film).ino);
    expect(linked.nlink).toBe(2);
    expect(fs.statSync(path.join(v.dir, 'qc-report.json')).ino).not.toBe(fs.statSync(path.join(qcDir, 'report.json')).ino);
    fs.writeFileSync(path.join(qcDir, 'report.json'), '{"status":"fail"}'); // the next run rewrites its QC report
    expect(JSON.parse(fs.readFileSync(path.join(v.dir, 'qc-report.json'), 'utf8')).status).toBe('pass');

    // the outputs: every file, by kind, with its hash; paths relative to the output directory
    const byKind = Object.fromEntries(v.entry.outputs.map((o) => [path.basename(o.path), o.kind]));
    expect(byKind).toEqual({
      'contact-sheet.jpg': 'contact-sheet',
      'manifest.json': 'manifest',
      'qc-report.json': 'qc-report',
      'qc-report.md': 'qc-report',
      [`${ID}-v0001-draft.mp4`]: 'final',
      [`${ID}-v0001-draft.srt`]: 'captions',
      [`${ID}-v0001-poster.png`]: 'poster',
      [`${ID}-v0001-preview.mp4`]: 'preview',
      'validation.json': 'validation',
    });
    for (const o of v.entry.outputs) {
      expect(o.path.startsWith(`${ID}/outputs/v0001-draft/`)).toBe(true);
      expect(o.present).toBe(true);
      expect(fileSha256(resolveStoredPath(o.path))).toBe(o.sha256);
      expect(fs.statSync(resolveStoredPath(o.path)).size).toBe(o.bytes);
    }
    const out = (kind: string) => v.entry.outputs.find((o) => o.kind === kind)!;
    expect(out('final')).toMatchObject({ linked: true, container: 'mp4', codec: 'h264', width: 72, height: 128, fps: 30, frameCount: 60, audio: true, validation: { ok: true, at: AT } });
    expect(out('preview')).toMatchObject({ container: 'mp4', codec: 'h264', width: 36, height: 64, frameCount: 60, audio: true, validation: { ok: true, failed: [] } });
    expect(out('poster')).toMatchObject({ container: 'png', codec: 'png', width: 72, height: 128, validation: { ok: true, failed: [] } });
    expect(v.entry.qc.reportSha256).toBe(out('qc-report').sha256);
    expect(v.entry.manifestSha256).toBe(fileSha256(path.join(v.dir, 'manifest.json')));
    expect(v.entry.outputRoot).toBe('$FAE_OUTPUT_DIR');

    // the manifest: the delivery package format, the version's fields, and every other file
    const manifest = JSON.parse(fs.readFileSync(path.join(v.dir, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({
      schema: OUTPUT_MANIFEST_SCHEMA,
      project: ID,
      version: 1,
      quality: 'draft',
      specHash: 'spec-hash-1',
      film: { file: `${ID}-v0001-draft.mp4`, sha256: out('final').sha256, frames: 60 },
    });
    expect(manifest.files.map((f: { path: string }) => f.path)).toEqual(names.filter((n) => n !== 'manifest.json'));
    expect(verifyDelivery(v.dir)).toMatchObject({ files: names.length - 1, problems: [] });
    expect(JSON.stringify(manifest) + JSON.stringify(cat())).not.toContain(root); // no local directory in a record

    // the catalogue on disk is the entry returned
    expect(cat()).toEqual({ schema: CATALOGUE_SCHEMA, project: ID, nextVersion: 2, entries: [v.entry] });
    expect(checkCatalogue(cat())).toEqual([]);
  }, 60_000);

  it('allocates monotonic numbers to concurrent registrations, each published once', async () => {
    const film = compose('final');
    const sha256 = fileSha256(film);
    const base = () => ({ quality: 'final' as const, film: { file: film, sha256, validation: { ok: true, at: AT, version: 'video-validation@1.0.0', failed: [] }, facts } });
    const made = await Promise.all(Array.from({ length: 6 }, () => register(base())));
    expect(made.map((v) => v.entry.version).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    const c = cat();
    expect(c.nextVersion).toBe(7);
    expect(c.entries.map((e) => e.version).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(new Set(c.entries.map((e) => e.runId)).size).toBe(6);
    expect(checkCatalogue(c)).toEqual([]);
    expect(fs.readdirSync(outDir(ID).outputs).sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => versionDirName(n, 'final')));
    // the newest is the one in review, whatever order they were appended in
    expect(c.entries.filter((e) => e.status === 'review').map((e) => e.version)).toEqual([6]);
    expect(c.entries.filter((e) => e.status === 'superseded')).toHaveLength(5);
    // one more, later: the next number
    expect((await register(base())).entry.version).toBe(7);
  }, 60_000);

  it('allocates distinct numbers to two processes registering at once', async () => {
    const film = compose('final');
    const script = path.join(root, 'child.mts');
    const N = 4;
    fs.writeFileSync(
      script,
      [
        `import { registerVersion } from ${JSON.stringify(pathToFileURL(path.join(REPO, 'src/pipeline/catalogue.ts')).href)};`,
        `const base = JSON.parse(process.argv[2]);`,
        `const none = (preset) => async (_f, out) => ({ preset, file: out, ok: false, reason: 'not derived in this test' });`,
        `process.stdout.write('ready\\n');`,
        `await new Promise((r) => process.stdin.once('data', r));`,
        `const versions = [];`,
        `for (let i = 0; i < ${N}; i++) versions.push((await registerVersion({ ...base, runId: 'child-' + i }, { derivePreview: none('preview-h264@1.0.0'), derivePoster: none('poster@1.0.0') })).entry.version);`,
        `process.stdout.write('versions ' + JSON.stringify(versions) + '\\n');`,
        `process.exit(0);`,
      ].join('\n'),
    );
    const base = input({ quality: 'final', film: { file: film, sha256: fileSha256(film), validation: { ok: true, at: AT, version: 'video-validation@1.0.0', failed: [] }, facts } });
    const child = spawn(path.join(REPO, 'node_modules', '.bin', 'tsx'), [script, JSON.stringify(base)], { env: { ...process.env }, stdio: ['pipe', 'pipe', 'inherit'] });
    let stdout = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    const done = new Promise<number | null>((resolve) => child.on('exit', resolve));
    await new Promise<void>((resolve) => child.stdout.on('data', () => stdout.includes('ready') && resolve()));
    child.stdin.write('go\n');
    const mine: number[] = [];
    for (let i = 0; i < N; i++) mine.push((await registerVersion({ ...base, runId: `parent-${i}` }, FAST)).entry.version);
    expect(await done).toBe(0);
    const theirs = JSON.parse(/versions (\[.*\])/.exec(stdout)![1]) as number[];
    expect([...mine, ...theirs].sort((a, b) => a - b)).toEqual(Array.from({ length: 2 * N }, (_, i) => i + 1));
    expect(mine).toEqual([...mine].sort((a, b) => a - b));
    expect(theirs).toEqual([...theirs].sort((a, b) => a - b));
    const c = cat();
    expect(c.nextVersion).toBe(2 * N + 1);
    expect(checkCatalogue(c)).toEqual([]);
    expect(c.entries.filter((e) => e.status === 'review').map((e) => e.version)).toEqual([2 * N]);
  }, 90_000);

  it('never overwrites a version directory that exists (EEXIST): the number stays a gap and the directory is untouched', async () => {
    // another registration (another catalogue of this output directory) publishes v0001-draft while this one builds
    const target = versionDir(1, 'draft');
    const foreign = path.join(target, 'theirs.txt');
    const sneak: RegisterDeps = {
      ...FAST,
      link: (src, dst) => {
        fs.linkSync(src, dst);
        fs.mkdirSync(target, { recursive: true });
        fs.writeFileSync(foreign, 'not ours');
      },
    };
    const refused = await register({}, sneak).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(VersionExistsError);
    expect(refused).toMatchObject({ code: 'EEXIST', dir: target });
    expect((refused as Error).message).toMatch(/v0001-draft exists already: a version directory is never overwritten \(v1 stays a gap\)/);
    expect((refused as Error).message).not.toContain(root);
    expect(fs.readdirSync(target)).toEqual(['theirs.txt']);
    expect(fs.readFileSync(foreign, 'utf8')).toBe('not ours');
    expect(fs.readdirSync(outDir(ID).outputs)).toEqual(['v0001-draft']); // the temporary directory is gone
    expect(cat()).toMatchObject({ nextVersion: 2, entries: [] });
    // the next registration takes the next number, never the directory's
    expect((await register()).entry.version).toBe(2);
    expect(fs.readFileSync(foreign, 'utf8')).toBe('not ours');
  }, 60_000);

  it('the rename itself refuses a directory that appears after the last look (ENOTEMPTY is EEXIST here)', async () => {
    const target = versionDir(1, 'draft');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'theirs.txt'), 'not ours');
    // v1 is the number an empty catalogue would give if it did not look at the directories: make it not look
    const outputs = outDir(ID).outputs;
    const real = fs.existsSync;
    const realReaddir = fs.readdirSync as unknown as (...a: unknown[]) => unknown;
    vi.spyOn(fs, 'existsSync').mockImplementation((p) => (path.resolve(String(p)) === target ? false : real(p)));
    vi.spyOn(fs, 'readdirSync').mockImplementation(((...a: unknown[]) => (path.resolve(String(a[0])) === outputs ? [] : realReaddir(...a))) as unknown as typeof fs.readdirSync);
    const refused = await register().catch((e: unknown) => e);
    vi.restoreAllMocks();
    expect(refused).toBeInstanceOf(VersionExistsError);
    expect(refused).toMatchObject({ code: 'EEXIST' });
    expect(fs.readdirSync(target)).toEqual(['theirs.txt']);
    expect(fs.readdirSync(outDir(ID).outputs)).toEqual(['v0001-draft']);
    expect(cat()).toMatchObject({ nextVersion: 2, entries: [] });
  }, 60_000);

  it('a second run replaces the working copy and never the registered final (same inode, same bytes)', async () => {
    const v1 = await register({ quality: 'final' });
    const film1 = resolveStoredPath(filmOf(v1.entry)!.path);
    const before = fs.statSync(film1);
    expect(before.ino).toBe(fs.statSync(workingCopy('final')).ino);
    // the working copy is read-only now, and the next compose still replaces it (rename needs a writable directory)
    expect(modeOf(workingCopy('final')) & 0o222).toBe(0);
    const v2 = await register({ quality: 'final', source: otherFilm });
    expect(v2.entry.version).toBe(2);
    const after = fs.statSync(film1);
    expect(after.ino).toBe(before.ino);
    expect(after.nlink).toBe(1); // the working copy is another inode now
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(fileSha256(film1)).toBe(filmOf(v1.entry)!.sha256);
    const film2 = resolveStoredPath(filmOf(v2.entry)!.path);
    expect(fs.statSync(film2).ino).toBe(fs.statSync(workingCopy('final')).ino);
    expect(fs.statSync(film2).ino).not.toBe(before.ino);
    expect(filmOf(v2.entry)!.sha256).toBe(fileSha256(otherFilm));
    expect(filmOf(v2.entry)!.sha256).not.toBe(filmOf(v1.entry)!.sha256);
    expect(statuses()).toEqual({ 1: 'superseded', 2: 'review' });
    expect((await verifyVersion(ID, undefined, { decode: 'none' })).versions.map((v) => v.failures)).toEqual([[], []]);
  }, 60_000);

  it('copies the film where the filesystem has no hard link (EXDEV), verified by its SHA-256', async () => {
    for (const code of ['EXDEV', 'EPERM', 'ENOTSUP', 'EMLINK']) {
      const v = await register(
        { quality: 'final' },
        {
          ...FAST,
          link: () => {
            throw Object.assign(new Error(`${code}: cross-device link not permitted`), { code });
          },
        },
      );
      const film = resolveStoredPath(filmOf(v.entry)!.path);
      expect(v.linked, code).toBe(false);
      expect(filmOf(v.entry)!.linked).toBe(false);
      expect(fs.statSync(film).ino).not.toBe(fs.statSync(workingCopy('final')).ino);
      expect(fs.statSync(film).nlink).toBe(1);
      expect(fileSha256(film)).toBe(fileSha256(workingCopy('final')));
      expect(modeOf(film) & 0o222).toBe(0);
      expect(modeOf(workingCopy('final')) & 0o222).not.toBe(0); // a copy does not share the working copy's mode
    }
    // any other link error is not papered over
    await expect(
      register(
        { quality: 'final' },
        {
          ...FAST,
          link: () => {
            throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
          },
        },
      ),
    ).rejects.toThrow(/EIO/);
  }, 60_000);

  it('refuses a film that is not the validated film, and a run registered twice', async () => {
    const i = input();
    await expect(registerVersion({ ...i, film: { ...i.film, sha256: 'f'.repeat(64) } }, FAST)).rejects.toThrow(/not the validated film/);
    expect(cat()).toMatchObject({ nextVersion: 2, entries: [] });
    expect(fs.readdirSync(outDir(ID).outputs)).toEqual([]);
    const v = await registerVersion(i, FAST);
    expect(v.entry.version).toBe(2);
    await expect(registerVersion(i, FAST)).rejects.toThrow(/run run-\d+ is registered already \(v2\)/);
    expect(cat().nextVersion).toBe(3); // refused before a number was reserved
  }, 60_000);

  it('a crash between reserving the number and appending the entry leaves a gap, never a reused number', async () => {
    // the build fails: nothing is published
    await expect(
      register(
        {},
        {
          ...FAST,
          link: () => {
            throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
          },
        },
      ),
    ).rejects.toThrow(/EIO/);
    expect(cat()).toMatchObject({ nextVersion: 2, entries: [] });
    expect(fs.readdirSync(outDir(ID).outputs)).toEqual([]);
    // the process dies right after the directory was published: an orphan directory, no entry
    const real = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      real(from, to);
      if (String(from).includes('.tmp-run-')) throw new Error('killed after the rename');
    });
    await expect(register()).rejects.toThrow(/killed after the rename/);
    vi.restoreAllMocks();
    expect(cat()).toMatchObject({ nextVersion: 3, entries: [] });
    expect(fs.readdirSync(outDir(ID).outputs)).toEqual(['v0002-draft']);
    // the next registration is v3: the gap stays, the orphan is not adopted
    const v = await register();
    expect(v.entry.version).toBe(3);
    expect(cat().entries.map((e) => e.version)).toEqual([3]);
    expect(checkCatalogue(cat())).toEqual([]);
    expect(findOrphans(ID, cat())).toEqual([{ name: 'v0002-draft', reason: expect.stringContaining('a version directory without a catalogue entry') }]);
  }, 60_000);

  it('refuses a run id that is not a plain name: nothing is reserved, and no directory outside outputs/ is made or removed', async () => {
    // the temporary directory is outputs/v0001-draft.tmp-<runId>: this one would have been output/victim, removed first
    const victim = path.join(path.dirname(outDir(ID).base), 'victim');
    fs.mkdirSync(victim, { recursive: true });
    fs.writeFileSync(path.join(victim, 'keep.txt'), 'another production');
    for (const runId of ['x/../../../victim', '..', 'a b', ''])
      await expect(register({ runId }), runId).rejects.toThrow(`run id ${JSON.stringify(runId)} is not a plain name: it cannot be registered`);
    expect(fs.readFileSync(path.join(victim, 'keep.txt'), 'utf8')).toBe('another production');
    expect(readCatalogue(ID)).toBeUndefined();
    expect(fs.existsSync(outDir(ID).outputs)).toBe(false);
  }, 60_000);

  it('a version appended after a newer one of its quality ends as it would have in order: superseded', async () => {
    /** a registration held in its build (its number reserved, its directory being made) until released */
    const held = (o: Parameters<typeof input>[0] = {}) => {
      let release!: () => void;
      let building!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const started = new Promise<void>((r) => (building = r));
      const deps: RegisterDeps = {
        ...FAST,
        derivePreview: async (film, out, f) => {
          building();
          await gate;
          return FAST.derivePreview!(film, out, f);
        },
      };
      return { done: registerVersion(input(o), deps), started, release };
    };
    // a film QC failed, appended after the newer version of its quality: superseded, as the newer one's registration
    // would have made it
    const failed = held({ qc: { status: 'fail', production: { state: 'blocked', blockers: ['FAIL Loudness'] }, qcEngine: 'qc@1.0.0' } });
    await failed.started;
    expect((await register()).entry.version).toBe(2);
    failed.release();
    expect((await failed.done).entry).toMatchObject({ version: 1, status: 'superseded' });
    expect(statuses()).toEqual({ 1: 'superseded', 2: 'review' });
    // a film in review, appended after a newer one registered in review that was approved meanwhile: superseded too
    const late = held();
    await late.started;
    const newer = await register();
    await updateCatalogue(ID, (c) => void approveVersion(c, newer.entry.version, { by: 'desk', at: AT, hash: filmOf(newer.entry)!.sha256 }));
    late.release();
    expect((await late.done).entry).toMatchObject({ version: 3, status: 'superseded' });
    expect(statuses()).toEqual({ 1: 'superseded', 2: 'superseded', 3: 'superseded', 4: 'approved' });
    expect(checkCatalogue(cat())).toEqual([]);
  }, 60_000);

  it('registers a film QC failed as qc-failed (kept as evidence), which supersedes nothing in review', async () => {
    const good = await register();
    const failed = await register({ qc: { status: 'fail', production: { state: 'blocked', blockers: ['FAIL Loudness'] }, qcEngine: 'qc@1.0.0' } });
    expect(failed.entry).toMatchObject({ version: 2, status: 'qc-failed' });
    expect(failed.entry.statusHistory[0]).toMatchObject({ from: null, to: 'qc-failed', reason: expect.stringContaining('QC failed') });
    expect(failed.superseded).toEqual([]);
    expect(statuses()).toEqual({ 1: 'review', 2: 'qc-failed' });
    // the next good one supersedes both
    const next = await register();
    expect(next.superseded.sort()).toEqual([good.entry.version, failed.entry.version]);
    expect(statuses()).toEqual({ 1: 'superseded', 2: 'superseded', 3: 'review' });
    // a version of another quality is left alone
    await register({ quality: 'final' });
    expect(statuses()).toEqual({ 1: 'superseded', 2: 'superseded', 3: 'review', 4: 'review' });
  }, 60_000);

  it('records a derived file that could not be made as missing: the registration stands', async () => {
    const v = await register();
    expect(v.problems).toEqual(['preview: not derived in this test', 'poster: not derived in this test']);
    expect(v.entry.missing).toEqual([
      { kind: 'preview', reason: 'not derived in this test' },
      { kind: 'poster', reason: 'not derived in this test' },
    ]);
    expect(v.entry.outputs.map((o) => o.kind).sort()).toEqual(['final', 'manifest', 'validation']);
    const validation = JSON.parse(fs.readFileSync(path.join(v.dir, 'validation.json'), 'utf8'));
    expect(validation.preview).toEqual({ ok: false, reason: 'not derived in this test' });
    expect(validation.film.copy.file).toBe(`${ID}-v0001-draft.mp4`);
    expect(JSON.parse(fs.readFileSync(path.join(v.dir, 'manifest.json'), 'utf8')).missing).toEqual(v.entry.missing);
  }, 60_000);

  it('includes the run’s render report, render configuration and character record when the run has them', async () => {
    const runDir = path.join(outDir(ID).runs, 'run-x');
    fs.mkdirSync(runDir, { recursive: true });
    const none = await register({ runDir });
    const RUN_KINDS = ['characters', 'render-config', 'render-report'];
    expect(none.entry.outputs.some((o) => RUN_KINDS.includes(o.kind))).toBe(false);
    fs.writeFileSync(path.join(runDir, 'render-report.json'), '{"shots":[]}');
    fs.writeFileSync(path.join(runDir, 'render-config.json'), '{"version":"1"}');
    // Regression (VER-5): the character record of the run stayed in runs/, which is lost with the container
    fs.writeFileSync(path.join(runDir, 'characters.json'), '{"contracts":[]}');
    const all = await register({ runDir });
    expect(all.entry.outputs.filter((o) => RUN_KINDS.includes(o.kind)).map((o) => path.basename(o.path))).toEqual(['characters.json', 'render-config.json', 'render-report.json']);
    expect(verifyDelivery(all.dir).problems).toEqual([]);
  }, 60_000);

  // Regression (review of VER-5): the run's records went into the version, and from it into a delivery package, as the
  // run wrote them, with the home directory in the reason a shot fell back from Cycles ("tried: <home>/tools/blender")
  it('holds no local directory in the run’s records either', async () => {
    const home = path.join(root, 'home', 'someone');
    vi.stubEnv('HOME', home);
    const runDir = path.join(outDir(ID).runs, 'run-x');
    fs.mkdirSync(runDir, { recursive: true });
    const reason = (at: string) => `no usable Blender ≥ 4.2.0 (tried: ${at}/tools/blender (FAE_BLENDER): does not exist; /usr/bin/blender: 3.0.1)`;
    const characters = (at: string, out: string) => ({
      substitutions: [{ kind: 'backend-fallback', cast: 'mara', shots: ['S01'], requested: 'cycles', used: 'threejs', reason: reason(at) }],
      models: { [`${out}/${ID}/models/mara.glb`]: ['first line\n' + at, 1, null, true] },
    });
    const report = (at: string) => ({ shots: [{ id: 'S01', fallback: reason(at) }] });
    fs.writeFileSync(path.join(runDir, 'characters.json'), JSON.stringify(characters(home, path.join(root, 'output'))));
    fs.writeFileSync(path.join(runDir, 'render-report.json'), JSON.stringify(report(home)));
    const v = await register({ runDir });
    for (const f of fs.readdirSync(v.dir).filter((n) => n.endsWith('.json'))) expect(fs.readFileSync(path.join(v.dir, f), 'utf8'), f).not.toContain(root);
    const read = (f: string) => JSON.parse(fs.readFileSync(path.join(v.dir, f), 'utf8'));
    expect(read('characters.json')).toEqual(characters('~', '$FAE_OUTPUT_DIR')); // nothing else changed
    expect(read('render-report.json')).toEqual(report('~'));
    expect(verifyDelivery(v.dir).problems).toEqual([]);
  }, 60_000);
});

describe('a protected production', () => {
  const PROTECTED = PROTECTED_PRODUCTIONS[0];

  it('writes its catalogue to output/<id>/catalogue.local.json, and no file beside its tracked record', async () => {
    expect(localCatalogue(PROTECTED)).toBe(true);
    expect(localCatalogue(ID)).toBe(false);
    expect(catalogueFile(PROTECTED)).toBe(path.join(outDir(PROTECTED).base, 'catalogue.local.json'));
    expect(catalogueFile(ID)).toBe(path.join(projectDir(ID), 'catalogue.json'));
    // a scratch copy of the id (never the tracked project: FAE_PROJECTS_DIR)
    fs.mkdirSync(projectDir(PROTECTED), { recursive: true });
    expect(projectDir(PROTECTED).startsWith(root)).toBe(true);
    const v = await register({ project: PROTECTED, quality: 'final' });
    expect(v.entry).toMatchObject({ id: `${PROTECTED}@v1`, status: 'review' });
    expect(fs.existsSync(path.join(outDir(PROTECTED).base, 'catalogue.local.json'))).toBe(true);
    // no catalogue.json, and no record either: nothing was written there (the record lock, a git-ignored directory
    // updateCatalogue takes through updateRecords, is not a file of the project)
    expect(fs.readdirSync(projectDir(PROTECTED)).filter((f) => !f.startsWith(RECORD_LOCK_PREFIX))).toEqual([]);
    expect(readCatalogue(PROTECTED)!.entries).toHaveLength(1);
    expect(listCatalogues().find((c) => c.id === PROTECTED)).toBeUndefined(); // listed only with a project.json
    fs.writeFileSync(path.join(projectDir(PROTECTED), 'project.json'), '{}');
    expect(listCatalogues().find((c) => c.id === PROTECTED)).toMatchObject({ local: true, catalogue: { nextVersion: 2 } });
    await expect(backfill(PROTECTED)).rejects.toThrow(/protected production: its catalogue is not backfilled/);
    await expect(backfill(PROTECTED, { dryRun: true })).rejects.toThrow(/protected production/);
  }, 60_000);

  it('numbers a new version after every version production.json names, although the catalogue was lost', async () => {
    // a protected production: its catalogue is in output/, which does not survive the container; production.json does
    fs.mkdirSync(projectDir(PROTECTED), { recursive: true });
    const first = await register({ project: PROTECTED, quality: 'final' });
    await updateRecord(PROTECTED, (r) => void r.history.push(historyOf(first.entry))); // as the runner records the run
    fs.rmSync(outDir(PROTECTED).base, { recursive: true, force: true }); // a new container
    expect(readCatalogue(PROTECTED)).toBeUndefined();
    const second = await register({ project: PROTECTED, quality: 'final' });
    expect(second.entry.version).toBe(2); // never v1 again: the record names v1
    expect(readCatalogue(PROTECTED)!.nextVersion).toBe(3);
    // a production whose committed catalogue was removed: the same
    const v1 = await register();
    await updateRecord(ID, (r) => void r.history.push(historyOf(v1.entry)));
    fs.rmSync(catalogueFile(ID));
    fs.rmSync(outDir(ID).outputs, { recursive: true, force: true });
    expect((await register()).entry.version).toBe(2);
  }, 60_000);

  /** what the project directory of the protected production holds in catalogue.json, byte for byte (undefined: no file) */
  const committed = () => {
    const f = path.join(projectDir(PROTECTED), 'catalogue.json');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined;
  };
  const versionsOf = (c: CatalogueFile | undefined) => c?.entries.map((e) => `v${e.version} ${e.quality} ${e.status}`);
  const approve = (version: number) => updateCatalogue(PROTECTED, (c) => void approveVersion(c, version, { by: 'desk', at: AT, hash: filmOf(versionOf(c, version)!)!.sha256 }));

  // P6-O2 (c): its versions stay out of git, and an approved final is committed (before, nothing of the approval but
  // production.json's hash outlived the container)
  it('commits its approved finals when one is approved, and only them', async () => {
    fs.mkdirSync(projectDir(PROTECTED), { recursive: true });
    await register({ project: PROTECTED, quality: 'final' }); // v1
    await register({ project: PROTECTED, quality: 'draft' }); // v2
    expect(committed()).toBeUndefined(); // no run writes it
    await approve(1);
    expect(committed(), 'the approved final is committed').toBeDefined();
    const first = parseCatalogue(committed()!, PROTECTED);
    expect(versionsOf(first)).toEqual(['v1 final approved']);
    expect(first.entries[0]).toEqual(versionOf(readCatalogue(PROTECTED)!, 1));
    expect(first.entries[0].approval).toMatchObject({ by: 'desk', hash: filmOf(first.entries[0])!.sha256 });
    expect(checkCatalogue(first)).toEqual([]);
    // later versions and what is recorded about them change nothing there, until another final is approved
    const bytes = committed();
    await register({ project: PROTECTED, quality: 'draft' }); // v3
    await register({ project: PROTECTED, quality: 'final', source: otherFilm }); // v4
    await recordDelivery(PROTECTED, 3, { transport: 'local', manifestSha256: 'm'.repeat(64), files: [], location: {} });
    expect(committed()).toBe(bytes);
    await approve(4);
    expect(versionsOf(parseCatalogue(committed()!, PROTECTED))).toEqual(['v1 final superseded', 'v4 final approved']);
    // a delivery of an approved version is part of its entry
    await recordDelivery(PROTECTED, 4, { transport: 'local', manifestSha256: 'm'.repeat(64), files: [], location: {} });
    expect(parseCatalogue(committed()!, PROTECTED).entries[1].deliveries).toHaveLength(1);
    expect(versionsOf(readCatalogue(PROTECTED))).toEqual(['v1 final superseded', 'v2 draft superseded', 'v3 draft review', 'v4 final approved']);
    // a new container: the approved finals are still known, a new version is numbered after them, and git sees no change
    const kept = committed();
    fs.rmSync(outDir(PROTECTED).base, { recursive: true, force: true });
    expect(versionsOf(readCatalogue(PROTECTED))).toEqual(['v1 final superseded', 'v4 final approved']);
    expect((await register({ project: PROTECTED, quality: 'draft' })).entry.version).toBe(5);
    expect(versionsOf(readCatalogue(PROTECTED))).toEqual(['v1 final superseded', 'v4 final approved', 'v5 draft review']);
    expect(committed()).toBe(kept);
    // any other production commits its whole catalogue, as before
    await register();
    expect(versionsOf(parseCatalogue(fs.readFileSync(path.join(projectDir(ID), 'catalogue.json'), 'utf8'), ID))).toEqual(['v1 draft review']);
  }, 60_000);

  it('reads a version both files have from the one that records more of it', async () => {
    fs.mkdirSync(projectDir(PROTECTED), { recursive: true });
    await register({ project: PROTECTED, quality: 'final' }); // v1
    await approve(1);
    const local = fs.readFileSync(catalogueFile(PROTECTED), 'utf8');
    const older = committed()!;
    await register({ project: PROTECTED, quality: 'final', source: otherFilm }); // v2
    await approve(2);
    // the local catalogue of a container that had only v1, with what another one committed since
    const newer = fs.readFileSync(catalogueFile(PROTECTED), 'utf8');
    fs.writeFileSync(catalogueFile(PROTECTED), local);
    expect(versionsOf(readCatalogue(PROTECTED))).toEqual(['v1 final superseded', 'v2 final approved']);
    expect(checkCatalogue(readCatalogue(PROTECTED)!)).toEqual([]);
    // the other way round: an older commit is checked out
    fs.writeFileSync(catalogueFile(PROTECTED), newer);
    fs.writeFileSync(path.join(projectDir(PROTECTED), 'catalogue.json'), older);
    expect(versionsOf(readCatalogue(PROTECTED))).toEqual(['v1 final superseded', 'v2 final approved']);
  }, 60_000);

  // Regression (review of OD-4): a receipt or a confirmation changes a delivery in place, so the two files recorded
  // equally much of the version, the committed one won, and the next write of any kind put it over the local one
  it('keeps every delivery of a version both files have, each with the retrieval recorded further', async () => {
    fs.mkdirSync(projectDir(PROTECTED), { recursive: true });
    await register({ project: PROTECTED, quality: 'final' });
    await approve(1);
    const film = { path: 'film.mp4', sha256: 'f'.repeat(64), bytes: 1 };
    const deliver = () => recordDelivery(PROTECTED, 1, { transport: 'outbox', target: 'claude-file', manifestSha256: 'm'.repeat(64), files: [film], location: {}, retrieval: { state: 'staged' } });
    const files = [catalogueFile(PROTECTED), path.join(projectDir(PROTECTED), 'catalogue.json')];
    /** both files as they are now, and one of them put back so: a commit checked out again, or a container that had less */
    const saved = () => files.map((f) => fs.readFileSync(f, 'utf8'));
    const putBack = (which: 'local' | 'committed', from: string[]) => fs.writeFileSync(files[which === 'local' ? 0 : 1], from[which === 'local' ? 0 : 1]);
    const retrievals = (c = readCatalogue(PROTECTED)!) => c.entries[0].deliveries.map((d) => `${d.id} ${d.retrieval.state} ${d.retrieval.evidence ?? ''}`.trim());
    const inLocalFile = () => retrievals(parseCatalogue(fs.readFileSync(files[0], 'utf8'), PROTECTED));

    // a receipt here, and the commit as it was before it
    const first = await deliver();
    const staged = saved();
    await recordReceipt(PROTECTED, 1, first.id, { sentSha256: film.sha256, evidence: 'sent', at: '2026-01-03T00:00:00.000Z' });
    const sent = saved();
    const receipt = `${first.id} sent film.mp4 (${'f'.repeat(12)}): sent`;
    putBack('committed', staged);
    expect(retrievals()).toEqual([receipt]);
    await register({ project: PROTECTED, quality: 'draft' }); // any later write
    expect(inLocalFile()).toEqual([receipt]);

    // a second receipt leaves the state as it is: the later one counts, whichever file has it
    await recordReceipt(PROTECTED, 1, first.id, { sentSha256: film.sha256, evidence: 'sent again', at: '2026-01-04T00:00:00.000Z' });
    const twice = retrievals();
    expect(twice[0]).toContain('sent again');
    const again = saved();
    for (const which of ['local', 'committed'] as const) {
      putBack(which, sent);
      expect(retrievals(), which).toEqual(twice);
      putBack(which, again);
    }

    // a second delivery committed elsewhere, and a confirmation of the first one here: each file lacks one of the two
    const second = await deliver();
    const elsewhere = saved();
    putBack('local', again);
    putBack('committed', again);
    await confirmRetrieval(PROTECTED, 1, first.id, { by: 'desk', note: 'played it' });
    putBack('committed', elsewhere);
    const states = () => retrievals().map((r) => r.split(' ').slice(0, 2));
    expect(states()).toEqual([
      [first.id, 'user-confirmed'],
      [second.id, 'staged'],
    ]);

    // a failed retrieval stays failed, whatever the other file says
    const confirmed = saved();
    await recordReceipt(PROTECTED, 1, second.id, { state: 'failed', note: 'the file did not open' });
    putBack('committed', confirmed);
    expect(states().map(([, state]) => state)).toEqual(['user-confirmed', 'failed']);
    expect(checkCatalogue(readCatalogue(PROTECTED)!)).toEqual([]);
  }, 60_000);

  it('fae clean: without the local catalogue no version directory is an orphan, although an approved final is committed', async () => {
    fs.mkdirSync(projectDir(PROTECTED), { recursive: true });
    fs.writeFileSync(path.join(projectDir(PROTECTED), 'project.json'), JSON.stringify({ ...fx.spec, id: PROTECTED }, null, 2));
    await register({ project: PROTECTED, quality: 'final' }); // v1
    await approve(1);
    await register({ project: PROTECTED, quality: 'draft' }); // v2
    fs.rmSync(catalogueFile(PROTECTED));
    const plan = await planClean(PROTECTED, { categories: new Set(['versions']) });
    expect(plan.remove).toEqual([]);
    expect(plan.keep.find((i) => i.rel === 'outputs/v0002-draft')?.reason).toMatch(/has no catalogue \(no catalogue\.local\.json\), so a pinned version cannot be told from an orphan/);
  }, 60_000);
});

describe('the committed catalogues', () => {
  it('every catalogue.json in projects/ and testbeds/ parses, holds its invariants and names no local path', () => {
    let productions = 0;
    expect(PROTECTED_PRODUCTIONS.length).toBeGreaterThanOrEqual(3);
    for (const tree of ['projects', 'testbeds'])
      for (const id of fs.readdirSync(path.join(REPO, tree))) {
        if (!fs.existsSync(path.join(REPO, tree, id, 'project.json'))) continue;
        productions++;
        const file = path.join(REPO, tree, id, 'catalogue.json');
        if (!fs.existsSync(file)) continue;
        const c = parseCatalogue(fs.readFileSync(file, 'utf8'), id, file);
        // a protected production commits nothing but its approved finals
        if (localCatalogue(id)) expect(c, file).toEqual(approvedFinals(c));
        expect(checkCatalogue(c), file).toEqual([]);
        for (const e of c.entries) {
          for (const o of e.outputs) expect(() => resolveStoredPath(o.path), `${file} v${e.version} ${o.path}`).not.toThrow();
          for (const d of e.deliveries)
            for (const p of [d.packageDir, d.location.path, ...d.files.map((f) => f.path)]) if (p !== undefined) expect(() => resolveStoredPath(p), `${file} v${e.version} ${p}`).not.toThrow();
          expect(e.outputRoot === undefined || !path.isAbsolute(e.outputRoot), `${file} v${e.version} outputRoot`).toBe(true);
        }
        // serialised as the writer serialises it: a load and save would not churn the file
        expect(JSON.stringify(c, null, 2) + '\n', file).toBe(fs.readFileSync(file, 'utf8'));
      }
    expect(productions).toBeGreaterThanOrEqual(3);
  });
});

describe('checkCatalogue', () => {
  const entry = (version: number, o: Partial<CatalogueEntry> = {}): CatalogueEntry =>
    ({
      id: `${ID}@v${version}`,
      version,
      project: ID,
      runId: `run-${version}`,
      status: 'review',
      statusHistory: [{ from: null, to: 'review', at: AT, reason: 'registered' }],
      outputs: [],
      deliveries: [],
      ...o,
    }) as CatalogueEntry;
  const of = (entries: CatalogueEntry[], nextVersion = Math.max(0, ...entries.map((e) => e.version)) + 1): CatalogueFile => ({ schema: CATALOGUE_SCHEMA, project: ID, nextVersion, entries });

  it('holds for a catalogue with gaps in its numbering', () => {
    expect(checkCatalogue(of([]))).toEqual([]);
    expect(checkCatalogue(of([entry(1), entry(4), entry(9)], 12))).toEqual([]);
  });

  it('reports two entries of one version (two machines registered it), a run registered twice and a wrong id', () => {
    // what git makes of two machines that each registered v3
    const merged = of([entry(1), entry(2), entry(3, { runId: 'run-mac' }), entry(3, { runId: 'run-cloud' })]);
    expect(checkCatalogue(merged)).toEqual([expect.stringMatching(/^version 3 is used by 2 entries \(two machines registered it\? renumber one by hand: ADR-040\)$/)]);
    expect(checkCatalogue(of([entry(1, { runId: 'same' }), entry(2, { runId: 'same' })]))).toEqual(['run same is registered 2 times']);
    expect(checkCatalogue(of([entry(2, { id: `${ID}@v3` })]))).toEqual([expect.stringContaining(`is not ${ID}@v2`)]);
    expect(checkCatalogue(of([entry(1, { project: 'another' })]))).toEqual([expect.stringContaining('project "another"')]);
  });

  it('refuses an entry of the wrong shape when the catalogue is read, naming the field; `catalogue check` reports it', async () => {
    await register();
    const good = fs.readFileSync(catalogueFile(ID), 'utf8');
    const write = (change: (e: Record<string, unknown>) => void) => {
      const c = JSON.parse(good) as CatalogueFile;
      change(c.entries[0] as unknown as Record<string, unknown>);
      fs.writeFileSync(catalogueFile(ID), JSON.stringify(c, null, 2) + '\n');
    };
    // a hand edit (or a merge) lost an entry's deliveries: refused when read, not a TypeError or a refusal of an unrelated write
    write((e) => void delete e.deliveries);
    expect(() => readCatalogue(ID)).toThrow(/entries\[0\] \(v1\): deliveries is not a list of deliveries/);
    await expect(updateCatalogue(ID, (x) => void (x.nextVersion += 1))).rejects.toThrow(/deliveries is not a list of deliveries/);
    expect(checkCatalogues(ID)).toEqual([{ id: ID, problems: [expect.stringContaining('deliveries is not a list of deliveries')] }]);
    expect(checkCatalogues()).toEqual([{ id: ID, problems: [expect.stringContaining('deliveries is not a list of deliveries')] }]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await catalogueCommand.run(parseArgs(['catalogue', 'check', ID]));
    expect(process.exitCode).toBe(1);
    expect(log.mock.calls.flat().join('\n')).toContain('deliveries is not a list of deliveries');
    // other fields its readers use
    write((e) => void ((e.outputs as Array<Record<string, unknown>>)[0].sha256 = 7));
    expect(() => readCatalogue(ID)).toThrow(/outputs is not a list of outputs/);
    write((e) => void (e.qc = { status: 'pass' }));
    expect(() => readCatalogue(ID)).toThrow(/qc is not a QC record/);
    write((e) => void delete e.encoder);
    expect(() => readCatalogue(ID)).toThrow(/encoder is not an encoder record/);
    // an entry of another production in this one's catalogue (its directory would name the other production's)
    write((e) => void (e.project = 'another'));
    expect(() => readCatalogue(ID)).toThrow(`project is "another", not ${ID}`);
    // and a write never appends an entry that could not be read back
    fs.writeFileSync(catalogueFile(ID), good);
    const refused = await updateCatalogue(ID, (x) => void x.entries.push({ ...structuredClone(x.entries[0]), version: 2, id: `${ID}@v2`, runId: 'r2', outputs: [{ kind: 'final' } as never] })).catch(
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(CatalogueImmutableFieldError);
    expect((refused as Error).message).toMatch(/entries\[1\] \(v2\) could not be read back: outputs is not a list of outputs/);
    expect(fs.readFileSync(catalogueFile(ID), 'utf8')).toBe(good);
  }, 60_000);

  it('reports a nextVersion not above every version, a status its history does not end at, and two approved versions', () => {
    expect(checkCatalogue(of([entry(1), entry(5)], 5))).toEqual(['nextVersion 5 is not above the highest version 5']);
    expect(checkCatalogue(of([entry(1, { status: 'approved' })]))).toEqual(['v1: status approved, but its history ends at review']);
    const approved = (v: number) =>
      entry(v, {
        status: 'approved',
        statusHistory: [
          { from: null, to: 'review', at: AT, reason: 'registered' },
          { from: 'review', to: 'approved', at: AT, reason: 'approved' },
        ],
      });
    expect(checkCatalogue(of([approved(1), approved(2)]))).toEqual(['2 versions are approved (at most one is)']);
    expect(checkCatalogue(of([entry(0), entry(1.5)], 3))).toEqual(expect.arrayContaining(['v0: not a version number', 'v1.5: not a version number']));
    expect(checkCatalogue(of([entry(1, { status: 'published' as CatalogueStatus })]))).toEqual(expect.arrayContaining(['v1: unknown status "published"']));
  });

  it('`fae catalogue check` exits 1 on a catalogue with a duplicate version, 0 when every invariant holds', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const run = (...argv: string[]) => catalogueCommand.run(parseArgs(['catalogue', ...argv]));
    await register();
    await run('check', ID);
    expect(process.exitCode).toBe(0);
    expect(log.mock.calls.flat().join('\n')).toContain('✓ 1 catalogue(s): every invariant holds');
    // the merge of two machines' catalogues: v1 twice
    const c = cat();
    fs.writeFileSync(catalogueFile(ID), JSON.stringify({ ...c, entries: [...c.entries, { ...c.entries[0], runId: 'run-elsewhere' }] }, null, 2) + '\n');
    log.mockClear();
    await run('check', ID);
    expect(process.exitCode).toBe(1);
    expect(log.mock.calls.flat().join('\n')).toMatch(/✗ testbed-temporal-reference: version 1 is used by 2 entries/);
    expect(checkCatalogues()).toEqual([{ id: ID, problems: [expect.stringContaining('version 1 is used by 2 entries')] }]);
    // every production at once (no id): the same exit code; a catalogue that does not parse is a problem too
    log.mockClear();
    process.exitCode = undefined;
    await run('check');
    expect(process.exitCode).toBe(1);
    fs.writeFileSync(catalogueFile(ID), '{"schema":"something else"}');
    expect(checkCatalogues()).toEqual([{ id: ID, problems: [expect.stringContaining('not a catalogue of schema')] }]);
    // a write never makes a broken catalogue worse, and may still mend what it does not touch
    fs.writeFileSync(catalogueFile(ID), JSON.stringify({ ...c, entries: [...c.entries, { ...c.entries[0], runId: 'run-elsewhere' }] }, null, 2) + '\n');
    await expect(updateCatalogue(ID, (x) => void x.entries.push({ ...x.entries[0], runId: 'run-third' }))).rejects.toThrow(CatalogueInvariantError);
    await updateCatalogue(ID, (x) => void (x.entries[0].outputs[0].present = false));
    expect(cat().entries[0].outputs[0].present).toBe(false);
  }, 60_000);
});

describe('updateCatalogue', () => {
  it('refuses a change of an immutable field, naming it, and writes nothing', async () => {
    const v = await register();
    await recordDelivery(ID, 1, {
      transport: 'local',
      manifestSha256: 'm'.repeat(64),
      files: [{ path: `${ID}/delivery/x/film.mp4`, sha256: 's'.repeat(64), bytes: 10 }],
      location: { path: `${ID}/delivery/x` },
    });
    const bytes = fs.readFileSync(catalogueFile(ID), 'utf8');
    const refused = async (mutate: (c: CatalogueFile) => void, field: string | RegExp, error: new (...a: never[]) => Error = CatalogueImmutableFieldError) => {
      const e = await updateCatalogue(ID, mutate).catch((x: unknown) => x);
      expect(e, String(field)).toBeInstanceOf(error);
      if (e instanceof CatalogueImmutableFieldError) {
        if (typeof field === 'string') expect(e.field).toBe(field);
        else expect(e.field).toMatch(field);
        expect(e.message).toContain(e.field);
      }
      expect(fs.readFileSync(catalogueFile(ID), 'utf8'), String(field)).toBe(bytes);
    };
    await refused((c) => void (c.entries[0].specHash = 'another'), 'entries[0] (v1).specHash');
    await refused((c) => void (c.entries[0].quality = 'final'), 'entries[0] (v1).quality');
    await refused((c) => void (c.entries[0].qc.status = 'fail'), 'entries[0] (v1).qc');
    await refused((c) => void (c.entries[0].title = 'Another title'), 'entries[0] (v1).title');
    await refused((c) => void (c.entries[0].manifestSha256 = '0'.repeat(64)), 'entries[0] (v1).manifestSha256');
    await refused((c) => void ((c.entries[0] as unknown as Record<string, unknown>).extra = 1), 'entries[0] (v1).extra');
    await refused((c) => void (c.entries[0].encoder.args = ['-crf', '1']), 'entries[0] (v1).encoder');
    // an output: only `present` changes; a hash is never rewritten
    await refused((c) => void (c.entries[0].outputs[0].sha256 = '0'.repeat(64)), /^entries\[0\] \(v1\)\.outputs\[0\] \(/);
    await refused((c) => void c.entries[0].outputs.pop(), 'entries[0] (v1).outputs');
    await refused((c) => void ((c.entries[0].outputs[0] as unknown as Record<string, unknown>).present = 'yes'), 'entries[0] (v1).outputs[0].present');
    // the entry list and the numbering
    await refused((c) => void c.entries.pop(), 'entries');
    await refused((c) => void (c.entries[0] = { ...c.entries[0], version: 5, id: `${ID}@v5` }), 'entries[0] (v1)');
    await refused((c) => void (c.nextVersion = 1), 'nextVersion');
    await refused((c) => void (c.project = 'another'), 'project');
    // a status changes only by a transition, recorded in the history; the history is append-only
    await refused((c) => void (c.entries[0].status = 'approved'), 'entries[0] (v1).status');
    await refused((c) => void c.entries[0].statusHistory.push({ from: 'review', to: 'qc-failed', at: AT, reason: 'no such transition' }), 'entries[0] (v1).status');
    await refused((c) => void (c.entries[0].statusHistory[0].reason = 'rewritten'), 'entries[0] (v1).statusHistory');
    await refused((c) => void (c.entries[0].approval = { by: 'x', at: AT, hash: 'h' }), 'entries[0] (v1).approval');
    // a delivery is append-only and immutable but for its retrieval
    await refused((c) => void c.entries[0].deliveries.pop(), 'entries[0] (v1).deliveries');
    await refused((c) => void (c.entries[0].deliveries[0].manifestSha256 = '0'.repeat(64)), /^entries\[0\] \(v1\)\.deliveries\[0\] \(local:/);
    await refused((c) => void (c.entries[0].deliveries[0].location.path = 'elsewhere'), /deliveries\[0\] \(local:.*\)\.location\.path$/);
    await refused((c) => void ((c.entries[0].deliveries[0].retrieval as { state: string }).state = 'received'), /retrieval\.state$/);
    // a new entry must start with its registration
    await refused(
      (c) => void c.entries.push({ ...structuredClone(c.entries[0]), version: 2, id: `${ID}@v2`, runId: 'r2', status: 'approved', statusHistory: [] }),
      /^entries\[1\] \(v2\)\.statusHistory$/,
    );
    await refused((c) => void c.entries.push({ ...structuredClone(c.entries[0]), version: 1, id: `${ID}@v1`, runId: 'r2' }), '', CatalogueInvariantError);
    expect(v.entry.version).toBe(1);
  }, 60_000);

  it('accepts the changes a catalogue allows: present, a transition, a retrieval moving forward, retention', async () => {
    await register();
    const d = await recordDelivery(ID, 1, { transport: 'local', manifestSha256: 'm'.repeat(64), files: [], location: {} });
    await updateCatalogue(ID, (c) => {
      const e = c.entries[0];
      e.outputs[0].present = false;
      e.retention = { frames: 'kept', framesBytes: 1234 };
      e.deliveries[0].retrieval.state = 'staged';
      e.deliveries[0].location.note = 'staged for sending';
      e.deliveries[0].expiresAt = '2027-01-01T00:00:00.000Z';
      transitionVersion(e, 'superseded', 'by hand, in a test', { at: AT });
    });
    expect(cat().entries[0]).toMatchObject({
      status: 'superseded',
      retention: { frames: 'kept', framesBytes: 1234 },
      deliveries: [{ id: d.id, expiresAt: '2027-01-01T00:00:00.000Z', location: { note: 'staged for sending' }, retrieval: { state: 'staged' } }],
    });
    // forward only; an expiry is set once; failed is final
    await expect(updateCatalogue(ID, (c) => void (c.entries[0].deliveries[0].retrieval.state = 'not-tested'))).rejects.toThrow(/cannot go back \(staged → not-tested\)/);
    await expect(updateCatalogue(ID, (c) => void (c.entries[0].deliveries[0].expiresAt = '2028-01-01T00:00:00.000Z'))).rejects.toThrow(/expiresAt can be set once/);
    await updateCatalogue(ID, (c) => void (c.entries[0].deliveries[0].retrieval.state = 'failed'));
    await expect(updateCatalogue(ID, (c) => void (c.entries[0].deliveries[0].retrieval.state = 'user-confirmed'))).rejects.toThrow(/stays failed/);
    // superseded is terminal
    await expect(updateCatalogue(ID, (c) => transitionVersion(c.entries[0], 'review', 'back'))).rejects.toThrow(IllegalVersionTransitionError);
  }, 60_000);

  it('assertCatalogueChange compares two catalogues whatever order their keys were written in', () => {
    const before = emptyCatalogue(ID);
    const e = { id: `${ID}@v1`, version: 1, project: ID, runId: 'r', status: 'review', statusHistory: [], outputs: [], deliveries: [], qc: { status: 'pass', a: 1 } } as unknown as CatalogueEntry;
    transitionVersion(e, 'review', 'registered', { at: AT });
    before.entries.push(e);
    before.nextVersion = 2;
    const reordered = JSON.parse(JSON.stringify(before)) as CatalogueFile;
    reordered.entries[0] = Object.fromEntries(Object.entries(reordered.entries[0]).reverse()) as unknown as CatalogueEntry;
    (reordered.entries[0] as unknown as { qc: unknown }).qc = { a: 1, status: 'pass' };
    expect(() => assertCatalogueChange(before, reordered)).not.toThrow();
  });
});

describe('pruning', () => {
  it('keeps the newest drafts and every pinned version; an older draft loses its bytes, never its entry', async () => {
    expect(DRAFT_HISTORY_KEEP).toBe(5);
    await register(); // v1: delivered below, so pinned
    const d = await recordDelivery(ID, 1, { transport: 'local', manifestSha256: 'm'.repeat(64), files: [], location: {} });
    expect(d.id).toMatch(/^local:\d{4}-\d\d-\d\dT[\d:.]+Z:[0-9a-f]{6}$/);
    await register(); // v2: approved below, so pinned
    await updateCatalogue(ID, (c) => void approveVersion(c, 2, { by: 'desk', at: AT, hash: filmOf(versionOf(c, 2)!)!.sha256 }));
    expect(pinned(versionOf(cat(), 1)!) && pinned(versionOf(cat(), 2)!)).toBe(true);
    const pruned: number[][] = [];
    for (let v = 3; v <= 9; v++) pruned.push((await register()).pruned);
    // v3 goes when v8 arrives (five newer drafts hold their bytes), v4 when v9 does; v1 and v2 stay
    expect(pruned).toEqual([[], [], [], [], [], [3], [4]]);
    expect(fs.readdirSync(outDir(ID).outputs).sort()).toEqual([1, 2, 5, 6, 7, 8, 9].map((n) => versionDirName(n, 'draft')));
    const c = cat();
    expect(c.entries.map((e) => e.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const e of c.entries)
      expect(
        e.outputs.every((o) => o.present),
        `v${e.version}`,
      ).toBe(e.version !== 3 && e.version !== 4);
    // the pruned entries keep everything they recorded
    expect(versionOf(c, 3)).toMatchObject({ status: 'superseded', manifestSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(filmOf(versionOf(c, 3)!)!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await pruneVersionBytes(ID)).toEqual([]); // nothing more to prune
    expect((await pruneVersionBytes(ID, { keep: 1 })).sort()).toEqual([5, 6, 7, 8]); // a smaller budget: still never the pinned
    expect(fs.readdirSync(outDir(ID).outputs).sort()).toEqual([1, 2, 9].map((n) => versionDirName(n, 'draft')));
  }, 120_000);

  // Regression (Graphify review of 3c4d82f, pull request 19, the same cause in the pruning): the drafts of another output
  // directory on the same projects tree were counted and marked not present, while their files stayed on disk.
  it('prunes the versions of this output directory alone: those registered in another keep their bytes and their flags', async () => {
    const checkout = paths.root;
    paths.root = root;
    try {
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out-repeat'));
      await register(); // v1
      await register(); // v2
      const there = outDir(ID).outputs;
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out'));
      await register(); // v3
      await register(); // v4
      expect(await pruneVersionBytes(ID, { keep: 1 })).toEqual([3]);
      const present = Object.fromEntries(cat().entries.map((e) => [e.version, e.outputs.every((o) => o.present)]));
      expect(present).toEqual({ 1: true, 2: true, 3: false, 4: true });
      expect(fs.readdirSync(there).sort()).toEqual([1, 2].map((n) => versionDirName(n, 'draft')));
      expect(fs.readdirSync(outDir(ID).outputs)).toEqual([versionDirName(4, 'draft')]);
    } finally {
      paths.root = checkout;
    }
  }, 60_000);

  it('never prunes a final: finals are archived', async () => {
    for (let v = 1; v <= 7; v++) expect((await register({ quality: 'final' })).pruned).toEqual([]);
    expect(await pruneVersionBytes(ID, { keep: 0 })).toEqual([]);
    expect(fs.readdirSync(outDir(ID).outputs)).toHaveLength(7);
    expect(cat().entries.every((e) => e.outputs.every((o) => o.present))).toBe(true);
    // each quality keeps its own newest: drafts do not push previews out
    for (let i = 0; i < 3; i++) await register({ quality: 'preview' });
    for (let i = 0; i < 6; i++) await register({ quality: 'draft' });
    const kept = fs.readdirSync(outDir(ID).outputs);
    expect(kept.filter((n) => n.endsWith('-preview'))).toHaveLength(3);
    expect(kept.filter((n) => n.endsWith('-draft'))).toHaveLength(5);
    expect(kept.filter((n) => n.endsWith('-final'))).toHaveLength(7);
  }, 120_000);
});

describe('verifyVersion', () => {
  // Regression (X19 O5, scenario evidence): two output directories on one projects tree (R1 in out/, its repeat R1b in
  // out-repeat/): verify from either found the other's versions "not present" and wrote their `present` flags false,
  // although each entry records the output directory it was registered in (`outputRoot`). Output directories inside the
  // checkout are recorded relative to it; this checkout is the scratch root here.
  it("looks for a version's files in the output directory it was registered in, and falls back to this run's", async () => {
    const checkout = paths.root;
    paths.root = root;
    try {
      const out = path.join(root, 'out');
      const repeat = path.join(root, 'out-repeat');
      vi.stubEnv('FAE_OUTPUT_DIR', out);
      const v1 = await register();
      vi.stubEnv('FAE_OUTPUT_DIR', repeat);
      const v2 = await register();
      expect([v1.entry.outputRoot, v2.entry.outputRoot]).toEqual(['out', 'out-repeat']);
      for (const [here, other, otherRoot] of [
        [repeat, 1, 'out'],
        [out, 2, 'out-repeat'],
      ] as const) {
        vi.stubEnv('FAE_OUTPUT_DIR', here);
        const r = await verifyVersion(ID, undefined, { decode: 'none' });
        expect(r.presentChanged, here).toEqual([]);
        for (const v of r.versions) {
          expect(
            v.outputs.map((o) => o.status),
            `v${v.version} from ${here}`,
          ).toEqual(v.outputs.map(() => 'ok'));
          expect(v.present).toBe(true);
          expect(v.root).toBe(v.version === other ? otherRoot : undefined);
        }
        expect(verificationLines(r).find((l) => l.includes(`v000${other}`))).toContain(`(in ${otherRoot}, where it was registered)`);
      }
      expect(cat().entries.flatMap((e) => e.outputs.map((o) => o.present))).not.toContain(false);
      // a recorded directory that is not here: this run's output directory, as before
      fs.rmSync(repeat, { recursive: true, force: true });
      const r = await verifyVersion(ID, 2, { decode: 'none' });
      expect(r.versions[0].root).toBeUndefined();
      expect(new Set(r.versions[0].outputs.map((o) => o.status))).toEqual(new Set(['missing']));
    } finally {
      paths.root = checkout;
    }
  }, 60_000);

  // Regression (review of X19 O5): "inside the checkout" was tested on the recorded name only, so a link in the checkout
  // to a directory outside it was honoured, and verify read (and flipped `present` for) files outside the checkout
  it('never honours a recorded output directory that is a link in the checkout to a directory outside it', () => {
    const checkout = paths.root;
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-outside-'));
    fs.mkdirSync(path.join(outside, 'sub'));
    paths.root = path.join(root, 'checkout');
    try {
      fs.mkdirSync(path.join(paths.root, 'out'), { recursive: true });
      fs.symlinkSync(outside, path.join(paths.root, 'away'));
      fs.symlinkSync(path.join(paths.root, 'out'), path.join(paths.root, 'here'));
      expect(outputRootOf({ outputRoot: 'out' })).toBe(path.join(paths.root, 'out'));
      expect(outputRootOf({ outputRoot: 'here' }), 'a link to a directory of the checkout').toBe(path.join(paths.root, 'here'));
      expect(outputRootOf({ outputRoot: 'away' })).toBe(paths.output);
      expect(outputRootOf({ outputRoot: 'away/sub' })).toBe(paths.output);
    } finally {
      paths.root = checkout;
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('verifies a version made by a run: hashes, read-only files, the film, preview and poster decoded, the manifest', async () => {
    const v = await register({ quality: 'final', qcDir: writeQc() }, {});
    await updateRecord(ID, (r) => void r.history.push(historyOf(v.entry)));
    const r = await verifyVersion(ID);
    expect(r).toMatchObject({ project: ID, ok: true, orphans: [], recordMismatches: [], invariants: [], presentChanged: [] });
    expect(r.versions).toHaveLength(1);
    const one = r.versions[0];
    expect(one).toMatchObject({ version: 1, quality: 'final', status: 'review', dir: `${ID}/outputs/v0001-final`, present: true, failures: [], manifest: { problems: [], sha256Match: true } });
    expect(one.outputs.map((o) => o.status)).toEqual(v.entry.outputs.map(() => 'ok'));
    expect(one.validations.map((x) => [x.kind, x.ok, x.failed])).toEqual([
      ['final', true, []],
      ['poster', true, []],
      ['preview', true, []],
    ]);
    expect((await verifyVersion(ID, 1)).ok).toBe(true);
    await expect(verifyVersion(ID, 2)).rejects.toThrow(/has no version 2 \(versions: 1\)/);
    await expect(verifyVersion('testbed-none')).rejects.toThrow(/has no catalogue/);
  }, 60_000);

  it('reports a version file that became writable or changed, and never rewrites a hash', async () => {
    const v = await register({ quality: 'final', qcDir: writeQc() });
    const recorded = structuredClone(cat());
    const report = path.join(v.dir, 'qc-report.md');
    fs.chmodSync(report, 0o644);
    let r = await verifyVersion(ID, undefined, { decode: 'none' });
    expect(r.ok).toBe(false);
    expect(r.versions[0].outputs.find((o) => o.path.endsWith('qc-report.md'))).toMatchObject({ status: 'writable', detail: expect.stringContaining('mode 644') });
    expect(r.versions[0].failures).toEqual([expect.stringMatching(/qc-report\.md: writable \(mode 644: a version file must be read-only\)/)]);
    // someone edited it (the reason a version file is read-only)
    fs.appendFileSync(report, 'edited\n');
    r = await verifyVersion(ID, undefined, { decode: 'none' });
    expect(r.ok).toBe(false);
    expect(r.versions[0].outputs.find((o) => o.path.endsWith('qc-report.md'))!.status).toBe('changed');
    expect(r.versions[0].manifest).toMatchObject({ sha256Match: true, problems: [{ path: 'qc-report.md', issue: 'changed' }] });
    expect(r.presentChanged).toEqual([{ version: 1, path: `${ID}/outputs/v0001-final/qc-report.md`, present: false }]);
    // the catalogue: only `present` of that file changed; every hash is as registered
    const now = cat();
    expect(now.entries[0].outputs.map((o) => [o.path, o.sha256, o.bytes])).toEqual(recorded.entries[0].outputs.map((o) => [o.path, o.sha256, o.bytes]));
    expect(now.entries[0].outputs.filter((o) => !o.present).map((o) => path.basename(o.path))).toEqual(['qc-report.md']);
    // an in-place write to the working copy would change the film of the version too: the link is why files are read-only
    fs.chmodSync(workingCopy('final'), 0o644);
    fs.appendFileSync(workingCopy('final'), 'x');
    r = await verifyVersion(ID, 1, { decode: 'none' });
    expect(r.versions[0].outputs.find((o) => o.kind === 'final')!.status).toBe('changed');
    expect(r.ok).toBe(false);
  }, 60_000);

  it('marks the outputs of a deleted version not present (not a failure), and present again when they are back', async () => {
    const v1 = await register({ quality: 'final' });
    await register({ quality: 'final', source: otherFilm });
    const aside = path.join(root, 'aside');
    fs.renameSync(v1.dir, aside); // the container was reset, or the directory was removed
    let r = await verifyVersion(ID, undefined, { decode: 'none' });
    expect(r.ok).toBe(true);
    expect(r.versions[0]).toMatchObject({ version: 1, present: false, failures: [] });
    expect(r.versions[0].outputs.every((o) => o.status === 'missing')).toBe(true);
    expect(r.versions[1]).toMatchObject({ version: 2, present: true, failures: [] });
    expect(r.presentChanged.map((c) => [c.version, c.present])).toEqual(v1.entry.outputs.map(() => [1, false]));
    expect(versionOf(cat(), 1)!.outputs.every((o) => !o.present)).toBe(true);
    expect(versionOf(cat(), 2)!.outputs.every((o) => o.present)).toBe(true);
    expect(filmOf(versionOf(cat(), 1)!)!.sha256).toBe(filmOf(v1.entry)!.sha256);
    // asked for by number, a version without its film fails
    r = await verifyVersion(ID, 1, { decode: 'none' });
    expect(r.ok).toBe(false);
    expect(r.versions[0].failures).toEqual(['the film of v1 is not present (pruned, or made in another container)']);
    expect(r.presentChanged).toEqual([]);
    // restored: present again
    fs.renameSync(aside, v1.dir);
    r = await verifyVersion(ID, 1, { decode: 'none' });
    expect(r.ok).toBe(true);
    expect(r.presentChanged.every((c) => c.present)).toBe(true);
    expect(versionOf(cat(), 1)!.outputs.every((o) => o.present)).toBe(true);
  }, 60_000);

  it('reports orphan directories and never adopts them', async () => {
    await register();
    const outputs = outDir(ID).outputs;
    fs.mkdirSync(path.join(outputs, 'v0007-draft'));
    fs.writeFileSync(path.join(outputs, 'v0007-draft', 'manifest.json'), '{"files":[]}');
    fs.mkdirSync(path.join(outputs, 'v0004-final.tmp-run-gone'));
    fs.mkdirSync(path.join(outputs, 'notes'));
    const r = await verifyVersion(ID, undefined, { decode: 'none' });
    expect(r.ok).toBe(true); // reported: the registered versions are intact
    expect(r.orphans).toEqual([
      { name: 'notes', reason: 'not a version directory' },
      { name: 'v0004-final.tmp-run-gone', reason: 'a temporary directory of run run-gone (a registration that did not finish)' },
      { name: 'v0007-draft', reason: expect.stringContaining('a version directory without a catalogue entry') },
    ]);
    expect(cat().entries.map((e) => e.version)).toEqual([1]);
    expect(fs.readdirSync(outputs).sort()).toEqual(['notes', 'v0001-draft', 'v0004-final.tmp-run-gone', 'v0007-draft']);
    // a number a directory carries is never given again
    expect((await register()).entry.version).toBe(8);
    expect((await verifyVersion(ID, 1, { decode: 'none' })).orphans).toEqual([]); // one version asked for: its files only
  }, 60_000);

  it('reports a version the record does not name (the catalogue was written, production.json not)', async () => {
    const v = await register();
    let r = await verifyVersion(ID, undefined, { decode: 'none' });
    expect(r.recordMismatches).toEqual([`v1: run ${v.entry.runId} is not in production.json`]);
    await updateRecord(ID, (rec) => void rec.history.push({ ...historyOf(v.entry), output: { ...historyOf(v.entry).output!, version: undefined } }));
    r = await verifyVersion(ID, undefined, { decode: 'none' });
    expect(r.recordMismatches).toEqual([expect.stringContaining(`run ${v.entry.runId}'s record does not name v1`)]);
    await updateRecord(ID, (rec) => void (rec.history[0].output!.version = 1));
    expect((await verifyVersion(ID, undefined, { decode: 'none' })).recordMismatches).toEqual([]);
  }, 60_000);

  it('verifyFile checks a retrieved copy against the manifest it came with, or a given SHA-256', async () => {
    const v = await register({ quality: 'final' }, {});
    const names = versionFileNames(ID, 1, 'final');
    const manifest = path.join(v.dir, 'manifest.json');
    const got = path.join(root, 'downloads');
    fs.mkdirSync(got);
    for (const n of [names.film, names.preview, names.poster]) fs.copyFileSync(path.join(v.dir, n), path.join(got, n));
    const film = await verifyFile(path.join(got, names.film), { manifest });
    expect(film).toMatchObject({ file: names.film, preset: 'review-h264@1.0.0', sha256Match: true, ok: true, sha256: filmOf(v.entry)!.sha256 });
    expect(film.validation.facts.decode).toMatchObject({ mode: 'strict', videoFrames: 60 });
    expect(await verifyFile(path.join(got, names.preview), { manifest })).toMatchObject({ preset: 'preview-h264@1.0.0', sha256Match: true, ok: true });
    expect(await verifyFile(path.join(got, names.poster), { manifest })).toMatchObject({ preset: 'poster@1.0.0', sha256Match: true, ok: true });
    expect(await verifyFile(path.join(got, names.film), { sha256: filmOf(v.entry)!.sha256 })).toMatchObject({ sha256Match: true, ok: true });
    expect(await verifyFile(path.join(got, names.film))).toMatchObject({ sha256Match: undefined, ok: true }); // nothing to compare with: its encoding only
    // a copy cut off in transit: another hash, and it does not decode to the end
    const cut = path.join(got, 'cut', names.film);
    fs.mkdirSync(path.dirname(cut));
    fs.writeFileSync(cut, fs.readFileSync(path.join(got, names.film)).subarray(0, 9000));
    const bad = await verifyFile(cut, { manifest });
    expect(bad).toMatchObject({ sha256Match: false, ok: false });
    expect(bad.validation.ok).toBe(false);
    expect(await verifyFile(path.join(got, names.film), { sha256: '0'.repeat(64) })).toMatchObject({ sha256Match: false, ok: false });
    await expect(verifyFile(path.join(got, 'cut', names.film).replace(names.film, 'unlisted.mp4'), { manifest })).rejects.toThrow(/unlisted\.mp4 is not listed in manifest\.json/);
  }, 60_000);
});

describe('backfill', () => {
  /** a record of films made before the catalogue: a draft (film on disk), a final (approved, on disk), a failed run, a film without a verdict */
  async function oldRecord() {
    const draft = compose('draft');
    const final = compose('final', otherFilm);
    const out = (file: string, extra: Partial<NonNullable<HistoryEntry['output']>> = {}) => ({
      file: `$FAE_OUTPUT_DIR/${ID}/final/${path.basename(file)}`,
      sha256: fileSha256(file),
      bytes: fs.statSync(file).size,
      duration: 2,
      ...extra,
    });
    const run = (runId: string, o: Partial<HistoryEntry>): HistoryEntry => ({ runId, startedAt: AT, finishedAt: AT, status: 'succeeded', quality: 'draft', stages: {}, specHash: 'old-spec', ...o });
    await updateRecord(ID, (r) => {
      r.history.push(run('old-draft', { qc: 'warn', output: out(draft), production: { state: 'blocked', blockers: ['draft quality'] } }));
      r.history.push(
        run('old-final', { quality: 'final', status: 'awaiting-approval', qc: 'pass', output: out(final), production: { state: 'ready-for-review', blockers: [] }, scriptApproved: true }),
      );
      r.history.push(run('old-failed', { status: 'failed', error: 'render failed' }));
      r.history.push(run('old-preview', { quality: 'preview', output: { file: `$FAE_OUTPUT_DIR/${ID}/final/${ID}.preview.mp4`, sha256: 'e'.repeat(64), bytes: 5, duration: 2 } }));
      r.approvals.film = { hash: fileSha256(final), by: 'desk', at: AT, note: 'the cut' };
    });
    return { draft, final };
  }

  it('a dry run shows the entries a backfill would add, and writes nothing', async () => {
    const { draft, final } = await oldRecord();
    const record = fs.readFileSync(recordFile(ID), 'utf8');
    const dry = await backfill(ID, { dryRun: true, by: 'tester' });
    expect(fs.existsSync(catalogueFile(ID))).toBe(false);
    expect(fs.readFileSync(recordFile(ID), 'utf8')).toBe(record);
    expect(dry.skipped).toEqual(['old-preview: no QC verdict recorded']);
    expect(dry.entries.map((e) => [e.version, e.runId, e.quality, e.status])).toEqual([
      [1, 'old-draft', 'draft', 'review'],
      [2, 'old-final', 'final', 'approved'],
    ]);
    // the real one adds exactly those
    const real = await backfill(ID, { by: 'tester' });
    const strip = (es: CatalogueEntry[]) => es.map((e) => ({ ...e, backfilled: undefined, statusHistory: e.statusHistory.map((h) => ({ ...h, at: '' })) }));
    expect(strip(real.entries)).toEqual(strip(dry.entries));
    const c = cat();
    expect(c).toMatchObject({ nextVersion: 3, entries: [{ version: 1 }, { version: 2 }] });
    expect(checkCatalogue(c)).toEqual([]);
    expect(c.entries[0]).toMatchObject({
      id: `${ID}@v1`,
      backfilled: { from: 'production.json' },
      specHash: 'old-spec',
      shots: [],
      manifestSha256: '',
      qc: { status: 'warn', production: { state: 'blocked' } },
      outputs: [{ kind: 'final', path: `${ID}/final/${path.basename(draft)}`, sha256: fileSha256(draft), present: true }],
    });
    expect(c.entries[0].statusHistory[0]).toMatchObject({ from: null, to: 'review', by: 'tester', reason: 'backfilled from production.json (run succeeded, QC warn)' });
    expect(c.entries[1]).toMatchObject({
      status: 'approved',
      approval: { by: 'desk', at: AT, hash: fileSha256(final), note: 'the cut' },
      encoder: { ffmpeg: 'unknown', video: 'delivery-h264@1.0.0' },
    });
    expect(versionDirOf(c.entries[0])).toBeUndefined(); // no version directory: its bytes are the working copy
    // again: nothing to add
    expect(await backfill(ID)).toEqual({ entries: [], skipped: ['old-draft: registered already', 'old-final: registered already', 'old-preview: no QC verdict recorded'] });
    // a run registers after them
    expect((await register()).entry.version).toBe(3);
    expect(statuses()).toEqual({ 1: 'superseded', 2: 'approved', 3: 'review' });
  }, 60_000);

  it('keeps the film the record approved as the approved version, although a later final run followed it', async () => {
    // the legacy `fae approve film` approved the last film, a final; a later final run was never approved
    const approvedSha = fileSha256(otherFilm);
    const later = compose('final', fx.film);
    const final = (runId: string, sha256: string): HistoryEntry => ({
      runId,
      startedAt: AT,
      finishedAt: AT,
      status: 'awaiting-approval',
      quality: 'final',
      stages: {},
      qc: 'pass',
      production: { state: 'ready-for-review', blockers: [] },
      output: { file: `$FAE_OUTPUT_DIR/${ID}/final/${ID}.mp4`, sha256, bytes: 1, duration: 2 },
    });
    await updateRecord(ID, (r) => {
      r.history.push(final('old-approved', approvedSha), final('old-later', fileSha256(later)));
      r.approvals.film = { hash: approvedSha, by: 'desk', at: AT };
    });
    const dry = await backfill(ID, { dryRun: true });
    expect(dry.entries.map((e) => [e.version, e.runId, e.status])).toEqual([
      [1, 'old-approved', 'approved'],
      [2, 'old-later', 'review'],
    ]);
    await backfill(ID);
    expect(statuses()).toEqual({ 1: 'approved', 2: 'review' });
    expect(versionOf(cat(), 1)).toMatchObject({ approval: { by: 'desk', at: AT, hash: approvedSha } });
    expect(checkCatalogue(cat())).toEqual([]);
  }, 60_000);

  it('records a film that is no longer on disk as not present, and verify reports a replaced working copy as missing', async () => {
    const { draft } = await oldRecord();
    fs.rmSync(draft);
    const r = await backfill(ID);
    expect(r.entries[0].outputs[0]).toMatchObject({ present: false, path: `${ID}/final/${ID}.draft.mp4` });
    expect(r.entries[1].outputs[0].present).toBe(true);
    // a later run replaces the final working copy: the backfilled film is gone, which is not a changed version file
    compose('final', fx.film);
    const v = await verifyVersion(ID, undefined, { decode: 'none' });
    expect(v.ok).toBe(true);
    expect(v.versions[1].outputs[0]).toMatchObject({ status: 'missing', detail: expect.stringContaining('a later run replaced it') });
    expect(v.presentChanged).toEqual([{ version: 2, path: `${ID}/final/${ID}.mp4`, present: false }]);
    expect(cat().entries[1].outputs[0].sha256).toBe(fileSha256(otherFilm));
  }, 60_000);
});

describe('deliveries', () => {
  const files = [
    { path: `${ID}/delivery/v0001-x/film.mp4`, sha256: 'a'.repeat(64), bytes: 100 },
    { path: `${ID}/delivery/v0001-x/manifest.json`, sha256: 'b'.repeat(64), bytes: 10 },
  ];
  const delivery = () =>
    recordDelivery(ID, 1, {
      transport: 'outbox',
      target: 'claude-file',
      manifestSha256: 'b'.repeat(64),
      files,
      packageDir: `${ID}/delivery/v0001-x`,
      location: { path: `${ID}/outbox/v0001-claude-file` },
      retrieval: { state: 'staged' },
    });

  it('records deliveries append-only, with ids that never collide, on a version in review or approved only', async () => {
    await register({ quality: 'final' });
    const at = '2026-03-04T05:06:07.000Z';
    const made = await Promise.all(Array.from({ length: 8 }, () => recordDelivery(ID, 1, { transport: 'local', createdAt: at, manifestSha256: 'b'.repeat(64), files, location: {} })));
    expect(new Set(made.map((d) => d.id)).size).toBe(8);
    for (const d of made) expect(d).toMatchObject({ id: expect.stringMatching(new RegExp(`^local:${at.replace(/[.]/g, '\\.')}:[0-9a-f]{6}$`)), createdAt: at, retrieval: { state: 'not-tested' } });
    expect(
      cat()
        .entries[0].deliveries.map((d) => d.id)
        .sort(),
    ).toEqual(made.map((d) => d.id).sort());
    expect(pinned(cat().entries[0])).toBe(true);
    // a path that leaves the output directory is refused; so is a version that is superseded or missing
    await expect(recordDelivery(ID, 1, { transport: 'local', manifestSha256: 'x', files: [{ path: '/abs/film.mp4', sha256: 'a', bytes: 1 }], location: {} })).rejects.toThrow(
      /not a relative path inside the output directory/,
    );
    await expect(recordDelivery(ID, 1, { transport: 'local', manifestSha256: 'x', files: [], location: { path: '../elsewhere' } })).rejects.toThrow(/not a relative path/);
    await expect(recordDelivery(ID, 2, { transport: 'local', manifestSha256: 'x', files: [], location: {} })).rejects.toThrow(/has no version 2/);
    await register({ quality: 'final' });
    await expect(recordDelivery(ID, 1, { transport: 'local', manifestSha256: 'x', files: [], location: {} })).rejects.toThrow(/v1 is superseded: only a version in review or approved is delivered/);
    expect(cat().entries[0].deliveries).toHaveLength(8);
  }, 60_000);

  it('a receipt records what the sending side saw: sent needs the SHA-256 of a file of the delivery', async () => {
    await register({ quality: 'final' });
    const d = await delivery();
    await expect(recordReceipt(ID, 1, d.id, {})).rejects.toThrow(/needs its SHA-256/);
    await expect(recordReceipt(ID, 1, d.id, { sentSha256: 'c'.repeat(64) })).rejects.toThrow(/no file of delivery .* has sha256 c{64}/);
    await expect(recordReceipt(ID, 1, 'outbox:nope:000000', { sentSha256: 'a'.repeat(64) })).rejects.toThrow(/v1 has no delivery outbox:nope:000000 \(deliveries: outbox:/);
    await expect(recordReceipt(ID, 1, d.id, { state: 'failed' })).rejects.toThrow(/a failed retrieval needs the reason/);
    const sent = await recordReceipt(ID, 1, d.id, { sentSha256: 'a'.repeat(64), evidence: 'the tool answered: sent, file id f-1', by: 'tester', at: AT });
    expect(sent.retrieval).toEqual({ state: 'sent', at: AT, sha256Match: true, by: 'tester', evidence: `${ID}/delivery/v0001-x/film.mp4 (aaaaaaaaaaaa): the tool answered: sent, file id f-1` });
    // a second receipt adds its evidence; automated carries what a program checked; the location only gains fields
    const auto = await recordReceipt(ID, 1, d.id, {
      state: 'automated',
      evidence: 'downloaded and re-hashed',
      manifestVerified: true,
      decodeOk: true,
      framesDecoded: 60,
      location: { artifactId: 42, path: `${ID}/elsewhere` },
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    expect(auto.retrieval).toMatchObject({ state: 'automated', sha256Match: true, manifestVerified: true, decodeOk: true, framesDecoded: 60 });
    expect(auto.retrieval.evidence!.split('\n')).toHaveLength(2);
    expect(auto.location).toEqual({ path: `${ID}/outbox/v0001-claude-file`, artifactId: 42 }); // the path it had stays
    expect(auto.expiresAt).toBe('2027-01-01T00:00:00.000Z');
    // it only moves forward
    await expect(recordReceipt(ID, 1, d.id, { sentSha256: 'a'.repeat(64) })).rejects.toThrow(/cannot go back \(automated → sent\)/);
    expect(cat().entries[0].deliveries[0].retrieval.state).toBe('automated');
  }, 60_000);

  it('an automated retrieval is recorded only with the manifest verified and the film decoded; a check that failed is a failed retrieval', async () => {
    await register({ quality: 'final' });
    const d = await delivery();
    // automated counts as a verified retrieval (an approved version with one is delivered): it needs what a program checked
    await expect(recordReceipt(ID, 1, d.id, { state: 'automated', evidence: 'looked fine' })).rejects.toThrow(/an automated retrieval records what a program checked/);
    await expect(recordReceipt(ID, 1, d.id, { state: 'automated', manifestVerified: true })).rejects.toThrow(/a full decode \(--decode-ok\)/);
    await expect(recordReceipt(ID, 1, d.id, { state: 'automated', decodeOk: true })).rejects.toThrow(/the manifest \(--manifest-verified\)/);
    await expect(recordReceipt(ID, 1, d.id, { state: 'automated', manifestVerified: true, decodeOk: false })).rejects.toThrow(/record it as failed/);
    expect(cat().entries[0].deliveries[0].retrieval.state).toBe('staged');
    // the CLI refuses it the same way
    await expect(catalogueCommand.run(parseArgs(['catalogue', 'receipt', ID, 'v1', `--delivery=${d.id}`, '--state=automated', '--evidence=downloaded']))).rejects.toThrow(
      /an automated retrieval records what a program checked/,
    );
    expect(cat().entries[0].deliveries[0].retrieval.state).toBe('staged');
    // what a program checked, given together, is recorded
    const ok = await recordReceipt(ID, 1, d.id, { state: 'automated', manifestVerified: true, decodeOk: true, framesDecoded: 60, sentSha256: 'a'.repeat(64), at: AT });
    expect(ok.retrieval).toMatchObject({ state: 'automated', manifestVerified: true, decodeOk: true, framesDecoded: 60, sha256Match: true });
  }, 60_000);

  it('a confirmation records who retrieved the film and what they saw; a copy that matches no file is a failed retrieval', async () => {
    await register({ quality: 'final' });
    const d = await delivery();
    await expect(confirmRetrieval(ID, 1, d.id, { by: '', note: 'played' })).rejects.toThrow(/names who retrieved the file/);
    await expect(confirmRetrieval(ID, 1, d.id, { by: 'operator', note: '  ' })).rejects.toThrow(/states what the person saw/);
    const ok = await confirmRetrieval(ID, 1, d.id, { by: 'operator', note: 'played to the end, 2 s, sound present', sha256: 'A'.repeat(64), at: AT });
    expect(ok.retrieval).toMatchObject({ state: 'user-confirmed', by: 'operator', note: 'played to the end, 2 s, sound present', sha256Match: true, at: AT });
    // a second delivery, whose copy does not match
    const d2 = await delivery();
    const bad = await confirmRetrieval(ID, 1, d2.id, { by: 'operator', note: 'it played', sha256: 'c'.repeat(64) });
    expect(bad.retrieval).toMatchObject({ state: 'failed', sha256Match: false, note: expect.stringContaining('is not a file of this delivery') });
    await expect(confirmRetrieval(ID, 1, d2.id, { by: 'operator', note: 'it played' })).rejects.toThrow(/stays failed \(record a new delivery\)/);
    // without a hash, the confirmation stands on the person's word
    const d3 = await delivery();
    expect((await confirmRetrieval(ID, 1, d3.id, { by: 'operator', note: 'played' })).retrieval).toMatchObject({ state: 'user-confirmed' });
    expect((await confirmRetrieval(ID, 1, d3.id, { by: 'operator', note: 'played' })).retrieval.sha256Match).toBeUndefined();
  }, 60_000);
});

describe('fae catalogue', () => {
  const run = (...argv: string[]) => catalogueCommand.run(parseArgs(['catalogue', ...argv]));
  const printed = (log: { mock: { calls: unknown[][] } }) => log.mock.calls.flat().join('\n');

  // Regression (scenario H, 2026-12-21): `catalogue show` printed "narration kokoro (scratch)" for a final film of a spec
  // with no narration line, although no voice was made
  it('shows a version with no narration line as having none, never as a scratch voice', async () => {
    await register({ quality: 'final', narration: { provider: 'kokoro', tiers: [], production: false } });
    await register({ quality: 'draft', narration: { provider: 'flite', tiers: ['scratch'], production: false } });
    const audio = (v: number) => versionDetail(versionOf(cat(), v)!).find((l) => l.startsWith('audio:'));
    expect(audio(1)).toBe('audio:     mix, -14.2 LUFS   narration none: the spec has no narration line (voice provider "kokoro" made no voice)');
    expect(audio(2)).toBe('audio:     mix, -14.2 LUFS   narration flite (not production narration)');
  });

  it('lists and shows versions, as text and as JSON', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await run();
    expect(printed(log)).toContain('0 production(s) with registered versions, 1 without');
    await register({ quality: 'final' });
    await register({ quality: 'draft' });
    log.mockClear();
    await run('list');
    expect(printed(log)).toMatch(new RegExp(`^${ID}\\n  v0001  final    review .*QC pass .* sha [0-9a-f]{12}  present\\n  v0002  draft    review`, 'm'));
    expect(printed(log)).toContain('1 production(s) with registered versions');
    log.mockClear();
    await run('list', '--json');
    expect(JSON.parse(printed(log))).toEqual([
      {
        id: ID,
        local: false,
        nextVersion: 3,
        versions: [
          { version: 1, quality: 'final', status: 'review', completedAt: AT, qc: 'pass', sha256: expect.stringMatching(/^[0-9a-f]{64}$/), present: true, pinned: false, deliveries: 0 },
          { version: 2, quality: 'draft', status: 'review', completedAt: AT, qc: 'pass', sha256: expect.stringMatching(/^[0-9a-f]{64}$/), present: true, pinned: false, deliveries: 0 },
        ],
      },
    ]);
    log.mockClear();
    await run('show', ID);
    expect(printed(log)).toContain(`${ID}: 2 version(s), next v3`);
    log.mockClear();
    await run('show', ID, 'v1');
    const detail = printed(log);
    expect(detail).toContain(`${ID}@v1  The Catalogue Test (ARCHIVE 900)`);
    expect(detail).toMatch(/final {9}testbed-temporal-reference\/outputs\/v0001-final\/testbed-temporal-reference-v0001-final\.mp4 .* 72x128 30 fps .* validation ok/);
    expect(detail).toContain('preview       not made: not derived in this test');
    expect(detail).toMatch(/\(new\) → review {2}registered \(QC pass\)/);
    expect(detail).not.toContain(root);
    log.mockClear();
    await run('show', ID, '2', '--json');
    expect(JSON.parse(printed(log))).toEqual(versionOf(cat(), 2));
    await expect(run('show', ID, 'v9')).rejects.toThrow(/has no version v9 \(versions: 1, 2\)/);
    await expect(run('show', 'testbed-none')).rejects.toThrow(/has no catalogue/);
    await expect(run('show')).rejects.toThrow(/^usage: catalogue/);
    await expect(run('publish', ID)).rejects.toThrow(/unknown catalogue command "publish"/);
  }, 60_000);

  it('verify exits 0 for intact versions and 1 for a changed file; it is refused while a run holds the run lock', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const v = await register({ quality: 'final', qcDir: writeQc() });
    await run('verify', ID, '--decode=none');
    expect(process.exitCode).toBe(0);
    expect(printed(log)).toMatch(/✓ v0001 final \(review\): \d+\/\d+ file\(s\) match; validated: final ok; manifest ok/);
    expect(printed(log)).toContain(`✓ ${ID}: 1 version(s) verified`);
    expect(fs.existsSync(path.join(outDir(ID).base, DIR_LOCK_FILE))).toBe(false); // the run lock is released
    // a run in progress: refused at once, naming the holder
    const holder = {
      pid: process.ppid,
      host: os.hostname(),
      token: '11111111-2222-3333-4444-555555555555',
      since: 'the test',
      started: processStart(process.ppid),
      pidNs: fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : undefined,
    };
    fs.writeFileSync(path.join(outDir(ID).base, DIR_LOCK_FILE), JSON.stringify(holder));
    const t0 = Date.now();
    await expect(run('verify', ID, '--decode=none')).rejects.toThrow(new RegExp(`${ID}: a run is in progress \\(pid ${process.ppid} on .*, since the test\\): catalogue verify waits for it to end`));
    expect(Date.now() - t0).toBeLessThan(2_000);
    await expect(underRunLock(ID, 'catalogue backfill', async () => 1)).rejects.toThrow(/catalogue backfill waits for it to end/);
    fs.rmSync(path.join(outDir(ID).base, DIR_LOCK_FILE));
    // a changed file: exit 1, the failure named
    fs.chmodSync(path.join(v.dir, 'qc-report.md'), 0o644);
    fs.appendFileSync(path.join(v.dir, 'qc-report.md'), 'edited\n');
    log.mockClear();
    await run('verify', ID, 'v1', '--decode=none');
    expect(process.exitCode).toBe(1);
    expect(printed(log)).toMatch(/✗ v0001 final/);
    expect(printed(log)).toContain('hashes are never rewritten');
    await expect(run('verify', ID, '--decode', 'none')).rejects.toThrow(/--decode takes a value: write --decode=<value>/);
    await expect(run('verify', ID, '--decode=fast')).rejects.toThrow(/--decode takes strict, qc or none/);
  }, 60_000);

  it('verify-file, backfill, receipt and confirm work from the command line', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const v = await register({ quality: 'final' });
    const film = path.join(v.dir, versionFileNames(ID, 1, 'final').film);
    await run('verify-file', film, `--manifest=${path.join(v.dir, 'manifest.json')}`);
    expect(process.exitCode).toBe(0);
    expect(printed(log)).toContain('✓ the copy is intact');
    log.mockClear();
    await run('verify-file', film, `--sha256=${'0'.repeat(64)}`);
    expect(process.exitCode).toBe(1);
    expect(printed(log)).toContain('✗ the copy is not the delivered file');
    await expect(run('verify-file', film, '--sha256=abc')).rejects.toThrow(/--sha256 takes a SHA-256/);
    await expect(run('verify-file', path.join(root, 'none.mp4'))).rejects.toThrow(/no such file/);
    process.exitCode = undefined;

    log.mockClear();
    await run('backfill', ID, '--dry-run');
    expect(printed(log)).toContain('nothing to backfill');
    await expect(run('backfill', 'testbed-none')).rejects.toThrow();

    const d = await recordDelivery(ID, 1, {
      transport: 'outbox',
      target: 'claude-file',
      manifestSha256: 'b'.repeat(64),
      files: [{ path: `${ID}/outbox/x/film.mp4`, sha256: 'a'.repeat(64), bytes: 1 }],
      location: {},
    });
    await expect(run('receipt', ID, 'v1', '--delivery', d.id, `--sent-sha256=${'a'.repeat(64)}`)).rejects.toThrow(/--delivery takes a value: write --delivery=<value>/);
    await expect(run('receipt', ID, 'v1', `--delivery=${d.id}`)).rejects.toThrow(/needs its SHA-256/);
    log.mockClear();
    await run('receipt', ID, 'v1', `--delivery=${d.id}`, `--sent-sha256=${'A'.repeat(64)}`, '--evidence=sent, file id f-1');
    expect(printed(log)).toContain(`delivery ${d.id} is sent (sent is not retrieved`);
    expect(cat().entries[0].deliveries[0].retrieval).toMatchObject({ state: 'sent', sha256Match: true, by: 'operator', evidence: expect.stringContaining('sent, file id f-1') });
    await run(
      'receipt',
      ID,
      'v1',
      `--delivery=${d.id}`,
      '--state=automated',
      '--manifest-verified',
      '--decode-ok',
      '--frames-decoded=60',
      '--artifact-id=7',
      '--workflow-run=99',
      '--url=https://example.com/a/7',
      '--expires=2027-01-01',
    );
    expect(cat().entries[0].deliveries[0]).toMatchObject({
      expiresAt: '2027-01-01T00:00:00.000Z',
      location: { artifactId: 7, workflowRunId: 99, url: 'https://example.com/a/7' },
      retrieval: { state: 'automated', manifestVerified: true, decodeOk: true, framesDecoded: 60 },
    });
    await expect(run('receipt', ID, 'v1', `--delivery=${d.id}`, '--state=lost')).rejects.toThrow(/--state takes sent, automated or failed/);
    await expect(run('confirm', ID, 'v1', `--delivery=${d.id}`)).rejects.toThrow(/states what the person saw/);
    vi.stubEnv('FAE_OPERATOR', 'archive-desk');
    log.mockClear();
    await run('confirm', ID, 'v1', `--delivery=${d.id}`, '--note', 'played in a player, 2 s, sound present', `--sha256=${'a'.repeat(64)}`);
    expect(process.exitCode).toBe(0);
    expect(printed(log)).toContain('is user-confirmed (archive-desk, their copy matches)');
    expect(cat().entries[0].deliveries[0].retrieval).toMatchObject({ state: 'user-confirmed', by: 'archive-desk', note: 'played in a player, 2 s, sound present', sha256Match: true });
    await expect(run('confirm', ID, 'v1', '--note', 'x')).rejects.toThrow(/^usage: catalogue/);
  }, 60_000);

  it('valueOpt reads --name=value and refuses the spaced form, whose value the parser takes for an argument', () => {
    expect(valueOpt(parseArgs(['catalogue', '--delivery=abc']), 'delivery')).toBe('abc');
    expect(valueOpt(parseArgs(['catalogue']), 'delivery')).toBeUndefined();
    expect(() => valueOpt(parseArgs(['catalogue', '--delivery', 'abc']), 'delivery')).toThrow('--delivery takes a value: write --delivery=<value>');
    expect(() => valueOpt(parseArgs(['catalogue', '--delivery=']), 'delivery')).toThrow(/--delivery needs a value/);
  });
});
