/**
 * The production catalogue (docs/production/adr/ADR-040-output-catalogue.md): one entry per registered output version
 * of a production, with its configuration, outputs, QC, approval and deliveries.
 *
 *   projects/<id>/catalogue.json              committed (resolved through projectDir, so FAE_PROJECTS_DIR applies)
 *   output/<id>/catalogue.local.json          for the protected productions (PROTECTED_PRODUCTIONS): untracked, same
 *                                             schema, so a run of an archive film never adds a tracked file to it;
 *                                             only their approved finals are committed as well, to
 *                                             projects/<id>/catalogue.json, when one is approved (approvedFinals)
 *   output/<id>/outputs/v0007-final/          the bytes of version 7: flat, read-only, a manifest.json that
 *                                             verifyDelivery checks unchanged
 *
 * Every write goes through updateCatalogue, which is updateRecords (production.ts: the record lock, re-read, a
 * synchronous mutation, an atomic write; never nested) plus a check of the change: an immutable field that changed
 * throws CatalogueImmutableFieldError naming it, and a status changes only along VERSION_TRANSITIONS, recorded in the
 * version's statusHistory.
 *
 * Registering a version (registerVersion): its number is reserved under the record lock, its directory is built without
 * the lock (the film and its master hard-linked, everything else copied, the preview and poster derived and validated) and published
 * by one rename (an existing directory is never overwritten: VersionExistsError), then its entry is appended under the
 * lock. A crash in between leaves a gap in the numbering (numbers are never reused) and perhaps an orphan directory,
 * which `fae catalogue verify` reports and never adopts. Every stored path is relative to the output directory and
 * uses `/` separators.
 *
 * production.ts imports this module, so production.ts (and the media modules) are loaded here only when first used.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { outDir, paths, projectDir, recordedPath, resolveRecordedPath, scratchProjectsDir, withoutLocalPaths, withoutLocalPathsIn } from '../core/paths.js';
import { PROTECTED_PRODUCTIONS, type DeliveryColor } from '../core/delivery.js';
import { parseRate } from '../lib/media/ffmpeg.js';
import type { QualityName } from '../engines/render/index.js';
import type { VideoPresetId, VideoValidation } from '../engines/qc/index.js';
import type { EngineVersion } from './cache.js';
import type { DeliveryProblem } from './deliver.js';
import type { DerivedFile, FilmFacts } from './derive.js';
import { DRAFT_HISTORY_KEEP } from './draft-history.js';
import type { Downgrade, EncodingRecord, ProductionRecord, RecordLockOptions } from './production.js';

/** production.ts imports this module: what it is needed for is loaded when first used (no import cycle). */
const records = () => import('./production.js');
const media = () => import('../engines/qc/index.js');
const derivation = () => import('./derive.js');
const packages = () => import('./deliver.js');

export const CATALOGUE_SCHEMA = 'fae.catalogue/1';
/** The schema of a version directory's manifest.json (batch 1's delivery package format, plus the version's fields). */
export const OUTPUT_MANIFEST_SCHEMA = 'fae.output/1';

export interface CatalogueFile {
  schema: typeof CATALOGUE_SCHEMA;
  project: string;
  /** the next version number: versions are monotonic per production and never reused */
  nextVersion: number;
  entries: CatalogueEntry[];
}

export type CatalogueOutputKind =
  'final' | 'master' | 'preview' | 'poster' | 'thumbnail' | 'contact-sheet' | 'waveform' | 'captions' | 'qc-report' | 'render-report' | 'render-config' | 'characters' | 'validation' | 'manifest';

export interface CatalogueOutput {
  /** `final` is the version's film, whatever its quality */
  kind: CatalogueOutputKind;
  /** relative to the output directory, `/` separators */
  path: string;
  sha256: string;
  bytes: number;
  container?: string;
  codec?: string;
  profile?: string;
  width?: number;
  height?: number;
  fps?: number;
  durationSec?: number;
  frameCount?: number;
  audio?: boolean;
  colour?: { space: string; primaries: string; transfer: string; range: string; pipeline: DeliveryColor };
  metadataEmbedded?: boolean;
  validation?: { ok: boolean; at: string; version: string; failed: string[] };
  /** the film and the master: a hard link of the working copy (false: a verified copy, where the filesystem has no hard links) */
  linked?: boolean;
  /** false once pruned or the container was reset */
  present: boolean;
}

export type CatalogueStatus = 'review' | 'qc-failed' | 'approved' | 'superseded';

export interface CatalogueDelivery {
  /** `${transport}:${createdAt}:${6 hex random}` */
  id: string;
  transport: 'local' | 'outbox' | 'github-artifact';
  target?: 'claude-file' | 'claude-artifact';
  createdAt: string;
  packageDir?: string;
  manifestSha256: string;
  files: Array<{ path: string; sha256: string; bytes: number }>;
  location: { path?: string; artifactId?: number; workflowRunId?: number; url?: string; note?: string };
  expiresAt?: string;
  retrieval: {
    state: RetrievalState;
    at?: string;
    sha256Match?: boolean;
    manifestVerified?: boolean;
    decodeOk?: boolean;
    framesDecoded?: number;
    inspectedFrame?: string;
    by?: string;
    note?: string;
    evidence?: string;
  };
}

export type RetrievalState = 'not-tested' | 'staged' | 'sent' | 'automated' | 'user-confirmed' | 'failed';

export interface CatalogueEntry {
  // identity (immutable)
  /** `${project}@v${version}` */
  id: string;
  version: number;
  project: string;
  title: string;
  archiveNumber: number;
  runId: string;
  /** runs whose artefacts this version reused */
  resumeOf: string[];
  /** run start */
  createdAt: string;
  /** when the film passed its validation */
  completedAt: string;
  /** the output directory at registration as records write it (`output`, `$FAE_OUTPUT_DIR`, `~/…`; display only) */
  outputRoot?: string;
  /** set on an entry made by `fae catalogue backfill` from production.json (no version directory; fields it could not know are `unknown`) */
  backfilled?: { at: string; from: 'production.json' };
  // configuration (immutable)
  quality: QualityName;
  profile: { version: string; hash: string };
  renderConfig: {
    version: string;
    hash: string;
    width: number;
    height: number;
    fps: number;
    aspect: '9:16';
    backends: { threejs: number; cycles: number };
    frames: 'png' | 'none';
  } | null;
  downgrades: Downgrade[];
  shots: Array<{
    id: string;
    environment: string;
    backend: 'threejs' | 'cycles';
    fallback?: string;
    frames: number;
    key: string;
    intermediateSha256: string;
    framesManifestSha256?: string;
    resumedFrames?: number;
  }>;
  specHash: string;
  scriptApproved: boolean;
  narration: { provider: string; tiers: string[]; production: boolean } | null;
  audio: { present: boolean; reason?: string; integratedLufs?: number };
  engine: EngineVersion;
  encoder: EncodingRecord;
  blender?: { version: string; role: string };
  // outputs (immutable except `present`)
  outputs: CatalogueOutput[];
  /** derived files that could not be made (or failed their validation), with the reason: the version has none of them */
  missing?: Array<{ kind: CatalogueOutputKind; reason: string }>;
  /** sha256 of the version directory's manifest.json (empty for a backfilled entry, which has no directory) */
  manifestSha256: string;
  qc: { status: 'pass' | 'warn' | 'fail'; production: { state: string; blockers: string[] }; reportSha256: string; qcEngine: string };
  // mutable, transition-validated
  status: CatalogueStatus;
  statusHistory: Array<{ from: string | null; to: string; at: string; by?: string; reason: string }>;
  approval?: { by: string; at: string; hash: string; note?: string };
  /** append-only */
  deliveries: CatalogueDelivery[];
  retention: { frames: 'deleted' | 'kept'; framesBytes?: number };
}

/** Whether production `id` keeps its catalogue out of git but for its approved finals (a protected production; see the module comment). */
export const localCatalogue = (id: string) => (PROTECTED_PRODUCTIONS as readonly string[]).includes(id);

/** Where production `id`'s catalogue lives. */
export function catalogueFile(id: string): string {
  return localCatalogue(id) ? path.join(outDir(id).base, 'catalogue.local.json') : committedCatalogueFile(id);
}

/** What production `id` commits of its catalogue: all of it, or a protected production's approved finals. */
export const committedCatalogueFile = (id: string) => path.join(projectDir(id), 'catalogue.json');

/**
 * The part of a protected production's catalogue that is committed (applyUpdate in production.ts writes it): its
 * finals that were approved, also those a later approval superseded, with their deliveries. nextVersion follows them
 * alone, so registering a version changes nothing here.
 */
export function approvedFinals(cat: CatalogueFile): CatalogueFile {
  const entries = cat.entries.filter((e) => e.quality === 'final' && e.approval);
  return { schema: cat.schema, project: cat.project, nextVersion: Math.max(0, ...entries.map((e) => e.version)) + 1, entries };
}

/** A production's catalogue before its first version. */
export function emptyCatalogue(id: string): CatalogueFile {
  return { schema: CATALOGUE_SCHEMA, project: id, nextVersion: 1, entries: [] };
}

/**
 * Production `id`'s catalogue, or undefined while it has none. A file that is not JSON, or of another schema or project,
 * is refused, naming the file. A protected production's is its local file and its committed approved finals: the local
 * one goes with the output directory, and either can be the older one (an earlier commit checked out, another container),
 * so a version both have is read with what either recorded of it (bothRecorded).
 */
export function readCatalogue(id: string): CatalogueFile | undefined {
  const own = readCatalogueFile(catalogueFile(id), id);
  const committed = localCatalogue(id) ? readCatalogueFile(committedCatalogueFile(id), id) : undefined;
  if (!own || !committed) return own ?? committed;
  const same = (a: CatalogueEntry) => (b: CatalogueEntry) => a.version === b.version && a.runId === b.runId;
  const entries = own.entries.map((e) => {
    const c = committed.entries.find(same(e));
    return c ? bothRecorded(e, c) : e;
  });
  entries.push(...committed.entries.filter((c) => !own.entries.some(same(c))));
  return { ...own, nextVersion: Math.max(own.nextVersion, committed.nextVersion), entries: entries.sort((a, b) => a.version - b.version) };
}

/**
 * One version as two files record it (`own`: the local file, `committed`), with nothing either recorded lost: the
 * status, its history and the approval of the file whose history is longer (it only grows; the committed one when they
 * are equally long), and every delivery of either, each as the file whose retrieval is further has it: later in the
 * order a retrieval moves in, `failed` last, and of two in one state the one recorded later. Everything else is the
 * local file's (its outputs are `present`, or not, on this machine).
 */
function bothRecorded(own: CatalogueEntry, committed: CatalogueEntry): CatalogueEntry {
  const { status, statusHistory, approval } = own.statusHistory.length > committed.statusHistory.length ? own : committed;
  const rank = ({ retrieval: r }: CatalogueDelivery) => (r.state === 'failed' ? Infinity : RETRIEVAL_RANK[r.state]);
  const at = ({ retrieval: r }: CatalogueDelivery) => (r.at ? Date.parse(r.at) : 0);
  const further = (a: CatalogueDelivery, b: CatalogueDelivery) => (rank(a) !== rank(b) ? rank(a) > rank(b) : at(a) > at(b));
  const deliveries = own.deliveries.map((d) => {
    const c = committed.deliveries.find((x) => x.id === d.id);
    return c && further(c, d) ? c : d;
  });
  deliveries.push(...committed.deliveries.filter((c) => !own.deliveries.some((d) => d.id === c.id)));
  return { ...own, status, statusHistory, ...(approval ? { approval } : {}), deliveries };
}

function readCatalogueFile(f: string, id: string): CatalogueFile | undefined {
  let text: string;
  try {
    text = fs.readFileSync(f, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  return parseCatalogue(text, id, f);
}

/**
 * A catalogue file's text, checked for its schema, project and shape (`where` names it in errors). Text that is not
 * JSON (an empty or truncated file) is refused as not a catalogue, and so is `null`, like any other value that is not one.
 */
export function parseCatalogue(text: string, id: string, where = 'catalogue'): CatalogueFile {
  let c: Partial<CatalogueFile>;
  try {
    c = (JSON.parse(text) ?? {}) as Partial<CatalogueFile>; // `null` is refused below like any other non-catalogue
  } catch (e) {
    throw new Error(`${where}: not a catalogue (not JSON: ${(e as Error).message})`, { cause: e });
  }
  if (c.schema !== CATALOGUE_SCHEMA) throw new Error(`${where}: not a catalogue of schema ${CATALOGUE_SCHEMA} (schema ${JSON.stringify(c.schema)})`);
  if (c.project !== id) throw new Error(`${where}: the catalogue of ${JSON.stringify(c.project)}, not of ${id}`);
  if (!Array.isArray(c.entries) || !Number.isInteger(c.nextVersion)) throw new Error(`${where}: entries or nextVersion missing`);
  const bad = c.entries.flatMap((e: unknown, i) => {
    const problems = entryShapeProblems(e, id);
    return problems.length ? [`entries[${i}] (v${(e as { version?: unknown } | null)?.version}): ${problems.join(', ')}`] : [];
  });
  if (bad.length) throw new Error(`${where}: an entry cannot be read (a hand edit or a merge?): ${bad.join('; ')}`);
  return c as CatalogueFile;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * What makes an entry unreadable (none: it can be read): a field that the catalogue's readers use and that is missing
 * or of another type, or an entry of another production. A catalogue is committed, so a hand edit or a merge can break
 * one; it is refused when read, naming the field, rather than failing later in whatever reads it (or, worse, making
 * every write refused for an unrelated reason). The invariants between entries are checkCatalogue's.
 */
export function entryShapeProblems(e: unknown, project: string): string[] {
  if (!isObject(e)) return ['not an object'];
  const out: string[] = [];
  const need = (field: string, ok: boolean, what: string) => void (ok || out.push(`${field} is not ${what}`));
  need('version', typeof e.version === 'number', 'a number');
  for (const k of ['id', 'runId', 'quality', 'status']) need(k, typeof e[k] === 'string', 'a string');
  if (e.project !== project) out.push(`project is ${JSON.stringify(e.project)}, not ${project}`);
  for (const k of ['resumeOf', 'shots', 'downgrades']) need(k, Array.isArray(e[k]), 'a list');
  for (const k of ['profile', 'engine', 'audio']) need(k, isObject(e[k]), 'an object');
  need('encoder', isObject(e.encoder) && typeof e.encoder.video === 'string', 'an encoder record (with its video preset)');
  need('qc', isObject(e.qc) && typeof e.qc.status === 'string' && isObject(e.qc.production) && Array.isArray(e.qc.production.blockers), 'a QC record (status, production, blockers)');
  need('missing', e.missing === undefined || Array.isArray(e.missing), 'a list');
  need('statusHistory', Array.isArray(e.statusHistory) && e.statusHistory.every((h) => isObject(h) && typeof h.to === 'string'), 'a list of status changes');
  need(
    'outputs',
    Array.isArray(e.outputs) && e.outputs.every((o) => isObject(o) && typeof o.kind === 'string' && typeof o.path === 'string' && typeof o.sha256 === 'string' && typeof o.present === 'boolean'),
    'a list of outputs (kind, path, sha256, present)',
  );
  need(
    'deliveries',
    Array.isArray(e.deliveries) &&
      e.deliveries.every((d) => isObject(d) && typeof d.id === 'string' && typeof d.transport === 'string' && Array.isArray(d.files) && isObject(d.retrieval) && typeof d.retrieval.state === 'string'),
    'a list of deliveries (id, transport, files, retrieval)',
  );
  return out;
}

// -------------------------------------------------------------------------------------------------- transitions

/** Every version status. */
export const CATALOGUE_STATUSES: readonly CatalogueStatus[] = ['review', 'qc-failed', 'approved', 'superseded'];

/**
 * The status changes a version may make (`new`: at registration). review → approved by `fae approve <id> film`; review
 * or qc-failed → superseded when a newer version of the same quality is registered; approved → superseded when another
 * version is approved. superseded is terminal.
 */
export const VERSION_TRANSITIONS: Readonly<Record<CatalogueStatus | 'new', readonly CatalogueStatus[]>> = Object.freeze({
  new: ['review', 'qc-failed'],
  review: ['approved', 'superseded'],
  approved: ['superseded'],
  'qc-failed': ['superseded'],
  superseded: [],
});

/** A version status change that VERSION_TRANSITIONS does not allow. */
export class IllegalVersionTransitionError extends Error {
  constructor(
    readonly version: number,
    readonly from: CatalogueStatus | null,
    readonly to: CatalogueStatus,
    message: string,
  ) {
    super(message);
    this.name = 'IllegalVersionTransitionError';
  }
}

/** A catalogue change that touches what may not change (`field` names it: `entries[2] (v3).specHash`). */
export class CatalogueImmutableFieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = 'CatalogueImmutableFieldError';
  }
}

/** A catalogue change that breaks an invariant the catalogue kept (checkCatalogue). */
export class CatalogueInvariantError extends Error {
  constructor(
    readonly problems: string[],
    message: string,
  ) {
    super(message);
    this.name = 'CatalogueInvariantError';
  }
}

/** The version directory to publish exists already: it is never overwritten (EEXIST, a permanent error). */
export class VersionExistsError extends Error {
  readonly code = 'EEXIST';
  constructor(
    readonly dir: string,
    message: string,
  ) {
    super(message);
    this.name = 'VersionExistsError';
  }
}

/**
 * Change a version's status to `to` (VERSION_TRANSITIONS; a version without a history is being registered), appending
 * the change to its statusHistory.
 */
export function transitionVersion(entry: Pick<CatalogueEntry, 'version' | 'status' | 'statusHistory'>, to: CatalogueStatus, reason: string, o: { at?: string; by?: string } = {}): void {
  const from = entry.statusHistory.length ? entry.status : null;
  const allowed = VERSION_TRANSITIONS[from ?? 'new'];
  if (!allowed.includes(to))
    throw new IllegalVersionTransitionError(entry.version, from, to, `v${entry.version}: ${from ?? '(registration)'} → ${to} is not a version transition (allowed: ${allowed.join(', ') || 'none'})`);
  entry.statusHistory.push({ from, to, at: o.at ?? new Date().toISOString(), ...(o.by ? { by: o.by } : {}), reason });
  entry.status = to;
}

// ------------------------------------------------------------------------------------------- invariants, changes

const RETRIEVAL_RANK: Record<Exclude<RetrievalState, 'failed'>, number> = { 'not-tested': 0, staged: 1, sent: 2, automated: 3, 'user-confirmed': 4 };
const RETRIEVAL_STATES = [...Object.keys(RETRIEVAL_RANK), 'failed'];

/** A value with its object keys sorted (two equal records compare equal whatever order their keys were written in). */
function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, (x as Record<string, unknown>)[k]]),
        )
      : x,
  );
}

/**
 * The invariants of a catalogue, as problems (none: it holds them): every version a whole number of at least 1, used
 * once; every run registered once; `id` is `<project>@v<version>`; nextVersion above every version; a known status that
 * its history ends at; at most one version approved. Two machines that each registered a version of the same number
 * break the first rule when git merges their catalogues: renumbering one of them is a manual step (ADR-040), never
 * automatic.
 */
export function checkCatalogue(cat: CatalogueFile): string[] {
  const problems: string[] = [];
  const versions = new Map<number, number>();
  const runs = new Map<string, number>();
  let max = 0;
  let approved = 0;
  for (const e of cat.entries) {
    if (!Number.isInteger(e.version) || e.version < 1) problems.push(`v${e.version}: not a version number`);
    else max = Math.max(max, e.version);
    versions.set(e.version, (versions.get(e.version) ?? 0) + 1);
    runs.set(e.runId, (runs.get(e.runId) ?? 0) + 1);
    if (e.id !== `${cat.project}@v${e.version}`) problems.push(`v${e.version}: id ${JSON.stringify(e.id)} is not ${cat.project}@v${e.version}`);
    if (e.project !== cat.project) problems.push(`v${e.version}: project ${JSON.stringify(e.project)} in the catalogue of ${cat.project}`);
    if (!CATALOGUE_STATUSES.includes(e.status)) problems.push(`v${e.version}: unknown status ${JSON.stringify(e.status)}`);
    const last = e.statusHistory?.at(-1);
    if (last && last.to !== e.status) problems.push(`v${e.version}: status ${e.status}, but its history ends at ${last.to}`);
    if (e.status === 'approved') approved++;
  }
  for (const [v, n] of versions) if (n > 1) problems.push(`version ${v} is used by ${n} entries (two machines registered it? renumber one by hand: ADR-040)`);
  for (const [r, n] of runs) if (n > 1) problems.push(`run ${r} is registered ${n} times`);
  if (!(cat.nextVersion > max)) problems.push(`nextVersion ${cat.nextVersion} is not above the highest version ${max}`);
  if (approved > 1) problems.push(`${approved} versions are approved (at most one is)`);
  return problems;
}

/** The fields of an entry that may change after registration (each under its own rule); every other field is immutable. */
const MUTABLE_FIELDS = new Set(['status', 'statusHistory', 'approval', 'deliveries', 'outputs', 'retention']);

/**
 * Throw unless `after` is a change of `before` the catalogue allows: the schema and project as they were; nextVersion
 * never lower; entries never removed, replaced or reordered; immutable fields unchanged; outputs unchanged but for
 * `present`; statusHistory append-only, every appended change a version transition from the status before it, and the
 * status the last one's; deliveries append-only, unchanged but for their retrieval (forward only, or to failed, and
 * nothing leaves failed), a location field that was not set, and an expiry not yet set; and no invariant broken that
 * held before (checkCatalogue).
 */
export function assertCatalogueChange(before: CatalogueFile, after: CatalogueFile): void {
  const fail = (field: string, why: string): never => {
    throw new CatalogueImmutableFieldError(field, `the catalogue of ${before.project}: ${field} ${why}`);
  };
  if (after.schema !== before.schema) fail('schema', 'cannot change');
  if (after.project !== before.project) fail('project', 'cannot change');
  if (!Number.isInteger(after.nextVersion) || after.nextVersion < before.nextVersion)
    fail('nextVersion', `cannot go back (${before.nextVersion} → ${after.nextVersion}): version numbers are never reused`);
  if (!Array.isArray(after.entries) || after.entries.length < before.entries.length) fail('entries', 'lost an entry (entries are never removed)');
  before.entries.forEach((b, i) => {
    const a = after.entries[i];
    const at = `entries[${i}] (v${b.version})`;
    if (!a || a.version !== b.version || a.runId !== b.runId) return fail(at, 'was removed, replaced or moved');
    for (const k of new Set([...Object.keys(b), ...Object.keys(a)]))
      if (!MUTABLE_FIELDS.has(k) && canon((a as unknown as Record<string, unknown>)[k]) !== canon((b as unknown as Record<string, unknown>)[k])) fail(`${at}.${k}`, 'is immutable');
    // outputs: only `present` changes
    if (!Array.isArray(a.outputs) || a.outputs.length !== b.outputs.length) fail(`${at}.outputs`, 'are never added or removed (only `present` changes)');
    b.outputs.forEach((ob, j) => {
      const { present: _p, ...rb } = ob;
      const { present, ...ra } = a.outputs[j];
      if (canon(ra) !== canon(rb)) fail(`${at}.outputs[${j}] (${ob.kind})`, 'is immutable except `present`');
      if (typeof present !== 'boolean') fail(`${at}.outputs[${j}].present`, 'must be true or false');
    });
    // status: append-only history of transitions
    const bh = b.statusHistory;
    const ah = a.statusHistory;
    if (!Array.isArray(ah) || ah.length < bh.length || bh.some((h, k) => canon(h) !== canon(ah[k]))) fail(`${at}.statusHistory`, 'is append-only');
    let status: CatalogueStatus = b.status;
    for (const h of ah.slice(bh.length)) {
      if (h.from !== status) fail(`${at}.statusHistory`, `records a change from ${h.from}, but the version was ${status}`);
      if (!VERSION_TRANSITIONS[status].includes(h.to as CatalogueStatus)) fail(`${at}.status`, `${status} → ${h.to} is not a version transition`);
      status = h.to as CatalogueStatus;
    }
    if (a.status !== status) fail(`${at}.status`, `${b.status} → ${a.status} without a recorded transition (transitionVersion)`);
    // approval: recorded once, with the approval of the version
    if (b.approval !== undefined && canon(a.approval) !== canon(b.approval)) fail(`${at}.approval`, 'is recorded once (the status history keeps what followed)');
    if (a.approval !== undefined && !ah.some((h) => h.to === 'approved')) fail(`${at}.approval`, 'is recorded with the approval of the version (approveVersion)');
    // deliveries: append-only; a recorded delivery changes only its retrieval
    const bd = b.deliveries;
    const ad = a.deliveries;
    if (!Array.isArray(ad) || ad.length < bd.length) fail(`${at}.deliveries`, 'are append-only');
    bd.forEach((d0, j) => {
      const d1 = ad[j];
      const where = `${at}.deliveries[${j}] (${d0.id})`;
      const { retrieval: r0, location: l0, expiresAt: e0, ...rest0 } = d0;
      const { retrieval: r1, location: l1, expiresAt: e1, ...rest1 } = d1;
      if (canon(rest0) !== canon(rest1)) fail(where, 'is immutable except its retrieval');
      for (const [k, v] of Object.entries(l0 ?? {})) if (canon((l1 as Record<string, unknown> | undefined)?.[k]) !== canon(v)) fail(`${where}.location.${k}`, 'can be added, never changed');
      if (e0 !== undefined && e1 !== e0) fail(`${where}.expiresAt`, 'can be set once');
      checkRetrieval(where, r1?.state);
      if (r0.state === 'failed' && r1.state !== 'failed') fail(`${where}.retrieval.state`, 'stays failed (record a new delivery)');
      if (r0.state !== 'failed' && r1.state !== 'failed' && RETRIEVAL_RANK[r1.state] < RETRIEVAL_RANK[r0.state]) fail(`${where}.retrieval.state`, `cannot go back (${r0.state} → ${r1.state})`);
    });
    ad.slice(bd.length).forEach((d, j) => checkRetrieval(`${at}.deliveries[${bd.length + j}]`, d?.retrieval?.state));
  });
  after.entries.slice(before.entries.length).forEach((a, k) => {
    const at = `entries[${before.entries.length + k}] (v${a?.version})`;
    if (!Array.isArray(a?.statusHistory) || !a.statusHistory.length || a.statusHistory[0].from !== null) fail(`${at}.statusHistory`, 'must start with its registration (transitionVersion)');
    let status: CatalogueStatus | 'new' = 'new';
    for (const h of a.statusHistory) {
      if ((h.from ?? 'new') !== status || !VERSION_TRANSITIONS[status].includes(h.to as CatalogueStatus)) fail(`${at}.status`, `${h.from ?? '(registration)'} → ${h.to} is not a version transition`);
      status = h.to as CatalogueStatus;
    }
    if (a.status !== status) fail(`${at}.status`, `is ${a.status}, but its history ends at ${status}`);
    if (!Array.isArray(a.outputs) || !Array.isArray(a.deliveries)) fail(at, 'has no outputs or deliveries list');
    a.deliveries.forEach((d, j) => checkRetrieval(`${at}.deliveries[${j}]`, d?.retrieval?.state));
    // what is written must be readable again (parseCatalogue)
    const shape = entryShapeProblems(a, before.project);
    if (shape.length) fail(at, `could not be read back: ${shape.join(', ')}`);
  });
  const held = new Set(checkCatalogue(before));
  const broken = checkCatalogue(after).filter((p) => !held.has(p));
  if (broken.length) throw new CatalogueInvariantError(broken, `the catalogue of ${before.project}: ${broken.join('; ')}`);

  function checkRetrieval(where: string, state: unknown): void {
    if (!RETRIEVAL_STATES.includes(state as string)) fail(`${where}.retrieval.state`, `is ${JSON.stringify(state)}, not a retrieval state`);
  }
}

/**
 * Change production `id`'s catalogue (and, if `mutate` wants, its record) under the record lock: `mutate` gets both as
 * they are on disk now and changes them in place, synchronously. The change is checked (assertCatalogueChange) before
 * anything is written: a refused change writes nothing. Returns what `mutate` returns.
 */
export async function updateCatalogue<T>(id: string, mutate: (catalogue: CatalogueFile, record: ProductionRecord) => T, opts: RecordLockOptions = {}): Promise<T> {
  const { updateRecords } = await records();
  return updateRecords(id, (record, catalogue) => checkedChange(catalogue, () => mutate(catalogue, record)), opts);
}

/**
 * Run `mutate`, which changes `catalogue` in place, and check the change (assertCatalogueChange): for a caller that
 * holds the record lock itself (updateRecords or updateRecordsSync of production.ts, which pass the catalogue). A refused
 * change throws before the caller's update writes anything.
 */
export function checkedChange<T>(catalogue: CatalogueFile, mutate: () => T): T {
  const before = structuredClone(catalogue);
  const result = mutate();
  assertCatalogueChange(before, catalogue);
  return result;
}

// ------------------------------------------------------------------------------------------------- names, paths

/** The qualities, in the order of the tiers. */
const QUALITIES = ['draft', 'preview', 'high', 'final'] as const satisfies readonly QualityName[];

/** `v0007` */
export const versionTag = (version: number) => `v${String(version).padStart(4, '0')}`;

/** A version directory's name: `v0007-final`. */
export const versionDirName = (version: number, quality: string) => `${versionTag(version)}-${quality}`;

const VERSION_DIR = /^v(\d{4,})-([a-z]+)$/;
const VERSION_TEMP_DIR = /^v(\d{4,})-([a-z]+)\.tmp-(.+)$/;

/**
 * The names of a version's media: the film `<id>-v0007-final.mp4` (named by its quality; a preview-quality film is
 * `<id>-v0003-preview-film.mp4`, so it never takes the derived preview's name) with its captions beside it, the derived
 * preview `<id>-v0007-preview.mp4` and poster `<id>-v0007-poster.png`, and the master `<id>-v0007-master.mov`.
 */
export function versionFileNames(id: string, version: number, quality: string): { film: string; captions: string; preview: string; poster: string; master: string } {
  const stem = `${id}-${versionTag(version)}`;
  const film = `${stem}-${quality === 'preview' ? 'preview-film' : quality}`;
  return { film: `${film}.mp4`, captions: `${film}.srt`, preview: `${stem}-preview.mp4`, poster: `${stem}-poster.png`, master: `${stem}-master.mov` };
}

/** A file's path as the catalogue stores it: relative to the output directory, `/` separators. */
export function storedPath(file: string): string {
  const rel = path.relative(paths.output, path.resolve(file));
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error(`${withoutLocalPaths(path.resolve(file))} is not inside the output directory`);
  return rel.split(path.sep).join('/');
}

/**
 * The file a stored path names in the output directory (`root`, default this run's). A catalogue is committed and may
 * come from anywhere, so a path that is absolute, has a backslash or a drive letter, or leaves the output directory
 * (`..`) is refused.
 */
export function resolveStoredPath(stored: string, root: string = paths.output): string {
  const parts = typeof stored === 'string' ? stored.split('/') : [];
  if (!parts.length || /^[A-Za-z]:/.test(stored) || stored.includes('\\') || parts.some((p) => p === '' || p === '.' || p === '..'))
    throw new Error(`catalogue path ${JSON.stringify(stored)} is not a relative path inside the output directory`);
  return path.join(root, ...parts);
}

/**
 * The output directory version `e` was registered in, which its stored paths are relative to: its recorded `outputRoot`
 * where that is a directory of this checkout (recordedPath writes an output directory inside the checkout relative to
 * it), else this run's output directory, as before (no `outputRoot`; `$FAE_OUTPUT_DIR`, which names this run's; a
 * directory that is not here). Two output directories on one projects tree each keep their own versions (X19 O5).
 * Inside the checkout as the system resolves both: a link in the checkout to a directory outside it is not honoured.
 */
export function outputRootOf(e: Pick<CatalogueEntry, 'outputRoot'>): string {
  const recorded = e.outputRoot;
  if (!recorded || path.isAbsolute(recorded) || /^(\$FAE_OUTPUT_DIR|~)(?:[\\/]|$)/.test(recorded)) return paths.output;
  const root = resolveRecordedPath(recorded);
  const inside = (dir: string, parent: string) => {
    const rel = path.relative(parent, dir);
    return !!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  if (!inside(root, paths.root) || root === path.resolve(paths.output)) return paths.output;
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) return paths.output;
  try {
    return inside(fs.realpathSync(root), fs.realpathSync(paths.root)) ? root : paths.output;
  } catch {
    return paths.output; // gone meanwhile
  }
}

/** Whether version `e` was registered in this run's output directory: only such versions are pruned or cleaned here. */
export const registeredHere = (e: Pick<CatalogueEntry, 'outputRoot'>): boolean => outputRootOf(e) === paths.output;

/** A version number as a command gives it: `7`, `v7` or `v0007`. */
export function parseVersion(text: string | undefined): number {
  const m = /^v?(\d+)$/i.exec(String(text ?? '').trim());
  const n = m ? Number(m[1]) : NaN;
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`not a version: ${JSON.stringify(text)} (write 7, v7 or v0007)`);
  return n;
}

/** Version `version` of a catalogue. */
export const versionOf = (cat: CatalogueFile | undefined, version: number) => cat?.entries.find((e) => e.version === version);

/** The film of a version (its `final` output). */
export const filmOf = (e: CatalogueEntry) => e.outputs.find((o) => o.kind === 'final');

/** A version is pinned (approved, or delivered at least once): its bytes are never pruned or cleaned. */
export const pinned = (e: CatalogueEntry) => e.status === 'approved' || e.deliveries.length > 0;

/** The version directory of an entry (stored form), or undefined for an entry that has none (backfilled). */
export function versionDirOf(e: CatalogueEntry): string | undefined {
  const film = filmOf(e);
  const dir = film && path.posix.dirname(film.path);
  return dir === `${e.project}/outputs/${versionDirName(e.version, e.quality)}` ? dir : undefined;
}

/**
 * Approve version `version` of `cat` (a change for updateCatalogue, or for checkedChange under the caller's record
 * lock): review → approved with the approval recorded on it, and the version approved before it superseded. A version
 * approved already keeps its approval (`already`). Any other status is refused (IllegalVersionTransitionError). The
 * film checks (final quality, QC, the bytes on disk) are the command's: `fae approve <id> film`.
 */
export function approveVersion(cat: CatalogueFile, version: number, approval: NonNullable<CatalogueEntry['approval']>): { entry: CatalogueEntry; superseded: number[]; already: boolean } {
  const e = versionOf(cat, version);
  if (!e) throw new Error(`${cat.project} has no version ${version}`);
  if (e.status === 'approved') return { entry: e, superseded: [], already: true };
  if (!VERSION_TRANSITIONS[e.status].includes('approved'))
    throw new IllegalVersionTransitionError(e.version, e.status, 'approved', `v${e.version} is ${e.status}: only a version in review can be approved`);
  const superseded: number[] = [];
  for (const o of cat.entries) {
    if (o === e || o.status !== 'approved') continue;
    transitionVersion(o, 'superseded', `superseded by the approval of v${e.version}`, { at: approval.at, by: approval.by });
    superseded.push(o.version);
  }
  transitionVersion(e, 'approved', approval.note ? `approved: ${approval.note}` : 'approved', { at: approval.at, by: approval.by });
  e.approval = { by: approval.by, at: approval.at, hash: approval.hash, ...(approval.note ? { note: approval.note } : {}) };
  return { entry: e, superseded, already: false };
}

const readdir = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

/** The highest version number a directory in `outputs/` carries (a temporary one of an unfinished registration too). */
function highestVersionDir(outputsDir: string): number {
  let max = 0;
  for (const name of readdir(outputsDir)) {
    const m = /^v(\d+)-/.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/**
 * The next version number of production `id` that nothing has used: above nextVersion, every entry, every directory in
 * `outputs/` and every version production.json names. The record counts because it is committed: the catalogue of a
 * protected production (catalogue.local.json) is in output/, which does not survive the container (its approved finals
 * do), and a catalogue that was lost or reset must not number a new film as one the record already names.
 */
function nextFreeVersion(id: string, cat: CatalogueFile, record: Pick<ProductionRecord, 'history'>): number {
  const recorded = record.history.map((h) => h.output?.version).filter((v): v is number => Number.isSafeInteger(v) && v! > 0);
  return Math.max(cat.nextVersion, ...cat.entries.map((e) => e.version + 1), highestVersionDir(outDir(id).outputs) + 1, ...recorded.map((v) => v + 1));
}

/** A run id as a directory name may carry it (registerVersion builds `v0007-final.tmp-<runId>/`). */
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// ---------------------------------------------------------------------------------------------------- register

export interface RegisterInput {
  project: string;
  title: string;
  archiveNumber: number;
  runId: string;
  /** runs whose artefacts this version reused (the run it resumed, and so on) */
  resumeOf?: string[];
  /** run start */
  createdAt: string;
  /** when the film passed its validation */
  completedAt: string;
  quality: QualityName;
  profile: { version: string; hash: string };
  renderConfig?: CatalogueEntry['renderConfig'];
  downgrades?: Downgrade[];
  shots: CatalogueEntry['shots'];
  specHash: string;
  scriptApproved: boolean;
  narration: CatalogueEntry['narration'];
  audio: CatalogueEntry['audio'];
  engine: EngineVersion;
  encoder: EncodingRecord;
  blender?: CatalogueEntry['blender'];
  /** the QC verdict (the report's SHA-256 is the version's own copy's) */
  qc: Omit<CatalogueEntry['qc'], 'reportSha256'>;
  film: {
    file: string;
    sha256: string;
    /** the summary of the film's validation (the compose stage's validateVideo: every stream decoded) */
    validation: { ok: boolean; at: string; version: string; failed: string[] };
    /** what the film is (its validation, and its preview's and poster's, expect it) */
    facts: FilmFacts;
  };
  /** the editing master made beside the film (spec delivery.outputs master-prores@1.0.0), when there is one, with its validation */
  master?: { file: string; sha256: string; validation: { ok: boolean; at: string; version: string; failed: string[] } };
  /** the film's captions (`.srt`), when there are any */
  captions?: string;
  /** the QC directory (report.json, report.md, contact-sheet.jpg, thumbnail.jpg, waveform.png: those present) */
  qcDir?: string;
  /** the run's journal directory: its render-report.json, render-config.json and characters.json are recorded when present */
  runDir?: string;
  /** the poster's frame time in seconds (default: POSTER_DEFAULT_AT of the film) */
  posterAt?: number;
  /** the four states and the limitations, as the version's manifest.json states them */
  states?: unknown;
  limitations?: string[];
  retention?: CatalogueEntry['retention'];
  /** who registered it (recorded in its statusHistory) */
  by?: string;
}

export interface RegisterDeps {
  /** hard-link the film and the master (default fs.linkSync); EXDEV, EPERM, ENOTSUP, EOPNOTSUPP or EMLINK fall back to a verified copy */
  link?: (src: string, dst: string) => void;
  /** make the preview (default derivePreview of derive.ts) */
  derivePreview?: (film: string, out: string, facts: FilmFacts) => Promise<DerivedFile>;
  /** make the poster (default derivePoster of derive.ts) */
  derivePoster?: (film: string, out: string, facts: FilmFacts, at?: number) => Promise<DerivedFile>;
}

export interface RegisteredVersion {
  entry: CatalogueEntry;
  /** the version directory */
  dir: string;
  /** whether the film is a hard link of the working copy (false: a verified copy) */
  linked: boolean;
  /** the versions it superseded */
  superseded: number[];
  /** the versions whose bytes were pruned after it (DRAFT_HISTORY_KEEP) */
  pruned: number[];
  /** what was not made (a derived file) or not pruned; the registration stands */
  problems: string[];
}

/** link errors after which the film is copied instead (another device; a filesystem without hard links; too many links) */
const LINK_FALLBACK = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK']);

/** copied from qc/; its report.json and report.md are written as the version holds them (deliver.ts writePackagedQcReport) */
const QC_FILES: ReadonlyArray<[source: string, name: string, kind: CatalogueOutputKind]> = [
  ['contact-sheet.jpg', 'contact-sheet.jpg', 'contact-sheet'],
  ['thumbnail.jpg', 'thumbnail.jpg', 'thumbnail'],
  ['waveform.png', 'waveform.png', 'waveform'],
];
const RUN_FILES: ReadonlyArray<[name: string, kind: CatalogueOutputKind]> = [
  ['render-report.json', 'render-report'],
  ['render-config.json', 'render-config'],
  ['characters.json', 'characters'],
];

const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n';

/** Make every file of `dir` read-only (a-w): on a hard link the mode is the shared inode's, so it protects every link. */
function makeReadOnly(dir: string): void {
  for (const name of readdir(dir)) {
    const f = path.join(dir, name);
    const st = fs.lstatSync(f);
    if (st.isFile()) fs.chmodSync(f, st.mode & 0o7555);
  }
}

/** The catalogue's media fields of a validated file. */
function mediaFields(v: VideoValidation, color: DeliveryColor | undefined): Partial<CatalogueOutput> {
  const s = v.facts.video;
  const image = v.preset === 'poster@1.0.0';
  const out: Partial<CatalogueOutput> = { container: image ? 'png' : v.preset === 'master-prores@1.0.0' ? 'mov' : 'mp4' };
  if (s) {
    out.codec = s.codec_name;
    if (s.profile) out.profile = s.profile;
    if (s.width) out.width = s.width;
    if (s.height) out.height = s.height;
    if (!image) {
      out.fps = Math.round(parseRate(s.r_frame_rate) * 1000) / 1000;
      const d = Number(s.duration ?? v.facts.format?.duration);
      if (Number.isFinite(d)) out.durationSec = d;
      const frames = v.facts.decode?.videoFrames ?? Number(s.nb_frames);
      if (Number.isFinite(frames)) out.frameCount = frames;
    }
    if (s.color_space)
      out.colour = { space: s.color_space, primaries: s.color_primaries ?? 'unknown', transfer: s.color_transfer ?? 'unknown', range: s.color_range ?? 'unknown', pipeline: color ?? 'legacy' };
  }
  out.audio = v.facts.audio.length > 0;
  out.validation = { ok: v.ok, at: v.at, version: v.version, failed: [...v.failed] };
  return out;
}

/** A validation as the version directory's validation.json keeps it: the file by its name only. */
const asNamed = (v: VideoValidation | undefined) => v && { ...v, file: path.basename(v.file) };

/**
 * Register a validated, QC-checked film as a new version of its production (see the module comment): reserve the
 * number, build and publish the version directory, append the entry, then prune older unpinned bytes of the quality.
 * The version is `review`, or `qc-failed` when QC failed it (kept as evidence, never approvable); a newer version of a
 * quality supersedes the older ones of it in review (unless it failed QC itself) and in qc-failed. Throws when the
 * film cannot be registered (the reserved number then stays a gap); a derived file that cannot be made is a problem
 * of the registration, not a failure.
 */
export async function registerVersion(input: RegisterInput, deps: RegisterDeps = {}): Promise<RegisteredVersion> {
  const id = input.project;
  const outputsDir = outDir(id).outputs;
  // the run id names the temporary directory: one that is not a plain name could put it (and its removal) elsewhere
  if (!RUN_ID.test(input.runId) || input.runId.includes('..')) throw new Error(`run id ${JSON.stringify(input.runId)} is not a plain name: it cannot be registered`);
  const reserved = await updateCatalogue(id, (cat, record) => {
    const again = cat.entries.find((e) => e.runId === input.runId);
    if (again) throw new Error(`run ${input.runId} is registered already (v${again.version})`);
    const version = nextFreeVersion(id, cat, record);
    cat.nextVersion = version + 1;
    return version;
  });
  const dirName = versionDirName(reserved, input.quality);
  const target = path.join(outputsDir, dirName);
  const tmp = path.join(outputsDir, `${dirName}.tmp-${input.runId}`);
  let built: Awaited<ReturnType<typeof buildVersion>>;
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    built = await buildVersion(input, reserved, tmp, target, deps);
    if (fs.existsSync(target)) throw new VersionExistsError(target, `${storedPath(target)} exists already: a version directory is never overwritten (v${reserved} stays a gap)`);
    try {
      fs.renameSync(tmp, target);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'ENOTEMPTY') throw new VersionExistsError(target, `${storedPath(target)} exists already: a version directory is never overwritten (v${reserved} stays a gap)`);
      throw e;
    }
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  const at = new Date().toISOString();
  const entry: CatalogueEntry = {
    id: `${id}@v${reserved}`,
    version: reserved,
    project: id,
    title: input.title,
    archiveNumber: input.archiveNumber,
    runId: input.runId,
    resumeOf: [...(input.resumeOf ?? [])],
    createdAt: input.createdAt,
    completedAt: input.completedAt,
    outputRoot: built.outputRoot,
    quality: input.quality,
    profile: input.profile,
    renderConfig: input.renderConfig ?? null,
    downgrades: [...(input.downgrades ?? [])],
    shots: input.shots,
    specHash: input.specHash,
    scriptApproved: input.scriptApproved,
    narration: input.narration,
    audio: input.audio,
    engine: input.engine,
    encoder: input.encoder,
    ...(input.blender ? { blender: input.blender } : {}),
    outputs: built.outputs,
    ...(built.missing.length ? { missing: built.missing } : {}),
    manifestSha256: built.manifestSha256,
    qc: { ...input.qc, reportSha256: built.reportSha256 },
    status: 'review',
    statusHistory: [],
    deliveries: [],
    retention: input.retention ?? { frames: 'deleted' },
  };
  const appended = await updateCatalogue(id, (cat) => {
    if (versionOf(cat, reserved)) throw new CatalogueInvariantError([`version ${reserved} is in the catalogue already`], `v${reserved} is in the catalogue of ${id} already`);
    if (cat.entries.some((e) => e.runId === input.runId)) throw new CatalogueInvariantError([`run ${input.runId} is registered already`], `run ${input.runId} is registered already`);
    const e = structuredClone(entry);
    const failedQc = input.qc.status === 'fail';
    transitionVersion(e, failedQc ? 'qc-failed' : 'review', failedQc ? 'registered; QC failed (kept as evidence, never approvable)' : `registered (QC ${input.qc.status})`, { at, by: input.by });
    cat.entries.push(e);
    cat.nextVersion = Math.max(cat.nextVersion, reserved + 1);
    const superseded: number[] = [];
    for (const o of cat.entries) {
      if (o === e || o.quality !== e.quality) continue;
      if (o.version < e.version && (o.status === 'qc-failed' || (o.status === 'review' && e.status === 'review'))) {
        transitionVersion(o, 'superseded', `superseded by v${e.version}`, { at, by: input.by });
        superseded.push(o.version);
      }
    }
    // a newer version of the quality was appended first (concurrent registrations): this one ends as it would have, had
    // it been appended first and the newer one after it: superseded when it failed QC, or when it is in review and the
    // newer one was registered in review (whatever has happened to the newer one since: approved, superseded)
    const registeredAs = (o: CatalogueEntry) => o.statusHistory[0]?.to;
    const newer = cat.entries.find((o) => o !== e && o.quality === e.quality && o.version > e.version && (e.status === 'qc-failed' || registeredAs(o) === 'review'));
    if (newer) transitionVersion(e, 'superseded', `superseded by v${newer.version} (registered before it)`, { at, by: input.by });
    return { entry: structuredClone(e), superseded };
  });
  const problems = [...built.problems];
  let pruned: number[] = [];
  try {
    pruned = await pruneVersionBytes(id);
  } catch (e) {
    problems.push(`older versions not pruned: ${withoutLocalPaths((e as Error).message)}`);
  }
  return { entry: appended.entry, dir: target, linked: built.linked, superseded: appended.superseded, pruned, problems };
}

/** Put the film (or its master) into the version directory: a hard link, or (where the filesystem has none) a copy verified by SHA-256. */
async function placeFilm(src: string, dst: string, sha256: string, link: (src: string, dst: string) => void): Promise<boolean> {
  try {
    link(src, dst);
    return true;
  } catch (e) {
    if (!LINK_FALLBACK.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
  }
  fs.rmSync(dst, { force: true });
  fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
  const { fileSha256 } = await records();
  const copied = fileSha256(dst);
  if (copied !== sha256) throw new Error(`the copy of ${path.basename(src)} has sha256 ${copied}, not the registered ${sha256}`);
  return false;
}

/** Build the version directory in `tmp` (published later as `target`); its outputs are named by their place in `target`. */
async function buildVersion(input: RegisterInput, version: number, tmp: string, target: string, deps: RegisterDeps) {
  const { fileSha256 } = await records();
  const { validateVideo } = await media();
  const derive = deps.derivePreview && deps.derivePoster ? undefined : await derivation();
  const derivePreview = deps.derivePreview ?? derive!.derivePreview;
  const derivePoster = deps.derivePoster ?? derive!.derivePoster;
  const names = versionFileNames(input.project, version, input.quality);
  const facts = input.film.facts;
  const color = facts.color;
  const kinds = new Map<string, CatalogueOutputKind>();
  const fields = new Map<string, Partial<CatalogueOutput>>();
  const problems: string[] = [];
  const missing: Array<{ kind: CatalogueOutputKind; reason: string }> = [];
  const copy = (src: string | undefined, name: string, kind: CatalogueOutputKind) => {
    if (!src || !fs.existsSync(src)) return;
    fs.copyFileSync(src, path.join(tmp, name), fs.constants.COPYFILE_EXCL);
    kinds.set(name, kind);
  };

  // the film: the inode compose renamed into final/ (only rename-replace writers there), its integrity checked here
  const filmFile = path.join(tmp, names.film);
  const linked = await placeFilm(input.film.file, filmFile, input.film.sha256, deps.link ?? fs.linkSync);
  const preset = input.encoder.video as VideoPresetId;
  const filmCheck = await validateVideo(
    filmFile,
    { preset, width: facts.width, height: facts.height, fps: facts.fps, duration: facts.duration, frames: facts.frames, audio: facts.audio, color, sha256: input.film.sha256 },
    { decode: 'none' },
  );
  if (filmCheck.checks.find((c) => c.id === 'integrity')?.status !== 'pass')
    throw new Error(`the film in the version directory is not the validated film: ${filmCheck.checks.find((c) => c.id === 'integrity')?.detail}`);
  kinds.set(names.film, 'final');
  fields.set(names.film, {
    ...mediaFields(filmCheck, color),
    validation: { ...input.film.validation, failed: [...input.film.validation.failed] },
    metadataEmbedded: input.encoder.metadataTags,
    linked,
  });
  copy(input.captions, names.captions, 'captions');

  // the editing master, when the run made one: placed and checked like the film; one that is no longer the validated
  // master is reported and left out (an extra output, never a reason to lose the film: compose does the same)
  let masterCheck: VideoValidation | undefined;
  let masterProblem: string | undefined;
  if (input.master) {
    const masterFile = path.join(tmp, names.master);
    try {
      const placed = await placeFilm(input.master.file, masterFile, input.master.sha256, deps.link ?? fs.linkSync);
      masterCheck = await validateVideo(
        masterFile,
        {
          preset: 'master-prores@1.0.0',
          width: facts.width,
          height: facts.height,
          fps: facts.fps,
          duration: facts.duration,
          frames: facts.frames,
          audio: facts.audio,
          color,
          sha256: input.master.sha256,
        },
        { decode: 'none' },
      );
      const integrity = masterCheck.checks.find((c) => c.id === 'integrity');
      if (integrity?.status !== 'pass') throw new Error(`it is not the validated master: ${integrity?.detail}`);
      kinds.set(names.master, 'master');
      fields.set(names.master, { ...mediaFields(masterCheck, color), validation: { ...input.master.validation, failed: [...input.master.validation.failed] }, linked: placed });
    } catch (e) {
      fs.rmSync(masterFile, { force: true });
      masterProblem = withoutLocalPaths((e as Error).message);
      missing.push({ kind: 'master', reason: masterProblem });
      problems.push(`master: ${masterProblem}`);
    }
  }

  // derived: the preview and the poster, each validated; one that fails is reported and left out
  const derived: Array<[DerivedFile, CatalogueOutputKind]> = [
    [await derivePreview(filmFile, path.join(tmp, names.preview), facts), 'preview'],
    [await derivePoster(filmFile, path.join(tmp, names.poster), facts, input.posterAt), 'poster'],
  ];
  for (const [d, kind] of derived) {
    const name = path.basename(d.file);
    if (d.ok && d.validation) {
      kinds.set(name, kind);
      fields.set(name, mediaFields(d.validation, color));
    } else {
      missing.push({ kind, reason: d.reason ?? 'not made' });
      problems.push(`${kind}: ${d.reason ?? 'not made'}`);
    }
  }

  // QC and run evidence: the version's own files (their writers replace theirs), its records with no local directory in
  // them (they go into a delivery package); the QC report names the film and its previews as the version holds them
  if (input.qcDir) for (const name of (await packages()).writePackagedQcReport(input.qcDir, tmp, names.film)) kinds.set(name, 'qc-report');
  for (const [src, name, kind] of QC_FILES) copy(input.qcDir && path.join(input.qcDir, src), name, kind);
  for (const [name, kind] of RUN_FILES) {
    const src = input.runDir && path.join(input.runDir, name);
    if (!src || !fs.existsSync(src)) continue;
    fs.writeFileSync(path.join(tmp, name), json(withoutLocalPathsIn(JSON.parse(fs.readFileSync(src, 'utf8')) as unknown)), { flag: 'wx' });
    kinds.set(name, kind);
  }
  const preview = derived[0][0];
  const poster = derived[1][0];
  fs.writeFileSync(
    path.join(tmp, 'validation.json'),
    json({
      film: { composed: input.film.validation, copy: asNamed(filmCheck) },
      preview: preview.validation ? asNamed(preview.validation) : { ok: false, reason: preview.reason },
      poster: poster.validation ? asNamed(poster.validation) : { ok: false, reason: poster.reason },
      ...(input.master ? { master: masterProblem === undefined ? { composed: input.master.validation, copy: asNamed(masterCheck) } : { ok: false, reason: masterProblem } } : {}),
    }),
  );
  kinds.set('validation.json', 'validation');

  // the manifest: batch 1's package format (verifyDelivery checks a version directory unchanged)
  const files = readdir(tmp)
    .filter((n) => n !== 'manifest.json')
    .sort()
    .map((n) => {
      const f = path.join(tmp, n);
      // the film's and the master's SHA-256 were compared with their bytes above (validateVideo): not hashed twice
      return { path: n, sha256: n === names.film ? input.film.sha256 : n === names.master ? input.master!.sha256 : fileSha256(f), bytes: fs.statSync(f).size };
    });
  const manifest = {
    schema: OUTPUT_MANIFEST_SCHEMA,
    project: input.project,
    title: input.title,
    archiveNumber: input.archiveNumber,
    version,
    runId: input.runId,
    quality: input.quality,
    generatedAt: new Date().toISOString(),
    specHash: input.specHash,
    engine: input.engine,
    encoder: input.encoder,
    renderConfig: input.renderConfig ?? null,
    downgrades: input.downgrades ?? [],
    film: { file: names.film, preset, ...facts, sha256: input.film.sha256 },
    states: input.states ?? null,
    limitations: input.limitations ?? [],
    missing,
    files,
  };
  fs.writeFileSync(path.join(tmp, 'manifest.json'), json(manifest));
  kinds.set('manifest.json', 'manifest');
  makeReadOnly(tmp);

  const manifestSha256 = fileSha256(path.join(tmp, 'manifest.json'));
  const all = [...files, { path: 'manifest.json', sha256: manifestSha256, bytes: fs.statSync(path.join(tmp, 'manifest.json')).size }];
  const outputs: CatalogueOutput[] = all.map((f) => ({
    kind: kinds.get(f.path) ?? 'validation',
    path: storedPath(path.join(target, f.path)),
    sha256: f.sha256,
    bytes: f.bytes,
    ...fields.get(f.path),
    present: true,
  }));
  const report = files.find((f) => f.path === 'qc-report.json');
  return { outputs, missing, manifestSha256, reportSha256: report?.sha256 ?? '', linked, problems, outputRoot: recordedPath(paths.output) };
}

// ------------------------------------------------------------------------------------------------------- prune

/**
 * Prune the bytes of old versions: per quality other than final, the newest `keep` versions (DRAFT_HISTORY_KEEP) keep
 * their directory; an older one that is not pinned (pinned: approved, or delivered) is marked not present under the
 * record lock, then its directory is removed. Finals are never pruned (they are archived), nor is a backfilled entry
 * (it has no version directory), nor a version registered in another output directory (it is neither counted here nor
 * changed: each output directory prunes its own). Returns the pruned versions.
 */
export async function pruneVersionBytes(id: string, o: { keep?: number } = {}): Promise<number[]> {
  const keep = o.keep ?? DRAFT_HISTORY_KEEP;
  const cat = readCatalogue(id);
  if (!cat) return [];
  const victims: number[] = [];
  for (const q of QUALITIES) {
    if (q === 'final') continue;
    const held = cat.entries.filter((e) => e.quality === q && versionDirOf(e) && registeredHere(e) && e.outputs.some((x) => x.present)).sort((a, b) => b.version - a.version);
    victims.push(
      ...held
        .slice(keep)
        .filter((e) => !pinned(e))
        .map((e) => e.version),
    );
  }
  if (!victims.length) return [];
  const confirmed = await updateCatalogue(id, (c) => {
    const out: Array<{ version: number; dir: string }> = [];
    for (const v of victims) {
      const e = versionOf(c, v);
      const dir = e && versionDirOf(e);
      if (!e || !dir || pinned(e)) continue;
      for (const x of e.outputs) x.present = false;
      out.push({ version: v, dir });
    }
    return out;
  });
  for (const { dir } of confirmed) fs.rmSync(resolveStoredPath(dir), { recursive: true, force: true });
  return confirmed.map((c) => c.version);
}

// ------------------------------------------------------------------------------------------------------ verify

export interface OutputCheck {
  kind: CatalogueOutputKind;
  path: string;
  /** ok; missing (absent: not a failure); changed, writable or invalid (failures) */
  status: 'ok' | 'missing' | 'changed' | 'writable' | 'invalid';
  detail?: string;
}

export interface VersionVerification {
  version: number;
  quality: QualityName;
  status: CatalogueStatus;
  /** the version directory (stored form), if it has one */
  dir?: string;
  /** the output directory its files were looked for in, as records write it, when it is not this run's (outputRootOf) */
  root?: string;
  /** every output is on disk */
  present: boolean;
  outputs: OutputCheck[];
  /** validateVideo of the film, preview, master and poster (with their recorded SHA-256) */
  validations: Array<{ kind: CatalogueOutputKind; ok: boolean; failed: string[]; problems: string }>;
  /** verifyDelivery of the directory, and its manifest.json against the recorded SHA-256 */
  manifest?: { problems: DeliveryProblem[]; sha256Match: boolean };
  failures: string[];
}

export interface CatalogueVerification {
  project: string;
  at: string;
  versions: VersionVerification[];
  /** directories in outputs/ without an entry (a registration that did not finish): reported, never adopted */
  orphans: Array<{ name: string; reason: string }>;
  /** entries the record does not name (catalogue written, production.json not: a crash between the two writes) */
  recordMismatches: string[];
  /** checkCatalogue */
  invariants: string[];
  /** the `present` changes written */
  presentChanged: Array<{ version: number; path: string; present: boolean }>;
  ok: boolean;
}

/** The preset of a version's media output (its film's is the one it was encoded with). */
function presetOf(e: CatalogueEntry, o: CatalogueOutput): VideoPresetId | undefined {
  if (o.kind === 'final') return (e.encoder.video in VIDEO_PRESET_NAMES ? e.encoder.video : e.quality === 'final' ? 'delivery-h264@1.0.0' : 'review-h264@1.0.0') as VideoPresetId;
  if (o.kind === 'preview') return 'preview-h264@1.0.0';
  if (o.kind === 'poster') return 'poster@1.0.0';
  if (o.kind === 'master') return 'master-prores@1.0.0';
  return undefined;
}
const VIDEO_PRESET_NAMES: Record<string, true> = { 'delivery-h264@1.0.0': true, 'review-h264@1.0.0': true, 'master-prores@1.0.0': true, 'hevc@1.0.0': true };

/**
 * Directories in `outputs/` that no catalogue entry owns: a version directory without its entry, or a temporary one
 * a registration left. Reported, never adopted (`fae clean --versions` removes them after confirmation).
 */
export function findOrphans(id: string, cat: CatalogueFile | undefined): Array<{ name: string; reason: string }> {
  const owned = new Set((cat?.entries ?? []).map((e) => versionDirOf(e)?.split('/').pop()).filter(Boolean));
  const out: Array<{ name: string; reason: string }> = [];
  for (const name of readdir(outDir(id).outputs).sort()) {
    if (owned.has(name)) continue;
    const tmp = VERSION_TEMP_DIR.exec(name);
    if (tmp) out.push({ name, reason: `a temporary directory of run ${tmp[3]} (a registration that did not finish)` });
    else if (VERSION_DIR.test(name)) out.push({ name, reason: 'a version directory without a catalogue entry (a registration that did not finish, or another catalogue)' });
    else out.push({ name, reason: 'not a version directory' });
  }
  return out;
}

/** Entries the production record does not name: the catalogue was written and production.json not (verify reports it). */
export function recordMismatches(cat: CatalogueFile, rec: ProductionRecord): string[] {
  const out: string[] = [];
  for (const e of cat.entries) {
    if (e.backfilled) continue;
    const h = rec.history.find((x) => x.runId === e.runId);
    if (!h) out.push(`v${e.version}: run ${e.runId} is not in production.json`);
    else if (h.output?.version !== e.version) out.push(`v${e.version}: run ${e.runId}'s record does not name v${e.version} (its record was not written after the registration)`);
  }
  return out;
}

/**
 * Verify production `id`'s versions (or version `version` alone): every output re-hashed (streaming) against its
 * recorded SHA-256 and size, every file read-only; the film, preview, master and poster validated (validateVideo, with
 * the recorded SHA-256); the directory checked against its manifest.json (verifyDelivery) and the manifest against
 * the recorded SHA-256. `present` is updated to what is on disk; a hash is never rewritten. A missing file is reported,
 * not a failure, unless it is the film of the version asked for; a changed or writable file is a failure. Orphan
 * directories and entries the record does not name are reported.
 */
export async function verifyVersion(id: string, version?: number, o: { decode?: 'strict' | 'qc' | 'none' } = {}): Promise<CatalogueVerification> {
  const cat = readCatalogue(id);
  if (!cat) throw new Error(`${id} has no catalogue (a run registers its first version; \`fae catalogue backfill ${id}\` makes entries of older runs)`);
  const entries = version === undefined ? cat.entries : cat.entries.filter((e) => e.version === version);
  if (version !== undefined && !entries.length) throw new Error(`${id} has no version ${version} (versions: ${cat.entries.map((e) => e.version).join(', ') || 'none'})`);
  const { fileSha256, loadRecord } = await records();
  const { validateVideo, validationProblems } = await media();
  const { verifyDelivery } = await packages();
  const versions: VersionVerification[] = [];
  const presentChanged: CatalogueVerification['presentChanged'] = [];
  for (const e of entries) {
    // its files are where it was registered: another output directory's run neither hides nor stands in for them
    const root = outputRootOf(e);
    const v: VersionVerification = {
      version: e.version,
      quality: e.quality,
      status: e.status,
      dir: versionDirOf(e),
      ...(root !== paths.output ? { root: recordedPath(root) } : {}),
      present: true,
      outputs: [],
      validations: [],
      failures: [],
    };
    const film = filmOf(e);
    for (const out of e.outputs) {
      let file: string;
      try {
        file = resolveStoredPath(out.path, root);
      } catch (err) {
        v.outputs.push({ kind: out.kind, path: out.path, status: 'invalid', detail: (err as Error).message });
        continue;
      }
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      let present = false;
      if (!st) v.outputs.push({ kind: out.kind, path: out.path, status: 'missing' });
      else if (!st.isFile()) v.outputs.push({ kind: out.kind, path: out.path, status: 'invalid', detail: 'not a regular file' });
      else {
        const sha = fileSha256(file);
        if ((sha !== out.sha256 || st.size !== out.bytes) && e.backfilled)
          // a backfilled entry names the working copy, which a later run replaces (rename-replace): its film is gone
          v.outputs.push({ kind: out.kind, path: out.path, status: 'missing', detail: 'the working copy is another film now (a later run replaced it)' });
        else if (sha !== out.sha256 || st.size !== out.bytes)
          v.outputs.push({ kind: out.kind, path: out.path, status: 'changed', detail: `now sha256 ${sha.slice(0, 12)} ${st.size} B, recorded ${out.sha256.slice(0, 12)} ${out.bytes} B` });
        else if (!e.backfilled && (st.mode & 0o222) !== 0)
          v.outputs.push({ kind: out.kind, path: out.path, status: 'writable', detail: `mode ${(st.mode & 0o777).toString(8)}: a version file must be read-only` });
        else v.outputs.push({ kind: out.kind, path: out.path, status: 'ok' });
        present = sha === out.sha256 && st.size === out.bytes;
        const preset = present ? presetOf(e, out) : undefined;
        if (preset) {
          const check = await validateVideo(
            file,
            {
              preset,
              ...(film?.width && film.height ? { width: film.width, height: film.height } : {}),
              ...(out.kind !== 'poster' && film?.fps ? { fps: film.fps } : {}),
              ...(out.kind !== 'poster' && film?.durationSec ? { duration: film.durationSec } : {}),
              ...(out.kind !== 'poster' && film?.frameCount ? { frames: film.frameCount } : {}),
              ...(out.kind !== 'poster' ? { audio: e.audio.present ? ('mix' as const) : ('none' as const) } : {}),
              color: e.encoder.color,
              sha256: out.sha256,
            },
            { decode: o.decode ?? 'strict' },
          );
          v.validations.push({ kind: out.kind, ok: check.ok, failed: [...check.failed], problems: validationProblems(check) });
        }
      }
      if (present !== out.present) presentChanged.push({ version: e.version, path: out.path, present });
      if (!present) v.present = false;
    }
    for (const x of v.outputs) if (x.status === 'changed' || x.status === 'writable' || x.status === 'invalid') v.failures.push(`${x.path}: ${x.status}${x.detail ? ` (${x.detail})` : ''}`);
    for (const x of v.validations) if (!x.ok) v.failures.push(`${x.kind}: validation failed (${x.failed.join(', ')}): ${x.problems.slice(0, 400)}`);
    if (version !== undefined && film && v.outputs.find((x) => x.path === film.path)?.status === 'missing')
      v.failures.push(`the film of v${e.version} is not present (pruned, or made in another container)`);
    const dir = v.dir && resolveStoredPath(v.dir, root);
    if (dir && fs.existsSync(path.join(dir, 'manifest.json'))) {
      const pkg = verifyDelivery(dir);
      const sha256Match = fileSha256(path.join(dir, 'manifest.json')) === e.manifestSha256;
      v.manifest = { problems: pkg.problems, sha256Match };
      for (const p of pkg.problems) v.failures.push(`manifest: ${p.issue} ${p.path}: ${p.detail}`);
      if (!sha256Match) v.failures.push('manifest.json is not the registered one (sha256 differs)');
    }
    versions.push(v);
  }
  if (presentChanged.length)
    await updateCatalogue(id, (c) => {
      for (const ch of presentChanged) {
        const x = versionOf(c, ch.version)?.outputs.find((p) => p.path === ch.path);
        if (x) x.present = ch.present;
      }
    });
  const after = readCatalogue(id) ?? cat;
  const orphans = version === undefined ? findOrphans(id, after) : [];
  const mismatches = recordMismatches(after, loadRecord(id)).filter((m) => version === undefined || m.startsWith(`v${version}:`));
  const invariants = checkCatalogue(after);
  return {
    project: id,
    at: new Date().toISOString(),
    versions,
    orphans,
    recordMismatches: mismatches,
    invariants,
    presentChanged,
    ok: versions.every((v) => !v.failures.length) && !invariants.length,
  };
}

/**
 * Check a retrieved file (`fae catalogue verify-file`): its SHA-256 and size against the manifest.json it came with (a
 * version directory's or a delivery package's) or a given SHA-256, and validateVideo with every stream decoded. The
 * preset is the manifest's for the film, else read from the name (`-preview.mp4`, `.png`, `.mov`) and the quality.
 */
export async function verifyFile(file: string, o: { manifest?: string; sha256?: string } = {}) {
  const { fileSha256 } = await records();
  const { validateVideo, validationProblems } = await media();
  const name = path.basename(file);
  type Manifest = { quality?: string; encoder?: { video?: string }; film?: Partial<FilmFacts> & { file?: string }; files?: Array<{ path: string; sha256: string; bytes: number }> };
  const m: Manifest | undefined = o.manifest ? (JSON.parse(fs.readFileSync(o.manifest, 'utf8')) as Manifest) : undefined;
  const listed = m?.files?.find((f) => f.path === name);
  if (m && !listed) throw new Error(`${name} is not listed in ${path.basename(o.manifest!)}`);
  const expected = listed?.sha256 ?? o.sha256;
  const isFilm = m?.film?.file ? m.film.file === name : !/-(preview|poster|master)\.[a-z0-9]+$/.test(name);
  const preset: VideoPresetId = name.endsWith('.png')
    ? 'poster@1.0.0'
    : name.endsWith('.mov')
      ? 'master-prores@1.0.0'
      : /-preview\.mp4$/.test(name) && !isFilm
        ? 'preview-h264@1.0.0'
        : ((m?.encoder?.video && m.encoder.video in VIDEO_PRESET_NAMES ? m.encoder.video : m?.quality === 'final' ? 'delivery-h264@1.0.0' : 'review-h264@1.0.0') as VideoPresetId);
  const f = m?.film;
  const video = preset !== 'poster@1.0.0';
  const validation = await validateVideo(
    file,
    {
      preset,
      ...(f?.width && f.height ? { width: f.width, height: f.height } : {}),
      ...(video && f?.fps ? { fps: f.fps } : {}),
      ...(video && f?.duration ? { duration: f.duration } : {}),
      ...(video && f?.frames ? { frames: f.frames } : {}),
      ...(video && f?.audio ? { audio: f.audio } : {}),
      ...(f?.color ? { color: f.color } : {}),
      ...(expected ? { sha256: expected } : {}),
    },
    { decode: 'strict', hash: true },
  );
  const sha256 = validation.facts.sha256 ?? fileSha256(file);
  const bytes = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  const sha256Match = expected ? sha256 === expected && (!listed || bytes === listed.bytes) : undefined;
  return {
    file: name,
    preset,
    sha256,
    bytes,
    expected: expected ? { sha256: expected, bytes: listed?.bytes } : undefined,
    sha256Match,
    ok: validation.ok && sha256Match !== false,
    validation,
    problems: validationProblems(validation),
  };
}

// ---------------------------------------------------------------------------------------------------- backfill

/**
 * Catalogue entries for the films production.json recorded before the catalogue (`fae catalogue backfill`): one per
 * history entry with an output and a QC verdict that no entry registers yet, numbered on from nextVersion. It is
 * opt-in, never automatic, and refused for the protected productions. An entry has no version directory: its film is
 * the recorded file (or the run's own draft copy, when its SHA-256 matches), `present` as found on disk, and what the
 * record did not keep is `unknown` (shots, encoder). With `dryRun` nothing is written. Returns the entries.
 */
export async function backfill(id: string, o: { dryRun?: boolean; by?: string } = {}): Promise<{ entries: CatalogueEntry[]; skipped: string[] }> {
  if (localCatalogue(id)) throw new Error(`${id} is a protected production: its catalogue is not backfilled`);
  const { fileSha256, loadRecord, loadSpec } = await records();
  const spec = loadSpec(id);
  const rec = loadRecord(id);
  const at = new Date().toISOString();
  const hashes = new Map<string, string | undefined>();
  const shaOf = (f: string) => {
    if (!hashes.has(f)) hashes.set(f, fs.existsSync(f) ? fileSha256(f) : undefined);
    return hashes.get(f);
  };
  /** where a run's film may be: its own draft copy (draft-history.ts), then the working copy it recorded */
  const placesOf = (output: NonNullable<ProductionRecord['history'][number]['output']>) => {
    const recorded = resolveRecordedPath(output.file);
    return { recorded, candidates: [output.archived ? path.join(resolveRecordedPath(output.archived), 'film.mp4') : undefined, recorded].filter((f): f is string => !!f && insideOutput(f)) };
  };
  // hashed once, before the record lock is taken (a film is large; the lock is held for milliseconds)
  for (const h of rec.history) if (h.output) placesOf(h.output).candidates.forEach(shaOf);
  const apply = (cat: CatalogueFile, record: ProductionRecord): { entries: CatalogueEntry[]; skipped: string[] } => {
    const entries: CatalogueEntry[] = [];
    const skipped: string[] = [];
    let next = nextFreeVersion(id, cat, record);
    // the film the record approved (`fae approve film` before the catalogue approved the last film, a final): the newest
    // final run of it that this backfill registers, approved where it stands in the history, so that a later run
    // supersedes it no more than a registration supersedes an approved version
    const film = record.approvals.film;
    const approvedRun =
      film && !cat.entries.some((x) => x.status === 'approved')
        ? [...record.history].reverse().find((h) => h.quality === 'final' && h.output?.sha256 === film.hash && (h.qc === 'pass' || h.qc === 'warn') && !cat.entries.some((x) => x.runId === h.runId))
            ?.runId
        : undefined;
    for (const h of record.history) {
      if (!h.output) continue;
      if (cat.entries.some((e) => e.runId === h.runId)) {
        skipped.push(`${h.runId}: registered already`);
        continue;
      }
      if (h.qc !== 'pass' && h.qc !== 'warn' && h.qc !== 'fail') {
        skipped.push(`${h.runId}: no QC verdict recorded`);
        continue;
      }
      const { recorded, candidates } = placesOf(h.output);
      const found = candidates.find((f) => shaOf(f) === h.output!.sha256);
      const where = found ?? (insideOutput(recorded) ? recorded : path.join(outDir(id).final, path.basename(recorded)));
      const version = next++;
      const e: CatalogueEntry = {
        id: `${id}@v${version}`,
        version,
        project: id,
        title: spec.title,
        archiveNumber: spec.archiveNumber,
        runId: h.runId,
        resumeOf: h.resumeOf ? [h.resumeOf] : [],
        createdAt: h.startedAt,
        completedAt: h.output.validation?.at ?? h.finishedAt ?? h.startedAt,
        backfilled: { at, from: 'production.json' },
        quality: h.quality as QualityName,
        profile: h.profile ?? { version: 'unknown', hash: 'unknown' },
        renderConfig: null,
        downgrades: h.downgrades ?? [],
        shots: [],
        specHash: h.specHash ?? 'unknown',
        scriptApproved: h.scriptApproved ?? false,
        narration: h.narration ? { provider: h.narration.provider, tiers: [...h.narration.tiers], production: h.narration.production } : null,
        audio: { present: h.audio?.present ?? true, ...(h.audio?.reason ? { reason: h.audio.reason } : {}) },
        engine: { engines: {}, ...(h.engine ?? { engine: 'unknown', git: 'unknown', dirty: false, runtime: 'unknown', node: 'unknown' }) },
        encoder: h.output.encoding ?? {
          ffmpeg: 'unknown',
          buildconfHash: 'unknown',
          license: 'unknown',
          path: 'unknown',
          video: h.quality === 'final' ? 'delivery-h264@1.0.0' : 'review-h264@1.0.0',
          args: [],
          audio: 'audio-aac@1.0.0',
          color: 'legacy',
          metadataTags: false,
        },
        outputs: [
          {
            kind: 'final',
            path: storedPath(where),
            sha256: h.output.sha256,
            bytes: h.output.bytes,
            container: 'mp4',
            durationSec: h.output.duration,
            ...(h.output.validation ? { validation: h.output.validation } : {}),
            present: !!found,
          },
        ],
        manifestSha256: '',
        qc: { status: h.qc, production: h.production ?? { state: 'not-run', blockers: [] }, reportSha256: '', qcEngine: h.engine?.engines?.qc ? `qc@${h.engine.engines.qc}` : 'unknown' },
        status: 'review',
        statusHistory: [],
        deliveries: [],
        retention: { frames: 'deleted' },
      };
      transitionVersion(e, h.qc === 'fail' ? 'qc-failed' : 'review', `backfilled from production.json (run ${h.status}, QC ${h.qc})`, { at, by: o.by });
      cat.entries.push(e);
      entries.push(e);
      // a newer version of the quality supersedes the older ones in review and qc-failed (as at registration)
      for (const older of cat.entries)
        if (older !== e && older.quality === e.quality && older.version < e.version && (older.status === 'qc-failed' || (older.status === 'review' && e.status === 'review')))
          transitionVersion(older, 'superseded', `superseded by v${e.version} (backfill)`, { at, by: o.by });
      if (film && h.runId === approvedRun && e.status === 'review') {
        transitionVersion(e, 'approved', `approved ${film.at} (backfilled from production.json)`, { at, by: film.by });
        e.approval = { by: film.by, at: film.at, hash: film.hash, ...(film.note ? { note: film.note } : {}) };
      }
    }
    cat.nextVersion = Math.max(cat.nextVersion, ...cat.entries.map((e) => e.version + 1));
    return structuredClone({ entries, skipped });
  };
  if (o.dryRun) {
    // the same change, made to a copy and checked as a write would be: nothing is written
    const copy = structuredClone(readCatalogue(id) ?? emptyCatalogue(id));
    return checkedChange(copy, () => apply(copy, rec));
  }
  return updateCatalogue(id, apply);
}

function insideOutput(file: string): boolean {
  const rel = path.relative(paths.output, path.resolve(file));
  return !!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// -------------------------------------------------------------------------------------------------- deliveries

/** Refuse a stored path that is not relative inside the output directory (resolveStoredPath). */
const assertRelative = (p: string | undefined) => {
  if (p !== undefined) resolveStoredPath(p);
};

/**
 * Record a delivery of version `version` (append-only): its id is `<transport>:<createdAt>:<6 hex>` (two deliveries in
 * one millisecond never collide), its retrieval `not-tested` unless given (`staged`). Only a version in review or
 * approved is delivered; every stored path is relative. Returns the delivery recorded.
 */
export async function recordDelivery(
  id: string,
  version: number,
  d: Omit<CatalogueDelivery, 'id' | 'createdAt' | 'retrieval'> & { createdAt?: string; retrieval?: Partial<CatalogueDelivery['retrieval']> },
): Promise<CatalogueDelivery> {
  for (const p of [d.packageDir, d.location?.path, ...d.files.map((f) => f.path)]) assertRelative(p);
  const createdAt = d.createdAt ?? new Date().toISOString();
  const delivery: CatalogueDelivery = {
    ...d,
    id: `${d.transport}:${createdAt}:${crypto.randomBytes(3).toString('hex')}`,
    createdAt,
    files: d.files.map((f) => ({ ...f })),
    location: { ...d.location },
    retrieval: { state: 'not-tested', ...d.retrieval },
  };
  return updateCatalogue(id, (cat) => {
    const e = versionOf(cat, version);
    if (!e) throw new Error(`${id} has no version ${version}`);
    if (e.status !== 'review' && e.status !== 'approved') throw new Error(`v${version} is ${e.status}: only a version in review or approved is delivered`);
    e.deliveries.push(structuredClone(delivery));
    return delivery;
  });
}

function deliveryOf(cat: CatalogueFile, id: string, version: number, deliveryId: string): CatalogueDelivery {
  const e = versionOf(cat, version);
  if (!e) throw new Error(`${id} has no version ${version}`);
  const d = e.deliveries.find((x) => x.id === deliveryId);
  if (!d) throw new Error(`v${version} has no delivery ${deliveryId} (deliveries: ${e.deliveries.map((x) => x.id).join(', ') || 'none'})`);
  return d;
}

/**
 * Record what the sending side observed of a delivery (`fae catalogue receipt`): `sent` (the sent file's SHA-256 must be
 * one of the delivery's files; the tool's result is appended to the evidence), `automated` (a retrieval checked by a
 * program: re-hash, manifest, decode; refused unless the manifest check and the full decode are recorded as passed), or
 * `failed` (with the reason). The retrieval only moves forward (or to failed).
 */
export async function recordReceipt(
  id: string,
  version: number,
  deliveryId: string,
  r: {
    state?: 'sent' | 'automated' | 'failed';
    sentSha256?: string;
    evidence?: string;
    note?: string;
    by?: string;
    at?: string;
    manifestVerified?: boolean;
    decodeOk?: boolean;
    framesDecoded?: number;
    inspectedFrame?: string;
    location?: CatalogueDelivery['location'];
    expiresAt?: string;
  },
): Promise<CatalogueDelivery> {
  const state = r.state ?? 'sent';
  if (state === 'sent' && !r.sentSha256) throw new Error('a receipt of a sent file needs its SHA-256 (--sent-sha256=<sha>)');
  if (state === 'failed' && !r.evidence && !r.note) throw new Error('a failed retrieval needs the reason (--evidence=… or --note=…)');
  assertRelative(r.location?.path);
  return updateCatalogue(id, (cat) => {
    const d = deliveryOf(cat, id, version, deliveryId);
    const file = r.sentSha256 ? d.files.find((f) => f.sha256 === r.sentSha256) : undefined;
    if (r.sentSha256 && !file) throw new Error(`no file of delivery ${deliveryId} has sha256 ${r.sentSha256}`);
    if (state === 'automated') {
      // automated is a verified retrieval (an approved version with one is delivered): it stands on what a program checked
      const manifest = r.manifestVerified ?? d.retrieval.manifestVerified;
      const decode = r.decodeOk ?? d.retrieval.decodeOk;
      if (manifest === false || decode === false)
        throw new Error(`the ${manifest === false ? 'manifest check' : 'decode'} of delivery ${deliveryId} failed: record it as failed (--state=failed --evidence=…)`);
      const missing = [manifest ? '' : 'the manifest (--manifest-verified)', decode ? '' : 'a full decode (--decode-ok)'].filter(Boolean);
      if (missing.length) throw new Error(`an automated retrieval records what a program checked, and ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not recorded as passed`);
    }
    const evidence = [d.retrieval.evidence, r.evidence && (file ? `${file.path} (${file.sha256.slice(0, 12)}): ${r.evidence}` : r.evidence)].filter(Boolean).join('\n');
    Object.assign(d.retrieval, {
      state,
      at: r.at ?? new Date().toISOString(),
      ...(file ? { sha256Match: true } : {}),
      ...(r.manifestVerified !== undefined ? { manifestVerified: r.manifestVerified } : {}),
      ...(r.decodeOk !== undefined ? { decodeOk: r.decodeOk } : {}),
      ...(r.framesDecoded !== undefined ? { framesDecoded: r.framesDecoded } : {}),
      ...(r.inspectedFrame ? { inspectedFrame: r.inspectedFrame } : {}),
      ...(r.by ? { by: r.by } : {}),
      ...(r.note ? { note: r.note } : {}),
      ...(evidence ? { evidence } : {}),
    });
    for (const [k, v] of Object.entries(r.location ?? {})) if (v !== undefined && (d.location as Record<string, unknown>)[k] === undefined) (d.location as Record<string, unknown>)[k] = v;
    if (r.expiresAt && d.expiresAt === undefined) d.expiresAt = r.expiresAt;
    return structuredClone(d);
  });
}

/**
 * Record that a person retrieved and played a delivery (`fae catalogue confirm`): `user-confirmed`, by whom and in their
 * words (both required). With the SHA-256 they computed of their copy, sha256Match records whether it is one of the
 * delivery's files; a copy that matches none is a failed retrieval.
 */
export async function confirmRetrieval(id: string, version: number, deliveryId: string, c: { by: string; note: string; sha256?: string; at?: string }): Promise<CatalogueDelivery> {
  if (!c.by?.trim()) throw new Error('a confirmation names who retrieved the file (--by=<name>)');
  if (!c.note?.trim()) throw new Error('a confirmation states what the person saw, in their words (--note="…")');
  const theirs = c.sha256?.trim().toLowerCase();
  return updateCatalogue(id, (cat) => {
    const d = deliveryOf(cat, id, version, deliveryId);
    const match = theirs === undefined ? undefined : d.files.some((f) => f.sha256 === theirs);
    Object.assign(d.retrieval, {
      state: match === false ? 'failed' : 'user-confirmed',
      at: c.at ?? new Date().toISOString(),
      by: c.by.trim(),
      note: match === false ? `${c.note.trim()} (their copy's sha256 ${theirs} is not a file of this delivery)` : c.note.trim(),
      ...(match !== undefined ? { sha256Match: match } : {}),
    });
    return structuredClone(d);
  });
}

// ------------------------------------------------------------------------------------------------- global view

/**
 * Every production's catalogue (`fae catalogue`): the productions of FAE_PROJECTS_DIR, or of projects/ and testbeds/,
 * each with its catalogue (that of a protected production labelled `local`), or the error reading it.
 */
export function listCatalogues(): Array<{ id: string; local: boolean; catalogue?: CatalogueFile; error?: string }> {
  const scratch = scratchProjectsDir();
  const trees = scratch ? [scratch] : [paths.projects, paths.testbeds];
  const ids = [...new Set(trees.flatMap((t) => readdir(t).filter((n) => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(n) && fs.existsSync(path.join(t, n, 'project.json')))))].sort();
  return ids.map((id) => {
    try {
      return { id, local: localCatalogue(id), catalogue: readCatalogue(id) };
    } catch (e) {
      return { id, local: localCatalogue(id), error: withoutLocalPaths((e as Error).message) };
    }
  });
}
