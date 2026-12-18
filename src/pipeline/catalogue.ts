/**
 * The production catalogue: one entry per registered output version of a production, with its configuration,
 * outputs, QC, approval and deliveries.
 *
 *   projects/<id>/catalogue.json              committed (resolved through projectDir, so FAE_PROJECTS_DIR applies)
 *   output/<id>/catalogue.local.json          for the protected productions (PROTECTED_PRODUCTIONS): untracked, same
 *                                             schema, so a run of an archive film never adds a tracked file to it
 *
 * This module declares the format and reads it. Writes go through updateRecords (production.ts), under the same
 * record lock as production.json. Every stored path is relative and uses `/` separators.
 */
import fs from 'node:fs';
import path from 'node:path';
import { outDir, projectDir } from '../core/paths.js';
import { PROTECTED_PRODUCTIONS, type DeliveryColor } from '../core/delivery.js';
import type { QualityName } from '../engines/render/index.js';
import type { EngineVersion } from './cache.js';
import type { Downgrade, EncodingRecord } from './production.js';

export const CATALOGUE_SCHEMA = 'fae.catalogue/1';

export interface CatalogueFile {
  schema: typeof CATALOGUE_SCHEMA;
  project: string;
  /** the next version number: versions are monotonic per production and never reused */
  nextVersion: number;
  entries: CatalogueEntry[];
}

export type CatalogueOutputKind = 'final' | 'master' | 'preview' | 'poster' | 'thumbnail' | 'contact-sheet' | 'waveform' | 'captions' | 'qc-report' | 'render-report' | 'validation' | 'manifest';

export interface CatalogueOutput {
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
    state: 'not-tested' | 'staged' | 'sent' | 'automated' | 'user-confirmed' | 'failed';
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
  /** the real path of the output directory at registration (display only) */
  outputRoot?: string;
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
  /** sha256 of the version directory's manifest.json */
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

/** Whether production `id` keeps its catalogue out of git (a protected production; see the module comment). */
export const localCatalogue = (id: string) => (PROTECTED_PRODUCTIONS as readonly string[]).includes(id);

/** Where production `id`'s catalogue lives. */
export function catalogueFile(id: string): string {
  return localCatalogue(id) ? path.join(outDir(id).base, 'catalogue.local.json') : path.join(projectDir(id), 'catalogue.json');
}

/** A production's catalogue before its first version. */
export function emptyCatalogue(id: string): CatalogueFile {
  return { schema: CATALOGUE_SCHEMA, project: id, nextVersion: 1, entries: [] };
}

/** Production `id`'s catalogue, or undefined while it has none. A file that is not JSON, or of another schema or project, is refused, naming the file. */
export function readCatalogue(id: string): CatalogueFile | undefined {
  const f = catalogueFile(id);
  let text: string;
  try {
    text = fs.readFileSync(f, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  let c: Partial<CatalogueFile>;
  try {
    c = (JSON.parse(text) ?? {}) as Partial<CatalogueFile>; // `null` is refused below like any other non-catalogue
  } catch (e) {
    throw new Error(`${f}: not a catalogue (not JSON: ${(e as Error).message})`, { cause: e });
  }
  if (c.schema !== CATALOGUE_SCHEMA) throw new Error(`${f}: not a catalogue of schema ${CATALOGUE_SCHEMA} (schema ${JSON.stringify(c.schema)})`);
  if (c.project !== id) throw new Error(`${f}: the catalogue of ${JSON.stringify(c.project)}, not of ${id}`);
  if (!Array.isArray(c.entries) || !Number.isInteger(c.nextVersion)) throw new Error(`${f}: entries or nextVersion missing`);
  return c as CatalogueFile;
}
