/**
 * Delivery packages: everything a reviewer or a publisher needs about one produced film, in one folder with a
 * checksummed manifest (docs/production/adr/ADR-041-delivery-transports.md).
 *
 *  film and captions (.srt) · qc-report.json / qc-report.md (naming the film as the package does: writePackagedQcReport)
 *  · contact sheet, thumbnail, waveform · audio-report.md ·
 *  project.json + script.md (the spec as it is now, with its hash) · config snapshot (series.json, engines.json) ·
 *  timing.json (when it belongs to the film's run) · states.json (the four states) · README.md (summary and
 *  limitations) · manifest.json (sha256 of every file, engine versions, run).
 *
 * Two kinds:
 *  - **from a catalogue version** (deliverVersion, `fae deliver <id> [--version=<n>]`): output/<id>/delivery/
 *    v<NNNN>-<time>-<6 hex>/, built from the version directory (output/<id>/outputs/v<NNNN>-<quality>/: its film, preview
 *    and poster, QC and run reports and its manifest as version-manifest.json), with a manifest of schema
 *    `fae.delivery/1`. A package is never removed or rewritten: an existing package of the version is reused only when
 *    it still matches its manifest and was built from the same inputs; otherwise a new directory is made. A transport
 *    (src/pipeline/transports/) then stages it and the catalogue records the delivery (`staged`);
 *  - **of the last film** (deliver, for a production without catalogue versions): output/<id>/delivery/<quality>-<runId>/,
 *    batch 1's package, never recorded as a delivery.
 *
 * Both take the project's run lock at once (refused while a run is in progress). Neither approves anything or claims
 * more than the record says; a package is not a delivery until a transport stages it, and not retrieved until the
 * catalogue records a retrieval. `fae deliver --verify <dir>` (verifyDelivery) re-hashes a package against its manifest;
 * retrievalCheck adds a full decode of its media.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashOf } from '../core/canonical.js';
import { paths, outDir, projectDir, replacePath, resolveRecordedPath, withoutLocalPaths } from '../core/paths.js';
import type { ProductionSpec } from '../core/schema.js';
import { renderScript } from '../engines/story/index.js';
import {
  filmOf,
  outputRootOf,
  readCatalogue,
  recordDelivery,
  resolveStoredPath,
  storedPath,
  verifyFile,
  versionDirOf,
  versionOf,
  versionTag,
  type CatalogueDelivery,
  type CatalogueEntry,
  type CatalogueFile,
} from './catalogue.js';
import { tryDirLockSync, withDirLock, type DirLockOwner } from './dir-lock.js';
import { CommandNotAllowedError, assertCommandAllowed, assertVersionCommandAllowed, productionPhase } from './lifecycle.js';
import {
  fileSha256,
  filmStates,
  loadRecord,
  loadSpec,
  markInterruptedRuns,
  narrationSummary,
  scriptHash,
  tempTag,
  whyNoNarration,
  type FilmStates,
  type HistoryEntry,
  type ProductionRecord,
} from './production.js';
import type { DeliveryTransport, RetrievalCheck, StagedDelivery, TransportContext, TransportTarget } from './transports/types.js';

interface QcCheck {
  id: string;
  title: string;
  status: string;
  detail: string;
  blocksProduction?: boolean;
}

const AUDIO_CHECKS = ['loudness', 'narration', 'intelligibility', 'narration-lines', 'caption-sync', 'av-structural', 'av-measured', 'audio-dead-air', 'av-container'];
const DELIVERY_QUALITIES = new Set(['draft', 'preview', 'high', 'final']);

export function deliveryDirectoryName(quality: string, runId: string): string {
  if (!DELIVERY_QUALITIES.has(quality)) throw new Error(`invalid delivery quality: ${quality}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(runId)) throw new Error(`invalid delivery runId: ${runId}`);
  return `${quality}-${runId}`;
}

export interface DeliveryResult {
  dir: string;
  files: Array<{ path: string; sha256: string; bytes: number }>;
  limitations: string[];
}

/**
 * Put a file into the package. A package must never change after delivery, so it gets its own copy of each file: the
 * next run rewrites qc/* (writeReport with fs.writeFileSync, makePreviews with `ffmpeg -update 1`) and
 * final/<id>[.<q>].srt (fs.copyFileSync) in place, on the same inode, and a hard link would carry those bytes into
 * this package. Only the film may be hard-linked (`link`): its one writer, composeFilm, renames a new `.partial.mp4`
 * over it, so final/ gets a new inode and the package keeps the delivered one. The old file is removed first: a copy
 * onto a hard link that an older delivery left would write through to its source (or, onto the same inode, be skipped).
 */
function place(src: string, dst: string, link = false) {
  fs.rmSync(dst, { force: true });
  if (link)
    try {
      fs.linkSync(src, dst);
      return;
    } catch {
      // another filesystem (or no hard links): copy
    }
  fs.copyFileSync(src, dst);
}

/**
 * Write the QC directory's report (report.json, report.md) into a package directory beside its film (a catalogue
 * version, whose package links it; batch 1's package of the last film) as qc-report.json and qc-report.md, as the package
 * holds them: the film named by its file name there (`film`) where the whole path is the film's (replacePath: not
 * `<film>.partial`), each preview by its file name (they lie beside it), and no local directory left in any other text
 * of the report (a check's detail, a path in a check's data such as the continuity resolution file, a key of its data)
 * or in the Markdown (withoutLocalPaths). The QC directory keeps its report as QC wrote it:
 * the run, and the delivery of the last film, read the film it names. A file already at the destination is removed
 * first (as `place` does). Returns the names written; none without a report.json.
 */
export function writePackagedQcReport(qcDir: string, dir: string, film: string): string[] {
  const jsonFile = path.join(qcDir, 'report.json');
  if (!fs.existsSync(jsonFile)) return [];
  const report = JSON.parse(fs.readFileSync(jsonFile, 'utf8')) as { file?: unknown; previews?: unknown };
  const local = typeof report.file === 'string' && report.file ? report.file : undefined;
  // the film as the report names it (recordedPath), and by its local path, as a check's text may
  const relocated = (text: string) => withoutLocalPaths(local ? replacePath(replacePath(text, resolveRecordedPath(local), film), local, film) : text);
  /** every string of a parsed JSON value relocated, an object's keys too (a check's data may be keyed by a file) */
  const relocatedAll = (v: unknown): unknown =>
    typeof v === 'string'
      ? relocated(v)
      : Array.isArray(v)
        ? v.map(relocatedAll)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [relocated(k), relocatedAll(x)]))
          : v;
  const packaged = {
    ...(relocatedAll(report) as object),
    ...(local !== undefined ? { file: film } : {}),
    ...(report.previews && typeof report.previews === 'object'
      ? { previews: Object.fromEntries(Object.entries(report.previews).map(([k, v]) => [k, typeof v === 'string' ? path.basename(v) : v])) }
      : {}),
  };
  const files: Array<[string, string]> = [['qc-report.json', JSON.stringify(packaged, null, 2)]];
  const md = path.join(qcDir, 'report.md');
  if (fs.existsSync(md)) files.push(['qc-report.md', relocated(fs.readFileSync(md, 'utf8'))]);
  for (const [name, text] of files) {
    fs.rmSync(path.join(dir, name), { force: true });
    fs.writeFileSync(path.join(dir, name), text, { flag: 'wx' });
  }
  return files.map(([name]) => name);
}

export interface DeliveryProblem {
  path: string;
  issue: 'missing' | 'changed' | 'extra' | 'invalid-path';
  detail: string;
}

/**
 * Re-hash a delivery package against its manifest.json (`fae deliver --verify <dir>`): every listed file must be a
 * regular file in the package with the recorded bytes and sha256, and the folder must hold nothing else. Throws when
 * there is no readable manifest.
 */
export function verifyDelivery(dir: string): { dir: string; files: number; problems: DeliveryProblem[] } {
  const mf = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mf)) throw new Error(`not a delivery package: ${mf} not found`);
  const manifest = JSON.parse(fs.readFileSync(mf, 'utf8')) as { files?: Array<{ path: string; sha256: string; bytes: number }> };
  if (!Array.isArray(manifest.files)) throw new Error(`${mf}: no "files" list`);
  const problems: DeliveryProblem[] = [];
  const listed = new Set<string>();
  for (const f of manifest.files) {
    // deliver writes a flat folder: a listed path must be a plain file name inside it
    if (typeof f?.path !== 'string' || !f.path || f.path !== path.basename(f.path) || ['.', '..', 'manifest.json'].includes(f.path)) {
      problems.push({ path: String(f?.path), issue: 'invalid-path', detail: 'not a file name inside the package' });
      continue;
    }
    listed.add(f.path);
    const file = path.join(dir, f.path);
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st?.isFile()) {
      problems.push({ path: f.path, issue: 'missing', detail: st ? 'listed in manifest.json, but not a regular file in the package' : 'listed in manifest.json, not in the package' });
      continue;
    }
    const sha256 = fileSha256(file);
    if (sha256 !== f.sha256 || st.size !== f.bytes)
      problems.push({ path: f.path, issue: 'changed', detail: `now sha256 ${sha256.slice(0, 12)} ${st.size} B, manifest ${String(f.sha256).slice(0, 12)} ${f.bytes} B` });
  }
  for (const name of fs.readdirSync(dir).sort()) if (name !== 'manifest.json' && !listed.has(name)) problems.push({ path: name, issue: 'extra', detail: 'in the package, not in manifest.json' });
  return { dir, files: manifest.files.length, problems };
}

export function limitationsOf(entry: HistoryEntry, checks: QcCheck[], states: ReturnType<typeof filmStates>, specMatches: boolean | null): string[] {
  const out: string[] = [];
  if (entry.quality !== 'final') out.push(`${entry.quality} quality: not the final render (lower resolution and/or reduced lighting effects).`);
  if (entry.scriptApproved === false) out.push('UNAPPROVED: the script was not approved when this film was made.');
  if (states.scriptApproved !== 'approved') out.push(`The script is ${states.scriptApproved} for the current spec.`);
  if (specMatches === false) out.push('The spec has changed since this film was made: the film does not show the current spec.');
  if (specMatches === null) out.push('Cannot verify that the film shows the current spec: this older run did not record its spec hash.');
  // a film with no narration made no voice: it is said so, never called a scratch voice (QC's narration check blocks it)
  const noNarration = entry.narration && whyNoNarration(entry.narration);
  if (noNarration) out.push(`The film has no narration: ${noNarration}.`);
  else if (entry.narration && !entry.narration.production)
    out.push(`Narration provider "${entry.narration.provider}" is not production narration${entry.narration.override ? ' (explicit override)' : ''}; scratch voices are never narration-ready.`);
  for (const c of checks.filter((c) => c.status === 'fail')) out.push(`QC FAIL ${c.id}: ${c.detail}`);
  for (const c of checks.filter((c) => c.status === 'warn')) out.push(`QC WARN ${c.id}${c.blocksProduction ? ' (blocks production)' : ''}: ${c.detail}`);
  if (states.creative.state !== 'accepted') out.push(`Creative review: ${states.creative.state}.`);
  if (states.approval.state !== 'approved') out.push('Final approval: not approved. Only the user approves a film.');
  return out;
}

/** The audio report of a package: the cue sheet's layers (`cuesFile`; undefined: a version keeps none) and the audio checks. */
export function audioReport(checks: QcCheck[], cuesFile: string | undefined): string {
  const lines = ['# Audio report', ''];
  if (cuesFile === undefined) lines.push('(a catalogue version keeps no cue sheet: the audio checks below are its own)', '');
  else if (fs.existsSync(cuesFile)) {
    const cues = JSON.parse(fs.readFileSync(cuesFile, 'utf8')) as { cues?: Array<{ kind: string; id?: string }> } | Array<{ kind: string; id?: string }>;
    const list = Array.isArray(cues) ? cues : (cues.cues ?? []);
    const by = new Map<string, Set<string>>();
    const n = new Map<string, number>();
    for (const c of list) {
      n.set(c.kind, (n.get(c.kind) ?? 0) + 1);
      if (c.id) by.set(c.kind, (by.get(c.kind) ?? new Set()).add(c.id));
    }
    lines.push('| layer | cues | distinct sounds |', '|---|---|---|');
    for (const [k, v] of n) lines.push(`| ${k} | ${v} | ${[...(by.get(k) ?? [])].join(', ')} |`);
    lines.push('');
  } else lines.push('(cue sheet not found)', '');
  lines.push('| check | status | detail |', '|---|---|---|');
  for (const c of checks.filter((c) => AUDIO_CHECKS.includes(c.id))) lines.push(`| ${c.id} | ${c.status.toUpperCase()} | ${c.detail.replace(/\|/g, '/').replace(/\n/g, ' ')} |`);
  return lines.join('\n') + '\n';
}

/** Who holds a run lock, in words (an unreadable lock reads undefined or null). */
const holderText = (h: DirLockOwner | null | undefined) => (h ? `pid ${h.pid} on ${h.host}, since ${h.since}` : 'an unreadable run lock');

const inProgress = (id: string, h: DirLockOwner | null | undefined) =>
  new CommandNotAllowedError('deliver', 'in-production', `${id}: a run is in progress (${holderText(h)}): wait for it to end, or cancel it (fae cancel ${id})`);

/**
 * production `id`'s output directory, made if missing, once the id is known to be a plain name (projectDir throws for
 * any other): outDir does not check it, and an id such as `../x` would make a directory outside the output directory
 */
function outputBaseOf(id: string): string {
  projectDir(id);
  return outDir(id).base;
}

/** Run `run` holding production `id`'s run lock, taken at once: with a run in progress it fails, naming the holder. */
function underRunLockSync<T>(id: string, run: () => T): T {
  const base = outputBaseOf(id);
  fs.mkdirSync(base, { recursive: true });
  const r = tryDirLockSync(base, run, { role: 'cli' });
  if (!r.taken) throw inProgress(id, r.holder);
  return r.value;
}

/** underRunLockSync for asynchronous work (a transport stages files, the catalogue records the delivery). */
async function underRunLock<T>(id: string, run: () => Promise<T>): Promise<T> {
  const base = outputBaseOf(id);
  fs.mkdirSync(base, { recursive: true });
  return withDirLock(base, run, {
    role: 'cli',
    pollMs: 50,
    maxWaitMs: 5_000,
    onWait: (holder) => {
      throw inProgress(id, holder);
    },
  });
}

/**
 * Package the last film a run made (batch 1's package, output/<id>/delivery/<quality>-<runId>/): for a production
 * without catalogue versions (films made before the catalogue). It is never recorded as a delivery; re-delivering the
 * same run rewrites its folder, as batch 1 did. Holds the project's run lock, taken at once.
 */
export function deliver(projectId: string): DeliveryResult {
  return underRunLockSync(projectId, () => deliverLastFilm(projectId));
}

function deliverLastFilm(projectId: string): DeliveryResult {
  const rec = loadRecord(projectId);
  const entry = [...rec.history].reverse().find((h) => h.output);
  if (!entry?.output) throw new Error(`${projectId}: no produced film in the history`);
  const film = resolveRecordedPath(entry.output.file);
  if (!fs.existsSync(film)) throw new Error(`film not on disk: ${entry.output.file} (output/ does not survive the container — re-run produce)`);
  if (fileSha256(film) !== entry.output.sha256) throw new Error(`film on disk differs from the recorded one: ${entry.output.file}`);
  const o = outDir(projectId);
  const qcJson = path.join(o.qc, 'report.json');
  if (!fs.existsSync(qcJson)) throw new Error('QC report missing: run produce (or the qc stage) first');
  const qc = JSON.parse(fs.readFileSync(qcJson, 'utf8')) as { file: string; checks: QcCheck[]; status: string };
  // the report names its film as records do; one written before 2026-12-22 has its absolute path, which reads as it is
  if (resolveRecordedPath(qc.file) !== film) throw new Error(`the QC report is for ${qc.file}, not for ${entry.output.file}: re-run QC for this film`);

  const spec = loadSpec(projectId);
  const hash = scriptHash(spec);
  const specMatches = entry.specHash ? entry.specHash === hash : null;
  const states = filmStates(rec, hash);
  const dir = path.join(o.base, 'delivery', deliveryDirectoryName(entry.quality, entry.runId));
  fs.mkdirSync(dir, { recursive: true });

  const base = path.basename(film, '.mp4');
  // the film is checked again once it is in the package: another run that composes this quality renames its new film
  // over the path between the check above and here, and the package would hold that film under this run's record. It
  // is placed under a staged name first (a link or a copy, once placed, no longer changes), so a different film never
  // replaces the one an earlier delivery of this run packaged
  const packaged = path.join(dir, `${base}.mp4`);
  const staged = path.join(dir, `.${base}.mp4.staged`);
  place(film, staged, true);
  if (fileSha256(staged) !== entry.output.sha256) {
    fs.rmSync(staged, { force: true });
    throw new Error(`film on disk differs from the recorded one: ${entry.output.file} (it changed while the package was made; deliver again once no run composes it)`);
  }
  fs.renameSync(staged, packaged);
  fs.rmSync(staged, { force: true }); // rename leaves both names when they already link the same file
  const srt = film.replace(/\.mp4$/, '.srt');
  if (fs.existsSync(srt)) place(srt, path.join(dir, `${base}.srt`));
  writePackagedQcReport(o.qc, dir, `${base}.mp4`);
  for (const f of ['contact-sheet.jpg', 'thumbnail.jpg', 'waveform.png']) if (fs.existsSync(path.join(o.qc, f))) place(path.join(o.qc, f), path.join(dir, f));
  fs.copyFileSync(path.join(projectDir(projectId), 'project.json'), path.join(dir, 'project.json'));
  fs.writeFileSync(path.join(dir, 'script.md'), renderScript(spec));
  for (const f of ['series.json', 'engines.json']) if (fs.existsSync(path.join(paths.root, 'config', f))) fs.copyFileSync(path.join(paths.root, 'config', f), path.join(dir, `config-${f}`));
  const timing = path.join(o.base, 'timing.json');
  if (fs.existsSync(timing) && JSON.parse(fs.readFileSync(timing, 'utf8')).runId === entry.runId) fs.copyFileSync(timing, path.join(dir, 'timing.json'));
  fs.writeFileSync(path.join(dir, 'audio-report.md'), audioReport(qc.checks, path.join(o.audio, 'cues.json')));
  fs.writeFileSync(path.join(dir, 'states.json'), JSON.stringify(states, null, 2) + '\n');

  const limitations = limitationsOf(entry, qc.checks, states, specMatches);
  const readme = [
    `# ${spec.title} — delivery ${entry.quality} ${entry.runId}`,
    '',
    `Project \`${projectId}\` · archive ${String(spec.archiveNumber).padStart(3, '0')} · ${entry.output.duration.toFixed(2)} s · ${(entry.output.bytes / 1e6).toFixed(1)} MB`,
    '',
    '## States (separate; a technical PASS is not an approval)',
    '',
    `1. Technical QC: **${states.technical}**`,
    `2. Production readiness: **${states.production.state}**${states.production.blockers.length ? ` — ${states.production.blockers.join('; ')}` : ''}`,
    `3. Creative review: **${states.creative.state}**`,
    `4. Final approval: **${states.approval.state}**`,
    '',
    `Script: ${states.scriptApproved} · spec hash now ${hash}${entry.specHash ? `, at render ${entry.specHash}` : ', at render not recorded (older run)'}`,
    `Narration: ${entry.narration ? narrationSummary(entry.narration) : 'not recorded (older run)'}`,
    `Engine: ${
      entry.engine
        ? `${entry.engine.engine} · git ${entry.engine.git}${entry.engine.dirty ? ' (dirty)' : ''} · runtime ${entry.engine.runtime}${
            entry.engine.engines
              ? ` · ${Object.entries(entry.engine.engines)
                  .map(([k, v]) => `${k} ${v}`)
                  .join(', ')}`
              : ''
          }`
        : 'not recorded (older run)'
    }`,
    '',
    '## Limitations',
    '',
    ...(limitations.length ? limitations.map((l) => `- ${l}`) : ['- none recorded']),
    '',
    'Files and checksums: `manifest.json`.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'README.md'), readme);

  const files = fs
    .readdirSync(dir)
    .filter((f) => f !== 'manifest.json')
    .sort()
    .map((f) => ({ path: f, sha256: fileSha256(path.join(dir, f)), bytes: fs.statSync(path.join(dir, f)).size }));
  const manifest = {
    project: projectId,
    title: spec.title,
    archiveNumber: spec.archiveNumber,
    runId: entry.runId,
    quality: entry.quality,
    generatedAt: new Date().toISOString(),
    specHash: { now: hash, atRender: entry.specHash ?? null, matches: specMatches },
    engine: entry.engine ?? null,
    narration: entry.narration ?? null,
    states,
    limitations,
    files,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { dir, files, limitations };
}

// ------------------------------------------------------------------------- packages built from a catalogue version

/** The schema of a package built from a catalogue version (its manifest.json): batch 1's format, plus the version. */
export const DELIVERY_PACKAGE_SCHEMA = 'fae.delivery/1';

/** `v0007-20261218T190405Z-a1b2c3`: the version, when the package was built (UTC) and a random suffix. */
const PACKAGE_DIR = /^v(\d{4,})-(\d{8}T\d{6}Z)-([0-9a-f]{6})$/;

/** link errors after which a file is copied instead (another device; a filesystem without hard links; too many links) */
const LINK_FALLBACK = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK']);

/** The name of a package directory of version `version` built at `at`: a new name for every package. */
export function versionPackageName(version: number, at: Date, suffix: string): string {
  if (!/^[0-9a-f]{6}$/.test(suffix)) throw new Error(`invalid package suffix: ${JSON.stringify(suffix)} (6 hex digits)`);
  const stamp = at
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/[-:]/g, '');
  return `${versionTag(version)}-${stamp}-${suffix}`;
}

/** The version a package directory's name carries, or undefined for any other name (batch 1's `<quality>-<runId>`). */
export function packageVersion(name: string): number | undefined {
  const m = PACKAGE_DIR.exec(name);
  return m ? Number(m[1]) : undefined;
}

/**
 * The version a delivery takes: version `version` when it is named; by default the approved version, else the newest
 * version in review. By default only versions with a version directory count (an entry backfilled from production.json
 * has none). Undefined: there is none.
 */
export function deliverableVersion(cat: CatalogueFile | undefined, version?: number): CatalogueEntry | undefined {
  if (version !== undefined) return versionOf(cat, version);
  const withDir = (cat?.entries ?? []).filter((e) => versionDirOf(e));
  return withDir.find((e) => e.status === 'approved') ?? withDir.filter((e) => e.status === 'review').reduce<CatalogueEntry | undefined>((a, b) => (!a || b.version > a.version ? b : a), undefined);
}

/**
 * The four states of a version's film, for its package: QC and approval as the catalogue records them for the version
 * (not the latest run's, which may be another film), the script's approval for the spec as it is now, and the creative
 * review of the film's SHA-256.
 */
export function versionStates(record: ProductionRecord, entry: CatalogueEntry, currentScriptHash: string): FilmStates {
  const film = filmOf(entry);
  const sa = record.approvals.script;
  const review = film ? [...(record.reviews ?? [])].reverse().find((r) => r.hash === film.sha256) : undefined;
  return {
    ...(film ? { file: film.path } : {}),
    quality: entry.quality,
    scriptApproved: !sa ? 'not-approved' : sa.hash === currentScriptHash ? 'approved' : 'stale',
    technical: entry.qc.status,
    production: { state: entry.qc.production.state as FilmStates['production']['state'], blockers: [...entry.qc.production.blockers] },
    creative: review ? { state: review.state, by: review.by, ...(review.note ? { note: review.note } : {}) } : { state: 'pending' },
    approval: entry.status === 'approved' && entry.approval ? { state: 'approved', by: entry.approval.by, at: entry.approval.at } : { state: 'not-approved' },
  };
}

/** The run's history entry of a version (as the record has it; made from the catalogue entry when the record lacks it). */
function runOf(record: ProductionRecord, entry: CatalogueEntry): HistoryEntry {
  return (
    record.history.find((h) => h.runId === entry.runId) ?? {
      runId: entry.runId,
      startedAt: entry.createdAt,
      status: 'succeeded',
      quality: entry.quality,
      stages: {},
      scriptApproved: entry.scriptApproved,
      specHash: entry.specHash,
      ...(entry.narration ? { narration: { ...entry.narration, tiers: [...entry.narration.tiers], override: false } } : {}),
    }
  );
}

const sha256Of = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');

/** A file of the version directory in the package: a hard link (both are immutable), else a copy verified by SHA-256. */
function placeFromVersion(src: string, dst: string, sha256: string): void {
  try {
    fs.linkSync(src, dst);
    return;
  } catch (e) {
    if (!LINK_FALLBACK.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
  }
  fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
  const copied = fileSha256(dst);
  if (copied !== sha256) throw new Error(`the copy of ${path.basename(src)} has sha256 ${copied.slice(0, 12)}…, not the version's ${sha256.slice(0, 12)}…`);
}

/** Make every file of `dir` read-only (a-w). On a hard link the mode is the shared inode's: the version's files are already. */
function makeReadOnly(dir: string): void {
  for (const name of fs.readdirSync(dir)) {
    const f = path.join(dir, name);
    const st = fs.lstatSync(f);
    if (st.isFile()) fs.chmodSync(f, st.mode & 0o7555);
  }
}

const readdirOrNone = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

/** The README of a package: the states (separate; a technical PASS is not an approval), the spec, the engine, the limitations. */
function readmeOf(
  heading: string,
  facts: string,
  o: { states: FilmStates; hash: string; specHash?: string; narration?: HistoryEntry['narration'] | null; engine?: HistoryEntry['engine'] | null; limitations: string[]; extra?: string[] },
): string {
  const { states, engine } = o;
  return [
    heading,
    '',
    facts,
    '',
    '## States (separate; a technical PASS is not an approval)',
    '',
    `1. Technical QC: **${states.technical}**`,
    `2. Production readiness: **${states.production.state}**${states.production.blockers.length ? ` — ${states.production.blockers.join('; ')}` : ''}`,
    `3. Creative review: **${states.creative.state}**`,
    `4. Final approval: **${states.approval.state}**`,
    '',
    `Script: ${states.scriptApproved} · spec hash now ${o.hash}${o.specHash ? `, at render ${o.specHash}` : ', at render not recorded (older run)'}`,
    `Narration: ${o.narration ? narrationSummary(o.narration) : 'not recorded (older run)'}`,
    `Engine: ${
      engine
        ? `${engine.engine} · git ${engine.git}${engine.dirty ? ' (dirty)' : ''} · runtime ${engine.runtime}${
            engine.engines
              ? ` · ${Object.entries(engine.engines)
                  .map(([k, v]) => `${k} ${v}`)
                  .join(', ')}`
              : ''
          }`
        : 'not recorded (older run)'
    }`,
    ...(o.extra ?? []),
    '',
    '## Limitations',
    '',
    ...(o.limitations.length ? o.limitations.map((l) => `- ${l}`) : ['- none recorded']),
    '',
    'Files and checksums: `manifest.json`.',
    '',
  ].join('\n');
}

export interface VersionPackage {
  /** the package directory (absolute) */
  dir: string;
  name: string;
  /** an existing package of the version, intact and built from the same inputs, was taken (nothing was written) */
  reused: boolean;
  /** sha256 of the package's manifest.json */
  manifestSha256: string;
  files: Array<{ path: string; sha256: string; bytes: number }>;
  limitations: string[];
}

interface VersionManifest {
  film?: { file?: string } & Record<string, unknown>;
  files: Array<{ path: string; sha256: string; bytes: number }>;
}

type PackageFile = VersionPackage['files'][number];

/** The order of a package's file list (manifest.json `files`): by name, as Array.prototype.sort orders strings. */
const byPath = (a: PackageFile, b: PackageFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** Whether a package manifest's `files` list is exactly `expected` (names, SHA-256 and sizes, in order). */
function sameFiles(listed: unknown, expected: PackageFile[]): boolean {
  return (
    Array.isArray(listed) &&
    listed.length === expected.length &&
    listed.every((f: Partial<PackageFile> | null, i) => !!f && f.path === expected[i].path && f.sha256 === expected[i].sha256 && f.bytes === expected[i].bytes)
  );
}

/**
 * The package of version `entry` (its version directory `vdir`, already checked against its registration): an existing
 * package of the version is taken when it still matches its manifest, was built from the same inputs (its `key`: the
 * version's manifest, the spec, the config snapshot, the states and limitations) and lists exactly the files these
 * inputs make (each file's SHA-256 and size: a package whose files and manifest.json were both rewritten is not one of
 * them); otherwise a new directory `delivery/v<NNNN>-<time>-<6 hex>/` is built beside it (in a temporary directory,
 * renamed when whole) and made read-only. No package directory is ever removed or rewritten.
 */
function packageOfVersion(id: string, spec: ProductionSpec, record: ProductionRecord, entry: CatalogueEntry, vdir: string, at: Date): VersionPackage {
  const o = outDir(id);
  const deliveryDir = path.join(o.base, 'delivery');
  const hash = scriptHash(spec);
  const specMatches = entry.specHash && entry.specHash !== 'unknown' ? entry.specHash === hash : null;
  const states = versionStates(record, entry, hash);
  const run = runOf(record, entry);
  const qcFile = path.join(vdir, 'qc-report.json');
  const qc = fs.existsSync(qcFile) ? (JSON.parse(fs.readFileSync(qcFile, 'utf8')) as { checks?: QcCheck[] }) : {};
  const checks = Array.isArray(qc.checks) ? qc.checks : [];
  const limitations = limitationsOf(run, checks, states, specMatches);
  const versionManifest = JSON.parse(fs.readFileSync(path.join(vdir, 'manifest.json'), 'utf8')) as VersionManifest;
  const projectJson = fs.readFileSync(path.join(projectDir(id), 'project.json'));
  const configs = Object.fromEntries(
    ['series.json', 'engines.json'].map((f) => {
      const file = path.join(paths.root, 'config', f);
      return [f, fs.existsSync(file) ? fs.readFileSync(file) : null];
    }),
  );
  // the timing of the run that made the version is beside its version directories (<output>/<id>/outputs/<version>)
  const timingFile = path.join(vdir, '..', '..', 'timing.json');
  const timing = fs.existsSync(timingFile) ? fs.readFileSync(timingFile) : null;
  const timingOfRun = timing && (JSON.parse(timing.toString('utf8')) as { runId?: string }).runId === entry.runId ? timing : null;
  // what the package is made of: a package built from the same inputs is the same package (and is reused)
  const key = hashOf('stable-strict', {
    schema: DELIVERY_PACKAGE_SCHEMA,
    version: entry.version,
    versionManifest: entry.manifestSha256,
    spec: sha256Of(projectJson),
    config: Object.fromEntries(Object.entries(configs).map(([k, v]) => [k, v ? sha256Of(v) : null])),
    timing: timingOfRun ? sha256Of(timingOfRun) : null,
    states,
    limitations,
  });

  // the files the package makes itself: the spec and the configuration as they are now (their hashes say whether they
  // are what the film was made from), the run's timing, the audio report, the states and the README
  const film = filmOf(entry);
  const readme = readmeOf(
    `# ${spec.title} — delivery ${versionTag(entry.version)} (${entry.quality}, run ${entry.runId})`,
    `Project \`${id}\` · archive ${String(spec.archiveNumber).padStart(3, '0')} · version ${entry.version} (${entry.status})${film?.durationSec !== undefined ? ` · ${film.durationSec.toFixed(2)} s` : ''}${film ? ` · ${(film.bytes / 1e6).toFixed(1)} MB` : ''}`,
    {
      states,
      hash,
      specHash: entry.specHash,
      narration: run.narration ?? null,
      engine: entry.engine,
      limitations,
      extra: [`Version: \`version-manifest.json\` (sha256 ${entry.manifestSha256}) is the catalogue version's own manifest; its files are this package's.`],
    },
  );
  const generated = new Map<string, Buffer>([
    ['project.json', projectJson],
    ['script.md', Buffer.from(renderScript(spec))],
    ...Object.entries(configs).flatMap(([f, bytes]): Array<[string, Buffer]> => (bytes ? [[`config-${f}`, bytes]] : [])),
    ...(timingOfRun ? [['timing.json', timingOfRun] as [string, Buffer]] : []),
    ['audio-report.md', Buffer.from(audioReport(checks, undefined))],
    ['states.json', Buffer.from(JSON.stringify(states, null, 2) + '\n')],
    ['README.md', Buffer.from(readme)],
  ]);
  // what the package holds besides manifest.json: the version's files as registered (already verified: their recorded
  // hashes, not a second read of the film), its manifest as version-manifest.json, and the generated files
  const expected: PackageFile[] = [
    ...versionManifest.files.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
    { path: 'version-manifest.json', sha256: entry.manifestSha256, bytes: fs.statSync(path.join(vdir, 'manifest.json')).size },
    ...[...generated].map(([f, bytes]) => ({ path: f, sha256: sha256Of(bytes), bytes: bytes.length })),
  ].sort(byPath);
  const names = expected.map((f) => f.path);
  if (new Set(names).size !== names.length) throw new Error(`${versionTag(entry.version)} of ${id}: a file of the version has the name of a file the package makes (${names.join(', ')})`);

  for (const name of readdirOrNone(deliveryDir)
    .filter((n) => packageVersion(n) === entry.version)
    .sort()
    .reverse()) {
    const dir = path.join(deliveryDir, name);
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as {
        schema?: string;
        version?: number;
        package?: { key?: string };
        files?: VersionPackage['files'];
        limitations?: string[];
      };
      if (m.schema !== DELIVERY_PACKAGE_SCHEMA || m.version !== entry.version || m.package?.key !== key || !sameFiles(m.files, expected)) continue;
      if (verifyDelivery(dir).problems.length) continue; // a package that changed is never reused (nor repaired)
      return { dir, name, reused: true, manifestSha256: fileSha256(path.join(dir, 'manifest.json')), files: expected, limitations: m.limitations ?? limitations };
    } catch {
      continue; // not a readable package: neither reused nor touched
    }
  }

  const suffix = crypto.randomBytes(3).toString('hex');
  const name = versionPackageName(entry.version, at, suffix);
  const dir = path.join(deliveryDir, name);
  const tmp = path.join(deliveryDir, `.${name}.tmp-${tempTag()}`);
  fs.mkdirSync(tmp, { recursive: true });
  try {
    // the version's files, as registered: the film, its captions, the preview and the poster, the QC and run reports
    for (const f of versionManifest.files) placeFromVersion(path.join(vdir, f.path), path.join(tmp, f.path), f.sha256);
    placeFromVersion(path.join(vdir, 'manifest.json'), path.join(tmp, 'version-manifest.json'), entry.manifestSha256);
    // `wx`: a new file, never a write through an existing name (a hard link of a version file)
    for (const [f, bytes] of generated) fs.writeFileSync(path.join(tmp, f), bytes, { flag: 'wx' });
    const made = fs
      .readdirSync(tmp)
      .sort()
      .map((f) => ({ path: f, bytes: fs.statSync(path.join(tmp, f)).size }));
    if (JSON.stringify(made) !== JSON.stringify(expected.map((f) => ({ path: f.path, bytes: f.bytes }))))
      throw new Error(`the package of ${versionTag(entry.version)} does not hold the files it was to hold (${made.map((f) => f.path).join(', ')})`);
    const files = expected;
    const manifest = {
      schema: DELIVERY_PACKAGE_SCHEMA,
      project: id,
      title: spec.title,
      archiveNumber: spec.archiveNumber,
      version: entry.version,
      versionManifestSha256: entry.manifestSha256,
      package: { name, key },
      runId: entry.runId,
      quality: entry.quality,
      status: entry.status,
      generatedAt: at.toISOString(),
      specHash: { now: hash, atRender: entry.specHash ?? null, matches: specMatches },
      engine: entry.engine,
      encoder: entry.encoder,
      narration: entry.narration,
      film: versionManifest.film ?? null,
      states,
      limitations,
      files,
    };
    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    makeReadOnly(tmp);
    if (fs.existsSync(dir)) throw new Error(`${storedPath(dir)} exists already: a delivery package is never overwritten`);
    fs.renameSync(tmp, dir);
    return { dir, name, reused: false, manifestSha256: fileSha256(path.join(dir, 'manifest.json')), files, limitations };
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

/**
 * The automated part of a retrieval check of a package, or of a copy of one that was retrieved: every file re-hashed
 * against its manifest.json (verifyDelivery: nothing missing, changed or extra), and its media (the film, the preview,
 * the poster, a master) validated with every stream decoded and their SHA-256 compared (verifyFile of the catalogue).
 */
export async function retrievalCheck(dir: string): Promise<RetrievalCheck> {
  const v = verifyDelivery(dir);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { film?: { file?: string } | null; files: Array<{ path: string }> };
  const problems = v.problems.map((p) => `${p.issue} ${p.path}: ${p.detail}`);
  const filmName = manifest.film?.file;
  // the media: the film (the manifest names it; batch 1's packages: its .mp4), the preview, the poster, a master. Only
  // plain names inside the package are opened (verifyDelivery reports any other as invalid-path)
  const media = manifest.files
    .map((f) => f?.path)
    .filter((n): n is string => typeof n === 'string' && !!n && n === path.basename(n) && n !== '.' && n !== '..')
    .filter((n) => (filmName ? n === filmName : /\.mp4$/.test(n)) || /-preview\.mp4$/.test(n) || /-poster\.png$/.test(n) || /-master\.mov$/.test(n))
    .filter((n) => fs.existsSync(path.join(dir, n)));
  let decodeOk = media.length > 0;
  let sha256Match = v.problems.length === 0;
  let framesDecoded: number | undefined;
  if (!media.length) problems.push('no film in the package');
  // a package whose manifest names its film is checked with that film: without it, the preview and the poster alone
  // would pass for the film
  else if (filmName !== undefined && !media.includes(filmName)) {
    decodeOk = false;
    problems.push(`the film ${String(filmName)} that manifest.json names is not among its files in the package`);
  }
  for (const name of [...new Set(media)]) {
    const r = await verifyFile(path.join(dir, name), { manifest: path.join(dir, 'manifest.json') });
    if (r.sha256Match === false) sha256Match = false;
    if (!r.ok) {
      decodeOk = false;
      problems.push(`${name}: ${r.sha256Match === false ? 'its sha256 is not the manifest’s' : ''}${r.problems ? `${r.sha256Match === false ? '; ' : ''}${r.problems}` : ''}`);
    }
    if (name === filmName || (!filmName && !/-preview\.mp4$/.test(name) && name.endsWith('.mp4'))) framesDecoded = r.validation.facts.decode?.videoFrames;
  }
  return { ok: problems.length === 0 && decodeOk, manifestVerified: v.problems.length === 0, decodeOk, ...(framesDecoded !== undefined ? { framesDecoded } : {}), sha256Match, problems };
}

/**
 * The files of a package as its manifest lists them, with manifest.json itself: name, absolute path, SHA-256 and size
 * (the manifest's; verifyDelivery or retrievalCheck compares them with the bytes).
 */
export function packageFiles(dir: string): Array<{ name: string; file: string; sha256: string; bytes: number }> {
  const mf = path.join(dir, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8')) as { files?: Array<{ path: string; sha256: string; bytes: number }> };
  if (!Array.isArray(m.files)) throw new Error(`${path.basename(dir)}/manifest.json: no "files" list`);
  return [
    ...m.files.map((f) => ({ name: f.path, file: path.join(dir, f.path), sha256: f.sha256, bytes: f.bytes })),
    { name: 'manifest.json', file: mf, sha256: fileSha256(mf), bytes: fs.statSync(mf).size },
  ];
}

/** What a transport's availability is checked against here: this process's environment, output and working directories. */
export function transportContext(env: NodeJS.ProcessEnv = process.env): TransportContext {
  return { env, outputDir: paths.output, workDir: paths.root };
}

/** A transport that cannot deliver in this environment (checked before anything is built or written). */
export class TransportUnavailableError extends Error {
  constructor(
    readonly transport: string,
    readonly reason: string,
  ) {
    super(`transport ${transport} is not available here: ${reason}`);
    this.name = 'TransportUnavailableError';
  }
}

export interface VersionDeliveryOptions {
  /** the version to deliver (default: the approved version, else the newest in review: deliverableVersion) */
  version?: number;
  /** the transport that stages the package (none: the package is built, nothing is recorded) */
  transport?: DeliveryTransport;
  target?: TransportTarget;
  /** what the transport's availability reads (default: transportContext()) */
  context?: TransportContext;
  /** when the package is built (default: now) */
  now?: Date;
}

export interface VersionDelivery {
  project: string;
  version: number;
  quality: CatalogueEntry['quality'];
  status: CatalogueEntry['status'];
  package: VersionPackage;
  /** what the transport staged (absent without a transport) */
  staged?: StagedDelivery;
  /** the delivery the catalogue recorded (`staged`; absent without a transport) */
  delivery?: CatalogueDelivery;
}

/**
 * Deliver a catalogue version of production `id` (`fae deliver <id> [--version=<n>] [--transport=… [--target=…]]`):
 *
 *  1. the transport's availability is checked first: one that cannot deliver here is refused before anything is
 *     written (`local` on a cloud container, an outbox outside the working directory, `github-artifact` outside CI);
 *  2. under the project's run lock, taken at once: the production's phase must allow `deliver` (not in production, not
 *     retired), and the version must be in review or approved, with its film present and its directory still what was
 *     registered (its manifest's SHA-256, and every file against it);
 *  3. its package is reused or built (packageOfVersion: never rewritten);
 *  4. with a transport: the package is staged, and the catalogue records the delivery as `staged`, with its files and
 *     where they are. Only `fae catalogue receipt` (sent, automated) and `fae catalogue confirm` (user-confirmed) move it
 *     on: a staged delivery is not a delivered film.
 */
export async function deliverVersion(id: string, o: VersionDeliveryOptions = {}): Promise<VersionDelivery> {
  const spec = loadSpec(id);
  const ctx = o.context ?? transportContext();
  if (o.transport) {
    const a = o.transport.available(ctx, o.target);
    if (!a.ok) throw new TransportUnavailableError(o.transport.id, a.reason ?? 'not available in this environment');
  } else if (o.target) throw new Error('a target names where a transport delivers: give the transport too (--transport=outbox --target=claude-file)');
  return underRunLock(id, async () => {
    const record = loadRecord(id);
    markInterruptedRuns(record, undefined);
    const catalogue = readCatalogue(id);
    assertCommandAllowed(productionPhase(record, undefined, undefined, catalogue), 'deliver', id);
    const entry = deliverableVersion(catalogue, o.version);
    if (!entry) {
      const listed = (catalogue?.entries ?? []).map((e) => `${versionTag(e.version)} ${e.quality} ${e.status}`).join(', ') || 'none';
      throw new CommandNotAllowedError(
        'deliver',
        'no version',
        o.version !== undefined ? `${id} has no version ${o.version} (versions: ${listed})` : `${id} has no version in review or approved to deliver (versions: ${listed})`,
      );
    }
    const film = filmOf(entry);
    const stored = versionDirOf(entry);
    // the version is read where it was registered (as `fae catalogue verify` looks for it); its package is made here
    const from = outputRootOf(entry);
    assertVersionCommandAllowed('deliver', entry, { present: !!film && !!stored && fs.existsSync(resolveStoredPath(film.path, from)) });
    if (!stored) throw new Error(`${versionTag(entry.version)} of ${id} has no version directory (backfilled from production.json): it cannot be delivered by version`);
    const vdir = resolveStoredPath(stored, from);
    // the version directory is the source of the package: it must still be what was registered
    const check = verifyDelivery(vdir);
    const registered = fs.existsSync(path.join(vdir, 'manifest.json')) && fileSha256(path.join(vdir, 'manifest.json')) === entry.manifestSha256;
    if (check.problems.length || !registered)
      throw new Error(
        `${stored} is not what was registered (${[...check.problems.map((p) => `${p.issue} ${p.path}`), ...(registered ? [] : ['manifest.json differs from the registered one'])].join('; ')}): it is not delivered (fae catalogue verify ${id} ${versionTag(entry.version)})`,
      );
    const pkg = packageOfVersion(id, spec, record, entry, vdir, o.now ?? new Date());
    const result: VersionDelivery = { project: id, version: entry.version, quality: entry.quality, status: entry.status, package: pkg };
    if (!o.transport) return result;
    const staged = await o.transport.stage(structuredClone(entry), pkg.dir, { target: o.target, suffix: crypto.randomBytes(3).toString('hex') }, ctx);
    const note = [staged.blocked ? `BLOCKED (${staged.blocked}): the film is not delivered by this transport` : '', ...staged.refused.map((r) => `refused ${r.name} (${r.bytes} B): ${r.reason}`)]
      .filter(Boolean)
      .join('; ');
    result.staged = staged;
    result.delivery = await recordDelivery(id, entry.version, {
      transport: staged.transport,
      ...(staged.target ? { target: staged.target } : {}),
      packageDir: storedPath(pkg.dir),
      manifestSha256: pkg.manifestSha256,
      files: staged.files.map((f) => ({ path: storedPath(f.file), sha256: f.sha256, bytes: f.bytes })),
      location: staged.location,
      ...(staged.expiresAt ? { expiresAt: staged.expiresAt } : {}),
      retrieval: { state: 'staged', at: new Date().toISOString(), ...(note ? { note: withoutLocalPaths(note) } : {}) },
    });
    return result;
  });
}
