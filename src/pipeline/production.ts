/**
 * Production records (committed to git, small):
 *   projects/<id>/project.json     — the spec (source of truth)
 *   projects/<id>/production.json  — approvals + production history
 *   projects/<id>/script.md        — generated human-readable script
 *
 * Approvals are bound to content hashes: editing the spec after the script
 * was approved invalidates the approval, re-rendering changes the film hash.
 *
 * Every write of production.json (and of the production's catalogue, catalogue.ts) goes through updateRecords: a
 * short lock per record, then re-read, mutate (synchronously), write atomically. A 25-minute run and a `fae approve`
 * in between then never lose each other's update. The lock is beside the record, in the production's own directory
 * (recordLockDir; git-ignored), so every process that writes the record meets on it, whatever its FAE_OUTPUT_DIR and
 * whatever its temporary directory. `fae retitle --rename` (identity.ts) moves the directory and writes the record's new
 * project id under the same lock (renamingRecords).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { parseProductionSpec, type ProductionSpec } from '../core/schema.js';
import { hashOf } from '../core/canonical.js';
import { outDir, paths, projectDir } from '../core/paths.js';
import { tempOwner, writeFileAtomic } from '../core/atomic-write.js';
import type { DeliveryColor } from '../core/delivery.js';
import type { EncoderInfo } from '../lib/media/ffmpeg.js';
import { bootId, bootsDiffer, dirLockOwnerEnded, ownerOfThisBoot, withDirLockShort, withDirLockSync, DirLockTimeoutError, type DirLockOwner } from './dir-lock.js';
import { approvedFinals, catalogueFile, committedCatalogueFile, emptyCatalogue, localCatalogue, readCatalogue, type CatalogueFile } from './catalogue.js';

export interface Approval {
  hash: string;
  by: string;
  at: string;
  note?: string;
}

/** Creative review of one produced file (a person watched it). Separate from technical QC and from approval. */
export interface Review {
  /** sha256 of the reviewed film file */
  hash: string;
  file: string;
  state: 'accepted' | 'changes-requested';
  by: string;
  at: string;
  note?: string;
}

/**
 * The status of a run. running: in progress, or killed without a word until the next run (or `fae status`) finds its
 * process gone; succeeded, failed, awaiting-approval: finished; stopped: ended early on request (--stop-after, render
 * --shot), no film; interrupted: ended without finishing, by SIGINT/SIGTERM (finishedAt set) or found with its process
 * gone (`error` says so; when it ended is not known; see markInterruptedRuns); cancelled: ended on the user's request
 * (a cancel request; never resumed on its own). Every status but running is final.
 */
export type RunStatus = 'running' | 'succeeded' | 'failed' | 'awaiting-approval' | 'stopped' | 'interrupted' | 'cancelled';

/** One applied change of a run's status (the run lifecycle appends them). */
export interface RunTransition {
  from: RunStatus | null;
  to: RunStatus;
  at: string;
  reason: string;
}

/** What a run proved before it may end succeeded or awaiting-approval (evidence.ts lists what is required). */
export interface RunEvidence {
  /** the QC verdict of the film */
  qc?: 'pass' | 'warn' | 'fail';
  /** the validation of the encoded film */
  video?: { ok: boolean; at: string };
  /** the catalogue version the run registered */
  registered?: number;
}

/** Something a run used that is not what was asked for (a lower tier, a fallback backend, a scratch voice, …). */
export interface Downgrade {
  kind: 'quality-tier' | 'backend-fallback' | 'identity-model-skipped' | 'narration-scratch' | 'audio-none' | 'frames-none' | 'master-skipped' | 'upscale';
  /** the shot, identity or file it concerns */
  subject?: string;
  requested: string;
  used: string;
  reason: string;
}

/** Which ffmpeg encoded a file, and how (the encoder of every delivered file is recorded). */
export interface EncodingRecord {
  /** the ffmpeg version line */
  ffmpeg: string;
  /** first 16 hex digits of the SHA-256 of its `-buildconf` */
  buildconfHash: string;
  /** its licence as its build configuration implies (GPL-2.0-or-later with --enable-gpl, …) */
  license: string;
  /** the binary, as a record names a local path (withoutLocalPaths) */
  path: string;
  /** the video encode preset */
  video: string;
  args: string[];
  /** the audio encode preset; null without audio */
  audio: string | null;
  color: DeliveryColor;
  /** whether the film's metadata tags were embedded */
  metadataTags: boolean;
  /** the distinct encoders of the shot intermediates */
  intermediates?: EncoderInfo[];
}

/** The options a run was started with, as `fae resume` replays them (never `force`). */
export interface RunOptionsRecord {
  quality: string;
  only?: string[];
  stopAfter?: string;
  narration?: string;
  frames?: string;
  audio?: string;
  workers?: number;
}

export interface HistoryEntry {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  status: RunStatus;
  /** every status change of the run, oldest first */
  transitions?: RunTransition[];
  /** what the run proved before it ended (see RunEvidence) */
  evidence?: RunEvidence;
  /** the run this one resumed */
  resumeOf?: string;
  /** the run that resumed this one (an annotation: the status of this run does not change) */
  resumedBy?: string;
  /** what a resumed run reused from earlier runs */
  resumed?: { shotsReused: number; framesReused: number; framesRendered: number; framesDiscarded: number };
  /** who asked to cancel the run, when, and why */
  cancel?: { by: string; at: string; reason?: string };
  /** the summary of the run's dependency checks (the full report: output/<id>/runs/<runId>/preflight.json) */
  preflight?: { ok: boolean; errors: number; warnings: number; reportSha256?: string };
  /** version and hash of the resolved render configuration the run used */
  renderConfig?: { version: string; hash: string };
  /** what the run used that is not what was asked for */
  downgrades?: Downgrade[];
  /** whether the film has a soundtrack (absent: it has, as every run before --audio none) */
  audio?: { present: boolean; reason?: string };
  /** the options the run was started with */
  options?: RunOptionsRecord;
  /**
   * The process that ran it: the owner of the project's run lock (pid, token, …), its host recorded as recordedHost
   * gives it, so a committed record names no machine. Absent on runs before run locks.
   */
  runner?: DirLockOwner;
  quality: string;
  /** The quality profile this run rendered with (docs/QUALITY_PROFILES.md): version and content hash of the Three.js
   *  tier, so a film's history says exactly which settings drew it. Absent on runs before Part 4. */
  profile?: { version: string; hash: string };
  /** Was the script approved for the spec this run used? Draft/preview runs may run unapproved (labelled). */
  scriptApproved?: boolean;
  /** Hash of the spec this run used (scriptHash): proves which script a film was made from. */
  specHash?: string;
  /** Narration provider actually used and whether an explicit override (e.g. --narration flite) was given. */
  narration?: { provider: string; override: boolean; tiers: string[]; production: boolean };
  /** detail: why a stage failed; like `error`, tool text with no local directory in it (withoutLocalPaths, core/paths.ts) */
  stages: Record<string, { status: string; seconds?: number; detail?: string }>;
  qc?: string;
  /** Production readiness from QC: blocked or ready-for-review (approval is a separate, human step). */
  production?: { state: 'blocked' | 'ready-for-review'; blockers: string[] };
  /**
   * file and archived (the run's own copy, draft-history.ts; drafts and previews only) as recordedPath writes them:
   * repository-relative, or `$FAE_OUTPUT_DIR/…` for an output directory outside the checkout (resolveRecordedPath).
   */
  output?: {
    file: string;
    sha256: string;
    bytes: number;
    duration: number;
    archived?: string;
    /** the film's path relative to the output directory (`/` separators), where `file` is relative to the checkout */
    path?: string;
    /** the catalogue version the film was registered as */
    version?: number;
    encoding?: EncodingRecord;
    validation?: { ok: boolean; at: string; version: string; failed: string[] };
  };
  error?: string;
  /** versions of the code that produced this run (asset versioning) */
  engine?: { engine: string; git: string; dirty: boolean; runtime: string; node: string; engines?: Record<string, string> };
  /** where the render time went: rendered vs cached shots, workers, ms per frame */
  timing?: { render: { rendered: string[]; cached: string[]; framesRendered: number; seconds: number; workers: number; limitedBy: string; msPerFrame: number | null } };
}

/**
 * Why a run's film has no narration, or undefined when it has some. The audio stage records the tier of every voice it
 * made, so a record with no tier means no voice was made at all, by any provider: the spec has no narration line, or
 * the film has no soundtrack (`--audio none`, recorded as provider "none"). Such a film has no scratch narration either:
 * it is never described as a voice that is not production narration or that fell back. QC's `narration` check blocks
 * either from production readiness with a WARN: "film has no narration" for a spec with no line, "not applicable: no
 * audio (…)" for `--audio none`.
 */
export function whyNoNarration(n: { provider: string; tiers: readonly string[] }): string | undefined {
  if (n.provider === 'none') return 'no soundtrack (--audio none)';
  return n.tiers.length ? undefined : `the spec has no narration line (voice provider "${n.provider}" made no voice)`;
}

/** A run's narration in words (package READMEs, `fae catalogue show`): none and why, or the provider and whether it is production narration. */
export function narrationSummary(n: { provider: string; tiers: readonly string[]; production: boolean }): string {
  const none = whyNoNarration(n);
  return none ? `none: ${none}` : `${n.provider}${n.production ? '' : ' (not production narration)'}`;
}

export interface ProductionRecord {
  project: string;
  approvals: { script?: Approval; film?: Approval };
  /** Creative reviews, newest last. */
  reviews?: Review[];
  history: HistoryEntry[];
  /** Set when the production is retired (no longer produced or delivered; undone by removing it). */
  retired?: { at: string; by: string; note?: string };
}

/**
 * The four states of a film, kept apart on purpose:
 *  1. technical  — automated QC: pass / warn / fail
 *  2. production — readiness: ready-for-review / blocked (with blockers)
 *  3. creative   — a person's review of that exact file: pending / accepted / changes-requested
 *  4. approval   — the user's final approval of that exact file: approved / not-approved
 * Nothing in the engine moves (3) or (4); only `fae review` and `fae approve` run by a person do.
 */
export interface FilmStates {
  file?: string;
  quality?: string;
  scriptApproved: 'approved' | 'not-approved' | 'stale';
  technical: 'pass' | 'warn' | 'fail' | 'not-run';
  production: { state: 'ready-for-review' | 'blocked' | 'not-run'; blockers: string[] };
  creative: { state: 'pending' | 'accepted' | 'changes-requested'; by?: string; note?: string };
  approval: { state: 'approved' | 'not-approved'; by?: string; at?: string };
}

const HOST_SALT = /^[0-9a-f]{32}$/;

/**
 * How production.json records the host of a run: `host-` and 16 hex digits of a salted SHA-256 of the host name. The
 * repository is public and the record is committed, and a host name can name its owner ("<name>s-laptop"); the salt is
 * random, kept in output/.host-salt (never committed), so the record can be matched to this host here and to nothing
 * elsewhere. Another salt (output/ removed, or a run started with another FAE_OUTPUT_DIR) gives this host another id:
 * markInterruptedRuns still knows such a run as this machine's by its boot and PID namespace (Linux); where it cannot,
 * the run reads as another host's and is checked by the run lock alone (dirLockOwnerEnded).
 */
export function recordedHost(host = os.hostname()): string {
  return hashHost(hostSalt(true)!, host);
}

const hashHost = (salt: string, host: string) => `host-${crypto.createHash('sha256').update(`${salt}\n${host}`).digest('hex').slice(0, 16)}`;

/** The salt of recordedHost; made (whole, once) where `create`, else undefined while there is none. */
function hostSalt(create: boolean): string | undefined {
  const file = path.join(paths.output, '.host-salt');
  const read = () => {
    try {
      const s = fs.readFileSync(file, 'utf8').trim();
      return HOST_SALT.test(s) ? s : undefined;
    } catch {
      return undefined;
    }
  };
  const salt = read();
  if (salt || !create) return salt;
  fs.mkdirSync(paths.output, { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, crypto.randomBytes(16).toString('hex'));
  try {
    fs.linkSync(tmp, file); // whole, and only where there is none: a salt another process made first is kept
  } catch {
    if (!read()) fs.renameSync(tmp, file); // no hard links here, or a damaged salt file: replaced whole
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  const made = read();
  if (!made) throw new Error(`${file}: could not keep a host salt`);
  return made;
}

/** The journal file a run writes when its end could not be recorded in production.json (recordRunEndSync). */
export const RUN_END_FILE = 'interrupted.json';

/** What a run's journal says about how it ended, when production.json could not be written then. */
export interface RunEndJournal {
  status: 'interrupted' | 'cancelled';
  reason: string;
  at: string;
  /**
   * the run's own history entry as it ended, recorded whole by the next load: a run whose finish was waiting for the
   * record lock when a signal came keeps how it finished (stopped, succeeded, awaiting approval with its film, failed),
   * where `status` would call it interrupted. `status`, `reason` and `at` stay for a journal without it.
   */
  entry?: HistoryEntry;
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** output/<id>/runs/<runId>/interrupted.json, or undefined for a run id that cannot name a directory. */
export function runEndFile(projectId: string, runId: string): string | undefined {
  return RUN_ID.test(runId) && !runId.includes('..') ? path.join(outDir(projectId).runs, runId, RUN_END_FILE) : undefined;
}

function readRunEnd(projectId: string, runId: string): RunEndJournal | undefined {
  const f = runEndFile(projectId, runId);
  if (!f) return undefined;
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8')) as Partial<RunEndJournal>;
    if (typeof j.reason !== 'string' || typeof j.at !== 'string') return undefined;
    const e = j.entry;
    // the run's entry only if it is this run's and has ended
    const entry = e && typeof e === 'object' && e.runId === runId && typeof e.status === 'string' && e.status !== 'running' ? e : undefined;
    return { status: j.status === 'cancelled' ? 'cancelled' : 'interrupted', reason: j.reason, at: j.at, ...(entry ? { entry } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * Mark 'interrupted' every 'running' entry of `rec` whose run has certainly ended without finishing: its own journal
 * says how it ended (output/<id>/runs/<runId>/interrupted.json, written when production.json could not be; applied as
 * it says: the run's entry as it ended when the journal carries it, so a run whose finish a signal cut short keeps how
 * it finished, else its status and reason), or its process is gone (this host; also when this machine has booted
 * since), or it ran on another host and does not hold the project's run lock (`holder`, as read now, as dirLockHolder
 * gives it: while it is null, a lock the next run waits for but cannot read, such a run stays as it is; see
 * dirLockOwnerEnded). A run is this host's when its record names this host as this output directory's salt hashes it,
 * or when it ran in this boot of this machine and in this PID namespace (ownerOfThisBoot): a run started with another
 * FAE_OUTPUT_DIR records the host with that directory's salt and holds its run lock there, and is checked by its
 * process all the same. A live run is not marked, with one exception: one of another FAE_OUTPUT_DIR on a machine without
 * a kernel boot id, or in another PID namespace, reads as another host's and is marked (recordedHost). An entry without
 * `runner` (from before run locks) and without a journal cannot be checked and stays as it is. Returns the entries it
 * marked; saving `rec` is the caller's choice.
 */
export function markInterruptedRuns(rec: ProductionRecord, holder: DirLockOwner | null | undefined, at = new Date().toISOString()): HistoryEntry[] {
  const marked: HistoryEntry[] = [];
  rec.history.forEach((h, i) => {
    if (h.status !== 'running') return;
    const end = readRunEnd(rec.project, h.runId);
    if (!end) return;
    if (end.entry) rec.history[i] = h = end.entry;
    else Object.assign(h, { status: end.status, finishedAt: end.at, error: end.reason });
    marked.push(h);
  });
  const salt = hostSalt(false); // none yet: no run of this host is recorded (`fae status` makes none)
  const here = salt && hashHost(salt, os.hostname());
  // a run of this host, as recorded: checked as the lock owner it was (a record that names the host itself is too).
  // So is a run of this boot and PID namespace whose host another output directory's salt hashed: its run lock is in
  // that directory, so `holder` says nothing about it, and its process can be checked here
  const asOwner = (r: DirLockOwner): DirLockOwner => ((here && r.host === here) || ownerOfThisBoot(r) ? { ...r, host: os.hostname() } : r);
  const ended = rec.history.filter((h) => h.status === 'running' && h.runner && dirLockOwnerEnded(asOwner(h.runner), holder));
  for (const h of ended) Object.assign(h, { status: 'interrupted', error: `interrupted: its process (pid ${h.runner!.pid} on ${h.runner!.host}) ended without finishing the run (found ${at})` });
  return [...marked, ...ended];
}

/**
 * The runs `rec` records as running that have not certainly ended (`holder` as markInterruptedRuns takes it, which tells
 * them; `rec` is not changed): also a run of another FAE_OUTPUT_DIR, whose run lock is in that directory.
 */
export function runsInProgress(rec: ProductionRecord, holder: DirLockOwner | null | undefined): HistoryEntry[] {
  const now = structuredClone(rec);
  markInterruptedRuns(now, holder);
  return now.history.filter((h) => h.status === 'running' && h.runner);
}

export function filmStates(rec: ProductionRecord, currentScriptHash: string): FilmStates {
  const last = [...rec.history].reverse().find((h) => h.output);
  const sa = rec.approvals.script;
  const scriptApproved = !sa ? 'not-approved' : sa.hash === currentScriptHash ? 'approved' : 'stale';
  const review = last?.output ? [...(rec.reviews ?? [])].reverse().find((r) => r.hash === last.output!.sha256) : undefined;
  const film = rec.approvals.film;
  return {
    file: last?.output?.file,
    quality: last?.quality,
    scriptApproved,
    technical: (last?.qc as FilmStates['technical']) ?? 'not-run',
    production: last?.production ?? { state: 'not-run', blockers: [] },
    creative: review ? { state: review.state, by: review.by, note: review.note } : { state: 'pending' },
    approval: film && last?.output && film.hash === last.output.sha256 ? { state: 'approved', by: film.by, at: film.at } : { state: 'not-approved' },
  };
}

/** Record a creative review of a produced film (under the record lock). */
export async function addReview(id: string, review: Review): Promise<ProductionRecord> {
  return updateRecord(id, (rec) => {
    (rec.reviews ??= []).push(review);
    return structuredClone(rec);
  });
}

export function specFile(id: string) {
  return path.join(projectDir(id), 'project.json');
}

export function loadSpec(id: string): ProductionSpec {
  const f = specFile(id);
  if (!fs.existsSync(f)) throw new Error(`Project "${id}" not found (${f})`);
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(f, 'utf8')));
  if (spec.id !== id) throw new Error(`Project "${id}" contains a spec for "${spec.id}"`);
  return spec;
}

/** Stable content hash of a JSON-serializable value: SHA-256 (16 hex) of the sortedJson encoding (core/canonical.ts). */
export function hashJson(v: unknown): string {
  return hashOf('sorted', v, 16);
}

export function scriptHash(spec: ProductionSpec) {
  return hashJson(spec);
}

const SHA_CHUNK = 1 << 20;

/** SHA-256 of a file, read in 1 MiB chunks (a film is never read into memory whole). */
export function fileSha256(file: string): string {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(SHA_CHUNK);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, SHA_CHUNK, null);
      if (n === 0) break;
      h.update(n === SHA_CHUNK ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

/** projects/<id>/production.json (resolved through projectDir, so FAE_PROJECTS_DIR applies). */
export function recordFile(id: string) {
  return path.join(projectDir(id), 'production.json');
}

export function loadRecord(id: string): ProductionRecord {
  const f = recordFile(id);
  if (!fs.existsSync(f)) return { project: id, approvals: {}, history: [] };
  const rec = JSON.parse(fs.readFileSync(f, 'utf8')) as ProductionRecord;
  if (rec.project !== id) throw new Error(`Production record for "${id}" has mismatched project field "${rec.project}"`);
  return rec;
}

/** How a record is written: exactly as production.json always was, so a round trip changes no byte. */
export const serialiseRecord = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

/**
 * Write `rec` whole (atomically), without the record lock. Only for a record nobody else can write at the same time;
 * everything else goes through updateRecords.
 */
export function saveRecord(rec: ProductionRecord) {
  writeFileAtomic(recordFile(rec.project), serialiseRecord(rec), { tag: tempTag() });
}

/** Options of updateRecords / updateRecordsSync. */
export interface RecordLockOptions {
  /** how long to wait for the record lock at most (ms; default 30 s, synchronous 2 s) */
  maxWaitMs?: number;
  /** how often to try again (ms; default 20) */
  pollMs?: number;
}

const realDir = (dir: string) => {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return path.resolve(dir);
  }
};

/** The user, as a directory name may carry it (the record locks of two users never share a directory). */
function userTag(): string {
  // the numeric user id, never the user name (no source reads it: tests/operator.test.ts); none on Windows
  const uid = process.getuid?.();
  return uid === undefined ? 'user' : String(uid);
}

/** The name of a production's record lock directory starts with this (git-ignored: `**` + `/.fae-record-lock-*` + `/`). */
export const RECORD_LOCK_PREFIX = '.fae-record-lock-';

/**
 * The directory of the record lock of production `id`: `.fae-record-lock-<uid>` in the production's own directory (its
 * real path), beside the record. Every process of this user that writes the record takes the same lock there, whatever
 * its FAE_OUTPUT_DIR and whatever its temporary directory (TMPDIR differs between a terminal and a cron or launchd job,
 * in a sandboxed shell, in a unit with a private /tmp, and between containers that share a checkout). It is git-ignored,
 * never committed, and stays (empty) between writes. Per user, as before: a directory two users could both write would
 * be one neither can trust (assertPrivateDir), so writers of different users do not exclude each other.
 *
 * Versions before this kept the lock in `<tmpdir>/fae-records-<uid>/<16 hex>`. That place is no longer read: a lock
 * file left there blocks nothing and is never removed here (the directory can be deleted), and a writer of such a
 * version that is still running takes its lock there, so it and a writer of this version do not exclude each other:
 * let a run started before the update end before the record is written with this version.
 */
export function recordLockDir(id: string): string {
  return recordLockDirIn(projectDir(id));
}

/** The record lock directory of the production in directory `dir` (projects/<id>). */
const recordLockDirIn = (dir: string) => path.join(realDir(dir), `${RECORD_LOCK_PREFIX}${userTag()}`);

function ensureRecordLockDir(production: string): string {
  const dir = recordLockDirIn(production);
  try {
    // never `recursive`: a record is locked only in a production's directory that exists (none is made for a typo)
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new Error(`record lock: the production's directory ${path.dirname(dir)} does not exist`, { cause: e });
    if (code !== 'EEXIST') throw e;
  }
  assertPrivateDir(dir);
  return dir;
}

/**
 * The lock directory has a fixed name in a directory others may be able to write (a shared checkout), so another user
 * could have made it first (and hold every record lock of this user) or put a link there (and have lock files written
 * where it points): use it only when it is a real directory of this user that nobody else may write to.
 */
function assertPrivateDir(dir: string): void {
  const uid = process.getuid?.();
  if (uid === undefined) return; // Windows: no owner or mode to check
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== uid || (st.mode & 0o022) !== 0) {
    throw new Error(`record lock: ${dir} is not a private directory of this user (a link, another owner, or writable by others); remove it and retry`);
  }
}

/**
 * The writer tag of this process's atomic record writes (see sweepRecordTemps) and delivery stagings (clean.ts): pid,
 * boot and a random part.
 */
export const tempTag = () => `${process.pid}-${bootId()}-${crypto.randomBytes(4).toString('hex')}`;
const TEMP_TAG = /^(\d+)-([bt][0-9a-f]+)-[0-9a-f]+$/;
/** a temporary file of a writer on another boot (or host) is left this long before it counts as abandoned */
const FOREIGN_TEMP_AGE_MS = 10 * 60_000;

function pidGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/**
 * Remove the temporary files of atomic writes of `file` (`.<name>.<pid>-<boot>-<rand>.fae-tmp`) left by writers that
 * have ended: of this boot and a pid that is gone, or of another boot and older than ten minutes. Called under the
 * record lock, so no live writer of this record is in the middle of a write.
 */
export function sweepRecordTemps(file: string): string[] {
  const dir = path.dirname(file);
  const name = path.basename(file);
  const removed: string[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return removed;
  }
  for (const f of entries) {
    const m = TEMP_TAG.exec(tempOwner(f, name) ?? '');
    if (!m) continue;
    const pid = Number(m[1]);
    const p = path.join(dir, f);
    let ended: boolean;
    if (bootsDiffer(m[2], bootId())) {
      try {
        ended = Date.now() - fs.statSync(p).mtimeMs > FOREIGN_TEMP_AGE_MS;
      } catch {
        continue;
      }
    } else ended = pid !== process.pid && pidGone(pid);
    if (!ended) continue;
    fs.rmSync(p, { force: true });
    removed.push(f);
  }
  return removed;
}

/** Write a record or a catalogue whole (atomically), under the record lock; what ended writers left beside it goes first. */
export function writeRecord(file: string, text: string | Uint8Array): void {
  sweepRecordTemps(file);
  writeFileAtomic(file, text, { tag: tempTag() });
}

/**
 * The mutation of a record (and of the production's catalogue) under the record lock: re-read both, mutate, write
 * whatever changed, catalogue first (a crash in between leaves a catalogue entry the record does not name yet, which
 * `catalogue verify` reports; never the reverse). A file is written only when its serialisation changed, so nothing
 * churns; a missing catalogue is created only when the mutation adds to it. A protected production's approved finals go
 * to its committed catalogue.json when the mutation changed them (an approval, a delivery of an approved version), and
 * before its local catalogue: a crash in between loses no approval (readCatalogue reads both).
 */
function applyUpdate<T>(id: string, mutate: (record: ProductionRecord, catalogue: CatalogueFile) => T): T {
  const rec = loadRecord(id);
  const recBefore = serialiseRecord(rec);
  const cat = readCatalogue(id) ?? emptyCatalogue(id);
  const catBefore = serialiseRecord(cat);
  const result = mutate(rec, cat);
  if (result instanceof Promise) throw new Error('updateRecords: the mutation must be synchronous (the record lock is never held across an await)');
  const catAfter = serialiseRecord(cat);
  if (catAfter !== catBefore) {
    if (localCatalogue(id)) {
      const approved = serialiseRecord(approvedFinals(cat));
      if (approved !== serialiseRecord(approvedFinals(JSON.parse(catBefore) as CatalogueFile))) writeRecord(committedCatalogueFile(id), approved);
    }
    const f = catalogueFile(id);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    writeRecord(f, catAfter);
  }
  const recAfter = serialiseRecord(rec);
  if (recAfter !== recBefore) writeRecord(recordFile(id), recAfter);
  return result;
}

/**
 * Update production `id`'s record and catalogue under the record lock: `mutate` gets both as they are on disk now and
 * changes them in place (synchronously: the lock is held only within one synchronous step, never across an await, so
 * it is never nested and a signal handler of this process never finds it held). Waits for another holder at most
 * `maxWaitMs` (default 30 s), then fails naming it. Returns what `mutate` returns.
 */
export async function updateRecords<T>(id: string, mutate: (record: ProductionRecord, catalogue: CatalogueFile) => T, opts: RecordLockOptions = {}): Promise<T> {
  const dir = ensureRecordLockDir(projectDir(id));
  return withDirLockShort(dir, () => applyUpdate(id, mutate), { maxWaitMs: opts.maxWaitMs ?? 30_000, pollMs: opts.pollMs ?? 20 });
}

/** updateRecords for the record alone. */
export async function updateRecord<T>(id: string, mutate: (record: ProductionRecord) => T, opts: RecordLockOptions = {}): Promise<T> {
  return updateRecords(id, (record) => mutate(record), opts);
}

/**
 * updateRecords for a signal or exit handler, which cannot await: waits for the record lock by blocking the thread
 * (Atomics.wait every `pollMs`, default 20 ms) for at most `maxWaitMs` (default 2 s), then throws a
 * DirLockTimeoutError naming the holder.
 */
export function updateRecordsSync<T>(id: string, mutate: (record: ProductionRecord, catalogue: CatalogueFile) => T, opts: RecordLockOptions = {}): T {
  const dir = ensureRecordLockDir(projectDir(id));
  return withDirLockSync(dir, () => applyUpdate(id, mutate), { maxWaitMs: opts.maxWaitMs ?? 2_000, pollMs: opts.pollMs ?? 20 });
}

/**
 * Run `rename`, which moves the production directory `from` (projects/<id>) to `to` and writes its record there
 * (writeRecord), holding the production's record lock: no other writer is in the middle of an update of the record.
 */
export function renamingRecords<T>(from: string, to: string, rename: () => T, opts: RecordLockOptions = {}): T {
  return withDirLockSync(ensureRecordLockDir(from), rename, { maxWaitMs: opts.maxWaitMs ?? 2_000, pollMs: opts.pollMs ?? 20, movedTo: recordLockDirIn(to) });
}

/**
 * Record how run `runId` ended from a signal or exit handler: in production.json through updateRecordsSync (`apply`
 * changes the record), or, when the record lock stays held past the bound, in the run's journal
 * (output/<id>/runs/<runId>/interrupted.json), which markInterruptedRuns applies at the next load. Returns where it
 * went. Any other failure is thrown.
 */
export function recordRunEndSync(id: string, runId: string, end: RunEndJournal, apply: (record: ProductionRecord) => void, opts: RecordLockOptions = {}): 'record' | 'journal' {
  try {
    updateRecordsSync(id, (record) => apply(record), opts);
    return 'record';
  } catch (e) {
    if (!(e instanceof DirLockTimeoutError)) throw e;
    const f = runEndFile(id, runId);
    if (!f) throw e;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    writeFileAtomic(f, serialiseRecord(end));
    return 'journal';
  }
}

/** Record an approval bound to `hash` (under the record lock). */
export async function approve(id: string, what: 'script' | 'film', hash: string, by: string, note?: string): Promise<ProductionRecord> {
  return updateRecord(id, (rec) => {
    rec.approvals[what] = { hash, by, at: new Date().toISOString(), note };
    return structuredClone(rec);
  });
}
