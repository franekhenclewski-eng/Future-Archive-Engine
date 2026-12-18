/**
 * Catalogue versions for the delivery tests (tests/deliver-version.test.ts, tests/transports.test.ts): the two-shot
 * fixture film (tests/film-fixtures.ts, delivery encode) registered by registerVersion with its preview, poster and QC
 * report, and the run the runner would record for it. No renderer: this runs wherever ffmpeg does. Every production is a
 * scratch copy of the fixture testbed in its own FAE_PROJECTS_DIR and FAE_OUTPUT_DIR (`scratch()`), never projects/.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { outDir } from '../src/core/paths.js';
import { filmOf, readCatalogue, registerVersion, versionOf, type CatalogueEntry, type CatalogueFile, type RegisterInput } from '../src/pipeline/catalogue.js';
import { DIR_LOCK_FILE, processStart } from '../src/pipeline/dir-lock.js';
import type { FilmFacts } from '../src/pipeline/derive.js';
import { fileSha256, updateRecord, type HistoryEntry } from '../src/pipeline/production.js';
import type { QualityName } from '../src/engines/render/index.js';
import { composeFixture, FIXTURE_PROJECT, type ComposedFixture } from './film-fixtures.js';

export const ID = FIXTURE_PROJECT;
const REPO = path.join(import.meta.dirname, '..');
const AT = '2026-01-02T03:04:05.000Z';

export interface DeliveryFixture {
  fx: ComposedFixture;
  facts: FilmFacts;
}

/** The fixture film, composed once (a delivery encode), and what it is. */
export async function deliveryFixture(dir: string): Promise<DeliveryFixture> {
  const fx = await composeFixture(dir, { encode: 'delivery' });
  return { fx, facts: { width: fx.spec.format.width, height: fx.spec.format.height, fps: fx.timeline.fps, duration: fx.timeline.duration, frames: fx.timeline.totalFrames, audio: 'mix' } };
}

/**
 * A scratch production of the fixture testbed under a new temporary root (FAE_PROJECTS_DIR, FAE_OUTPUT_DIR and
 * FAE_OPERATOR stubbed: vi.unstubAllEnvs() in afterEach undoes them). Returns the root.
 */
export function scratch(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
  vi.stubEnv('FAE_OPERATOR', 'archive-desk');
  fs.mkdirSync(path.join(root, 'projects', ID), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'testbeds', ID, 'project.json'), path.join(root, 'projects', ID, 'project.json'));
  return root;
}

let runs = 0;
let films = 0;
const VALID = { ok: true, at: AT, version: 'video-validation@1.0.0', failed: [] as string[] };

/**
 * Register a version of the fixture film (its own bytes each time, renamed over the working copy as compose does), with
 * the QC report a run writes in qc/, a derived preview and poster, and record the run in production.json.
 */
export async function register(f: DeliveryFixture, quality: QualityName, o: Partial<RegisterInput> = {}): Promise<CatalogueEntry> {
  const o_ = outDir(ID);
  const file = path.join(o_.final, quality === 'final' ? `${ID}.mp4` : `${ID}.${quality}.mp4`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${++films}`;
  // each film has its own bytes: the fixture film plus a few bytes after its last atom (players and ffprobe ignore them)
  fs.writeFileSync(tmp, Buffer.concat([fs.readFileSync(f.fx.film), Buffer.from([0, 0, 0, 8 + films, 0x66, 0x72, 0x65, 0x65, ...new Array<number>(films).fill(0)])]));
  fs.renameSync(tmp, file);
  fs.mkdirSync(o_.qc, { recursive: true });
  const checks = [{ id: 'loudness', title: 'Loudness', status: 'pass', detail: '-14.1 LUFS' }];
  fs.writeFileSync(path.join(o_.qc, 'report.json'), JSON.stringify({ status: 'pass', production: { state: 'ready-for-review', blockers: [] }, checks }, null, 2));
  fs.writeFileSync(path.join(o_.qc, 'report.md'), `# QC of film ${films}: PASS\n`);
  const runId = `run-${String(++runs).padStart(3, '0')}`;
  const v = await registerVersion({
    project: ID,
    title: f.fx.spec.title,
    archiveNumber: f.fx.spec.archiveNumber,
    runId,
    createdAt: AT,
    completedAt: AT,
    quality,
    profile: { version: '1.0.0', hash: 'profilehash' },
    shots: [],
    specHash: 'spec-hash',
    scriptApproved: true,
    narration: null,
    audio: { present: true, integratedLufs: -14.1 },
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
    qc: { status: 'pass', production: { state: 'ready-for-review', blockers: [] }, qcEngine: 'qc@1.0.0' },
    qcDir: o_.qc,
    film: { file, sha256: fileSha256(file), validation: VALID, facts: f.facts },
    ...o,
  });
  const run: HistoryEntry = {
    runId,
    startedAt: AT,
    finishedAt: AT,
    status: 'succeeded',
    quality,
    stages: {},
    qc: v.entry.qc.status,
    output: { file: 'film.mp4', sha256: filmOf(v.entry)!.sha256, bytes: 1, duration: 2, version: v.entry.version },
  };
  await updateRecord(ID, (r) => void r.history.push(run));
  return v.entry;
}

export const cat = (): CatalogueFile => readCatalogue(ID)!;
export const entry = (version: number): CatalogueEntry => versionOf(cat(), version)!;

/** A run in progress: the project's run lock held by a live process (this test's parent). Returns its release. */
export function holdRunLock(): () => void {
  const file = path.join(outDir(ID).base, DIR_LOCK_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const pidNs = fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : undefined;
  fs.writeFileSync(
    file,
    JSON.stringify({ pid: process.ppid, host: os.hostname(), token: '11111111-2222-3333-4444-555555555555', since: 'the test', started: processStart(process.ppid), pidNs, role: 'cli' }),
  );
  return () => fs.rmSync(file, { force: true });
}

/** Every file of a directory with its inode, mtime and SHA-256 (what a rewrite of a package would change). */
export function snapshot(dir: string): Array<[string, number, number, string]> {
  return fs
    .readdirSync(dir)
    .sort()
    .map((n) => {
      const st = fs.statSync(path.join(dir, n));
      return [n, st.ino, st.mtimeMs, fileSha256(path.join(dir, n))];
    });
}

/**
 * Change file `name` of package `dir` after delivery and rewrite its manifest.json to match (a whole, consistent
 * rewrite: verifyDelivery finds nothing wrong with it). Returns the new manifest.json SHA-256.
 */
export function rewriteInPackage(dir: string, name: string): string {
  const file = path.join(dir, name);
  fs.chmodSync(file, 0o644);
  fs.appendFileSync(file, 'changed after delivery\n');
  const mf = path.join(dir, 'manifest.json');
  fs.chmodSync(mf, 0o644);
  const m = JSON.parse(fs.readFileSync(mf, 'utf8')) as { files: Array<{ path: string; sha256: string; bytes: number }> };
  const listed = m.files.find((f) => f.path === name)!;
  listed.sha256 = fileSha256(file);
  listed.bytes = fs.statSync(file).size;
  fs.writeFileSync(mf, JSON.stringify(m, null, 2) + '\n');
  return fileSha256(mf);
}
