/**
 * Delivery package: everything a reviewer or a publisher needs about one produced film, in one folder with a
 * checksummed manifest — output/<id>/delivery/<quality>-<runId>/.
 *
 *  film (<id>[.<quality>].mp4) and captions (.srt) · qc-report.json / qc-report.md · contact sheet, thumbnail,
 *  waveform · audio-report.md · project.json + script.md (the spec as it is now, with its hash) · config snapshot
 *  (series.json, engines.json) · timing.json (when it belongs to this run) · states.json (the four states) ·
 *  README.md (summary and limitations) · manifest.json (sha256 of every file, engine versions, run).
 *
 * It packages what exists; it never approves anything and never claims more than the record says. It refuses when
 * the film on disk is not the one the history recorded, or when the QC report belongs to another file.
 *
 * A package never changes after delivery (later runs rewrite qc/ and final/ in place; see place()), and
 * `fae deliver --verify <dir>` (verifyDelivery) re-hashes it against its manifest.
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths, outDir, projectDir, resolveRecordedPath } from '../core/paths.js';
import { fileSha256, filmStates, loadRecord, loadSpec, scriptHash, type HistoryEntry } from './production.js';
import { renderScript } from '../engines/story/index.js';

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
  if (entry.narration && !entry.narration.production)
    out.push(`Narration provider "${entry.narration.provider}" is not production narration${entry.narration.override ? ' (explicit override)' : ''}; scratch voices are never narration-ready.`);
  for (const c of checks.filter((c) => c.status === 'fail')) out.push(`QC FAIL ${c.id}: ${c.detail}`);
  for (const c of checks.filter((c) => c.status === 'warn')) out.push(`QC WARN ${c.id}${c.blocksProduction ? ' (blocks production)' : ''}: ${c.detail}`);
  if (states.creative.state !== 'accepted') out.push(`Creative review: ${states.creative.state}.`);
  if (states.approval.state !== 'approved') out.push('Final approval: not approved. Only the user approves a film.');
  return out;
}

export function audioReport(checks: QcCheck[], cuesFile: string): string {
  const lines = ['# Audio report', ''];
  if (fs.existsSync(cuesFile)) {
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

export function deliver(projectId: string): DeliveryResult {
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
  if (path.resolve(qc.file) !== film) throw new Error(`the QC report is for ${qc.file}, not for ${entry.output.file}: re-run QC for this film`);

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
  place(qcJson, path.join(dir, 'qc-report.json'));
  if (fs.existsSync(path.join(o.qc, 'report.md'))) place(path.join(o.qc, 'report.md'), path.join(dir, 'qc-report.md'));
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
    `Narration: ${entry.narration ? `${entry.narration.provider}${entry.narration.production ? '' : ' (not production narration)'}` : 'not recorded (older run)'}`,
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
