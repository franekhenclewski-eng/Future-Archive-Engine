/**
 * Delivery transports (docs/production/adr/ADR-041-delivery-transports.md): how a delivery package built from a
 * catalogue version reaches the person who plays it, and what can be checked of that automatically.
 *
 * A transport never claims a delivery. It stages the files (`staged`); the sending side records what it observed
 * (`fae catalogue receipt`: `sent`, `automated`, `failed`); only the person who opened and played the film confirms it
 * (`fae catalogue confirm`: `user-confirmed`). A path printed on a cloud container is never "available for download".
 */
import type { CatalogueDelivery, CatalogueEntry } from '../catalogue.js';

export type TransportId = CatalogueDelivery['transport'];
export type TransportTarget = NonNullable<CatalogueDelivery['target']>;

/** Where a transport's delivery is made. */
export type TransportWhere = 'local-machine' | 'agent-session' | 'ci';

/** What a transport's availability depends on: the environment, and the directories it stages in and must stay inside. */
export interface TransportContext {
  env: NodeJS.ProcessEnv;
  /** the output directory (paths.output) */
  outputDir: string;
  /** the repository working directory (paths.root): the outbox must be inside it */
  workDir: string;
}

export interface Availability {
  ok: boolean;
  /** why not (or, when ok, a limit the caller should print) */
  reason?: string;
}

/** A file a transport staged: its place in the output directory (stored form: relative, `/` separators). */
export interface StagedFile {
  /** the file name, as the person receives it */
  name: string;
  /** absolute path of the staged file (printed; never recorded) */
  file: string;
  sha256: string;
  bytes: number;
  /** a hard link of the package's file (false: a copy, where the filesystem has no hard links; undefined: the package's own file) */
  linked?: boolean;
}

/** A file the transport could not take, with the reason (its size above the transport's limit, …). */
export interface Refusal {
  name: string;
  bytes: number;
  reason: string;
}

export interface StageOptions {
  target?: TransportTarget;
  /** the delivery's id suffix (6 hex): names the staging directory, so two deliveries never share one */
  suffix: string;
}

/** What a transport staged: the files it will hand on, the ones it refused, where they are, and what is blocked. */
export interface StagedDelivery {
  transport: TransportId;
  target?: TransportTarget;
  /** the staging directory (absolute; the package itself for `local`) */
  dir: string;
  files: StagedFile[];
  refused: Refusal[];
  location: CatalogueDelivery['location'];
  expiresAt?: string;
  /** set when the transport cannot deliver the film in this environment (`public repository`): the delivery carries no film */
  blocked?: string;
  /** what the person or the agent does next, in words (printed) */
  next: string[];
}

/** The automated part of a retrieval check: re-hash against the manifest, and a full decode of the media. */
export interface RetrievalCheck {
  ok: boolean;
  /** every file of the package matches its manifest.json (verifyDelivery), and nothing else is in it */
  manifestVerified: boolean;
  /** every media file (film, preview, poster) decodes in full and matches its manifest SHA-256 */
  decodeOk: boolean;
  /** the film's decoded video frames */
  framesDecoded?: number;
  sha256Match: boolean;
  problems: string[];
}

export interface DeliveryTransport {
  id: TransportId;
  where: TransportWhere;
  /** whether this transport can deliver here (checked before anything is built or written) */
  available(ctx: TransportContext, target?: TransportTarget): Availability;
  /** the largest file the transport takes (bytes), or `unknown` when it has not been measured */
  maxFileBytes(target?: TransportTarget): number | 'unknown';
  /** stage version `version`'s package `pkgDir` for this transport (files, sizes, refusals) */
  stage(version: CatalogueEntry, pkgDir: string, opts: StageOptions, ctx: TransportContext): Promise<StagedDelivery>;
  /** the automated part of a retrieval check, where the transport can make one */
  verify?(delivery: CatalogueDelivery, dir: string): Promise<RetrievalCheck>;
}
