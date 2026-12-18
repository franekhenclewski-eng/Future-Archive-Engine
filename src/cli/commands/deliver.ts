/**
 * `fae deliver`: a delivery package of a production's film, staged for a transport, and the check of a package or of a
 * retrieved copy (src/pipeline/deliver.ts, src/pipeline/transports/, docs/production/adr/ADR-041-delivery-transports.md).
 *
 * With a catalogue version to deliver (one in review or approved, with its version directory), or with --version or
 * --transport, the package is built from the version directory into a new delivery/v<NNNN>-<time>-<6 hex>/ (or a
 * matching package is reused) and, with a transport, staged and recorded in the catalogue as `staged`. A production
 * without catalogue versions gets batch 1's package of its last film. Nothing here says a film was delivered: a staged
 * delivery prints `staged for <transport>; retrieval not verified`, and only a receipt or a person's confirmation
 * (`fae catalogue receipt`, `fae catalogue confirm`) moves it on.
 *
 * --version, --transport and --target take their value after `=` (`--version=2`): the argument parser does not know
 * them, and a value after a space would be read as an argument.
 */
import path from 'node:path';
import { withoutLocalPaths } from '../../core/paths.js';
import type { ParsedArgs } from '../args.js';
import { flag, operator, opt, type CliCommand } from '../command.js';
import { valueOpt } from './catalogue.js';

const VALUE_NAMES = ['version', 'transport', 'target'] as const;

const out = (v: unknown) => console.log(JSON.stringify(v, null, 2));

/** `deliver --verify <dir>`: re-hash a package (any kind) against its manifest; a version package's media are also decoded. */
async function verify(args: ParsedArgs, json: boolean): Promise<void> {
  const { DELIVERY_PACKAGE_SCHEMA, retrievalCheck, verifyDelivery } = await import('../../pipeline/deliver.js');
  const given = opt(args, 'verify') || args.positional[0];
  if (!given) throw new Error('usage: deliver --verify <delivery dir>');
  const dir = path.resolve(given);
  const fs = await import('node:fs');
  let manifest: { schema?: string; project?: string; version?: number } = {};
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as typeof manifest;
  } catch {
    /* verifyDelivery reports the missing or unreadable manifest */
  }
  if (manifest.schema !== DELIVERY_PACKAGE_SCHEMA) {
    // batch 1's package (or no package): the re-hash only, as before
    const v = verifyDelivery(dir);
    if (json) out({ dir: withoutLocalPaths(dir), files: v.files, problems: v.problems });
    else {
      for (const p of v.problems) console.log(`  ${p.issue.toUpperCase()} ${p.path}: ${p.detail}`);
      console.log(v.problems.length ? `✗ ${v.problems.length} problem(s): the package does not match its manifest.json` : `✓ ${v.files} file(s) match manifest.json`);
    }
    process.exitCode = v.problems.length ? 1 : 0;
    return;
  }
  const check = await retrievalCheck(dir);
  const recorded = check.ok ? await recordLocalCheck(dir, manifest, check) : undefined;
  if (json) out({ dir: withoutLocalPaths(dir), ...check, ...(recorded ? { recorded } : {}) });
  else {
    for (const p of check.problems) console.log(`  ✗ ${p}`);
    console.log(
      check.ok
        ? `✓ every file matches manifest.json and the media decode in full${check.framesDecoded !== undefined ? ` (${check.framesDecoded} video frames)` : ''}`
        : `✗ ${check.problems.length} problem(s): ${!check.manifestVerified ? 'the package does not match its manifest.json' : 'a media file does not decode in full'}`,
    );
    if (recorded) console.log(`recorded: delivery ${recorded} of ${manifest.project} v${manifest.version} is automated (a program re-hashed and decoded it here)`);
  }
  process.exitCode = check.ok ? 0 : 1;
}

/**
 * After a clean check of a package in the output directory: when the catalogue has a `local` delivery of exactly this
 * package (still `staged` or `sent`) and `local` is a transport here, its automated check is recorded. A copy elsewhere,
 * another transport's delivery, or a cloud container records nothing (the check is printed only).
 */
async function recordLocalCheck(
  dir: string,
  manifest: { project?: string; version?: number },
  check: { manifestVerified: boolean; decodeOk: boolean; framesDecoded?: number },
): Promise<string | undefined> {
  if (!manifest.project || !Number.isSafeInteger(manifest.version)) return undefined;
  const { readCatalogue, recordReceipt, storedPath, versionOf } = await import('../../pipeline/catalogue.js');
  const { transportContext } = await import('../../pipeline/deliver.js');
  const { TRANSPORTS } = await import('../../pipeline/transports/index.js');
  if (!TRANSPORTS.local.available(transportContext()).ok) return undefined;
  let stored: string;
  let entry;
  try {
    stored = storedPath(dir);
    entry = versionOf(readCatalogue(manifest.project), manifest.version!);
  } catch {
    return undefined; // not in this output directory, or not a production here
  }
  const d = [...(entry?.deliveries ?? [])].reverse().find((x) => x.transport === 'local' && x.packageDir === stored && (x.retrieval.state === 'staged' || x.retrieval.state === 'sent'));
  if (!d) return undefined;
  await recordReceipt(manifest.project, manifest.version!, d.id, {
    state: 'automated',
    manifestVerified: check.manifestVerified,
    decodeOk: check.decodeOk,
    ...(check.framesDecoded !== undefined ? { framesDecoded: check.framesDecoded } : {}),
    evidence: 'fae deliver --verify: every file re-hashed against manifest.json, the media decoded in full',
    by: operator(),
  });
  return d.id;
}

export const command: CliCommand = {
  name: 'deliver',
  section: 'Story',
  usage: `  deliver <id> [--version=<n>] [--json]                 package a catalogue version (default: the approved one, else the
                                                        newest in review) into a new delivery/v<NNNN>-… directory; a
                                                        production without versions: batch 1's package of its last film
  deliver <id> --transport=<t> [--target=<x>]           and stage it, recorded as staged (local; outbox with
                                                        --target=claude-file|claude-artifact; github-artifact in CI)
  deliver --verify <dir> [--json]                       re-hash a package against its manifest.json and decode its media
                                                        (exit 1 on a changed, missing or extra file, or a bad decode)`,
  async run(args) {
    // before any argument is read: a value written after a space was taken for an argument
    for (const name of VALUE_NAMES) valueOpt(args, name);
    const json = flag(args, 'json');
    if (flag(args, 'verify')) return verify(args, json);

    const id = args.positional[0];
    if (!id) throw new Error('usage: deliver <id> [--version=<n>] [--transport=<t> [--target=<x>]]');
    const { deliver, deliverVersion, deliverableVersion } = await import('../../pipeline/deliver.js');
    const { parseVersion, readCatalogue, storedPath } = await import('../../pipeline/catalogue.js');
    const { stagedLine, targetOf, transportOf } = await import('../../pipeline/transports/index.js');
    const versionText = valueOpt(args, 'version');
    const transportText = valueOpt(args, 'transport');
    const targetText = valueOpt(args, 'target');
    const byVersion = versionText !== undefined || transportText !== undefined || targetText !== undefined || !!deliverableVersion(readCatalogue(id));

    if (!byVersion) {
      const r = deliver(id);
      if (json) return out({ dir: withoutLocalPaths(r.dir), files: r.files, limitations: r.limitations, kind: 'last-film' });
      console.log(`${path.relative(process.cwd(), r.dir)}/`);
      for (const f of r.files) console.log(`  ${f.path.padEnd(48)} ${String(f.bytes).padStart(10)}  ${f.sha256.slice(0, 12)}`);
      console.log(`\nlimitations (${r.limitations.length}):`);
      for (const l of r.limitations) console.log(`  - ${l}`);
      return;
    }

    const r = await deliverVersion(id, {
      ...(versionText !== undefined ? { version: parseVersion(versionText) } : {}),
      ...(transportText !== undefined ? { transport: transportOf(transportText) } : {}),
      ...(targetText !== undefined ? { target: targetOf(targetText) } : {}),
    });
    const pkg = storedPath(r.package.dir);
    if (json)
      return out({
        kind: 'version',
        project: r.project,
        version: r.version,
        quality: r.quality,
        status: r.status,
        package: { path: pkg, name: r.package.name, reused: r.package.reused, manifestSha256: r.package.manifestSha256, limitations: r.package.limitations },
        ...(r.staged
          ? {
              staged: {
                transport: r.staged.transport,
                ...(r.staged.target ? { target: r.staged.target } : {}),
                dir: storedPath(r.staged.dir),
                files: r.staged.files.map((f) => ({ name: f.name, path: storedPath(f.file), sha256: f.sha256, bytes: f.bytes })),
                refused: r.staged.refused,
                ...(r.staged.blocked ? { blocked: r.staged.blocked } : {}),
                line: stagedLine(r.staged.transport, r.staged.target),
              },
            }
          : {}),
        ...(r.delivery ? { delivery: r.delivery } : {}),
      });
    console.log(`${r.project} v${r.version} (${r.quality}, ${r.status}): package ${pkg}/ ${r.package.reused ? '(reused: same inputs, verified)' : '(new)'}`);
    for (const f of r.package.files) console.log(`  ${f.path.padEnd(48)} ${String(f.bytes).padStart(10)}  ${f.sha256.slice(0, 12)}`);
    console.log(`\nlimitations (${r.package.limitations.length}):`);
    for (const l of r.package.limitations) console.log(`  - ${l}`);
    if (!r.staged || !r.delivery) {
      console.log('\nnot staged (no --transport): nothing is recorded as a delivery');
      return;
    }
    console.log(`\n${stagedLine(r.staged.transport, r.staged.target)}`);
    console.log(`delivery ${r.delivery.id}: ${storedPath(r.staged.dir)}/`);
    for (const f of r.staged.files) console.log(`  ${f.name.padEnd(48)} ${String(f.bytes).padStart(10)}  ${f.sha256.slice(0, 12)}`);
    if (r.staged.blocked) console.log(`BLOCKED (${r.staged.blocked}): the film is not delivered by ${r.staged.transport}`);
    for (const x of r.staged.refused) console.log(`  refused ${x.name} (${x.bytes} B): ${x.reason}`);
    console.log('\nnext:');
    for (const n of r.staged.next) console.log(`  - ${n.replace('<id>', r.delivery.id)}`);
  },
};
