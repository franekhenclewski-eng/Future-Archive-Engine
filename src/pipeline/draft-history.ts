/**
 * Draft history: every draft or preview run keeps its own copy of what was reviewed, so a later run does not
 * overwrite the evidence of an earlier one (until now output/<id>/final/<id>.<quality>.mp4 and output/<id>/qc/
 * were replaced by each run, and production.json kept only the hash of a file that no longer existed).
 *
 *   output/<id>/history/<quality>/<runId>/
 *     film.mp4  captions.srt  qc-report.json  contact-sheet.jpg  manifest.json
 *
 * manifest.json records the run, the film's sha256 (the same hash production.json and reviews bind to), the spec
 * hash and the files. The newest DRAFT_HISTORY_KEEP runs per quality are kept (a preview film is ~5–15 MB).
 *
 * Final-quality films are NOT archived here: approval binds to the exact file's hash, delivery copies it out
 * (fae deliver), and a final is large. A draft is never approvable, so its history is review evidence only.
 * Like all of output/, the history does not survive the cloud container (CLAUDE.md); production.json does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { outDir } from '../core/paths.js';

export const DRAFT_HISTORY_KEEP = 5;

export interface DraftManifest {
  runId: string;
  quality: string;
  sha256: string;
  scriptHash?: string;
  archivedAt: string;
  files: string[];
}

export function historyDir(projectId: string, quality: string, root = outDir(projectId).base): string {
  return path.join(root, 'history', quality);
}

/**
 * Copy a finished draft/preview run into the history and prune older runs of the same quality.
 * `files` maps the archived name to the source path; missing sources are skipped. Returns the run directory.
 */
export function archiveDraft(opts: {
  projectId: string;
  quality: string;
  runId: string;
  sha256: string;
  scriptHash?: string;
  files: Record<string, string>;
  keep?: number;
  root?: string;
}): string | null {
  if (opts.quality === 'final') return null;
  const base = historyDir(opts.projectId, opts.quality, opts.root);
  const dir = path.join(base, opts.runId);
  fs.mkdirSync(dir, { recursive: true });
  const copied: string[] = [];
  for (const [name, src] of Object.entries(opts.files)) {
    if (!fs.existsSync(src)) continue;
    fs.copyFileSync(src, path.join(dir, name));
    copied.push(name);
  }
  const manifest: DraftManifest = {
    runId: opts.runId,
    quality: opts.quality,
    sha256: opts.sha256,
    scriptHash: opts.scriptHash,
    archivedAt: new Date().toISOString(),
    files: copied.sort(),
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  pruneDrafts(base, opts.keep ?? DRAFT_HISTORY_KEEP);
  return dir;
}

/** Keep the newest `keep` run directories (run ids sort by time); returns the removed run ids. */
export function pruneDrafts(base: string, keep: number): string[] {
  if (!fs.existsSync(base)) return [];
  const runs = fs
    .readdirSync(base)
    .filter((n) => fs.existsSync(path.join(base, n, 'manifest.json')))
    .sort();
  const drop = runs.slice(0, Math.max(0, runs.length - keep));
  for (const r of drop) fs.rmSync(path.join(base, r), { recursive: true, force: true });
  return drop;
}

/** Archived runs of a project, newest first. */
export function listDrafts(projectId: string, root = outDir(projectId).base): DraftManifest[] {
  const base = path.join(root, 'history');
  if (!fs.existsSync(base)) return [];
  const out: DraftManifest[] = [];
  for (const q of fs.readdirSync(base))
    for (const r of fs.readdirSync(path.join(base, q))) {
      const m = path.join(base, q, r, 'manifest.json');
      if (fs.existsSync(m)) out.push(JSON.parse(fs.readFileSync(m, 'utf8')));
    }
  return out.sort((a, b) => b.runId.localeCompare(a.runId));
}
