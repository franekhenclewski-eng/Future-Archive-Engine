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

export interface HistoryEntry {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'succeeded' | 'failed' | 'awaiting-approval';
  quality: string;
  stages: Record<string, { status: string; seconds?: number; detail?: string }>;
  qc?: string;
  /** Production readiness from QC: blocked or ready-for-review (approval is a separate, human step). */
  production?: { state: 'blocked' | 'ready-for-review'; blockers: string[] };
  output?: { file: string; sha256: string; bytes: number; duration: number };
  error?: string;
  /** versions of the code that produced this run (asset versioning) */
  engine?: { engine: string; git: string; dirty: boolean; runtime: string; node: string; engines?: Record<string, string> };
  /** where the render time went: rendered vs cached shots, workers, ms per frame */
  timing?: { render: { rendered: string[]; cached: string[]; framesRendered: number; seconds: number; workers: number; limitedBy: string; msPerFrame: number | null } };
}

export interface ProductionRecord {
  project: string;
  approvals: { script?: Approval; film?: Approval };
  history: HistoryEntry[];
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
