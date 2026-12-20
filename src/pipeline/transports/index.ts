/**
 * The delivery transports (docs/production/adr/ADR-041-delivery-transports.md):
 *
 *  local            the package where it is, on the person's machine; refused on a cloud container and in CI
 *  outbox           staging for an agent session's own tools: claude-file (SendUserFile, limit unknown) or
 *                   claude-artifact (publish_files, 32 MiB a file, the preview only, NOT TESTED)
 *  github-artifact  the CI delivery job: the whole package from a private repository; from a public one only
 *                   manifest.json and qc-report.json (BLOCKED: public repository)
 *
 * A transport stages; it never delivers on its own word. What it prints is `staged for <transport>; retrieval not
 * verified`, never "available for download".
 */
import { githubArtifact } from './github-artifact.js';
import { local } from './local.js';
import { OUTBOX_TARGETS, outbox } from './outbox.js';
import type { DeliveryTransport, TransportId, TransportTarget } from './types.js';

export { isCi, isCloudContainer } from './local.js';
export { CLAUDE_ARTIFACT_MAX_BYTES, OUTBOX_TARGETS, insideDir } from './outbox.js';
export { PUBLIC_ARTIFACT_FILES, repositoryIsPrivate } from './github-artifact.js';
export type * from './types.js';

export const TRANSPORTS: Readonly<Record<TransportId, DeliveryTransport>> = { local, outbox, 'github-artifact': githubArtifact };

export const TRANSPORT_IDS = Object.keys(TRANSPORTS) as TransportId[];

/** The transport named `id` (`--transport=<id>`), or an error listing the transports. */
export function transportOf(id: string): DeliveryTransport {
  const t = (TRANSPORTS as Record<string, DeliveryTransport | undefined>)[id];
  if (!t || !Object.hasOwn(TRANSPORTS, id)) throw new Error(`unknown transport ${JSON.stringify(id)} (${TRANSPORT_IDS.join(', ')})`);
  return t;
}

/** The outbox target named `s` (`--target=<s>`), or an error listing the targets. */
export function targetOf(s: string): TransportTarget {
  if (!(OUTBOX_TARGETS as readonly string[]).includes(s)) throw new Error(`unknown target ${JSON.stringify(s)} (${OUTBOX_TARGETS.join(', ')}: targets of the outbox transport)`);
  return s as TransportTarget;
}

/** The line printed for a staged delivery: never "available for download". */
export const stagedLine = (transport: TransportId, target?: TransportTarget) => `staged for ${transport}${target ? `/${target}` : ''}; retrieval not verified`;
