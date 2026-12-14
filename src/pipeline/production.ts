/**
 * Production records (committed to git, small):
 *   projects/<id>/project.json     — the spec (source of truth)
 *   projects/<id>/production.json  — approvals + production history
 *   projects/<id>/script.md        — generated human-readable script
 *
 * Approvals are bound to content hashes: editing the spec after the script
 * was approved invalidates the approval, re-rendering changes the film hash.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { parseProductionSpec, type ProductionSpec } from '../core/schema.js';
import { paths, projectDir } from '../core/paths.js';
import { dirLockOwnerEnded, type DirLockOwner } from './dir-lock.js';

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

export interface HistoryEntry {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  /**
   * running: in progress, or killed without a word until the next run (or `fae status`) finds its process gone;
   * succeeded, failed, awaiting-approval: finished; stopped: ended early on request (--stop-after, render --shot), no
   * film; interrupted: ended without finishing, by SIGINT/SIGTERM (finishedAt set) or found with its process gone
   * (`error` says so; when it ended is not known). See markInterruptedRuns.
   */
  status: 'running' | 'succeeded' | 'failed' | 'awaiting-approval' | 'stopped' | 'interrupted';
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
  output?: { file: string; sha256: string; bytes: number; duration: number; archived?: string };
  error?: string;
  /** versions of the code that produced this run (asset versioning) */
  engine?: { engine: string; git: string; dirty: boolean; runtime: string; node: string; engines?: Record<string, string> };
  /** where the render time went: rendered vs cached shots, workers, ms per frame */
  timing?: { render: { rendered: string[]; cached: string[]; framesRendered: number; seconds: number; workers: number; limitedBy: string; msPerFrame: number | null } };
}

export interface ProductionRecord {
  project: string;
  approvals: { script?: Approval; film?: Approval };
  /** Creative reviews, newest last. */
  reviews?: Review[];
  history: HistoryEntry[];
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
 * elsewhere. A new salt (output/ removed) makes this host's earlier runs read as another host's: those are checked by
 * the run lock alone (dirLockOwnerEnded).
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

/**
 * Mark 'interrupted' every 'running' entry of `rec` whose run has certainly ended without finishing: its process is gone
 * (this host), or it ran on another host and does not hold the project's run lock (`holder`, as read now; see
 * dirLockOwnerEnded). A live run is never marked; an entry without `runner` (from before run locks) cannot be checked
 * and stays as it is. Returns the entries it marked; saving `rec` is the caller's choice.
 */
export function markInterruptedRuns(rec: ProductionRecord, holder: DirLockOwner | undefined, at = new Date().toISOString()): HistoryEntry[] {
  const salt = hostSalt(false); // none yet: no run of this host is recorded (`fae status` makes none)
  const here = salt && hashHost(salt, os.hostname());
  // a run of this host, as recorded: checked as the lock owner it was (a record that names the host itself is too)
  const asOwner = (r: DirLockOwner): DirLockOwner => (here && r.host === here ? { ...r, host: os.hostname() } : r);
  const ended = rec.history.filter((h) => h.status === 'running' && h.runner && dirLockOwnerEnded(asOwner(h.runner), holder));
  for (const h of ended) Object.assign(h, { status: 'interrupted', error: `interrupted: its process (pid ${h.runner!.pid} on ${h.runner!.host}) ended without finishing the run (found ${at})` });
  return ended;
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

export function addReview(id: string, review: Review) {
  const rec = loadRecord(id);
  (rec.reviews ??= []).push(review);
  saveRecord(rec);
  return rec;
}

export function specFile(id: string) {
  return path.join(projectDir(id), 'project.json');
}

export function loadSpec(id: string): ProductionSpec {
  const f = specFile(id);
  if (!fs.existsSync(f)) throw new Error(`Project "${id}" not found (${f})`);
  return parseProductionSpec(JSON.parse(fs.readFileSync(f, 'utf8')));
}

/** Stable content hash of a JSON-serializable value. */
export function hashJson(v: unknown): string {
  const canon = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(canon)
      : x && typeof x === 'object'
        ? Object.fromEntries(
            Object.keys(x as object)
              .sort()
              .map((k) => [k, canon((x as Record<string, unknown>)[k])]),
          )
        : x;
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canon(v)))
    .digest('hex')
    .slice(0, 16);
}

export function scriptHash(spec: ProductionSpec) {
  return hashJson(spec);
}

export function fileSha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function recordFile(id: string) {
  return path.join(projectDir(id), 'production.json');
}

export function loadRecord(id: string): ProductionRecord {
  const f = recordFile(id);
  if (!fs.existsSync(f)) return { project: id, approvals: {}, history: [] };
  return JSON.parse(fs.readFileSync(f, 'utf8')) as ProductionRecord;
}

export function saveRecord(rec: ProductionRecord) {
  fs.writeFileSync(recordFile(rec.project), JSON.stringify(rec, null, 2) + '\n');
}

export function approve(id: string, what: 'script' | 'film', hash: string, by: string, note?: string) {
  const rec = loadRecord(id);
  rec.approvals[what] = { hash, by, at: new Date().toISOString(), note };
  saveRecord(rec);
  return rec;
}

export function isScriptApproved(spec: ProductionSpec): boolean {
  return loadRecord(spec.id).approvals.script?.hash === scriptHash(spec);
}
