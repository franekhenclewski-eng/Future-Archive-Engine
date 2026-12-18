/**
 * `fae deliver`: a delivery package of a production's film, staged for a transport, and the check of a package or of a
 * retrieved copy (src/pipeline/deliver.ts, src/pipeline/transports/, docs/production/adr/ADR-041-delivery-transports.md).
 *
 * With a catalogue that has versions (version directories), or with --version or --transport, the version path: the
 * package is built from the version directory into a new delivery/v<NNNN>-<time>-<6 hex>/ (or a matching package is
 * reused) and, with a transport, staged and recorded in the catalogue as `staged`; a production whose versions are all
 * superseded or QC-failed is refused (deliver is guarded by the version's status). A production without catalogue
 * versions (films made before the catalogue) gets batch 1's package of its last film. Nothing here says a film was
 * delivered: a staged delivery prints `staged for <transport>; retrieval not verified`, and only a receipt or a
 * person's confirmation (`fae catalogue receipt`, `fae catalogue confirm`) moves it on.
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
  const local = check.ok ? await recordLocalCheck(dir, manifest, check) : {};
  const recorded = local.recorded;
  if (local.problem) {
    // the package is not the one its delivery recorded: the check fails, and nothing is recorded
    check.problems.push(local.problem);
    check.ok = false;
  }
  if (json) out({ dir: withoutLocalPaths(dir), ...check, ...(recorded ? { recorded } : {}) });
  else {
    for (const p of check.problems) console.log(`  ✗ ${p}`);
    console.log(
      check.ok
        ? `✓ every file matches manifest.json and the media decode in full${check.framesDecoded !== undefined ? ` (${check.framesDecoded} video frames)` : ''}`
        : `✗ ${check.problems.length} problem(s): ${!check.manifestVerified ? 'the package does not match its manifest.json' : local.problem ? 'the package is not the one that was delivered' : 'a media file does not decode in full'}`,
    );
    if (recorded) console.log(`recorded: delivery ${recorded} of ${manifest.project} v${manifest.version} is automated (a program re-hashed and decoded it here)`);
  }
  process.exitCode = check.ok ? 0 : 1;
}

/**
 * After a clean check of a package in the output directory: when the catalogue has a `local` delivery of exactly this
 * package (still `staged` or `sent`), whose recorded manifest SHA-256 is the package's manifest.json now, and `local` is
 * a transport here, its automated check is recorded (`recorded`). A local delivery of this package that recorded another
 * manifest means the package changed after it was delivered: that is a `problem`, and nothing is recorded. A copy
 * elsewhere, another transport's delivery, or a cloud container records nothing (the check is printed only).
 */
async function recordLocalCheck(
  dir: string,
  manifest: { project?: string; version?: number },
  check: { manifestVerified: boolean; decodeOk: boolean; framesDecoded?: number },
): Promise<{ recorded?: string; problem?: string }> {
  if (!manifest.project || !Number.isSafeInteger(manifest.version)) return {};
  const { readCatalogue, recordReceipt, storedPath, versionOf } = await import('../../pipeline/catalogue.js');
  const { transportContext } = await import('../../pipeline/deliver.js');
  const { fileSha256 } = await import('../../pipeline/production.js');
  const { TRANSPORTS } = await import('../../pipeline/transports/index.js');
  if (!TRANSPORTS.local.available(transportContext()).ok) return {};
  let stored: string;
  let entry;
  try {
    stored = storedPath(dir);
    entry = versionOf(readCatalogue(manifest.project), manifest.version!);
  } catch {
    return {}; // not in this output directory, or not a production here
  }
  const mine = (entry?.deliveries ?? []).filter((x) => x.transport === 'local' && x.packageDir === stored);
  if (!mine.length) return {};
  const sha256 = fileSha256(path.join(dir, 'manifest.json'));
  const other = mine.filter((x) => x.manifestSha256 !== sha256);
  if (other.length)
    return {
      problem: `manifest.json has sha256 ${sha256.slice(0, 12)}…, not the ${other[0].manifestSha256.slice(0, 12)}… that delivery ${other[0].id} recorded: the package changed after it was delivered`,
    };
  const d = [...mine].reverse().find((x) => x.retrieval.state === 'staged' || x.retrieval.state === 'sent');
  if (!d) return {};
  await recordReceipt(manifest.project, manifest.version!, d.id, {
    state: 'automated',
    manifestVerified: check.manifestVerified,
    decodeOk: check.decodeOk,
    ...(check.framesDecoded !== undefined ? { framesDecoded: check.framesDecoded } : {}),
    evidence: 'fae deliver --verify: every file re-hashed against manifest.json, the media decoded in full',
    by: operator(),
  });
  return { recorded: d.id };
}

export const command: CliCommand = {
  name: 'deliver',
  section: 'Story',
  usage: `  deliver <id> [--version=<n>] [--json]                 package a catalogue version (default: the approved one, else the
                                                        newest in review) into a new delivery/v<NNNN>-… directory; a
                                                        production without catalogue versions: batch 1's package of
                                                        its last film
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
    const { deliver, deliverVersion } = await import('../../pipeline/deliver.js');
    const { parseVersion, readCatalogue, storedPath, versionDirOf } = await import('../../pipeline/catalogue.js');
    const { stagedLine, targetOf, transportOf } = await import('../../pipeline/transports/index.js');
    const versionText = valueOpt(args, 'version');
    const transportText = valueOpt(args, 'transport');
    const targetText = valueOpt(args, 'target');
    // a production with catalogue versions is delivered by version, also when none is deliverable (all superseded or
    // QC-failed: refused, never batch 1's package of that film); only one without (films made before the catalogue, or
    // backfilled entries, which have no version directory) gets batch 1's package of its last film
    const versioned = (readCatalogue(id)?.entries ?? []).some((e) => versionDirOf(e) !== undefined);
    const byVersion = versionText !== undefined || transportText !== undefined || targetText !== undefined || versioned;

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
    console.log(`manifest.json sha256 ${r.package.manifestSha256}`);
    // `local` delivers the package where it is, on this machine: the person opens this folder (printed, never recorded)
    if (r.staged?.transport === 'local') console.log(`folder: ${r.package.dir}`);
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
