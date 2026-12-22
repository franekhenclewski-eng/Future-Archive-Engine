/**
 * `fae catalogue`: the registered output versions of the productions (src/pipeline/catalogue.ts,
 * docs/production/adr/ADR-040-output-catalogue.md): list and show them, verify their files, check a retrieved copy,
 * check the invariants of the catalogue files, make entries of the films recorded before the catalogue, and record
 * what happened to a delivery (a receipt from the sending side, a confirmation from the person who played it).
 *
 * `verify` and `backfill` read (and, for a protected production, write) under output/<id>/ and so take the project's
 * run lock at once: they are refused while a run is in progress. `receipt` and `confirm` only change the catalogue (the
 * record lock) and work during a run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { outDir, withoutLocalPaths } from '../../core/paths.js';
import {
  backfill,
  catalogueFile,
  checkCatalogue,
  confirmRetrieval,
  filmOf,
  listCatalogues,
  localCatalogue,
  parseVersion,
  pinned,
  readCatalogue,
  recordReceipt,
  verifyFile,
  verifyVersion,
  versionOf,
  versionTag,
  type CatalogueDelivery,
  type CatalogueEntry,
  type CatalogueFile,
  type CatalogueVerification,
} from '../../pipeline/catalogue.js';
import { withDirLock } from '../../pipeline/dir-lock.js';
import { loadSpec, narrationSummary } from '../../pipeline/production.js';
import type { ParsedArgs } from '../args.js';
import { flag, operator, opt, type CliCommand } from '../command.js';

const SUBCOMMANDS = ['list', 'show', 'verify', 'verify-file', 'check', 'backfill', 'receipt', 'confirm'] as const;
type Subcommand = (typeof SUBCOMMANDS)[number];

/**
 * The value of an option written `--name=value`. Written `--name value`, an option the argument parser does not know
 * to take a value becomes a flag and its value an argument: that is refused with the spelling to use.
 */
export function valueOpt(args: ParsedArgs, name: string): string | undefined {
  if (args.flags.has(name)) throw new Error(`--${name} takes a value: write --${name}=<value>`);
  const v = opt(args, name);
  if (v !== undefined && !v.trim()) throw new Error(`--${name} needs a value: --${name}=<value>`);
  return v;
}

/** The options of `fae catalogue` that take a value (each written `--name=value`). */
const VALUE_NAMES = ['decode', 'manifest', 'sha256', 'delivery', 'sent-sha256', 'evidence', 'state', 'url', 'artifact-id', 'workflow-run', 'expires', 'frames-decoded'] as const;

const SHA256 = /^[0-9a-f]{64}$/;
function sha256Opt(args: ParsedArgs, name: string): string | undefined {
  const v = valueOpt(args, name)?.trim().toLowerCase();
  if (v !== undefined && !SHA256.test(v)) throw new Error(`--${name} takes a SHA-256 (64 hex digits)`);
  return v;
}

function numberOpt(args: ParsedArgs, name: string): number | undefined {
  const v = valueOpt(args, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`--${name} takes a whole number`);
  return n;
}

/** Whether a holder of a run lock is described: on the integration branch an unreadable lock reads null. */
const holderText = (h: { pid: number; host: string; since: string } | null | undefined) => (h ? `pid ${h.pid} on ${h.host}, since ${h.since}` : 'an unreadable run lock');

/**
 * Run `run` while this process holds production `id`'s run lock, taken at once: with a run in progress (or a lock that
 * cannot be read) it fails naming the holder, as every writer under output/<id>/ does.
 */
export async function underRunLock<T>(id: string, what: string, run: () => Promise<T>): Promise<T> {
  const base = outDir(id).base;
  fs.mkdirSync(base, { recursive: true });
  return withDirLock(base, run, {
    role: 'cli',
    pollMs: 50,
    maxWaitMs: 5_000,
    onWait: (holder) => {
      throw new Error(`${id}: a run is in progress (${holderText(holder)}): ${what} waits for it to end (fae status ${id}), or cancel it (fae cancel ${id})`);
    },
  });
}

const mb = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`);
const presence = (e: CatalogueEntry) => {
  const n = e.outputs.filter((o) => o.present).length;
  return n === e.outputs.length ? 'present' : n === 0 ? 'not present' : `${n}/${e.outputs.length} present`;
};

/** One line of a version: `v0003 final   approved    2026-…  QC pass  12.3 MB  sha 1dd9a6dd36ab  present  pinned`. */
export function versionLine(e: CatalogueEntry): string {
  const film = filmOf(e);
  return [
    versionTag(e.version),
    e.quality.padEnd(7),
    e.status.padEnd(10),
    e.completedAt,
    `QC ${e.qc.status}`.padEnd(7),
    film ? `${mb(film.bytes).padStart(9)}  sha ${film.sha256.slice(0, 12)}` : 'no film',
    presence(e),
    ...(e.backfilled ? ['backfilled'] : []),
    ...(pinned(e) ? ['pinned'] : []),
    ...(e.deliveries.length ? [`${e.deliveries.length} deliver${e.deliveries.length === 1 ? 'y' : 'ies'}`] : []),
  ].join('  ');
}

const deliveryLine = (d: CatalogueDelivery) =>
  `  ${d.id}  ${d.transport}${d.target ? `/${d.target}` : ''}  ${d.files.length} file(s)  retrieval ${d.retrieval.state}${d.retrieval.by ? ` (${d.retrieval.by}${d.retrieval.at ? `, ${d.retrieval.at}` : ''})` : ''}`;

/** The lines `catalogue show <id> vN` prints of one version. */
export function versionDetail(e: CatalogueEntry): string[] {
  const lines = [
    `${e.id}  ${e.title} (ARCHIVE ${String(e.archiveNumber).padStart(3, '0')})`,
    `status:    ${e.status}${e.approval ? ` (approved by ${e.approval.by}, ${e.approval.at}${e.approval.note ? `: ${e.approval.note}` : ''})` : ''}${pinned(e) ? '  [pinned: never pruned]' : ''}`,
    `quality:   ${e.quality}   run ${e.runId}${e.resumeOf.length ? ` (resumed ${e.resumeOf.join(', ')})` : ''}${e.backfilled ? `   backfilled ${e.backfilled.at} from ${e.backfilled.from}` : ''}`,
    `made:      started ${e.createdAt}, validated ${e.completedAt}`,
    `QC:        ${e.qc.status}, ${e.qc.production.state}${e.qc.production.blockers.length ? ` (${e.qc.production.blockers.join('; ')})` : ''}`,
    `spec:      ${e.specHash}   script ${e.scriptApproved ? 'approved' : 'not approved'}   profile ${e.profile.version} ${e.profile.hash}`,
    `encoder:   ${e.encoder.video}${e.encoder.audio ? ` + ${e.encoder.audio}` : ' (no audio)'}, ${e.encoder.ffmpeg}`,
    `engine:    v${e.engine.engine} git ${e.engine.git}${e.engine.dirty ? ' (uncommitted changes)' : ''}`,
    `audio:     ${e.audio.present ? 'mix' : `none${e.audio.reason ? ` (${e.audio.reason})` : ''}`}${e.audio.integratedLufs !== undefined ? `, ${e.audio.integratedLufs} LUFS` : ''}   narration ${e.narration ? narrationSummary(e.narration) : 'none'}`,
    `shots:     ${e.shots.length ? e.shots.map((s) => `${s.id} ${s.backend}${s.fallback ? ` (fallback: ${s.fallback})` : ''}`).join(', ') : 'not recorded'}`,
    ...(e.downgrades.length ? [`downgrades: ${e.downgrades.map((d) => `${d.kind}${d.subject ? ` ${d.subject}` : ''}: ${d.requested} → ${d.used}`).join('; ')}`] : []),
    `outputs:   (${e.outputRoot ? `in ${e.outputRoot}; ` : ''}manifest sha ${e.manifestSha256 ? e.manifestSha256.slice(0, 12) : 'none'})`,
    ...e.outputs.map(
      (o) =>
        `  ${o.kind.padEnd(13)} ${o.path}  ${mb(o.bytes)}  sha ${o.sha256.slice(0, 12)}${o.width && o.height ? `  ${o.width}x${o.height}` : ''}${o.fps ? ` ${o.fps} fps` : ''}${o.durationSec !== undefined ? ` ${o.durationSec.toFixed(2)} s` : ''}${o.validation ? `  validation ${o.validation.ok ? 'ok' : `FAILED (${o.validation.failed.join(', ')})`}` : ''}${o.linked === false ? '  (a copy: no hard link)' : ''}${o.present ? '' : '  NOT PRESENT'}`,
    ),
    ...(e.missing ?? []).map((m) => `  ${m.kind.padEnd(13)} not made: ${m.reason}`),
    'history:',
    ...e.statusHistory.map((h) => `  ${h.at}  ${h.from ?? '(new)'} → ${h.to}${h.by ? `  by ${h.by}` : ''}  ${h.reason}`),
    `deliveries: ${e.deliveries.length || 'none'}`,
    ...e.deliveries.map(deliveryLine),
  ];
  return lines;
}

/** The lines `catalogue verify` prints. */
export function verificationLines(r: CatalogueVerification): string[] {
  const lines: string[] = [];
  for (const v of r.versions) {
    const bad = v.failures.length;
    const missing = v.outputs.filter((o) => o.status === 'missing').length;
    lines.push(
      `${bad ? '✗' : '✓'} ${versionTag(v.version)} ${v.quality} (${v.status}): ${v.outputs.filter((o) => o.status === 'ok').length}/${v.outputs.length} file(s) match${missing ? `, ${missing} not present` : ''}${
        v.validations.length ? `; validated: ${v.validations.map((x) => `${x.kind} ${x.ok ? 'ok' : 'FAILED'}`).join(', ')}` : ''
      }${v.manifest ? `; manifest ${v.manifest.problems.length || !v.manifest.sha256Match ? 'DIFFERS' : 'ok'}` : ''}${v.root ? ` (in ${v.root}, where it was registered)` : ''}`,
    );
    for (const f of v.failures) lines.push(`    ${f}`);
  }
  for (const c of r.presentChanged) lines.push(`  recorded: ${c.path} is ${c.present ? 'present again' : 'not present'}`);
  for (const o of r.orphans) lines.push(`  ORPHAN outputs/${o.name}: ${o.reason} (reported, never adopted)`);
  for (const m of r.recordMismatches) lines.push(`  RECORD ${m}`);
  for (const p of r.invariants) lines.push(`  INVARIANT ${p}`);
  lines.push(r.ok ? `✓ ${r.project}: ${r.versions.length} version(s) verified` : `✗ ${r.project}: verification failed (hashes are never rewritten: restore the files, or produce a new version)`);
  return lines;
}

/** Check the catalogue of `id`, or of every production: the problems by production (none: every invariant holds). */
export function checkCatalogues(id?: string): Array<{ id: string; problems: string[] }> {
  if (id !== undefined) {
    // a catalogue that cannot be read is a problem of it, as for every production at once (listCatalogues)
    try {
      const cat = readCatalogue(id);
      return [{ id, problems: cat ? checkCatalogue(cat) : [] }];
    } catch (e) {
      return [{ id, problems: [withoutLocalPaths((e as Error).message)] }];
    }
  }
  return listCatalogues()
    .filter((c) => c.catalogue || c.error)
    .map((c) => ({ id: c.id, problems: c.error ? [c.error] : checkCatalogue(c.catalogue!) }));
}

const out = (value: unknown) => console.log(JSON.stringify(value, null, 2));

const USAGE = `usage: catalogue [list] [--json]
       catalogue show <id> [v<n>] [--json]
       catalogue verify <id> [v<n>] [--decode=strict|qc|none] [--json]
       catalogue verify-file <file> [--manifest=<manifest.json> | --sha256=<sha>] [--json]
       catalogue check [<id>]
       catalogue backfill <id> [--dry-run]
       catalogue receipt <id> v<n> --delivery=<delivery id> --sent-sha256=<sha> [--evidence="…"]
                 [--state=sent|automated|failed] [--note "…"] [--url=…] [--artifact-id=N] [--workflow-run=N] [--expires=<ISO time>]
                 [--manifest-verified] [--decode-ok] [--frames-decoded=N]
       catalogue confirm <id> v<n> --delivery=<delivery id> --note "what the person saw" [--by <who>] [--sha256=<their copy's>]`;

function list(args: ParsedArgs): void {
  const all = listCatalogues();
  if (flag(args, 'json'))
    return out(
      all.map((c) => ({
        id: c.id,
        local: c.local,
        ...(c.error ? { error: c.error } : {}),
        nextVersion: c.catalogue?.nextVersion ?? null,
        versions: (c.catalogue?.entries ?? []).map((e) => ({
          version: e.version,
          quality: e.quality,
          status: e.status,
          completedAt: e.completedAt,
          qc: e.qc.status,
          sha256: filmOf(e)?.sha256 ?? null,
          present: e.outputs.every((o) => o.present),
          pinned: pinned(e),
          deliveries: e.deliveries.length,
        })),
      })),
    );
  const withVersions = all.filter((c) => c.catalogue?.entries.length);
  for (const c of all.filter((x) => x.error)) console.log(`${c.id}: ${c.error}`);
  for (const c of withVersions) {
    console.log(`${c.id}${c.local ? '  (local catalogue: a protected production commits only its approved finals)' : ''}`);
    for (const e of c.catalogue!.entries) console.log(`  ${versionLine(e)}`);
  }
  const none = all.length - withVersions.length - all.filter((x) => x.error).length;
  console.log(`${withVersions.length} production(s) with registered versions${none ? `, ${none} without (a run registers the first; older films: fae catalogue backfill <id>)` : ''}`);
}

function requireCatalogue(id: string): CatalogueFile {
  const cat = readCatalogue(id);
  if (!cat) throw new Error(`${id} has no catalogue (a run registers its first version; older films: fae catalogue backfill ${id})`);
  return cat;
}

function deliveryTarget(args: ParsedArgs): { id: string; version: number; delivery: string } {
  const [, id, v] = args.positional;
  const delivery = valueOpt(args, 'delivery');
  if (!id || !v || !delivery) throw new Error(USAGE);
  return { id, version: parseVersion(v), delivery };
}

export const command: CliCommand = {
  name: 'catalogue',
  section: 'Production',
  usage: `  catalogue [list] [--json]                             the registered versions of every production
  catalogue show <id> [v<n>] [--json]                   a production's versions, or one with its outputs and history
  catalogue verify <id> [v<n>]                          re-hash and validate the version files (exit 1 on a changed,
                                                        writable or invalid file; hashes are never rewritten)
  catalogue verify-file <file> [--manifest=<json>]      check a retrieved copy against its manifest.json or --sha256=<sha>
  catalogue check [<id>]                                the invariants of the catalogue files (exit 1 on a problem)
  catalogue backfill <id> [--dry-run]                   entries for the films production.json recorded before the catalogue
  catalogue receipt <id> v<n> --delivery=<d> --sent-sha256=<sha> [--evidence="…"]   record that a delivery was sent
  catalogue confirm <id> v<n> --delivery=<d> --note "…" record that a person retrieved and played a delivery`,
  async run(args) {
    const sub = (args.positional[0] ?? 'list') as Subcommand;
    if (!SUBCOMMANDS.includes(sub)) throw new Error(`unknown catalogue command "${sub}"\n${USAGE}`);
    // before any argument is read: a value written after a space was taken for an argument
    for (const name of VALUE_NAMES) valueOpt(args, name);
    const json = flag(args, 'json');
    if (sub === 'list') return list(args);

    if (sub === 'show') {
      const id = args.positional[1];
      if (!id) throw new Error(USAGE);
      const cat = requireCatalogue(id);
      if (args.positional[2] !== undefined) {
        const e = versionOf(cat, parseVersion(args.positional[2]));
        if (!e) throw new Error(`${id} has no version ${args.positional[2]} (versions: ${cat.entries.map((x) => x.version).join(', ') || 'none'})`);
        if (json) return out(e);
        for (const line of versionDetail(e)) console.log(line);
        return;
      }
      if (json) return out(cat);
      console.log(`${id}: ${cat.entries.length} version(s), next v${cat.nextVersion}${localCatalogue(id) ? ' (local catalogue: only its approved finals are committed)' : ''}`);
      for (const e of cat.entries) console.log(`  ${versionLine(e)}`);
      return;
    }

    if (sub === 'verify') {
      const id = args.positional[1];
      if (!id) throw new Error(USAGE);
      requireCatalogue(id);
      const version = args.positional[2] === undefined ? undefined : parseVersion(args.positional[2]);
      const decode = valueOpt(args, 'decode') ?? 'strict';
      if (decode !== 'strict' && decode !== 'qc' && decode !== 'none') throw new Error('--decode takes strict, qc or none');
      const r = await underRunLock(id, 'catalogue verify', () => verifyVersion(id, version, { decode }));
      if (json) out(r);
      else for (const line of verificationLines(r)) console.log(line);
      process.exitCode = r.ok ? 0 : 1;
      return;
    }

    if (sub === 'verify-file') {
      const file = args.positional[1];
      if (!file) throw new Error(USAGE);
      const manifest = valueOpt(args, 'manifest');
      const sha256 = sha256Opt(args, 'sha256');
      if (!fs.existsSync(file)) throw new Error(`${withoutLocalPaths(path.resolve(file))}: no such file`);
      const r = await verifyFile(path.resolve(file), { ...(manifest ? { manifest: path.resolve(manifest) } : {}), ...(sha256 ? { sha256 } : {}) });
      if (json) out(r);
      else {
        console.log(`${r.file}: ${mb(r.bytes)}, sha256 ${r.sha256}`);
        console.log(
          r.expected
            ? r.sha256Match
              ? `  ✓ matches the ${manifest ? 'manifest' : 'given SHA-256'}`
              : `  ✗ expected sha256 ${r.expected.sha256}${r.expected.bytes !== undefined ? ` (${r.expected.bytes} B)` : ''}`
            : '  (no manifest or SHA-256 given: only its encoding is checked)',
        );
        console.log(r.validation.ok ? `  ✓ ${r.preset}: every stream decodes (${r.validation.checks.filter((c) => c.status === 'pass').length} checks)` : `  ✗ ${r.preset}: ${r.problems}`);
        console.log(r.ok ? '✓ the copy is intact' : '✗ the copy is not the delivered file, or does not play');
      }
      process.exitCode = r.ok ? 0 : 1;
      return;
    }

    if (sub === 'check') {
      const results = checkCatalogues(args.positional[1]);
      const bad = results.filter((r) => r.problems.length);
      for (const r of bad) for (const p of r.problems) console.log(`✗ ${r.id}: ${p}`);
      console.log(
        bad.length
          ? `✗ ${bad.length} catalogue(s) with problems (two machines that registered the same version: renumber one by hand, ADR-040)`
          : `✓ ${results.length} catalogue(s): every invariant holds`,
      );
      process.exitCode = bad.length ? 1 : 0;
      return;
    }

    if (sub === 'backfill') {
      const id = args.positional[1];
      if (!id) throw new Error(USAGE);
      loadSpec(id);
      const dryRun = flag(args, 'dry-run');
      const r = dryRun ? await backfill(id, { dryRun: true, by: operator() }) : await underRunLock(id, 'catalogue backfill', () => backfill(id, { by: operator() }));
      if (json) return out(r);
      for (const e of r.entries) console.log(`  ${versionLine(e)}`);
      for (const s of r.skipped) console.log(`  skipped ${s}`);
      console.log(
        r.entries.length
          ? dryRun
            ? `${r.entries.length} version(s) would be added to ${path.basename(catalogueFile(id))} (dry run: nothing written)`
            : `${r.entries.length} version(s) added to ${path.basename(catalogueFile(id))}`
          : 'nothing to backfill',
      );
      return;
    }

    if (sub === 'receipt') {
      const t = deliveryTarget(args);
      const state = valueOpt(args, 'state') ?? 'sent';
      if (state !== 'sent' && state !== 'automated' && state !== 'failed') throw new Error('--state takes sent, automated or failed');
      const artifactId = numberOpt(args, 'artifact-id');
      const workflowRunId = numberOpt(args, 'workflow-run');
      const url = valueOpt(args, 'url');
      const framesDecoded = numberOpt(args, 'frames-decoded');
      const expiresAt = valueOpt(args, 'expires');
      if (expiresAt !== undefined && Number.isNaN(Date.parse(expiresAt))) throw new Error('--expires takes a time (ISO 8601)');
      const d = await recordReceipt(t.id, t.version, t.delivery, {
        state,
        sentSha256: sha256Opt(args, 'sent-sha256'),
        evidence: valueOpt(args, 'evidence'),
        note: opt(args, 'note'),
        by: operator(),
        ...(flag(args, 'manifest-verified') ? { manifestVerified: true } : {}),
        ...(flag(args, 'decode-ok') ? { decodeOk: true } : {}),
        ...(framesDecoded !== undefined ? { framesDecoded } : {}),
        ...(artifactId !== undefined || workflowRunId !== undefined || url
          ? { location: { ...(artifactId !== undefined ? { artifactId } : {}), ...(workflowRunId !== undefined ? { workflowRunId } : {}), ...(url ? { url } : {}) } }
          : {}),
        ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
      });
      if (json) return out(d);
      console.log(
        `${t.id} ${versionTag(t.version)}: delivery ${d.id} is ${d.retrieval.state}${d.retrieval.state === 'sent' ? ' (sent is not retrieved: a person confirms with fae catalogue confirm)' : ''}`,
      );
      return;
    }

    // confirm
    const t = deliveryTarget(args);
    const note = opt(args, 'note');
    if (!note) throw new Error('a confirmation states what the person saw, in their words: --note "…"');
    const d = await confirmRetrieval(t.id, t.version, t.delivery, { by: opt(args, 'by') ?? operator(), note, sha256: sha256Opt(args, 'sha256') });
    if (json) out(d);
    else
      console.log(
        `${t.id} ${versionTag(t.version)}: delivery ${d.id} is ${d.retrieval.state} (${d.retrieval.by}${d.retrieval.sha256Match !== undefined ? `, their copy ${d.retrieval.sha256Match ? 'matches' : 'DOES NOT match'}` : ''})`,
      );
    process.exitCode = d.retrieval.state === 'failed' ? 1 : 0;
  },
};
