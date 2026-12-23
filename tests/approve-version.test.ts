/**
 * `fae approve <id> film [--version=<n>]` (src/cli/commands/approve.ts, ADR-040, ADR-035): the approval binds a
 * catalogue version. The default target is the newest final in review; the version becomes approved, the one approved
 * before it superseded, and `approvals.film` in production.json stays the single slot with the approved film's hash. A
 * version that is not final, failed or blocked QC, was sent back by a creative review, has no passing validation, or
 * whose film is not on disk with the registered SHA-256, is refused, and so is every approval while a run is in progress
 * or the production is retired. A failed draft run after an approved film blocks neither approving nor delivering it.
 * The production is a scratch copy (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR), never projects/.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { outDir, paths } from '../src/core/paths.js';
import { parseArgs } from '../src/cli/args.js';
import { approveFilm, approveScript, command as approveCommand } from '../src/cli/commands/approve.js';
import {
  catalogueFile,
  filmOf,
  readCatalogue,
  recordDelivery,
  registerVersion,
  resolveStoredPath,
  versionOf,
  type CatalogueFile,
  type RegisterDeps,
  type RegisterInput,
} from '../src/pipeline/catalogue.js';
import { DIR_LOCK_FILE, processStart } from '../src/pipeline/dir-lock.js';
import type { FilmFacts } from '../src/pipeline/derive.js';
import { CommandNotAllowedError, assertCommandAllowed, assertVersionCommandAllowed, productionPhase } from '../src/pipeline/lifecycle.js';
import { addReview, fileSha256, loadRecord, loadSpec, recordFile, scriptHash, updateRecord, type HistoryEntry } from '../src/pipeline/production.js';
import type { QualityName } from '../src/engines/render/index.js';
import { composeFixture, FIXTURE_PROJECT, type ComposedFixture } from './film-fixtures.js';
import { pinned } from './helpers/pinned.js';

const REPO = path.join(import.meta.dirname, '..');
const ID = FIXTURE_PROJECT;
const AT = '2026-01-02T03:04:05.000Z';
const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-approve-film-'));
afterAll(() => fs.rmSync(shared, { recursive: true, force: true }));

let fx: ComposedFixture;
let facts: FilmFacts;
beforeAll(async () => {
  fx = await composeFixture(path.join(shared, 'film'), { encode: 'delivery' });
  facts = { width: fx.spec.format.width, height: fx.spec.format.height, fps: fx.timeline.fps, duration: fx.timeline.duration, frames: fx.timeline.totalFrames, audio: 'mix' };
}, 60_000);

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-approve-'));
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
  vi.stubEnv('FAE_OPERATOR', 'archive-desk');
  fs.mkdirSync(path.join(root, 'projects', ID), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'testbeds', ID, 'project.json'), path.join(root, 'projects', ID, 'project.json'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const notDerived = (preset: 'preview-h264@1.0.0' | 'poster@1.0.0') => async (_film: string, out: string) => ({ preset, file: out, ok: false, reason: 'not derived in this test' });
const FAST: RegisterDeps = { derivePreview: notDerived('preview-h264@1.0.0'), derivePoster: notDerived('poster@1.0.0') };

let runs = 0;
let films = 0;
const VALID = { ok: true, at: AT, version: 'video-validation@1.0.0', failed: [] as string[] };
/** Register a version of a film composed anew (a new inode with its own bytes, renamed over the working copy), and record its run. */
async function register(quality: QualityName, o: Partial<RegisterInput> = {}, validation: RegisterInput['film']['validation'] = VALID) {
  const file = path.join(outDir(ID).final, quality === 'final' ? `${ID}.mp4` : `${ID}.${quality}.mp4`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${++films}`;
  // each film has its own bytes: the fixture film plus a few bytes after its last atom (players and ffprobe ignore them)
  fs.writeFileSync(tmp, Buffer.concat([fs.readFileSync(fx.film), Buffer.from([0, 0, 0, 8 + films, 0x66, 0x72, 0x65, 0x65, ...new Array<number>(films).fill(0)])]));
  fs.renameSync(tmp, file);
  const v = await registerVersion(
    {
      project: ID,
      title: 'The Approval Test',
      archiveNumber: 906,
      runId: `run-${String(++runs).padStart(3, '0')}`,
      createdAt: AT,
      completedAt: AT,
      quality,
      profile: { version: '1.0.0', hash: 'profilehash' },
      shots: [],
      specHash: 'spec-hash',
      scriptApproved: true,
      narration: null,
      audio: { present: true },
      engine: { engine: '0.16.0', git: 'abc1234', dirty: false, runtime: 'runtimehash', node: 'v22', engines: {} },
      encoder: {
        ffmpeg: 'ffmpeg test',
        buildconfHash: '0123456789abcdef',
        license: 'GPL-2.0-or-later',
        path: 'ffmpeg',
        video: 'delivery-h264@1.0.0',
        args: [],
        audio: 'audio-aac@1.0.0',
        color: 'legacy',
        metadataTags: false,
      },
      qc: { status: 'pass', production: { state: 'ready-for-review', blockers: [] }, qcEngine: 'qc@2.6.0' },
      film: { file, sha256: fileSha256(file), validation, facts },
      ...o,
    },
    FAST,
  );
  // the run that made it, as the runner records it
  await updateRecord(
    ID,
    (r) =>
      void r.history.push(runOf(v.entry.runId, quality, { qc: v.entry.qc.status, output: { file: 'film.mp4', sha256: filmOf(v.entry)!.sha256, bytes: 1, duration: 2, version: v.entry.version } })),
  );
  return v.entry;
}
const runOf = (runId: string, quality: QualityName, o: Partial<HistoryEntry> = {}): HistoryEntry => ({ runId, startedAt: AT, finishedAt: AT, status: 'succeeded', quality, stages: {}, ...o });
const cat = (): CatalogueFile => readCatalogue(ID)!;
const statuses = () => Object.fromEntries(cat().entries.map((e) => [e.version, e.status]));
const sha = (version: number) => filmOf(versionOf(cat(), version)!)!.sha256;
const snapshot = () => [fs.readFileSync(catalogueFile(ID), 'utf8'), fs.existsSync(recordFile(ID)) ? fs.readFileSync(recordFile(ID), 'utf8') : ''];
const by = { by: 'archive-desk' };

/** a run in progress: the project's run lock held by a live process (this test's parent) */
function holdRunLock(): () => void {
  const file = path.join(outDir(ID).base, DIR_LOCK_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const pidNs = fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : undefined;
  fs.writeFileSync(
    file,
    JSON.stringify({ pid: process.ppid, host: os.hostname(), token: '11111111-2222-3333-4444-555555555555', since: 'the test', started: processStart(process.ppid), pidNs, role: 'cli' }),
  );
  return () => fs.rmSync(file, { force: true });
}

describe('approve film: the version', () => {
  it('approves the newest final in review by default, and binds its hash in production.json', async () => {
    await register('final'); // v1
    await register('draft'); // v2: newer, but a draft
    await register('final'); // v3: supersedes v1
    expect(statuses()).toEqual({ 1: 'superseded', 2: 'review', 3: 'review' });
    const r = approveFilm(ID, { ...by, note: 'the cut' });
    expect(r).toMatchObject({ version: 3, sha256: sha(3), superseded: [], already: false, approval: { hash: sha(3), by: 'archive-desk', note: 'the cut' } });
    expect(r.file).toBe(`${ID}/outputs/v0003-final/${ID}-v0003-final.mp4`);
    expect(statuses()).toEqual({ 1: 'superseded', 2: 'review', 3: 'approved' });
    const v3 = versionOf(cat(), 3)!;
    expect(v3.approval).toEqual({ by: 'archive-desk', at: r.approval.at, hash: sha(3), note: 'the cut' });
    expect(v3.statusHistory.at(-1)).toEqual({ from: 'review', to: 'approved', at: r.approval.at, by: 'archive-desk', reason: 'approved: the cut' });
    expect(loadRecord(ID).approvals.film).toEqual({ hash: sha(3), by: 'archive-desk', at: r.approval.at, note: 'the cut' });
    expect(productionPhase(loadRecord(ID), undefined, undefined, cat())).toBe('completed');
    expect(fs.existsSync(path.join(outDir(ID).base, DIR_LOCK_FILE))).toBe(false); // the run lock is released
  }, 60_000);

  // Regression (Graphify review of 3c4d82f, pull request 19): `fae catalogue verify` looks for a version in the output
  // directory it was registered in, approving looked in this run's alone and called the same film "not present".
  // Output directories inside the checkout are recorded relative to it; this checkout is the scratch root here.
  it('finds the film in the output directory the version was registered in, and still checks its bytes there', async () => {
    const checkout = paths.root;
    paths.root = root;
    try {
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out-repeat'));
      await register('final'); // v1
      await register('final'); // v2
      expect(cat().entries.map((e) => e.outputRoot)).toEqual(['out-repeat', 'out-repeat']);
      const film = (v: number) => resolveStoredPath(filmOf(versionOf(cat(), v)!)!.path);
      const [v1, v2] = [film(1), film(2)];
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out'));
      expect(fs.existsSync(film(2)), 'not in this run’s output directory').toBe(false);
      expect(approveFilm(ID, { ...by, version: 2 })).toMatchObject({ version: 2, sha256: sha(2), already: false });
      expect(statuses()).toEqual({ 1: 'superseded', 2: 'approved' });
      expect(fs.existsSync(v1) && fs.existsSync(v2)).toBe(true);
      // the bytes are checked where they are
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out-repeat'));
      await register('final'); // v3
      const v3 = film(3);
      fs.chmodSync(v3, 0o644);
      fs.appendFileSync(v3, 'x');
      vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out'));
      expect(() => approveFilm(ID, { ...by, version: 3 })).toThrow(/the film of v0003 changed since it was registered/);
      fs.rmSync(v3);
      expect(() => approveFilm(ID, { ...by, version: 3 })).toThrow(/the film of v0003 is not present/);
    } finally {
      paths.root = checkout;
    }
  }, 60_000);

  it('approves the version --version names; the version approved before becomes superseded, the slot follows', async () => {
    await register('final');
    expect(approveFilm(ID, by)).toMatchObject({ version: 1, already: false });
    await register('final'); // v2 in review; v1 stays approved
    expect(statuses()).toEqual({ 1: 'approved', 2: 'review' });
    expect(loadRecord(ID).approvals.film!.hash).toBe(sha(1));
    const r = approveFilm(ID, { ...by, version: 2 });
    expect(r).toMatchObject({ version: 2, sha256: sha(2), superseded: [1], already: false });
    expect(statuses()).toEqual({ 1: 'superseded', 2: 'approved' });
    expect(versionOf(cat(), 1)!.statusHistory.at(-1)).toMatchObject({ from: 'approved', to: 'superseded', reason: 'superseded by the approval of v2' });
    expect(versionOf(cat(), 1)!.approval).toMatchObject({ hash: sha(1) }); // the history of what was approved stays
    expect(loadRecord(ID).approvals.film!.hash).toBe(sha(2));
    // a superseded version is never approved again
    expect(() => approveFilm(ID, { ...by, version: 1 })).toThrow(CommandNotAllowedError);
    expect(() => approveFilm(ID, { ...by, version: 1 })).toThrow(/version 1 is superseded \(only a version in review or approved can be approved\)/);
  }, 60_000);

  it('approving an approved version again changes nothing', async () => {
    await register('final');
    const first = approveFilm(ID, { ...by, note: 'first' });
    const before = snapshot();
    const again = approveFilm(ID, { by: 'someone-else', note: 'second', version: 1 });
    expect(again).toMatchObject({ version: 1, already: true, superseded: [], approval: { by: 'archive-desk', at: first.approval.at, note: 'first' } });
    expect(snapshot()).toEqual(before);
    // by default too: with no final in review, the approved version is named, and nothing changes
    expect(approveFilm(ID, { by: 'someone-else' })).toMatchObject({ version: 1, already: true, approval: { by: 'archive-desk' } });
    expect(snapshot()).toEqual(before);
  }, 60_000);

  it('refuses a version that may not be approved, and writes nothing', async () => {
    let before: string[] = [];
    const refused = (version: number | undefined, message: RegExp, type: new (...a: never[]) => Error = Error) => {
      let thrown: unknown;
      try {
        approveFilm(ID, { ...by, version });
      } catch (e) {
        thrown = e;
      }
      expect(thrown, String(message)).toBeInstanceOf(type);
      expect((thrown as Error).message).toMatch(message);
      expect((thrown as Error).message).not.toContain(root);
      expect(snapshot()).toEqual(before);
    };
    await register('draft'); // v1
    await register('final', { qc: { status: 'fail', production: { state: 'blocked', blockers: ['FAIL Loudness'] }, qcEngine: 'qc@2.6.0' } }); // v2: qc-failed
    before = snapshot();
    refused(1, /v0001 is a draft render: only a final-quality film can be approved/);
    refused(2, /version 2 is qc-failed \(only a version in review or approved can be approved\)/, CommandNotAllowedError);
    // no final in review, none approved: said, with what there is
    refused(undefined, /no final-quality version awaits approval \(versions: v0001 draft review, v0002 final qc-failed\); name one with --version=<n>, or produce a final film/);
    refused(9, /has no version 9 \(versions: v0001 draft review, v0002 final qc-failed\)/, CommandNotAllowedError);
    await register('preview'); // v3
    await register('final', { qc: { status: 'warn', production: { state: 'blocked', blockers: ['WARN Narration source (voice tier)', 'script not approved by the user'] }, qcEngine: 'qc@2.6.0' } }); // v4
    before = snapshot();
    expect(statuses()).toEqual({ 1: 'review', 2: 'superseded', 3: 'review', 4: 'review' });
    refused(3, /v0003 is a preview render/);
    refused(2, /version 2 is superseded/, CommandNotAllowedError);
    refused(4, /v0004 is BLOCKED from production readiness: it cannot be approved:\n {2}WARN Narration source \(voice tier\)\n {2}script not approved by the user/);
    refused(undefined, /v0004 is BLOCKED/); // the default target: the newest final in review
  }, 60_000);

  it('refuses a film sent back by a creative review, or missing or changed on disk', async () => {
    await register('final');
    await addReview(ID, { hash: sha(1), file: 'film.mp4', state: 'changes-requested', by: 'reviewer', at: AT, note: 'the ending drags' });
    expect(() => approveFilm(ID, by)).toThrow(/the creative review of this film requested changes \(reviewer: the ending drags\): produce a new version first/);
    const v2 = await register('final'); // the new version: not reviewed yet
    const before = snapshot();
    const film = resolveStoredPath(filmOf(v2)!.path);
    const aside = `${film}.aside`;
    // missing on disk
    fs.renameSync(film, aside);
    expect(() => approveFilm(ID, by)).toThrow(/the film of v0002 is not present \(.*pruned, or made in another container\): it cannot be approved/);
    // changed on disk
    fs.copyFileSync(aside, film);
    fs.chmodSync(film, 0o644);
    fs.appendFileSync(film, 'x');
    expect(() => approveFilm(ID, by)).toThrow(/the film of v0002 changed since it was registered .*: it cannot be approved \(fae catalogue verify/);
    expect(snapshot()).toEqual(before);
    // restored: approved
    fs.rmSync(film);
    fs.renameSync(aside, film);
    expect(approveFilm(ID, by)).toMatchObject({ version: 2, already: false });
  }, 60_000);

  it('refuses a version whose film has no passing validation', async () => {
    // the compose stage never lets such a film through; the catalogue records the validation it is given
    await register('final', {}, { ok: false, at: AT, version: 'video-validation@1.0.0', failed: ['decode', 'frames'] });
    expect(() => approveFilm(ID, by)).toThrow(/v0001 has no passing validation of its film \(failed: decode, frames\): it cannot be approved/);
    expect(statuses()).toEqual({ 1: 'review' });
  }, 60_000);

  it('a version made before production-readiness checks (backfilled without them) is refused', async () => {
    await register('final', { qc: { status: 'pass', production: { state: 'not-run', blockers: [] }, qcEngine: 'unknown' } });
    expect(() => approveFilm(ID, by)).toThrow(/v0001 was produced before production-readiness checks existed: produce it again/);
  }, 60_000);
});

describe('approve: the production phase', () => {
  it('is refused while a run is in progress, and for a retired production', async () => {
    await register('final');
    const before = snapshot();
    const release = holdRunLock();
    for (const attempt of [() => approveFilm(ID, by), () => approveFilm(ID, { ...by, version: 1 }), () => approveScript(ID, by)]) {
      let thrown: unknown;
      try {
        attempt();
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(CommandNotAllowedError);
      expect(thrown).toMatchObject({ phase: 'in-production' });
      expect((thrown as Error).message).toMatch(new RegExp(`^${ID}: a run is in progress \\(pid ${process.ppid} on .*, since the test\\): wait for it to end, or cancel it \\(fae cancel ${ID}\\)$`));
    }
    expect(snapshot()).toEqual(before);
    expect(fs.existsSync(path.join(outDir(ID).base, DIR_LOCK_FILE))).toBe(true); // the run's lock is not taken away
    release();
    // a run lock that cannot be read is a holder that cannot be checked: refused too
    fs.writeFileSync(path.join(outDir(ID).base, DIR_LOCK_FILE), '{"pid": 1, "half":');
    expect(() => approveFilm(ID, by)).toThrow(/a run is in progress \(an unreadable run lock\)/);
    fs.rmSync(path.join(outDir(ID).base, DIR_LOCK_FILE));
    // retired
    await updateRecord(ID, (r) => void (r.retired = { at: AT, by: 'archive-desk' }));
    expect(() => approveFilm(ID, by)).toThrow(new RegExp(`${ID} is retired: run "fae retire ${ID} --undo" first`));
    expect(() => approveScript(ID, by)).toThrow(/is retired/);
    await updateRecord(ID, (r) => void delete r.retired);
    expect(approveFilm(ID, by)).toMatchObject({ version: 1, already: false });
  }, 60_000);

  it('an approved version stays approvable and deliverable after a later draft run failed', async () => {
    await register('final'); // v1
    await register('final'); // v2
    const approved = approveFilm(ID, { ...by, version: 2 });
    await recordDelivery(ID, 2, { transport: 'local', manifestSha256: 'm'.repeat(64), files: [], location: {} });
    // an experimental draft run fails afterwards: the production's phase is `failed`
    await updateRecord(ID, (r) => void r.history.push(runOf('run-failed-draft', 'draft', { status: 'failed', error: 'render: S02 failed', finishedAt: '2026-02-01T00:00:00.000Z' })));
    const record = loadRecord(ID);
    expect(productionPhase(record, loadSpec(ID), undefined, cat())).toBe('failed');
    const before = snapshot();
    // approve --version 2: allowed (it is approved already: nothing changes)
    expect(approveFilm(ID, { ...by, version: 2 })).toMatchObject({ version: 2, already: true, approval: { at: approved.approval.at } });
    expect(snapshot()).toEqual(before);
    // deliver --version 2: the phase and the version both allow it
    const v2 = versionOf(cat(), 2)!;
    expect(() => assertCommandAllowed(productionPhase(record, loadSpec(ID), undefined, cat()), 'deliver', ID)).not.toThrow();
    expect(() => assertVersionCommandAllowed('deliver', v2, { present: fs.existsSync(resolveStoredPath(filmOf(v2)!.path)) })).not.toThrow();
    expect(() => assertVersionCommandAllowed('approve film', v2)).not.toThrow();
    // and the superseded v1 is not
    expect(() => assertVersionCommandAllowed('deliver', versionOf(cat(), 1), { present: true })).toThrow(CommandNotAllowedError);
  }, 60_000);

  it('a final in review is approved although the latest run (a draft) failed or was interrupted', async () => {
    await register('final'); // v1 in review
    for (const status of ['failed', 'interrupted', 'cancelled'] as const) {
      await updateRecord(ID, (r) => void r.history.push(runOf(`run-${status}`, 'draft', { status, error: 'stopped' })));
      expect(productionPhase(loadRecord(ID), loadSpec(ID), undefined, cat())).toBe(status);
    }
    expect(approveFilm(ID, by)).toMatchObject({ version: 1, already: false });
    expect(statuses()).toEqual({ 1: 'approved' });
    expect(loadRecord(ID).approvals.film!.hash).toBe(sha(1));
  }, 60_000);
});

describe('approve film: a production without catalogue versions', () => {
  const film = () => path.join(outDir(ID).final, `${ID}.mp4`);
  async function oldRun(o: Partial<HistoryEntry> = {}, output: Partial<NonNullable<HistoryEntry['output']>> = {}) {
    fs.mkdirSync(path.dirname(film()), { recursive: true });
    fs.copyFileSync(fx.film, film());
    await updateRecord(
      ID,
      (r) =>
        void r.history.push(
          runOf(`old-${r.history.length}`, 'final', {
            status: 'awaiting-approval',
            qc: 'pass',
            production: { state: 'ready-for-review', blockers: [] },
            engine: { engine: '0.16.0', git: 'abc1234', dirty: false, runtime: 'runtimehash', node: 'v22', engines: { qc: '2.6.0' } },
            output: { file: `$FAE_OUTPUT_DIR/${ID}/final/${ID}.mp4`, sha256: fileSha256(film()), bytes: fs.statSync(film()).size, duration: 2, ...output },
            ...o,
          }),
        ),
    );
  }

  it('approves the last film as before the catalogue, under the same guards', async () => {
    await oldRun();
    const r = approveFilm(ID, { ...by, note: 'ok' });
    expect(r).toMatchObject({ sha256: fileSha256(film()), already: false, superseded: [], approval: { hash: fileSha256(film()), by: 'archive-desk', note: 'ok' } });
    expect(r.version).toBeUndefined();
    expect(loadRecord(ID).approvals.film).toMatchObject({ hash: fileSha256(film()), by: 'archive-desk', note: 'ok' });
    expect(fs.existsSync(catalogueFile(ID))).toBe(false); // an approval never makes a catalogue
    expect(() => approveFilm(ID, { ...by, version: 1 })).toThrow(/has no catalogue versions \(a run registers the first; older films: fae catalogue backfill/);
    const release = holdRunLock();
    expect(() => approveFilm(ID, by)).toThrow(CommandNotAllowedError);
    release();
  });

  it('finds the film by its path in the output directory, wherever the command runs', async () => {
    // `file` as an old record wrote it, relative to a directory that is not this one; `path` relative to the output directory
    await oldRun({}, { file: 'somewhere/else/film.mp4', path: `${ID}/final/${ID}.mp4` });
    expect(approveFilm(ID, by)).toMatchObject({ sha256: fileSha256(film()) });
  });

  it('keeps the checks it always had', async () => {
    expect(() => approveFilm(ID, by)).toThrow('no produced film to approve');
    await oldRun({ qc: 'fail' });
    expect(() => approveFilm(ID, by)).toThrow(/the last film failed QC/);
    await oldRun({ quality: 'draft' });
    expect(() => approveFilm(ID, by)).toThrow(/the last film is a draft render/);
    await oldRun({ production: undefined });
    expect(() => approveFilm(ID, by)).toThrow(/before production-readiness checks existed/);
    await oldRun({ production: { state: 'blocked', blockers: ['script not approved'] } });
    expect(() => approveFilm(ID, by)).toThrow(/BLOCKED from production readiness/);
    await oldRun();
    fs.appendFileSync(film(), 'x');
    expect(() => approveFilm(ID, by)).toThrow(/film file missing or changed since QC/);
    expect(loadRecord(ID).approvals.film).toBeUndefined();
  });
});

// regression: a final whose QC ran before the foot-contact check existed kept its readiness and was approved, although
// nobody had measured its feet
describe('approve film: QC from before the foot-contact check', () => {
  const judged = (qcEngine: string) => ({ qc: { status: 'pass' as const, production: { state: 'ready-for-review' as const, blockers: [] }, qcEngine } });

  it('refuses a version with characters that no foot-contact check judged', async () => {
    await register('final', judged('qc@2.5.0'));
    expect(() => approveFilm(ID, by)).toThrow('v0001 was judged by QC 2.5.0, before the foot-contact check (QC 2.6.0): produce it again');
    await register('final', judged('unknown'));
    expect(() => approveFilm(ID, by)).toThrow(/v0002 was judged by an unrecorded version of QC/);
    expect(loadRecord(ID).approvals.film).toBeUndefined();
    await register('final', judged('qc@2.10.0'));
    expect(approveFilm(ID, by)).toMatchObject({ version: 3, already: false });
  });

  it('refuses the last film of a production without catalogue versions in the same way', async () => {
    const film = path.join(outDir(ID).final, `${ID}.mp4`);
    fs.mkdirSync(path.dirname(film), { recursive: true });
    fs.copyFileSync(fx.film, film);
    const engine = { engine: '0.16.0', git: 'abc1234', dirty: false, runtime: 'runtimehash', node: 'v22', engines: { qc: '2.5.0' } };
    const output = { file: `$FAE_OUTPUT_DIR/${ID}/final/${ID}.mp4`, sha256: fileSha256(film), bytes: 1, duration: 2 };
    await updateRecord(ID, (r) => void r.history.push(runOf('old', 'final', { qc: 'pass', production: { state: 'ready-for-review', blockers: [] }, engine, output })));
    expect(() => approveFilm(ID, by)).toThrow('the last film was judged by QC 2.5.0, before the foot-contact check (QC 2.6.0): produce it again');
  });

  it('does not ask it of a production pinned to legacy locomotion, which the check only warns about', async () => {
    const id = 'archive-001-the-last-signal';
    fs.mkdirSync(path.join(root, 'projects', id), { recursive: true });
    fs.copyFileSync(path.join(REPO, 'projects', id, 'project.json'), path.join(root, 'projects', id, 'project.json'));
    const film = path.join(outDir(id).final, `${id}.mp4`);
    fs.mkdirSync(path.dirname(film), { recursive: true });
    fs.copyFileSync(fx.film, film);
    const engine = { engine: '0.16.0', git: 'abc1234', dirty: false, runtime: 'runtimehash', node: 'v22', engines: { qc: '2.5.0' } };
    const output = { file: `$FAE_OUTPUT_DIR/${id}/final/${id}.mp4`, sha256: fileSha256(film), bytes: 1, duration: 2 };
    await updateRecord(id, (r) => void r.history.push(runOf('old', 'final', { qc: 'warn', production: { state: 'ready-for-review', blockers: [] }, engine, output })));
    expect(pinned(id, () => approveFilm(id, by))).toMatchObject({ sha256: fileSha256(film), already: false });
  });

  it('does not ask it of a film without characters', async () => {
    const file = path.join(root, 'projects', ID, 'project.json');
    const spec = JSON.parse(fs.readFileSync(file, 'utf8')) as { shots: Array<{ characters?: unknown[] }> };
    for (const s of spec.shots) s.characters = [];
    fs.writeFileSync(file, JSON.stringify(spec));
    await register('final', judged('qc@2.5.0'));
    expect(approveFilm(ID, by)).toMatchObject({ version: 1 });
  });
});

describe('approve script', () => {
  it('records the approval of the spec as it is, under the run lock', async () => {
    const a = approveScript(ID, { by: 'archive-desk', note: 'read it' });
    expect(a).toMatchObject({ hash: scriptHash(loadSpec(ID)), by: 'archive-desk', note: 'read it' });
    expect(loadRecord(ID).approvals.script).toEqual(a);
    expect(productionPhase(loadRecord(ID), loadSpec(ID), undefined, undefined)).toBe('ready');
    expect(fs.existsSync(path.join(outDir(ID).base, DIR_LOCK_FILE))).toBe(false);
    expect(() => approveScript('testbed-none', by)).toThrow();
  });
});

describe('fae approve', () => {
  const run = (...argv: string[]) => approveCommand.run(parseArgs(['approve', ...argv]));

  it('approves by version from the command line, recorded under FAE_OPERATOR', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await register('final');
    await register('final');
    await expect(run(ID, 'film', '--version=v1')).rejects.toThrow(/version 1 is superseded/);
    await expect(run(ID, 'film', '--version', '2')).rejects.toThrow('--version takes a value: write --version=<n>');
    await expect(run(ID, 'film', '--version=two')).rejects.toThrow(/not a version: "two"/);
    await run(ID, 'film', '--version=2', '--note', 'ship it');
    expect(log.mock.calls.flat().join('\n')).toMatch(new RegExp(`^film approved: version 2, ${ID}/outputs/v0002-final/${ID}-v0002-final\\.mp4 \\(sha256 [0-9a-f]{16}…\\) — ready to publish$`, 'm'));
    expect(versionOf(cat(), 2)).toMatchObject({ status: 'approved', approval: { by: 'archive-desk', note: 'ship it' } });
    log.mockClear();
    await run(ID, 'film');
    expect(log.mock.calls.flat().join('\n')).toMatch(/^film already approved: version 2, .* by archive-desk, /m);
    await register('final');
    log.mockClear();
    await run(ID, 'film');
    expect(log.mock.calls.flat().join('\n')).toMatch(/film approved: version 3, .*ready to publish \(supersedes the approval of v0002\)/);
    log.mockClear();
    await run(ID, 'script');
    expect(log.mock.calls.flat().join('\n')).toBe(`script approved (hash ${scriptHash(loadSpec(ID))})`);
    await expect(run(ID, 'everything')).rejects.toThrow('usage: approve <id> script|film [--version=<n>]');
    await expect(run()).rejects.toThrow(/^usage: approve/);
  }, 60_000);
});
