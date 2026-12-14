/**
 * Persistent artefact index (docs/ARTIFACT_INDEX.md): the records every generator report carries, kept in one JSON
 * file per project so that a later session knows what was generated, with what, and what a change made stale.
 *
 * Pure: reading and writing the file is the pipeline's (src/pipeline/artifact-index.ts). The reports stay the source
 * of truth; an entry is a copy of a report's `artifact` record plus when and from where it was recorded.
 *
 * Rules:
 *  - one entry per key (`domain/id@version`); a newer record under the same key replaces the entry (an event says so);
 *  - a new version of the same `domain/id` retires the earlier ones (lifecycle `retired`, kept for history);
 *  - status: `current`, `retired`, `stale` (its fingerprint no longer matches its inputs and dependencies: something it
 *    was built on was regenerated under the same key), `superseded-dependency` (built on a retired version),
 *    `missing-dependency`, `generator-changed` (the generator that would make it now has another version).
 */
import { artifactKey, type ArtifactRecord } from './artifact.js';
import { ArtifactGraph } from './graph.js';

export const ARTIFACT_INDEX_SCHEMA = '0.1.0';

export interface IndexEntry {
  key: string;
  record: ArtifactRecord;
  /** ISO time the entry was last written */
  recordedAt: string;
  /** the report it was copied from, relative to the repository or `$FAE_OUTPUT_DIR/…` (may not exist in this container) */
  report?: string;
}

export type IndexEvent = 'recorded' | 'replaced' | 'unchanged' | 'retired';

export interface ArtifactIndex {
  schema: typeof ARTIFACT_INDEX_SCHEMA;
  entries: IndexEntry[];
  /** append-only history, bounded by MAX_EVENTS */
  events: Array<{ at: string; key: string; event: IndexEvent; fingerprint: string }>;
}

export const MAX_EVENTS = 2000;

export const emptyIndex = (): ArtifactIndex => ({ schema: ARTIFACT_INDEX_SCHEMA, entries: [], events: [] });

export function indexIssues(v: unknown): string[] {
  const x = v as Partial<ArtifactIndex>;
  if (!x || typeof x !== 'object') return ['not an object'];
  const out: string[] = [];
  if (x.schema !== ARTIFACT_INDEX_SCHEMA) out.push(`schema ${String(x.schema)} is not ${ARTIFACT_INDEX_SCHEMA}`);
  if (!Array.isArray(x.entries)) out.push('entries is not a list');
  if (!Array.isArray(x.events)) out.push('events is not a list');
  const seen = new Set<string>();
  for (const e of x.entries ?? []) {
    if (!e?.record) {
      out.push('an entry has no record');
      continue;
    }
    const k = artifactKey(e.record);
    if (k !== e.key) out.push(`entry ${e.key} holds the record of ${k}`);
    if (seen.has(k)) out.push(`entry ${k} is listed twice`);
    seen.add(k);
  }
  return out;
}

const sameIdentity = (a: ArtifactRecord, b: ArtifactRecord) => a.domain === b.domain && a.id === b.id;

/**
 * Record a report's artefact. Returns a new index (the input is not changed) and what happened. Records are stored
 * as given, except that a new version of the same `domain/id` retires the earlier ones.
 */
export function recordArtifact(index: ArtifactIndex, record: ArtifactRecord, at: string, report?: string): { index: ArtifactIndex; event: IndexEvent } {
  const key = artifactKey(record);
  const events = [...index.events];
  const prev = index.entries.find((e) => e.key === key);
  let event: IndexEvent;
  let entries: IndexEntry[];
  if (prev && prev.record.fingerprint === record.fingerprint && JSON.stringify(prev.record.gates) === JSON.stringify(record.gates)) {
    event = 'unchanged';
    entries = index.entries;
  } else {
    event = prev ? 'replaced' : 'recorded';
    const entry: IndexEntry = { key, record: { ...record }, recordedAt: at, ...(report ? { report } : {}) };
    entries = index.entries.map((e) => {
      if (e.key === key) return entry;
      if (sameIdentity(e.record, record) && e.record.lifecycle !== 'retired') {
        events.push({ at, key: e.key, event: 'retired', fingerprint: e.record.fingerprint });
        return { ...e, record: { ...e.record, lifecycle: 'retired' as const } };
      }
      return e;
    });
    if (!prev) entries.push(entry);
    entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  events.push({ at, key, event, fingerprint: record.fingerprint });
  return { index: { schema: ARTIFACT_INDEX_SCHEMA, entries, events: events.slice(-MAX_EVENTS) }, event };
}

export type EntryState = 'current' | 'retired' | 'stale' | 'superseded-dependency' | 'missing-dependency' | 'generator-changed';

export interface EntryStatus {
  key: string;
  domain: string;
  id: string;
  state: EntryState;
  reasons: string[];
  gates: string;
}

/**
 * The state of every entry. `generators` maps a generator id to the version that would make the artefact now (for
 * `generator-changed`); generators it does not name are not judged.
 */
export function indexStatus(index: ArtifactIndex, generators: Record<string, string> = {}): EntryStatus[] {
  const graph = new ArtifactGraph(index.entries.map((e) => e.record));
  const stale = new Set(graph.stale());
  const byKey = new Map(index.entries.map((e) => [e.key, e.record]));
  return index.entries.map((e) => {
    const r = e.record;
    const reasons: string[] = [];
    let state: EntryState = 'current';
    const set = (s: EntryState, why: string) => {
      reasons.push(why);
      if (state === 'current') state = s;
    };
    if (r.lifecycle === 'retired') set('retired', 'a newer version of the same artefact is recorded');
    for (const d of r.dependencies) {
      const dep = byKey.get(d);
      if (!dep) set('missing-dependency', `${d} is not in the index`);
      else if (dep.lifecycle === 'retired') set('superseded-dependency', `built on ${d}, which a newer version replaced`);
    }
    if (stale.has(e.key)) set('stale', 'its fingerprint no longer matches its inputs and dependencies');
    const g = generators[r.generator.id];
    if (g && g !== r.generator.version) set('generator-changed', `made by ${r.generator.id} ${r.generator.version}; the current one is ${g}`);
    return { key: e.key, domain: r.domain, id: r.id, state, reasons, gates: r.gates.map((x) => `${x.id} ${x.verdict}${x.detail ? ` (${x.detail})` : ''}`).join(', ') };
  });
}

/** Fingerprints of the current (not retired) entries, by key: what a new record's dependencies are hashed with. */
export const knownFingerprints = (index: ArtifactIndex): Record<string, string> => Object.fromEntries(index.entries.map((e) => [e.key, e.record.fingerprint]));

/** What to regenerate if the given keys change, from the index's records (ArtifactGraph.regenerationPlan). */
export function indexPlan(index: ArtifactIndex, changed: string[]) {
  return new ArtifactGraph(index.entries.map((e) => e.record)).regenerationPlan(changed);
}
