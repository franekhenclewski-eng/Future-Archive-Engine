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
import { parseProductionSpec, type ProductionSpec } from '../core/schema.js';
import { projectDir } from '../core/paths.js';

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
  status: 'running' | 'succeeded' | 'failed' | 'awaiting-approval';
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
  stages: Record<string, { status: string; seconds?: number; detail?: string }>;
  qc?: string;
  /** Production readiness from QC: blocked or ready-for-review (approval is a separate, human step). */
  production?: { state: 'blocked' | 'ready-for-review'; blockers: string[] };
  /** archived: the run's own copy (draft-history.ts), drafts and previews only */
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
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(f, 'utf8')));
  if (spec.id !== id) throw new Error(`Project "${id}" contains a spec for "${spec.id}"`);
  return spec;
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
  const rec = JSON.parse(fs.readFileSync(f, 'utf8')) as ProductionRecord;
  if (rec.project !== id) throw new Error(`Production record for "${id}" has mismatched project field "${rec.project}"`);
  return rec;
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
