/**
 * `fae approve <id> script|film`: a person's approval, bound to a content hash (docs/production/adr/ADR-035-production-lifecycle.md,
 * docs/production/adr/ADR-040-output-catalogue.md).
 *
 * Both run under the project's run lock, taken at once (no approval while a run is in progress, none of a retired
 * production), and write under the record lock. `approve film` approves a catalogue version: the one `--version=<n>`
 * names, else the newest final-quality version in review (with none in review, the approved version, which changes
 * nothing). The version must be in review, final quality, not blocked by QC, not sent back by a creative review,
 * validated, and its film on disk with the registered SHA-256. The version becomes approved, the version approved
 * before it superseded, and `approvals.film` in production.json stays the single slot that binds the approved film's
 * hash. A film with characters whose QC ran before the foot-contact check existed is refused like one from before the
 * production-readiness checks (a pinned production excepted). A production whose films were made before the catalogue (it has no versions) is approved as before: its last
 * film.
 */
import fs from 'node:fs';
import { compareSemVer } from '../../core/engine.js';
import { locomotionModeFor } from '../../core/locomotion-pin.js';
import { outDir, resolveRecordedPath } from '../../core/paths.js';
import type { ProductionSpec } from '../../core/schema.js';
import { validateSpec } from '../../engines/story/index.js';
import {
  approveVersion,
  checkedChange,
  filmOf,
  parseVersion,
  readCatalogue,
  outputRootOf,
  resolveStoredPath,
  versionOf,
  versionTag,
  type CatalogueEntry,
  type CatalogueFile,
} from '../../pipeline/catalogue.js';
import { tryDirLockSync } from '../../pipeline/dir-lock.js';
import { CommandNotAllowedError, assertCommandAllowed, assertVersionCommandAllowed, productionPhase } from '../../pipeline/lifecycle.js';
import { fileSha256, loadRecord, loadSpec, markInterruptedRuns, scriptHash, updateRecordsSync, type Approval, type ProductionRecord } from '../../pipeline/production.js';
import type { ParsedArgs } from '../args.js';
import { operator, opt, type CliCommand } from '../command.js';

/**
 * Run `run` while this process holds production `id`'s run lock, taken once, at once, after the production's phase
 * (read under it) allowed `command`: so no run can start or be in progress meanwhile. `run` gets the record and the
 * catalogue as they read under the lock.
 */
function guarded<T>(id: string, command: 'approve script' | 'approve film', run: (record: ProductionRecord, catalogue: CatalogueFile | undefined) => T): T {
  const base = outDir(id).base;
  fs.mkdirSync(base, { recursive: true });
  const r = tryDirLockSync(
    base,
    () => {
      const record = loadRecord(id);
      markInterruptedRuns(record, undefined);
      const catalogue = readCatalogue(id);
      assertCommandAllowed(productionPhase(record, undefined, undefined, catalogue), command, id);
      return run(record, catalogue);
    },
    { role: 'cli' },
  );
  if (!r.taken) {
    // an unreadable lock (undefined; null on a branch that tells it from no lock) is a holder that cannot be checked
    const h = r.holder as { pid: number; host: string; since: string } | null | undefined;
    throw new CommandNotAllowedError(
      command,
      'in-production',
      `${id}: a run is in progress (${h ? `pid ${h.pid} on ${h.host}, since ${h.since}` : 'an unreadable run lock'}): wait for it to end, or cancel it (fae cancel ${id})`,
    );
  }
  return r.value;
}

const approval = (hash: string, o: { by: string; note?: string }): Approval => ({ hash, by: o.by, at: new Date().toISOString(), note: o.note });

/** Approve the script of production `id` as its spec is now (bound to scriptHash). A spec with validation errors is refused. */
export function approveScript(id: string, o: { by: string; note?: string }): Approval {
  const spec = loadSpec(id);
  const errors = validateSpec(spec).filter((i) => i.severity === 'error');
  if (errors.length) throw new Error(`cannot approve: ${errors.length} validation error(s)`);
  const hash = scriptHash(spec);
  return guarded(id, 'approve script', () =>
    updateRecordsSync(id, (rec) => {
      rec.approvals.script = approval(hash, o);
      return structuredClone(rec.approvals.script);
    }),
  );
}

export interface FilmApproval {
  /** the approved catalogue version (absent: a film made before the catalogue) */
  version?: number;
  sha256: string;
  /** the film, as a record names it */
  file: string;
  approval: Approval;
  /** the versions its approval superseded */
  superseded: number[];
  /** the version was approved already: nothing changed */
  already: boolean;
}

/** The QC engine version that brought the foot-contact check: the verdict of an earlier one says nothing about the feet. */
const FEET_JUDGED_SINCE = '2.6.0';

/** Refuse a film with characters that no foot-contact check judged. A production pinned to legacy locomotion is only warned about by that check. */
function assertFeetJudged(film: string, spec: ProductionSpec, qcVersion: string | undefined): void {
  if (locomotionModeFor(spec.id) === 'legacy' || !spec.shots.some((s) => s.characters.length > 0)) return;
  if (qcVersion && /^\d+\.\d+\.\d+$/.test(qcVersion) && compareSemVer(qcVersion, FEET_JUDGED_SINCE) >= 0) return;
  throw new Error(`${film} was judged by ${qcVersion ? `QC ${qcVersion}` : 'an unrecorded version of QC'}, before the foot-contact check (QC ${FEET_JUDGED_SINCE}): produce it again`);
}

/** The checks of a version's film that the catalogue and the record answer (the bytes on disk are checked by the caller). */
function assertApprovable(e: CatalogueEntry, record: ProductionRecord, spec: ProductionSpec): void {
  const v = versionTag(e.version);
  if (e.quality !== 'final') throw new Error(`${v} is a ${e.quality} render: only a final-quality film can be approved`);
  if (e.qc.status === 'fail') throw new Error(`${v} failed QC: it cannot be approved`);
  if (e.qc.production.state !== 'ready-for-review' && e.qc.production.state !== 'blocked') throw new Error(`${v} was produced before production-readiness checks existed: produce it again`);
  if (e.qc.production.state === 'blocked') throw new Error(`${v} is BLOCKED from production readiness: it cannot be approved:\n  ${e.qc.production.blockers.join('\n  ')}`);
  assertFeetJudged(v, spec, /^qc@(.+)$/.exec(e.qc.qcEngine)?.[1]);
  const film = filmOf(e);
  if (!film) throw new Error(`${v} has no film`);
  const review = [...(record.reviews ?? [])].reverse().find((r) => r.hash === film.sha256);
  if (review?.state === 'changes-requested') throw new Error(`the creative review of this film requested changes (${review.by}: ${review.note ?? 'no note'}): produce a new version first`);
  if (film.validation?.ok !== true) throw new Error(`${v} has no passing validation of its film${film.validation ? ` (failed: ${film.validation.failed.join(', ')})` : ''}: it cannot be approved`);
  // the bytes on disk are the registered film, in the output directory the version was registered in (as `fae catalogue
  // verify` looks for it), hashed outside the record lock: a film is large
  const file = resolveStoredPath(film.path, outputRootOf(e));
  if (!fs.existsSync(file)) throw new Error(`the film of ${v} is not present (${film.path}: pruned, or made in another container): it cannot be approved`);
  if (fileSha256(file) !== film.sha256) throw new Error(`the film of ${v} changed since it was registered (${film.path}): it cannot be approved (fae catalogue verify ${e.project})`);
}

/**
 * Approve the film of production `id` (see the module comment): catalogue version `version`, else the newest final in
 * review; without catalogue versions, the last film a run made. Returns what was approved.
 */
export function approveFilm(id: string, o: { by: string; note?: string; version?: number }): FilmApproval {
  const spec = loadSpec(id);
  return guarded(id, 'approve film', (record, catalogue) => {
    if (!catalogue?.entries.length) {
      if (o.version !== undefined) throw new Error(`${id} has no catalogue versions (a run registers the first; older films: fae catalogue backfill ${id})`);
      return approveLastFilm(spec, record, o);
    }
    const newest = (status: CatalogueEntry['status']) =>
      catalogue.entries.filter((e) => e.quality === 'final' && e.status === status).reduce<CatalogueEntry | undefined>((a, b) => (!a || b.version > a.version ? b : a), undefined);
    // by default the newest final in review; with none, the approved version (approving it again changes nothing)
    const target = o.version !== undefined ? versionOf(catalogue, o.version) : (newest('review') ?? newest('approved'));
    if (!target) {
      const listed = catalogue.entries.map((e) => `${versionTag(e.version)} ${e.quality} ${e.status}`).join(', ');
      if (o.version !== undefined) throw new CommandNotAllowedError('approve film', 'no version', `${id} has no version ${o.version} (versions: ${listed})`);
      throw new Error(`${id}: no final-quality version awaits approval (versions: ${listed}); name one with --version=<n>, or produce a final film`);
    }
    assertVersionCommandAllowed('approve film', target);
    const film = filmOf(target);
    if (!film) throw new Error(`${versionTag(target.version)} has no film`);
    // a version approved already keeps its approval: nothing is checked again, nothing changes
    if (target.status !== 'approved') assertApprovable(target, record, spec);
    const a = approval(film.sha256, o);
    return updateRecordsSync(id, (rec, cat) =>
      checkedChange(cat, () => {
        const now = versionOf(cat, target.version);
        // checked again as the catalogue reads under the record lock (a delivery receipt may have been recorded since)
        if (!now || filmOf(now)?.sha256 !== film.sha256) throw new Error(`${versionTag(target.version)} changed in the catalogue meanwhile: try again`);
        assertVersionCommandAllowed('approve film', now);
        const r = approveVersion(cat, target.version, a);
        const bound = r.already && r.entry.approval ? { ...r.entry.approval } : a;
        // the single slot of production.json binds the approved film (as before the catalogue)
        if (!r.already || rec.approvals.film?.hash !== film.sha256) rec.approvals.film = { hash: film.sha256, by: bound.by, at: bound.at, note: bound.note };
        return { version: target.version, sha256: film.sha256, file: film.path, approval: structuredClone(rec.approvals.film!), superseded: r.superseded, already: r.already };
      }),
    );
  });
}

/** The approval of a production without catalogue versions: its last film, with the checks it always had. */
function approveLastFilm(spec: ProductionSpec, rec: ProductionRecord, o: { by: string; note?: string }): FilmApproval {
  const last = [...rec.history].reverse().find((h) => h.output);
  if (!last?.output) throw new Error('no produced film to approve');
  if (last.qc === 'fail') throw new Error('the last film failed QC — it cannot be approved');
  if (last.quality !== 'final') throw new Error(`the last film is a ${last.quality} render — only a final-quality film can be approved`);
  if (!last.production) throw new Error('the last film was produced before production-readiness checks existed — produce it again');
  if (last.production.state === 'blocked') throw new Error(`the last film is BLOCKED from production readiness — it cannot be approved:\n  ${last.production.blockers.join('\n  ')}`);
  assertFeetJudged('the last film', spec, last.engine?.engines?.qc);
  const output = last.output;
  const review = [...(rec.reviews ?? [])].reverse().find((r) => r.hash === output.sha256);
  if (review?.state === 'changes-requested') throw new Error(`the creative review of this film requested changes (${review.by}: ${review.note ?? 'no note'}) — produce a new version first`);
  // the path relative to the output directory where the record has it (it does not depend on where the command runs)
  const file = output.path ? resolveStoredPath(output.path) : resolveRecordedPath(output.file);
  if (!fs.existsSync(file) || fileSha256(file) !== output.sha256) throw new Error(`film file missing or changed since QC: ${output.file}`);
  const a = approval(output.sha256, o);
  updateRecordsSync(spec.id, (r) => {
    r.approvals.film = a;
  });
  return { sha256: output.sha256, file: output.file, approval: a, superseded: [], already: false };
}

/** `--version=<n>` (7, v7 or v0007); written `--version 7` it is refused with the spelling to use. */
function versionOpt(args: ParsedArgs): number | undefined {
  if (args.flags.has('version')) throw new Error('--version takes a value: write --version=<n>');
  const v = opt(args, 'version');
  return v === undefined ? undefined : parseVersion(v);
}

export const command: CliCommand = {
  name: 'approve',
  section: 'Story',
  usage: `  approve <id> script|film [--version=<n>]              record a manual approval (bound to content hash); film: catalogue
                                                        version <n>, default the newest final in review`,
  async run(args) {
    const [id, what] = args.positional;
    if (!id) throw new Error('usage: approve <id> script|film [--version=<n>]');
    const by = { by: operator(), note: opt(args, 'note') };
    if (what === 'script') {
      const a = approveScript(id, by);
      console.log(`script approved (hash ${a.hash})`);
    } else if (what === 'film') {
      const r = approveFilm(id, { ...by, version: versionOpt(args) });
      const which = r.version !== undefined ? `version ${r.version}, ` : '';
      if (r.already) console.log(`film already approved: ${which}${r.file} (sha256 ${r.sha256.slice(0, 16)}…) by ${r.approval.by}, ${r.approval.at}`);
      else
        console.log(
          `film approved: ${which}${r.file} (sha256 ${r.sha256.slice(0, 16)}…) — ready to publish${r.superseded.length ? ` (supersedes the approval of ${r.superseded.map(versionTag).join(', ')})` : ''}`,
        );
    } else throw new Error('usage: approve <id> script|film [--version=<n>]');
  },
};
